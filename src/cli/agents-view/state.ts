/** Pure row state and keypress reducer for the agents editor. */
import {
  EFFORT_INHERIT,
  EFFORT_LEVELS,
  type EffortLevel,
  type StoredEffort,
} from '../../core/agent-models.js';
import {
  CLAUDE_MODEL_ALIASES,
  isDormantExternalModel,
} from '../../core/external-models.js';
import {
  classifyAgentState,
  type AgentState,
} from '../../core/agent-state.js';
import { buildModelChoices, PROVIDER_ORDER, type ModelChoice } from '../../core/model-choices.js';
import type { EntryProvider, ExternalModelCatalog } from '../../core/model-discovery.js';
import type { ProviderSignInLabel } from '../../core/provider-fallback.js';
import { OLD_RELAY_NOTICE, ROUTING_PROVIDERS, type RoutingProviderId } from '../../core/routing-providers.js';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** A single row in the agents TUI. */
export interface AgentRow {
  readonly name: string;
  /** Shipped default model from source agent file (e.g., 'opus'). */
  readonly shippedDefault: string;
  /** Shipped default effort from the source agent file; undefined when it ships none. */
  readonly shippedEffort: EffortLevel | undefined;
  /** Current session model value: 'default' | model name. */
  readonly configuredModel: string;
  /** Model value at state init — used for dirty detection. */
  readonly originalModel: string;
  readonly savedPair?: EntryProvider;
  readonly configuredProvider?: RoutingProviderId;
  readonly originalProvider?: RoutingProviderId;
  /** Current session effort value: 'default' | effort level | 'inherit'. */
  readonly configuredEffort: StoredEffort | 'default';
  /** Effort value at state init — used for dirty detection. */
  readonly originalEffort: StoredEffort | 'default';
  /**
   * Non-null only when: savedModel is an external model AND proxy is off.
   * Holds the saved model name for display annotation and
   * byte-identical preservation on save if the field was not touched.
   */
  readonly dormantModel: string | null;
  /** True when the agent's .md file is present in the install directory. */
  readonly installed: boolean;
  /** True when the agent name exists in the plugin registry. False for orphan rows. */
  readonly inRegistry: boolean;
  /**
   * True for the row of a background worker (D-WORKER-AGENTS). It has no
   * installed agent file, takes only the worker value domain, and its STATE is
   * always 'worker'.
   */
  readonly worker: boolean;
}

/** Full TUI state — immutable by convention. */
export interface AgentsViewState {
  readonly rows: readonly AgentRow[];
  readonly cursor: number;
  readonly activeField: ActiveField;
  /** Index of the first visible row in the viewport. */
  readonly viewportOffset: number;
  /** Number of rows the terminal viewport can display. */
  readonly viewportHeight: number;
  readonly proxyEnabled: boolean;
  readonly providerUsable?: (model: string, provider?: RoutingProviderId) => boolean;
  readonly providerSignIn?: (provider: RoutingProviderId) => ProviderSignInLabel | undefined;
  /** False when the live relay cannot serve picker choices. Undefined when the proxy is off or the TUI does not know. */
  readonly relayCapable?: boolean;
  /** True only right after a cycle key on a locked model field (D-LOCKED-MODEL-REASON). */
  readonly lockedPress?: boolean;
  readonly picker: PickerAxes;
  /** Footer lines that name each opt-in provider that is off (D-PROVIDER-SETUP-HINT). */
  readonly providerHint: readonly string[];
}

export type Intent = 'none' | 'save' | 'cancel';

export interface ReduceResult {
  readonly state: AgentsViewState;
  readonly intent: Intent;
}

// ---------------------------------------------------------------------------
// Cycle builders (pure)
// ---------------------------------------------------------------------------

type ActiveField = 'provider' | 'model' | 'effort';
type EffortStop = StoredEffort | 'default';
type PickerProvider = 'claude' | RoutingProviderId;

export interface PickerAxes {
  readonly providers: readonly PickerProvider[];
  readonly models: ReadonlyMap<PickerProvider, readonly string[]>;
  readonly efforts: ReadonlyMap<string, readonly EffortStop[]>;
  readonly choices: ReadonlyMap<string, ModelChoice>;
}

export const EFFORT_CYCLE: readonly EffortStop[] = ['default', ...EFFORT_LEVELS, EFFORT_INHERIT];
const CLAUDE_MODEL_CYCLE: readonly string[] = ['default', ...CLAUDE_MODEL_ALIASES];
const WORKER_EFFORT_CYCLE: readonly EffortStop[] = ['default', ...EFFORT_LEVELS];

