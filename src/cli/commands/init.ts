import { Command, Option } from 'commander';
import { existsSync, promises as fs } from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import * as p from '@clack/prompts';
import color from 'picocolors';
import { resolveInstallationPaths } from '../../targets/claude-code/claude-paths.js';
import { getGitRoot } from '../../core/git.js';
import { detectLanguagePlugins } from '../../core/project-languages.js';
import { updateArchiveBundle } from '../../core/archive-bundle.js';
import { loadArchiveConsent } from '../../core/archive-consent.js';
import { disableArchive, enableArchive, formatArchiveError, loadArchiveContext } from './archive.js';
import { archiveSessionMessage, runArchiveStep } from './archive-prompts.js';
import { clackNote, clackSelect } from './prompt-io.js';
import { isSameLocation, withoutHomeRoots } from '../../core/same-location.js';
import { pruneHookLogDirs, MAX_HOOK_LOG_DIRS, type LogDirPruneReport } from '../../core/hook-log-dirs.js';
import { LEDGER_ROOT_TIMEOUT_MS, lookupLedgerRoot } from '../../core/ledger-root.js';
import { formatCurationStoreUnavailable } from '../../core/curation-store.js';
import { loadCurationMove, type MoveSkipReason } from '../../core/curation-move.js';
import { describeMoveText, describeOutcome, runInitCurationMove, shownSkipAt, type InitCurationMoveReport } from './curation-move-step.js';
import { realGlobalTuningMoveIO, realProjectLedgerMoveIO } from './curation-move-io.js';
import { describeEchoedValue } from '../../core/echo-value.js';
import { installViaFileCopy, installScripts, type InstallReport } from '../../targets/claude-code/installer.js';
import { logSummaryLines, openBackupSession, runWithLateBackupReport } from './backup-session.js';
import { formatDefaultSwitchLines, formatKeptLegacySkills, formatLinksSummary, formatOverlaySummary, formatSkillScopeSummary, formatTrackerAssetSummary, formatUnaskedDenyList, formatUnaskedPlugins, isPluginListUnchanged, unsavedManifestLines, type ManifestSwitchSnapshot, type SummaryLine } from './install-report.js';
import { mergeLinkReports, newLinkReport, type LinkReport } from '../../targets/claude-code/linked-folder.js';
import { sweepLegacySkillFolders } from '../../targets/claude-code/legacy-sweep.js';
import { removeRulesFolder, rulesFolderRefusedMessage } from '../../targets/claude-code/rules-folder.js';
import { convergeTrackerArtifacts, SETUP_AGENT_NAME, type ConvergeTrackerArtifactsResult, type TrackerAgentState } from '../../targets/claude-code/tracker-install.js';
import {
  installSettings,
  installManagedSettings,
  installClaudeignore,
  hasClaudeignore,
  discoverProjectGitRoots,
  ensureDevflowGitignore,
  applyUserSecurityDenyList,
  stripUserDenyList,
  detectDenyState,
  resolveSecurityAction,
  assertHistoricalDenySuperset,
  DEVFLOW_HISTORICAL_DENY,
  loadTemplateDenyEntries,
  stripUserSecurityDenyList,
  type ClaudeignoreResult,
  type SecurityMode,
} from '../../targets/claude-code/post-install.js';
import { CURATION_GATED_AGENTS, DEVFLOW_PLUGINS, LEGACY_PLUGIN_NAMES, registeredPluginNames, buildAssetMaps, buildScopedSkillsMap, buildRulesMap, partitionSelectablePlugins, WORKFLOW_ORDER, parsePluginSelection, resolveFeatureRedirect, FEATURE_OWNED_SKILLS, prefixSkillName, type PluginDefinition } from '../../core/plugins.js';
import { LEGACY_SKILL_NAMES } from '../../targets/claude-code/legacy.js';
import { detectPlatform, getSafeDeleteInfo, hasSafeDelete, safeDeleteTargets, type SafeDeleteInfo } from '../../core/safe-delete.js';
import { combineSafeDeleteStates, readSafeDeleteState, setUpSafeDelete, type ProfileChange, type SafeDeleteState } from '../../core/safe-delete-install.js';
import { convergeAmbientHooks } from './ambient.js';
import { convergeMemoryHooks, drainMemoryQueue, formatMemoryNotDrained, workingMemoryNote, type MemoryQueueDrain } from './memory.js';
import { addCaptureHooks, captureHookState, removeCaptureHooks, removeCaptureHooksFromSettings, type CaptureCleanupIO, type CaptureCleanupResult } from './capture.js';
import { removeDreamHook } from './legacy-hooks.js';
import { addProxyHooks, removeProxyHooks, applyProxyEnv, stripProxyEnv, runProxyPreflight, buildRealPreflightDeps } from './proxy.js';
import { formatUnappliedChoices, readUnappliedChoices, reapplyAgentMapping, reapplyAgentMappingLocked, readAgentMapping, hasAgentMappingEntries, type ReapplyResult } from '../../core/agent-models.js';
import { readProxyState, writeProxyState, buildProxyState, recordTrustedEntries, writeRoutingConfig, applySavedOffKeys, routingConfigWriteMessage, DEFAULT_PROXY_PORT, proxyJsonExists, type ExplicitBlockError, type SavedOffError } from '../../core/proxy-state.js';
import { ROUTING_PROVIDERS } from '../../core/routing-providers.js';
import { readOverride, unreadableOverrideMessage } from '../../core/proxy-providers-override.js';
import { proxyRefreshWaitOptions, proxyUpdateLockMessage, withProxyUpdateLock, type ProxyUpdateLock } from '../../core/proxy-update-lock.js';
import { cleanupProviderState } from '../../core/provider-refresh.js';
import { logProxyDiagnostic } from '../../core/proxy-log.js';
import { limitHere } from '../../core/windows-limits.js';
import { launchRefreshAfterInit } from '../../provider-session-start.js';
import type { Settings } from '../../targets/claude-code/hooks.js';
import { stripDevflowTeammateModeFromJson } from '../../core/teammate-mode-cleanup.js';
import { SKILL_REFS_SKILL_NAME } from '../../core/mds-variants.js';
// Settings/HookMatcher types used by hook utilities — each in their own module
import { addHudStatusLine, removeHudStatusLine } from './hud.js';
import { loadConfig as loadHudConfig, saveConfig as saveHudConfig } from '../../hud/config.js';
import { getUninstallCopyDir, readUninstallCopy } from '../../core/uninstall-copy.js';
import { readManifest, writeManifest, resolvePluginList, detectUpgrade, type ManifestData, type UpgradeInfo } from '../../core/manifest.js';
import { convergeFlagsIntoSettings, countActiveFlags, readViewMode, respectUserOwnedSettings, type FlagsRecord } from '../../core/flags.js';
import { initCodeModeWarnings } from '../../core/code-mode.js';
import { addContextHook, removeContextHook, hasContextHook } from './context.js';
import { getInstallTarget, writeTargetSettings } from '../../targets/claude-code/install-targets.js';
import { writeManagedConfig, readConfigIfPresent, DEFAULT_CONFIG, type FeatureConfig, type ManagedConfigWriteError } from '../../core/feature-config.js';
import { drainDisabledCurationQueue, formatCurationNotDrained, type CurationQueueDrain } from '../../core/curation-queue-cleanup.js';
import { removeManagedDenyList, describeManagedDenyRemoval } from './security.js';
import { resolveInitSeed, applyCliToggles, resolveResetGatedInputs, resolvePluginsToInstall, resolveUnaskedPlugins } from './init-seed.js';
import { parseFrameworkList, normalizeFrameworks, type ComplianceFeatureState } from '../../core/compliance.js';
import {
  formatComplianceSummary,
  frameworkChoices,
  FRAMEWORK_SELECT_MESSAGE,
  shouldRunComplianceStep,
  runComplianceStep,
  buildClackCompliancePrompts,
} from './compliance-prompts.js';
import { shouldRunBehaviorStep, runBehaviorStep, buildClackBehaviorPrompts } from './behavior-prompts.js';
import { convergeBehaviorFromManifest } from '../../targets/claude-code/behavior-install.js';
import {
  applyTrackerSentinel,
  effectiveTrackerServers,
  parseTrackerId,
  rearmTrackerInference,
  DEFAULT_TRACKER_PROVIDER,
  type TrackerFeatureState,
  type TrackerProvider,
  type TrackerResult,
} from '../../core/tracker.js';
import {
  formatTrackerSummary,
  shouldRunTrackerStep,
  runTrackerStep,
  buildClackTrackerPrompts,
  type TrackerStepMessage,
} from './tracker-prompts.js';
import {
  buildClackGateLevelPrompts,
  carriedGateLevel,
  formatGateLevelRow,
  formatGateLevelSummary,
  readStoredGateLevel,
  readStoredGateState,
  resolveGateLevelForInit,
  resolveGateLevelInitState,
  type GateLevelDecision,
  type StoredGateLevel,
} from './gate-level-prompts.js';
import type { GateLevel } from '../../core/gate-level.js';
import {
  shouldRunAttributionStep,
  runAttributionStep,
  buildClackAttributionPrompts,
  applyAttributionAnswer,
  attributionSeedFrom,
} from './attribution-prompts.js';
import { convergeVariantAxes, describePostingLeft, installedVersionMatches, readRunningVersion } from '../../targets/claude-code/curation-install.js';
import { VARIANT_AXES, machineSwitches } from '../../core/curation-variants.js';
import { POSTING_OFF_NOTICE, installRecordFor, postingNoticeDue, readInstalledVariants } from '../../core/installed-variants.js';
import {
  auditAndRecordClaudeMd,
  formatClaudeMdAuditNote,
  formatClaudeMdAuditUnavailable,
  type ClaudeMdAuditError,
  type ClaudeMdAuditResult,
} from '../../core/claude-md-audit.js';
import type { Result } from '../../core/evidence-policy.js';
import * as os from 'os';

// Re-export pure functions for tests (canonical source is post-install.ts)
export { substituteSettingsTemplate, mergeDenyList, discoverProjectGitRoots } from '../../targets/claude-code/post-install.js';
export { addAmbientHook, removeAmbientHook, hasAmbientHook } from './ambient.js';
export { addMemoryHooks, removeMemoryHooks, hasMemoryHooks } from './memory.js';
export { addCaptureHooks, removeCaptureHooks, hasCaptureHooks } from './capture.js';
export { removeDreamHook, hasDreamHook } from './legacy-hooks.js';
export { addHudStatusLine, removeHudStatusLine, hasHudStatusLine } from './hud.js';
import { type RunMigrationsResult, type AnyMigration, type MigrationLogger, reportMigrationResult } from '../../core/migrations.js';
import { getPackageRoot } from '../../core/paths.js';

export type { MigrationLogger };

/**
 * D32/D35: Orchestrates the init-level migration-runner seam.
 *
 * Computes the project list with the D37 fallback rule ({@link projectRoots}):
 *   1. Use discoveredProjects when non-empty.
 *   2. Fall back to [gitRoot] when discoveredProjects is empty and gitRoot is set.
 *   3. Run with no per-project targets when both are absent (global-only; per-project
 *      migrations are vacuously applied per D37 semantics).
 *
 * Migrations are a one-time cleanup pass over ~/.devflow runtime data
 * (memory, curation, knowledge). They never touch the installer's
 * copy targets (skills, agents, rules, commands, scripts), so ordering
 * relative to installViaFileCopy carries no data dependency.
 *
 * The `runner` parameter accepts the runMigrations function — injected to make
 * this helper testable without real filesystem migration state.
 */
export async function runMigrationsWithFallback(
  discoveredProjects: string[],
  gitRoot: string | null,
  devflowDir: string,
  logger: MigrationLogger,
  verbose: boolean,
  runner: (
    ctx: { devflowDir: string },
    projects: string[],
    registry?: readonly AnyMigration[],
  ) => Promise<RunMigrationsResult>,
): Promise<RunMigrationsResult> {
  const migrationResult = await runner({ devflowDir }, projectRoots(discoveredProjects, gitRoot));

  reportMigrationResult(migrationResult, logger, verbose);

  return migrationResult;
}

/**
 * Turn the orphan-sweep half of an InstallReport into summary lines.
 *
 * The sweeps delete files from `~/.claude/{agents,commands,skills}/` behind the
 * user's back; a removal the user never hears about is indistinguishable from an
 * asset that was never installed, and a removal that FAILED leaves a retired agent
 * or command still loading in Claude Code with no diagnostic at all. Both outcomes
 * have to reach the summary.
 *
 * Pure function — returns lines, logs nothing.
 */
export function formatSweepSummary(
  report: Pick<InstallReport, 'sweptOrphans' | 'sweepFailures'>,
): SummaryLine[] {
  const lines: SummaryLine[] = [];

  if (report.sweptOrphans.length > 0) {
    // Format each orphan as "{kind} {name}" for disambiguation — the same registry
    // name can appear in both the agent and command namespaces. (F15)
    const labels = report.sweptOrphans.map(o => `${o.kind} ${o.name}`).join(', ');
    lines.push({
      level: 'info',
      message:
        `Removed ${report.sweptOrphans.length} orphaned asset(s) no longer in the registry: ` +
        `${labels}`,
    });
  }

  for (const failure of report.sweepFailures) {
    const reason = failure.error instanceof Error ? failure.error.message : String(failure.error);
    lines.push({
      level: 'warn',
      message:
        `Could not remove orphaned ${failure.kind} "${failure.name}" (${reason}) — ` +
        `it will keep loading in Claude Code until deleted manually`,
    });
  }

  return lines;
}

/** Why one off failed, or its repair where a second run alone fails again. */
function savedOffCause(error: ExplicitBlockError): string {
  switch (error) {
    case 'linked-config':
    case 'unreadable-config':
    case 'live-changed':
    case 'write-failed':
    case 'lock-lost':
      return routingConfigWriteMessage(error);
    case 'invalid-config':
      return 'In the routing config, make `providers` and each provider block a JSON object.';
    default:
      return `Devflow could not update the routing config (${error}).`;
  }
}

/** A failed off can leave a provider on, so init starts no routing and says all of it in one line. */
function savedOffFailureMessage(failed: Extract<SavedOffError, { kind: 'still-on' }>['providers']): string {
  const names = new Intl.ListFormat('en-GB').format(failed.map(({ id }) => ROUTING_PROVIDERS[id].label));
  const causes = [...new Set(failed.map(({ error }) => savedOffCause(error)))].join(' ');
  return `Routing is off for this init, because Devflow could not write the saved off for ${names}. ` +
    `${causes} Then run \`devflow proxy --enable\`.`;
}

/**
 * Converge the installed agents onto the saved model and effort assignments, after the file copy
 * wrote the shipped defaults. Per-item failures are non-fatal.
 *
 * Init-only optimization: with an empty mapping and the proxy off, every agent already holds its
 * shipped default, so the walk would read the agent files and write none; it is skipped. The
 * disable and revert paths call `reapplyAgentMapping` directly and always need the full walk.
 * `hasAgentMappingEntries` counts agent entries only: an `agents.memory`-only mapping names no
 * installed file, so it keeps this gate closed (D-WORKER-AGENTS).
 *
 * The links this walk met are returned, not printed: the caller prints them once, through the same
 * summary as the install step. `verbose` prints the other warnings of the walk.
 */
export async function reapplyAgentMappingForInit(opts: {
  proxyEnabled: boolean;
  claudeDir: string;
  devflowDir: string;
  verbose: boolean;
  curateFailed: boolean;
}, handle?: ProxyUpdateLock): Promise<LinkReport> {
  const { proxyEnabled, claudeDir, devflowDir, verbose, curateFailed } = opts;
  const preCheckMapping = await readAgentMapping(devflowDir);
  const hasMappingEntries = preCheckMapping.ok && hasAgentMappingEntries(preCheckMapping.value);
  if (!hasMappingEntries && !proxyEnabled) return newLinkReport();

  // Let Setup check the user's agent name first. If Curate failed, skip its file under any case.
  const reapply = {
    proxyEnabled, installDir: path.join(claudeDir, 'agents', 'devflow'), devflowDir,
    includeAgent: (name: string) => name !== SETUP_AGENT_NAME &&
      (!curateFailed || !CURATION_GATED_AGENTS.some(agent => agent === name.toLowerCase())),
  };
  const result = handle === undefined ? await reapplyAgentMapping(reapply) : await reapplyAgentMappingLocked(handle, reapply);
  return reportInitAgentReapply(result, verbose);
}

function reportInitAgentReapply(result: ReapplyResult, verbose: boolean): LinkReport {
  if (result.failed.length > 0 && !verbose) p.log.warn('Cannot reapply the saved agent mapping.');
  const links: LinkReport = { replacedLinks: result.replacedLinks, refusedFolders: result.refusedFolders };
  if (verbose) {
    const linkLines = new Set(formatLinksSummary(links).map(line => line.message));
    for (const warning of result.warnings) {
      if (!linkLines.has(warning)) p.log.warn(warning);
    }
    if (result.updated.length > 0) {
      p.log.info(`Agent model mapping reapplied: ${result.updated.length} agent(s) updated`);
    }
  }
  return links;
}

/** What this run does to the safe-delete block: decided before the install, carried out after it. */
export type SafeDeleteAction = 'install' | 'upgrade' | 'skip';

/**
 * The project roots init writes per-project files into and migrates (D37): every
 * project discovered from Claude's history, else the current repository, else
 * none. Pure.
 */
export function projectRoots(discoveredProjects: readonly string[], gitRoot: string | null): string[] {
  if (discoveredProjects.length > 0) return [...discoveredProjects];
  return gitRoot ? [gitRoot] : [];
}

/**
 * D-INIT-REAL-OUTCOME: Report the plan from the state init finds. Report the actual results after the writes.
 * A hint must name only a step the user can still take.
 */
export function resolveClaudeignoreOutcome(present: readonly boolean[]): 'will try to create' | 'already present' | 'skipped' {
  if (present.length === 0) return 'skipped';
  return present.every(Boolean) ? 'already present' : 'will try to create';
}

export function formatClaudeignoreStatus(results: readonly { readonly root: string; readonly outcome: ClaudeignoreResult }[]): SummaryLine[] {
  if (results.length === 0) return [];
  const created = results.filter(result => result.outcome === 'created');
  const failed = results.filter(result => result.outcome === 'failed').length;
  if (created.length === 0 && failed === 0) {
    return [{ level: 'info', message: 'No .claudeignore files created. All files already exist.' }];
  }

  const lines: SummaryLine[] = [];
  if (created.length > 0) {
    const files = created.length === 1 ? 'file' : 'files';
    lines.push({ level: 'success', message: `.claudeignore:   created ${created.length} ${files}` });
    for (const { root } of created) {
      lines.push({ level: 'info', message: describeMoveText(path.join(root, '.claudeignore')) });
    }
    lines.push({ level: 'info', message: 'To undo this change, delete the .claudeignore files this run created.' });
  }
  if (failed > 0) {
    const files = failed === 1 ? 'file' : 'files';
    lines.push({ level: 'warn', message: `Could not create ${failed} .claudeignore ${files}.` });
  }
  return lines;
}

