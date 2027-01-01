/**
 * devflow agents — Manage per-agent model/effort assignments.
 *
 * CLI-layer module; core logic in src/core/agent-models.ts.
 * Never process.exit() inside a finally-guarded scope: it skips the finally
 *   (terminal.ts handles cleanup in Promise resolve, not process.exit).
 *
 * Branding note: "subswitch" must NEVER appear in user-visible strings.
 * User-facing vocabulary: "external model routing" / "Devflow proxy".
 *
 * Subcommands:
 *   devflow agents           → interactive TUI (requires TTY)
 *   devflow agents --list    → tabular list (safe in non-TTY)
 *   devflow agents --set <agent> --model <m> --effort <e>
 *   devflow agents --reset [--yes]
 *
 * D-WORKER-AGENTS: `memory` is a background worker, not an agent, and is
 * settable here as `--set memory` and as a row after the agents in `--list` and
 * the TUI. Its state is always 'worker'; its values are held to the worker
 * domain (Claude models and effort levels only) by validateWorkerValue.
 */

import { promises as fs } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { inspectRoutingBase, readProxyState, readRoutingBase, readRoutingProviders, readRoutingRules, recordTrustedEntries, resolveProxyBin, sameRoutingEntry } from '../../core/proxy-state.js';
import { classifyLiveRelay, classifyRelayVersion, verifyRelayIdentity, type RelayIdentity } from '../../core/relay-identity.js';
import { canLaunchRelayUpgrade, describeRelayUpgrade, isVersionHold } from '../../core/relay-upgrade.js';
import { readOverride, withBlockOff } from '../../core/proxy-providers-override.js';
import { wrapProviderHints } from '../agents-view/render.js';
import { peekDoctorMarker, readDoctorView } from '../../core/doctor-json.js';
import { showRoutingNotices } from '../../core/routing-notices.js';
import { launchProviderRefresh } from '../../provider-session-start.js';
import {
  countFallbackRuleSlots, deriveFallbackRules, describeFallbackRules, fallbackRuleInput, FALLBACK_SOURCE_PREFIX,
  gateNamedSources, MAX_ROUTING_RULES, parseFallbackList, parseLiveRedirectSources, parseTriggers,
  validateFallbackPrimary, validateFallbackTargets,
  type DeriveFallbackRulesInput, type FallbackRuleState, type FallbackTrigger,
} from '../../core/fallback-rules.js';
import { Command, Option } from 'commander';
import * as path from 'path';
import * as p from '@clack/prompts';
import color from 'picocolors';
import {
  EFFORT_INHERIT,
  EFFORT_LEVELS,
  LEGACY_AGENT_KEYS,
  WORKER_AGENTS,
  agentOnlyMapping,
  countHeldAgents,
  isEffortLevel,
  isWorkerAgent,
  readAgentMapping,
  saveAgentMapping,
  findAppliedExternalAgents,
  findUnappliedChoices,
  formatUnappliedChoices,
  reapplyAgentMappingLocked,
  type ReapplyResult,
  loadShippedAgentDefaults,
  readInstalledAgentNames,
  readInstalledFallbackUses,
  readAgentRelay,
  readAgentRelayProof,
  validateWorkerValue,
  type AgentMappingFile,
  type AgentMapping,
  type EffortLevel,
  type ShippedAgentDefault,
} from '../../core/agent-models.js';
import {
  isClaudeModelName,
  isDormantExternalModel,
} from '../../core/external-models.js';
import {
  classifyAgentState,
  formatEffortDisplay,
  AGENT_STATE_LABELS,
  type AgentState,
} from '../../core/agent-state.js';
import { isValidModelName } from '../../core/agent-frontmatter.js';
import { providerSignInLabel, readProviderView, type PickerProviderView, type ProviderSignInLabel, type ProviderView } from '../../core/provider-fallback.js';
import { proxyRefreshWaitOptions, proxyUpdateLockMessage, withProxyUpdateLock, type ProxyUpdateLock } from '../../core/proxy-update-lock.js';
import {
  asksForCursorRoute,
  CLAUDE_PROVIDER_LABEL,
  CURSOR_FALLBACK_GONE,
  CURSOR_ROUTE_GONE,
  isOptInProviderId,
  isRoutingProviderId,
  isSavedCursorChoice,
  QUALIFIED_MODEL_ID_RE,
  parseQualifiedModel,
  providerSetupLine,
  providerSetupLines,
  ROUTING_PROVIDERS,
  type RoutingProviderId,
} from '../../core/routing-providers.js';
import { getAllAgentNames } from '../../core/plugins.js';
import { getDevFlowDirectory } from '../../targets/claude-code/claude-paths.js';
import { getInstallTarget } from '../../targets/claude-code/install-targets.js';
import {
  buildRow,
  buildPickerAxes,
  computeViewportHeight,
  isDirtyModel,
  isDirtyEffort,
  persistedModelFor,
  persistedProviderFor,
  persistedEffortFor,
  type AgentsViewState,
  type AgentRow,
} from '../agents-view/index.js';
import { stripAnsi } from '../../hud/colors.js';
import {
  discoverExternalModels,
  getClaudeModelsCached,
  getExternalModelsCached,
  type ClaudeFallbackCatalog,
  providerOfEntry,
  providerOfName,
  type ExternalModelCatalog,
} from '../../core/model-discovery.js';
import { modelCacheDir } from '../../core/cache.js';
import { limitHere } from '../../core/windows-limits.js';
import { buildModelChoices } from '../../core/model-choices.js';

// ---------------------------------------------------------------------------
// Result type (local pattern)
// ---------------------------------------------------------------------------

type Result<T, E = string> = { ok: true; value: T } | { ok: false; error: E };

function Ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

function Err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

// ---------------------------------------------------------------------------
// Pure helper: validateSetArgs
// ---------------------------------------------------------------------------

export interface SetArgs {
  model?: string;
  provider?: string;
  effort?: string;
  fallback?: string;
  triggers?: string;
}

type SetModel = { readonly model?: string; readonly provider?: RoutingProviderId };
type ParsedSetArgs = SetModel & Pick<SetArgs, 'effort'> & {
  fallback?: readonly string[] | 'default';
  triggers?: readonly FallbackTrigger[] | 'default';
  warnings?: readonly string[];
};

interface SetContext {
  readonly entry?: AgentMapping;
  readonly relayVersion?: string | null;
  readonly shippedModel?: string;
  readonly claudeCatalog?: ClaudeFallbackCatalog;
  readonly view?: ReaderView;
}

/** D-FALLBACK-SAVE: Parse only the edited fields. Keep independent model and effort edits. */
function parseSetFallback(args: SetArgs, selection: SetModel, context: SetContext | undefined,
  catalog: ExternalModelCatalog, relayVersion: string | null): Result<ParsedSetArgs> {
  const { effort, fallback, triggers } = args;
  const { model } = selection;
  const patch: ParsedSetArgs = { ...selection, effort };
  if (fallback === 'default') {
    if (triggers !== undefined) return Err('Do not set --triggers when you clear the fallback.');
    return Ok({ ...patch, fallback });
  }
  const saved = context?.entry?.fallback;
  if (triggers !== undefined && fallback === undefined && saved === undefined) return Err('Set a fallback before you set --triggers.');
  if (fallback === undefined && (saved === undefined || (model === undefined && triggers === undefined))) return Ok(patch);
  if (fallback === undefined && model === undefined && triggers === 'default') return Ok({ ...patch, triggers });
  if (model === undefined && context?.entry !== undefined) {
    const pair = providerOfEntry(catalog, context.entry, relayVersion);
    if (pair.kind === 'mismatch' || pair.kind === 'unproven') {
      return Err('Set a Claude model before you edit the fallback. Devflow cannot verify the saved model and provider.');
    }
  }
  const primary = model === 'default' ? context?.shippedModel : model ?? context?.entry?.model ?? context?.shippedModel;
  if (isDormantExternalModel(model, false)) return Err('Set a Claude model or clear the fallback with --fallback default.');
  const check = validateFallbackPrimary(primary, context?.claudeCatalog ?? { known: false });
  if (!check.ok) return check;
  const warnings = [...check.value.warnings];
  if (fallback !== undefined) {
    const names = parseFallbackList(fallback);
    if (!names.ok) return names;
    const targets = validateFallbackTargets(names.value, catalog, context?.view);
    if (!targets.ok) return targets;
    warnings.push(...targets.value.warnings);
    patch.fallback = names.value;
  }
  if (triggers === 'default') patch.triggers = triggers;
  else if (triggers !== undefined) {
    const parsed = parseTriggers(triggers);
    if (!parsed.ok) return parsed;
    patch.triggers = parsed.value;
  }
  return Ok({ ...patch, warnings });
}

