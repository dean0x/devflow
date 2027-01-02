import { readSettingsForUpdate, readSettingsFile } from '../../core/fs-atomic.js';
import { Command, Option } from 'commander';
import { existsSync, promises as fs } from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import * as p from '@clack/prompts';
import color from 'picocolors';
import { resolveInstallationPaths } from '../../targets/claude-code/claude-paths.js';
import { checkWindowsGitBash } from '../../targets/claude-code/windows-git-bash.js';
import { getGitRoot } from '../../core/git.js';
import { loadArchiveConsent } from '../../core/archive-consent.js';
import { resolveArchivePackage, sameArchiveConsentTerms, updateArchiveBundle, type ArchivePackage } from '../../core/archive-bundle.js';
import { cleanDisabledArchiveProjects, enableArchive, formatArchiveError, loadArchiveContext, recordMachineArchiveOff } from './archive.js';
import { ARCHIVE_NAME } from './archive-copy.js';
import {
  askArchiveQuestion, askDenyListQuestion, askManagedDenyChange, askDisplayQuestions, askInitQuestions, askNewCommandsQuestion, askNewFlagsQuestion, askPluginQuestion, askRulesQuestion,
  askRecommendedQuestion, askSafeDeleteQuestion, hasPartialSafeDelete, readSafeDeleteSetup, resolveKnowledgeOverride, resolveRoutingOverride, showRecommendedArchiveNotice,
  type AskInitSetting, type InitAnswers,
} from './init-questions.js';
import { isSameLocation, withoutHomeRoots } from '../../core/same-location.js';
import { pruneHookLogDirs, MAX_HOOK_LOG_DIRS, type LogDirPruneReport } from '../../core/hook-log-dirs.js';
import { LEDGER_ROOT_TIMEOUT_MS, lookupLedgerRoot } from '../../core/ledger-root.js';
import { formatCurationStoreUnavailable } from '../../core/curation-store.js';
import { loadCurationMove, type MoveSkipReason } from '../../core/curation-move.js';
import { describeMoveText, describeOutcome, runInitCurationMove, shownSkipAt, type InitCurationMoveReport } from './curation-move-step.js';
import { realGlobalTuningMoveIO, realProjectLedgerMoveIO } from './curation-move-io.js';
import { describeEchoedValue } from '../../core/echo-value.js';
import { checkSkillShadowReads, installViaFileCopy, installScripts, type InstallReport } from '../../targets/claude-code/installer.js';
import { escapeName } from '../../targets/claude-code/install-backup.js';
import { loadPackagedHashes } from '../../targets/claude-code/packaged-hashes.js';
import { saveChangedFiles } from '../../targets/claude-code/save-changed.js';
import { logSummaryLines, openBackupSession, runWithLateBackupReport } from './backup-session.js';
import { formatClaudeignoreNotice, formatDefaultSwitchLines, initFlowNoticeDue, formatFlagSettingsLine, formatKeptLegacySkills, formatLinksSummary, formatNewCommandLine, formatNewFlagLine, formatNewSettingLine, formatOverlaySummary, formatSafeDeletePath, formatSafeDeleteStatus, formatSkillScopeSummary, formatTrackerAssetSummary, formatInitDenyList, formatInitSettingsSkip, formatInitArchiveOutcome, formatInitArchiveUnavailable, formatMissingLanguages, formatInitResult, formatInitReady, CUSTOMIZE_INIT, isPluginListUnchanged, otherInitSettingsUnchanged, sameInitFeatures, REJECTED_MANIFEST_WARNING, unsavedManifestLines, type ManifestSwitchSnapshot, type SummaryLine } from './install-report.js';
import { mergeLinkReports, newLinkReport, type LinkReport } from '../../targets/claude-code/linked-folder.js';
import { sweepLegacySkillFolders } from '../../targets/claude-code/legacy-sweep.js';
import { removeRulesFolder, rulesFolderRefusedMessage } from '../../targets/claude-code/rules-folder.js';
import { convergeTrackerArtifacts, SETUP_AGENT_NAME, type ConvergeTrackerArtifactsResult, type TrackerAgentState } from '../../targets/claude-code/tracker-install.js';
import {
  installSettings,
  configureWindowsTmpdir,
  installManagedSettings,
  discoverProjectGitRoots,
  ensureDevflowGitignore,
  applyUserSecurityDenyList,
  hasDevflowDenyEntries,
  readManagedSettings,
  readUserDenySettings,
  resolveSecurityAction,
  assertHistoricalDenySuperset,
  loadTemplateDenyEntries,
  stripUserSecurityDenyList,
  type DenyPlacement,
  type SecurityMode,
} from '../../targets/claude-code/post-install.js';
import { CURATION_GATED_AGENTS, DEVFLOW_PLUGINS, LEGACY_PLUGIN_NAMES, registeredPluginNames, buildAssetMaps, buildScopedSkillsMap, buildRulesMap, WORKFLOW_ORDER, partitionSelectablePlugins, FEATURE_OWNED_SKILLS, prefixSkillName } from '../../core/plugins.js';
import { LEGACY_SKILL_NAMES } from '../../targets/claude-code/legacy.js';
import { readSafeDeleteState, removeSafeDelete, setUpSafeDelete, type ProfileChange, type ProfileRemoval } from '../../core/safe-delete-install.js';
import { convergeAmbientHooks } from './ambient.js';
import { convergeMemoryHooks, drainMemoryQueue, formatMemoryNotDrained, type MemoryQueueDrain } from './memory.js';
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
import { firstSymbolicLink } from '../../core/linked-path.js';
import { getMemoryDir, getPendingTurnsPath, getPendingTurnsProcessingPath } from '../../core/project-paths.js';
import { MAX_PREFLIGHT_FILE_BYTES, readRegularFileBytes } from '../../core/read-file-bytes.js';
import { probeTrackedArea } from '../../core/tracked-areas.js';
import { launchRefreshAfterInit } from '../../provider-session-start.js';
import type { Settings } from '../../targets/claude-code/hooks.js';
import { stripDevflowTeammateModeFromJson } from '../../core/teammate-mode-cleanup.js';
import { SKILL_REFS_SKILL_NAME } from '../../core/mds-variants.js';
// Settings/HookMatcher types used by hook utilities — each in their own module
import { addHudStatusLine, hasHudStatusLine, removeHudStatusLine } from './hud.js';
import { loadConfig as loadHudConfig, saveConfig as saveHudConfig } from '../../hud/config.js';
import { getUninstallCopyDir, readUninstallCopy } from '../../core/uninstall-copy.js';
import { MAX_KNOWN_SETTINGS, readManifest, writeManifest, resolvePluginList, detectUpgrade, type ManifestData, type UpgradeInfo } from '../../core/manifest.js';
import { convergeFlagsIntoSettings, countActiveFlags, defaultValueOf, neutralValueOf, readViewMode, seedInitFlags } from '../../core/flags.js';
import { initCodeModeWarnings } from '../../core/code-mode.js';
import { addContextHook, removeContextHook, hasContextHook } from './context.js';
import { getInstallTarget, writeTargetSettings } from '../../targets/claude-code/install-targets.js';
import { writeManagedConfig, readConfigIfPresent, DEFAULT_CONFIG, type FeatureConfig, type ManagedConfigWriteError } from '../../core/feature-config.js';
import { drainDisabledCurationQueue, formatCurationNotDrained, type CurationQueueDrain } from '../../core/curation-queue-cleanup.js';
import { removeManagedDenyList, describeManagedDenyRemoval } from './security.js';
import { resolveAsk, shouldAsk } from './prompt-io.js';
import { ARCHIVE_LESSONS_VERSION, INIT_SETTINGS, hasStoredSwitch, isHudOnlyManifest, resolveArchiveRecommendation, resolveNewInitItems, resolveInitSource, resolveInitProfile, resolveInitSeed, resolveInitCommandRecord, resolveSeedFeatures, resolveSeedFlags, applyCliToggles, resolveResetGatedInputs, resolvePluginsToInstall } from './init-seed.js';
import { parseFrameworkList, normalizeFrameworks, type ComplianceFeatureState } from '../../core/compliance.js';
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
import { formatGateLevelSummary, readStoredGateState, resolveGateLevelInitState, type StoredGateLevel } from './gate-level-prompts.js';
import { parseGateLevel, type GateLevel } from '../../core/gate-level.js';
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

/**
 * The project roots init writes per-project files into and migrates (D37): every
 * project discovered from Claude's history, else the current repository, else
 * none. Pure.
 */
export function projectRoots(discoveredProjects: readonly string[], gitRoot: string | null): string[] {
  if (discoveredProjects.length > 0) return [...discoveredProjects];
  return gitRoot ? [gitRoot] : [];
}

export { addContextHook, removeContextHook, hasContextHook };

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

/** What init prints for the CLAUDE.md import audit: a note naming what is flagged, a degraded line, or neither. */
export interface ClaudeMdAuditStep {
  readonly note: string | null;
  readonly degraded: string | null;
}

/**
 * The audit's printable outcome, the ONE function both init paths use.
 *
 * D-CLAUDE-MD-IMPORT-AUDIT, D-INIT-REAL-OUTCOME: the audit is decided after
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

  // The tracker depends on a saved selection. An unpersisted selection converges none
  // of them, so the on-disk state stays internally consistent and the next
  // `devflow init` retries the whole transition from an unchanged starting point.
  try {
    await io.writeManifest(devflowDir, manifestData);
  } catch (error) {
    messages.push({
      level: 'warn',
      text: process.platform === 'win32'
        ? `Failed to write installation manifest: ${fileFailureDetails(path.join(devflowDir, 'manifest.json'), error)}`
        : `Failed to write installation manifest (install succeeded): ${error instanceof Error ? error.message : error}`,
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
  /** External model routing. Never part of the Recommended values. */
  proxy?: boolean;
  /**
   * Behavior rule switch (D-BEHAVIOR-OPT-IN). Opt-in, default off.
   * true → --behavior, false → --no-behavior, undefined → not passed; the seed value is used.
   */
  behavior?: boolean;
  /** Machine archive consent. Without this flag, the wizard can ask. */
  archive?: boolean;
  archiveOff?: true;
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
  security?: string;
  hudOnly?: boolean;
  recommended?: boolean;
  customize?: boolean;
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