/** D-MODEL-CHOICES: Build the axes once. Keep unavailable families for display only. */
export function buildPickerAxes(catalog: ExternalModelCatalog, offered: ReadonlySet<RoutingProviderId>): PickerAxes {
  const models = new Map<PickerProvider, string[]>();
  const efforts = new Map<string, readonly EffortStop[]>();
  const choices = new Map<string, ModelChoice>();
  for (const choice of buildModelChoices(catalog)) {
    const { modelLine, provider } = choice;
    choices.set(modelLine, choice);
    efforts.set(modelLine, ['default', ...EFFORT_LEVELS.filter(level => choice.efforts.includes(level)), EFFORT_INHERIT]);
    if (!offered.has(provider)) continue;
    const cycle = models.get(provider) ?? [];
    cycle.push(modelLine);
    models.set(provider, cycle);
  }
  return { providers: ['claude', ...models.keys()], models: new Map([['claude', CLAUDE_MODEL_CYCLE], ...models]), efforts, choices };
}

export function cycleNext<T>(cycle: readonly T[], current: NoInfer<T>, pin?: NoInfer<T>): T {
  const idx = cycle.indexOf(current);
  if (idx === -1) return cycle[0];
  return cycle[idx + 1] ?? pin ?? cycle[0];
}

export function cyclePrev<T>(cycle: readonly T[], current: NoInfer<T>, pin?: NoInfer<T>): T {
  const idx = cycle.indexOf(current);
  if (idx > 0) return cycle[idx - 1];
  const last = cycle[cycle.length - 1];
  return current === pin ? last : pin ?? last;
}

export function persistedProviderFor(row: AgentRow): RoutingProviderId | undefined {
  return isDirtyModel(row) ? row.configuredProvider : row.originalProvider;
}

export function choiceFor(row: AgentRow, picker: PickerAxes): ModelChoice | undefined {
  if (row.worker || (!isDirtyModel(row) && (row.savedPair?.kind === 'mismatch' || row.savedPair?.kind === 'unproven'))) return undefined;
  const choice = picker.choices.get(persistedModelFor(row));
  return choice?.provider === persistedProviderFor(row) ? choice : undefined;
}

/**
 * D-LOCKED-MODEL-REASON: A row whose provider has no picker choices keeps its model line (D-SAVED-PROVIDER-STOP).
 * The model key then changes nothing, so the row, the footer and the key press name the cause.
 * Returns the provider that locks the model field, or undefined when the field can cycle.
 */
export function lockedProviderFor(row: AgentRow, picker: PickerAxes): RoutingProviderId | undefined {
  const provider = row.configuredProvider;
  return row.worker || provider === undefined || picker.models.has(provider) ? undefined : provider;
}

/** D-LOCKED-MODEL-REASON: An old relay is the cause only when the TUI proved it. Otherwise name the sign-in state. */
export function lockedReason(provider: RoutingProviderId, relayCapable: boolean | undefined, signIn?: ProviderSignInLabel): string {
  const { label } = ROUTING_PROVIDERS[provider];
  if (relayCapable === false) return `${label} models are locked until the relay update.`;
  return `${label} models are locked: devflow offers no ${label} choices${signIn === undefined ? '' : ` (${signIn})`}.`;
}

/** D-LOCKED-MODEL-REASON: When an old relay locks a row, the footer gives the restart step once. */
export function withRelayRestartStep(
  hints: readonly string[], rows: readonly AgentRow[], picker: PickerAxes, relayCapable: boolean | undefined,
): readonly string[] {
  const locked = relayCapable === false && rows.some(row => lockedProviderFor(row, picker) !== undefined);
  return locked && !hints.includes(OLD_RELAY_NOTICE) ? [...hints, OLD_RELAY_NOTICE] : hints;
}

export function effortCycleFor(row: AgentRow, picker: PickerAxes): readonly EffortStop[] {
  if (row.worker) return WORKER_EFFORT_CYCLE;
  const choice = choiceFor(row, picker);
  return choice === undefined ? EFFORT_CYCLE : picker.efforts.get(choice.modelLine) ?? EFFORT_CYCLE;
}

// ---------------------------------------------------------------------------
// Dirty helpers (pure, exported for render and tests)
// ---------------------------------------------------------------------------