const INVALID_BARE_MODEL_NAME = 'Invalid model name. Model names must start with an alphanumeric character ' +
  'and contain only alphanumeric, dot, underscore, or hyphen characters (max 64 chars).';

const SET_PROVIDERS = ['claude', ...Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId)
  .filter(id => ROUTING_PROVIDERS[id].activation !== 'never')].join(', ');
const FILL_MODEL_CACHE = limitHere('routing') ?? 'To fill the model list, run `devflow proxy --enable`, then run this command again or open `devflow agents`.';

function validateAgentSetModel(selection: SetModel, catalog: ExternalModelCatalog, relayVersion: string | null): Result<SetModel> {
  const owner = providerOfEntry(catalog, selection, relayVersion);
  if (owner.kind === 'claude' || owner.kind === 'agreed') return Ok(selection);
  return Err(`Cannot verify the model provider. ${FILL_MODEL_CACHE}`);
}

/** D-MODEL-PROVIDER-PAIR: Resolve the input once. Persist only the catalog's exact line. */
function normalizeSetModel({ model, provider }: SetArgs, worker: boolean,
  catalog: ExternalModelCatalog, relayVersion: string | null): Result<SetModel> {
  if (model === undefined) {
    return provider === undefined ? Ok({}) : Err('Use --model with --provider.');
  }
  if (provider !== undefined && model === 'default') return Err('Do not use --provider with --model default.');
  const qualified = parseQualifiedModel(model);
  if (!qualified.ok) {
    if (qualified.error.kind === 'unknown-provider') {
      return Err(`Unknown model provider. Valid providers: ${SET_PROVIDERS}.`);
    }
    if (qualified.error.kind === 'invalid-id') {
      return Err('Invalid qualified model id. Use 1–128 letters, digits, dots, underscores, or hyphens. Start with a letter or digit.');
    }
    const scoped = provider !== undefined && provider !== 'claude' && !worker;
    if (scoped && !QUALIFIED_MODEL_ID_RE.test(model)) return Err('Invalid provider model name. Use a valid ID of up to 128 characters.');
    if (!scoped && !isValidModelName(model)) return Err(INVALID_BARE_MODEL_NAME);
  }

  if (worker) {
    if (provider !== undefined && provider !== 'claude') return Err('The memory worker only supports the claude provider.');
    const check = validateWorkerValue('model', model);
    return check.ok ? Ok({ model }) : check;
  }
  const claude = !qualified.ok && isClaudeModelName(model) && model !== 'inherit' && model !== 'claude-';
  if (provider === 'claude' && !claude) return Err('Set a Claude model with --provider claude.');
  if (model === 'default' || claude && (provider === undefined || provider === 'claude')) return Ok({ model });
  if (model === 'inherit') return Err('Set a Claude model or an external model from the model list.');
  if (provider !== undefined && (!isRoutingProviderId(provider) || ROUTING_PROVIDERS[provider].activation === 'never')) {
    return Err(`Provider ${stripAnsi(provider)} is not available. Valid providers: ${SET_PROVIDERS}.`);
  }
  if (qualified.ok && provider !== undefined && provider !== qualified.value.provider) {
    return Err('Use the same provider in --provider and the model qualifier.');
  }
  if (!catalog.known) return Err(FILL_MODEL_CACHE);

  const scope = qualified.ok ? qualified.value.provider : provider;
  const localName = qualified.ok ? qualified.value.id : model;
  const row = scope === undefined
    ? buildModelChoices(catalog, 'routable').find(choice => choice.modelLine === model)
    : buildModelChoices(catalog).find(choice => choice.provider === scope && choice.name === localName);
  if (row === undefined) {
    return Err(`Unknown model "${model}". Valid providers: ${SET_PROVIDERS}. Use --provider to select a provider's model.`);
  }
  return validateAgentSetModel({ model: row.modelLine, provider: row.provider }, catalog, relayVersion);
}

/**
 * Validate --set without discovery. An external edit requires a cached row, which
 * the command can read and then validate again (D-SET-FILLS-LIST).
 *
 * D-WORKER-AGENTS: Check workers against the worker domain, not the catalog.
 * D-SHIPPED-EFFORT: Agent effort `inherit` follows the session. `default`
 * clears the override and restores the shipped effort.
 */
export function validateSetArgs(
  args: SetArgs,
  catalog: ExternalModelCatalog = { known: false },
  agentName?: string,
  context?: SetContext,
): Result<ParsedSetArgs> {
  const { model, provider, effort, fallback, triggers } = args;
  if (model === undefined && provider === undefined && effort === undefined && fallback === undefined && triggers === undefined) {
    return Err('Specify at least one of --model, --effort, --fallback or --triggers');
  }

  const worker = agentName !== undefined && isWorkerAgent(agentName);
  if (worker && (fallback !== undefined || triggers !== undefined)) return Err('The memory worker does not support fallbacks or triggers.');
  const relayVersion = context?.relayVersion === undefined
    ? (catalog.known ? catalog.subswitchVersion : null) : context.relayVersion;
  const selection = normalizeSetModel(args, worker, catalog, relayVersion);
  if (!selection.ok) return selection;
  const parsed = parseSetFallback(args, selection.value, context, catalog, relayVersion);
  if (!parsed.ok) return parsed;

  if (effort !== undefined) {
    if (worker) {
      const check = validateWorkerValue('effort', effort);
      if (!check.ok) return Err(check.error);
    } else {
      const valid: string[] = ['default', ...EFFORT_LEVELS, EFFORT_INHERIT];
      if (!valid.includes(effort)) {
        return Err(
          `Unknown effort "${effort}". Valid: ${valid.join(', ')}`
        );
      }
    }
  }

  const entry = model === undefined ? context?.entry : selection.value;
  if (!worker && effort !== undefined && isEffortLevel(effort) && catalog.known && entry?.model !== undefined) {
    const owner = providerOfEntry(catalog, entry, relayVersion);
    if (owner.kind === 'agreed' || owner.kind === 'legacy') {
      const row = buildModelChoices(catalog, 'routable').find(choice => choice.modelLine === entry.model && choice.provider === owner.provider);
      if (row !== undefined && !row.efforts.includes(effort)) {
        const warning = `${row.modelLine} does not accept effort ${effort}. The relay uses its default.`;
        return Ok({ ...parsed.value, warnings: [...parsed.value.warnings ?? [], warning] });
      }
    }
  }
  return parsed;
}

type ReaderView = Awaited<ReturnType<typeof readProviderView>>;