/** The Recommended summary's safe-delete row for what the run does to the block; a run that leaves it alone adds none. */
const SAFE_DELETE_SUMMARY_ROW: Readonly<Record<SafeDeleteAction, string>> = {
  install: 'Safe delete:     will be installed',
  upgrade: 'Safe delete:     will be upgraded',
  skip: '',
};

/**
 * What init says about safe-delete once the install has run (D-INIT-REAL-OUTCOME).
 *
 * The outcome comes first: each file this run changed or could not change, or the
 * current blocks it found in place. Failing an outcome, the one step left to the
 * user is installing the platform's trash command, which init cannot do for
 * them. A non-interactive run always takes the Recommended path, which installs
 * or upgrades the block itself, so its outcome is all there is to report.
 *
 * Pure function — returns lines, logs nothing.
 *
 * @param state - The blocks before this run, or null when no profile was checked
 *   (the trash command is missing, or no shell has a profile init writes).
 * @param changes - What this run did to each profile; empty when it left them alone.
 */
export function formatSafeDeleteStatus(input: {
  readonly interactive: boolean;
  readonly changes: readonly ProfileChange[];
  readonly state: SafeDeleteState | null;
  readonly available: boolean;
  readonly profilePaths: readonly string[];
  readonly info: SafeDeleteInfo;
}): SummaryLine[] {
  const { profilePaths, info } = input;
  if (profilePaths.length > 0) {
    const outcomes = input.changes.flatMap((change): SummaryLine[] => {
      const file = color.dim(change.profilePath);
      switch (change.kind) {
        case 'installed': return [{ level: 'success', message: `Safe-delete installed to ${file}` }];
        case 'upgraded': return [{ level: 'success', message: `Safe-delete upgraded in ${file}` }];
        case 'failed': return [{ level: 'warn', message: `Safe-delete: could not change ${file}: ${change.reason}` }];
        case 'current': return [];
        default: {
          const _exhaustive: never = change;
          return _exhaustive;
        }
      }
    });
    if (outcomes.every(line => line.level === 'warn') && outcomes.length > 0) return outcomes;
    if (outcomes.length > 0) {
      return [
        ...outcomes,
        { level: 'info', message: 'The rm function in your shell profile moves files to the trash.' },
        { level: 'info', message: 'Restart your shell, and start a new Claude Code session.' },
        { level: 'info', message: 'To remove the rm function, run: ' + color.cyan('npx devflow-kit safe-delete --disable') },
        { level: 'info', message: 'Open shells keep the function until you restart them.' },
      ];
    }
    if (input.state === 'current') return [{ level: 'info', message: `Safe-delete already configured in ${color.dim(profilePaths.join(' and '))}` }];
  }
  if (input.available || info.installHint === null) return [];
  if (!input.interactive) {
    return [{ level: 'info', message: `Protect against accidental ${color.red('rm -rf')}: ${color.cyan(info.installHint)}` }];
  }
  if (profilePaths.length === 0) return [];
  return [
    { level: 'info', message: `Install ${color.cyan(info.command ?? 'trash')} first: ${color.dim(info.installHint)}` },
    { level: 'info', message: `Then re-run ${color.cyan('devflow init')} to auto-configure safe-delete.` },
  ];
}

export { addContextHook, removeContextHook, hasContextHook };

/**
 * Combine workflow and language selections into a single plugin list.
 * Returns the merged array and whether a valid (non-empty) selection was made.
 *
 * Pure function — no I/O, no side effects; extracted for testability.
 */
export function combineSelection(
  workflowSelected: string[],
  languageSelected: string[],
): { plugins: string[]; accepted: boolean } {
  const plugins = [...workflowSelected, ...languageSelected];
  return { plugins, accepted: plugins.length > 0 };
}

/**
 * Returns true when the selection loop should retry: selection was empty and
 * the attempt ceiling has not been reached. Returns false when accepted or
 * when attempts are exhausted (caller should exit).
 *
 * Pure function — no I/O, no side effects; extracted for testability.
 */
export function shouldRetry(attempt: number, maxAttempts: number, accepted: boolean): boolean {
  if (accepted) return false;
  return attempt < maxAttempts;
}

/**
 * Parse the --compliance / --no-compliance CLI option into a compliance override.
 *
 * Pure function — no I/O, no side effects; extracted for testability.
 *
 * Returns:
 *   {ok: true, value}  — override state derived from the option
 *   {ok: false, error} — invalid framework IDs (caller handles exit)
 *   undefined          — option was not supplied; no override
 *
 * Respects the disable-keeps-frameworks contract: --no-compliance preserves
 * the seed's framework list so re-enable can restore them.
 */
export function resolveComplianceInitState(
  complianceOption: string | false | undefined,
  seedFrameworks: string[],
): { ok: true; value: ComplianceFeatureState } | { ok: false; error: string } | undefined {
  if (typeof complianceOption === 'string') {
    const parsed = parseFrameworkList(complianceOption);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    return { ok: true, value: { enabled: true, frameworks: parsed.value } };
  }
  if (complianceOption === false) {
    return { ok: true, value: { enabled: false, frameworks: seedFrameworks } };
  }
  return undefined;
}

// Re-export formatComplianceSummary from compliance-prompts.ts so existing test imports
// (the 'formatComplianceSummary' suite in tests/init-logic.test.ts imports it from
// '../src/cli/commands/init.js') keep resolving.
export { formatComplianceSummary } from './compliance-prompts.js';

/**
 * Parse the --tracker CLI option into a tracker override.
 *
 * Pure function — no I/O, no side effects; extracted for testability.
 *
 * Returns:
 *   {ok: true, value}  — override state derived from the option
 *   {ok: false, error} — not a registry provider ID (caller handles exit)
 *   undefined          — option was not supplied; no override
 *
 * There is no `--no-tracker` (decision D-E): `--tracker github` IS the off
 * switch, because `provider:'github'` is the off position. Parsing is strict —
 * reject, never repair — so `--tracker jira-cloud` exits rather than silently
 * selecting jira.
 */
export function resolveTrackerInitState(
  trackerOption: string | undefined,
): { ok: true; value: TrackerFeatureState } | { ok: false; error: string } | undefined {
  if (typeof trackerOption !== 'string') return undefined;
  const parsed = parseTrackerId(trackerOption);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return { ok: true, value: { provider: parsed.value } };
}

/**
 * The outcome line for a provider that arrived as `--tracker <id>`.
 *
 * D-TRACKER-CLI-SURFACE: the Advanced path prints no end-of-wizard
 * summary, and `--tracker` suppresses the wizard step that would otherwise
 * print one, so the CLI-override arm is the only place the selection can
 * surface there. Without this line `devflow init --advanced --tracker jira`
 * changes the machine-wide provider with nothing on screen — the same
 * unreachable-step failure the wizard gate exists to prevent, arrived at from
 * the flag side. Recommended already has its surface in the summary note's
 * Tracker row; both paths or the step is invisible on one.
 *
 * Pure — the caller renders. The summary half is `formatTrackerSummary`, the one
 * spelling every tracker surface shares.
 */
export function trackerOverrideMessage(provider: TrackerProvider): TrackerStepMessage {
  return {
    level: provider === DEFAULT_TRACKER_PROVIDER ? 'info' : 'success',
    text: `Tracker: ${formatTrackerSummary(provider)}`,
  };
}

/** What init prints for the CLAUDE.md import audit: a note naming what is flagged, a degraded line, or neither. */
export interface ClaudeMdAuditStep {
  readonly note: string | null;
  readonly degraded: string | null;
}

/**
 * The audit's printable outcome, the ONE function both init paths use.
 *
 * D-CLAUDE-MD-IMPORT-AUDIT, D-INIT-REAL-OUTCOME: the Recommended summary note prints
 * before the install runs, and the Advanced path prints no end-of-wizard summary
 * (D-TRACKER-CLI-SURFACE), so the audit cannot be a row of either. It is decided after
 * the install, from the CLAUDE.md files as they are, and printed as one note by the single
 * call site in `run`, whichever path got there: the lines are the script's own formatter's,
 * the ones the SessionStart hook shows in its systemMessage. Nothing is printed when
 * nothing is flagged; a failure is at most one degraded line and never changes the exit code.
 *
 * Pure — returns text, prints nothing.
 */
export function claudeMdAuditStep(outcome: Result<ClaudeMdAuditResult, ClaudeMdAuditError>): ClaudeMdAuditStep {
  if (!outcome.ok) return { note: null, degraded: formatClaudeMdAuditUnavailable(outcome.error) };
  return { note: formatClaudeMdAuditNote(outcome.value), degraded: null };
}

/** A message produced by an init lifecycle step. Emitted by the caller, never logged here. */
export interface InitLifecycleMessage {
  level: 'info' | 'warn';
  text: string;
}

/**
 * Injectable I/O seam for `persistManifestThenConvergeTracker`.
 *
 * Mirrors the DI shape the wizard steps already use (`buildClackTrackerPrompts`):
 * the real adapter is built by `buildTrackerLifecycleIO`, tests substitute a
 * recorder. Each member is one single-owner operation — the manifest writer, the
 * Setup agent file, and the two tracker file-lifecycle owners in
 * src/core/tracker.ts.
 */
export interface TrackerLifecycleIO {
  writeManifest(devflowDir: string, data: ManifestData): Promise<void>;
  /**
   * The Setup agent file. Converge it for every provider unless the user owns
   * an agent named Setup. The generated reference subtree is NOT here —
   * `installViaFileCopy` already converged it, inside the install, before the
   * manifest was written.
   */
  convergeArtifacts(
    claudeDir: string,
    servers: readonly string[],
    warn: (msg: string) => void,
    devflowDir: string,
  ): Promise<ConvergeTrackerArtifactsResult>;
  rearmInference(devflowDir: string): Promise<TrackerResult<void>>;
  applySentinel(devflowDir: string, provider: TrackerProvider): Promise<TrackerResult<void>>;
}

/** The real adapter — the ONE binding of each owner into the init lifecycle. */
export function buildTrackerLifecycleIO(): TrackerLifecycleIO {
  return {
    writeManifest,
    convergeArtifacts: (claudeDir, servers, warn, devflowDir) => convergeTrackerArtifacts({ devflowDir, claudeDir, servers, warn }),
    rearmInference: rearmTrackerInference,
    applySentinel: applyTrackerSentinel,
  };
}

/** The manifest write and tracker outcomes on a completed callback. */
export interface ManifestTrackerOutcome {
  /** The manifest reached disk. False means the tracker selection was not persisted. */
  manifestWritten: boolean;
  /** Every tracker artifact converged against the persisted provider. */
  converged: boolean;
  /** What happened to the Setup agent file — reported so the summary can name it. */
  agent: TrackerAgentState;
  messages: InitLifecycleMessage[];
}

interface ManifestTrackerOptions {
  devflowDir: string;
  claudeDir: string;
  manifestData: ManifestData;
  io: TrackerLifecycleIO;
  /** An agent rename alone leaves the provider attempt counts intact. */
  preserveAttempts?: boolean;
}

/**
 * Persist the installation manifest, then converge the tracker artifacts against
 * the provider that was actually persisted.
 *
 * D-TRACKER-CONVERGE: the manifest write and the tracker file-lifecycle owners
 * are ONE unit because their relative order is the invariant, not an
 * implementation detail. The manifest write is explicitly failable —
 * init must not abort on it — so converging the sentinel ahead of it leaves the
 * two disagreeing in both directions: github→jira writes a sentinel naming a
 * provider the manifest never records, and jira→github removes the sentinel while
 * the manifest stays on jira. Writing first and gating the owners on
 * `manifestWritten` makes them converge all-or-none, in the same order as the
 * sibling `devflow tracker --set` (src/cli/commands/tracker.ts): persist → rearm →
 * sentinel.
 *
 * The provider is read from `manifestData.features.tracker.provider` rather than
 * taken as a separate argument, so there is exactly one binding and the sentinel
 * cannot name a value other than the one on disk.
 *
 * A failed manifest write does not abort the install. An unexpected tracker
 * exception reaches the lock wrapper after the manifest has been saved.
 */
export async function persistManifestThenConvergeTracker(opts: ManifestTrackerOptions & {
  /** Report the commit before a tracker error can stop the lock callback. */
  readonly onManifestWritten?: () => void;
}): Promise<ManifestTrackerOutcome> {
  const { devflowDir, claudeDir, manifestData, io } = opts;
  const provider = manifestData.features.tracker.provider;
  const messages: InitLifecycleMessage[] = [];

  // The gate. Non-fatal for the install (which has already succeeded) but
  // decisive for the tracker artifacts: an unpersisted selection converges none
  // of them, so the on-disk state stays internally consistent and the next
  // `devflow init` retries the whole transition from an unchanged starting point.
  try {
    await io.writeManifest(devflowDir, manifestData);
  } catch (error) {
    messages.push({
      level: 'warn',
      text: `Failed to write installation manifest (install succeeded): ${error instanceof Error ? error.message : error}`,
    });
    messages.push({
      level: 'warn',
      text: `Tracker selection (${provider}) was not persisted — the sentinel and attempt counters ` +
        `are unchanged. Re-run devflow init, or devflow tracker --set ${provider}.`,
    });
    return { manifestWritten: false, converged: false, agent: 'unchanged', messages };
  }
  opts.onManifestWritten?.();

  // Converge Setup for every provider unless the user owns an agent named Setup.
  const agentWarnings: string[] = [];
  const artifacts = await io.convergeArtifacts(
    claudeDir,
    effectiveTrackerServers(manifestData.features.tracker),
    (msg) => agentWarnings.push(msg),
    devflowDir,
  );
  for (const text of agentWarnings) messages.push({ level: 'warn', text });

  // D-TRACKER-PARALLEL: the two owners touch disjoint files — the attempt
  // counters and the sentinel — depend on nothing the other writes, and both
  // report through TrackerResult instead of throwing, so they run
  // concurrently and their warnings are pushed in a fixed order regardless of
  // which settles first.
  const [rearm, sentinel] = await Promise.all([
    // [DR-22] The documented re-arm path: devflow init resets the attempt counters
    // so a previously-capped inference gets another five tries.
    opts.preserveAttempts ? undefined : io.rearmInference(devflowDir),
    // [DR-10] Converge the sentinel onto the persisted machine provider: its name
    // for jira/linear, removed for github. The SessionStart hook reads it with a
    // builtin, which is what keeps the machine provider free of forks.
    io.applySentinel(devflowDir, provider),
  ]);
  if (rearm && !rearm.ok) messages.push({ level: 'warn', text: rearm.error });
  if (!sentinel.ok) messages.push({ level: 'warn', text: sentinel.error });

  return {
    manifestWritten: true,
    converged: artifacts.converged && sentinel.ok,
    agent: artifacts.agent,
    messages,
  };
}

type InitSettingsLock = Pick<ProxyUpdateLock, 'stillHeld'>;

/** Commit the install settings only while init owns the update lock. */
export async function commitInitSettings(settingsPath: string, content: string, handle: InitSettingsLock): Promise<boolean> {
  if (!handle.stillHeld()) return false;
  return writeTargetSettings(settingsPath, content, handle.stillHeld);
}

/** The outcome that must survive even if the lock callback stops or fails. */
export interface InitManifestState {
  intended: ManifestSwitchSnapshot;
  persisted: boolean;
  cleanup: CaptureCleanupResult | null;
}

/**
 * D-INIT-UNSAVED-CAPTURE: without a readable prior manifest, the capture hooks
 * can read a missing switch as on. If the write fails, remove only those hooks
 * before the lock is released. A tracker failure cannot undo a committed write.
 */
export async function persistManifestFailClosed(opts: ManifestTrackerOptions & {
  readonly priorReadable: boolean;
  readonly settingsPath: string;
  readonly handle: InitSettingsLock;
  readonly captureIO: CaptureCleanupIO;
}, state: InitManifestState): Promise<ManifestTrackerOutcome | null> {
  if (!opts.handle.stillHeld()) return null;
  state.intended = opts.manifestData.features;
  const outcome = await persistManifestThenConvergeTracker({
    ...opts,
    onManifestWritten: () => { state.persisted = true; },
  });
  if (!state.persisted && !opts.priorReadable) {
    state.cleanup = await removeCaptureHooksFromSettings(opts.settingsPath, opts.handle.stillHeld, opts.captureIO);
    if (state.cleanup === 'lock-lost') return null;
  }
  return outcome;
}

/**
 * Options for the init command parsed by Commander.js
 */
interface InitOptions {
  /** Hidden and retired (D-SCOPE-RETIRED): see {@link resolveRetiredScopeOption}. */
  scope?: string;
  verbose?: boolean;
  plugin?: string;
  ambient?: boolean;
  memory?: boolean;
  hud?: boolean;
  knowledge?: boolean;
  curation?: boolean;
  rules?: boolean;
  /** External model routing. Advanced-only; never part of Recommended defaults. */
  proxy?: boolean;
  /**
   * Behavior rule switch (D-BEHAVIOR-OPT-IN). Opt-in, default off.
   * true → --behavior, false → --no-behavior, undefined → not passed; the seed value is used.
   */
  behavior?: boolean;
  /** Machine archive consent. Without this flag, the wizard can ask. */
  archive?: boolean;
  /**
   * Compliance framework list (comma-separated IDs from parseFrameworkList).
   * string → --compliance <list> (enable with these frameworks)
   * false  → --no-compliance (disable compliance; frameworks remembered)
   * undefined → not passed; seed value used
   */
  compliance?: string | false;
  /**
   * Issue tracker provider ID (github | jira | linear), parsed by parseTrackerId.
   * string    → --tracker <id> (set the machine's default provider, suppress the wizard prompt)
   * undefined → not passed; seed value used
   * There is no --no-tracker: --tracker github is the default (decision D-E).
   */
  tracker?: string;
  /**
   * Machine gate level (full | standard | lean), parsed by parseGateLevel.
   * string    → --gate-level <level> (set the machine level, suppress the wizard prompt)
   * undefined → not passed; the prompt (interactive) or the stored value (otherwise)
   */
  gateLevel?: string;
  security?: SecurityMode;
  hudOnly?: boolean;
  recommended?: boolean;
  advanced?: boolean;
  reset?: boolean;
}

/**
 * The curation move step (#529): rename the global tuning file, then move each target
 * project's ledger folder from the old name to the new one. The targets are the
 * discovered projects (else the current repository) plus the current repository's own
 * ledger root, which the step lists once. State-checked on every run, with no run-once
 * record. Never throws: a project that cannot move is a line, not an exit code.
 *
 * Init runs it after the legacy sweep and BEFORE the manifest is persisted and the
 * disabled-feature queues drain, so the drain sees the moved folder.
 *
 * The own ledger root is looked up within the shared budget (`lookupOwnLedgerRoot`). A
 * lookup that times out is no ledger root: the step moves the other targets, and one
 * skipped line names the repository, unless the repository is itself a project root,
 * where the step's own lookup reports it.
 */