/** D-MODEL-PROVIDER-PAIR: A provider and its model form one edit. */
export function isDirtyModel(row: AgentRow): boolean {
  if (row.dormantModel !== null) {
    if (row.configuredModel === 'default') return row.configuredProvider !== undefined;
    if (row.configuredModel === row.dormantModel) return row.configuredProvider !== row.originalProvider;
  }
  return row.configuredModel !== row.originalModel || row.configuredProvider !== row.originalProvider;
}

export function isDirtyEffort(row: AgentRow): boolean {
  return row.configuredEffort !== row.originalEffort;
}

/**
 * The model value that will be persisted to disk for this row.
 *
 * For a dirty row: the in-session selection (configuredModel).
 * For an untouched dormant row: the saved GPT model (dormantModel), which
 * preserves the mapping entry byte-identical even though configuredModel
 * shows 'default' while the proxy is off.
 * For all other untouched rows: configuredModel (which equals originalModel).
 *
 * Used by both rowState (STATE column display) and mergeTuiRowsIntoMapping
 * (save merge) so the two surfaces share a single persisted-value predicate.
 */
export function persistedModelFor(row: AgentRow): string {
  return isDirtyModel(row) ? row.configuredModel : (row.dormantModel ?? row.configuredModel);
}

/**
 * The effort value that will be persisted to disk for this row.
 *
 * For a dirty row: the in-session selection (configuredEffort).
 * For an untouched row: the original effort (originalEffort).
 *
 * Used by both rowState (STATE column display) and mergeTuiRowsIntoMapping
 * (save merge) so the two surfaces share a single persisted-value predicate.
 */
export function persistedEffortFor(row: AgentRow): StoredEffort | 'default' {
  return isDirtyEffort(row) ? row.configuredEffort : row.originalEffort;
}

/** Count of rows with any dirty field (model OR effort). */
export function unsavedCount(rows: readonly AgentRow[]): number {
  let count = 0;
  for (const row of rows) {
    if (isDirtyModel(row) || isDirtyEffort(row)) count++;
  }
  return count;
}

/**
 * Classify the live state of a TUI row for display in the STATE column.
 *
 * Single source of truth — delegates to classifyAgentState, so the TUI STATE
 * column and `--list`'s STATE column share one vocabulary and cannot drift.
 *
 * The classified value is the model this row WILL persist, which is what makes
 * the dormancy marker track the KEYPRESS rather than the last save:
 *   - dirty row      → configuredModel (the in-session selection)
 *   - untouched row  → dormantModel when set, else configuredModel
 *
 * The untouched branch exists because mergeTuiRowsIntoMapping writes nothing
 * for a clean row: its persisted value survives as-is, and for a dormant row
 * that value lives in dormantModel (configuredModel falls back to 'default'
 * while the proxy is off). Keying on dormantModel unconditionally would pin
 * the marker to the pre-edit value — cycling a dormant row onto a live Claude
 * model would keep showing 'saved-inactive' even though 'opus' is what gets
 * written. Mirroring the merge rule keeps display and persistence in lockstep.
 *
 * A worker row (D-WORKER-AGENTS) has no installed file and cannot be dormant,
 * so it bypasses classification and is always 'worker'.
 *
 * Pure function, no I/O.
 */
export function rowState(row: AgentRow, view: Pick<AgentsViewState, 'proxyEnabled' | 'providerUsable'>): AgentState {
  if (row.worker) return 'worker';
  return classifyAgentState({
    configured: persistedModelFor(row),
    proxyEnabled: view.proxyEnabled,
    providerUsable: view.providerUsable,
    pair: isDirtyModel(row)
      ? (row.configuredProvider === undefined ? undefined : { kind: 'agreed', provider: row.configuredProvider })
      : row.savedPair,
    installed: row.installed,
    inRegistry: row.inRegistry,
  });
}

// ---------------------------------------------------------------------------
// Row and field helpers (pure) — single-row update and cycle direction
// ---------------------------------------------------------------------------

/**
 * Return a new rows array with the row at `cursor` replaced by `newRow`.
 * All other rows are returned by reference (no unnecessary copies).
 */
function replaceRow(
  rows: readonly AgentRow[],
  cursor: number,
  newRow: AgentRow,
): readonly AgentRow[] {
  return rows.map((r, i) => (i === cursor ? newRow : r));
}