/** Report the first reason from the shared provider view. */
function buildSetWarnings(selection: SetModel, catalog: ExternalModelCatalog, view: ReaderView, relayVersion: string | null): string[] {
  const owner = providerOfEntry(catalog, selection, relayVersion);
  if (owner.kind !== 'agreed') return [];

  const warnings: string[] = [];
  if (view.phase === 'disabled') {
    warnings.push(`External model saved — ${limitHere('routing') ?? 'inactive until you run devflow proxy --enable'}`);
  }

  const { provider } = owner;
  const row = view.providers[provider];
  if (row.usable || row.mode === 'never') return warnings;
  const { label, activation, signIn, quiet } = ROUTING_PROVIDERS[provider];
  const configured = view.configured.has(provider);
  const setup = providerSetupLine(provider, configured, row, true);
  if (row.mode === 'unknown') warnings.push(`${label} provider settings are unreadable.`);
  else if (setup !== null) warnings.push(setup);
  else if (!configured) warnings.push(`${label} has no routing block yet.`);
  else if (view.phase === 'disabled' && activation === 'block' && !quiet && signIn !== null) {
    warnings.push(`${label} sign-in is required. To sign in, run ${signIn}.`);
  }
  return warnings;
}

function providerUsability(view: ProviderView, catalog: ExternalModelCatalog): (model: string, provider?: RoutingProviderId) => boolean {
  return (model, savedProvider) => {
    const provider = savedProvider ?? providerOfName(catalog, model);
    return provider === null || view.usable.has(provider);
  };
}

// ---------------------------------------------------------------------------
// Pure helper: applySetMapping
// ---------------------------------------------------------------------------

/**
 * Return a new AgentMappingFile with the given model/effort applied to agentName.
 * 'default' clears the respective key.
 * Does not mutate the input mapping.
 */
export function applySetMapping(
  mapping: AgentMappingFile,
  agentName: string,
  args: ParsedSetArgs,
): AgentMappingFile {
  const existing: AgentMapping = { ...mapping.agents[agentName] };

  if (args.model !== undefined) {
    if (args.provider === undefined) delete existing.provider;
    else existing.provider = args.provider;
    if (args.model === 'default') {
      delete existing.model;
    } else {
      existing.model = args.model;
    }
  }

  if (args.effort !== undefined) {
    if (args.effort === 'default') {
      delete existing.effort;
    } else if (isEffortLevel(args.effort) || args.effort === EFFORT_INHERIT) {
      // SetArgs.effort is a string to keep the CLI entry type permissive;
      // validateSetArgs has already confirmed it is a level or the inherit sentinel.
      existing.effort = args.effort;
    }
  }

  if (args.fallback === 'default') {
    delete existing.fallback;
    delete existing.triggers;
  } else if (args.fallback !== undefined) existing.fallback = args.fallback;
  if (args.triggers === 'default') delete existing.triggers;
  else if (args.triggers !== undefined) existing.triggers = args.triggers;

  return { version: 1, agents: { ...mapping.agents, [agentName]: existing } };
}

// ---------------------------------------------------------------------------
// Pure helper: buildListRows
// ---------------------------------------------------------------------------

/** D-001: RowState uses AgentState from agent-state (single source of truth for both --list and TUI). */
export interface ListRow {
  name: string;
  defaultModel: string;
  configured: string;
  provider?: RoutingProviderId | 'claude';
  modelName?: string;
  /** The configured effort: a level, `inherit`, or 'default' when unset. */
  effort: string;
  /** The effort the shipped source carries, if any; shown as `default (<effort>)` when `effort` is 'default'. */
  shippedEffort?: EffortLevel;
  state: AgentState;
  mismatch?: true;
  routeRemoved?: true;
  signIn?: ProviderSignInLabel;
  fallback?: readonly string[];
  triggers?: readonly FallbackTrigger[];
  fallbackState?: FallbackRuleState;
}

export interface BuildListRowsInput {
  agentNames: string[];
  mapping: AgentMappingFile;
  installDir: string;
  shippedDefaults: Readonly<Record<string, ShippedAgentDefault>>;
  proxyEnabled: boolean;
  providerUsable?: (model: string, provider?: RoutingProviderId) => boolean;
  catalog?: ExternalModelCatalog;
  relayVersion?: string | null;
  providerSignIn?: (provider: RoutingProviderId) => ProviderSignInLabel;
  /** Agents whose installed file holds the saved external choice. */
  applied?: ReadonlyMap<string, string>;
  fallbackStates?: ReadonlyMap<string, FallbackRuleState>;
}

/**
 * Build list row data for each agent.
 * Uses readInstalledAgentNames for a single readdir (Foundation B).
 */
export async function buildListRows(
  input: BuildListRowsInput,
): Promise<ListRow[]> {
  const { agentNames, mapping, installDir, shippedDefaults, proxyEnabled, providerUsable, providerSignIn } = input;

  // Foundation B: one readdir replaces N fs.access calls.
  const installedNames = await readInstalledAgentNames(installDir);
  const catalog = input.catalog ?? { known: false };
  const byLine = new Map(buildModelChoices(catalog).map(choice => [choice.modelLine, choice]));

  const rows: ListRow[] = agentNames.map((name): ListRow => {
    const entry = mapping.agents[name];
    const configured = entry?.model ?? 'default';
    const effort = entry?.effort ?? 'default';
    const defaultModel = shippedDefaults[name]?.model ?? 'unknown';
    const shippedEffort = shippedDefaults[name]?.effort;
    const installed = installedNames.has(name);
    // inRegistry is always true here — agentNames comes from the registry.
    const pair = providerOfEntry(catalog, entry ?? {}, input.relayVersion);
    const rejected = pair.kind === 'mismatch' || pair.kind === 'unproven';
    const external = 'provider' in pair ? pair.provider ?? undefined : undefined;
    const savedProvider = entry?.provider;
    // Without the list of this relay, the installed file shows if the choice is in use.
    const inUse = pair.kind === 'unproven' && input.applied?.has(name) && typeof savedProvider === 'string' && isRoutingProviderId(savedProvider)
      ? { kind: 'agreed', provider: savedProvider } as const : pair;
    const classified = classifyAgentState({ configured, proxyEnabled, providerUsable, installed, inRegistry: true, pair: inUse });
    const waits = input.applied !== undefined && pair.kind !== 'claude' && !input.applied.has(name);
    const state = classified === 'active' && waits ? 'saved-inactive' : classified;
    const provider = pair.kind === 'claude' ? 'claude' : external ??
      (rejected && typeof savedProvider === 'string' && isRoutingProviderId(savedProvider) ? savedProvider : undefined);
    const choice = external === undefined ? undefined : byLine.get(configured);
    const routeRemoved = isSavedCursorChoice(entry ?? {});
    const signIn = external === undefined || routeRemoved ? undefined : providerSignIn?.(external);
    return { name, defaultModel, configured, provider, modelName: choice?.name, effort, shippedEffort, state,
      ...(pair.kind === 'mismatch' ? { mismatch: true } : {}),
      ...(routeRemoved ? { routeRemoved } : {}),
      ...(signIn === undefined ? {} : { signIn }),
      ...(rejected || entry?.fallback === undefined ? {} : { fallback: entry.fallback, triggers: entry.triggers,
        fallbackState: input.fallbackStates?.get(name) ?? { kind: proxyEnabled ? 'saved' : 'proxy off' } }),
    };
  });

  return rows;
}

/**
 * Build the list rows of the background workers (D-WORKER-AGENTS), which follow
 * the agent rows in `--list`.
 *
 * A worker has no installed agent file, so its row never consults the install
 * directory: its state is always 'worker', never classified (it can be neither
 * not installed nor dormant — validateSetArgs rejects an external model for a
 * worker). DEFAULT is the model WORKER_AGENTS ships and EFFORT shows the shipped
 * effort while unconfigured, the same convention as an agent row.
 *
 * Pure function, no I/O.
 */
export function buildWorkerListRows(mapping: AgentMappingFile): ListRow[] {
  return Object.entries(WORKER_AGENTS).map(([name, shipped]): ListRow => {
    const entry = mapping.agents[name];
    return {
      name,
      defaultModel: shipped.model,
      configured: entry?.model ?? 'default',
      provider: 'claude',
      effort: entry?.effort ?? 'default',
      shippedEffort: shipped.effort,
      state: 'worker',
    };
  });
}

// ---------------------------------------------------------------------------
// --list output formatting
// ---------------------------------------------------------------------------