async function waitingMemoryLines(gitRoot: string): Promise<readonly string[]> {
  const { answer } = await probeTrackedArea(gitRoot, 'memory');
  if (answer !== 'untracked') return [formatMemoryNotDrained({ drained: false, skipped: answer })];
  const memoryDir = getMemoryDir(gitRoot);
  const clear = 'Run `devflow memory --clear` to remove waiting prompts. With no terminal, it clears all projects.';
  try {
    const linked = await firstSymbolicLink([path.dirname(memoryDir), memoryDir]);
    if (linked !== null) return [formatMemoryNotDrained({ drained: false, linkedFolder: linked })];
  } catch {
    return [`Could not check the memory folder at ${escapeName(memoryDir)}.`];
  }
  const lines: string[] = [];
  for (const file of [getPendingTurnsPath(gitRoot), getPendingTurnsProcessingPath(gitRoot)]) {
    let count = 0;
    let hasText = false;
    const result = await readRegularFileBytes(file, MAX_PREFLIGHT_FILE_BYTES, { noFollow: true, onChunk(bytes) {
      for (const byte of bytes) {
        if (byte === 10) {
          if (hasText) count++;
          hasText = false;
        } else if (byte !== 13) {
          hasText = true;
        }
      }
    } });
    if (!result.ok) {
      if (result.code !== 'ENOENT' && result.code !== 'ENOTDIR') {
        lines.push(`Could not count waiting prompts in ${escapeName(file)} (${escapeName(result.code)}).`);
      }
      continue;
    }
    if (hasText) count++;
    if (count > 0) lines.push(`Kept ${count} waiting ${count === 1 ? 'prompt' : 'prompts'} in ${escapeName(file)}.`);
  }
  if (lines.length > 0) lines.push(clear);
  return lines;
}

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
    keepMemoryQueue?: boolean;
    curationEnabled: boolean;
    manifestWritten: boolean;
    shownSkip?: MoveSkipReason | null;
  },
  io: DisabledQueueDrainIO = defaultQueueDrainIO,
): Promise<readonly string[]> {
  if (!opts.manifestWritten) return [];
  const notices: string[] = [];
  if (!opts.memoryEnabled && opts.gitRoot !== null) {
    if (opts.keepMemoryQueue) {
      notices.push(...await waitingMemoryLines(opts.gitRoot));
    } else {
      const memory = await io.drainMemoryQueue(opts.gitRoot);
      if (!memory.drained) notices.push(formatMemoryNotDrained(memory));
    }
  }
  if (!opts.curationEnabled && opts.ledgerRoot !== null) {
    const curation = await io.drainCurationQueue(opts.ledgerRoot);
    if (!curation.drained) notices.push(formatCurationNotDrained(curation, opts.shownSkip ?? null));
    else if (curation.warning !== undefined) notices.push(curation.warning);
  }
  return notices;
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
  readonly keepMemoryQueue?: boolean;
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
    const reason = lock.ok ? routingConfigWriteMessage('lock-lost') : proxyUpdateLockMessage(lock, 'init');
    io.error(`${reason}\n${lock.ok ? 'Init ran in part. ' : ''}Devflow installed files. Run \`devflow init\` again to finish.`);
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
        gitRoot, ledgerRoot: drainRoot.ledgerRoot, memoryEnabled, keepMemoryQueue: input.keepMemoryQueue,
        curationEnabled, manifestWritten: persisted, shownSkip: shownSkipAt(curationMove, drainRoot.ledgerRoot),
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
 * everywhere. Keep the plugin version so the next full init still upgrades them.
 * Record a different scripts version separately.
 *
 * With no prior manifest, the record describes only the HUD. It has no plugin
 * snapshot. If init rejects the prior manifest, an empty snapshot marks this as
 * an existing install. Keep its gate level as stored, even if malformed or null.
 */
export function buildHudOnlyManifest(
  existing: ManifestData | null,
  version: string,
  now: string,
  refused?: Pick<StoredGateLevel, 'value'>,
): ManifestData {
  if (existing !== null) {
    const scriptsVersion = version === 'unknown' ? existing.scriptsVersion : version;
    return {
      ...existing,
      scriptsVersion: scriptsVersion === existing.version ? undefined : scriptsVersion,
      features: { ...existing.features, hud: true },
      updatedAt: now,
    };
  }
  return {
    version,
    plugins: [],
    ...(refused !== undefined ? { knownPlugins: [] } : {}),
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
      ...(refused?.value !== undefined ? { gateLevel: refused.value } : {}),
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

async function refreshArchiveBundle(devflowDir: string, warn: (message: string) => void, source?: ArchivePackage): Promise<boolean> {
  const updated = await updateArchiveBundle(devflowDir, { source });
  if (!updated.ok) {
    warn(typeof updated.error === 'object' ? formatArchiveError(updated.error) : `Could not update ${ARCHIVE_NAME} (${updated.error}).`);
    return false;
  }
  if (updated.value.requiresConsent) {
    warn(`${ARCHIVE_NAME}: kept the saved version. To accept the new version: ${INIT_SETTINGS.archive.command}`);
    return false;
  }
  return true;
}

function saveInitArchiveOff(devflowDir: string) {
  const archive = loadArchiveContext(devflowDir, process.cwd());
  if (archive === undefined) p.log.warn('Archive scripts are not available.');
  if (archive === undefined || !recordMachineArchiveOff(archive)) return undefined;
  p.log.info(`${ARCHIVE_NAME} is off. The stores stay.`);
  return archive;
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

function initUpgradeNoticeDue(manifest: ManifestData | null, runningVersion: string | null): boolean {
  if (manifest === null || isHudOnlyManifest(manifest)) return false;
  return initFlowNoticeDue(manifest.version, runningVersion) &&
    (manifest.scriptsVersion === undefined || initFlowNoticeDue(manifest.scriptsVersion, runningVersion));
}

function logInitDetails(lines: readonly SummaryLine[], showDetails: boolean): void {
  logSummaryLines(showDetails ? lines : lines.filter(line => line.level === 'warn'));
}

async function installedInitCommands(claudeDir: string, commands: readonly string[]): Promise<string[]> {
  const folder = path.join(claudeDir, 'commands', 'devflow');
  const parent = path.dirname(folder);
  for (const dir of [parent, folder]) {
    const stat = await fs.lstat(dir).catch(() => undefined);
    if (!stat?.isDirectory()) return [];
  }
  const present = await Promise.all(commands.map(async command => {
    const stat = await fs.lstat(path.join(folder, `${command.slice(1)}.md`)).catch(() => undefined);
    return stat?.isFile() ? command : null;
  }));
  return present.filter(command => command !== null);
}

async function reportClaudeignoreIfPresent(root: string): Promise<void> {
  const file = await fs.stat(path.join(root, '.claudeignore')).catch(() => undefined);
  if (file?.isFile()) logSummaryLines(formatClaudeignoreNotice());
}

export async function hasJqOnWindows(
  searchPath: string,
  isFile: (file: string) => Promise<boolean> = file => fs.stat(file).then(stat => stat.isFile(), () => false),
): Promise<boolean> {
  const windows = path.win32;
  for (const entry of searchPath.split(windows.delimiter)) {
    const dir = entry.replace(/^"([^"]*)"$/, '$1');
    if (!windows.isAbsolute(dir) || windows.parse(dir).root.length < 2) continue;
    if (await isFile(windows.join(dir, 'jq.exe')) || await isFile(windows.join(dir, 'jq'))) return true;
  }
  return false;
}

function fileFailureDetails(file: string, error: unknown): string {
  if (process.platform !== 'win32') return error instanceof Error ? error.message : String(error);
  const label = escapeName(file);
  if (error instanceof SyntaxError) return `${label} is not valid JSON`;
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return `${label} (${typeof code === 'string' && /^E[A-Z0-9_]{1,24}$/.test(code) ? code : 'UNKNOWN'})`;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function checkInitUpdateLock(devflowDir: string): Promise<boolean> {
  if (process.platform !== 'win32') return true;
  const created = await fs.mkdir(devflowDir, { mode: 0o700 }).then(() => true, () => false);
  const lock = await withProxyUpdateLock(devflowDir, { wait: 'bounded', requireRelease: true }, () => undefined);
  if (created) await fs.rmdir(devflowDir).catch(() => { /* Leave any new entries in place. */ });
  if (lock.ok || lock.error !== 'refused') return true;
  p.log.error(proxyUpdateLockMessage(lock, 'init'));
  process.exitCode = 1;
  return false;
}

export const initCommand = new Command('init')
  .description('Initialize Devflow for Claude Code')
  .addOption(new Option('--scope <type>', 'Retired: Devflow installs machine-wide only').hideHelp())
  .option('--verbose', 'Show detailed installation output')
  .option('--plugin <names>', 'Install specific plugin(s), comma-separated (e.g., implement,code-review)')
  .option('--ambient', 'Enable ambient mode (orchestrator charter + per-prompt reminder)')
  .option('--no-ambient', 'Disable ambient mode')
  .option('--memory', 'Enable working memory (session context preservation; not available on Windows)')
  .option('--no-memory', 'Disable working memory hooks')
  .option('--hud', 'Enable HUD (git info, context usage, session stats)')
  .option('--no-hud', 'Disable HUD status line')
  .option('--knowledge', 'Enable feature knowledge bases (not available on Windows)')
  .option('--no-knowledge', 'Disable feature knowledge bases')
  .option('--curation', 'Enable curation (decision/pitfall tracking)')
  .option('--no-curation', 'Disable curation (decision/pitfall tracking)')
  .option('--rules', 'Enable rules (always-on engineering principles)')
  .option('--no-rules', 'Disable rules')
  .option('--proxy', 'Enable external model routing (GPT models via your OpenAI/Codex subscription; not available on Windows)')
  .option('--no-proxy', 'Disable external model routing')
  .option('--behavior', 'Enable the behavior rule (agents reply in ASD-STE100 Simplified Technical English; off by default)')
  .option('--no-behavior', 'Disable the behavior rule')
  .option('--compliance <list>', 'Enable compliance with comma-separated framework IDs (e.g., gdpr,hipaa); installs the steps that post evidence and summaries to GitHub or a tracker')
  .option('--no-compliance', 'Disable compliance (removes the rule and every step that posts evidence or summaries to GitHub or a tracker; the skill and framework references stay installed; frameworks remembered for re-enable)')
  .option('--archive', `Turn on ${ARCHIVE_NAME} for this computer (macOS and Linux only)`)
  .option('--no-archive', `Turn off ${ARCHIVE_NAME} and keep the stores`)
  .on('option:no-archive', function (this: Command) { this.setOptionValue('archiveOff', true); })
  .option('--tracker <id>', 'The machine\'s default issue tracker provider: github, jira, or linear')
  .option('--gate-level <full|standard|lean>', 'Set the machine gate level to full, standard or lean without a prompt. Recommended sets lean on a new install. With no saved choice, other runs use standard.')
  .option('--security <mode>', 'Set the deny list location: user, managed, or none (managed uses user settings on Windows). Start: user. Recommended leaves it off on a new install if there is no list to keep.')
  .option('--hud-only', 'Install only the HUD (no plugins, hooks, or extras); cannot be used with --reset or --gate-level')
  .option('--recommended', 'Ask no questions. Keep saved choices or use Recommended values and matching language plugins on a new install.')
  .option('--customize', 'Ask all applicable setup questions. Requires a terminal.')
  .addOption(new Option('--advanced').hideHelp())
  .option('--reset', 'Factory reset — restore all defaults, ignoring prior installation state; cannot be used with --plugin or --hud-only')
  .action((options: InitOptions) => runWithLateBackupReport(async (backupReport) => {
    const runningVersion = await readRunningVersion();
    const version = runningVersion ?? 'unknown';

    const verbose = options.verbose ?? false;

    // Start the CLI flow
    p.intro(color.bgCyan(color.black(` Devflow v${version} `)));

    const customize = options.customize === true || options.advanced === true;
    const isTTY = process.stdin.isTTY === true;
    if (options.recommended && customize) {
      p.log.error('Cannot use both --recommended and --customize. Pick one.');
      process.exit(1);
    }
    if (customize && !isTTY) {
      p.log.error('--customize requires an interactive terminal. Use --recommended or pass explicit flags.');
      process.exit(1);
    }

    const securityOverride = options.security?.toLowerCase();
    if (securityOverride !== undefined && securityOverride !== 'user' && securityOverride !== 'managed' && securityOverride !== 'none') {
      p.log.error('--security requires user, managed, or none.');
      process.exit(1);
    }
    if (options.plugin?.trim() === '') {
      p.log.error('--plugin requires a plugin name.');
      process.exit(1);
    }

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
    const archiveOverride = options.archiveOff ? false : options.archive;
    if (path.sep === path.win32.sep) {
      const check = checkWindowsGitBash(homeDir);
      if (!check.ok) {
        p.log.error(check.error);
        process.exitCode = 1;
        return;
      }
      if (check.value) p.log.warn(check.value);
    }
    const target = getInstallTarget(claudeDir);
    const checkedSettings = await readSettingsForUpdate(target.settingsPath, { beforeChanges: true });
    if (!checkedSettings.ok) {
      p.log.error(checkedSettings.error);
      process.exitCode = 1;
      return;
    }
    const retiredHudReader = path.join(devflowDir, 'scripts', 'hud', 'codex-usage.js');

    // --hud-only: install only HUD (skip plugins, hooks, extras)
    if (options.hudOnly) {
      if (!await checkInitUpdateLock(devflowDir)) return;
      const stoppedArchive = archiveOverride === false ? saveInitArchiveOff(devflowDir) : undefined;
      const { settingsPath } = target;
      const checked = await readUserDenySettings(settingsPath);
      let content: string;
      if (checked.ok) {
        content = checked.value?.json ?? '{}';
      } else if (checked.error.kind === 'invalid-settings') {
        content = checked.error.json;
      } else {
        p.log.error(formatInitSettingsSkip(settingsPath, [INIT_SETTINGS.hud.label]));
        process.exit(1);
      }
      try {
        const updated = addHudStatusLine(content, devflowDir);
        await writeTargetSettings(settingsPath, updated);
      } catch (error) {
        p.log.error(`Failed to update settings: ${fileFailureDetails(settingsPath, error)}`);
        process.exit(1);
      }

      const existingHud = loadHudConfig();
      saveHudConfig({ ...existingHud, enabled: true });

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

      if (archiveOverride !== false) await refreshArchiveBundle(devflowDir, p.log.warn);
      else if (stoppedArchive !== undefined) cleanDisabledArchiveProjects(stoppedArchive, {});

      // A manifest readManifest() refuses reads as none, but its machine gate level is still
      // stored there: --hud-only keeps it and says so, as the full init does. --reset with
      // --hud-only is refused above, so nothing asks to forget it.
      const { stored: hudStoredGate, rawKind } = await readStoredGateState(devflowDir, existingHudManifest, false);
      const refused = existingHudManifest === null && rawKind !== 'absent' ? hudStoredGate : undefined;

      let hudManifestWritten = false;
      try {
        await writeManifest(
          devflowDir,
          buildHudOnlyManifest(existingHudManifest, version, new Date().toISOString(), refused),
        );
        hudManifestWritten = true;
      } catch {
        if (process.platform === 'win32') {
          p.log.error('Could not save the install record.');
          p.log.info(INCOMPLETE_INSTALL_HELP);
          process.exitCode = 1;
          return;
        }
        // A non-Windows install can still use the HUD.
        p.log.warn('Could not save the HUD choice. Run npx devflow-kit init --hud-only again.');
      }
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
      if (hudManifestWritten && initUpgradeNoticeDue(existingHudManifest, runningVersion)) {
        const root = await getGitRoot();
        if (root !== null && !await isSameLocation(root, homeDir)) await reportClaudeignoreIfPresent(root);
        const archiveOff = loadArchiveConsent();
        const consent = archiveOff.ok ? archiveOff.value.readConsent(devflowDir) : undefined;
        if (consent?.ok && (consent.value.kind === 'missing' ||
            (consent.value.kind === 'valid' && !consent.value.consent.all &&
              !Object.values(consent.value.consent.projects).some(({ state }) => state === 'on')))) {
          const source = await resolveArchivePackage();
          logSummaryLines(source.ok ? formatInitArchiveOutcome('off') : formatInitArchiveUnavailable(source.error, false));
        }
      }
      if (existingHudManifest !== null) {
        logSummaryLines(formatDefaultSwitchLines({
          prior: existingHudManifest.scriptsVersion ?? existingHudManifest.version, running: runningVersion,
          reset: false, manifestWritten: hudManifestWritten, saved: existingHudManifest.features,
        }));
      }

      p.log.success('HUD installed');
      p.log.info(`Configure later: ${color.cyan('devflow hud --status')}`);
      p.outro(color.green('HUD-only install complete.'));
      return;
    }

    // Read and classify the prior choices before the first question. Keep the actual
    // manifest separate from the choices so a copy does not count as installed files.
    let storedFeatures: Readonly<Record<string, unknown>> | undefined;
    const onStoredFeatures = (features: Readonly<Record<string, unknown>>) => { storedFeatures = features; };
    const existingManifest = await readManifest(devflowDir, {
      heal: false,
      allowUnknownVersion: !!options.plugin,
      onWarning: (message) => p.log.warn(message),
      onStoredFeatures,
    });
    const { stored: rawGate, rawKind } = await readStoredGateState(devflowDir, existingManifest, !!options.reset);
    const manifestAbsent = rawKind === 'absent';
    const canUseCopy = manifestAbsent || (existingManifest !== null && isHudOnlyManifest(existingManifest));
    const installSource = resolveInitSource({
      manifest: existingManifest,
      manifestAbsent,
      uninstallCopy: canUseCopy && !options.reset ? await readUninstallCopy(devflowDir, onStoredFeatures) : null,
      reset: !!options.reset,
    });
    const savedChoices = installSource.kind === 'uninstall-copy' ? installSource.choices : null;
    const overSaved = installSource.kind === 'saved' || savedChoices !== null;
    const showDetails = !overSaved || verbose;
    const flowNoticeDue = initUpgradeNoticeDue(existingManifest, runningVersion);
    const storedGate: StoredGateLevel = savedChoices === null || rawGate.value !== undefined
      ? rawGate
      : { origin: 'manifest', value: savedChoices.features.gateLevel };
    if (installSource.kind === 'rejected') p.log.warn(REJECTED_MANIFEST_WARNING);
    if (savedChoices !== null) {
      p.log.info(`Using the choices that your last uninstall saved in ${getUninstallCopyDir(devflowDir)}. To start from the defaults, run \`devflow init --reset\`.`);
    }
    // D-INIT-NOT-HOME (same-location.ts): a repository rooted at HOME is no
    // project, so init treats it as no repository — no .devflow/config.json (that
    // would be the machine root's), no .gitignore block, no
    // per-project migration or queue drain.
    const cwdGitRoot = await getGitRoot();
    const homeRootedRepo = cwdGitRoot !== null && await isSameLocation(cwdGitRoot, homeDir);
    const gitRoot = homeRootedRepo ? null : cwdGitRoot;
    if (homeRootedRepo && showDetails) {
      p.log.info('This git repository is rooted at your home directory, so init writes no per-repository files here.');
    }
    const earlyProjectConfig: FeatureConfig | null = gitRoot
      ? await readConfigIfPresent(gitRoot)
      : null;
    const userSettings = await readUserDenySettings(target.settingsPath);
    const managedSettings = await readManagedSettings();
    const uncheckedManagedPath = !managedSettings.ok && managedSettings.error.kind !== 'unsupported'
      ? managedSettings.error.path : undefined;
    const denyFilesChecked = userSettings.ok && uncheckedManagedPath === undefined;
    const partialUserDenyFlag = !denyFilesChecked && userSettings.ok &&
      (securityOverride === 'user' || securityOverride === 'none') ? securityOverride : undefined;
    const denyEffect = partialUserDenyFlag === undefined
      ? 'The deny list stays unchanged.'
      : 'Init can change the deny list only in user settings.';
    if (uncheckedManagedPath !== undefined) {
      p.log.warn(formatInitSettingsSkip(uncheckedManagedPath, [], denyEffect));
    }
    if (!userSettings.ok && userSettings.error.kind === 'invalid-settings') {
      p.log.warn(formatInitSettingsSkip(target.settingsPath, [], uncheckedManagedPath === undefined ? denyEffect : ''));
    }
    const checkedUserSettings = userSettings.ok ? userSettings.value : null;
    const uncheckedUserJson = !userSettings.ok && userSettings.error.kind === 'invalid-settings'
      ? userSettings.error.json : undefined;
    const canConfigureUserSettings = userSettings.ok || uncheckedUserJson !== undefined;
    const earlySettingsJson = checkedUserSettings?.json ?? uncheckedUserJson;
    // --reset: factory reset — treat as a fresh install for all seeding and routing decisions.
    // The REAL existingManifest / earlySettingsJson are still used below for installedAt
    // preservation, upgrade messaging, and security deny-state detection. resolveResetGatedInputs
    // discards the manifest, config, AND settings snapshot under --reset so the seed collapses to
    // registry defaults — including viewMode 'default' (an externally-set /focus in settings.json
    // must not survive a factory reset).
    // The uninstall copy keeps choices, not ownership of settings keys.
    const ownedFlags = existingManifest?.features.flags ?? null;
    const choices = installSource.choices;
    const restoredFlags = savedChoices === null ? choices?.features.pendingRestoredFlags : {
      ...savedChoices.features.pendingRestoredFlags, ...savedChoices.features.flags,
    };
    const choicesForSeed = choices === null || restoredFlags === undefined ? choices : {
      ...choices, features: { ...choices.features, flags: { ...restoredFlags, ...ownedFlags } },
    };
    const { seedManifest, seedConfig, seedSettings } = resolveResetGatedInputs(
      !!options.reset, choicesForSeed, earlyProjectConfig, earlySettingsJson ?? '',
    );
    const priorSeed = resolveInitSeed(seedManifest, seedSettings, DEVFLOW_PLUGINS, ownedFlags);
    const hudOnly = installSource.hudOnly;
    const startSeed = {
      ...priorSeed,
      features: hudOnly === null ? priorSeed.features : {
        ...priorSeed.features, hud: hudOnly.features.hud, gateLevel: storedGate.value,
      },
    };

    // Early validation: parse --compliance <list> at the boundary before any prompts (PF-parse-at-boundary).
    // options.compliance: string → --compliance <list>; false → --no-compliance; undefined → not passed
    let cliComplianceOverride: ComplianceFeatureState | undefined;
    {
      const complianceStateResult = resolveComplianceInitState(
        options.compliance,
        startSeed.features.compliance.frameworks,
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

    const consentApi = loadArchiveConsent();
    const savedArchive = consentApi.ok ? consentApi.value.readConsentSnapshot(devflowDir) : undefined;
    const priorArchive = savedArchive?.ok && savedArchive.value.kind === 'valid' ? savedArchive.value.consent : undefined;
    const archiveWasOn = priorArchive?.all === true || Object.values(priorArchive?.projects ?? {}).some(({ state }) => state === 'on');
    const askPlugins = isTTY && !options.recommended && options.plugin === undefined &&
      (customize || installSource.kind === 'new' || installSource.kind === 'rejected');
    const plugins = await askPluginQuestion({
      ask: askPlugins, seed: startSeed, hasSavedSeed: seedManifest !== null, gitRoot, override: options.plugin,
    });
    switch (plugins.kind) {
      case 'cancelled':
        p.cancel('Installation cancelled.');
        process.exit(0);
      case 'no-plugins':
        p.cancel('Installation cancelled — no plugins selected.');
        process.exit(0);
      case 'redirected':
        process.exit(0);
      case 'invalid':
        p.log.error(`Unknown plugin(s): ${plugins.invalid.join(', ')}`);
        p.log.info(`Valid plugins: ${DEVFLOW_PLUGINS.map(pl => pl.name).join(', ')}`);
        process.exit(1);
      case 'resolved':
        break;
    }

    const askInput = {
      isTTY, source: installSource.kind, recommended: options.recommended, customize, plugin: options.plugin !== undefined,
    };
    const archivePackage = archiveOverride === false ? undefined : await resolveArchivePackage();
    const archiveSource = archivePackage?.ok ? archivePackage.value : undefined;
    const archiveNeedsYes = archiveSource !== undefined && archiveWasOn && priorArchive !== undefined &&
      !sameArchiveConsentTerms(priorArchive.bundle, archiveSource.version);
    const archiveRecommendation = resolveArchiveRecommendation({
      ...askInput, reset: options.reset, override: archiveOverride, consent: savedArchive, available: archiveSource !== undefined,
    }, ARCHIVE_LESSONS_VERSION);
    if (archiveRecommendation?.kind === 'notice') showRecommendedArchiveNotice();
    const firstFullInstall = existingManifest === null || isHudOnlyManifest(existingManifest);
    const deferArchiveWarning = archiveWasOn && options.reset === true;
    if (archivePackage !== undefined && !archivePackage.ok && !deferArchiveWarning &&
        (archiveWasOn || firstFullInstall || archiveOverride === true)) {
      logSummaryLines(formatInitArchiveUnavailable(archivePackage.error, archiveWasOn));
    }
    const safeDeleteSetup = await readSafeDeleteSetup();
    const knowledgeLimit = limitHere('knowledge');
    const routingLimit = limitHere('routing');
    const memoryLimit = limitHere('memory');
    const unavailableSettings = new Set<string>([
      ...(archiveSource === undefined && archiveOverride !== false ? [INIT_SETTINGS.archive.id] : []),
      ...(knowledgeLimit !== null ? [INIT_SETTINGS.knowledge.id] : []),
      ...(routingLimit !== null ? [INIT_SETTINGS.proxy.id] : []),
      ...(memoryLimit !== null ? [INIT_SETTINGS.memory.id] : []),
      ...(safeDeleteSetup.state === null || safeDeleteSetup.state === 'unreadable' ? [INIT_SETTINGS.safeDelete.id] : []),
      ...(!denyFilesChecked ? [INIT_SETTINGS.security.id] : []),
    ]);
    const recommendedFeatures = resolveSeedFeatures(null, 'recommended');
    const recommendation = hudOnly === null ? recommendedFeatures : {
      ...recommendedFeatures, hud: hudOnly.features.hud, gateLevel: storedGate.value,
    };
    let recommendedAnswer: boolean | undefined;
    if (askPlugins && installSource.kind === 'new' && !customize) {
      const choice = await askRecommendedQuestion({
        archive: archiveRecommendation?.kind === 'question',
        hud: canConfigureUserSettings && (options.hud ?? recommendation.hud),
        knowledge: knowledgeLimit === null && (options.knowledge ?? recommendation.knowledge),
        rules: options.rules ?? recommendation.rules,
        safeDeleteFiles: !unavailableSettings.has(INIT_SETTINGS.safeDelete.id) && INIT_SETTINGS.safeDelete.recommended
          ? safeDeleteSetup.paths.filter((_, i) => safeDeleteSetup.states[i] !== 'current' && safeDeleteSetup.states[i] !== 'unreadable')
            .map(file => formatSafeDeletePath(file, homeDir))
          : undefined,
        gateLevelOverride: cliGateLevel,
        gateLevelSource: { manifest: seedManifest, reset: !!options.reset, stored: storedGate, seedLevel: recommendation.gateLevel },
        tracker: (cliTrackerOverride ?? recommendation.tracker).provider,
      });
      if (choice.kind === 'cancel') {
        p.cancel('Installation cancelled.');
        process.exit(0);
      }
      recommendedAnswer = choice.value;
    }

    const mode = { ...askInput, recommendedAnswer };
    const ask = resolveAsk(mode);
    const profile = resolveInitProfile(mode);
    const newItems = resolveNewInitItems(seedManifest, DEVFLOW_PLUGINS, { storedFeatures, unavailableSettings });
    const newSettingIds = new Set(newItems.settings.map(({ id }) => id));
    const savedMachineYes = priorArchive?.all === true && !archiveNeedsYes;
    const overridesBySetting: Partial<Record<keyof typeof INIT_SETTINGS, unknown>> = {
      archive: archiveOverride, hud: options.hud, knowledge: options.knowledge, rules: options.rules,
      proxy: options.proxy, compliance: cliComplianceOverride, tracker: cliTrackerOverride, gateLevel: cliGateLevel,
      security: securityOverride, ambient: options.ambient, memory: options.memory,
      curation: options.curation, behavior: options.behavior,
    };
    const answeredSettings = new Set<string>();
    const settingQuestions = new Set<string>();
    for (const key of Object.keys(INIT_SETTINGS) as (keyof typeof INIT_SETTINGS)[]) {
      const { id, question } = INIT_SETTINGS[key];
      const hasCliOverride = overridesBySetting[key] !== undefined;
      const available = !unavailableSettings.has(id);
      const canRunHere = available && question && !(key === 'archive' && ask === 'new' && savedMachineYes);
      const asks = shouldAsk({ ask, isNew: newSettingIds.has(id), hasCliOverride, canRunHere });
      if (asks) settingQuestions.add(id);
      if (asks || (available && hasCliOverride)) answeredSettings.add(id);
    }
    const askSetting = (key: Parameters<AskInitSetting>[0]) => settingQuestions.has(INIT_SETTINGS[key].id);
    const newFlags = installSource.kind === 'new' ? [] : newItems.flags;
    const askNewFlags = ask !== 'none' && newFlags.length > 0;
    if (ask === 'new') {
      // A renewed archive consent is a question, not a new setting.
      const repeatedArchive = priorArchive?.all === true && askSetting('archive');
      const count = settingQuestions.size + newFlags.length - Number(repeatedArchive);
      if (count > 0) p.log.info(`${count} new ${count === 1 ? 'setting' : 'settings'} since your last install`);
    }
    const featureSeed = profile === 'recommended' ? recommendation : startSeed.features;
    const offIfUnanswered = new Set(seedManifest === null ? [] : newItems.offIfUnanswered);
    const keepNewSwitchOff = (key: 'hud' | 'rules' | 'knowledge' | 'tdd' | 'curation' | 'memory') =>
      offIfUnanswered.has(INIT_SETTINGS[key].id) ? false : featureSeed[key];
    const seed = {
      ...featureSeed,
      hud: keepNewSwitchOff('hud'), rules: keepNewSwitchOff('rules'),
      knowledge: keepNewSwitchOff('knowledge'), tdd: keepNewSwitchOff('tdd'),
      curation: keepNewSwitchOff('curation'), memory: keepNewSwitchOff('memory'),
    };
    if (savedMachineYes && archiveSource !== undefined && !options.reset) answeredSettings.add(INIT_SETTINGS.archive.id);
    const archive = await askArchiveQuestion({
      source: archiveSource, current: priorArchive?.all, ask: askSetting('archive'), isTTY,
      reset: options.reset, recommended: options.recommended, recommendedAnswer,
      recommendation: archiveRecommendation, hasConsent: archiveWasOn, override: archiveOverride,
    });
    if (archivePackage !== undefined && !archivePackage.ok && deferArchiveWarning && archive.kind !== 'disable') {
      logSummaryLines(formatInitArchiveUnavailable(archivePackage.error, true));
    }
    if (archive.kind === 'cancel') {
      p.cancel('Installation cancelled.');
      process.exit(0);
    }

    const routing = resolveRoutingOverride(options.proxy, p.log.warn, routingLimit);
    if (options.memory === true && memoryLimit !== null) p.log.warn(memoryLimit);
    const { ambient: ambientEnabled, memory: memoryEnabled, curation: curationEnabled, behavior: behaviorEnabled } =
      applyCliToggles(seed, {
        ambient: options.ambient, memory: memoryLimit === null ? options.memory : false,
        curation: options.curation, behavior: options.behavior,
      });
    const knowledge = resolveKnowledgeOverride(options.knowledge, p.log.warn, knowledgeLimit);
    const displayOverrides = { hud: options.hud, knowledge };
    // tdd: a machine switch init only carries: the seed holds the prior manifest value (on when the
    // manifest has none, and under --reset), and no flag or wizard step changes it. `devflow tdd`
    // is the only command that changes the value; `init --reset` turns it back on.
    const tddEnabled = seed.tdd;
    // The tracker tool servers (D-TRACKER-SERVER-ALLOWLIST) are set by `devflow tracker --servers`
    // alone, so init carries the prior value through untouched: it stamps the installed agents
    // with it and writes it back to the manifest. Absent stays absent (the default list).
    const trackerServers = seed.tracker.servers;
    const requestedFlags = installSource.kind === 'rejected' ? resolveSeedFlags({}) : { ...startSeed.requestedFlags };
    const leaveFlagsUntouched = new Set<string>();
    let enableNewFlags: boolean | undefined;
    if (askNewFlags) {
      const answer = await askNewFlagsQuestion(newFlags);
      if (answer.kind === 'cancel') {
        p.cancel('Installation cancelled.');
        process.exit(0);
      }
      enableNewFlags = answer.value;
    }
    for (const flag of newFlags) {
      if (enableNewFlags !== true) leaveFlagsUntouched.add(flag.id);
      if (enableNewFlags !== undefined) {
        requestedFlags[flag.id] = enableNewFlags ? defaultValueOf(flag) : neutralValueOf(flag);
      }
    }
    const enabledFlags = newFlags.length === 0 ? startSeed.flags
      : seedInitFlags(seedSettings, requestedFlags, ownedFlags, leaveFlagsUntouched);

    const newCommands = seedManifest === null ? [] : newItems.commands;
    const askNewCommands = ask === 'new' && newCommands.length > 0;
    let pluginSelection = plugins.value;
    if (askNewCommands) {
      const answer = await askNewCommandsQuestion(newCommands);
      if (answer.kind === 'cancel') {
        p.cancel('Installation cancelled.');
        process.exit(0);
      }
      pluginSelection = { ...pluginSelection, selected: [...pluginSelection.selected, ...answer.value] };
    }
    const savedSwitches = seedManifest === null ? undefined : storedFeatures;
    const questionInput = {
      archive, askSetting, emitMessages: verbose && ask !== 'none', routingAvailable: routingLimit === null,
      routingCurrent: hasStoredSwitch(savedSwitches, 'proxy') ? seed.proxy : undefined,
      recommendedGateLevel: profile === 'recommended' ? INIT_SETTINGS.gateLevel.recommended : undefined,
      seed, manifest: seedManifest, reset: !!options.reset, storedGate,
      overrides: { routing, compliance: cliComplianceOverride, tracker: cliTrackerOverride, gateLevel: cliGateLevel },
    };
    const askDisplay = {
      hud: askSetting('hud'), knowledge: askSetting('knowledge'),
    };

    const display = await askDisplayQuestions(askDisplay, seed, displayOverrides, {
      hud: hasStoredSwitch(savedSwitches, 'hud') || hudOnly !== null ? seed.hud : undefined,
      knowledge: hasStoredSwitch(savedSwitches, 'knowledge') ? seed.knowledge : undefined,
    });
    if (display.kind === 'cancelled') {
      p.cancel('Installation cancelled.');
      process.exit(0);
    }

    const rules = await askRulesQuestion(
      askSetting('rules'), seed.rules, options.rules,
      hasStoredSwitch(savedSwitches, 'rules') ? seed.rules : undefined,
    );
    if (rules.kind === 'cancelled') {
      p.cancel('Installation cancelled.');
      process.exit(0);
    }

    const questions = await askInitQuestions(questionInput);
    if (questions.kind === 'cancelled') {
      p.cancel('Installation cancelled.');
      process.exit(0);
    }

    if (verbose && ask === 'all' && canConfigureUserSettings) {
      const activeCount = countActiveFlags(enabledFlags);
      p.log.info(`Flags: ${activeCount} active — customize any time with 'devflow flags'`);
    }

    const safeDelete = await askSafeDeleteQuestion({
      ...safeDeleteSetup, homeDir,
      ask: askSetting('safeDelete'),
      newInstall: installSource.kind === 'new',
      installByDefault: installSource.kind === 'new' && profile === 'recommended' && INIT_SETTINGS.safeDelete.recommended,
    });
    if (safeDelete.kind === 'cancelled') {
      p.cancel('Installation cancelled.');
      process.exit(0);
    }
    const answers: InitAnswers = {
      ...questions.answers, ...display.value, rules: rules.value, safeDelete: safeDelete.value, plugins: pluginSelection,
    };

    if (!canConfigureUserSettings) {
      const skipped = [
        'Devflow hooks',
        ...(ambientEnabled ? [INIT_SETTINGS.ambient.label] : []),
        ...(memoryEnabled ? [INIT_SETTINGS.memory.label] : []),
        ...(answers.hud ? [INIT_SETTINGS.hud.label] : []),
        ...(answers.routing.enabled ? [INIT_SETTINGS.proxy.label] : []),
        ...(readViewMode(enabledFlags) !== 'default' ? ['View mode'] : []),
        ...(countActiveFlags(enabledFlags) > 0 ? ['Claude Code flags'] : []),
      ];
      p.log.warn(formatInitSettingsSkip(target.settingsPath, skipped, uncheckedManagedPath === undefined ? denyEffect : ''));
    }

    const managedFile = managedSettings.ok ? managedSettings.value : null;
    const managedDeny = managedFile?.kind === 'present' ? managedFile.settings.permissions?.deny ?? [] : [];
    const userDenyDetected = hasDevflowDenyEntries(checkedUserSettings?.entries ?? []);
    const managedDenyDetected = hasDevflowDenyEntries(managedDeny);
    let disk: DenyPlacement = userDenyDetected ? 'user' : 'none';
    if (managedDenyDetected) disk = userDenyDetected ? 'both' : 'managed';
    const savedDeny = seedManifest?.features.security;
    let denyAnswer: SecurityMode | undefined;
    if (askSetting('security')) {
      const choice = await askDenyListQuestion(disk, savedDeny, managedFile !== null);
      if (choice.kind === 'cancel') {
        p.cancel('Installation cancelled.');
        process.exit(0);
      }
      // The default for both files is managed settings. Keep both if the person accepts it.
      if (!(choice.value === 'managed' && (disk === 'managed' || disk === 'both'))) denyAnswer = choice.value;
    }

    // Windows has no managed settings. User settings take a managed choice there.
    const managedLimit = limitHere('managed');
    const moveToUser = managedLimit !== null && (securityOverride ?? denyAnswer ?? savedDeny) === 'managed';
    if (moveToUser) p.log.warn(managedLimit);
    const denyFlag = moveToUser ? 'user' : securityOverride;
    const deferNewDeny = seedManifest !== null && newSettingIds.has(INIT_SETTINGS.security.id) &&
      !answeredSettings.has(INIT_SETTINGS.security.id) && !Object.hasOwn(storedFeatures ?? {}, 'security');
    const denyAction = denyFilesChecked || partialUserDenyFlag !== undefined
      ? resolveSecurityAction({
        flag: denyFilesChecked ? denyFlag : partialUserDenyFlag, answer: denyAnswer, saved: savedDeny, disk,
        userFile: checkedUserSettings !== null,
        start: deferNewDeny ? 'none' : INIT_SETTINGS.security[profile],
        uninstallCopy: savedChoices !== null,
      })
      : { target: 'none', action: 'keep', notice: undefined } as const;
    let securityMode = denyAction.target;
    let writeManaged = false;
    let removeManaged = false;
    let fallbackToUser = false;
    const canAskForPassword = isTTY && !options.recommended && managedFile !== null;
    if (denyAction.action === 'merge' && securityMode === 'managed') {
      if (canAskForPassword) {
        const answer = await askManagedDenyChange(managedFile.path, disk, true);
        if (answer.kind === 'cancel') {
          p.cancel('Installation cancelled.');
          process.exit(0);
        }
        writeManaged = answer.value;
      }
      fallbackToUser = !writeManaged;
    } else if (managedDenyDetected && denyAction.action !== 'keep' && canAskForPassword) {
      const answer = await askManagedDenyChange(managedFile.path, disk, false);
      if (answer.kind === 'cancel') {
        p.cancel('Installation cancelled.');
        process.exit(0);
      }
      removeManaged = answer.value;
    }

    // ╭──────────────────────────────────────────────────────────╮
    // │  All prompts collected — installation begins             │
    // ╰──────────────────────────────────────────────────────────╯

    if (!await checkInitUpdateLock(devflowDir)) {
      p.log.info('Installation failed');
      return;
    }

    const stoppedArchive = answers.archive.kind === 'disable' ? saveInitArchiveOff(devflowDir) : undefined;
    if (archivePackage !== undefined && !archivePackage.ok && answers.archive.kind === 'disable' && existingManifest === null) {
      logSummaryLines(formatInitArchiveUnavailable(archivePackage.error, false));
    }

    const upgrade = existingManifest ? detectUpgrade(version, existingManifest.version) : null;
    const downgradeWarning = upgrade === null ? null : formatDowngradeWarning(upgrade, version);
    if (downgradeWarning !== null) p.log.warn(downgradeWarning);

    if (!isTTY && installSource.kind === 'new') {
      const values = profile === 'recommended' ? 'Recommended settings' : 'default settings';
      p.log.info(`No terminal: Devflow asks nothing and uses the ${values}.`);
    }
    const s = verbose && isTTY && process.stdout.isTTY ? p.spinner() : {
      start(_message: string) {},
      message(_message: string) {},
      stop(message?: string, code?: number) {
        if (!message) return;
        if (code) p.log.error(message);
        else p.log.info(message);
      },
    };
    s.start('Installing');
    if (upgrade?.isUpgrade) {
      s.message(`Upgrading from v${upgrade.previousVersion} to v${version}`);
    } else if (upgrade?.isSameVersion) {
      s.message('Reinstalling same version');
    }

    // Validate target directory
    s.message('Validating target directory');

    try {
      await fs.access(claudeDir);
    } catch {
      s.stop('Installation failed', 1);
      p.log.error(`Claude Code not detected at ${claudeDir}`);
      p.log.info('Install from: https://claude.ai/download');
      process.exit(1);
    }

    // Resolve plugins and deduplication maps
    s.message('Installing components');
    const rootDir = getPackageRoot();

    const pluginsToInstall = resolvePluginsToInstall(answers.plugins.selected, ambientEnabled, DEVFLOW_PLUGINS);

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
    const rulesMap = answers.rules ? buildRulesMap(pluginsToInstall) : new Map<string, string>();

    // The one backup session of this run, made before any change. The install and the converge
    // after it share it, so the run makes at most one backup folder. When the shipped set cannot
    // be built, init changes nothing.
    const openedBackups = await openBackupSession({ claudeDir, devflowDir });
    if (!openedBackups.ok) {
      s.stop('Installation failed', 1);
      p.log.error(openedBackups.message);
      process.exit(1);
    }
    const backups = openedBackups.session;
    backupReport.begin(backups);

    // Outside a repository, init changes no project (D-INIT-NOT-HOME).
    const discoveredProjects = gitRoot === null ? [] : await discoverRepoRoots(claudeDir, homeDir);
    // The SETTLED switches, after the flag, the prompt and the seed have all had their say
    // (D-LEARNING-VARIANT-INSTALL), never a raw seed or a repository's narrowing: built once here
    // and passed whole to the shadow check, the install, the converge and the install record, so the
    // files installed and the manifest written at the end of init cannot disagree about them.
    const switches = machineSwitches({
      curation: curationEnabled,
      compliance: { enabled: answers.compliance.enabled },
      tdd: tddEnabled,
      design: seed.design,
    });
    const shadowRead = await checkSkillShadowReads({
      claudeDir, devflowDir, skillsMap, switches, isPartialInstall: !!options.plugin, backups,
    });
    if (!shadowRead.ok) {
      s.stop('Installation failed', 1);
      const file = escapeName(shadowRead.path);
      if (shadowRead.kind === 'inspection') {
        p.log.error(`Could not inspect ${file} (${escapeName(shadowRead.code)}).`);
      } else {
        if (shadowRead.kind === 'install-target') {
          p.log.error(`The shadow of skill "${shadowRead.skill}" uses a file this install changes (${file}).`);
        } else {
          p.log.error(`Could not read shadow of skill "${shadowRead.skill}": ${file} (${escapeName(shadowRead.code)}).`);
        }
        p.log.info(`Repair the shadow or run: npx devflow-kit skills unshadow ${shadowRead.skill}`);
      }
      process.exit(1);
    }

    let noInstallRecord = existingManifest?.plugins.length === 0;
    if (existingManifest === null) {
      const manifestPath = path.join(devflowDir, 'manifest.json');
      try {
        await fs.lstat(manifestPath);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? 'unknown error';
        if (code !== 'ENOENT') {
          s.stop('Installation failed', 1);
          p.log.error(`Could not inspect ${escapeName(manifestPath)} (${escapeName(code)}).`);
          process.exit(1);
        }
        noInstallRecord = true;
      }
    }
    if (noInstallRecord) {
      const packaged = await loadPackagedHashes(rootDir);
      if (!packaged.ok) {
        s.stop('Installation failed', 1);
        p.log.error(`Could not read the devflow package: ${escapeName(packaged.path)} (${escapeName(packaged.code)}).`);
        process.exit(1);
      }
      const files = backups.listedFiles().filter(file => !shadowRead.skillsRefused || !file.startsWith('skills/'));
      const saved = await saveChangedFiles({ claudeDir, files, hashes: packaged.hashes, save: backups.copyChanged });
      if (!saved.ok) {
        s.stop('Installation failed', 1);
        const backupLocation = saved.source === undefined ? escapeName(saved.path)
          : `${escapeName(saved.source)} to ${escapeName(saved.path)}`;
        p.log.error(`Could not back up ${backupLocation} (${escapeName(saved.code)}).`);
        backupReport.print();
        process.exit(1);
      }
    }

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
        spinner: { ...s, stop: (message, code) => { if (verbose || code) s.stop(message, code); } },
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
      s.stop('Installation failed', 1);
      p.log.error(`${error}`);
      p.log.info(INCOMPLETE_INSTALL_HELP);
      // A file the install moved aside before it failed is named now: nothing runs after the exit.
      backupReport.print();
      process.exit(1);
    }

    let archiveSucceeded = answers.archive.kind === 'keep';
    if (answers.archive.kind === 'keep' && archiveSource !== undefined) {
      archiveSucceeded = await refreshArchiveBundle(devflowDir, msg => installWarnings.push(msg), archiveSource);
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
      frameworks: answers.compliance.frameworks,
      rulesEnabled: answers.rules,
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
    if (!answers.compliance.enabled && (variantConverge.compliance.removedPreexisting || hadComplianceRule)) {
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
        manifest: { features: { behavior: behaviorEnabled, rules: answers.rules } },
        warn: (msg) => p.log.warn(msg),
      });
    } catch (err) {
      p.log.warn(
        `Behavior rule convergence failed — install succeeded but the behavior rule may be stale: ` +
        `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (behaviorEnabled && !answers.rules) {
      p.log.info('Behavior rule is on but rules are disabled, so it is not installed — run `devflow rules --enable`.');
    }

    // Stale skill folders from previous installations move whole to the backup folder and are named,
    // but a bare folder moves only when its SKILL.md is a copy that a release of devflow installed.
    // A bare folder that the check cannot judge stays where it is, and is named here.
    s.message('Cleaning up');
    const legacySkills = await sweepLegacySkillFolders({ claudeDir, backups, legacySkills: LEGACY_SKILL_NAMES });
    logInitDetails(formatKeptLegacySkills(legacySkills.kept), showDetails);

    const rulesFolder = path.join(claudeDir, 'rules', 'devflow');
    let rulesSucceeded = !installReport.refusedFolders.some(file =>
      file === rulesFolder || file.startsWith(rulesFolder + path.sep),
    );
    if (!answers.rules) {
      const removal = await removeRulesFolder(rulesFolder, backups);
      rulesSucceeded = removal !== 'refused' && removal !== 'kept';
      if (removal === 'refused') p.log.warn(rulesFolderRefusedMessage(rulesFolder));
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

    // Do not create settings over a file that init could not read or parse.
    const installedSettings = canConfigureUserSettings
      ? await installSettings(claudeDir, rootDir, devflowDir, verbose) : null;
    if (process.platform === 'win32' && installedSettings?.ok !== true) {
      s.stop('Installation failed');
      p.log.error('Could not configure settings.json. Check the file and run devflow init again.');
      process.exitCode = 1;
      return;
    }
    if (installedSettings?.ok === false && !verbose) p.log.warn('Could not install Devflow hooks in settings.json.');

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
    let projectConfigSucceeded = true;
    if (gitRoot) {
      const configWrite = await writeManagedConfig(gitRoot, {
        // reviewPublication has no prompt, so it is carried over from the
        // reset-gated snapshot rather than re-read from disk: seedConfig is null
        // under --reset, which is what collapses the field back to 'auto' with
        // every other feature (read the post-gate binding, not the file).
        reviewPublication: seedConfig?.reviewPublication ?? DEFAULT_CONFIG.reviewPublication,
      });
      projectConfigSucceeded = configWrite.ok;
      if (!configWrite.ok) p.log.warn(formatManagedConfigWriteError(configWrite.error));
    }

    // Configure HUD
    const existingHud = loadHudConfig();
    saveHudConfig({ ...existingHud, enabled: answers.hud });

    // Deterministically ensure .devflow/ is gitignored at the repo root — independent
    // of every feature toggle. The always-on ensure-root-gitignore
    // hook covers projects that never re-run init; this covers the init-time path so a
    // fresh install never tracks .devflow/. Decoupled from memory.
    const gitignore = gitRoot === null ? 'unchanged' : await ensureDevflowGitignore(gitRoot, verbose);

    // Safe-delete execution (decision was captured during prompt phase)
    let safeDeleteChanges: (ProfileChange | ProfileRemoval)[] = [];
    if (answers.safeDelete === 'remove') {
      safeDeleteChanges = await removeSafeDelete(safeDeleteSetup.paths);
    } else if (answers.safeDelete !== 'skip') {
      safeDeleteChanges = await setUpSafeDelete(safeDeleteSetup.files, safeDeleteSetup.info.command, answers.safeDelete);
    }
    const finalSafeDeleteStates = safeDeleteChanges.length === 0
      ? safeDeleteSetup.states
      : await Promise.all(safeDeleteSetup.files.map(({ profilePath, shell }) => readSafeDeleteState(profilePath, shell)));
    const partialSafeDelete = hasPartialSafeDelete(finalSafeDeleteStates);
    const safeDeleteLines = formatSafeDeleteStatus({
      interactive: isTTY,
      homeDir,
      changes: safeDeleteChanges,
      states: finalSafeDeleteStates,
      showCurrent: showDetails,
      partial: partialSafeDelete,
      available: safeDeleteSetup.available,
      profilePaths: safeDeleteSetup.paths,
      info: safeDeleteSetup.info,
    });
    const nameSafeDeleteOff = savedChoices !== null || (installSource.kind === 'new' && !isTTY && profile === 'start');
    if (nameSafeDeleteOff && safeDeleteSetup.state === 'missing' && answers.safeDelete === 'skip') {
      safeDeleteLines.push({ level: 'info', message: `Safe-delete: off. To turn it on: ${INIT_SETTINGS.safeDelete.command}` });
    }

    let securitySucceeded = true;
    let managedStays = managedDenyDetected;
    let denyListChanged = false;
    const stopWindowsInstall = (reason: string) => {
      s.stop('Installation failed');
      p.log.error(reason);
      logSummaryLines(safeDeleteLines);
      p.log.info(INCOMPLETE_INSTALL_HELP);
      process.exitCode = 1;
    };
    if (denyAction.action === 'merge') {
      const templateDeny = await loadTemplateDenyEntries(rootDir);
      if (process.platform === 'win32' && templateDeny.length === 0) {
        stopWindowsInstall('Could not read the settings template or it is empty.');
        return;
      }
      try {
        if (templateDeny.length === 0) throw new Error('Could not load the deny list.');
        assertHistoricalDenySuperset(templateDeny);
        if (writeManaged) {
          s.stop('Write managed settings');
          const written = await installManagedSettings(rootDir, verbose);
          s.start('Finalizing installation...');
          if (written) {
            managedStays = true;
            denyListChanged = !managedDenyDetected || userDenyDetected;
            await stripUserSecurityDenyList(target.settingsPath);
          } else {
            fallbackToUser = true;
            securitySucceeded = false;
          }
        }
        if (securityMode === 'user' || fallbackToUser) {
          const { added } = await applyUserSecurityDenyList(target.settingsPath, templateDeny);
          securityMode = 'user';
          denyListChanged = added > 0;
          if (fallbackToUser) p.log.info('The deny list is in your user settings.');
          if (userDenyDetected && added > 0) p.log.info(`Added ${added} missing entries.`);
        }
      } catch (error) {
        if (process.platform === 'win32') {
          stopWindowsInstall(`Could not update settings: ${fileFailureDetails(target.settingsPath, error)}`);
          return;
        }
        securitySucceeded = false;
        securityMode = userDenyDetected ? 'user' : 'none';
        // Managed settings have the list now, but user settings still hold a copy.
        if (writeManaged && managedStays) process.exitCode = 1;
        p.log.warn(`Could not update the deny list: ${error instanceof Error ? error.message : error}`);
      }
    }

    const removeWithoutPassword = !canAskForPassword && managedDenyDetected && denyAction.action === 'strip';
    if ((removeManaged || removeWithoutPassword) && securitySucceeded) {
      s.stop('Change managed settings');
      const outcome = await removeManagedDenyList(rootDir, verbose, managedFile?.path, removeManaged ? 'approved' : false);
      managedStays = outcome.kind === 'failed' || outcome.kind === 'unreadable';
      denyListChanged ||= managedDenyDetected && !managedStays;
      if (managedStays && !removeWithoutPassword) p.log.warn(describeManagedDenyRemoval(outcome).text);
      s.start('Finalizing installation...');
    }
    if (managedStays && !writeManaged && denyAction.action !== 'keep') {
      securityMode = 'managed';
      securitySucceeded = false;
      const remedy = removeWithoutPassword
        ? ' If admin access is required, run `npx devflow-kit init --security none` in a terminal.'
        : '';
      p.log.warn(`The deny list stays in managed settings.${remedy}`);
    } else if (denyAction.action === 'strip') {
      try {
        // Another program can add entries after the first check, so the removal itself gives the answer.
        const stripped = await stripUserSecurityDenyList(target.settingsPath);
        denyListChanged ||= stripped !== null && stripped.removed.length > 0;
      } catch (error) {
        if (process.platform === 'win32') {
          stopWindowsInstall(`Could not update settings: ${fileFailureDetails(target.settingsPath, error)}`);
          return;
        }
        securitySucceeded = false;
        securityMode = userDenyDetected ? 'user' : 'none';
        process.exitCode = 1;
        p.log.warn(`Could not remove the deny list: ${error instanceof Error ? error.message : error}`);
      }
    }
    if (managedStays && writeManaged) securityMode = 'managed';
    if (denyAction.action === 'keep' && denyAction.target === 'managed' && disk === 'managed') {
      const template = await loadTemplateDenyEntries(rootDir);
      const entries = new Set(managedDeny);
      if (template.some(entry => !entries.has(entry))) {
        p.log.info('To add missing entries: npx devflow-kit security --enable --managed');
      }
    }

    let archiveLines: SummaryLine[] = [];
    // The project settings are in place. Enable now, or clean up after the saved off.
    if (answers.archive.kind === 'enable') {
      const ctx = loadArchiveContext(devflowDir, process.cwd());
      if (ctx === undefined) p.log.warn('Archive scripts are not available.');
      const result = ctx === undefined ? undefined : await enableArchive(ctx, {
        source: answers.archive.source, machineOnly: homeRootedRepo, expectedConsent: answers.archive.expectedConsent,
      });
      archiveSucceeded = result?.status === 0;
      const latest = consentApi.ok ? consentApi.value.readConsent(devflowDir) : undefined;
      const consent = latest?.ok && latest.value.kind === 'valid' ? latest.value.consent : undefined;
      if (latest?.ok !== true) {
        archiveLines = formatInitArchiveOutcome('unchecked');
      } else if (consent?.all === true) {
        let outcome: Parameters<typeof formatInitArchiveOutcome>[0] = 'on';
        if (result?.kind === 'ready') outcome = 'ready';
        else if (result?.kind === 'not-ready' && !result.turnedOff) outcome = gitRoot === null ? 'no-project' : 'not-ready';
        archiveLines = formatInitArchiveOutcome(outcome);
      } else if (consent !== undefined && Object.values(consent.projects).some(({ state }) => state === 'on')) {
        archiveLines = formatInitArchiveOutcome('projects-only');
      } else if (result?.kind !== 'not-ready' || !result.turnedOff) {
        archiveLines = formatInitArchiveOutcome('off');
      }
    } else if (answers.archive.kind === 'disable') {
      archiveSucceeded = stoppedArchive !== undefined && cleanDisabledArchiveProjects(stoppedArchive, {}) === 0;
    } else if (answers.archive.kind === 'keep' && !archiveWasOn && (installSource.kind === 'new' || savedChoices !== null)) {
      archiveLines = formatInitArchiveOutcome('off');
    }

    const { settingsPath } = target;
    const priorReadable = existingManifest !== null;
    const coreFeatures = {
      ambient: ambientEnabled,
      memory: memoryEnabled,
      hud: answers.hud,
      knowledge: answers.knowledge,
      curation: curationEnabled,
      rules: answers.rules,
    };
    const additionalFeatures = {
      behavior: behaviorEnabled,
      tdd: tddEnabled,
      design: switches.design,
      compliance: { enabled: answers.compliance.enabled, frameworks: normalizeFrameworks(answers.compliance.frameworks) },
    };
    const manifestState: InitManifestState = {
      intended: { ...coreFeatures, ...additionalFeatures, proxy: answers.routing.enabled },
      persisted: false,
      cleanup: null,
    };

    // Keep the saved flag, settings and agent reapply under the same lock as enable and disable.
    let proxyEnabled = answers.routing.enabled;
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
      const liveManifest = await readManifest(devflowDir, { heal: false });
      // A HUD-only record has no saved choices for the other features.
      const currentManifest = liveManifest !== null && !isHudOnlyManifest(liveManifest)
        ? liveManifest : savedChoices ?? liveManifest;
      const routingRequested = answers.routing.choice ?? (!options.reset && currentManifest?.features.proxy === true &&
        prior.ok && (prior.value.enabled || currentManifest.features.proxyPending === true || !(await proxyJsonExists(devflowDir))));
      const proxyPending = !canConfigureUserSettings && routingRequested;
      proxyEnabled = canConfigureUserSettings && routingRequested;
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
      if ((canConfigureUserSettings || answers.routing.choice === false) && !proxyEnabled && prior.ok && prior.value.enabled) {
        if (!handle.stillHeld()) return null;
        const disableResult = await writeProxyState(devflowDir, buildProxyState({ ...prior.value, enabled: false, nodePath: null, cliPath: null }));
        if (!disableResult.ok) p.log.warn(`Could not persist proxy disabled state: ${disableResult.error}.`);
      }

      // The saved mapping can only restore a routed model after the proxy outcome is final.
      if (!handle.stillHeld()) return null;
      const agentMappingLinks = await reapplyAgentMappingForInit({
        proxyEnabled, claudeDir, devflowDir, verbose, curateFailed: variantConverge.curateAgent === 'failed',
      }, handle);

      let installedTmpdir = existingManifest?.windowsTmpdir;
      // Keep the prior ownership record until the settings pass succeeds.
      let recordedFlags = ownedFlags ?? {};
      let reportedFlagKeys: readonly string[] = [];
      let settingsSucceeded = false;
      let hudConfigured: boolean | null = null;
      // Configure ambient hook, memory hooks, and HUD statusLine in a single read-modify-write pass.
      if (canConfigureUserSettings) try {
        let content = await readSettingsFile(settingsPath);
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
        content = answers.hud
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

        // Check ownership on the latest settings, in the same pass that writes them.
        const flagWrite = convergeFlagsIntoSettings(content, requestedFlags, {
          mode: options.reset ? 'reset' : 'init', ownedRecord: ownedFlags, leaveUntouched: leaveFlagsUntouched,
        });
        content = flagWrite.settings;

        // Proxy hooks (SessionStart + UserPromptSubmit) — strip-then-add, idempotent.
        let nextTmpdir = installedTmpdir;
        {
          const parsedSettings = JSON.parse(content) as Settings;
          const env = isJsonObject(parsedSettings.env) ? parsedSettings.env : undefined;
          /** D-CODE-MODE-INIT-WARN: Use the converged flags and the proxy state after preflight. */
          const warnings = initCodeModeWarnings({ proxyEnabled, record: flagWrite.record, env });
          for (const warning of warnings) p.log.warn(warning);

          removeProxyHooks(parsedSettings);
          if (proxyEnabled) addProxyHooks(parsedSettings, devflowDir);
          const temp = path.sep === path.win32.sep ? configureWindowsTmpdir(parsedSettings, installedTmpdir) : undefined;
          if (temp?.message) p.log.info(temp.message);
          if (temp) nextTmpdir = temp.installed;
          content = JSON.stringify(temp?.settings ?? parsedSettings, null, 2) + '\n';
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
          }
        }
        hudConfigured = hasHudStatusLine(content);
        if (answers.hud && !hudConfigured) {
          p.log.info('Init kept your status line. To replace it: npx devflow-kit hud --enable');
        } else if (verbose && content !== original) {
          p.log.info(`HUD ${hudConfigured ? 'enabled' : 'disabled'}`);
        }
        installedTmpdir = nextTmpdir;
        recordedFlags = flagWrite.record;
        reportedFlagKeys = flagWrite.reportedKeys;
        settingsSucceeded = true;
      } catch (err) {
        p.log.warn(
          `Could not configure settings.json: ${fileFailureDetails(settingsPath, err)}. ` +
          'New flag choices were not recorded. Run devflow init again to retry.',
        );
      }
      if (!settingsSucceeded && answers.routing.choice === false && await proxyJsonExists(devflowDir)) {
        p.log.warn('External model routing hooks and environment settings can stay in settings.json. Fix the file, then run `npx devflow-kit init --no-proxy`.');
      }
      if (!handle.stillHeld()) return null;
      // Write installation manifest for upgrade tracking (non-fatal — install already succeeded)
      const now = new Date().toISOString();
      const installRecord = installRecordFor(variantConverge.converged, switches);
      const priorSettings = options.reset ? undefined : currentManifest?.knownSettings;
      const knownSettings = { ...newItems.knownSettings, ...priorSettings };
      const priorDenyKnown = currentManifest?.knownSettings?.security;
      if (!denyFilesChecked && priorDenyKnown !== undefined) knownSettings.security = priorDenyKnown;
      const describedSettings = new Set<string>([INIT_SETTINGS.tdd.id, INIT_SETTINGS.design.id]);
      const completedSettings = newItems.settings.filter(({ id }) => {
        if (options.plugin !== undefined) return false;
        const covered = installSource.kind === 'new' || answeredSettings.has(id) ||
          (seedManifest !== null && (id === INIT_SETTINGS.tdd.id || id === INIT_SETTINGS.design.id));
        if (!covered) return false;
        if (id === INIT_SETTINGS.archive.id) return archiveSucceeded && (!archiveNeedsYes || answers.archive.kind === 'enable');
        if (id === INIT_SETTINGS.proxy.id) return settingsSucceeded && proxyEnabled === answers.routing.enabled;
        if (id === INIT_SETTINGS.hud.id || id === INIT_SETTINGS.attribution.id ||
            id === INIT_SETTINGS.ambient.id || id === INIT_SETTINGS.memory.id) return settingsSucceeded;
        if (id === INIT_SETTINGS.rules.id) return rulesSucceeded;
        if (id === INIT_SETTINGS.security.id) return securitySucceeded;
        if (id === INIT_SETTINGS.safeDelete.id) return safeDeleteChanges.every(change => change.kind !== 'failed');
        if (id === INIT_SETTINGS.tdd.id || id === INIT_SETTINGS.design.id || id === INIT_SETTINGS.compliance.id) {
          return variantConverge.converged;
        }
        return true;
      });
      for (const { id, since } of completedSettings) knownSettings[id] = since;
      const knownRows = Object.entries(knownSettings);
      const registryIds = new Set<string>(Object.values(INIT_SETTINGS).map(({ id }) => id));
      const boundedSettings = knownRows.length <= MAX_KNOWN_SETTINGS ? knownSettings : Object.fromEntries([
        ...knownRows.filter(([id]) => registryIds.has(id)),
        ...knownRows.filter(([id]) => !registryIds.has(id)),
      ].slice(0, MAX_KNOWN_SETTINGS));
      const commandRecord = resolveInitCommandRecord({
        registry: DEVFLOW_PLUGINS, installed: effectivePluginNames, pending: newCommands,
        prior: options.reset ? [] : currentManifest?.knownPlugins ?? seedManifest?.plugins ?? [],
        asked: ask !== 'none', partial: options.plugin !== undefined && seedManifest !== null,
      });
      // If a write failed, the old hooks and status line still apply. An unreadable
      // file takes the separate retry path and keeps the requested choices.
      // The memory hooks read the manifest, so a choice to turn memory off always applies.
      const unchangedHooks = canConfigureUserSettings && !settingsSucceeded && liveManifest !== null
        ? { ambient: liveManifest.features.ambient, memory: liveManifest.features.memory && memoryEnabled, hud: liveManifest.features.hud }
        : {};
      const manifestData = {
        version,
        // Resolved above, before the install, because the skills install set is
        // derived from it — one binding, so the manifest can never record a
        // selection other than the one the assets were installed for.
        plugins: effectivePluginNames,
        scope: 'user' as const,
        knownPlugins: commandRecord.known,
        knownSettings: options.plugin !== undefined && seedManifest === null ? priorSettings : boundedSettings,
        features: {
          ...coreFeatures,
          ...unchangedHooks,
          // FlagsRecord written directly — key-presence encodes "known".
          // view-mode is encoded as flags['view-mode'] (the resolved final value).
          flags: recordedFlags,
          ...(!settingsSucceeded && restoredFlags !== undefined && Object.keys(restoredFlags).length > 0
            ? { pendingRestoredFlags: restoredFlags } : {}),
          security: denyFilesChecked ? securityMode : currentManifest?.features.security,
          // Keep the choice if settings blocked the run. A failed preflight still forces it off.
          proxy: proxyEnabled || proxyPending,
          ...(proxyPending ? { proxyPending: true as const } : {}),
          ...additionalFeatures,
          // Resolved tracker selection. Already a validated TrackerProvider — it came
          // through parseTrackerId (CLI), the typed wizard select, or the seed, which
          // itself came through normalizeTrackerFeature on read.
          tracker: { provider: answers.tracker, ...(trackerServers !== undefined ? { servers: trackerServers } : {}) },
          // The machine gate level: --gate-level, the wizard answer, or the prior value raw
          // (see the gate level decision in init-questions.ts).
          ...(answers.gateLevel.level !== undefined ? { gateLevel: answers.gateLevel.level } : {}),
        },
        installedAt: existingManifest?.installedAt ?? now,
        updatedAt: now,
        ...(installedTmpdir !== undefined ? { windowsTmpdir: installedTmpdir } : {}),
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
          existingManifest?.features.tracker.provider === answers.tracker,
        io: buildTrackerLifecycleIO(),
        captureIO: {
          readFile: canConfigureUserSettings ? readSettingsFile : () => Promise.reject(new Error('Cannot read settings.json')),
          writeSettings: writeTargetSettings,
        },
      }, manifestState);
      if (trackerLifecycle === null || !handle.stillHeld()) return null;
      if (options.reset || trackerLifecycle.manifestWritten) {
        const line = formatFlagSettingsLine(reportedFlagKeys, !!options.reset);
        if (line !== null) p.log.info(line);
      }
      if (seedManifest !== null) {
        for (const setting of newItems.settings) {
          if (setting.id === INIT_SETTINGS.safeDelete.id && partialSafeDelete) continue;
          if (setting.question && !answeredSettings.has(setting.id) &&
              (setting.id !== INIT_SETTINGS.archive.id || answers.archive.kind !== 'unavailable')) {
            p.log.info(formatNewSettingLine(setting, offIfUnanswered.has(setting.id)));
          }
        }
        if (trackerLifecycle.manifestWritten) {
          for (const setting of completedSettings.filter(({ id }) => describedSettings.has(id))) {
            p.log.info(formatNewSettingLine(setting, offIfUnanswered.has(setting.id) ||
              (setting.id === INIT_SETTINGS.design.id && !switches.design)));
          }
        }
        for (const command of commandRecord.pending) p.log.info(formatNewCommandLine(command));
      }
      if (enableNewFlags === undefined) {
        for (const flag of newFlags) p.log.info(formatNewFlagLine(flag));
      }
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
        settingsSucceeded,
        hudConfigured,
      };
    });
    const settlement = await settleManifestStep({
      lock: proxyUpdate,
      state: manifestState,
      priorReadable,
      prior: existingManifest?.features ?? null,
      settingsPath,
      gitRoot,
      memoryEnabled: manifestState.intended.memory,
      keepMemoryQueue: memoryLimit !== null && options.memory !== false,
      curationEnabled,
      curationMove,
    }, {
      stopSpinner: () => { if (!waitedForProxyUpdate) s.stop(''); },
      warn: p.log.warn,
      error: p.log.error,
      setExitCode: code => { process.exitCode = code; },
      readSettings: readSettingsFile,
      lookupDrainLedgerRoot,
      drain: defaultQueueDrainIO,
    });
    if (settlement.kind === 'stop') {
      logSummaryLines(safeDeleteLines);
      logSummaryLines(archiveLines);
      return;
    }
    const { agentMappingLinks, unapplied, trackerLifecycle, installRecord, savedFeatures, settingsSucceeded, hudConfigured } = settlement.value;
    if (process.platform === 'win32' && (!settingsSucceeded || !manifestState.persisted)) {
      if (!waitedForProxyUpdate) s.stop('Installation failed');
      logSummaryLines(safeDeleteLines);
      logSummaryLines(archiveLines);
      p.log.info(INCOMPLETE_INSTALL_HELP);
      process.exitCode = 1;
      return;
    }

    if (verbose) {
      if (waitedForProxyUpdate) p.log.success('Installation complete');
      else s.stop('Installation complete');
    }

    // @D-RELAY-COLD-SWAP The lock is free now. Start the refresh only when an old relay is due for a swap,
    // or when an agent still waits for its saved model: the refresh checks the sign-in, which init does not.
    await launchRefreshAfterInit(proxyEnabled, devflowDir, claudeDir, p.log.warn, undefined, undefined, undefined, (unapplied?.apply.length ?? 0) > 0);

    const windows = process.platform === 'win32';
    let jqFound = false;
    if (windows) {
      jqFound = await hasJqOnWindows(process.env.PATH ?? '');
    } else {
      try {
        execSync('command -v jq', { stdio: 'ignore' });
        jqFound = true;
      } catch { /* jq is optional. */ }
    }
    if (!jqFound) {
      p.log.warn('jq not found — some hook features will have reduced functionality');
      p.log.info(`Install: ${color.cyan(windows ? 'winget install jqlang.jq' : 'brew install jq')}`);
    }

    // === Summary ===

    // Shadow override reporting
    const totalShadowed = installReport.shadowedSkills.length + installReport.shadowedRules.length;
    if (showDetails && totalShadowed > 0) {
      const parts: string[] = [
        ...installReport.shadowedSkills.map(s => `skill:${escapeName(s)}`),
        ...installReport.shadowedRules.map(r => `rule:${escapeName(r)}`),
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
    logInitDetails(formatOverlaySummary(installReport), verbose);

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
    logSummaryLines(formatSkillScopeSummary({
      removedSkills: installReport.removedSkills, dormantShadows: showDetails ? installReport.dormantShadows : [],
    }, pluginListUnchanged));

    for (const warning of installWarnings) p.log.warn(warning);
    for (const line of curationMove.lines) p.log.warn(describeMoveText(line));
    if (curationMove.notice !== null) p.log.info(curationMove.notice);

    const selectedCommands = new Set(effectivePlugins.flatMap(plugin => plugin.commands));
    const installedCommands = await installedInitCommands(claudeDir, WORKFLOW_ORDER.filter(cmd => selectedCommands.has(cmd)));
    if (verbose && installedCommands.length > 0) {
      p.note(installedCommands.map(cmd => color.cyan(`/devflow:${cmd.slice(1)}`)).join('\n'), 'Available commands');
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
      else if (showDetails) p.log.info(msg.text);
    }

    // The notice follows a saved change to the non-posting build. A person who had an
    // install must see that posts stop. On a first install it is a detail for --verbose.
    if (
      (verbose || overSaved) && trackerLifecycle.manifestWritten &&
      installRecord !== null &&
      postingNoticeDue(readInstalledVariants(existingManifest?.installedVariants), answers.compliance.enabled)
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
      provider: answers.tracker,
      previous: existingManifest?.features.tracker.provider,
      isDefault: answers.tracker === DEFAULT_TRACKER_PROVIDER,
      installedRefs: installReport.overlaidRefs.length,
      removedRefs: installReport.sweptOrphans.filter(o => o.kind === 'reference').length,
      agent: trackerLifecycle.agent,
    });
    if (verbose && trackerLifecycle.converged) logSummaryLines(trackerLines);

    // The gate level this run recorded, from the manifest the run wrote (D-INIT-REAL-OUTCOME).
    logInitDetails(formatGateLevelSummary({
      level: answers.gateLevel.level,
      priorLevel: storedGate.value,
      priorOrigin: storedGate.origin,
      kept: answers.gateLevel.carried && answers.gateLevel.origin === 'rejected',
      manifestWritten: trackerLifecycle.manifestWritten,
    }), verbose || installSource.kind === 'rejected' || storedGate.origin === 'rejected' ||
      (storedGate.value !== undefined && !parseGateLevel(storedGate.value).ok) ||
      (existingManifest !== null && answers.gateLevel.level !== storedGate.value));
    logSummaryLines(formatDefaultSwitchLines({
      prior: existingManifest?.scriptsVersion ?? existingManifest?.version ?? null,
      running: runningVersion,
      reset: !!options.reset,
      manifestWritten: trackerLifecycle.manifestWritten,
      saved: { ...savedFeatures, ambient: settingsSucceeded && savedFeatures.ambient },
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

    const saved = trackerLifecycle.manifestWritten;
    if (verbose && saved && settingsSucceeded) {
      p.log.info(`Claude Code flags: ${countActiveFlags(savedFeatures.flags)} configured`);
    }
    const safeDeleteFailed = safeDeleteChanges.some(change => change.kind === 'failed');
    const safeDeleteOn = finalSafeDeleteStates.some(state => state === 'current' || state === 'outdated');
    const safeDeleteOffReported = !safeDeleteOn && safeDeleteLines.length > 0;
    const requestedNewCommands = ask !== 'none' && newCommands.length > 0;
    const askedSetting = settingQuestions.size > 0;
    const answeredFlags = enableNewFlags !== undefined;
    const safeDeleteChanged = safeDeleteChanges.some(change => change.kind === 'installed' || change.kind === 'removed');
    const writesSucceeded = (archiveSucceeded || answers.archive.kind === 'unavailable') &&
      saved && installedSettings?.ok === true && settingsSucceeded && trackerLifecycle.converged && projectConfigSucceeded && gitignore !== 'failed' &&
      rulesSucceeded && securitySucceeded && denyFilesChecked && variantConverge.converged && !safeDeleteFailed;
    const priorFeatures = installSource.kind === 'saved' ? existingManifest?.features ?? null : null;
    const settingsUnchanged = priorFeatures !== null && !askPlugins && !askedSetting && !answeredFlags && !requestedNewCommands &&
      archiveOverride === undefined && writesSucceeded && !denyListChanged && !safeDeleteChanged &&
      pluginListUnchanged && sameInitFeatures(priorFeatures, savedFeatures);
    const otherSettingsUnchanged = otherInitSettingsUnchanged({
      ask, askedSetting, prior: priorFeatures, saved: savedFeatures, writesSucceeded, answeredSettings, answeredFlags,
      askedCommands: askNewCommands, pluginsUnchanged: pluginListUnchanged, denyListChanged, safeDeleteChanged,
    });

    if (overSaved) {
      const current = escapeName(version);
      let status = `Installed: ${current}`;
      if (!saved) status = 'Files installed. Settings were not saved.';
      else if (installSource.kind === 'saved' && upgrade?.isUpgrade && upgrade.previousVersion !== null) {
        status = `Updated from ${escapeName(upgrade.previousVersion)} to ${current}`;
      } else if (installSource.kind === 'saved' && upgrade?.isSameVersion) status = `Installed again: ${current}`;
      let next = 'To change settings:';
      if (settingsUnchanged) next = 'Settings unchanged. To change:';
      else if (otherSettingsUnchanged) next = 'Other settings unchanged. To change:';
      p.log.success(`${status}\n${next} ${CUSTOMIZE_INIT}`);
    }
    const { language } = partitionSelectablePlugins(effectivePlugins);
    if (!overSaved || verbose) {
      logSummaryLines(formatInitResult({
        commands: installedCommands,
        languages: language.map(plugin => plugin.name),
        switches: [
          ['status line', answers.hud && hudConfigured === false ? null : hudConfigured],
          ['feature knowledge', saved ? knowledgeLimit === null && savedFeatures.knowledge : null],
          ['rules', rulesSucceeded ? savedFeatures.rules : null],
          ['safe-delete', safeDeleteFailed || safeDeleteOffReported ? null : safeDeleteOn],
          ['external models', settingsSucceeded ? proxyEnabled : null],
          ['compliance', variantConverge.converged ? savedFeatures.compliance.enabled : null],
          ['deny list', securitySucceeded && denyFilesChecked ? securityMode !== 'none' : null],
        ],
        gate: savedFeatures.gateLevel,
        tracker: trackerLifecycle.converged ? savedFeatures.tracker.provider : null,
        saved,
      }));
    }
    if (showDetails) {
      if (knowledgeLimit !== null && options.knowledge !== true) p.log.info(knowledgeLimit);
      if (routingLimit !== null && options.proxy !== true) p.log.info(routingLimit);
      if (memoryLimit !== null && options.memory !== true) p.log.info(memoryLimit);
    }
    if (settingsSucceeded && proxyEnabled && (verbose || existingManifest?.features.proxy !== true || existingManifest.features.proxyPending === true)) {
      p.log.info('External model routing: enabled — takes effect in new Claude Code sessions');
    }
    if (flowNoticeDue && saved) {
      if (!archiveWasOn && archiveLines.length === 0 && answers.archive.kind !== 'enable') {
        archiveLines = archivePackage?.ok === false
          ? formatInitArchiveUnavailable(archivePackage.error, false) : formatInitArchiveOutcome('off');
      }
      if (gitRoot !== null) await reportClaudeignoreIfPresent(gitRoot);
    }
    logSummaryLines(archiveLines);
    logSummaryLines(safeDeleteLines);
    if (gitignore === 'changed' && showDetails) p.log.info('Changed in this project: .gitignore (it now ignores files of Devflow)');
    if (!askPlugins && !options.plugin) logSummaryLines(formatMissingLanguages(effectivePlugins, answers.plugins.projectLanguages));
    if (denyFilesChecked) logSummaryLines(formatInitDenyList(
      securityMode, denyAction.notice, profile === 'recommended', showDetails, savedDeny === 'none' && !denyListChanged,
    ));
    if (!overSaved) {
      if (variantConverge.converged && !savedFeatures.compliance.enabled) {
        p.log.info(`Compliance checks: ${INIT_SETTINGS.compliance.command}\nTo change a setting, a command or a language:\n${CUSTOMIZE_INIT}`);
      } else p.log.info(`To change a setting, a command or a language:\n${CUSTOMIZE_INIT}`);
    }
    p.outro(color.green(formatInitReady(overSaved && !verbose ? [] : installedCommands)));
  }));