/**
 * D-SAVED-PROVIDER-STOP: The saved provider stays a stop on its own row, in provider table order.
 * The picker can offer no route to it (for example, an old relay). A provider move must still be reversible.
 */
function providerCycleFor(row: AgentRow, picker: PickerAxes): readonly PickerProvider[] {
  const saved = row.originalProvider;
  if (saved === undefined || picker.providers.includes(saved)) return picker.providers;
  const order: readonly PickerProvider[] = ['claude', ...PROVIDER_ORDER];
  return order.filter(provider => provider === saved || picker.providers.includes(provider));
}

/**
 * Change the selected axis without rebuilding any cycle. A return to the saved provider restores the saved model.
 * The provider axis starts from the provider that the row shows: a clean dormant row shows its saved provider.
 */
function cycleField(row: AgentRow, field: ActiveField, forward: boolean, picker: PickerAxes): AgentRow {
  const cycle = forward ? cycleNext : cyclePrev;
  if (field === 'effort') return { ...row, configuredEffort: cycle(effortCycleFor(row, picker), row.configuredEffort) };
  if (field === 'provider') {
    if (row.worker) return row;
    const current = persistedProviderFor(row) ?? 'claude';
    const next = cycle(providerCycleFor(row, picker), current);
    if (next === current) return row;
    const first = next === 'claude' ? CLAUDE_MODEL_ALIASES[0] : picker.models.get(next)?.[0];
    const model = next === (row.originalProvider ?? 'claude') ? row.originalModel : first;
    if (model === undefined) return row;
    return { ...row, configuredProvider: next === 'claude' ? undefined : next, configuredModel: model };
  }
  const current = row.configuredProvider ?? 'claude';
  const models = picker.models.get(current);
  // No choices for a saved provider. Keep the line until a deliberate provider change or reset.
  if (models === undefined) return row;
  const sameProvider = row.originalProvider === row.configuredProvider;
  const pin = sameProvider && !row.worker && row.dormantModel === null && !models.includes(row.originalModel)
    ? row.originalModel : undefined;
  return { ...row, configuredModel: cycle(models, row.configuredModel, pin) };
}

// ---------------------------------------------------------------------------
// Viewport adjustment (pure)
// ---------------------------------------------------------------------------

function adjustViewport(
  cursor: number,
  viewportOffset: number,
  viewportHeight: number,
  rowCount: number,
): number {
  if (viewportHeight <= 0 || rowCount === 0) return 0;

  let offset = viewportOffset;
  if (cursor < offset) offset = cursor;
  if (cursor >= offset + viewportHeight) offset = cursor - viewportHeight + 1;

  const maxOffset = Math.max(0, rowCount - viewportHeight);
  return Math.max(0, Math.min(offset, maxOffset));
}

// ---------------------------------------------------------------------------
// buildRow — init helper
// ---------------------------------------------------------------------------

export interface InitRowInput {
  name: string;
  shippedDefault: string;
  /** Saved model from mapping file (undefined = no entry). */
  savedModel?: string;
  savedPair?: EntryProvider;
  savedProvider?: RoutingProviderId;
  /** Saved effort from mapping file (undefined = no entry). */
  savedEffort?: StoredEffort;
  /** Effort the shipped source carries (undefined = ships none). */
  shippedEffort?: EffortLevel;
  proxyEnabled: boolean;
  /**
   * Whether the agent .md file is present in the install directory.
   * Required — tsc enumerates every construction site so each caller must decide
   * the correct value. True for installed agents, false for not-installed agents.
   * Provided by buildTuiState via readInstalledAgentNames.
   */
  installed: boolean;
  /**
   * Whether this agent name exists in the plugin registry.
   * Required — tsc enumerates every construction site so each caller must decide
   * the correct value. True for normal registry rows, false for orphan rows
   * (keys in agent-models.json not present in the registry).
   */
  inRegistry: boolean;
  /**
   * True for the row of a background worker (D-WORKER-AGENTS). Optional: omitted
   * means an ordinary agent row.
   */
  worker?: boolean;
}