export async function moveCurationData(
  opts: {
    discoveredProjects: readonly string[];
    gitRoot: string | null;
    homeDir: string;
    devflowDir: string;
  },
  lookup: LedgerRootLookupFn = lookupLedgerRoot,
): Promise<InitCurationMoveReport> {
  const loaded = loadCurationMove();
  const roots = projectRoots([...opts.discoveredProjects], opts.gitRoot);
  const own = await lookupOwnLedgerRoot(opts.gitRoot, lookup);
  const report = await runInitCurationMove(
    {
      projectRoots: roots,
      ownLedgerRoot: own.root,
      homeDir: opts.homeDir,
      machineDir: opts.devflowDir,
    },
    {
      ledger: loaded.ok ? realProjectLedgerMoveIO(loaded.value) : { unavailable: formatCurationStoreUnavailable(loaded.error) },
      tuning: realGlobalTuningMoveIO(),
    },
  );
  if (!own.timedOut || opts.gitRoot === null || roots.includes(opts.gitRoot)) return report;
  const skipped = describeOutcome({ kind: 'skipped', root: opts.gitRoot, reason: 'git-root-timed-out' });
  return { ...report, lines: [...report.lines, ...skipped] };
}

/** The ledger root lookup init takes, injectable for tests. */
export type LedgerRootLookupFn = typeof lookupLedgerRoot;

/**
 * The ledger root of the current repository for init's own move and drain
 * (D-LEDGER-MAIN-WORKTREE): one lookup from the working directory, bounded by
 * LEDGER_ROOT_TIMEOUT_MS like the HUD's and the step's lookups, so a repository on a
 * hung mount costs a bounded wait and never stalls init. A lookup that timed out is no
 * root (`root` null, `timedOut` true), so the caller acts on nothing and says so.
 * Outside a git repository (`gitRoot` null) nothing is asked.
 */
export async function lookupOwnLedgerRoot(
  gitRoot: string | null,
  lookup: LedgerRootLookupFn = lookupLedgerRoot,
): Promise<{ readonly root: string | null; readonly timedOut: boolean }> {
  if (gitRoot === null) return { root: null, timedOut: false };
  const found = await lookup(undefined, { timeoutMs: LEDGER_ROOT_TIMEOUT_MS });
  return { root: found.kind === 'root' ? found.root : null, timedOut: found.kind === 'timed-out' };
}

/**
 * The ledger root init's disabled-feature drain acts on, and the one line to print when
 * there is none because git did not answer in time. Asks only when the drain can run: curation
 * is off, in a git repository, and the manifest holding the switch was written. With curation
 * on there is nothing to drain, and with no manifest written the drain does not run, so a
 * line that says it was not drained for want of the root would name the wrong cause.
 */
export async function lookupDrainLedgerRoot(
  opts: { readonly gitRoot: string | null; readonly curationEnabled: boolean; readonly manifestWritten: boolean },
  lookup: LedgerRootLookupFn = lookupLedgerRoot,
): Promise<{ readonly ledgerRoot: string | null; readonly warning: string | null }> {
  if (opts.curationEnabled || opts.gitRoot === null || !opts.manifestWritten) return { ledgerRoot: null, warning: null };
  const own = await lookupOwnLedgerRoot(opts.gitRoot, lookup);
  const warning = own.timedOut
    ? `The curation queue was not drained for ${describeMoveText(opts.gitRoot)}: git did not answer in time. The next init tries again.`
    : null;
  return { ledgerRoot: own.root, warning };
}

/** The queue drains `drainDisabledFeatureQueues` performs — injected for tests. */
export interface DisabledQueueDrainIO {
  drainMemoryQueue(projectRoot: string): Promise<MemoryQueueDrain>;
  drainCurationQueue(ledgerRoot: string): Promise<CurationQueueDrain>;
}

const defaultQueueDrainIO: DisabledQueueDrainIO = { drainMemoryQueue, drainCurationQueue: drainDisabledCurationQueue };

/**
 * Drain this repo's memory and curation queues for each feature init switched
 * off, so stale turns are not processed on a future re-enable — the same drains
 * `devflow memory --disable` and `devflow curation --disable` perform (the curation
 * drain also removes the pending rows of the backups a move left). Other
 * repos' queues are inert: every gate reads the machine-wide switch, so nothing
 * appends to or processes them while the feature is off.
 *
 * D-INIT-DRAIN-AFTER-SWITCH: the drain runs only AFTER the manifest holding the
 * switch is persisted (`manifestWritten`), the order the standalone toggles use
 * (write the switch, then drain). The capture hooks read the manifest on every
 * turn, so draining first left a window — the whole install — in which a
 * concurrent session, still reading the old "on", appended turns that then
 * survived the disable. When the manifest write failed the feature is still on
 * everywhere, so its queue is live and is left alone.
 *
 * D-LEDGER-MAIN-WORKTREE: each queue drains where the hooks write it — memory at
 * this checkout's toplevel (`gitRoot`), curation at the ledger root (`ledgerRoot`,
 * lookupOwnLedgerRoot), which in a linked worktree is the main checkout.
 *
 * Returns one warning for each drain refused because a folder on the way to its
 * queue is a symbolic link (D-CLI-NO-SYMLINK), one for a curation drain that
 * could not list the backups (the live queue is drained then), one for a curation
 * drain that left the project alone because git tracks a data folder or did not answer
 * (the fixed notice of a paused curation area), and one for a memory drain that left the project
 * alone because git tracks the memory folder or did not answer (the fixed notice of a
 * paused memory area); the caller prints them. When the move step has printed its own
 * notice of a skipped move for the ledger root (`shownSkip`, its reason), the curation
 * drain's line is only the short sentence that the queue was not drained.
 */
export async function drainDisabledFeatureQueues(
  opts: {
    gitRoot: string | null;
    ledgerRoot: string | null;
    memoryEnabled: boolean;
    curationEnabled: boolean;
    manifestWritten: boolean;
    shownSkip?: MoveSkipReason | null;
  },
  io: DisabledQueueDrainIO = defaultQueueDrainIO,
): Promise<readonly string[]> {
  if (!opts.manifestWritten) return [];
  const refused: string[] = [];
  if (!opts.memoryEnabled && opts.gitRoot !== null) {
    const memory = await io.drainMemoryQueue(opts.gitRoot);
    if (!memory.drained) refused.push(formatMemoryNotDrained(memory));
  }
  if (!opts.curationEnabled && opts.ledgerRoot !== null) {
    const curation = await io.drainCurationQueue(opts.ledgerRoot);
    if (!curation.drained) refused.push(formatCurationNotDrained(curation, opts.shownSkip ?? null));
    else if (curation.warning !== undefined) refused.push(curation.warning);
  }
  return refused;
}

/** What init prints when the install stops in the middle: the files it wrote stay on disk. */
export const INCOMPLETE_INSTALL_HELP =
  'The install is not complete. Correct the cause, then run `npx devflow-kit init` again: it repairs this install. ' +
  'To remove the files instead, run `npx devflow-kit uninstall`.';

export type ManifestLockResult<T> = Awaited<ReturnType<typeof withProxyUpdateLock<T | null>>>;

interface ManifestSettlementIO {
  stopSpinner(): void;
  warn(message: string): void;
  error(message: string): void;
  setExitCode(code: number): void;
  readSettings: CaptureCleanupIO['readFile'];
  lookupDrainLedgerRoot: (input: Parameters<typeof lookupDrainLedgerRoot>[0]) => ReturnType<typeof lookupDrainLedgerRoot>;
  drain: DisabledQueueDrainIO;
}

/** Report the write outcome after the lock. Defer the drain until its place in the summary. */
export async function settleManifestStep<T>(input: {
  readonly lock: ManifestLockResult<T>;
  readonly state: Readonly<InitManifestState>;
  readonly priorReadable: boolean;
  readonly prior: ManifestSwitchSnapshot | null;
  readonly settingsPath: string;
  readonly gitRoot: string | null;
  readonly memoryEnabled: boolean;
  readonly curationEnabled: boolean;
  readonly curationMove: Pick<InitCurationMoveReport, 'leftAlone'>;
}, io: ManifestSettlementIO): Promise<
  { kind: 'stop' } | { kind: 'continue'; value: T; runDrain: () => Promise<void> }
