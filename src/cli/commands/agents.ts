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

import { Command } from 'commander';
import * as path from 'path';
import * as p from '@clack/prompts';
import color from 'picocolors';
import {
  EFFORT_INHERIT,
  EFFORT_LEVELS,
  LEGACY_AGENT_KEYS,
  WORKER_AGENTS,
  agentOnlyMapping,
  isEffortLevel,
  isWorkerAgent,
  readAgentMapping,
  saveAgentMapping,
  reapplyAgentMapping,
  loadShippedAgentDefaults,
  readInstalledAgentNames,
  validateWorkerValue,
  type AgentMappingFile,
  type AgentMapping,
  type EffortLevel,
  type ShippedAgentDefault,
} from '../../core/agent-models.js';
import {
  CLAUDE_MODEL_ALIASES,
  isDormantExternalModel,
} from '../../core/external-models.js';
import {
  classifyAgentState,
  formatEffortDisplay,
  AGENT_STATE_LABELS,
  type AgentState,
} from '../../core/agent-state.js';
import { isValidModelName } from '../../core/agent-frontmatter.js';
import { isProxyEnabled, readRoutingProviders } from '../../core/proxy-state.js';
import {
  isPaidModelName,
  parseQualifiedModel,
  providerSetupLines,
  RELAY_RESTART_STEP,
  ROUTING_PROVIDERS,
  type RoutingProviderId,
} from '../../core/routing-providers.js';
import { getAllAgentNames } from '../../core/plugins.js';
import {
  getClaudeDirectory,
  getDevFlowDirectory,
} from '../../targets/claude-code/claude-paths.js';
import {
  buildRow,
  buildModelCycle,
  buildModelProviderLabels,
  buildPickerNameMap,
  computeViewportHeight,
  isDirtyModel,
  isDirtyEffort,
  persistedModelFor,
  persistedEffortFor,
  type AgentsViewState,
  type AgentRow,
} from '../agents-view/index.js';
import { stripAnsi } from '../../hud/colors.js';
import {
  discoverExternalModels,
  getExternalModelsCached,
  providerOfName,
  type ExternalModelCatalog,
} from '../../core/model-discovery.js';
import { modelCacheDir } from '../../core/cache.js';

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
  effort?: string;
}

const INVALID_BARE_MODEL_NAME = 'Invalid model name. Model names must start with an alphanumeric character ' +
  'and contain only alphanumeric, dot, underscore, or hyphen characters (max 64 chars).';

function validateAgentSetModel(model: string, catalog: ExternalModelCatalog, allowPaid: boolean): Result<void> {
  const qualified = parseQualifiedModel(model);
  if (!qualified.ok) {
    const error = qualified.error;
    switch (error.kind) {
      case 'bare-only':
        return Err(`${ROUTING_PROVIDERS[error.provider].label} does not use a qualifier. Use the bare model id "${error.id}".`);
      case 'unknown-provider':
        return Err(`Unknown model provider. Use a bare model id or the ${ROUTING_PROVIDERS.cursor.qualifier} qualifier.`);
      case 'invalid-id':
        return Err('Invalid qualified model id. Use 1–128 letters, digits, dots, underscores, or hyphens. Start with a letter or digit.');
      case 'unqualified':
        if (!isValidModelName(model)) return Err(INVALID_BARE_MODEL_NAME);
        break;
      default: {
        const exhaustive: never = error;
        return exhaustive;
      }
    }
  }

  /**
   * D-PAID-PER-CALL: Check the exact name to be saved, even on a cache miss.
   * Only this invocation can authorize the save. The flag is not stored.
   */
  if (!allowPaid && isPaidModelName(model, catalog.known ? catalog.cursorPool : null)) {
    return Err(`Model "${model}" may incur charges. Pass --allow-paid to save it.`);
  }

  if (!qualified.ok && catalog.known) {
    const valid = ['default', ...CLAUDE_MODEL_ALIASES, ...catalog.selectableNames];
    if (!valid.includes(model)) return Err(`Unknown model "${model}". Valid: ${valid.join(', ')}`);
  }
  return Ok(undefined);
}