/**
 * Width of the EFFORT column: the longest `default (<level>)` an unconfigured row
 * can show, derived from EFFORT_LEVELS so a new level cannot truncate the cell.
 */
const EFFORT_COLUMN_WIDTH = Math.max(
  ...EFFORT_LEVELS.map(level => formatEffortDisplay('default', level).length),
  EFFORT_INHERIT.length,
);

/** Narrowest the DEFAULT column of `--list` renders; it widens to fit a longer shipped default. */
const DEFAULT_COLUMN_MIN_WIDTH = 10;

/** Narrowest the MODEL column of `--list` renders; it widens to fit a longer model. */
const MODEL_COLUMN_MIN_WIDTH = 16;

function providerLabel(provider: ListRow['provider']): string {
  if (provider === undefined) return '—';
  return provider === 'claude' ? CLAUDE_PROVIDER_LABEL : ROUTING_PROVIDERS[provider].label;
}

function listModelLabel(row: ListRow): string {
  const model = stripAnsi(row.modelName ?? row.configured);
  if (row.routeRemoved) return `${model} (route removed)`;
  if (row.mismatch) return `${model} (mismatch)`;
  return row.signIn === undefined ? model : `${model} (${row.signIn})`;
}

export function formatListOutput(rows: ListRow[], proxyEnabled: boolean): string {
  const lines: string[] = [];
  const AGENT_W = 20;
  // DEFAULT and MODEL grow to the longest value in their column, so a full
  // model identifier (the memory worker ships claude-sonnet-5-5; a user maps
  // claude-sonnet-4-6) is shown whole, not cut to a fixed width and read as a
  // different model.
  const DEFAULT_W = Math.max(
    DEFAULT_COLUMN_MIN_WIDTH,
    ...rows.map(row => stripAnsi(row.defaultModel).length),
  );
  const MODEL_W = Math.max(
    MODEL_COLUMN_MIN_WIDTH,
    ...rows.map(row => listModelLabel(row).length),
  );
  const EFFORT_W = EFFORT_COLUMN_WIDTH;
  const PROVIDER_W = Math.max('PROVIDER'.length, ...rows.map(row => providerLabel(row.provider).length));

  // Header
  lines.push(
    [
      color.gray('AGENT'.padEnd(AGENT_W)),
      color.gray('DEFAULT'.padEnd(DEFAULT_W)),
      color.gray('PROVIDER'.padEnd(PROVIDER_W)),
      color.gray('MODEL'.padEnd(MODEL_W)),
      color.gray('EFFORT'.padEnd(EFFORT_W)),
      color.gray('STATE'),
    ].join('  ')
  );

  // Rows
  for (const row of rows) {
    let stateStr: string;
    switch (row.state) {
      case 'active':
        stateStr = color.green(AGENT_STATE_LABELS['active']);
        break;
      case 'saved-inactive':
        // Compose the report-surface detail suffix for --list only.
        // The TUI STATE column stays bare 'saved-inactive' (width math assumes 14).
        stateStr = color.yellow(AGENT_STATE_LABELS['saved-inactive'] + (proxyEnabled ? '' : ' (proxy off)'));
        break;
      case 'not-installed':
        stateStr = color.dim(AGENT_STATE_LABELS['not-installed']);
        break;
      case 'unknown':
        stateStr = color.dim(AGENT_STATE_LABELS['unknown']);
        break;
      case 'worker':
        stateStr = color.dim(AGENT_STATE_LABELS['worker']);
        break;
      default: {
        const _: never = row.state;
        void _;
        stateStr = '';
      }
    }

    // Strip escape sequences from all user-derived fields before column
    // arithmetic and terminal output to prevent injection via model IDs.
    lines.push(
      [
        stripAnsi(row.name).padEnd(AGENT_W).slice(0, AGENT_W),
        stripAnsi(row.defaultModel).padEnd(DEFAULT_W).slice(0, DEFAULT_W),
        providerLabel(row.provider).padEnd(PROVIDER_W),
        listModelLabel(row).padEnd(MODEL_W),
        stripAnsi(formatEffortDisplay(row.effort, row.shippedEffort)).padEnd(EFFORT_W).slice(0, EFFORT_W),
        stateStr,
      ].join('  ')
    );
  }

  // The footer counts agent rows only: a worker row is neither installed nor
  // not installed, and configuring it changes no agent (D-WORKER-AGENTS).
  const agentRows = rows.filter(r => r.state !== 'worker');
  const installed = agentRows.filter(r => r.state !== 'not-installed').length;
  const configured = agentRows.filter(r => r.configured !== 'default' || r.effort !== 'default').length;
  const proxyLabel = proxyEnabled ? color.green('enabled') : color.yellow('disabled');
  lines.push('');
  lines.push(
    `${installed}/${agentRows.length} installed · ${configured} configured · proxy: ${proxyLabel}`
  );

  const fallbacks = rows.flatMap(({ name, fallback, triggers, fallbackState }) => {
    if (fallback === undefined || fallbackState === undefined) return [];
    const triggerText = triggers === undefined ? '' : ` (triggers: ${triggers.join(',')})`;
    const state = fallbackState.kind === 'dropped' ? `dropped: ${fallbackState.reason}` : fallbackState.kind;
    return [`${stripAnsi(name)}: ${fallback.join(',')}${triggerText} — ${state}`];
  });
  if (fallbacks.length > 0) lines.push('', 'Fallbacks', ...fallbacks);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Catalog source selector
// ---------------------------------------------------------------------------

/**
 * Return the synchronous model catalog for the interactive TUI.
 *
 * Proxy-off path: cache-only, zero spawns (getExternalModelsCached).
 *   This is the same source as --set, preserving the
 *   configure-first-then-enable flow for dormant GPT mappings.
 * Proxy-on path: returns {known:false}; the caller starts async discovery
 *   via discoverExternalModels so the spinner can overlap TUI init.
 *
 * Exported as a testable seam: allows tests to assert that the proxy-off
 * path reads from the cache rather than returning a hard-coded {known:false}.
 */
export function selectCatalog(view: Pick<ProviderView, 'phase'>, cacheDir: string): ExternalModelCatalog {
  if (view.phase !== 'disabled') return { known: false };
  return getExternalModelsCached(cacheDir);
}

// ---------------------------------------------------------------------------
// TUI state builder
// ---------------------------------------------------------------------------

/** Build picker axes once before the pure keypress loop. */
async function buildTuiState(
  agentNames: string[],
  mapping: AgentMappingFile,
  shippedDefaults: Readonly<Record<string, ShippedAgentDefault>>,
  view: PickerProviderView,
  catalog: ExternalModelCatalog,
  installDir: string,
  restartHints: readonly string[] | undefined,
  relayOutdated: boolean,
  relayVersion?: string | null,
): Promise<AgentsViewState> {
  const proxyEnabled = view.phase !== 'disabled';
  const picker = buildPickerAxes(catalog, view.offered);
  const providerHint = [
    ...(restartHints ?? []),
    ...providerSetupLines(view.configured, view.providers),
  ];

  // Foundation B: one readdir for install state of all agents.
  const installedNames = await readInstalledAgentNames(installDir);

  // Registry rows (in sorted order)
  const registrySet = new Set(agentNames);
  const rows: AgentRow[] = agentNames.map(name => {
    const entry = mapping.agents[name];
    return buildRow({
      name,
      shippedDefault: shippedDefaults[name]?.model ?? 'unknown',
      shippedEffort: shippedDefaults[name]?.effort,
      savedModel: entry?.model,
      savedPair: providerOfEntry(catalog, entry ?? {}, relayVersion),
      savedProvider: typeof entry?.provider === 'string' && isRoutingProviderId(entry.provider) ? entry.provider : undefined,
      savedEffort: entry?.effort,
      proxyEnabled,
      installed: installedNames.has(name),
      inRegistry: true,
    });
  });

  // Worker rows (D-WORKER-AGENTS) follow the agents. A worker has no installed
  // file and takes only the worker value domain, so it is built with its own
  // shipped defaults and never classified as an orphan (state 'unknown').
  for (const [workerName, shipped] of Object.entries(WORKER_AGENTS)) {
    const entry = mapping.agents[workerName];
    rows.push(buildRow({
      name: workerName,
      shippedDefault: shipped.model,
      shippedEffort: shipped.effort,
      savedModel: entry?.model,
      savedEffort: entry?.effort,
      proxyEnabled,
      installed: false,
      inRegistry: false,
      worker: true,
    }));
  }

  // Orphan rows: agent keys in agent-models.json not present in the registry.
  // Appended at the end so they are visually separated from known agents.
  // agentOnlyMapping leaves out the worker keys, which have their own rows above.
  const agentEntries = agentOnlyMapping(mapping);
  for (const orphanKey of Object.keys(agentEntries)) {
    if (registrySet.has(orphanKey)) continue;
    const entry = agentEntries[orphanKey];
    rows.push(buildRow({
      name: orphanKey,
      shippedDefault: 'unknown',
      savedModel: entry?.model,
      savedPair: providerOfEntry(catalog, entry ?? {}, relayVersion),
      savedProvider: typeof entry?.provider === 'string' && isRoutingProviderId(entry.provider) ? entry.provider : undefined,
      savedEffort: entry?.effort,
      proxyEnabled,
      installed: installedNames.has(orphanKey),
      inRegistry: false,
    }));
  }

  const terminalRows = process.stdout.rows ?? 24;
  return {
    rows,
    cursor: 0,
    activeField: 'provider',
    viewportOffset: 0,
    viewportHeight: computeViewportHeight(terminalRows, wrapProviderHints(providerHint, process.stdout.columns ?? 80, terminalRows).length),
    proxyEnabled,
    providerUsable: providerUsability(view, catalog),
    providerSignIn: provider => providerSignInLabel(provider, view.providers[provider].evidence),
    ...(proxyEnabled && relayOutdated ? { relayOutdated } : {}),
    picker,
    providerHint,
  };
}

// ---------------------------------------------------------------------------
// mergeTuiRowsIntoMapping — pure helper (Fix 2)
// ---------------------------------------------------------------------------

/** @D-AGENT-ROW-DELTA Keep concurrent values and skip an entire row on conflict. */
export function mergeTuiRowsIntoMapping(
  rows: readonly AgentRow[],
  snapshot: AgentMappingFile,
  current: AgentMappingFile,
): { mapping: AgentMappingFile; conflicts: string[]; clearedFallbacks: string[] } {
  const newAgents: Record<string, AgentMapping> = { ...current.agents };
  const conflicts: string[] = [];
  const clearedFallbacks: string[] = [];
  let changed = false;

  for (const row of rows) {
    const modelDirty = isDirtyModel(row);
    const effortDirty = isDirtyEffort(row);
    if (!modelDirty && !effortDirty) continue;

    const base = snapshot.agents[row.name];
    const live = current.agents[row.name];
    if (!isDeepStrictEqual(base, live)) {
      conflicts.push(row.name);
      continue;
    }
    changed = true;
    const entry: AgentMapping = { ...live };

    if (modelDirty) {
      delete entry.provider;
      const persistedModel = persistedModelFor(row);
      if (persistedModel === 'default') {
        delete entry.model;
      } else {
        entry.model = persistedModel;
        const provider = persistedProviderFor(row);
        if (provider !== undefined) entry.provider = provider;
      }
      /** D-FALLBACK-TUI: Only an edited external primary clears the fallback fields. */
      if (entry.fallback !== undefined && isDormantExternalModel(entry.model, false)) {
        delete entry.fallback;
        delete entry.triggers;
        clearedFallbacks.push(row.name);
      }
    }
    if (effortDirty) {
      const persistedEffort = persistedEffortFor(row);
      if (persistedEffort === 'default') {
        delete entry.effort;
      } else {
        entry.effort = persistedEffort;
      }
    }

    // Remove empty entries (no model, no effort → no deviation from defaults)
    if (Object.keys(entry).length === 0) {
      delete newAgents[row.name];
    } else {
      newAgents[row.name] = entry;
    }
  }

  return { mapping: changed ? { version: 1, agents: newAgents } : current, conflicts, clearedFallbacks };
}

function hasAgentFallback(mapping: AgentMappingFile, names: readonly string[]): boolean {
  return names.some(name => mapping.agents[name]?.fallback !== undefined);
}

type FallbackContext = Pick<DeriveFallbackRulesInput, 'agentNames' | 'shippedDefaults' | 'claudeCatalog'>;

/** D-FALLBACK-SAVE: Use the same bounded routing snapshot for capacity, collisions and reapply. */
function readFallbackRouting(devflowDir: string, installDir: string) {
  const base = readRoutingBase(devflowDir);
  const rules = readRoutingRules(devflowDir, base);
  const redirects = rules.ok && typeof rules.value === 'object' && rules.value !== null && !Array.isArray(rules.value)
    ? Object.fromEntries(Object.entries(rules.value)) as Readonly<Record<string, unknown>> : {};
  const ownedNames = new Set(Object.keys(redirects).filter(name => name.startsWith(FALLBACK_SOURCE_PREFIX)));
  const routing = inspectRoutingBase(base);
  return {
    base, rules, redirects, ownedNames,
    existingRedirects: rules.ok ? rules.value : null,
    ...readInstalledFallbackUses(installDir, ownedNames),
    proposedBlocks: routing.ok ? routing.value.enabled : new Set<never>(),
    providerAliases: routing.ok ? routing.value.providerAliases : undefined,
    codexIngressAliases: routing.ok ? routing.value.codexIngressAliases : undefined,
    routes: routing.ok ? routing.value.routes : undefined,
  };
}

function ruleDeriveInput(context: FallbackContext, mapping: AgentMappingFile, view: ReaderView,
  externalCatalog: ExternalModelCatalog, routing: ReturnType<typeof readFallbackRouting>): DeriveFallbackRulesInput {
  const providerModes = Object.fromEntries(Object.entries(view.providers).map(([id, row]) => [id, row.mode]));
  return { ...context, ...routing, mapping: agentOnlyMapping(mapping), externalCatalog, providerModes, authorized: view.authorized };
}

interface AgentUpdate {
  readonly handle: ProxyUpdateLock;
  readonly listener: RelayIdentity | undefined;
  readonly mapping: AgentMappingFile;
  readonly view: ReaderView;
  readonly catalog: ExternalModelCatalog;
  readonly agentNames: readonly string[];
  readonly getFallbackContext: () => Promise<FallbackContext>;
}

interface SavedAgentUpdate {
  readonly reapply: Result<ReapplyResult>;
  readonly refresh: boolean;
}

const AGENT_UPDATE_BUSY = Symbol('agent update lock busy');
type AgentUpdateResult<T> = Result<T, string | typeof AGENT_UPDATE_BUSY>;

/** @D-AGENT-SAVE-LOCK Read the shared inputs only after the lock is held. */
async function withAgentUpdate(devflowDir: string, claudeDir: string,
  edit: (update: AgentUpdate) => Promise<Result<SavedAgentUpdate>>): Promise<AgentUpdateResult<ReapplyResult>> {
  try {
    await fs.mkdir(devflowDir, { recursive: true, mode: 0o700 });
  } catch {
    return Err(proxyUpdateLockMessage('lock-io'));
  }
  const result = await withProxyUpdateLock(devflowDir, proxyRefreshWaitOptions(p.log.info), async handle => {
    const mapping = await readAgentMapping(devflowDir, { onWarning: p.log.warn });
    if (!mapping.ok) return Err(`Failed to read agent mapping: ${mapping.error}`);
    const view = await readProviderView(devflowDir);
    const cacheDir = modelCacheDir(devflowDir);
    const listener = view.phase === 'disabled' ? undefined : await readAgentRelayProof(devflowDir);
    const catalog = getExternalModelsCached(cacheDir, listener?.version ?? undefined, { displayFallback: true });
    const agentNames = getAllAgentNames();
    let fallbackContext: Promise<FallbackContext> | undefined;
    const getFallbackContext = () => fallbackContext ??= loadShippedAgentDefaults(undefined, { onWarning: p.log.warn })
      .then(shippedDefaults => ({ agentNames, shippedDefaults, claudeCatalog: getClaudeModelsCached(cacheDir) }));
    return edit({ handle, listener, mapping: mapping.value, view, catalog, agentNames, getFallbackContext });
  });
  if (!result.ok) return Err(result.error === 'busy' ? AGENT_UPDATE_BUSY : proxyUpdateLockMessage(result.error));
  if (!result.value.ok) return result.value;
  if (result.value.value.refresh) {
    await showRoutingNotices(devflowDir, p.log.warn);
    /** D-FALLBACK-SAVE: The child takes its own lock and reads the latest data. Launch only after release. */
    const { cliPath } = recordTrustedEntries();
    if (cliPath !== null) {
      try {
        launchProviderRefresh(cliPath, devflowDir, claudeDir, false, () => { /* The next session checks again. */ });
        p.log.info('Saved. Devflow requested a background refresh. Check with `devflow agents --list`.');
      } catch { /* A failed launch does not undo a save. */ }
    }
  }
  return result.value.value.reapply;
}

/** D-FALLBACK-LIVE-GATE: The saved rule and current listener must agree. */
function readSavedNamedSources(proof: RelayIdentity | undefined, candidates: ReadonlyMap<string, string>,
  redirects: Readonly<Record<string, unknown>>): ReadonlyMap<string, string> | undefined {
  if (proof?.relayClass !== 'capable') return undefined;
  return gateNamedSources({ agentSources: candidates, committedRules: redirects, relayClass: proof.relayClass,
    live: parseLiveRedirectSources(proof.health) });
}

async function saveAndReapply(update: AgentUpdate, installDir: string, mapping: AgentMappingFile,
  admissionAgent?: string): Promise<Result<SavedAgentUpdate>> {
  const { handle, catalog, agentNames, listener } = update;
  const relayVersion = listener?.version;
  const proxyEnabled = update.view.phase !== 'disabled';
  const hasFallback = hasAgentFallback(mapping, agentNames);
  const context = hasFallback || hasAgentFallback(update.mapping, agentNames) ? await update.getFallbackContext() : undefined;
  const changed = context === undefined ? [] : agentNames.filter(name => {
    const { shippedDefaults, claudeCatalog } = context;
    const shippedModel = shippedDefaults[name]?.model;
    return !isDeepStrictEqual(fallbackRuleInput(update.mapping.agents[name], shippedModel, claudeCatalog, catalog, relayVersion),
      fallbackRuleInput(mapping.agents[name], shippedModel, claudeCatalog, catalog, relayVersion));
  });
  let proof: {
    base: ReturnType<typeof readRoutingBase>;
    named?: ReadonlyMap<string, string>;
    installedCandidates: ReadonlySet<string>;
    retained: ReadonlyMap<string, string>;
  } | undefined;
  const checkCap = admissionAgent !== undefined && changed.includes(admissionAgent) && mapping.agents[admissionAgent]?.fallback !== undefined;
  const routing = context !== undefined && hasFallback && (checkCap || proxyEnabled) ? readFallbackRouting(handle.devflowDir, installDir) : undefined;

  const currentRelayCapable = listener?.relayClass === 'capable' && listener.nonce !== undefined;
  const view = { ...update.view, ...update.view.at(Date.now()) };
  if (routing !== undefined && context !== undefined) {
    const inputs = { ...ruleDeriveInput(context, mapping, view, catalog, routing), relayVersion };
    if (checkCap) {
      if (!routing.rules.ok) return Err('Cannot read the routing rules to check the fallback limit.');
      const count = countFallbackRuleSlots(inputs);
      if (count > MAX_ROUTING_RULES) return Err(`This edit needs ${count} routing rules. The limit is ${MAX_ROUTING_RULES}.`);
    }
    if (proxyEnabled && routing.ownedNames.size > 0) {
      const { agentSources, retainedAgentSources } = deriveFallbackRules({ ...inputs,
        authorized: currentRelayCapable ? inputs.authorized : new Set() });
      const candidates = new Map([...agentSources].filter(([, source]) => Object.hasOwn(routing.redirects, source)));
      const installedCandidates = new Set([...candidates].filter(([name, source]) => routing.installedAgentSources.get(name) === source).map(([name]) => name));
      proof = { base: routing.base, installedCandidates, retained: retainedAgentSources,
        named: readSavedNamedSources(listener, candidates, routing.redirects) };
    }
  }
  if (mapping !== update.mapping) {
    const saved = await saveAgentMapping(handle.devflowDir, mapping, handle);
    if (!saved.ok) return Err(`Failed to save mapping: ${saved.error}`);
  }
  // D-FALLBACK-LIVE-GATE: Drop the health proof if a file edit changed its premise.
  const currentRules = proof !== undefined && sameRoutingEntry(proof.base, readRoutingBase(handle.devflowDir)) ? proof : undefined;
  const namedSources = currentRules?.named;
  const result = await reapplyAgentMappingLocked(handle, {
    devflowDir: handle.devflowDir, installDir, proxyEnabled, view, catalog, relayVersion, mapping, namedSources, currentRelayCapable, retainedAgentSources: currentRules?.retained,
    shippedDefaults: context?.shippedDefaults,
  });
  for (const warning of result.warnings) p.log.warn(warning);
  const reapply = result.failed.length > 0 || result.refusedFolders.length > 0
    ? Err('Devflow could not apply the saved mapping.') : Ok(result);
  // Recover only if the save rewrote a model that had an installed candidate but no current proof.
  const demoted = result.updatedModel.some(name => proof?.installedCandidates.has(name) === true && !namedSources?.has(name));
  const missingProviderBlock = agentNames.some(name => {
    const next = mapping.agents[name];
    const prior = update.mapping.agents[name];
    if (next === undefined || (next.model === prior?.model && next.provider === prior?.provider)) return false;
    const pair = providerOfEntry(catalog, next, relayVersion);
    return 'provider' in pair && pair.provider !== null && isOptInProviderId(pair.provider) && !view.configured.has(pair.provider);
  });
  return Ok({ reapply, refresh: proxyEnabled && (changed.length > 0 || demoted || missingProviderBlock) });
}

function reportUpdate(result: AgentUpdateResult<ReapplyResult>, reset = false): void {
  if (!result.ok) {
    p.log.error(result.error === AGENT_UPDATE_BUSY ? proxyUpdateLockMessage('busy') : result.error);
    process.exitCode = 1;
    return;
  }
  const { updated, unchanged } = result.value;
  const count = color.green(String(updated.length));
  const agents = updated.length === 1 ? 'agent' : 'agents';
  p.outro(reset
    ? `Reset complete. Updated ${count} ${agents}.`
    : `Updated ${count} ${agents}, ${color.dim(`${unchanged.length} unchanged`)}.`);
}

function applyTuiSave(
  tuiState: AgentsViewState,
  snapshot: AgentMappingFile,
  devflowDir: string,
  claudeDir: string,
  installDir: string,
): Promise<AgentUpdateResult<ReapplyResult>> {
  return withAgentUpdate(devflowDir, claudeDir, async update => {
    const { mapping, conflicts, clearedFallbacks } = mergeTuiRowsIntoMapping(tuiState.rows, snapshot, update.mapping);
    for (const name of conflicts) p.log.warn(`${stripAnsi(name)} changed since the editor opened. Kept the current value.`);
    const result = await saveAndReapply(update, installDir, mapping);
    if (!result.ok) return result;
    for (const name of clearedFallbacks) p.log.info(`Cleared the fallback for ${stripAnsi(name)}.`);
    if (result.value.reapply.ok && conflicts.length > 0) {
      return Ok({ ...result.value, reapply: Err('Devflow skipped conflicting rows.') });
    }
    return result;
  });
}

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

interface AgentsOptions extends Omit<SetArgs, 'provider'> {
  list?: boolean;
  set?: string;
  reset?: boolean;
  yes?: boolean;
  /** False means the flag occurred more than once. */
  provider?: string | false;
}

function checkSetProvider({ provider, model, fallback, set, reset, list }: AgentsOptions): Result<string | undefined> {
  // D-CURSOR-ROUTE-GONE: Refuse before any read, so that the refusal changes no file.
  if (set && !reset && !list) {
    if (asksForCursorRoute(model, provider)) return Err(CURSOR_ROUTE_GONE);
    if (fallback?.split(',').some(name => asksForCursorRoute(name.trim(), undefined))) return Err(CURSOR_FALLBACK_GONE);
  }
  if (provider === undefined) return Ok(undefined);
  if (provider === false) return Err('Use --provider only once.');
  if (!set || reset || list) return Err('Use --provider only with --set.');
  if (provider !== 'claude' && !isRoutingProviderId(provider)) return Err(`Unknown provider. Valid providers: ${SET_PROVIDERS}.`);
  return Ok(provider);
}

export const agentsCommand = new Command('agents')
  .description(
    'Manage per-agent model/effort assignments for external model routing'
  )
  .option('--list', 'List all agents with their current configuration')
  .option('--set <agent>', 'Set options for a specific agent')
  .option('--fallback <models>', 'Set 1 to 3 bare or routed fallback model names, or default to clear (use with --set)')
  .option('--triggers <triggers>', 'Set limit with optional overload and server_error, or default to clear (use with --set)')
  .option('--model <model>', 'Model to assign (use with --set)')
  .option('--provider <id>', `Select the model provider (use with --set): ${SET_PROVIDERS}`,
    (value: string, previous: string | false | undefined) => previous === undefined ? value : false)
  .addOption(new Option('--allow-paid').hideHelp())
  .option(
    '--effort <level>',
    `Effort level to assign (use with --set): ${EFFORT_LEVELS.join(', ')}, ` +
    `default (use the shipped effort), or ${EFFORT_INHERIT} (drop the effort line, follow the session)`,
  )
  .option('--reset', 'Clear all agent customisations and restore defaults')
  .option('--yes', 'Skip confirmation prompt (use with --reset)')
  .action(async (options: AgentsOptions) => {
    const setProvider = checkSetProvider(options);
    if (!setProvider.ok) {
      p.log.error(setProvider.error);
      process.exitCode = 1;
      return;
    }
    const { claudeDir, agentsDir: installDir } = getInstallTarget();
    const devflowDir = getDevFlowDirectory();
    // Cache directory for model discovery — authoritative path from cache.ts.
    const cacheDir = modelCacheDir(devflowDir);
    // Log path mirrors proxy.ts for unified proxy diagnostics.
    const logPath = path.join(devflowDir, 'logs', 'proxy.log');

    // ── --reset ─────────────────────────────────────────────────────────────
    if (!options.list && options.reset) {
      const isInteractive =
        process.stdin.isTTY && process.stdout.isTTY;

      let confirmed: boolean;
      if (options.yes) {
        confirmed = true;
      } else if (!isInteractive) {
        p.log.error(
          'Non-TTY environment: pass --yes to confirm reset without a prompt.'
        );
        process.exitCode = 1;
        return;
      } else {
        const answer = await p.confirm({
          message:
            'Reset all agent options to the shipped defaults?',
          initialValue: false,
        });
        if (p.isCancel(answer)) {
          p.outro(color.dim('Cancelled.'));
          return;
        }
        confirmed = answer as boolean;
      }

      if (!confirmed) {
        p.outro(color.dim('No changes made.'));
        return;
      }

      const result = await withAgentUpdate(devflowDir, claudeDir, update => saveAndReapply(update, installDir, { version: 1, agents: {} }));
      reportUpdate(result, true);
      return;
    }

    // ── --set ────────────────────────────────────────────────────────────────
    if (!options.list && options.set) {
      // Transparently rewrite legacy agent names to their canonical counterparts,
      // mirroring how parsePluginSelection handles legacy plugin names.
      let agentName = options.set;
      if (Object.hasOwn(LEGACY_AGENT_KEYS, agentName)) {
        const canonical = LEGACY_AGENT_KEYS[agentName] as string;
        p.log.info(`Agent '${agentName}' has been renamed to '${canonical}' — using canonical name.`);
        agentName = canonical;
      }

      let needsModelList = false;
      const applySet = () => withAgentUpdate(devflowDir, claudeDir, async update => {
        const { mapping, catalog, view } = update;
        const allKnown = new Set([...update.agentNames, ...Object.keys(WORKER_AGENTS), ...Object.keys(mapping.agents)]);
        if (!allKnown.has(agentName)) {
          return Err(`Unknown agent "${stripAnsi(agentName)}". Valid: ${[...allKnown].sort().join(', ')}`);
        }
        const entry = mapping.agents[agentName];
        const worker = isWorkerAgent(agentName);
        const fallback = !worker && (options.fallback !== undefined && options.fallback !== 'default' || entry?.fallback !== undefined)
          ? await update.getFallbackContext() : undefined;
        let relayVersion = update.listener?.version ?? null;
        if (relayVersion === null && catalog.known && !worker
          && (options.model !== undefined || options.effort !== undefined && entry?.model !== undefined)) {
          // Without a listener, compare against the installed relay. This reads package metadata only.
          const runtime = await resolveProxyBin();
          if (runtime.ok) relayVersion = runtime.value.version ?? null;
        }
        const validation = validateSetArgs({ ...options, provider: setProvider.value }, catalog, agentName, {
          entry, relayVersion, shippedModel: fallback?.shippedDefaults[agentName]?.model, claudeCatalog: fallback?.claudeCatalog, view,
        });
        if (!validation.ok) {
          // With the proxy taken as off, the shared check says only if the name is external.
          needsModelList = !worker && isDormantExternalModel(options.model, false) && update.listener !== undefined &&
            !getExternalModelsCached(cacheDir, update.listener.version ?? undefined).known;
          return validation;
        }

        const saved = await saveAndReapply(update, installDir, applySetMapping(mapping, agentName, validation.value), agentName);
        if (!saved.ok) return saved;
        const { model, warnings } = validation.value;
        for (const warning of warnings ?? []) p.log.warn(warning);
        if (model !== undefined && !isWorkerAgent(agentName)) {
          for (const warning of buildSetWarnings(validation.value, catalog, view, relayVersion)) p.log.warn(warning);
        }
        /** D-FALLBACK-MESSAGES: Disclose what the fallback receives and when a clear applies. */
        if (options.fallback !== undefined) {
          p.log.info('The fallback provider receives the full request, pictures too.');
          p.log.info('Overload and server_error make a fallback more frequent.');
          p.log.info('A clear stops the fallback for new sessions.');
          if (options.fallback !== 'default' && view.phase === 'disabled') p.log.info('The fallback turns on when the proxy is on.');
        }
        return saved;
      });
      let result = await applySet();
      /**
       * D-SET-FILLS-LIST: The input was refused, and the cache has no list for the relay that runs.
       * Read the list and try once more, so a script needs no terminal picker. A refused input saved
       * nothing. The read can take some seconds, so it holds no update lock.
       */
      if (needsModelList && (await discoverExternalModels(cacheDir, logPath)).known) result = await applySet();
      reportUpdate(result);
      return;
    }

    const mappingResult = await readAgentMapping(devflowDir, { onWarning: p.log.warn });
    if (!mappingResult.ok) {
      p.log.error(`Failed to read agent mapping: ${mappingResult.error}`);
      process.exitCode = 1;
      return;
    }
    const mapping = mappingResult.value;
    const view = await readProviderView(devflowDir);
    const proxyEnabled = view.phase !== 'disabled';
    const shippedDefaults = await loadShippedAgentDefaults(undefined, { onWarning: p.log.warn });
    const agentNames = getAllAgentNames().sort();

    // ── Bare `devflow agents` ────────────────────────────────────────────────
    const isInteractive = process.stdin.isTTY && process.stdout.isTTY;

    if (options.list || !isInteractive) {
      const relayVersion = proxyEnabled ? (await readAgentRelay(devflowDir))?.version : undefined;
      const catalog = getExternalModelsCached(cacheDir, relayVersion ?? undefined, { displayFallback: true });
      const fallbackStates = proxyEnabled && hasAgentFallback(mapping, agentNames)
        ? describeFallbackRules({ ...ruleDeriveInput({ agentNames, shippedDefaults, claudeCatalog: getClaudeModelsCached(cacheDir) },
          mapping, view, catalog, readFallbackRouting(devflowDir, installDir)), relayVersion }) : undefined;
      const rows = await buildListRows({
        agentNames, mapping, installDir, shippedDefaults, proxyEnabled, providerUsable: providerUsability(view, catalog),
        providerSignIn: provider => providerSignInLabel(provider, view.providers[provider].evidence),
        catalog, relayVersion, fallbackStates, applied: await findAppliedExternalAgents(installDir, mapping),
      });
      process.stdout.write(formatListOutput([...rows, ...buildWorkerListRows(mapping)], proxyEnabled) + '\n');
      if (view.fallbackRuleWarning !== undefined) process.stdout.write(`${view.fallbackRuleWarning}\n`);
      const unapplied = await findUnappliedChoices({ installDir, devflowDir, mapping, view, catalog, relayVersion });
      for (const line of formatUnappliedChoices(unapplied)) process.stdout.write(`${line}\n`);
      if (options.list) return;
      process.stderr.write(
        'Note: interactive view requires a terminal. Use --list for non-TTY output.\n'
      );
      process.exitCode = 1;
      return;
    }

    // Interactive TUI
    //
    // D-MODEL-CHOICES: Read the catalog, listener and sign-in in parallel.
    // With the proxy on, the picker always reads the live list. Proxy off reads the cache only.
    const installedRelay = proxyEnabled ? resolveProxyBin() : undefined;
    const pickerRead = Promise.all([
      installedRelay !== undefined
        ? discoverExternalModels(cacheDir, logPath, { resolveProxyBin: () => installedRelay, bypassCache: true })
        : selectCatalog(view, cacheDir),
      proxyEnabled ? readProxyState(devflowDir).then(async proxy => {
        if (!proxy.ok || !proxy.value.enabled) return undefined;
        const { port, binPath, configPath } = proxy.value;
        return { binPath, configPath, proof: await verifyRelayIdentity(port, undefined, 2_000) };
      }) : undefined,
      installedRelay,
      installedRelay?.then(runtime => {
        if (!runtime.ok || !inspectRoutingBase(readRoutingBase(devflowDir)).ok) return undefined;
        if (peekDoctorMarker(devflowDir) !== 'free') return undefined;
        return readDoctorView({ binPath: runtime.value.binPath, configPath: path.join(devflowDir, 'proxy-routing.json'), devflowDir });
      }),
    ]);

    p.intro(color.bgCyan(color.black(' Devflow Agents ')));

    // Show a spinner only if the reads take more than 250 ms.
    const DISCOVERY_SPINNER_DELAY_MS = 250;
    let opened: Awaited<typeof pickerRead>;
    type RaceResult =
      | { kind: 'done'; opened: Awaited<typeof pickerRead> }
      | { kind: 'timeout' };
    // Capture the timer so we can clear it on the fast path. Without
    // clearTimeout, a fast cache hit leaves a 250ms handle pending and keeps
    // the event loop alive after the TUI resolves.
    let spinnerTimer: ReturnType<typeof setTimeout> | undefined;
    const raceOutcome = await Promise.race<RaceResult>([
      pickerRead.then(opened => ({ kind: 'done' as const, opened })),
      new Promise<RaceResult>(r => {
        spinnerTimer = setTimeout(() => r({ kind: 'timeout' }), DISCOVERY_SPINNER_DELAY_MS);
      }),
    ]);
    if (raceOutcome.kind === 'done') {
      // Fast path: disarm the pending timer so it does not hold the event loop.
      clearTimeout(spinnerTimer);
      opened = raceOutcome.opened;
    } else {
      // Slow path: timer has already fired; show a spinner for the remaining wait.
      // try/finally ensures spinner.stop() runs even if a picker read rejects.
      const spinner = p.spinner();
      spinner.start('Discovering available external models…');
      try {
        opened = await pickerRead;
      } finally {
        spinner.stop('');
      }
    }

    const [discovered, listener, installed, doctor] = opened;
    const runtime = installed?.ok ? installed.value : undefined;
    const { turnedOff } = await readRoutingProviders(devflowDir);
    const heldCount = listener !== undefined && isVersionHold(listener.proof)
      ? countHeldAgents(mapping, withBlockOff(readOverride(devflowDir), turnedOff), getExternalModelsCached(cacheDir)) : undefined;
    const upgrade = listener === undefined ? undefined : describeRelayUpgrade(devflowDir, listener.proof, listener, runtime, undefined, heldCount);
    const restartHints = upgrade?.notice === undefined || (upgrade.decision === 'restart' && canLaunchRelayUpgrade(devflowDir))
      ? undefined : upgrade.parts ?? [upgrade.notice];
    const relay = listener === undefined ? 'unreadable' : classifyLiveRelay(listener.proof, listener.binPath, runtime?.binPath);
    const coldCapable = relay === 'absent' && classifyRelayVersion(runtime?.version ?? null, true) === 'capable';
    const relayVersion = listener?.proof.ok === true ? listener.proof.value.version : coldCapable ? runtime?.version : undefined;
    const catalog = discovered.known || !proxyEnabled ? discovered : getExternalModelsCached(cacheDir, relayVersion ?? undefined, { displayFallback: true });
    const relayOutdated = relay === 'old' || relay === 'identity';
    const pickerView = view.forPicker(Date.now(), relay === 'capable' || coldCapable, doctor?.ok ? doctor.value : undefined);
    const tuiState = await buildTuiState(
      agentNames,
      mapping,
      shippedDefaults,
      pickerView,
      catalog,
      installDir,
      restartHints,
      relayOutdated,
      relayVersion,
    );

    // Lazy-import terminal to avoid loading readline/tty in non-TTY paths
    const { runAgentsTui } = await import('../agents-view/terminal.js');
    // Wrap: runTui rejects on initial-render failure or handler throw.
    // On rejection: log and bail — no partial write; set process.exitCode
    // rather than calling process.exit(), which would skip pending cleanup.
    let result;
    try {
      result = await runAgentsTui(tuiState);
    } catch (err) {
      p.log.error(`Agent editor failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
      return;
    }

    if (result.action === 'cancel') {
      p.outro(color.dim('No changes made.'));
      return;
    }

    const saved = await applyTuiSave(result.state, mapping, devflowDir, claudeDir, installDir);
    if (saved.ok || saved.error !== AGENT_UPDATE_BUSY) {
      reportUpdate(saved);
      return;
    }

    const retry = await p.confirm({ message: 'The update lock is still busy. Retry the save?', initialValue: true });
    if (retry !== true) {
      p.outro('Edits were not saved.');
      return;
    }

    const retried = await applyTuiSave(result.state, mapping, devflowDir, claudeDir, installDir);
    reportUpdate(!retried.ok && retried.error === AGENT_UPDATE_BUSY
      ? Err('The update lock is still busy. Edits were not saved.')
      : retried);
  });