> {
  const { lock, state, priorReadable, prior, settingsPath, gitRoot, memoryEnabled, curationEnabled, curationMove } = input;
  const { persisted, intended } = state;

  const value = lock.ok ? lock.value : null;
  let captureMayBeOn = false;
  if (value === null) {
    io.stopSpinner();
    const reason = lock.ok ? routingConfigWriteMessage('lock-lost') : proxyUpdateLockMessage(lock.error, 'init');
    io.error(`${reason}\nDevflow installed files. Run \`devflow init\` again to finish.`);
    io.setExitCode(1);

    if (!persisted && !priorReadable) {
      try {
        captureMayBeOn = captureHookState(await io.readSettings(settingsPath, 'utf-8')) !== 'none';
      } catch (error) {
        captureMayBeOn = !(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT');
      }
    }
  }

  const cleanup = value === null ? null : state.cleanup;
  for (const line of unsavedManifestLines({ priorReadable, persisted, cleanup, captureMayBeOn, prior, intended })) {
    io.warn(line.message);
  }
  if (value === null) return { kind: 'stop' };

  return {
    kind: 'continue', value,
    runDrain: async () => {
      const drainRoot = await io.lookupDrainLedgerRoot({ gitRoot, curationEnabled, manifestWritten: persisted });
      if (drainRoot.warning !== null) io.warn(drainRoot.warning);
      const refused = await drainDisabledFeatureQueues({
        gitRoot, ledgerRoot: drainRoot.ledgerRoot, memoryEnabled, curationEnabled, manifestWritten: persisted,
        shownSkip: shownSkipAt(curationMove, drainRoot.ledgerRoot),
      }, io.drain);
      for (const line of refused) io.warn(line);
    },
  };
}

/**
 * The manifest `devflow init --hud-only` writes. Pure — never mutates `existing`.
 *
 * D-HUD-ONLY-PRESERVE: over a prior install, --hud-only installs the HUD and
 * nothing else, so the manifest keeps every recorded value — plugins, version,
 * installedAt and every feature — and only `features.hud` turns on. The
 * earlier shape rewrote the whole record as a HUD-only fresh install (ambient,
 * memory, curation, knowledge, rules and proxy all `false`, plugins `[]`) while
 * leaving those features' artifacts on disk: the record stopped describing the
 * machine, the next re-init seeded every feature off, and with
 * memory/curation/knowledge switched by the manifest alone
 * (D-FEATURES-NARROW-ONLY) a HUD install would have really disabled them
 * everywhere. `version` is kept too: --hud-only reinstalls no plugin, and a
 * bumped version would make the next init skip the upgrade it still owes.
 *
 * With no prior manifest the result is the fresh HUD-only record: every other
 * feature off, which is what is installed. `readManifest()` also reads a manifest it
 * refuses as no manifest, so `refusedGateLevel` carries the machine gate level found in
 * the raw file (`readStoredGateLevel`): the fresh record keeps it exactly as stored,
 * malformed and `null` included, and holds no key when it is `undefined`. Init never
 * writes a gate level the user did not choose. It is ignored over a prior install,
 * whose own level is already kept.
 */
export function buildHudOnlyManifest(
  existing: ManifestData | null,
  version: string,
  now: string,
  refusedGateLevel?: unknown,
): ManifestData {
  if (existing !== null) {
    return {
      ...existing,
      features: { ...existing.features, hud: true },
      updatedAt: now,
    };
  }
  return {
    version,
    plugins: [],
    scope: 'user',
    features: {
      ambient: false, memory: false, hud: true, knowledge: false,
      curation: false, rules: false, flags: {}, proxy: false,
      behavior: false,
      tdd: true,
      design: false,
      compliance: { enabled: false, frameworks: [] },
      // The exported default, not a literal — the one constant every other
      // module reads, so a moved default moves here too.
      tracker: { provider: DEFAULT_TRACKER_PROVIDER },
      ...(refusedGateLevel !== undefined ? { gateLevel: refusedGateLevel } : {}),
    },
    installedAt: now,
    updatedAt: now,
  };
}

/**
 * The plugin names `init --hud-only` renders the orchestrator charter for. Pure.
 *
 * D-CHARTER-INSTALL-RENDER: --hud-only reinstalls no plugin, so the installed charter must keep describing
 * what the manifest says is installed: the recorded plugins, with a deleted name pruned and a legacy name
 * mapped as every other partial run does (`resolvePluginList`), and only names this registry has kept
 * ({@link registeredPluginNames}). With no manifest, or one `readManifest()` refused, nothing is known to be installed, so the set is EMPTY: the
 * render then names no workflow. The registry fallback that uninstall takes
 * would hand a machine with no record every workflow's routing line, which is the failure the render exists
 * to prevent.
 */
export function hudOnlyCharterPlugins(manifest: ManifestData | null): string[] {
  return registeredPluginNames(resolvePluginList([], manifest, true));
}

/**
 * The line `init --hud-only` prints when the version the manifest records is not the
 * running version, or null when there is nothing to say. Pure.
 *
 * `--hud-only` refreshes the scripts under ~/.devflow and leaves the installed
 * commands and agents alone, so after an upgrade or a downgrade the prompts and the
 * scripts they call can disagree until a full init. The window is accepted; this
 * line names it, in either direction, and ends with the remedy. A machine with no
 * readable manifest records no version, so there is nothing to compare. The recorded
 * version is hand-editable file content, so it prints through `describeEchoedValue`.
 */
export function formatHudOnlySkew(recordedVersion: string | null, runningVersion: string | null): string | null {
  if (recordedVersion === null || installedVersionMatches(recordedVersion, runningVersion)) return null;
  return `The installed prompts come from devflow ${describeEchoedValue(recordedVersion)} and this CLI is ${runningVersion ?? 'of unknown version'}. ` +
    '--hud-only refreshed only the scripts, so run `devflow init` to update the prompts.';
}

async function refreshArchiveBundle(devflowDir: string, warn: (message: string) => void): Promise<void> {
  const updated = await updateArchiveBundle(devflowDir);
  if (!updated.ok) warn(typeof updated.error === 'object'
    ? formatArchiveError(updated.error)
    : `Could not update the optional session archive (${updated.error}).`);
}

/** What `init` does with the retired `--scope` value it was given. */
export type RetiredScopeDecision =
  | { kind: 'proceed' }
  | { kind: 'refuse'; message: string };

/**
 * Decide what `init --scope <value>` does now that there is one install scope.
 * Pure — the action performs the exit.
 *
 * D-SCOPE-RETIRED: `--scope` is kept as a hidden option so existing scripts keep
 * parsing. `user` (any case) is exactly the no-flag install. `local` is refused
 * before anything is written: the repo-local install wrote `<repo>/.claude` and
 * `<repo>/.devflow` while every hook and prompt read `~/.devflow`, so it never
 * worked, and the only thing left to do with one is remove it. Any other value
 * is refused the same way rather than silently treated as `user`.
 */
export function resolveRetiredScopeOption(scope: string | undefined): RetiredScopeDecision {
  if (scope === undefined || scope.toLowerCase() === 'user') return { kind: 'proceed' };
  if (scope.toLowerCase() === 'local') {
    return {
      kind: 'refuse',
      message: 'Project-local installs are no longer supported: Devflow installs machine-wide only. ' +
        'To remove an old project-local install, run `devflow uninstall --scope local` to clean up.',
    };
  }
  return {
    kind: 'refuse',
    message: `Unknown --scope value "${scope}": Devflow installs machine-wide only (omit --scope).`,
  };
}

/** The line init prints after removing old hook log folders (D-LOG-DIR-CAP). Pure. */
export function formatLogPruneLine(report: LogDirPruneReport): string {
  const base = `Removed ${report.removed} old hook log folder${report.removed === 1 ? '' : 's'} ` +
    `(keeping the ${MAX_HOOK_LOG_DIRS} most recent)`;
  return report.overCap > 0 ? `${base}; ${report.overCap} more go on the next init` : base;
}

/**
 * The warning init prints when the running CLI is older than the one that last
 * installed this machine, or null. Pure.
 *
 * D-INIT-DOWNGRADE-WARN: a downgrade is allowed — an older CLI installs a
 * consistent older devflow — but never silent: its install sweeps every skill,
 * agent and command the newer version added as an orphan, and settings the newer
 * version wrote may mean nothing to it. The warning names both versions and how
 * to get back; nothing blocks.
 */
export function formatDowngradeWarning(upgrade: UpgradeInfo, version: string): string | null {
  if (!upgrade.isDowngrade || upgrade.previousVersion === null) return null;
  return `Downgrading: this machine was installed by devflow v${upgrade.previousVersion}, newer than this CLI (v${version}). ` +
    'Assets only the newer version ships will be removed. To keep them, run the newer CLI instead ' +
    '(npx devflow-kit@latest init).';
}

/**
 * The warning init prints when it leaves a repository's `.devflow/config.json`
 * alone (D-CONFIG-NO-REPAIR). Pure.
 */
export function formatManagedConfigWriteError(error: ManagedConfigWriteError): string {
  switch (error.kind) {
    case 'malformed':
      return `${error.path} is not a valid config (not a JSON object, or a key appears twice) — left unchanged. ` +
        'Fix it by hand; until then devflow treats it as unreadable.';
    case 'unreadable':
      return `${error.path} could not be read (${error.detail}) — left unchanged.`;
    case 'write-failed':
      return `Could not write ${error.path}: ${error.detail}`;
    default: {
      const exhaustive: never = error;
      return exhaustive;
    }
  }
}

/**
 * The git repositories Claude has worked in, as project roots: every
 * history.jsonl project with a `.git`, less any rooted at HOME (D-INIT-NOT-HOME).
 */
async function discoverRepoRoots(claudeDir: string, homeDir: string): Promise<string[]> {
  return withoutHomeRoots(await discoverProjectGitRoots(claudeDir), homeDir);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const initCommand = new Command('init')
  .description('Initialize Devflow for Claude Code')
  .addOption(new Option('--scope <type>', 'Retired: Devflow installs machine-wide only').hideHelp())
  .option('--verbose', 'Show detailed installation output')
  .option('--plugin <names>', 'Install specific plugin(s), comma-separated (e.g., implement,code-review)')
  .option('--ambient', 'Enable ambient mode (orchestrator charter + per-prompt reminder)')
  .option('--no-ambient', 'Disable ambient mode')
  .option('--memory', 'Enable working memory (session context preservation)')
  .option('--no-memory', 'Disable working memory hooks')
  .option('--hud', 'Enable HUD (git info, context usage, session stats)')
  .option('--no-hud', 'Disable HUD status line')
  .option('--knowledge', 'Enable feature knowledge bases')
  .option('--no-knowledge', 'Disable feature knowledge bases')
  .option('--curation', 'Enable curation (decision/pitfall tracking)')
  .option('--no-curation', 'Disable curation (decision/pitfall tracking)')
  .option('--rules', 'Enable rules (always-on engineering principles)')
  .option('--no-rules', 'Disable rules')
  .option('--proxy', 'Enable external model routing (GPT models via your OpenAI/Codex subscription)')
  .option('--no-proxy', 'Disable external model routing')
  .option('--behavior', 'Enable the behavior rule (agents reply in ASD-STE100 Simplified Technical English; off by default)')
  .option('--no-behavior', 'Disable the behavior rule')
  .option('--compliance <list>', 'Enable compliance with comma-separated framework IDs (e.g., gdpr,hipaa); installs the steps that post evidence and summaries to GitHub or a tracker')
  .option('--no-compliance', 'Disable compliance (removes the rule and every step that posts evidence or summaries to GitHub or a tracker; the skill and framework references stay installed; frameworks remembered for re-enable)')
  .option('--archive', 'Turn on the optional session archive for this computer')
  .option('--no-archive', 'Turn off the session archive and keep the stores')
  .option('--tracker <id>', 'The machine\'s default issue tracker provider: github, jira, or linear')
  .option('--gate-level <full|standard|lean>', 'The machine\'s default gate level: full, standard, or lean (skips the gate level prompt)')
  .option('--security <mode>', 'Security deny list location: user, managed, or none', /^(user|managed|none)$/i)
  .option('--hud-only', 'Install only the HUD (no plugins, hooks, or extras); cannot be used with --reset or --gate-level')
  .option('--recommended', 'Ask nothing: keep the saved settings, or use the defaults and the language plugins that fit this project')
  .option('--advanced', 'Show all configuration prompts')
  .option('--reset', 'Factory reset — restore all defaults, ignoring prior installation state; cannot be used with --plugin or --hud-only')
  .action((options: InitOptions) => runWithLateBackupReport(async (backupReport) => {
    const runningVersion = await readRunningVersion();
    const version = runningVersion ?? 'unknown';

    const verbose = options.verbose ?? false;

    // Start the CLI flow
    p.intro(color.bgCyan(color.black(` Devflow v${version} `)));

    // --reset + --plugin are mutually exclusive: --reset clears prior state while --plugin
    // does a partial install that relies on the existing manifest — contradictory intents.
    if (options.reset && options.plugin) {
      p.log.error('--reset and --plugin are mutually exclusive. Use --reset alone to restore defaults, or --plugin to update a specific plugin.');
      process.exit(1);
    }

    // --reset + --hud-only: --hud-only keeps every recorded value (D-HUD-ONLY-PRESERVE), so the
    // pair is refused before anything is written rather than --reset silently ignored.
    if (options.reset && options.hudOnly) {
      p.log.error('--reset cannot be used with --hud-only, which installs only the HUD. To restore defaults, run init --reset without --hud-only.');
      process.exit(1);
    }

    // Parse --gate-level at the boundary, before anything is written (--hud-only writes early).
    // Strict — reject, never repair — so a typo'd level exits here rather than being ignored.
    let cliGateLevel: GateLevel | undefined;
    {
      const gateLevelResult = resolveGateLevelInitState(options.gateLevel, !!options.hudOnly);
      if (gateLevelResult !== undefined) {
        if (!gateLevelResult.ok) {
          p.log.error(gateLevelResult.error);
          process.exit(1);
        }
        cliGateLevel = gateLevelResult.value;
      }
    }

    // D-SCOPE-RETIRED: refuse a retired --scope value before anything is written.
    const scopeDecision = resolveRetiredScopeOption(options.scope);
    if (scopeDecision.kind === 'refuse') {
      p.log.error(scopeDecision.message);
      process.exit(1);
    }

    // The install locations, resolved once. They fail only with no home directory.
    const resolvedPaths = resolveInstallationPaths();
    if (!resolvedPaths.ok) {
      p.log.error(resolvedPaths.error);
      process.exit(1);
    }
    const { homeDir, claudeDir, devflowDir } = resolvedPaths.value;
    const target = getInstallTarget(claudeDir);
    const retiredHudReader = path.join(devflowDir, 'scripts', 'hud', 'codex-usage.js');

    // --hud-only: install only HUD (skip plugins, hooks, extras)
    if (options.hudOnly) {
      // Save HUD config
      const existingHud = loadHudConfig();
      saveHudConfig({ ...existingHud, enabled: true });

      // Update statusLine in settings.json
      const { settingsPath } = target;
      try {
        let content: string;
        try {
          content = await fs.readFile(settingsPath, 'utf-8');
        } catch {
          content = '{}';
        }
        const updated = addHudStatusLine(content, devflowDir);
        await writeTargetSettings(settingsPath, updated);
      } catch (error) {
        p.log.error(`Failed to update settings: ${error instanceof Error ? error.message : error}`);
        process.exit(1);
      }

      // Read the existing manifest: over a prior install, --hud-only touches only
      // the HUD (D-HUD-ONLY-PRESERVE in buildHudOnlyManifest). Read before the scripts are
      // installed, so the charter render works from the record as the run found it.
      let existingHudManifest: ManifestData | null = null;
      try {
        existingHudManifest = await readManifest(devflowDir);
      } catch { /* absent on fresh install — existingHudManifest stays null */ }

      // Install HUD scripts to devflow dir. The orchestrator charter renders for the plugins
      // the manifest records, and for the empty set when it records none
      // (D-CHARTER-INSTALL-RENDER). A render failure is a warning.
      try {
        await installScripts({
          devflowDir,
          scriptsTarget: path.join(devflowDir, 'scripts'),
          plugins: hudOnlyCharterPlugins(existingHudManifest),
          warn: (msg) => p.log.warn(msg),
        });
      } catch (error) {
        p.log.error(`Failed to install HUD scripts: ${error instanceof Error ? error.message : error}`);
        process.exit(1);
      }

      await refreshArchiveBundle(devflowDir, msg => p.log.warn(msg));

      // A manifest readManifest() refuses reads as none, but its machine gate level is still
      // stored there: --hud-only keeps it and says so, as the full init does. --reset with
      // --hud-only is refused above, so nothing asks to forget it.
      const hudStoredGate = await readStoredGateLevel(devflowDir, existingHudManifest, false);

      let hudManifestWritten = false;
      try {
        await writeManifest(
          devflowDir,
          buildHudOnlyManifest(existingHudManifest, version, new Date().toISOString(), hudStoredGate.value),
        );
        hudManifestWritten = true;
      } catch { /* non-fatal */ }
      if (hudStoredGate.origin !== 'manifest') {
        logSummaryLines(formatGateLevelSummary({
          level: hudStoredGate.value,
          priorLevel: hudStoredGate.value,
          priorOrigin: hudStoredGate.origin,
          kept: true,
          manifestWritten: hudManifestWritten,
        }));
      }

      if (existsSync(retiredHudReader)) {
        const opened = await openBackupSession({ claudeDir, devflowDir });
        if (opened.ok) {
          backupReport.begin(opened.session);
          await opened.session.removeExact(retiredHudReader);
          backupReport.print();
        } else {
          p.log.warn('Could not remove the previous Codex quota reader.');
        }
      }

      const hudOnlySkew = formatHudOnlySkew(existingHudManifest?.version ?? null, runningVersion);
      if (hudOnlySkew !== null) p.log.warn(hudOnlySkew);

      p.log.success('HUD installed');
      p.log.info(`Configure later: ${color.cyan('devflow hud --status')}`);
      p.outro(color.green('HUD-only install complete.'));
      return;
    }

    // ── Hoisted reads: the prior state that seeds the prompts (InitSeed, Phase 4) ──
    let existingManifest: ManifestData | null = null;
    try {
      existingManifest = await readManifest(devflowDir, {
        heal: false,
        allowUnknownVersion: !!options.plugin,
        onWarning: (message) => p.log.warn(message),
      });
    } catch { /* unreadable manifest — seeded as a fresh install */ }
    // The stored machine gate level, and where it was found. readManifest() reads a manifest it
    // refuses (a missing required field, a byte-order mark, unparseable JSON) as no manifest, so
    // the seed holds no level for it, yet `devflow gates` and the settings resolver still read
    // that file's level. Init never writes a level the user did not choose, so when readManifest()
    // returned none the raw file decides: a level found in it is the level the run replaces, and
    // is kept as stored unless --reset asks to forget it. A file that cannot be read at all is
    // reported as "unreadable". This is an init-side override; the seed itself still comes from
    // the manifest alone.
    const { stored: rawGate, rawKind } = await readStoredGateState(devflowDir, existingManifest, !!options.reset);
    // D-UNINSTALL-COPY: with no manifest at all, the choices that the last full uninstall saved
    // seed this run. They are choices only: nothing is installed, so `existingManifest` stays null
    // for the upgrade, the partial plugin list and the install time. --reset ignores them.
    const savedChoices = rawKind === 'absent' && !options.reset ? await readUninstallCopy(devflowDir) : null;
    const priorChoices = existingManifest ?? savedChoices;
    const storedGate: StoredGateLevel = savedChoices === null
      ? rawGate
      : { origin: 'manifest', value: savedChoices.features.gateLevel };
    if (savedChoices !== null) {
      p.log.info(`Using the choices that your last uninstall saved in ${getUninstallCopyDir(devflowDir)}. To start from the defaults, run \`devflow init --reset\`.`);
    }
    // D-INIT-NOT-HOME (same-location.ts): a repository rooted at HOME is no
    // project, so init treats it as no repository — no .devflow/config.json (that
    // would be the machine root's), no .claudeignore, no .gitignore block, no
    // per-project migration or queue drain.
    const cwdGitRoot = await getGitRoot();
    const homeRootedRepo = cwdGitRoot !== null && await isSameLocation(cwdGitRoot, homeDir);
    const gitRoot = homeRootedRepo ? null : cwdGitRoot;
    if (homeRootedRepo) {
      p.log.info('This git repository is rooted at your home directory, so init writes no per-repository files here.');
    }
    const earlyProjectConfig: FeatureConfig | null = gitRoot
      ? await readConfigIfPresent(gitRoot)
      : null;
    let earlySettingsJson: string | null = null;
    try {
      earlySettingsJson = await fs.readFile(target.settingsPath, 'utf-8');
    } catch { /* settings.json absent — treated as empty */ }
    // --reset: factory reset — treat as a fresh install for all seeding and routing decisions.
    // The REAL existingManifest / earlySettingsJson are still used below for installedAt
    // preservation, upgrade messaging, and security deny-state detection. resolveResetGatedInputs
    // discards the manifest, config, AND settings snapshot under --reset so the seed collapses to
    // registry defaults — including viewMode 'default' (an externally-set /focus in settings.json
    // must not survive a factory reset).
    const { seedManifest, seedConfig, seedSettings } = resolveResetGatedInputs(
      !!options.reset, priorChoices, earlyProjectConfig, earlySettingsJson ?? '',
    );
    const priorSeed = resolveInitSeed(seedManifest, seedSettings, DEVFLOW_PLUGINS);
    // The uninstall removed devflow's own values, so a value that is in settings.json now is the
    // user's. Saved flags claim nothing: they give way to it (D-ADOPT-RESPECTS-USER).
    const seed = savedChoices === null
      ? priorSeed
      : { ...priorSeed, flags: respectUserOwnedSettings(priorSeed.flags, null, seedSettings) };

    // Early validation: parse --compliance <list> at the boundary before any prompts (PF-parse-at-boundary).
    // options.compliance: string → --compliance <list>; false → --no-compliance; undefined → not passed
    let cliComplianceOverride: ComplianceFeatureState | undefined;
    {
      const complianceStateResult = resolveComplianceInitState(
        options.compliance,
        seed.features.compliance.frameworks,
      );
      if (complianceStateResult !== undefined) {
        if (!complianceStateResult.ok) {
          p.log.error(complianceStateResult.error);
          process.exit(1);
        }
        cliComplianceOverride = complianceStateResult.value;
      }
    }

    // Early validation: parse --tracker <id> at the boundary before any prompts.
    // Strict — reject, never repair — so a typo'd provider exits here rather than
    // installing mechanics for a tracker the user did not name.
    let cliTrackerOverride: TrackerFeatureState | undefined;
    {
      const trackerStateResult = resolveTrackerInitState(options.tracker);
      if (trackerStateResult !== undefined) {
        if (!trackerStateResult.ok) {
          p.log.error(trackerStateResult.error);
          process.exit(1);
        }
        cliTrackerOverride = trackerStateResult.value;
      }
    }

    if (options.recommended && options.advanced) {
      p.log.error('Cannot use both --recommended and --advanced. Pick one.');
      process.exit(1);
    }
    // --recommended asks nothing, also in a terminal.
    const canAsk = process.stdin.isTTY === true && !options.recommended;

    // Select plugins to install
    let selectedPlugins: string[] = [];
    let projectLanguages: string[] = [];
    if (options.plugin) {
      // Friendly redirect for retired feature plugins (e.g. devflow-compliance → `devflow compliance`).
      // Strip retired names, emit the notice, and continue with the remaining plugins so that a
      // mixed list like `devflow-implement,devflow-compliance` still installs devflow-implement.
      // Exit 0 only when nothing non-retired remains (compliance-only invocation).
      const rawNames = options.plugin.split(',').map((s: string) => s.trim());
      const redirect = resolveFeatureRedirect(rawNames);
      if (redirect.notice) {
        p.log.info(redirect.notice);
      }
      if (redirect.remaining.length === 0) {
        process.exit(0);
      }
      const { selected, invalid } = parsePluginSelection(redirect.remaining.join(','), DEVFLOW_PLUGINS);
      selectedPlugins = selected;

      if (invalid.length > 0) {
        p.log.error(`Unknown plugin(s): ${invalid.join(', ')}`);
        p.log.info(`Valid plugins: ${DEVFLOW_PLUGINS.map(pl => pl.name).join(', ')}`);
        process.exit(1);
      }
    } else if (canAsk) {
      // Short hints to prevent overflow in multiselect — full descriptions live in plugins.ts
      const pluginHints: Record<string, string> = {
        'devflow-plan': 'gap analysis, design review',
        'devflow-implement': 'code, validate, self-review, PR',
        'devflow-code-review': 'parallel specialized Review agents',
        'devflow-resolve': 'fix review issues by risk',
        'devflow-debug': 'competing hypotheses',
        'devflow-explore': 'codebase exploration + knowledge bases',
        'devflow-research': 'multi-type research with synthesis',
        'devflow-release': 'adaptive release with learned config',
        'devflow-self-review': 'Polish agent + Harden agent',
        'devflow-bug-analysis': 'proactive bug finding, post-pipeline',
        'devflow-typescript': 'TypeScript patterns',
        'devflow-react': 'React patterns',
        'devflow-accessibility': 'WCAG compliance',
        'devflow-ui-design': 'typography, color, spacing',
        'devflow-go': 'Go patterns',
        'devflow-java': 'Java patterns',
        'devflow-python': 'Python patterns',
        'devflow-rust': 'Rust patterns',
      };

      const { workflow, language } = partitionSelectablePlugins(DEVFLOW_PLUGINS);

      const toChoice = (pl: PluginDefinition) => ({
        value: pl.name,
        label: pl.name.replace('devflow-', ''),
        hint: pluginHints[pl.name] ?? pl.description,
      });

      const workflowChoices = workflow.map(toChoice);
      const languageChoices = language.map(toChoice);

      // Pre-seed from prior state: if this is a re-init, seed.workflowPlugins carries the prior selection;
      // on fresh installs it defaults to the non-optional workflow plugins.
      const workflowInitialValues = seed.workflowPlugins;

      // Bounded selection loop — max 3 attempts (reliability rule: no unbounded loops)
      const MAX_ATTEMPTS = 3;
      let attempts = 0;

      while (attempts < MAX_ATTEMPTS) {
        attempts++;

        // Step 1 — Workflow plugins (skip if empty bucket)
        let workflowSelected: string[] = [];
        if (workflowChoices.length > 0) {
          const step1 = await p.multiselect({
            message: 'Step 1 — Workflow plugins',
            options: workflowChoices,
            initialValues: workflowInitialValues,
            required: false,
          });
          if (p.isCancel(step1)) {
            p.cancel('Installation cancelled.');
            process.exit(0);
          }
          workflowSelected = step1;
        }

        // Step 2 — Language plugins (skip if empty bucket)
        let languageSelected: string[] = [];
        if (languageChoices.length > 0) {
          const step2 = await p.multiselect({
            message: 'Step 2 — Language & ecosystem plugins',
            options: languageChoices,
            // Pre-seed from prior state (empty array on fresh installs)
            initialValues: seed.languagePlugins,
            required: false,
          });
          if (p.isCancel(step2)) {
            p.cancel('Installation cancelled.');
            process.exit(0);
          }
          languageSelected = step2;
        }

        const { plugins: combined, accepted } = combineSelection(workflowSelected, languageSelected);

        if (accepted) {
          selectedPlugins = combined;
          break;
        }

        if (!shouldRetry(attempts, MAX_ATTEMPTS, accepted)) {
          p.cancel('Installation cancelled — no plugins selected.');
          process.exit(0);
        }
        p.log.warn('Select at least one plugin.');
      }
    } else {
      projectLanguages = gitRoot === null
        ? []
        : await detectLanguagePlugins(gitRoot, partitionSelectablePlugins(DEVFLOW_PLUGINS).language);
      selectedPlugins = resolveUnaskedPlugins(seedManifest === null ? null : seed, projectLanguages, DEVFLOW_PLUGINS);
    }

    // ╭──────────────────────────────────────────────────────────╮
    // │  Setup mode: Recommended vs Advanced                     │
    // ╰──────────────────────────────────────────────────────────╯

    // Determine setup mode: --recommended, --advanced, interactive prompt, or non-TTY default
    //
    // modePromptShown: true only when the Setup-mode p.select actually ran (i.e. the user
    // was shown a live interactive prompt and made an active choice). Used by
    // shouldRunComplianceStep to preserve the promptless contracts of --recommended and !isTTY
    // without re-checking the mode name.
    let modePromptShown = false;
    let useRecommended: boolean;
    if (options.recommended) {
      useRecommended = true;
    } else if (options.advanced) {
      useRecommended = false;
    } else if (!process.stdin.isTTY) {
      useRecommended = true;
    } else if (seedManifest !== null) {
      // Re-init: skip the Recommended/Advanced mode prompt entirely and go straight to
      // advanced-style prompts pre-seeded from prior state. Enter-through keeps everything.
      // (seedManifest is null under --reset, so that path shows the mode prompt again.)
      p.log.info(savedChoices === null
        ? 'Existing installation detected — press Enter through prompts to keep current settings.'
        : 'Press Enter through the prompts to keep the saved choices.');
      useRecommended = false;
    } else {
      const modeChoice = await p.select({
        message: 'Setup mode',
        options: [
          { value: 'recommended', label: 'Recommended', hint: 'sensible defaults, quick setup' },
          { value: 'advanced', label: 'Advanced', hint: 'configure each option individually' },
        ],
      });
      if (p.isCancel(modeChoice)) {
        p.cancel('Installation cancelled.');
        process.exit(0);
      }
      // The mode prompt ran and completed — record that the user made an active choice.
      modePromptShown = true;
      useRecommended = modeChoice === 'recommended';
    }

    if (!useRecommended && !process.stdin.isTTY) {
      p.log.error('--advanced requires an interactive terminal. Use --recommended or pass explicit flags (e.g., --no-ambient).');
      process.exit(1);
    }

    const archiveConsent = loadArchiveConsent();
    const savedArchive = archiveConsent.ok ? archiveConsent.value.readConsent(devflowDir) : undefined;
    const priorArchive = savedArchive?.ok === true && savedArchive.value.kind === 'valid' ? savedArchive.value.consent : undefined;
    const archiveChoice = await runArchiveStep({
      mode: useRecommended ? 'recommended' : 'advanced',
      modePromptShown,
      isTTY: process.stdin.isTTY === true,
      current: priorArchive?.all === true,
      hasEnabledProject: Object.values(priorArchive?.projects ?? {}).some(entry => entry.state === 'on'),
      reset: options.reset === true,
      override: options.archive,
    }, { note: clackNote, select: clackSelect, info: p.log.info, warn: p.log.warn });
    if (archiveChoice.kind === 'cancel') {
      p.cancel('Installation cancelled.');
      process.exit(0);
    }

    // Feature toggles — seeded from prior state (fresh installs use registry defaults via seed)
    let ambientEnabled = seed.features.ambient;
    let memoryEnabled = seed.features.memory;
    let hudEnabled = seed.features.hud;
    let knowledgeEnabled = seed.features.knowledge;
    let curationEnabled = seed.features.curation;
    let rulesEnabled = seed.features.rules;
    // proxy: Advanced-only; Recommended path carries seed value unchanged.
    // Fresh installs → false (FEATURE_DEFAULTS.proxy). Re-inits → prior manifest value.
    // --reset → false (resolveResetGatedInputs null-seeds the manifest).
    // Where a part can not run (D-WINDOWS-LIMITS), its choice is always "off", and no step asks.
    const routingLimit = limitHere('routing');
    if (options.proxy === true && routingLimit !== null) p.log.warn(routingLimit);
    let proxyEnabled = seed.features.proxy;
    let proxyChoice = routingLimit === null ? options.proxy : false;
    const memoryLimit = limitHere('memory');
    if (options.memory === true && memoryLimit !== null) p.log.warn(memoryLimit);
    const memoryOption = memoryLimit === null ? options.memory : false;
    const knowledgeLimit = limitHere('knowledge');
    if (options.knowledge === true && knowledgeLimit !== null) p.log.warn(knowledgeLimit);
    const knowledgeOption = knowledgeLimit === null ? options.knowledge : false;
    // behavior (D-BEHAVIOR-OPT-IN): opt-in, manifest-group like proxy. Fresh installs and --reset
    // → false (FEATURE_DEFAULTS.behavior); re-inits and the Recommended path keep the prior
    // manifest value; only --behavior/--no-behavior and the Advanced wizard change it.
    let behaviorEnabled = seed.features.behavior;
    // tdd: a machine switch init only carries: the seed holds the prior manifest value (on when the
    // manifest has none, and under --reset), and no flag or wizard step changes it. `devflow tdd`
    // is the only command that changes the value; `init --reset` turns it back on.
    const tddEnabled = seed.features.tdd;
    // compliance: manifest-group (like proxy); seed from prior manifest value.
    // CLI override applied below in both Recommended and Advanced paths.
    let complianceEnabled = seed.features.compliance.enabled;
    let complianceFrameworks = seed.features.compliance.frameworks;
    // tracker: manifest-group (like proxy and compliance); seed from prior manifest.
    // CLI override applied below in both Recommended and Advanced paths.
    let trackerProvider: TrackerProvider = seed.features.tracker.provider;
    // The tracker tool servers (D-TRACKER-SERVER-ALLOWLIST) are set by `devflow tracker --servers`
    // alone, so init carries the prior value through untouched: it stamps the installed agents
    // with it and writes it back to the manifest. Absent stays absent (the default list).
    const trackerServers = seed.features.tracker.servers;
    // The machine gate level (features.gateLevel), shared with `devflow gates --set`. The seed holds
    // it raw: `undefined` only for an absent key or a --reset seed, a malformed value or `null` as
    // stored. When readManifest() returned none, the raw level (`storedGate`, read above) stands in
    // for the seed, as `carriedGateLevel` decides. It stays raw unless --gate-level or the wizard
    // step sets it, so a plain init never defaults, narrows or heals it; the full manifest write
    // below then leaves an absent key out. Each wizard path assigns the decision `runGateLevelStepAt`
    // makes; that is the only precedence site (--gate-level, then the wizard answer, then this
    // carried level), and `carried` says whether the level is still the carried one.
    const carriedGate = carriedGateLevel({
      manifest: existingManifest,
      reset: !!options.reset,
      stored: storedGate,
      seedLevel: seed.features.gateLevel,
    });
    let gateDecision: GateLevelDecision = { level: carriedGate.value, carried: true };
    let enabledFlags: FlagsRecord = { ...seed.flags };
    // viewModeExplicit: true when --reset is passed; signals resolveFinalViewMode to let the
    // seed-time view-mode win over an externally-set value in settings.json.
    // --reset empties the settings snapshot via resolveResetGatedInputs so seed.flags['view-mode']
    // collapses to 'default', and explicit=true makes it take effect at settings write time.
    let viewModeExplicit = !!options.reset;
    let claudeignoreEnabled = !!gitRoot;
    let discoveredProjects: string[] = [];
    let safeDeleteAction: SafeDeleteAction = 'skip';
    // Security mode is resolved from flag + manifest + detected reality via resolveSecurityAction.
    // The final value is written to the manifest and consumed by the dedicated security step.
    let securityMode: SecurityMode = 'user'; // placeholder; overwritten below by resolve
    let managedSettingsConfirmed = false;

    /**
     * Run the tracker wizard step for one wizard path.
     *
     * D-TRACKER-CALLSHAPE: both paths share one gate (shouldRunTrackerStep), one
     * cancel idiom and one prompt adapter; they differ only in the mode they
     * declare, the provider they seed from, and whether the step's own outcome
     * line is emitted. Holding all three differences as parameters keeps the
     * shared half single-sourced, so the paths cannot drift the way two
     * hand-copied call sites do.
     *
     * Returns the chosen state, or undefined when the gate declined to run — the
     * caller then owns the CLI-override fallback, which is the only other way the
     * provider can change on that path.
     */
    const runTrackerStepAt = async (
      mode: 'recommended' | 'advanced',
      seedProvider: TrackerProvider,
      emitMessages: boolean,
    ): Promise<TrackerFeatureState | undefined> => {
      if (!shouldRunTrackerStep({
        mode,
        modePromptShown,
        isTTY: process.stdin.isTTY,
        hasCliOverride: cliTrackerOverride !== undefined,
      })) {
        return undefined;
      }
      const trackerStep = await runTrackerStep({
        seed: { provider: seedProvider },
        prompts: buildClackTrackerPrompts(),
      });
      if (trackerStep.kind === 'cancelled') {
        p.cancel('Installation cancelled.');
        process.exit(0);
      }
      if (emitMessages) {
        for (const msg of trackerStep.messages) {
          if (msg.level === 'success') p.log.success(msg.text);
          else p.log.info(msg.text);
        }
      }
      return trackerStep.state;
    };

    /**
     * Decide the machine gate level for one wizard path: --gate-level, else the wizard step
     * (gated on modePromptShown), else the stored value untouched. The step's outcome line is
     * the post-install gate level summary row, on both paths.
     *
     * Returns the decision, the level raw as `resolveGateLevelForInit` returns it and whether it
     * is the carried stored level. The caller assigns it to `gateDecision`: that value is the
     * only precedence decision, and nothing after the call revises it.
     */
    const runGateLevelStepAt = async (mode: 'recommended' | 'advanced'): Promise<GateLevelDecision> => {
      const outcome = await resolveGateLevelForInit({
        cliLevel: cliGateLevel,
        stored: gateDecision.level,
        storedOrigin: carriedGate.origin,
        mode,
        modePromptShown,
        isTTY: process.stdin.isTTY,
        prompts: buildClackGateLevelPrompts(),
      });
      if (outcome.kind === 'cancelled') {
        p.cancel('Installation cancelled.');
        process.exit(0);
      }
      return { level: outcome.level, carried: outcome.carried };
    };

    // Safe-delete detection (both paths need this)
    const platform = detectPlatform();
    const safeDeleteInfo = getSafeDeleteInfo(platform);
    // On Windows the function can not reach a Claude Code session, so init does not offer it there.
    const safeDeleteAvailable = platform !== 'windows' && hasSafeDelete(platform);
    const safeDeleteFiles = safeDeleteTargets();
    const safeDeletePaths = safeDeleteFiles.map(target => target.profilePath);
    // The blocks before this run; null when no profile was checked.
    const safeDeleteState: SafeDeleteState | null = safeDeleteAvailable && safeDeletePaths.length > 0
      ? combineSafeDeleteStates(await Promise.all(safeDeletePaths.map(readSafeDeleteState)))
      : null;
    // A profile that has the block shows that the user accepted it, so init completes the rest.
    if (safeDeleteState === 'outdated') safeDeleteAction = 'upgrade';

    if (useRecommended) {
      // ── Recommended path ──

      // B4: compliance wizard step — runs only when the Setup-mode prompt actually ran
      // (modePromptShown=true), preserving the promptless contracts of --recommended and !isTTY.
      // shouldRunComplianceStep gates on modePromptShown rather than the mode name.
      // With a saved manifest, --recommended and non-TTY runs with no mode flag reach this path.
      // Only a TTY re-init with no mode flag goes straight to Advanced.
      let wizardCompliance: ComplianceFeatureState | undefined;
      if (shouldRunComplianceStep({
        mode: 'recommended',
        modePromptShown,
        isTTY: process.stdin.isTTY,
        hasCliOverride: cliComplianceOverride !== undefined,
      })) {
        const complianceStep = await runComplianceStep({
          seed: seed.features.compliance,
          prompts: buildClackCompliancePrompts(),
        });
        if (complianceStep.kind === 'cancelled') {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        wizardCompliance = complianceStep.state;
        // Step messages not emitted here — the Recommended summary note (below) already
        // prints the Compliance line from complianceSummary via formatComplianceSummary.
      }

      // Tracker wizard step — same gate as compliance, so both wizard paths are
      // governed by the one documented gate table (AC-3.6). Runs only when the
      // Setup-mode prompt actually ran, so --recommended and !isTTY stay promptless.
      // emitMessages=false: the Recommended summary note (below) prints the
      // Tracker line via formatTrackerSummary, so the step's own outcome line
      // would be a duplicate.
      const wizardTracker = await runTrackerStepAt(
        'recommended', seed.features.tracker.provider, false,
      );

      // Gate level wizard step — same gate; --recommended and !isTTY keep the stored value.
      // The decision is final here: applyCliToggles below carries no gate level.
      gateDecision = await runGateLevelStepAt('recommended');

      // No attribution step here: the suppress-attribution question is Advanced-only (D27).
      // Recommended silently carries the seeded value in enabledFlags — fresh installs get
      // the registry default (off), re-inits get prior state. See shouldRunAttributionStep.

      // Apply explicit CLI toggles on top of the seed.
      // Precedence: explicit CLI flag > wizard result > seed value (prior state > registry default).
      // proxy is included: --proxy/--no-proxy CLI flags override the seed in non-interactive mode.
      const effectiveFeatures = applyCliToggles(seed.features, {
        ambient: options.ambient,
        memory: memoryOption,
        hud: options.hud,
        knowledge: knowledgeOption,
        curation: options.curation,
        rules: options.rules,
        proxy: proxyChoice,
        behavior: options.behavior,
        compliance: cliComplianceOverride ?? wizardCompliance,
        // Precedence: cliOverride ?? wizardResult ?? seed (applyCliToggles supplies the seed arm).
        tracker: cliTrackerOverride ?? wizardTracker,
      });
      ambientEnabled = effectiveFeatures.ambient;
      memoryEnabled = effectiveFeatures.memory;
      hudEnabled = effectiveFeatures.hud;
      knowledgeEnabled = effectiveFeatures.knowledge;
      curationEnabled = effectiveFeatures.curation;
      rulesEnabled = effectiveFeatures.rules;
      proxyEnabled = effectiveFeatures.proxy;
      behaviorEnabled = effectiveFeatures.behavior;
      complianceEnabled = effectiveFeatures.compliance.enabled;
      complianceFrameworks = effectiveFeatures.compliance.frameworks;
      trackerProvider = effectiveFeatures.tracker.provider;
      // enabledFlags is already initialised to seed.flags above.

      discoveredProjects = gitRoot !== null ? await discoverRepoRoots(claudeDir, homeDir) : [];

      if (safeDeleteState === 'missing') safeDeleteAction = 'install';

      // D-INIT-REAL-OUTCOME: the summary prints before the install runs, so its
      // .claudeignore row comes from what each project the install targets holds.
      const claudeignorePresent = await Promise.all(
        (claudeignoreEnabled ? projectRoots(discoveredProjects, gitRoot) : []).map(hasClaudeignore),
      );

      // Print summary
      const defaultFlagCount = countActiveFlags(enabledFlags);
      const memoryOffHint = memoryLimit === null ? 'disabled (turn on: devflow memory --enable)' : 'disabled (does not work on Windows)';
      const complianceSummary = formatComplianceSummary(complianceEnabled, complianceFrameworks);
      const summaryLines = [
        `Ambient mode:    ${ambientEnabled ? 'enabled' : 'disabled (turn on: devflow init --ambient)'}`,
        `Working memory:  ${memoryEnabled ? 'enabled' : memoryOffHint}`,
        `Curation:        ${curationEnabled ? 'enabled' : 'disabled (turn on: devflow curation --enable)'}`,
        `Rules:           ${rulesEnabled ? 'enabled' : 'disabled'}`,
        `HUD:             ${hudEnabled ? 'enabled' : 'disabled'}`,
        `Knowledge bases: ${knowledgeEnabled ? 'enabled' : 'disabled'}`,
        `Ext model routing: ${proxyEnabled ? 'enabled' : 'disabled'}`,
        `Behavior rule:   ${behaviorEnabled ? 'enabled' : 'disabled'}`,
        `Compliance:      ${complianceSummary}`,
        // Recommended emits no per-step outcome lines, so this summary row is the
        // tracker step's ONLY surface on this path — both surfaces or it is
        // invisible on one path.
        `Tracker:         ${formatTrackerSummary(trackerProvider)}`,
        // The level this run will record, or the stored one it keeps; the summary after the
        // install reports what the run really recorded.
        `Gate level:      ${formatGateLevelRow(gateDecision.level, carriedGate.origin)}`,
        `View mode:       ${readViewMode(enabledFlags)}`,
        `Claude Code flags: ${defaultFlagCount} configured`,
        `.claudeignore:   ${resolveClaudeignoreOutcome(claudeignorePresent)}`,
        SAFE_DELETE_SUMMARY_ROW[safeDeleteAction],
      ].filter(l => l.trim()).join('\n');

      p.note(summaryLines + `\n\nCustomize later: ${color.cyan('devflow init --advanced')}`, 'Recommended settings applied');

    } else {
      // ── Advanced path: full interactive flow ──

      if (options.ambient !== undefined) {
        ambientEnabled = options.ambient;
      } else {
        p.note(
          'Puts every session (git repos only) in orchestrator posture:\n' +
          'a charter of up to ~850 tokens at session start plus a per-prompt reminder\n' +
          'steer the main model to delegate work to agents and devflow workflows\n' +
          'instead of doing it mainline.',
          'Ambient Mode',
        );
        const ambientChoice = await p.select({
          message: 'Enable ambient mode?',
          options: [
            { value: true, label: 'Yes', hint: 'Charter and per-prompt reminder' },
            { value: false, label: 'No', hint: 'Plain sessions — no charter, no reminder' },
          ],
          initialValue: seed.features.ambient,
        });
        if (p.isCancel(ambientChoice)) {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        ambientEnabled = ambientChoice as boolean;
      }

      if (memoryOption !== undefined) {
        memoryEnabled = memoryOption;
      } else {
        p.note(workingMemoryNote(), 'Working Memory');
        const memoryChoice = await p.confirm({
          message: 'Enable working memory?',
          initialValue: seed.features.memory,
        });
        if (p.isCancel(memoryChoice)) {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        memoryEnabled = memoryChoice;
      }

      if (options.hud !== undefined) {
        hudEnabled = options.hud;
      } else {
        p.note(
          'The HUD displays git branch, context usage, and session stats\n' +
          'in the Claude Code status bar. Configurable via devflow hud.',
          'HUD',
        );
        const hudChoice = await p.confirm({
          message: 'Enable HUD? (Recommended)',
          initialValue: seed.features.hud,
        });
        if (p.isCancel(hudChoice)) {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        hudEnabled = hudChoice;
      }

      if (knowledgeOption !== undefined) {
        knowledgeEnabled = knowledgeOption;
      } else {
        p.note(
          'Per-feature knowledge bases capture cross-cutting patterns,\n' +
          'conventions, and gotchas. /devflow:implement can create the first base\n' +
          'from durable knowledge. Workflows update bases in documented areas.\n' +
          'Applies to every project.',
          'Feature Knowledge Bases',
        );
        const knowledgeChoice = await p.confirm({
          message: 'Enable feature knowledge bases? (Recommended)',
          initialValue: seed.features.knowledge,
        });
        if (p.isCancel(knowledgeChoice)) {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        knowledgeEnabled = knowledgeChoice;
      }

      if (options.curation !== undefined) {
        curationEnabled = options.curation;
      } else {
        p.note(
          'Detects architectural decisions and pitfalls from your session\n' +
          'dialogs. Runs a background agent on session stop that consumes\n' +
          'additional tokens. Applies to every project.',
          'Curation (Decision/Pitfall Tracking)',
        );
        const curationChoice = await p.confirm({
          message: 'Enable curation?',
          initialValue: seed.features.curation,
        });
        if (p.isCancel(curationChoice)) {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        curationEnabled = curationChoice;
      }

      if (options.rules !== undefined) {
        rulesEnabled = options.rules;
      } else {
        p.note(
          'Rules are ultra-condensed engineering principles (~10-15 lines each).\n' +
          'Language rules only load for matching files (e.g., TypeScript rules\n' +
          'activate for .ts files) — minimal token cost. The compliance rule is\n' +
          'always available via `devflow compliance`.',
          'Rules',
        );
        const rulesChoice = await p.confirm({
          message: 'Enable rules? (Recommended)',
          initialValue: seed.features.rules,
        });
        if (p.isCancel(rulesChoice)) {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        rulesEnabled = rulesChoice;
      }

      // Behavior rule (Advanced-only; opt-in, default OFF; D-BEHAVIOR-OPT-IN). Runs after the
      // rules step because the rule installs only while rules are on, and the gate knows it.
      // A skipped gate leaves the seeded value, which --behavior/--no-behavior replace.
      if (shouldRunBehaviorStep({
        isTTY: process.stdin.isTTY,
        hasCliOverride: options.behavior !== undefined,
        rulesEnabled,
      })) {
        const behaviorStep = await runBehaviorStep({
          seed: behaviorEnabled,
          prompts: buildClackBehaviorPrompts(),
        });
        if (behaviorStep.kind === 'cancelled') {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        behaviorEnabled = behaviorStep.enabled;
        for (const msg of behaviorStep.messages) {
          if (msg.level === 'success') p.log.success(msg.text);
          else p.log.info(msg.text);
        }
      } else if (options.behavior !== undefined) {
        behaviorEnabled = options.behavior;
      }

      // External model routing (Advanced-only; default OFF; never part of Recommended)
      if (proxyChoice !== undefined) {
        proxyEnabled = proxyChoice;
      } else {
        p.note(
          'Routes compatible agents through a local relay that forwards requests to\n' +
          'GPT models via your OpenAI/Codex subscription.\n\n' +
          'Sign in to each provider that you want to use (for example `codex login`). ' +
          'Takes effect in new\nClaude Code sessions. Disable leaves a running relay alone until reboot.\n\n' +
          'GPT model assignments are preserved (dormant) while routing is off and\n' +
          're-activate when you re-enable routing. Use `devflow agents` to configure.',
          'External Model Routing',
        );
        const answer = await p.confirm({
          message: 'Enable external model routing (GPT models via your OpenAI/Codex subscription)?',
          initialValue: seed.features.proxy,
        });
        if (p.isCancel(answer)) {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        proxyChoice = answer;
        proxyEnabled = answer;
      }

      // Compliance feature (after proxy, before flags — runs in both Advanced and re-init paths).
      // Gated by the same shouldRunComplianceStep predicate as the Recommended path so the
      // documented gate table is the single authority for both — the two paths cannot drift.
      // Here isTTY is guaranteed true (the non-TTY guard above exit-1'd), so the predicate
      // reduces to "no --compliance/--no-compliance override".
      if (shouldRunComplianceStep({
        mode: 'advanced',
        modePromptShown,
        isTTY: process.stdin.isTTY,
        hasCliOverride: cliComplianceOverride !== undefined,
      })) {
        // runComplianceStep: note with "Current setting:" header (legible on re-init),
        // labeled Yes/No select (immune to Enter-through muscle memory), and framework multiselect.
        // Returns {kind:'cancelled'} on Escape — caller owns the cancel idiom.
        const complianceStep = await runComplianceStep({
          seed: { enabled: complianceEnabled, frameworks: complianceFrameworks },
          prompts: buildClackCompliancePrompts(),
        });
        if (complianceStep.kind === 'cancelled') {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        complianceEnabled = complianceStep.state.enabled;
        complianceFrameworks = complianceStep.state.frameworks;
        // Advanced path has no end-of-wizard summary recap (unlike Recommended) — emit outcome line.
        for (const msg of complianceStep.messages) {
          if (msg.level === 'success') p.log.success(msg.text);
          else p.log.info(msg.text);
        }
      } else if (cliComplianceOverride !== undefined) {
        // --compliance or --no-compliance passed explicitly — honour without prompting.
        complianceEnabled = cliComplianceOverride.enabled;
        complianceFrameworks = cliComplianceOverride.frameworks;
      }
      // No third case in practice: on this path the predicate only returns false for a
      // CLI override (isTTY is guaranteed true by the non-TTY guard above). If it ever
      // did, the seed values assigned at declaration stand — which is the right default.

      // Tracker feature (after compliance, before attribution). Gated by the same
      // shouldRunTrackerStep predicate as the Recommended path, so the documented
      // gate table is the single authority for both and they cannot drift.
      // This call site is the one that matters on RE-INIT: re-init is Advanced-only
      // by construction, so a Recommended-only wiring would be dead there.
      // emitMessages=true: Advanced has no end-of-wizard summary recap, so the
      // step's outcome line is this path's ONLY surface — mandatory, not decorative.
      const advancedTracker = await runTrackerStepAt('advanced', trackerProvider, true);
      if (advancedTracker !== undefined) {
        trackerProvider = advancedTracker.provider;
      } else if (cliTrackerOverride !== undefined) {
        // --tracker passed explicitly — honour without prompting, and say so.
        // The gate declined the step, and this path has no summary recap, so
        // this line is the selection's ONLY surface (D-TRACKER-CLI-SURFACE).
        trackerProvider = cliTrackerOverride.provider;
        const overrideLine = trackerOverrideMessage(trackerProvider);
        if (overrideLine.level === 'success') p.log.success(overrideLine.text);
        else p.log.info(overrideLine.text);
      }

      // Gate level wizard step — same gate as the Recommended path; re-init lands here.
      gateDecision = await runGateLevelStepAt('advanced');

      // Attribution feature (after compliance, before flags). This is the ONLY call site —
      // the attribution question is Advanced-only (D27); the Recommended path never asks and
      // silently carries the seeded value. The gate stays an explicit predicate call so the
      // documented gate table in attribution-prompts.ts remains the single authority.
      // isTTY is guaranteed true here (the non-TTY guard above exit-1'd); passing it keeps
      // the promptless contract enforced at the predicate rather than by position.
      if (shouldRunAttributionStep({
        // D27-GATE: bind to the resolved mode so all four documented gate-table rows
        // are reachable and the predicate — not lexical placement — enforces Advanced-only.
        // Using useRecommended ? 'recommended' : 'advanced' makes the gate testable from
        // both sides and prevents the Recommended path from accidentally running the step
        // if this block is ever repositioned.
        mode: useRecommended ? 'recommended' : 'advanced',
        isTTY: process.stdin.isTTY,
      })) {
        const attributionStep = await runAttributionStep({
          // attributionSeedFrom keeps the seed a real boolean regardless of the stored
          // FlagsRecord value type — undefined/null/false all map to false.
          seed: attributionSeedFrom(enabledFlags),
          prompts: buildClackAttributionPrompts(),
        });
        if (attributionStep.kind === 'cancelled') {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        // D27: applyAttributionAnswer is the single merge site for the wizard answer.
        enabledFlags = applyAttributionAnswer(enabledFlags, attributionStep);
        // Advanced path emits an outcome line (mirrors compliance step pattern).
        for (const msg of attributionStep.messages) {
          if (msg.level === 'success') p.log.success(msg.text);
          else p.log.info(msg.text);
        }
      }

      /**
       * D40: init applies seeded flag defaults non-interactively. Flags are customized
       * exclusively via `devflow flags`; re-init preserves existing values and adopts
       * registry defaults only for absent flags. No TUI is opened during init.
       */
      {
        const activeCount = countActiveFlags(enabledFlags);
        p.log.info(`Flags: ${activeCount} active — customize any time with 'devflow flags'`);
      }

      // .claudeignore prompt
      if (gitRoot) {
        discoveredProjects = await discoverRepoRoots(claudeDir, homeDir);
        p.note(
          'Scans all projects Claude has worked on and creates a\n' +
          '.claudeignore in each git repository. Excludes secrets,\n' +
          'API keys, dependencies, and build artifacts from context.',
          '.claudeignore',
        );
        if (discoveredProjects.length > 0) {
          const maxShow = 5;
          const projectLines = discoveredProjects.slice(0, maxShow).join('\n');
          const overflow = discoveredProjects.length > maxShow
            ? `\n... (${discoveredProjects.length - maxShow} more)`
            : '';
          p.note(projectLines + overflow, `Discovered ${discoveredProjects.length} projects`);
          const claudeignoreChoice = await p.confirm({
            message: `Install .claudeignore to ${discoveredProjects.length} projects? (Recommended)`,
            initialValue: true,
          });
          if (p.isCancel(claudeignoreChoice)) {
            p.cancel('Installation cancelled.');
            process.exit(0);
          }
          claudeignoreEnabled = claudeignoreChoice;
        } else {
          const claudeignoreChoice = await p.confirm({
            message: 'Create .claudeignore? (Recommended)',
            initialValue: true,
          });
          if (p.isCancel(claudeignoreChoice)) {
            p.cancel('Installation cancelled.');
            process.exit(0);
          }
          claudeignoreEnabled = claudeignoreChoice;
        }
      } else {
        claudeignoreEnabled = false;
      }

      // Safe-delete prompt (advanced only)
      if (process.stdin.isTTY && safeDeleteState === 'missing') {
        p.note(
          'Overrides rm to use your system trash CLI instead of permanent\n' +
          'deletion. Prevents accidental data loss from rm -rf.',
          'Safe Delete',
        );
        const safeDeleteConfirm = await p.confirm({
          message: `Install safe-delete to ${safeDeletePaths.join(' and ')}? (uses ${safeDeleteInfo.command ?? 'recycle bin'})`,
          initialValue: true,
        });

        if (!p.isCancel(safeDeleteConfirm) && safeDeleteConfirm) {
          safeDeleteAction = 'install';
        }
      }

      // Security deny list placement (TTY only)
      if (process.stdin.isTTY) {
        p.note(
          'Devflow includes a security deny list that blocks dangerous\n' +
          'commands (rm -rf, sudo, eval, etc). It can be installed as a\n' +
          'read-only system file or in your editable settings.json.',
          'Security Deny List',
        );
        const securityChoice = await p.select({
          message: 'How should Devflow install the deny list?',
          options: [
            { value: 'managed', label: 'Managed settings', hint: 'Recommended — read-only, cannot be overridden' },
            { value: 'user', label: 'User settings', hint: 'Editable in settings.json' },
          ],
        });

        if (p.isCancel(securityChoice)) {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }

        securityMode = securityChoice as SecurityMode;
      }

      // Managed settings sudo confirmation (last interactive step)
      if (securityMode === 'managed') {
        p.note(
          'This writes a read-only security deny list to a system directory\n' +
          'and may prompt for your password (sudo).\n\n' +
          'Not sure about this? Paste this into another Claude Code session:\n\n' +
          '  "I\'m installing Devflow and it wants to write a\n' +
          '   managed-settings.json file using sudo. Review the source\n' +
          '   at https://github.com/dean0x/devflow and tell me if\n' +
          '   it\'s safe."',
          'Managed Settings',
        );

        const sudoChoice = await p.select({
          message: 'Continue with managed settings?',
          options: [
            { value: 'yes', label: 'Yes, continue', hint: 'May prompt for your password' },
            { value: 'no', label: 'No, fall back to settings.json', hint: 'Editable user settings instead' },
          ],
        });

        if (p.isCancel(sudoChoice)) {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }

        managedSettingsConfirmed = sudoChoice === 'yes';
      }
    }

    // ╭──────────────────────────────────────────────────────────╮
    // │  All prompts collected — installation begins             │
    // ╰──────────────────────────────────────────────────────────╯

    const upgrade = existingManifest ? detectUpgrade(version, existingManifest.version) : null;
    const downgradeWarning = upgrade === null ? null : formatDowngradeWarning(upgrade, version);
    if (downgradeWarning !== null) p.log.warn(downgradeWarning);

    const s = p.spinner();
    s.start('Installing');
    if (upgrade?.isUpgrade) {
      s.message(`Upgrading from v${upgrade.previousVersion} to v${version}`);
    } else if (upgrade?.isSameVersion) {
      s.message('Reinstalling same version');
    }

    // Detect current deny list state in user settings (read-only; write happens in security step)
    // Whether the managed settings file holds a Devflow deny entry — the security
    // step's `none` branch removes it only then (and only then stops the spinner
    // for a possible sudo prompt).
    let managedDenyDetected = false;
    let denyListKept = false;
    {
      const userSettingsJson: string | null = earlySettingsJson;

      let managedExists = false;
      let managedContentJson: string | null = null;
      try {
        const { getManagedSettingsPath: getMgdPath } = await import('../../targets/claude-code/claude-paths.js');
        const mgdPath = getMgdPath();
        managedContentJson = await fs.readFile(mgdPath, 'utf-8');
        managedExists = true;
      } catch { /* absent or unsupported platform */ }

      const detected = detectDenyState(userSettingsJson, managedExists, managedContentJson);
      managedDenyDetected = detected.managed;

      const flagValue = options.security as SecurityMode | undefined;
      // An uninstall can remove the deny list, so a saved mode does not conflict with an absent
      // list. Only a saved "none" counts, and only while no list is there.
      const savedMode = savedChoices?.features.security === 'none' && !detected.user && !detected.managed
        ? 'none' as const : undefined;
      const manifestMode = existingManifest === null ? savedMode : existingManifest.features.security;
      const resolution = resolveSecurityAction(flagValue, manifestMode, detected, canAsk);

      if (resolution.warn) p.log.warn(resolution.warn);
      // Keep an existing managed deny list on later promptless runs, too.
      denyListKept = resolution.warn !== undefined ||
        (!canAsk && flagValue === undefined && resolution.target === 'managed' && detected.managed);

      // On a CONFLICT, prompt the user when init can ask (the pure fn returned prompt descriptor)
      if (resolution.prompt && canAsk) {
        // Default: keep detected reality (the safe choice — don't remove protection silently)
        const keep = await p.confirm({ message: resolution.prompt, initialValue: true });
        if (p.isCancel(keep)) {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        // If user declines to keep, switch to the manifest mode
        if (!keep && manifestMode !== undefined) {
          securityMode = manifestMode === 'none' ? 'none' : manifestMode as SecurityMode;
        } else {
          securityMode = resolution.target === 'none' ? 'none' : resolution.target;
        }
      } else {
        securityMode = resolution.target === 'none' ? 'none' : resolution.target;
      }
    }

    // Validate target directory
    s.message('Validating target directory');

    try {
      await fs.access(claudeDir);
    } catch {
      s.stop('Installation failed');
      p.log.error(`Claude Code not detected at ${claudeDir}`);
      p.log.info('Install from: https://claude.ai/download');
      process.exit(1);
    }

    // Resolve plugins and deduplication maps
    s.message('Installing components');
    const rootDir = getPackageRoot();

    const pluginsToInstall = resolvePluginsToInstall(selectedPlugins, ambientEnabled, DEVFLOW_PLUGINS);

    // The EFFECTIVE selection — what the manifest will record, resolved here
    // rather than at manifest-write time because the skills install set is
    // derived from it. On a full install it is `pluginsToInstall`; on a partial
    // install (`--plugin=X`) it merges the prior manifest's plugins with X, so a
    // previously-installed plugin's skills survive an add-one run (AC-22).
    const installedPluginNames = pluginsToInstall.map(pl => pl.name);
    const effectivePluginNames = resolvePluginList(installedPluginNames, existingManifest, !!options.plugin);
    const effectivePlugins = DEVFLOW_PLUGINS.filter(pl => effectivePluginNames.includes(pl.name));

    // Skills: the effective selection's closure — every plugin's own skills plus
    // the ones it requires. Scoped like rules, agents and commands already are.
    const skillsMap = buildScopedSkillsMap(effectivePlugins);
    // Agents: install only from selected plugins
    const { agentsMap } = buildAssetMaps(pluginsToInstall);
    // Rules: install only from selected plugins (plugin-scoped, not universal)
    const rulesMap = rulesEnabled ? buildRulesMap(pluginsToInstall) : new Map<string, string>();

    // The one backup session of this run, made before any change. The install and the converge
    // after it share it, so the run makes at most one backup folder. When the shipped set cannot
    // be built, init changes nothing.
    const openedBackups = await openBackupSession({ claudeDir, devflowDir });
    if (!openedBackups.ok) {
      s.stop('Installation failed');
      p.log.error(openedBackups.message);
      process.exit(1);
    }
    const backups = openedBackups.session;
    backupReport.begin(backups);

    // D32/D35: Apply one-time migrations (global + per-project) tracked at ~/.devflow/migrations.json.
    // Migrations clean up ~/.devflow runtime data and never touch the installer's copy
    // targets, so their position relative to installViaFileCopy carries no dependency.
    // Migrations are always-run-unapplied: helpers short-circuit when the target data is
    // absent, so fresh installs are safe no-ops. State lives at the machine root
    // ~/.devflow (D30).
    {
      const { runMigrations } = await import('../../core/migrations.js');
      await runMigrationsWithFallback(
        discoveredProjects,
        gitRoot,
        devflowDir,
        { warn: p.log.warn, info: p.log.info, success: p.log.success },
        verbose,
        runMigrations,
      );
    }

    // devflow-compliance was a selectable plugin in earlier releases; it is now a built-in
    // feature (devflow compliance --enable/--disable). If the prior manifest still lists it
    // as a plugin, emit a one-line notice so the user understands the sweep report and
    // knows the correct CLI going forward.
    if (existingManifest?.plugins?.includes('devflow-compliance')) {
      p.log.info(
        'Compliance has moved from a plugin to a built-in feature — ' +
        'use `devflow compliance --enable/--disable` to manage it.',
      );
    }

    // I41: probe the compliance rule target BEFORE installViaFileCopy wipes the rules dir.
    // On a full (non-partial) install, installViaFileCopy removes rules/devflow/ before
    // reinstalling, so by the time convergeComplianceArtifacts runs the rule file is already
    // gone. Probing here captures the pre-install state so the legacy-upgrade notice can fire
    // even when the only surviving artifact was the rule file.
    let hadComplianceRule = false;
    try {
      await fs.access(path.join(claudeDir, 'rules', 'devflow', 'compliance.md'));
      hadComplianceRule = true;
    } catch { /* absent — no legacy artifact */ }

    // The SETTLED switches, after the flag, the prompt and the seed have all had their say
    // (D-LEARNING-VARIANT-INSTALL), never a raw seed or a repository's narrowing: built once here
    // and passed whole to the install, the converge and the install record, so the files installed
    // and the manifest written at the end of init cannot disagree about them.
    const switches = machineSwitches({
      curation: curationEnabled,
      compliance: { enabled: complianceEnabled },
      tdd: tddEnabled,
      design: seed.features.design,
    });

    const installedVersion = existingManifest?.version ?? null;
    const versionsMatch = installedVersion !== null && installedVersion !== 'unknown' &&
      installedVersionMatches(installedVersion, runningVersion);

    // Install via file copy
    let installReport: InstallReport;
    const installWarnings: string[] = [];
    try {
      installReport = await installViaFileCopy({
        plugins: pluginsToInstall,
        effectivePlugins,
        claudeDir,
        devflowDir,
        skillsMap,
        agentsMap,
        rulesMap,
        isPartialInstall: !!options.plugin,
        versionCheck: { installedVersion, runningVersion, matches: versionsMatch },
        spinner: s,
        // With compliance off the install refuses before it writes a file when the variant
        // files are not all there.
        switches,
        trackerServers,
        // Non-fatal install notices with no other channel (skipped symlinks in the
        // generated reference tree, mode-normalisation failures) reach the user rather
        // than the void. Collected now, emitted after the spinner stops.
        warn: (msg) => { installWarnings.push(msg); },
        backups,
      });
    } catch (error) {
      s.stop('Installation failed');
      p.log.error(`${error}`);
      p.log.info(INCOMPLETE_INSTALL_HELP);
      // A file the install moved aside before it failed is named now: nothing runs after the exit.
      backupReport.print();
      process.exit(1);
    }

    if (archiveChoice.kind === 'keep') {
      await refreshArchiveBundle(devflowDir, msg => installWarnings.push(msg));
    }

    // The one converge for every switch (D-LEARNING-VARIANT-INSTALL, AC-27): the file copy
    // above installed the variant of everything IT installed; on a `--plugin` install the
    // other plugins' files, already on disk, may still be another variant (this run may
    // have flipped a switch), and a skill an off switch gates is removed here when the copy
    // skipped it on a partial install. It also converges the compliance skill and rule, so
    // enabling or disabling compliance during init needs no separate devflow compliance run.
    // Rewrites only what is installed. Warn-not-abort: a failure is a warning here and the
    // install record below is withheld, so the status line says to run init again. The agent
    // mapping is reapplied below. It also sweeps the stale commands (e.g., /review -> /code-review)
    // and rules of earlier installs, with the folders this install refused: nothing is removed
    // through a link, and each removed file is named on the retired line of the backup record.
    const variantConverge = await convergeVariantAxes({
      claudeDir,
      devflowDir,
      switches,
      frameworks: complianceFrameworks,
      rulesEnabled,
      plugins: effectivePlugins,
      warn: (msg) => installWarnings.push(msg),
      backups,
      refusedFolders: installReport.refusedFolders,
    });
    if (verbose && variantConverge.converged) {
      p.log.info(
        `Variants (${VARIANT_AXES.map(axis => `${axis} ${switches[axis] ? 'on' : 'off'}`).join(', ')}): ` +
        `${variantConverge.commandsRewritten.length} command(s) and ${variantConverge.agentsRewritten.length} agent(s) ` +
        `rewritten, ${variantConverge.unchanged} already current`,
      );
    }
    // A compliance-off converge that cannot prove the installed prompts free of posting steps
    // warns and names the files; init never exits non-zero for it (AC-28 binds the compliance command).
    installWarnings.push(...describePostingLeft(variantConverge.posting));
    // I41: emit legacy-upgrade notice when compliance is disabled AND a pre-existing rule
    // was found. The skill is no signal — converge installs it on every machine
    // (D-COMPLIANCE-INSTALL-ALWAYS) — so removedPreexisting reports the rule alone, on a
    // partial install; hadComplianceRule covers full installs, where installViaFileCopy
    // wipes the rules dir before converge probes it.
    if (!complianceEnabled && (variantConverge.compliance.removedPreexisting || hadComplianceRule)) {
      p.log.info(
        'Compliance rule removed — if you previously had devflow-compliance installed, ' +
        'run `devflow compliance --enable` to re-enable with your framework selection.',
      );
    }

    // D-BEHAVIOR-OPT-IN: converge the behavior rule. The plugin installer never copies it (no
    // plugin declares it) and a full install wiped rules/devflow/ above, so this is the one
    // writer: it installs the file when the switch is on and rules are on, and removes it
    // otherwise. Warn-not-abort, like the compliance convergence.
    try {
      await convergeBehaviorFromManifest({
        claudeDir,
        devflowDir,
        manifest: { features: { behavior: behaviorEnabled, rules: rulesEnabled } },
        warn: (msg) => p.log.warn(msg),
      });
    } catch (err) {
      p.log.warn(
        `Behavior rule convergence failed — install succeeded but the behavior rule may be stale: ` +
        `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (behaviorEnabled && !rulesEnabled) {
      p.log.info('Behavior rule is on but rules are disabled, so it is not installed — run `devflow rules --enable`.');
    }

    // Stale skill folders from previous installations move whole to the backup folder and are named,
    // but a bare folder moves only when its SKILL.md is a copy that a release of devflow installed.
    // A bare folder that the check cannot judge stays where it is, and is named here.
    s.message('Cleaning up');
    const legacySkills = await sweepLegacySkillFolders({ claudeDir, backups, legacySkills: LEGACY_SKILL_NAMES });
    logSummaryLines(formatKeptLegacySkills(legacySkills.kept));

    // Disable rules directory if rules not enabled: the files devflow did not ship move aside first.
    if (!rulesEnabled) {
      const rulesFolder = path.join(claudeDir, 'rules', 'devflow');
      if ((await removeRulesFolder(rulesFolder, backups)) === 'refused') {
        p.log.warn(rulesFolderRefusedMessage(rulesFolder));
      }
    }

    // Clean up legacy hook scripts and lib files left by prior installs
    // (paths relative to hooksDir; copyDirectory is additive, so stale files
    // must be actively swept on init or they linger after upgrade)
    const LEGACY_HOOK_FILES = [
      'ambient-prompt',
      'session-start-classification',
      'session-end-kb-refresh',
      'background-kb-refresh',
      'lib/feature-kb.cjs',
      'background-learning',
      'prompt-capture-memory',
      'stop-update-memory',
      'stop-update-learning',
      'session-end-learning',
      'session-end-decisions',
      'session-end-knowledge-refresh',
      'background-knowledge-refresh',
      'eval-learning',
      'eval-reinforce',
      'dream-capture',
      'dream-dispatch',
      'dream-evaluate',
      'eval-helpers',
      'eval-decisions',
      'eval-curation',
      'dream-collect-tasks',
      'dream-recover',
      'lib/transcript-filter.cjs',
      'lib/dream-ops.cjs',
      'spawn-dream-worker',
      'background-dream-update',
      'dream-procedure.md',
      'lib/staleness.cjs',
      'dream-lock',
      'decisions-usage-scan.cjs',
      'learning-lock',
      'lib/learning-store.cjs',
      'assets/implement-installed',
    ];
    const hooksDir = path.join(devflowDir, 'scripts', 'hooks');
    for (const legacy of LEGACY_HOOK_FILES) {
      await backups.removeExact(path.join(hooksDir, legacy));
    }
    await backups.removeExact(retiredHudReader);

    // Every step that moves or removes files in devflow's folders has run: name what the session
    // moved aside, ahead of the summary below. A throw before this point prints it on the way out.
    backupReport.print();

    // The curation move (#529): after the legacy sweep, before the manifest persist and
    // the disabled-feature drain below, so the drain sees the moved folder. Its lines
    // and its one notice print with the install warnings, after the spinner stops.
    const curationMove = await moveCurationData({ discoveredProjects, gitRoot, homeDir, devflowDir });

    // === Settings & hooks (all automatic based on collected choices) ===
    s.message('Configuring settings');

    // This step is best effort. The final settings pass reports its own read, parse, and write failures.
    await installSettings(claudeDir, rootDir, devflowDir, verbose);

    // Write .devflow/config.json — facts about this repo. The machine switches for
    // memory/curation/knowledge are the manifest's; a hand-written `features`
    // object here only narrows them and is carried, never written
    // (D-FEATURES-NARROW-ONLY; the managed write drops the retired top-level
    // per-repo keys). A managed
    // read-modify-write, not a whole-file write: init owns only reviewPublication,
    // and every other key in the file — the hand-written per-repo `tracker`
    // override first among them — is carried from disk, under --reset too
    // (D-CONFIG-PRESERVE-UNMANAGED in feature-config.ts).
    // A malformed or unreadable file is left untouched and named (D-CONFIG-NO-REPAIR).
    if (gitRoot) {
      const configWrite = await writeManagedConfig(gitRoot, {
        // reviewPublication has no prompt, so it is carried over from the
        // reset-gated snapshot rather than re-read from disk: seedConfig is null
        // under --reset, which is what collapses the field back to 'auto' with
        // every other feature (read the post-gate binding, not the file).
        reviewPublication: seedConfig?.reviewPublication ?? DEFAULT_CONFIG.reviewPublication,
      });
      if (!configWrite.ok) p.log.warn(formatManagedConfigWriteError(configWrite.error));
    }

    // Configure HUD
    const existingHud = loadHudConfig();
    saveHudConfig({ ...existingHud, enabled: hudEnabled });

    // File extras — into the projects the Recommended summary's .claudeignore row checked.
    if (claudeignoreEnabled) {
      const results = await Promise.all(
        projectRoots(discoveredProjects, gitRoot).map(async root => ({
          root,
          outcome: await installClaudeignore(root, rootDir, verbose),
        })),
      );
      logSummaryLines(formatClaudeignoreStatus(results));
    }
    // Deterministically ensure .devflow/ is gitignored at the repo root — independent
    // of every feature toggle. The always-on ensure-root-gitignore
    // hook covers projects that never re-run init; this covers the init-time path so a
    // fresh install never tracks .devflow/. Decoupled from memory.
    if (gitRoot) {
      await ensureDevflowGitignore(gitRoot, verbose);
    }

    // Safe-delete execution (decision was captured during prompt phase)
    const safeDeleteChanges = safeDeleteAction === 'skip'
      ? []
      : await setUpSafeDelete(safeDeleteFiles, safeDeleteInfo.command);
    logSummaryLines(formatSafeDeleteStatus({
      interactive: process.stdin.isTTY === true,
      changes: safeDeleteChanges,
      state: safeDeleteState,
      available: safeDeleteAvailable,
      profilePaths: safeDeletePaths,
      info: safeDeleteInfo,
    }));

    // Leave the deny list unchanged when init keeps the detected state.
    if (!denyListKept) {
      const userSettingsPath = path.join(claudeDir, 'settings.json');

      // Use canonical loadTemplateDenyEntries (avoids duplicating parse logic here).
      const templateDeny = await loadTemplateDenyEntries(rootDir);
      if (templateDeny.length > 0) {
        // Catch any drift where a new template entry was not added to DEVFLOW_HISTORICAL_DENY
        try { assertHistoricalDenySuperset(templateDeny); } catch (e) {
          p.log.warn(`Security template drift: ${e instanceof Error ? e.message : e}`);
        }
      } else if (verbose) {
        p.log.warn('Could not read managed-settings template; deny list unchanged');
      }

      if (securityMode === 'managed') {
        if (managedSettingsConfirmed) {
          // Managed path: attempt sudo write, fall back to user on failure
          s.stop('Configuring managed settings (may prompt for sudo password)...');
          const managed = await installManagedSettings(rootDir, verbose);
          if (!managed) {
            // Real fallback: actually write to user settings (not just a warning)
            p.log.warn('Managed settings write failed — deny list written to user settings instead');
            try {
              await applyUserSecurityDenyList(userSettingsPath, templateDeny);
              securityMode = 'user'; // update so manifest reflects reality
              if (verbose) p.log.success('Security deny list written to ~/.claude/settings.json (fallback)');
            } catch (e) {
              p.log.warn(`Could not write deny list to user settings either: ${e instanceof Error ? e.message : e}`);
            }
          } else {
            // Managed write succeeded — strip from user settings to avoid duplication.
            // Uses the canonical helper (atomic temp+rename; ENOENT-safe; only-write-if-changed).
            const stripResult = await stripUserSecurityDenyList(userSettingsPath);
            if (stripResult && verbose) p.log.info('Removed deny list from user settings (now in managed settings)');
          }
          s.start('Finalizing installation...');
        } else {
          // User declined sudo and chose the settings.json fallback.
          // securityMode is 'managed' (from resolveSecurityAction or interactive choice) but
          // managedSettingsConfirmed is false — honor the "fall back to settings.json" label
          // by writing to user settings. Manifest will record 'user' to match reality.
          if (templateDeny.length > 0) {
            try {
              await applyUserSecurityDenyList(userSettingsPath, templateDeny);
              securityMode = 'user'; // manifest must reflect where the deny list actually landed
              if (verbose) p.log.success('Security deny list written to ~/.claude/settings.json (declined managed)');
            } catch (e) {
              p.log.warn(`Could not write deny list to user settings: ${e instanceof Error ? e.message : e}`);
            }
          }
        }
      } else if (securityMode === 'user') {
        // User mode (default): merge deny list into ~/.claude/settings.json
        if (templateDeny.length > 0) {
          try {
            await applyUserSecurityDenyList(userSettingsPath, templateDeny);
            if (verbose) p.log.success('Security deny list applied to ~/.claude/settings.json');
          } catch (e) {
            if (verbose) p.log.warn(`Could not apply security deny list: ${e instanceof Error ? e.message : e}`);
          }
        }
      } else if (securityMode === 'none') {
        // None: strip Devflow deny entries from EVERY location, as
        // `devflow security --disable` does. User settings first, via the
        // canonical helper (atomic temp+rename; ENOENT-safe; only-write-if-changed).
        const stripResult = await stripUserSecurityDenyList(userSettingsPath);
        if (stripResult && verbose) p.log.info(`Security deny list removed (${stripResult.removed.length} entries stripped)`);
        // The manifest records the choice. A permission failure warns so the user can retry.
        if (managedDenyDetected) {
          s.stop(canAsk
            ? 'Removing managed security settings (may prompt for sudo password)...'
            : 'Removing managed security settings...');
          const managedMsg = describeManagedDenyRemoval(await removeManagedDenyList(rootDir, verbose, undefined, canAsk));
          if (managedMsg.level === 'warn') p.log.warn(managedMsg.text);
          else if (verbose) p.log.info(managedMsg.text);
          s.start('Finalizing installation...');
        }
      } else {
        // Exhaustive guard — if TypeScript reaches here, a new SecurityMode variant was added
        // without a matching branch — guards against stale references after rename/refactor.
        const _exhaustive: never = securityMode;
        void _exhaustive;
      }
    }

    const { settingsPath } = target;
    const priorReadable = existingManifest !== null;
    const coreFeatures = {
      ambient: ambientEnabled,
      memory: memoryEnabled,
      hud: hudEnabled,
      knowledge: knowledgeEnabled,
      curation: curationEnabled,
      rules: rulesEnabled,
    };
    const additionalFeatures = {
      behavior: behaviorEnabled,
      tdd: tddEnabled,
      design: switches.design,
      compliance: { enabled: complianceEnabled, frameworks: normalizeFrameworks(complianceFrameworks) },
    };
    const manifestState: InitManifestState = {
      intended: { ...coreFeatures, ...additionalFeatures, proxy: proxyChoice ?? proxyEnabled },
      persisted: false,
      cleanup: null,
    };

    // Keep the saved flag, settings and agent reapply under the same lock as enable and disable.
    let waitedForProxyUpdate = false;
    const proxyUpdate = await withProxyUpdateLock(devflowDir, proxyRefreshWaitOptions(message => {
      s.stop(message);
      waitedForProxyUpdate = true;
    }), async (handle) => {
      if (options.reset && cleanupProviderState(handle, devflowDir, 'reset') !== 'done') {
        await logProxyDiagnostic(devflowDir, '[provider cleanup] Could not finish reset cleanup.');
      }
      const prior = await readProxyState(devflowDir);
      // An explicit choice wins. An inherited choice must use the state at acquisition.
      const currentManifest = await readManifest(devflowDir, { heal: false }) ?? savedChoices;
      proxyEnabled = proxyChoice ?? (!options.reset && currentManifest?.features.proxy === true &&
        prior.ok && (prior.value.enabled || !(await proxyJsonExists(devflowDir))));
      const effectivePort = prior.ok ? prior.value.port : DEFAULT_PROXY_PORT;
      const logPath = path.join(devflowDir, 'logs', 'proxy.log');
      // D-PROVIDER-OFF-KEY: Devflow cannot apply a saved off that it cannot read, so routing does not start.
      const savedModes = proxyEnabled ? readOverride(devflowDir) : undefined;
      if (savedModes?.kind === 'unreadable') {
        p.log.warn(`${unreadableOverrideMessage(devflowDir, savedModes.reason)} Routing is off for this init.`);
        proxyEnabled = false;
      }
      if (proxyEnabled) {
        try {
          await fs.mkdir(path.dirname(logPath), { recursive: true, mode: 0o700 });
        } catch {
          p.log.warn('Cannot create the proxy log folder.');
          proxyEnabled = false;
        }
      }
      if (proxyEnabled) {
        const routing = await writeRoutingConfig(handle, devflowDir, effectivePort);
        // D-PROVIDER-OFF-KEY: Apply each saved off before preflight and before the enabled state is saved.
        const offs = routing.ok ? await applySavedOffKeys(handle) : undefined;
        if (!routing.ok) {
          p.log.warn(`Routing is off for this init. ${routingConfigWriteMessage(routing.error)} Then run \`devflow proxy --enable\`.`);
          proxyEnabled = false;
        } else if (offs?.ok === false) {
          if (offs.error.kind === 'unreadable-settings') {
            p.log.warn(`${unreadableOverrideMessage(devflowDir, offs.error.reason)} Routing is off for this init.`);
          } else {
            p.log.warn(savedOffFailureMessage(offs.error.providers));
          }
          proxyEnabled = false;
        } else {
          for (const warning of offs?.value ?? []) p.log.warn(warning);
          const { configPath } = routing.value;
          // Init creates settings.json. Preflight tolerates an absent file on this path.
          const preflight = await runProxyPreflight(
            effectivePort,
            buildRealPreflightDeps({ settingsPath, onWarn: (msg) => p.log.warn(msg), swallowSettingsReadError: true }),
          );
          if (!preflight.ok) {
            p.log.warn(
              `External model routing preflight failed: ${preflight.error}. ` +
              'Routing is off for this init. Run `devflow proxy --enable` to retry.',
            );
            proxyEnabled = false;
          } else {
            if (!handle.stillHeld()) return null;
            const writeResult = await writeProxyState(devflowDir, buildProxyState({
              enabled: true, port: effectivePort, binPath: preflight.value.binPath, configPath, devflowVersion: version,
              ...recordTrustedEntries(),
            }));
            if (!writeResult.ok) {
              p.log.warn(`Could not persist proxy state: ${writeResult.error}. Routing disabled for this init.`);
              proxyEnabled = false;
            }
          }
        }
      }

      // A refused config or failed preflight must not leave a saved enabled flag behind.
      if (!proxyEnabled && prior.ok && prior.value.enabled) {
        if (!handle.stillHeld()) return null;
        const disableResult = await writeProxyState(devflowDir, buildProxyState({ ...prior.value, enabled: false, nodePath: null, cliPath: null }));
        if (!disableResult.ok) p.log.warn(`Could not persist proxy disabled state: ${disableResult.error}.`);
      }

      // The saved mapping can only restore a routed model after the proxy outcome is final.
      if (!handle.stillHeld()) return null;
      const agentMappingLinks = await reapplyAgentMappingForInit({
        proxyEnabled, claudeDir, devflowDir, verbose, curateFailed: variantConverge.curateAgent === 'failed',
      }, handle);

      // Configure ambient hook, memory hooks, and HUD statusLine in a single read-modify-write pass
      try {
        let content = await fs.readFile(settingsPath, 'utf-8');
        const original = content;

        // Ambient hooks — remove-then-add, upgrading a legacy ambient-prompt hook to preamble
        content = await convergeAmbientHooks(content, ambientEnabled, devflowDir);

        // Capture hooks — always-on (like the context hook below), remove-then-add for
        // upgrade safety. Queue-append only (capture-prompt/capture-turn/capture-question);
        // each script gates its own per-queue write on the machine-wide switch, so there
        // is no CLI-level enable/disable toggle here. Runs before convergeMemoryHooks below
        // so capture-turn lands before memory-worker in the Stop array, matching what
        // `devflow memory --enable` produces (AC-C2). The Stop hooks still run in
        // parallel; the memory worker tolerates a not-yet-appended turn.
        const cleanedForCapture = removeCaptureHooks(content);
        content = addCaptureHooks(cleanedForCapture, devflowDir);

        // Memory hooks — Stop (memory-worker), SessionStart (session-start-memory),
        // PreCompact — through the same transform `devflow memory --enable/--disable`
        // uses (D-FEATURES-NARROW-ONLY). Curate agent (spawned via
        // session-start-context directive) handles decision/pitfall detection.
        // Knowledge is handled in-command via write-through (knowledge_writeback MDS partial).
        content = convergeMemoryHooks(content, memoryEnabled, devflowDir);

        // HUD statusLine
        content = hudEnabled
          ? addHudStatusLine(content, devflowDir)
          : removeHudStatusLine(content);

        // Context hook — always-on, remove-then-add for upgrade safety
        const cleanedForContext = removeContextHook(content);
        content = addContextHook(cleanedForContext, devflowDir);

        // Legacy dream-worker hook cleanup — strip any stale spawn-dream-worker entry
        // left in settings.json by a prior install (session-start-context now spawns
        // the Curate agent via directive).
        content = removeDreamHook(content);

        // Strip Devflow-managed teammateMode ("auto"). User-set values (e.g. "tmux") are preserved.
        content = stripDevflowTeammateModeFromJson(content);

        // Claude Code flags — convergeFlagsIntoSettings is the single pipeline entry point
        // (ARCH-H1): fold valued flags and view-mode from
        // existing settings before strip, then strip all managed keys and apply the folded
        // record. ownedRecord=existingManifest?.features.flags??null distinguishes keys
        // devflow previously wrote (must not be overridden by fold) from keys newly adopted
        // by resolveSeedFlags from registry defaults (may be overridden by fold to preserve
        // user-set hand values — e.g., a hand-set concurrency of '8' survives upgrade).
        {
          const { settings: flaggedContent, record: foldedFlags } = convergeFlagsIntoSettings(
            content,
            enabledFlags,
            {
              viewModeExplicit,
              ownedRecord: existingManifest?.features.flags ?? null,
            },
          );
          content = flaggedContent;
          enabledFlags = foldedFlags;
        }

        // Proxy hooks (SessionStart + UserPromptSubmit) — strip-then-add, idempotent.
        // Parse Settings once for the hook mutation; env mutation stays in string space.
        {
          const parsedSettings = JSON.parse(content) as Settings;
          const env = isJsonObject(parsedSettings.env) ? parsedSettings.env : undefined;
          /** D-CODE-MODE-INIT-WARN: Use the converged flags and the proxy state after preflight. */
          const warnings = initCodeModeWarnings({ proxyEnabled, record: enabledFlags, env });
          for (const warning of warnings) p.log.warn(warning);

          removeProxyHooks(parsedSettings);
          if (proxyEnabled) addProxyHooks(parsedSettings, devflowDir);
          content = JSON.stringify(parsedSettings, null, 2) + '\n';
        }
        // Proxy env: ANTHROPIC_BASE_URL strip-then-add, scoped to managed port.
        // D-STRIP-1: only strip when proxy.json exists — evidence that Devflow previously
        // wrote ANTHROPIC_BASE_URL. Without this gate, a fresh init on a machine where
        // DEFAULT_PROXY_PORT (4141) happens to be a user's own gateway (LiteLLM etc.)
        // would silently delete both their URL and the window-enforcement var.
        if (await proxyJsonExists(devflowDir)) content = stripProxyEnv(content, effectivePort);
        if (proxyEnabled) content = applyProxyEnv(content, effectivePort);

        if (content !== original) {
          if (!await commitInitSettings(settingsPath, content, handle)) return null;
          if (verbose) {
            if (ambientEnabled) p.log.success('Ambient mode hook installed');
            p.log.info(`Working memory ${memoryEnabled ? 'enabled' : 'disabled'}`);
            p.log.info(`HUD ${hudEnabled ? 'enabled' : 'disabled'}`);
          }
        }
      } catch (err) {
        // settings.json write failed — warn but do not abort. The manifest records the
        // intended state; the user can re-run devflow init to retry the settings write.
        p.log.warn(
          `Could not configure settings.json: ${err instanceof Error ? err.message : err}. ` +
          'Manifest records intended state; run devflow init again to retry.',
        );
      }
      if (!handle.stillHeld()) return null;
      // Write installation manifest for upgrade tracking (non-fatal — install already succeeded)
      const now = new Date().toISOString();
      const installRecord = installRecordFor(variantConverge.converged, switches);
      const manifestData = {
        version,
        // Resolved above, before the install, because the skills install set is
        // derived from it — one binding, so the manifest can never record a
        // selection other than the one the assets were installed for.
        plugins: effectivePluginNames,
        scope: 'user' as const,
        // Snapshot of known plugin names at this install — used by resolveSeedPlugins on next init
        // to detect new non-optional plugins and auto-adopt them.
        knownPlugins: DEVFLOW_PLUGINS.map(p => p.name),
        features: {
          ...coreFeatures,
          // FlagsRecord written directly — key-presence encodes "known".
          // view-mode is encoded as flags['view-mode'] (the resolved final value).
          flags: enabledFlags,
          security: securityMode,
          // Final resolved value — may be forced off by preflight failure.
          proxy: proxyEnabled,
          ...additionalFeatures,
          // Resolved tracker selection. Already a validated TrackerProvider — it came
          // through parseTrackerId (CLI), the typed wizard select, or the seed, which
          // itself came through normalizeTrackerFeature on read.
          tracker: { provider: trackerProvider, ...(trackerServers !== undefined ? { servers: trackerServers } : {}) },
          // The machine gate level: --gate-level, the wizard answer, or the prior value raw
          // (see where `gateDecision` is read above).
          ...(gateDecision.level !== undefined ? { gateLevel: gateDecision.level } : {}),
        },
        installedAt: existingManifest?.installedAt ?? now,
        updatedAt: now,
        // The install record, written only after a converge that finished clean (AC-29): an
        // unclean one leaves the field out, which reads as unknown and names `devflow init`.
        ...(installRecord !== null ? { installedVariants: installRecord } : {}),
      };
      // ── Manifest write + tracker selection lifecycle (the ONE call site) ──────
      // persistManifestThenConvergeTracker owns the ordering invariant: the
      // tracker file-lifecycle owners in src/core/tracker.ts converge only against
      // a provider the manifest actually persisted (D-TRACKER-CONVERGE).
      // A full install records the old agent in the pre-clean. A partial install records it in the sweep.
      const renamedSetup = installReport.backups.retiredRemoved.includes(path.join(claudeDir, 'agents', 'devflow', 'tracker.md')) ||
        installReport.sweptOrphans.some(item => item.kind === 'agent' && item.name === 'tracker');
      const trackerLifecycle = await persistManifestFailClosed({
        devflowDir,
        claudeDir,
        manifestData,
        priorReadable,
        settingsPath,
        handle,
        preserveAttempts: renamedSetup && !options.reset && options.tracker === undefined &&
          existingManifest?.features.tracker.provider === trackerProvider,
        io: buildTrackerLifecycleIO(),
        captureIO: { readFile: fs.readFile, writeSettings: writeTargetSettings },
      }, manifestState);
      if (trackerLifecycle === null || !handle.stillHeld()) return null;
      const installDir = path.join(claudeDir, 'agents', 'devflow');
      const setupMappingLinks = trackerLifecycle.manifestWritten
        // Setup can be new or carry stale defaults, even if the saved mapping is empty.
        ? reportInitAgentReapply(await reapplyAgentMappingLocked(handle, {
          includeAgent: name => name === SETUP_AGENT_NAME,
          linkPolicy: 'skip',
          installDir,
          devflowDir,
          proxyEnabled,
        }), verbose)
        : newLinkReport();
      const unapplied = proxyEnabled ? await readUnappliedChoices(installDir, devflowDir) : undefined;
      return {
        unapplied,
        agentMappingLinks: mergeLinkReports(agentMappingLinks, setupMappingLinks),
        trackerLifecycle,
        installRecord,
        savedFeatures: manifestData.features,
      };
    });
    const settlement = await settleManifestStep({
      lock: proxyUpdate,
      state: manifestState,
      priorReadable,
      prior: existingManifest?.features ?? null,
      settingsPath,
      gitRoot,
      memoryEnabled,
      curationEnabled,
      curationMove,
    }, {
      stopSpinner: () => { if (!waitedForProxyUpdate) s.stop(''); },
      warn: p.log.warn,
      error: p.log.error,
      setExitCode: code => { process.exitCode = code; },
      readSettings: fs.readFile,
      lookupDrainLedgerRoot,
      drain: defaultQueueDrainIO,
    });
    if (settlement.kind === 'stop') return;
    const { agentMappingLinks, unapplied, trackerLifecycle, installRecord, savedFeatures } = settlement.value;

    if (waitedForProxyUpdate) p.log.success('Installation complete');
    else s.stop('Installation complete');

    // The managed config is in place. The archive can record and later restore its own edit.
    if (archiveChoice.kind === 'enable' || archiveChoice.kind === 'disable') {
      const archive = loadArchiveContext(devflowDir, process.cwd());
      if (archive === undefined) p.log.warn('Archive scripts are not available.');
      else if (archiveChoice.kind === 'enable') {
        const result = await enableArchive(archive, { source: archiveChoice.source, machineOnly: homeRootedRepo });
        // Report future storage only if the user did not turn the archive off during setup.
        if (result.kind === 'ready' || (result.kind === 'not-ready' && !result.turnedOff)) {
          p.log.info(archiveSessionMessage(cwdGitRoot === null ? 'no-project' : result.kind));
        }
      } else {
        disableArchive(archive, undefined, false, { offNotice: archiveChoice.offNotice });
      }
    }

    // @D-RELAY-COLD-SWAP The lock is free now. Start the refresh only when an old relay is due for a swap,
    // or when an agent still waits for its saved model: the refresh checks the sign-in, which init does not.
    await launchRefreshAfterInit(proxyEnabled, devflowDir, claudeDir, p.log.warn, undefined, undefined, undefined, (unapplied?.apply.length ?? 0) > 0);

    // Check for jq (hooks degrade gracefully without it, but features are reduced)
    try {
      execSync(process.platform === 'win32' ? 'where jq' : 'command -v jq', { stdio: 'ignore' });
    } catch {
      p.log.warn('jq not found — some hook features will have reduced functionality');
      p.log.info(`Install: ${color.cyan(process.platform === 'win32' ? 'winget install jqlang.jq' : 'brew install jq')}`);
    }

    // === Summary ===

    // Shadow override reporting
    const totalShadowed = installReport.shadowedSkills.length + installReport.shadowedRules.length;
    if (totalShadowed > 0) {
      const parts: string[] = [
        ...installReport.shadowedSkills.map(s => `skill:${s}`),
        ...installReport.shadowedRules.map(r => `rule:${r}`),
      ];
      p.log.info(`Applied ${totalShadowed} shadow override(s): ${parts.join(', ')}`);
    }
    for (const skip of installReport.skippedShadows) {
      let reasonMsg: string;
      switch (skip.reason) {
        case 'missing-skill-md':
          reasonMsg = 'shadow directory has no valid SKILL.md';
          break;
        case 'empty-shadow-file':
          reasonMsg = 'shadow file is empty';
          break;
        case 'not-a-file':
          reasonMsg = 'shadow path is not a file';
          break;
        default: {
          const _exhaustive: never = skip.reason;
          void _exhaustive;
          reasonMsg = 'unknown skip reason';
          break;
        }
      }
      p.log.warn(`Shadow for ${skip.kind}:${skip.name} skipped (${reasonMsg}) — Devflow's version was installed`);
    }

    // Orphan-sweep reporting: removals are silent deletions from ~/.claude/, and a
    // failed removal leaves a retired asset live. Both must surface.
    // After I09, the installer's knownNames set unions FEATURE_OWNED_SKILLS, so
    // devflow:compliance is never swept here — no suppression predicate is needed.
    logSummaryLines(formatSweepSummary(installReport));

    // Reference-overlay reporting: the overlay rewrites files inside an installed skill
    // the user may have shadowed, and reports any unit it had to leave alone.
    logSummaryLines(formatOverlaySummary(installReport));

    // A link the install or the agent model reapply replaced is a change to a path the user made.
    // A folder either refused is not refreshed, and looks refreshed on disk. A path the two steps
    // both met is named once.
    logSummaryLines(formatLinksSummary(mergeLinkReports(installReport, agentMappingLinks)));
    for (const line of unapplied === undefined ? [] : formatUnappliedChoices(unapplied)) p.log.warn(line);

    // Skill-scoping reporting: a deselected skill is deleted and a dormant shadow
    // is inert, and neither is distinguishable from "never installed" on disk.
    //
    // L2: "the plugin list is unchanged" means a prior manifest EXISTS and its
    // plugin set equals this run's. A first install had nothing to remove, so
    // there is no upgrade to explain — the removal notice would be addressed to
    // a user who never had the skills.
    const pluginListUnchanged =
      isPluginListUnchanged(existingManifest?.plugins ?? null, effectivePluginNames);
    logSummaryLines(formatSkillScopeSummary(installReport, pluginListUnchanged));

    for (const warning of installWarnings) p.log.warn(warning);
    for (const line of curationMove.lines) p.log.warn(describeMoveText(line));
    if (curationMove.notice !== null) p.log.info(curationMove.notice);

    const installedSet = new Set(pluginsToInstall.flatMap(p => p.commands).filter(c => c.length > 0));
    const orderedCommands = WORKFLOW_ORDER.filter(cmd => installedSet.has(cmd));
    if (orderedCommands.length > 0) {
      const commandsNote = orderedCommands
        .map(cmd => color.cyan(`/devflow:${cmd.slice(1)}`))
        .join('\n');
      p.note(commandsNote, 'Available commands');
    }

    // Verbose mode: show details
    if (verbose) {
      const pluginsList = pluginsToInstall
        .map(plugin => `${color.yellow(plugin.name.padEnd(24))}${color.dim(plugin.description)}`)
        .join('\n');

      p.note(pluginsList, 'Installed plugins');

      p.log.info(`Claude dir: ${claudeDir}`);
      p.log.info(`Devflow dir: ${devflowDir}`);

      const totalSkillDeclarations = pluginsToInstall.reduce((sum, p) => sum + p.skills.length, 0);
      const totalAgentDeclarations = pluginsToInstall.reduce((sum, p) => sum + p.agents.length, 0);
      p.log.info(`Deduplication: ${skillsMap.size} unique skills (from ${totalSkillDeclarations} declarations)`);
      p.log.info(`Deduplication: ${agentsMap.size} unique agents (from ${totalAgentDeclarations} declarations)`);
    }

    for (const msg of trackerLifecycle.messages) {
      if (msg.level === 'warn') p.log.warn(msg.text);
      else p.log.info(msg.text);
    }

    // The posting notice (AC-30): once, when the record moves from posting (compliance on, or no
    // record before this release) to non-posting. It follows the record write, so a record that
    // was withheld or never reached the disk leaves the notice due for the next init.
    if (
      trackerLifecycle.manifestWritten &&
      installRecord !== null &&
      postingNoticeDue(readInstalledVariants(existingManifest?.installedVariants), complianceEnabled)
    ) {
      p.log.info(POSTING_OFF_NOTICE);
    }

    // Drain only if the machine-wide switch is on disk (D-INIT-DRAIN-AFTER-SWITCH).
    await settlement.runDrain();

    // The hooks' per-directory log folders, capped (D-LOG-DIR-CAP): one pass
    // clears every folder it scans beyond the cap; only a backlog beyond the
    // scan bound (MAX_LOG_DIRS_SCANNED, 100,000) waits for the next init.
    const logPrune = await pruneHookLogDirs(path.join(devflowDir, 'logs'));
    if (!logPrune.ok) {
      if (verbose) p.log.warn(`Could not prune hook log folders: ${logPrune.error}`);
    } else if (logPrune.value.removed > 0) {
      p.log.info(formatLogPruneLine(logPrune.value));
    }

    // Name the active provider and what the selection moved. The reference
    // counts come from the install report rather than being recomputed: the
    // overlay is what actually installed and pruned them, so a second count
    // here could only ever disagree with it.
    const trackerLines = formatTrackerAssetSummary({
      provider: trackerProvider,
      previous: existingManifest?.features.tracker.provider,
      isDefault: trackerProvider === DEFAULT_TRACKER_PROVIDER,
      installedRefs: installReport.overlaidRefs.length,
      removedRefs: installReport.sweptOrphans.filter(o => o.kind === 'reference').length,
      agent: trackerLifecycle.agent,
    });
    logSummaryLines(trackerLines);

    // The gate level this run recorded, from the manifest the run wrote (D-INIT-REAL-OUTCOME).
    logSummaryLines(formatGateLevelSummary({
      level: gateDecision.level,
      priorLevel: storedGate.value,
      priorOrigin: storedGate.origin,
      kept: gateDecision.carried && carriedGate.origin === 'rejected',
      manifestWritten: trackerLifecycle.manifestWritten,
    }));
    logSummaryLines(formatDefaultSwitchLines({
      priorReadable: existingManifest !== null,
      reset: !!options.reset,
      manifestWritten: trackerLifecycle.manifestWritten,
      saved: savedFeatures,
      rawKind,
    }));

    // CLAUDE.md import audit (D-CLAUDE-MD-IMPORT-AUDIT, D-AUDIT-STAMP): after the install, on
    // both paths, through claudeMdAuditStep. Global roots always; the project's roots when init
    // runs inside a git repository that is not HOME, at its toplevel. The stamp is written here,
    // now that the machine root exists, so the first SessionStart repeats nothing printed below.
    const auditStep = claudeMdAuditStep(await auditAndRecordClaudeMd({
      claudeDir,
      projectRoot: gitRoot,
      home: homeDir,
      devflowDir,
    }));
    if (auditStep.note !== null) p.note(auditStep.note, 'CLAUDE.md import audit');
    if (auditStep.degraded !== null) p.log.warn(auditStep.degraded);

    // External model routing status line (Advanced path / explicit --proxy flag only)
    if (proxyEnabled) {
      p.log.info(`External model routing: ${color.green('enabled')} — takes effect in new Claude Code sessions`);
    }

    if (!canAsk && !options.plugin) logSummaryLines(formatUnaskedPlugins(effectivePlugins, projectLanguages));
    if (denyListKept) logSummaryLines(formatUnaskedDenyList(securityMode));

    p.outro(color.green('Ready! Run any command in Claude Code to get started.'));
  }));