/**
 * Validate --set without discovery. Only check bare agent names against a warm
 * catalog. Accept a valid bare name on a cache miss so users can set it first.
 *
 * D-WORKER-AGENTS: Check workers against the worker domain, not the catalog.
 * D-SHIPPED-EFFORT: Agent effort `inherit` follows the session. `default`
 * clears the override and restores the shipped effort.
 */
export function validateSetArgs(
  args: SetArgs,
  catalog: ExternalModelCatalog = { known: false },
  agentName?: string,
  allowPaid = false,
): Result<SetArgs> {
  const { model, effort } = args;

  if (model === undefined && effort === undefined) {
    return Err('Specify at least one of --model or --effort');
  }

  const worker = agentName !== undefined && isWorkerAgent(agentName);

  if (model !== undefined) {
    if (worker && !isValidModelName(model)) return Err(INVALID_BARE_MODEL_NAME);
    const check = worker ? validateWorkerValue('model', model) : validateAgentSetModel(model, catalog, allowPaid);
    if (!check.ok) return Err(check.error);
  }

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

  return Ok(args);
}

/** Report the steps still necessary to use a saved external model. */
function buildSetWarnings(
  model: string,
  proxyEnabled: boolean,
  catalog: ExternalModelCatalog,
  routing: Awaited<ReturnType<typeof readRoutingProviders>>,
): string[] {
  if (!isDormantExternalModel(model, false)) return [];

  const warnings: string[] = [];
  if (!proxyEnabled) {
    if (catalog.known) {
      warnings.push('External model saved — inactive until you run devflow proxy --enable');
    } else {
      warnings.push(
        'Model saved but not yet verified against the external catalog (cache cold or proxy off). ' +
        'Run devflow proxy --enable then devflow agents --list to confirm the model is recognised.',
      );
    }
  }

  const provider = providerOfName(catalog, model);
  if (provider === null) return warnings;
  const { label, activation } = ROUTING_PROVIDERS[provider];
  if (activation === 'block') {
    warnings.push(`${label} sign-in is required. Sign in before you use the Devflow proxy with this model.`);
    if (!routing.enabled.has(provider)) {
      warnings.push(
        `${label} is not turned on. After sign-in, add a providers.${provider} block to ~/.devflow/proxy-routing.json. ` +
        RELAY_RESTART_STEP,
      );
    }
  }
  if (provider === 'cursor' && routing.enabled.has(provider) && !routing.cursorAllowsPaid &&
      isPaidModelName(model, catalog.known ? catalog.cursorPool : null)) {
    warnings.push('The Cursor block turns paid models off. To use this model, remove providers.cursor.allowPaidModels ' +
      'or set it to true in ~/.devflow/proxy-routing.json.');
  }
  return warnings;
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
  args: SetArgs,
): AgentMappingFile {
  const existing: AgentMapping = { ...mapping.agents[agentName] };

  if (args.model !== undefined) {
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

  return {
    version: 1,
    agents: {
      ...mapping.agents,
      [agentName]: existing,
    },
  };
}

// ---------------------------------------------------------------------------
// Pure helper: buildListRows
// ---------------------------------------------------------------------------

/** D-001: RowState uses AgentState from agent-state (single source of truth for both --list and TUI). */
export interface ListRow {
  name: string;
  defaultModel: string;
  configured: string;
  /** The configured effort: a level, `inherit`, or 'default' when unset. */
  effort: string;
  /** The effort the shipped source carries, if any; shown as `default (<effort>)` when `effort` is 'default'. */
  shippedEffort?: EffortLevel;
  state: AgentState;
}

export interface BuildListRowsInput {
  agentNames: string[];
  mapping: AgentMappingFile;
  installDir: string;
  shippedDefaults: Readonly<Record<string, ShippedAgentDefault>>;
  proxyEnabled: boolean;
}

/**
 * Build list row data for each agent.
 * Uses readInstalledAgentNames for a single readdir (Foundation B).
 */
export async function buildListRows(
  input: BuildListRowsInput,
): Promise<ListRow[]> {
  const { agentNames, mapping, installDir, shippedDefaults, proxyEnabled } = input;

  // Foundation B: one readdir replaces N fs.access calls.
  const installedNames = await readInstalledAgentNames(installDir);

  const rows: ListRow[] = agentNames.map((name): ListRow => {
    const entry = mapping.agents[name];
    const configured = entry?.model ?? 'default';
    const effort = entry?.effort ?? 'default';
    const defaultModel = shippedDefaults[name]?.model ?? 'unknown';
    const shippedEffort = shippedDefaults[name]?.effort;
    const installed = installedNames.has(name);
    // inRegistry is always true here — agentNames comes from the registry.
    const state = classifyAgentState({ configured, proxyEnabled, installed, inRegistry: true });
    return { name, defaultModel, configured, effort, shippedEffort, state };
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

/** Narrowest the CONFIGURED column of `--list` renders; it widens to fit a longer configured model. */
const CONFIGURED_COLUMN_MIN_WIDTH = 16;

export function formatListOutput(rows: ListRow[], proxyEnabled: boolean): string {
  const lines: string[] = [];
  const AGENT_W = 20;
  // DEFAULT and CONFIGURED grow to the longest value in their column, so a full
  // model identifier (the memory worker ships claude-sonnet-5-5; a user maps
  // claude-sonnet-4-6) is shown whole, not cut to a fixed width and read as a
  // different model.
  const DEFAULT_W = Math.max(
    DEFAULT_COLUMN_MIN_WIDTH,
    ...rows.map(row => stripAnsi(row.defaultModel).length),
  );
  const CONFIGURED_W = Math.max(
    CONFIGURED_COLUMN_MIN_WIDTH,
    ...rows.map(row => stripAnsi(row.configured).length),
  );
  const EFFORT_W = EFFORT_COLUMN_WIDTH;

  // Header
  lines.push(
    [
      color.gray('AGENT'.padEnd(AGENT_W)),
      color.gray('DEFAULT'.padEnd(DEFAULT_W)),
      color.gray('CONFIGURED'.padEnd(CONFIGURED_W)),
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
        stateStr = color.yellow(AGENT_STATE_LABELS['saved-inactive'] + ' (proxy off)');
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
        stripAnsi(row.configured).padEnd(CONFIGURED_W).slice(0, CONFIGURED_W),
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
export function selectCatalog(proxyEnabled: boolean, cacheDir: string): ExternalModelCatalog {
  if (proxyEnabled) return { known: false };
  return getExternalModelsCached(cacheDir);
}

// ---------------------------------------------------------------------------
// TUI state builder
// ---------------------------------------------------------------------------

/**
 * Build the initial AgentsViewState for the interactive TUI.
 *
 * Builds modelCycle ONCE from the catalog and stores it in state.
 * The pure reducer reads state.modelCycle directly — never reallocates per
 * keypress (AC-P6).
 */
async function buildTuiState(
  agentNames: string[],
  mapping: AgentMappingFile,
  shippedDefaults: Readonly<Record<string, ShippedAgentDefault>>,
  proxyEnabled: boolean,
  catalog: ExternalModelCatalog,
  enabledProviders: ReadonlySet<RoutingProviderId>,
  installDir: string,
): Promise<AgentsViewState> {
  // Build the cycle, its labels and the picker-name map once — shared across all rows and all keypresses.
  const modelCycle = buildModelCycle(catalog, enabledProviders);
  const modelProviders = buildModelProviderLabels(catalog, enabledProviders);
  const providerHint = providerSetupLines(enabledProviders);
  const pickerNameMap = buildPickerNameMap(catalog);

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
      savedEffort: entry?.effort,
      proxyEnabled,
      modelCycle,
      pickerNameMap,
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
      savedEffort: entry?.effort,
      proxyEnabled,
      modelCycle,
      pickerNameMap,
      installed: installedNames.has(orphanKey),
      inRegistry: false,
    }));
  }

  return {
    rows,
    cursor: 0,
    activeField: 'model',
    viewportOffset: 0,
    viewportHeight: computeViewportHeight(process.stdout.rows ?? 24, providerHint.length),
    proxyEnabled,
    modelCycle,
    modelProviders,
    providerHint,
  };
}

// ---------------------------------------------------------------------------
// mergeTuiRowsIntoMapping — pure helper (Fix 2)
// ---------------------------------------------------------------------------

/**
 * Merge dirty TUI rows back into the original mapping.
 *
 * Only rows with changed fields update the mapping — untouched rows (including
 * dormant GPT entries) are preserved byte-identical. This is the "inertness"
 * guarantee of Fix 2: a row that was never edited produces no write.
 *
 * Pure function — no I/O, no side effects.
 */
export function mergeTuiRowsIntoMapping(
  rows: readonly AgentRow[],
  originalMapping: AgentMappingFile,
): AgentMappingFile {
  const newAgents: Record<string, AgentMapping> = { ...originalMapping.agents };

  for (const row of rows) {
    const modelDirty = isDirtyModel(row);
    const effortDirty = isDirtyEffort(row);

    if (!modelDirty && !effortDirty) continue;

    const entry: AgentMapping = { ...newAgents[row.name] };

    if (modelDirty) {
      const persistedModel = persistedModelFor(row);
      if (persistedModel === 'default') {
        delete entry.model;
      } else {
        entry.model = persistedModel;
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

  return { version: 1, agents: newAgents };
}

// ---------------------------------------------------------------------------
// Apply TUI save result
// ---------------------------------------------------------------------------

async function applyTuiSave(
  tuiState: AgentsViewState,
  originalMapping: AgentMappingFile,
  devflowDir: string,
  installDir: string,
  proxyEnabled: boolean,
): Promise<Result<{ updated: number; unchanged: number; warnings: string[] }>> {
  const newMapping = mergeTuiRowsIntoMapping(tuiState.rows, originalMapping);
  const persistResult = await saveAgentMapping(devflowDir, newMapping);
  if (!persistResult.ok) {
    return Err(persistResult.error);
  }

  const reapplyResult = await reapplyAgentMapping({
    installDir,
    devflowDir,
    proxyEnabled,
  });

  return Ok({
    updated: reapplyResult.updated.length,
    unchanged: reapplyResult.unchanged.length,
    warnings: reapplyResult.warnings,
  });
}

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

interface AgentsOptions {
  list?: boolean;
  set?: string;
  model?: string;
  effort?: string;
  allowPaid?: boolean;
  reset?: boolean;
  yes?: boolean;
}

export const agentsCommand = new Command('agents')
  .description(
    'Manage per-agent model/effort assignments for external model routing'
  )
  .option('--list', 'List all agents with their current configuration')
  .option('--set <agent>', 'Set model/effort for a specific agent')
  .option('--model <model>', 'Model to assign (use with --set)')
  .option('--allow-paid', `Permit a potentially paid ${ROUTING_PROVIDERS.cursor.label} model for this --set call only`)
  .option(
    '--effort <level>',
    `Effort level to assign (use with --set): ${EFFORT_LEVELS.join(', ')}, ` +
    `default (use the shipped effort), or ${EFFORT_INHERIT} (drop the effort line, follow the session)`,
  )
  .option('--reset', 'Clear all agent customisations and restore defaults')
  .option('--yes', 'Skip confirmation prompt (use with --reset)')
  .action(async (options: AgentsOptions) => {
    const claudeDir = getClaudeDirectory();
    const devflowDir = getDevFlowDirectory();
    const installDir = path.join(claudeDir, 'agents', 'devflow');
    // Cache directory for model discovery — authoritative path from cache.ts.
    const cacheDir = modelCacheDir(devflowDir);
    // Log path mirrors proxy.ts for unified proxy diagnostics.
    const logPath = path.join(devflowDir, 'logs', 'proxy.log');

    const mappingResult = await readAgentMapping(devflowDir, {
      onWarning: (msg) => p.log.warn(msg),
    });
    if (!mappingResult.ok) {
      p.log.error(`Failed to read agent mapping: ${mappingResult.error}`);
      process.exitCode = 1;
      return;
    }
    const mapping = mappingResult.value;

    const proxyEnabled = await isProxyEnabled(devflowDir);
    // An agent with no shipped default renders a blank DEFAULT column and can
    // never be reverted off an external model; surface the gap rather than
    // letting the table imply the agent simply ships without one.
    const shippedDefaults = await loadShippedAgentDefaults(undefined, {
      onWarning: (msg) => p.log.warn(msg),
    });

    // Agent rows in registry order, then the worker rows (D-WORKER-AGENTS).
    const loadListRows = async (): Promise<ListRow[]> => {
      const agentRows = await buildListRows({
        agentNames: getAllAgentNames().sort(),
        mapping,
        installDir,
        shippedDefaults,
        proxyEnabled,
      });
      return [...agentRows, ...buildWorkerListRows(mapping)];
    };

    // ── --list ──────────────────────────────────────────────────────────────
    if (options.list) {
      process.stdout.write(formatListOutput(await loadListRows(), proxyEnabled) + '\n');
      return;
    }

    // ── --reset ─────────────────────────────────────────────────────────────
    if (options.reset) {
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
            'Reset all agent model/effort customisations to shipped defaults?',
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

      const emptyMapping: AgentMappingFile = { version: 1, agents: {} };
      const saveResult = await saveAgentMapping(devflowDir, emptyMapping);
      if (!saveResult.ok) {
        p.log.error(`Failed to save mapping: ${saveResult.error}`);
        process.exitCode = 1;
        return;
      }

      const reapplyResult = await reapplyAgentMapping({
        installDir,
        devflowDir,
        proxyEnabled,
      });

      for (const warn of reapplyResult.warnings) {
        p.log.warn(warn);
      }
      p.outro(
        `Reset complete. Updated ${color.green(String(reapplyResult.updated.length))} agent${reapplyResult.updated.length !== 1 ? 's' : ''}.`
      );
      return;
    }

    // ── --set ────────────────────────────────────────────────────────────────
    if (options.set) {
      // Transparently rewrite legacy agent names to their canonical counterparts,
      // mirroring how parsePluginSelection handles legacy plugin names.
      let agentName = options.set;
      if (Object.hasOwn(LEGACY_AGENT_KEYS, agentName)) {
        const canonical = LEGACY_AGENT_KEYS[agentName] as string;
        p.log.info(`Agent '${agentName}' has been renamed to '${canonical}' — using canonical name.`);
        agentName = canonical;
      }

      // Validate agent name. D-WORKER-AGENTS: the workers are settable too, so a
      // first `--set memory` is accepted although nothing in the mapping names it yet.
      const knownAgents = getAllAgentNames();
      const knownMapping = Object.keys(mapping.agents);
      const allKnown = new Set([...knownAgents, ...Object.keys(WORKER_AGENTS), ...knownMapping]);
      if (!allKnown.has(agentName)) {
        p.log.error(
          `Unknown agent "${agentName}". Valid: ${[...allKnown].sort().join(', ')}`
        );
        process.exitCode = 1;
        return;
      }

      // Read only the cache. Users can set a model before they turn on the proxy.
      const setCatalog = getExternalModelsCached(cacheDir);

      const validation = validateSetArgs(
        { model: options.model, effort: options.effort },
        setCatalog,
        agentName,
        options.allowPaid,
      );
      if (!validation.ok) {
        p.log.error(validation.error);
        process.exitCode = 1;
        return;
      }

      const newMapping = applySetMapping(mapping, agentName, validation.value);

      const saveResult = await saveAgentMapping(devflowDir, newMapping);
      if (!saveResult.ok) {
        p.log.error(`Failed to save mapping: ${saveResult.error}`);
        process.exitCode = 1;
        return;
      }

      const reapplyResult = await reapplyAgentMapping({
        installDir,
        devflowDir,
        proxyEnabled,
      });

      const { model } = validation.value;
      if (model !== undefined && !isWorkerAgent(agentName)) {
        const routing = await readRoutingProviders(devflowDir);
        for (const warning of buildSetWarnings(model, proxyEnabled, setCatalog, routing)) {
          p.log.warn(warning);
        }
      }

      for (const warn of reapplyResult.warnings) {
        p.log.warn(warn);
      }

      const updatedCount = reapplyResult.updated.length;
      const unchangedCount = reapplyResult.unchanged.length;
      p.outro(
        `Updated ${color.green(String(updatedCount))} agent${updatedCount !== 1 ? 's' : ''}, ` +
        `${color.dim(`${unchangedCount} unchanged`)}.`
      );
      return;
    }

    // ── Bare `devflow agents` ────────────────────────────────────────────────
    const isInteractive = process.stdin.isTTY && process.stdout.isTTY;

    if (!isInteractive) {
      // Non-TTY: print list and exit 1 with note
      process.stdout.write(formatListOutput(await loadListRows(), proxyEnabled) + '\n');
      process.stderr.write(
        'Note: interactive view requires a terminal. Use --list for non-TTY output.\n'
      );
      process.exitCode = 1;
      return;
    }

    // Interactive TUI
    //
    // Start discovery without awaiting — overlaps with TUI initialization work.
    // Only in the interactive path: --list, --set, --reset never discover (AC-P4).
    // Proxy-off: cache-only via selectCatalog (0 spawns, same source as --set).
    // Proxy-on: live async discovery via discoverExternalModels.
    const discoveryPromise: Promise<ExternalModelCatalog> = proxyEnabled
      ? discoverExternalModels(cacheDir, logPath)
      : Promise.resolve(selectCatalog(false, cacheDir));

    p.intro(color.bgCyan(color.black(' Devflow Agents ')));

    const agentNames = getAllAgentNames().sort();

    // Await the catalog. Show a spinner only if discovery exceeds 250 ms so the
    // TUI never sits silently. On fast cache hits (typical) no spinner appears.
    const DISCOVERY_SPINNER_DELAY_MS = 250;
    let catalog: ExternalModelCatalog;
    type RaceResult =
      | { kind: 'done'; catalog: ExternalModelCatalog }
      | { kind: 'timeout' };
    // Capture the timer so we can clear it on the fast path. Without
    // clearTimeout, a fast cache hit leaves a 250ms handle pending and keeps
    // the event loop alive after the TUI resolves.
    let spinnerTimer: ReturnType<typeof setTimeout> | undefined;
    const raceOutcome = await Promise.race<RaceResult>([
      discoveryPromise.then(c => ({ kind: 'done' as const, catalog: c })),
      new Promise<RaceResult>(r => {
        spinnerTimer = setTimeout(() => r({ kind: 'timeout' }), DISCOVERY_SPINNER_DELAY_MS);
      }),
    ]);
    if (raceOutcome.kind === 'done') {
      // Fast path: disarm the pending timer so it does not hold the event loop.
      clearTimeout(spinnerTimer);
      catalog = raceOutcome.catalog;
    } else {
      // Slow path: timer has already fired; show a spinner for the remaining wait.
      // try/finally ensures spinner.stop() runs even if discoveryPromise rejects.
      const spinner = p.spinner();
      spinner.start('Discovering available external models…');
      try {
        catalog = await discoveryPromise;
      } finally {
        spinner.stop('');
      }
    }

    const { enabled: enabledProviders } = await readRoutingProviders(devflowDir);
    const tuiState = await buildTuiState(
      agentNames,
      mapping,
      shippedDefaults,
      proxyEnabled,
      catalog,
      enabledProviders,
      installDir,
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

    // Save
    const saveResult = await applyTuiSave(
      result.state,
      mapping,
      devflowDir,
      installDir,
      proxyEnabled,
    );
    if (!saveResult.ok) {
      p.log.error(`Save failed: ${saveResult.error}`);
      process.exitCode = 1;
      return;
    }

    const { updated, unchanged, warnings } = saveResult.value;
    for (const warn of warnings) {
      p.log.warn(warn);
    }
    p.outro(
      `Updated ${color.green(String(updated))} agent${updated !== 1 ? 's' : ''}, ` +
      `${color.dim(`${unchanged} unchanged`)}.`
    );
  });