/** D-MODEL-PROVIDER-PAIR: Preserve the exact saved line; never turn an ID into a family. */
export function buildRow(input: InitRowInput): AgentRow {
  const worker = input.worker === true;
  const pair = input.savedPair;
  const inferred = pair?.kind === 'agreed' || pair?.kind === 'legacy' ? pair.provider ?? undefined : undefined;
  const provider = input.savedProvider ?? inferred;
  const rejected = pair?.kind === 'mismatch' || pair?.kind === 'unproven';
  const dormant = !worker && !rejected && isDormantExternalModel(input.savedModel, input.proxyEnabled);
  const configuredModel = dormant ? 'default' : input.savedModel ?? 'default';
  const configuredEffort = input.savedEffort ?? 'default';

  return {
    name: input.name,
    shippedDefault: input.shippedDefault,
    shippedEffort: input.shippedEffort,
    configuredModel,
    originalModel: input.savedModel ?? 'default',
    originalProvider: provider,
    configuredProvider: dormant ? undefined : provider,
    ...(input.savedPair === undefined ? {} : { savedPair: input.savedPair }),
    configuredEffort,
    originalEffort: configuredEffort,
    dormantModel: dormant ? (input.savedModel ?? null) : null,
    installed: input.installed,
    inRegistry: input.inRegistry,
    worker,
  };
}

// ---------------------------------------------------------------------------
// reduce
// ---------------------------------------------------------------------------

/**
 * Pure keypress reducer.
 *
 * Recognized key strings (normalized by terminal.ts):
 *   'up', 'down', 'left', 'right', 'k', 'j', 'tab', 'space',
 *   'd', 'enter', 'escape', 'q', 'ctrl-c'
 *
 * Unknown keys → intent 'none', state unchanged (same reference).
 *
 * Reuse the prebuilt picker axes on every keypress. Every key clears the locked-press mark; only a cycle key on a
 * locked model field sets it again.
 */
export function reduce(input: AgentsViewState, key: string): ReduceResult {
  const state = input.lockedPress === true ? { ...input, lockedPress: false } : input;
  const { rows, cursor, activeField, viewportOffset, viewportHeight, picker } = state;
  const n = rows.length;

  switch (key) {
    case 'up':
    case 'k': {
      if (n === 0) return { state, intent: 'none' };
      const newCursor = Math.max(0, cursor - 1);
      const newOffset = adjustViewport(newCursor, viewportOffset, viewportHeight, n);
      if (newCursor === cursor && newOffset === viewportOffset) return { state, intent: 'none' };
      return {
        state: { ...state, cursor: newCursor, viewportOffset: newOffset,
          activeField: activeField === 'provider' && rows[newCursor].worker ? 'model' : activeField },
        intent: 'none',
      };
    }

    case 'down':
    case 'j': {
      if (n === 0) return { state, intent: 'none' };
      const newCursor = Math.min(n - 1, cursor + 1);
      const newOffset = adjustViewport(newCursor, viewportOffset, viewportHeight, n);
      if (newCursor === cursor && newOffset === viewportOffset) return { state, intent: 'none' };
      return {
        state: { ...state, cursor: newCursor, viewportOffset: newOffset,
          activeField: activeField === 'provider' && rows[newCursor].worker ? 'model' : activeField },
        intent: 'none',
      };
    }

    case 'tab': {
      let newField: ActiveField = 'model';
      if (activeField === 'model') newField = 'effort';
      if (activeField === 'effort' && !rows[cursor]?.worker) newField = 'provider';
      return { state: { ...state, activeField: newField }, intent: 'none' };
    }

    case 'right':
    case 'space':
    case 'left': {
      const row = rows[cursor];
      if (row === undefined) return { state, intent: 'none' };
      if (activeField === 'model' && lockedProviderFor(row, picker) !== undefined) {
        return { state: { ...state, lockedPress: true }, intent: 'none' };
      }
      const newRow = cycleField(row, activeField, key !== 'left', picker);
      return { state: { ...state, rows: replaceRow(rows, cursor, newRow) }, intent: 'none' };
    }

    case 'd': {
      if (n === 0) return { state, intent: 'none' };
      const row = rows[cursor];
      const newRow: AgentRow =
        activeField === 'effort'
          ? { ...row, configuredEffort: 'default' }
          : { ...row, configuredModel: 'default', configuredProvider: undefined, dormantModel: null };
      return {
        state: { ...state, rows: replaceRow(rows, cursor, newRow) },
        intent: 'none',
      };
    }

    case 'enter': {
      return { state, intent: 'save' };
    }

    case 'escape':
    case 'q':
    case 'ctrl-c': {
      return { state, intent: 'cancel' };
    }

    default: {
      return { state, intent: 'none' };
    }
  }
}
