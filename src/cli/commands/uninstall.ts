import { Command } from 'commander';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as p from '@clack/prompts';
import color from 'picocolors';
import { getInstallationPaths, getDevFlowDirectory, getHomeDirectory } from '../../targets/claude-code/claude-paths.js';
import { getInstallTarget, writeTargetSettings } from '../../targets/claude-code/install-targets.js';
import { getGitRoot } from '../../core/git.js';
import type { PausedArea } from '../../core/area-pause-notice.js';
import { isSameLocation } from '../../core/same-location.js';
import { DEVFLOW_PLUGINS, WORKFLOW_FOLDER_NAMES, registeredPluginNames, buildAssetMaps, parsePluginSelection, resolveFeatureRedirect, skillFolderName, skillNameOfFolder, skillsOf, selectedWorkflowFolders, workflowFolderNames, type PluginDefinition } from '../../core/plugins.js';
import type { WorkflowFolder } from '../../core/mds-variants.js';
import { machineSwitches } from '../../core/curation-variants.js';
import { readManifest, readManifestPlugins, removeManifestPlugins, type ManifestData } from '../../core/manifest.js';
import { saveUninstallCopy } from '../../core/uninstall-copy.js';
import { MAX_PREFLIGHT_FILE_BYTES, readRegularFileBytes } from '../../core/read-file-bytes.js';
import { mdFileName } from '../../core/orphan-sweep.js';
import { removeAmbientHook } from './ambient.js';
import { removeMemoryHooks } from './memory.js';
import { removeCaptureHooks } from './capture.js';
import { removeDreamHook } from './legacy-hooks.js';
import { removeHudStatusLine } from './hud.js';
import { removeContextHook } from './context.js';
import { applyProxyTeardownToSettings } from './proxy.js';
import { readProxyState, proxyJsonExists, ROUTING_CANDIDATE_PREFIX, routingCandidatePid } from '../../core/proxy-state.js';
import { DOCTOR_MARKER_NAME, DOCTOR_UNKNOWN_MESSAGE, peekDoctorMarker } from '../../core/doctor-json.js';
import { cleanupProviderState } from '../../core/provider-refresh.js';
import { RELAY_HOLD_FILE } from '../../core/relay-hold-file.js';
import { verifyRelayIdentity } from '../../core/relay-identity.js';
import { proveOwnedRelay, readPidFile, realResolveListeningPid } from '../../core/relay-ownership.js';
import { RELAY_UPGRADE_FILE } from '../../core/relay-upgrade.js';
import { PROVIDER_NOTICE_CLAIM_DIR, PROVIDER_STATE_FILE } from '../../core/provider-state-file.js';
import { OVERRIDE_FILE } from '../../core/proxy-providers-override.js';
import { ROUTING_OWNED_FILE } from '../../core/routing-owned.js';
import {
  canRemoveMovedProxyLock, inspectProxyUpdateAdmission, isRemovableMovedProxyLock, PROXY_UPDATE_LOCK_NAME, PROXY_UPDATE_LOCK_STALE_PREFIX,
  proxyUpdateLockMessage, withProxyUpdateLock, type ProxyUpdateLock,
} from '../../core/proxy-update-lock.js';
import { hudCacheDir } from '../../core/cache.js';
import {
  effectiveTrackerServers,
  TRACKER_ATTEMPTS_NAMES,
  TRACKER_CLAIM_FILE,
  TRACKER_CONVENTIONS_DIR,
  TRACKER_ENABLED_FILE,
  TRACKER_LEGACY_ATTEMPTS_FILE,
  TRACKER_LEGACY_CONVENTIONS_FILE,
  TRACKER_PROVIDER_IDS,
  TRACKER_STAGED_PREFIX,
} from '../../core/tracker.js';
import { CLAUDE_MD_AUDIT_STAMP_FILE, CLAUDE_MD_AUDIT_STAMP_TMP_PREFIX } from '../../core/claude-md-audit.js';
import { reapplyAgentMappingLocked, revertExternalAgents } from '../../core/agent-models.js';
import { hooksOf, normalizeScriptCommand, type HookMatcher, type Settings } from '../../targets/claude-code/hooks.js';
import { allProfilePaths } from '../../core/safe-delete.js';
import { isAlreadyInstalled, removeSafeDelete } from '../../core/safe-delete-install.js';
import { removeManagedSettings, removeWindowsTmpdir, stripUserDenyList, detectDenyState, hasDevflowDenyEntries, readManagedSettings, DEVFLOW_HISTORICAL_DENY, DEVFLOW_TRACKED_PATHS } from '../../targets/claude-code/post-install.js';
import { readSettingsForUpdate, jsonFileText, writeSettingsFileAtomic } from '../../core/fs-atomic.js';
import { stripFlags } from '../../core/flags.js';
import { stripDevflowTeammateModeFromJson } from '../../core/teammate-mode-cleanup.js';
import { getPackageRoot, isContainedIn } from '../../core/paths.js';
import { firstSymbolicLink } from '../../core/linked-path.js';
import { loadArchiveConsent } from '../../core/archive-consent.js';
import { ARCHIVE_PACKAGE, installArchiveBundle, loadArchiveRuntime, resolveArchivePackage } from '../../core/archive-bundle.js';
import { describeEchoedValue } from '../../core/echo-value.js';
import {
  ARCHIVE_CODE, archiveStoreExists, cleanDisabledArchiveProjects, clearArchiveNotice, formatArchiveError, formatArchiveStore,
  inspectArchiveProjectPath, loadArchiveContext, retainedArchiveStores, type ArchiveContext, type RetainedArchiveStore,
} from './archive.js';
import { MANIFEST_LOCK_NAME, MANIFEST_LOCK_STALE_MARK } from '../../core/manifest-lock.js';
import { CURATION_DIR_NAME, CURATION_TUNING_FILE_NAME, LEGACY_NAMES, MOVE_JOURNAL_SUFFIX, MOVE_LOCK_PREFIX, MOVE_LOCK_SUFFIX, getMemoryDir } from '../../core/project-paths.js';
import { probeTrackedArea, type TrackedAreasAnswer } from '../../core/tracked-areas.js';
import { restampInstalledCommands } from '../../targets/claude-code/language-stamp.js';
import { installRenderedCharter } from '../../targets/claude-code/charter-render.js';
import { installCommandsAndAgents } from '../../targets/claude-code/installer.js';
import { BACKUP_ROOT_NAME, escapeName, MAX_INSTALL_COPY_BYTES } from '../../targets/claude-code/install-backup.js';
import { isUnrealFolder, newLinkReport, refuseUnrealFolder, refusedFolderStatement, type LinkReport } from '../../targets/claude-code/linked-folder.js';
import { formatReplacedLinksSummary, type SummaryLine } from './install-report.js';
import { loadPackagedHashes } from '../../targets/claude-code/packaged-hashes.js';
import { isDevFlowInstalled, planUninstall, type UninstallPlan } from '../../targets/claude-code/uninstall-plan.js';

export { isDevFlowInstalled };

/**
 * Which install `uninstall` acts on: the machine-wide install (`user`), or a
 * leftover repo-local install from the retired local scope (`local`).
 */
export type UninstallScope = 'user' | 'local';

/** The directories one install scope occupies. */
interface ScopeInstallPaths {
  claudeDir: string;
  devflowDir: string;
}

/**
 * Where a retired repo-local install lives: `<gitRoot>/.claude` and `<gitRoot>/.devflow`.
 *
 * D-LEGACY-LOCAL-CLEANUP: `init --scope local` no longer exists (D-SCOPE-RETIRED
 * in claude-paths.ts), but repos installed by it still carry its assets, so
 * `uninstall` keeps detecting and removing them. This is the ONLY place a
 * repo-local install path is derived. A local-only uninstall saves backups in the
 * machine folder but edits only the local settings. Only a user uninstall runs
 * the machine-wide cleanup steps.
 *
 * Returns null when either repo-local directory IS a machine-wide one — a
 * repository rooted at HOME (a dotfiles repo) puts `<gitRoot>/.claude` and
 * `<gitRoot>/.devflow` on `~/.claude` and `~/.devflow`, and a "local" removal
 * there would be a machine-wide uninstall under another name.
 */
async function legacyLocalInstallPaths(gitRoot: string): Promise<ScopeInstallPaths | null> {
  const legacy = {
    claudeDir: path.join(gitRoot, '.claude'),
    devflowDir: path.join(gitRoot, '.devflow'),
  };
  const machine = getInstallationPaths();
  if (await isSameLocation(legacy.claudeDir, machine.claudeDir)) return null;
  if (await isSameLocation(legacy.devflowDir, machine.devflowDir)) return null;
  return legacy;
}

/**
 * The directories for `scope`, or null for a local scope with no repo-local
 * install to act on: outside a git repository, or in one rooted at HOME.
 */
async function scopeInstallPaths(scope: UninstallScope, gitRoot: string | null): Promise<ScopeInstallPaths | null> {
  if (scope === 'user') return { claudeDir: getInstallTarget().claudeDir, devflowDir: getDevFlowDirectory() };
  return gitRoot === null ? null : legacyLocalInstallPaths(gitRoot);
}

/**
 * The check a removal or settings rewrite passes before it acts on `target`: true
 * to go ahead, false when it was skipped, the skip already reported. Never throws.
 */
export type ChangeGuard = UninstallPlan['mayRead'];

/**
 * The user scope's guard for a path that is not inside a Devflow install folder, and for the removal
 * of a whole entry. It passes everything: `~/.claude` and `~/.devflow` and their other folders, the
 * manifest and `settings.json` are the user's own, so a symbolic link there is followed. `fs.rm` of an
 * entry that is a link removes the link and never what it points to, so a full uninstall removes a
 * linked Devflow folder as it removes a real one.
 *
 * The backup session checks links inside install folders. A selective uninstall also uses
 * {@link devflowFolderGuard} for changes to the files that stay.
 */
const changeUserOwned: ChangeGuard = async () => true;

/** The folders directly under `~/.claude` that hold a `devflow` folder of Devflow's own. */
const DEVFLOW_FILE_FOLDERS: readonly string[] = ['commands', 'agents', 'rules'];

/**
 * The Devflow install folder that holds `target` and every folder below it down to the parent of
 * `target`, outermost first; null for a target outside every Devflow install folder. A target that is
 * itself a Devflow install folder (a `skills/devflow:*` folder) gives that folder alone. PURE.
 *
 * The Devflow install folders are `commands/devflow`, `agents/devflow`, `rules/devflow` and each
 * `skills/devflow:*` folder. `~/.claude`, `~/.claude/skills` and the other folders above them are
 * not among them.
 */
function devflowFolderChain(claudeDir: string, target: string): string[] | null {
  const rel = path.relative(claudeDir, target);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  const inFileFolder = DEVFLOW_FILE_FOLDERS.includes(parts[0]) && parts[1] === 'devflow';
  const inSkillFolder = parts[0] === 'skills' && parts[1] !== undefined && skillNameOfFolder(parts[1]) !== null;
  if (!inFileFolder && !inSkillFolder) return null;
  const chain = [path.join(claudeDir, parts[0], parts[1])];
  for (let depth = 2; depth < parts.length - 1; depth++) {
    chain.push(path.join(chain[chain.length - 1], parts[depth]));
  }
  return chain;
}

/**
 * The guard for a change inside the Devflow install folders of `claudeDir`.
 *
 * Devflow never reads, writes or removes through a link at or below its own install folders. A
 * target is let through only when each Devflow folder on the way to it is a real folder or absent;
 * a folder that is a link, or not a folder, refuses the target. The refusal is recorded once in
 * `report.refusedFolders` and the link is left as it was. A target outside every Devflow install
 * folder passes, and a link to a file that is the target itself is not followed (`fs.rm` removes
 * the link). Never throws.
 */
function devflowFolderGuard(claudeDir: string, report: Pick<LinkReport, 'refusedFolders'>): ChangeGuard {
  return async (target) => {
    const chain = devflowFolderChain(claudeDir, target);
    if (chain === null) return true;
    for (const folder of chain) {
      if (report.refusedFolders.includes(folder)) return false;
      if (await refuseUnrealFolder(report, folder)) return false;
    }
    return true;
  };
}

/**
 * Turn the refused-folder half of an uninstall into summary lines, one per folder.
 *
 * An uninstall removes and changes nothing at a path that is a link, or not a folder where it needs
 * one, and leaves the entry as it was. That looks the same on disk as an uninstall that found nothing
 * to remove, so the line says what was skipped and what to do about it.
 *
 * Pure function — returns lines, logs nothing.
 */
export function formatUninstallRefusedSummary(report: Pick<LinkReport, 'refusedFolders'>): SummaryLine[] {
  return report.refusedFolders.map(folder => ({
    level: 'warn',
    message:
      `${refusedFolderStatement(escapeName(folder))} Devflow removed and changed nothing there. ` +
      `Remove the link or replace it with a real folder, then run the uninstall again.`,
  }));
}

/** How many folders an uninstall left as they are, in a sentence that agrees with the count. */
function leftAsTheyAre(count: number): string {
  return count === 1 ? '1 folder was left as it is' : `${count} folders were left as they are`;
}

/**
 * The line for one scope's removal. With no refused folder the plugin is removed. With any, the
 * removal is partial: the line says so and counts the folders left as they are, because a refused
 * folder looks the same on disk as a folder that had nothing to remove.
 *
 * @param pluginLabel - Empty, or the selected plugin names as ` (a, b)`.
 *
 * Pure function — returns the line, logs nothing.
 */
export function formatPluginRemovedLine(pluginLabel: string, refusedCount: number): SummaryLine {
  if (refusedCount === 0) return { level: 'success', message: `Plugin removed${pluginLabel}` };
  return { level: 'warn', message: `Plugin removed in part${pluginLabel}: ${leftAsTheyAre(refusedCount)}.` };
}

/**
 * The last line of an uninstall. It says success only when no folder was refused in any scope;
 * otherwise it says the uninstall was done in part and counts the folders left as they are.
 *
 * Pure function — returns the line, logs nothing.
 */
export function formatUninstallOutro(refusedCount: number): string {
  if (refusedCount === 0) {
    return `${color.green('Devflow uninstalled successfully')}${color.dim('  Reinstall: npx devflow-kit@latest init')}`;
  }
  return color.yellow(`Devflow uninstalled in part: ${leftAsTheyAre(refusedCount)}.`);
}

/** Print the links an uninstall replaced or refused, one line each, once per path. */
function logLinkReport(report: LinkReport): void {
  const lines = [
    ...formatReplacedLinksSummary({ replacedLinks: [...new Set(report.replacedLinks)] }),
    ...formatUninstallRefusedSummary({ refusedFolders: [...new Set(report.refusedFolders)] }),
  ];
  for (const line of lines) p.log[line.level](line.message);
}

/**
 * `folder` and every path below it down to `target`, the target included, outermost
 * first, for whichever of the two folders holds `target`; null for a target in
 * neither. PURE.
 */
function pathsDownTo(folders: ScopeInstallPaths, target: string): string[] | null {
  for (const folder of [folders.claudeDir, folders.devflowDir]) {
    const rel = path.relative(folder, target);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
    const chain = [folder];
    for (const part of rel === '' ? [] : rel.split(path.sep)) {
      chain.push(path.join(chain[chain.length - 1], part));
    }
    return chain;
  }
  return null;
}

/**
 * The guard for a legacy local install's removals and settings rewrites.
 *
 * D-CLI-NO-SYMLINK (firstSymbolicLink): a repository can commit `.claude`, `.devflow`
 * or any folder or file in them as a symbolic link, and enough of `.claude` for a
 * plain `uninstall` to detect a legacy install there. `fs.rm` and the settings
 * rewrite act inside whatever folder a link on the way names, so a target is acted
 * on only where neither `<gitRoot>/.claude` or `<gitRoot>/.devflow` nor anything
 * below it on the way to the target, the target included, is a link. Otherwise the
 * target is skipped, the link is left as it was, and one warning per link, opened
 * by `skipped`, names it. A target that cannot be checked, or lies in neither
 * folder, is skipped and reported the same way. The rest of the install is still
 * removed, so a real, unlinked legacy install comes out whole.
 */
function legacyLocalChangeGuard(folders: ScopeInstallPaths, skipped: string, links?: LinkReport): ChangeGuard {
  const reported = new Set<string>();
  const report = (subject: string, reason: string): void => {
    if (reported.has(subject)) return;
    reported.add(subject);
    p.log.warn(`${skipped}: ${reason}`);
  };
  return async (target, onError) => {
    const chain = pathsDownTo(folders, target);
    if (chain === null) {
      report(target, `${escapeName(target)} is outside the legacy install`);
      return false;
    }
    let link: string | null;
    try {
      link = await firstSymbolicLink(chain);
    } catch (error) {
      if (onError === undefined) report(target, `${escapeName(target)} could not be checked for a symbolic link`);
      else onError((error as NodeJS.ErrnoException | null)?.code ?? 'UNKNOWN');
      return false;
    }
    if (link === null) return true;
    if (links !== undefined && devflowFolderChain(folders.claudeDir, target)?.includes(link)) {
      if (!links.refusedFolders.includes(link)) links.refusedFolders.push(link);
      return false;
    }
    report(link, `${escapeName(link)} is a symbolic link, and devflow removes or changes nothing through one`);
    return false;
  };
}

/**
 * The guard for one scope's full or selective phase.
 *
 * A legacy local install is checked for a link anywhere on the way to a target. In the user scope the
 * full phase removes whole entries and passes ({@link changeUserOwned}). The selective phase gives
 * its `links` report and gets {@link devflowFolderGuard}, which refuses a linked Devflow folder.
 */
function scopeChangeGuard(scope: UninstallScope, folders: ScopeInstallPaths, links?: LinkReport): ChangeGuard {
  const folderGuard = links === undefined ? changeUserOwned : devflowFolderGuard(folders.claudeDir, links);
  if (scope === 'user') return folderGuard;
  const localGuard = legacyLocalChangeGuard(folders, 'Legacy local install not fully removed', links);
  return async (target, onError) => await localGuard(target, onError) && await folderGuard(target);
}

/**
 * The plugins the manifest records as installed, as registry definitions.
 *
 * Falls back to the whole registry when there is no readable manifest, or when
 * it names nothing this registry still has: that is the pre-manifest and the
 * corrupt-manifest case, and retaining too much is the safe direction for a
 * removal. Names the manifest carries that the registry has since dropped are
 * skipped rather than invented — a definition is what the retained-set
 * arithmetic needs, and there is none for a deleted plugin.
 */
export async function resolveInstalledPlugins(devflowDir: string): Promise<PluginDefinition[]> {
  return installedPluginsOf(await readManifest(devflowDir, { heal: false }).catch(() => null));
}

function installedPluginsOf(manifest: ManifestData | null): PluginDefinition[] {
  const names = new Set(manifest?.plugins ?? []);
  if (names.size === 0) return DEVFLOW_PLUGINS;
  const resolved = DEVFLOW_PLUGINS.filter(plugin => names.has(plugin.name));
  return resolved.length === 0 ? DEVFLOW_PLUGINS : resolved;
}

/**
 * The plugin names the orchestrator charter is re-rendered for after `uninstall --plugin`, or null when there
 * is no manifest record to render from. Pure.
 *
 * D-CHARTER-INSTALL-RENDER: the set is the manifest record (`readManifestPlugins`) minus the plugins being
 * removed, with a legacy name mapped and only names this registry has kept ({@link registeredPluginNames}).
 * It is deliberately NOT {@link resolveInstalledPlugins}: that falls back to the whole registry when the
 * manifest is missing or names nothing, which is the safe direction for retaining assets, and the wrong one
 * here. The registry would render a charter that routes to every workflow on a machine that installed none
 * of them. With no record the caller leaves the installed charter as it is.
 * A record that lists no plugin is a record of nothing installed, so it yields the empty set rather than null.
 */
export function charterPluginsAfterRemoval(
  recordedPlugins: readonly string[] | null,
  removedPluginNames: readonly string[],
): string[] | null {
  if (recordedPlugins === null) return null;
  const removed = new Set(removedPluginNames);
  return registeredPluginNames(recordedPlugins).filter(name => !removed.has(name));
}

/**
 * Compute which assets should be removed during selective plugin uninstall.
 * Skills and agents shared by remaining plugins are retained.
 * Rules shared by remaining plugins are also retained.
 *
 * D-RETAIN-FROM-MANIFEST: `installedPlugins` is what the MANIFEST records as
 * installed, not the whole registry. Once skills are plugin-scoped the two stop
 * agreeing, and taking the registry retains assets on behalf of plugins the user
 * never installed — so `devflow uninstall --plugin=X` keeps X's skills alive
 * because some unselected plugin also declares them, and the user is left with
 * exactly the files they asked to remove. Skills are retained across the CLOSURE
 * (`skills ∪ requires`) of the remaining plugins, for the same reason the
 * install set is a closure: a skill another installed plugin merely requires is
 * still a skill it needs.
 *
 * @param installedPlugins - The plugins the manifest records. Callers pass the
 *   registry only when there is no manifest to read, and the dry-run and the
 *   real removal must always be given the SAME list or they describe different
 *   outcomes.
 * @param folderWorkflows - The target-layer set (D-WORKFLOW-FOLDER-INSTALL). A folder
 *   workflow of a selected plugin is a skill to remove, unless a remaining plugin
 *   owns it too, and never a command: it has no command file.
 */
export function computeAssetsToRemove(
  selectedPlugins: PluginDefinition[],
  installedPlugins: PluginDefinition[],
  folderWorkflows: ReadonlySet<string> = WORKFLOW_FOLDER_NAMES,
): { skills: string[]; agents: string[]; commands: string[]; rules: string[] } {
  const selectedNames = new Set(selectedPlugins.map(p => p.name));
  const remainingPlugins = installedPlugins.filter(p => !selectedNames.has(p.name));

  const retainedSkills = skillsOf(remainingPlugins);
  const retainedAgents = new Set<string>();
  const retainedRules = new Set<string>();
  for (const rp of remainingPlugins) {
    for (const a of rp.agents) retainedAgents.add(a);
    for (const r of rp.rules) retainedRules.add(r);
  }

  const skills: string[] = [];
  const agents: string[] = [];
  const commands: string[] = [];
  const rules: string[] = [];

  for (const skill of skillsOf(selectedPlugins)) {
    if (!retainedSkills.has(skill)) skills.push(skill);
  }
  const retainedFolders = selectedWorkflowFolders(remainingPlugins, folderWorkflows);
  for (const name of selectedWorkflowFolders(selectedPlugins, folderWorkflows)) {
    if (!retainedFolders.has(name)) skills.push(name);
  }

  for (const plugin of selectedPlugins) {
    for (const agent of plugin.agents) {
      if (!retainedAgents.has(agent)) agents.push(agent);
    }
    for (const rule of plugin.rules) {
      if (!retainedRules.has(rule)) rules.push(rule);
    }
    commands.push(...plugin.commands.filter(cmd => !folderWorkflows.has(cmd.replace(/^\//, ''))));
  }

  return { skills, agents, commands, rules };
}


/**
 * Determine whether the security deny list should prompt for removal in an
 * interactive session, and what the non-interactive default is.
 *
 * PURE — no I/O, fully testable.
 *
 * Safety invariant: non-interactive mode NEVER removes the deny list
 * (protective-by-default).  `keepDocs` suppresses the entire section.
 *
 * Returns:
 *   - "skip"    — nothing present, or keepDocs is set; no action needed
 *   - "preserve"  — non-interactive (isTTY=false); deny list preserved
 *   - "prompt"  — interactive (isTTY=true); caller should ask the user
 *
 * @D1 Non-interactive-preserve invariant: when isTTY is false the result is
 * always "preserve", never "prompt" — avoids a half-applied-state hazard.
 */
export function resolveSecurityRemovalDecision(opts: {
  anySecurityPresent: boolean;
  keepDocs: boolean;
  isTTY: boolean;
}): 'skip' | 'preserve' | 'prompt' {
  if (!opts.anySecurityPresent || opts.keepDocs) return 'skip';
  if (!opts.isTTY) return 'preserve';
  return 'prompt';
}

/**
 * Resolve the answer from a Clack confirm prompt for the .devflow/ project data
 * removal question into a boolean removal decision.
 *
 * A cancel (user presses Ctrl-C on this prompt) is treated as decline: the
 * .devflow/ directory is preserved and the uninstall continues with the remaining
 * steps rather than aborting via process.exit().
 *
 * PURE — no I/O, fully testable.
 *
 * @param answer - The value returned by p.confirm(): boolean or a cancel symbol.
 * @returns true only when the user explicitly confirmed removal.
 */
export function resolveProjectDataCleanup(answer: boolean | symbol): boolean {
  return answer === true;
}

/** One entry directly under a repository's `.devflow/`. */
export interface ProjectDataEntry {
  name: string;
  isDir: boolean;
}

/** What the project-data step would do to `<gitRoot>/.devflow`. */
export interface ProjectDataPlan {
  /** `<gitRoot>/.devflow`. */
  dir: string;
  /** Entries a confirmed cleanup deletes, sorted by name. */
  remove: ReadonlyArray<ProjectDataEntry>;
  /** Tracked entries (DEVFLOW_TRACKED_PATHS) present under `dir`; they always stay. */
  keep: ReadonlyArray<ProjectDataEntry>;
  /**
   * Entries of a data area (curation or memory) that git tracks files in, or that git did
   * not answer for; they stay, sorted by name. Empty where git tracks nothing in the
   * area's folders.
   */
  keepPaused: ReadonlyArray<ProjectDataEntry>;
}

/**
 * Why the project-data step does nothing: no git root, a git root that is HOME,
 * a `.devflow` that is the machine-wide devflow directory, a `.devflow` that is a
 * symbolic link to anywhere else, or no `.devflow` at all.
 */
export type ProjectDataSkipReason = 'no-git-root' | 'home-root' | 'machine-dir' | 'symlink' | 'absent';

export type ProjectDataResolution =
  | { kind: 'plan'; plan: ProjectDataPlan }
  | { kind: 'skip'; reason: ProjectDataSkipReason };

/** Tracked entries by name and kind: `features/` is a directory, the rest are files. */
const TRACKED_ENTRIES: ReadonlyArray<ProjectDataEntry> = DEVFLOW_TRACKED_PATHS.map((tracked) => ({
  name: tracked.replace(/\/$/, ''),
  isDir: tracked.endsWith('/'),
}));

/** The memory folder's name under `.devflow/`, by the name the path helper gives it. */
const MEMORY_FOLDER_NAME = path.basename(getMemoryDir(path.sep));

/**
 * The data area an entry under `.devflow/` belongs to, or null. The curation area holds the
 * curation folder, the old ledger folder and the backup folders; the memory area holds the
 * memory folder. Decided by name alone, whatever the kind of entry, and without regard to
 * ASCII letter case, as the tracked-areas check matches them.
 */
function projectDataAreaOf(name: string): PausedArea | null {
  const lower = name.toLowerCase();
  if (lower === CURATION_DIR_NAME || lower === LEGACY_NAMES.folder || lower.startsWith(LEGACY_NAMES.backupPrefix)) return 'curation';
  if (lower === MEMORY_FOLDER_NAME) return 'memory';
  return null;
}

/**
 * Split the entries under a repository's `.devflow/` into what a confirmed cleanup
 * removes and what it keeps (D-UNINSTALL-CARVE-OUT). An entry is kept only when both
 * its name and its kind match a tracked path, so a stray FILE named `features` is
 * not mistaken for the tracked directory. An entry of a paused data area (`pausedAreas`:
 * git tracks files in the area's folders, or did not answer) is kept too, in
 * `keepPaused`. PURE — all three lists sorted by name.
 */
export function partitionProjectData(
  entries: ReadonlyArray<ProjectDataEntry>,
  pausedAreas: ReadonlySet<PausedArea> = new Set(),
): {
  remove: ProjectDataEntry[];
  keep: ProjectDataEntry[];
  keepPaused: ProjectDataEntry[];
} {
  const isTracked = (entry: ProjectDataEntry): boolean =>
    TRACKED_ENTRIES.some((t) => t.name === entry.name && t.isDir === entry.isDir);
  const isPaused = (entry: ProjectDataEntry): boolean => {
    const area = projectDataAreaOf(entry.name);
    return area !== null && pausedAreas.has(area);
  };
  const byName = (a: ProjectDataEntry, b: ProjectDataEntry): number => a.name.localeCompare(b.name);
  return {
    remove: entries.filter((e) => !isTracked(e) && !isPaused(e)).sort(byName),
    keep: entries.filter(isTracked).sort(byName),
    keepPaused: entries.filter((e) => !isTracked(e) && isPaused(e)).sort(byName),
  };
}

/** The answer of the tracked-areas check for `area` at `root`: injected for tests. */
export type ProjectDataAreaProbe = (root: string, area: PausedArea) => Promise<TrackedAreasAnswer>;

/** The check's own answer, from the package's own copy of it. */
const probeProjectDataArea: ProjectDataAreaProbe = async (root, area) => (await probeTrackedArea(root, area)).answer;

/**
 * The data areas that hold an entry in `entries` and are paused at `gitRoot`: git tracks
 * files in the area's folders, or a `.git` entry stands and git did not answer. An area
 * with no entry is not asked, and a root with no `.git` entry makes no git call. A probe
 * that fails to answer counts as `unknown`, so the area is kept.
 */
async function pausedProjectDataAreas(
  gitRoot: string,
  entries: ReadonlyArray<ProjectDataEntry>,
  probe: ProjectDataAreaProbe,
): Promise<Set<PausedArea>> {
  const present = new Set(entries.flatMap((entry) => {
    const area = projectDataAreaOf(entry.name);
    return area === null ? [] : [area];
  }));
  const answers = await Promise.all([...present].map(async (area): Promise<[PausedArea, TrackedAreasAnswer]> => {
    try {
      return [area, await probe(gitRoot, area)];
    } catch {
      return [area, 'unknown'];
    }
  }));
  return new Set(answers.flatMap(([area, answer]) => (answer === 'untracked' ? [] : [area])));
}

/**
 * Resolve the project-data step's target: `<gitRoot>/.devflow`, partitioned.
 *
 * D-UNINSTALL-CARVE-OUT: the step acts on the repository's `.devflow` at its git
 * root — the directory devflow's hooks write — never on whatever `.devflow` the
 * cwd happens to hold. It is skipped with no git root, and when the git root is
 * HOME or its `.devflow` is the machine-wide devflow directory (a dotfiles repo):
 * there `.devflow` is the install itself, not project data. Both comparisons use
 * realpaths, so macOS's `/var` → `/private/var` and a symlinked HOME still match.
 *
 * A `.devflow` that is a symbolic link to anywhere else is skipped too, and never
 * followed: its target is a directory devflow cannot prove it wrote, so a
 * confirmed cleanup must not empty it — nor unlink a link the user made.
 *
 * A folder that git tracks is the repository's content, not devflow's data. The
 * curation area (the curation folder, the old ledger folder and the backup folders)
 * and the memory area (the memory folder) are each asked of the tracked-areas check at
 * the git root, when an entry of the area stands. An area that git tracks files in, or
 * that git did not answer for, moves its entries from the removal list to `keepPaused`.
 */
export async function resolveProjectDataPlan(opts: {
  gitRoot: string | null;
  homeDir: string;
  machineDevflowDir: string;
  /** The tracked-areas check (default: the package's own copy); injected for tests. */
  probe?: ProjectDataAreaProbe;
}): Promise<ProjectDataResolution> {
  if (opts.gitRoot === null) return { kind: 'skip', reason: 'no-git-root' };
  if (await isSameLocation(opts.gitRoot, opts.homeDir)) return { kind: 'skip', reason: 'home-root' };

  const dir = path.join(opts.gitRoot, '.devflow');
  if (await isSameLocation(dir, opts.machineDevflowDir)) return { kind: 'skip', reason: 'machine-dir' };

  try {
    if ((await fs.lstat(dir)).isSymbolicLink()) return { kind: 'skip', reason: 'symlink' };
  } catch {
    return { kind: 'skip', reason: 'absent' };
  }

  let dirents;
  try {
    dirents = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return { kind: 'skip', reason: 'absent' };
  }
  const entries = dirents.map((d) => ({ name: d.name, isDir: d.isDirectory() }));
  const paused = await pausedProjectDataAreas(opts.gitRoot, entries, opts.probe ?? probeProjectDataArea);
  const { remove, keep, keepPaused } = partitionProjectData(entries, paused);
  return { kind: 'plan', plan: { dir, remove, keep, keepPaused } };
}

/**
 * The line that tells the user why the project-data step was skipped, or null
 * when there is nothing worth saying (no repository, no `.devflow`). Shared by
 * the real cleanup and the dry run so both say the same. PURE.
 */
export function formatProjectDataSkip(reason: ProjectDataSkipReason, gitRoot: string | null): string | null {
  if (gitRoot === null) return null;
  const dir = path.join(gitRoot, '.devflow');
  switch (reason) {
    case 'home-root':
    case 'machine-dir':
      return `Project data step skipped: ${dir}/ is the machine-wide devflow directory`;
    case 'symlink':
      return `Project data step skipped: ${dir} is a symbolic link — devflow does not follow it; remove it yourself if nothing there is needed`;
    case 'no-git-root':
    case 'absent':
      return null;
  }
}

/** An entry as the prompt shows it: directories carry a trailing `/`. */
function entryLabel(entry: ProjectDataEntry): string {
  return entry.isDir ? `${entry.name}/` : entry.name;
}

/** Comma-separated labels, or `(none)`. */
function entryList(entries: ReadonlyArray<ProjectDataEntry>): string {
  return entries.length === 0 ? '(none)' : entries.map(entryLabel).join(', ');
}

/** Why the entries of a data area stay, said beside a list of them. */
const KEEP_PAUSED_REASON = 'git tracks them, or git did not answer';

/** Why one entry of a data area stays, said beside it. */
const KEEP_PAUSED_REASON_ONE = 'git tracks it, or git did not answer';

/**
 * The lines shown before the project-data confirm: what is removed and what is
 * kept, and, only where there are such entries, what is kept because git tracks them
 * or did not answer. PURE.
 */
export function formatProjectDataPlan(plan: ProjectDataPlan): string[] {
  return [
    `Project data in ${plan.dir}/:`,
    `  Remove: ${entryList(plan.remove)}`,
    `  Keep (shared via git): ${entryList(plan.keep)}`,
    ...(plan.keepPaused.length === 0 ? [] : [`  Keep (${KEEP_PAUSED_REASON}): ${entryList(plan.keepPaused)}`]),
  ];
}

/** A confirm prompt: `p.confirm` unless a caller injects one. */
export type ConfirmPrompt = (opts: { message: string; initialValue?: boolean }) => Promise<boolean | symbol>;

/**
 * Determine the appropriate cleanup action for the user-scope devflow directory on
 * full uninstall. Mirrors the resolveSecurityRemovalDecision pattern.
 *
 * PURE — no I/O, no side effects, fully testable. All decision logic lives here;
 * the .action() caller performs I/O and prompt rendering only.
 *
 * Safety invariants checked as preconditions (guard fires → 'artifacts-only'):
 *   1. basename(devflowDir) must be '.devflow'
 *   2. devflowDir must not equal homeDir
 *   3. devflowDir must not be the filesystem root '/'
 *   4. devflowDir must reside inside $HOME
 *
 * Returns:
 *   - 'artifacts-only' — remove install artifacts and keep user content
 *   - 'prompt'         — ask before removal, then recheck under the update lock
 *
 * @D5 Precondition guard: any anomalous devflowDir falls back to 'artifacts-only' rather
 * than throwing — business logic must not throw (engineering rule). The explicit guard
 * makes the invariant present in production code, not only in tests (reliability rule).
 * @D6 A decline or cancellation selects artifact removal, not a full wipe.
 * @D7 keepDocs gate: when the caller passes --keep-docs, the entire ~/.devflow dir cleanup
 * prompt is suppressed — artifacts-only regardless of isTTY or userContent. This prevents
 * --keep-docs from triggering prompts about skill shadows or preference-profile.md.
 */
export function resolveDevflowDirCleanup(opts: {
  isTTY: boolean;
  userContent: string[];
  devflowDir: string;
  homeDir: string;
  keepDocs?: boolean;
}): 'artifacts-only' | 'prompt' {
  // --keep-docs: suppress the full cleanup prompt entirely; artifacts-only.
  if (opts.keepDocs) return 'artifacts-only';

  // Precondition guard: devflowDir must be a well-known, safe-to-rm path.
  // Any anomalous value (bare homedir, filesystem root, a path outside HOME)
  // resolves to artifacts-only — never throw in business logic (engineering rule).
  const isBasenameValid = path.basename(opts.devflowDir) === '.devflow';
  const isNotHomeDir = opts.devflowDir !== opts.homeDir;
  const isNotRoot = opts.devflowDir !== '/';
  const isInsideHome = opts.devflowDir.startsWith(opts.homeDir + path.sep);
  if (!isBasenameValid || !isNotHomeDir || !isNotRoot || !isInsideHome) {
    return 'artifacts-only';
  }

  // Non-interactive: never prompt for or perform full-dir removal.
  if (!opts.isTTY) return 'artifacts-only';

  // No user-authored content: nothing to warn about; artifacts-only without prompting.
  if (opts.userContent.length === 0) return 'artifacts-only';

  return 'prompt';
}

/** One user-authored path under `devflowDir` that a full cleanup would delete. */
export interface UserContentEntry {
  /** Path relative to `devflowDir` — the key the @D8 disjointness check intersects. */
  relPath: string;
  /** Directories count as present only when non-empty. */
  isDir?: boolean;
  /** Label rendered in the confirmation prompt. */
  label: string;
}

/**
 * Single source of truth for user-authored content under `devflowDir`.
 *
 * The counterpart to `installArtifactPaths`: together the two lists describe
 * every Devflow-created entry in `~/.devflow`, and they never overlap (@D8).
 * Membership here means "survives every path but a confirmed full-dir rm";
 * membership there means "removed on decline, cancel, non-interactive and
 * --keep-docs alike".
 *
 * NOT listed here: agent-models.json — reclassified as an INSTALL ARTIFACT (AC-P1-F4).
 * Stale per-agent model overrides silently re-apply to renamed/deleted agents on reinstall,
 * so it must be cleaned up by removeDevFlowInstallArtifacts, not preserved behind a confirm gate.
 *
 * @param devflowDir - Absolute path to ~/.devflow (labels quote the shadow dirs).
 */
export function userContentPaths(devflowDir: string): ReadonlyArray<UserContentEntry> {
  return [
    // Skill shadow overrides (~/.devflow/skills/{name}/)
    { relPath: 'skills', isDir: true, label: `skill shadows (${path.join(devflowDir, 'skills')})` },
    // Rule shadow overrides (~/.devflow/rules/{name}.md)
    { relPath: 'rules', isDir: true, label: `rule shadows (${path.join(devflowDir, 'rules')})` },
    // The files an install moved out of the devflow folders because devflow did not ship them.
    // They are the user's own files, so only a confirmed full wipe removes them.
    { relPath: BACKUP_ROOT_NAME, isDir: true, label: `install backups (${path.join(devflowDir, BACKUP_ROOT_NAME)})` },
    // preference-profile.md — user-curated decision-preference profile
    { relPath: 'preference-profile.md', label: 'preference-profile.md' },
    // tracker/ — the inferred, hand-editable issue-tracker conventions, one file
    // per provider (D-TRACKER-PER-PROVIDER-CONVENTIONS).
    //
    // USER CONTENT (OD-15), classified the same way as preference-profile.md above
    // rather than as an install artifact like agent-models.json, because each file
    // is inferred ONCE per machine and then hand-editable: absence is the trigger
    // that re-runs inference, so deleting one on every decline/cancel/--keep-docs
    // path would silently discard work the user may have corrected by hand.
    //
    // REVERSAL CONDITION, recorded: this classification is CONDITIONAL on the
    // provider-mismatch guard shipping. agent-models.json was reclassified to an
    // artifact precisely because stale overrides re-apply *silently*; "silently" is
    // the load-bearing word. A conventions file whose frontmatter provider
    // disagrees with the resolved provider produces
    // `TRACEABILITY: DEGRADED (tracker configuration mismatch (conventions file))`
    // and no tracker call — that is what removes the silence, and the reason names
    // THE FILE rather than the per-repo override so the user is told which of the
    // two to edit. If that guard is ever dropped, reclassify these to install
    // artifacts IN THE SAME CHANGE, otherwise a silently-authoritative stale file
    // survives uninstall.
    {
      relPath: TRACKER_CONVENTIONS_DIR,
      isDir: true,
      label: `issue tracker conventions (${path.join(devflowDir, TRACKER_CONVENTIONS_DIR)})`,
    },
    // tracker.md and tracker.md.{provider}.bak — the conventions earlier releases
    // kept in one machine-wide file, and the copies they moved aside on a provider
    // change. The per-provider migration moves tracker.md when its frontmatter
    // names a provider whose file does not exist yet, and leaves it otherwise;
    // nothing moves or deletes a backup. Both hold what the conventions files
    // hold — the user's site and project key — so the same classification: named
    // by the confirm prompt, kept by every artifacts-only pass. The backup names
    // come from the registry, so every provider an earlier release could have
    // backed up is covered.
    {
      relPath: TRACKER_LEGACY_CONVENTIONS_FILE,
      label: `${TRACKER_LEGACY_CONVENTIONS_FILE} (issue tracker conventions from an earlier release)`,
    },
    ...TRACKER_PROVIDER_IDS.map(id => {
      const name = `${TRACKER_LEGACY_CONVENTIONS_FILE}.${id}.bak`;
      return { relPath: name, label: `${name} (previous issue tracker conventions)` };
    }),
    // The global curate agent tuning config, under both its names: the new name on an
    // upgraded machine, and the old name, which a downgraded machine can still hold.
    { relPath: CURATION_TUNING_FILE_NAME, label: CURATION_TUNING_FILE_NAME },
    { relPath: LEGACY_NAMES.tuningFile, label: LEGACY_NAMES.tuningFile },
    // hud.json — user HUD enable/disable preference and display config
    { relPath: 'hud.json', label: 'hud.json (HUD configuration)' },
  ];
}

/**
 * Enumerate user-authored content in devflowDir that would be deleted by a
 * full cleanup of the directory.
 *
 * Walks `userContentPaths` and returns the label of every entry that exists on
 * disk — a directory counts only when it is non-empty. Empty array means nothing
 * user-authored is present in the directory.
 *
 * Pure I/O — no side effects, no output, fully testable.
 *
 * @D4 Called BEFORE any removal so shadow state is captured from real disk.
 * Avoids the anti-pattern of checking existence after files are removed.
 */
export async function enumerateUserDevFlowContent(devflowDir: string): Promise<string[]> {
  const items: string[] = [];

  for (const entry of userContentPaths(devflowDir)) {
    const fullPath = path.join(devflowDir, entry.relPath);
    try {
      if (entry.isDir) {
        const children = await fs.readdir(fullPath);
        if (children.length === 0) continue;
      } else {
        await fs.access(fullPath);
      }
      items.push(entry.label);
    } catch { /* absent or unreadable */ }
  }

  return items;
}

/** One Devflow-owned install artifact under `devflowDir`. */
export interface InstallArtifactEntry {
  /** Path relative to `devflowDir` — or, when `isPrefix`, a basename prefix. */
  relPath: string;
  /** Directories are removed recursively. */
  isDir?: boolean;
  /**
   * `relPath` is a basename PREFIX matching every direct child of `devflowDir`
   * that starts with it, not a path. For artifacts written under a per-run
   * `mktemp` name, where the set of paths exists only on disk.
   */
  isPrefix?: boolean;
  /**
   * For a prefix entry: the whole basename must also match this shape. A child that
   * starts with the prefix but has another shape is not a Devflow artifact.
   */
  shape?: RegExp | ((name: string) => boolean);
  /**
   * For a prefix entry: the child must be a real directory. A link or a file with a
   * matching name is left alone, whatever it points at.
   */
  realDirOnly?: boolean;
  /**
   * For a prefix entry: the child must be a regular file. A link or a directory with a
   * matching name is left alone, whatever it points at.
   */
  realFileOnly?: boolean;
}

/** `text` as a regular-expression source, every character literal. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The name of a move lock or journal: the shared prefix, a 16-digit lowercase hex key, then `suffix`. */
function moveFileShape(suffix: string): RegExp {
  return new RegExp(`^${escapeRegExp(MOVE_LOCK_PREFIX)}[0-9a-f]{16}${escapeRegExp(suffix)}$`);
}

/**
 * The curation move's lock, one directory per ledger root, taken directly in the machine
 * directory: `.curation-move-<16 lowercase hex>.lock`. The store builds the name from a
 * hash of the real ledger root, so the names exist only on disk. The prefix and the
 * suffix are the ones the path helpers hold (project-paths.ts).
 */
const CURATION_MOVE_LOCK_SHAPE = moveFileShape(MOVE_LOCK_SUFFIX);

/**
 * The curation move's journal, one regular file per ledger root, beside the lock:
 * `.curation-move-<16 lowercase hex>.journal`, with the same key as the lock. It exists
 * only while a set move is unfinished, and a crash leaves it behind. A file named
 * `.curation-move.journal` inside a project's old ledger folder is no journal of the
 * move and is not matched here.
 */
const CURATION_MOVE_JOURNAL_SHAPE = moveFileShape(MOVE_JOURNAL_SUFFIX);

const isRoutingCandidateName = (name: string): boolean => routingCandidatePid(name) !== null;

/**
 * The manifest lock, a directory in the machine directory (manifest-lock.ts), and the
 * directory a stale break moves aside: `manifest.json.lock` and
 * `manifest.json.lock.stale-<digits>-<12 lowercase hex>`. A holder that dies in its
 * critical section leaves the first, a break whose removal failed leaves the second.
 */
const MANIFEST_LOCK_SHAPE = new RegExp(
  `^${escapeRegExp(MANIFEST_LOCK_NAME)}(?:${escapeRegExp(MANIFEST_LOCK_STALE_MARK)}[0-9]+-[0-9a-f]{12})?$`,
);

/** Whether `child` of `devflowDir` is a real directory (a link is not followed). */
async function isRealDirectory(devflowDir: string, child: string): Promise<boolean> {
  try {
    return (await fs.lstat(path.join(devflowDir, child))).isDirectory();
  } catch {
    return false;
  }
}

/** Whether `child` of `devflowDir` is a regular file. Follow links only for the user-scope hint. */
async function isRegularFile(devflowDir: string, child: string, followLink = false): Promise<boolean> {
  try {
    const file = path.join(devflowDir, child);
    return (followLink ? await fs.stat(file) : await fs.lstat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * Expand `installArtifactPaths` against real disk.
 *
 * Exact entries pass through untouched; a prefix entry becomes one entry per
 * matching direct child of `devflowDir`. This is the ONE place a prefix turns
 * into paths, so the removal loop and the dry-run preview cannot disagree about
 * what a prefix covers. An unreadable or absent `devflowDir` yields the exact
 * entries alone — absent is the ordinary case here, never an error.
 */
export async function resolveInstallArtifactPaths(
  devflowDir: string,
): Promise<ReadonlyArray<{ relPath: string; isDir?: boolean }>> {
  const resolved: Array<{ relPath: string; isDir?: boolean }> = [];
  let children: string[] | null = null;

  for (const entry of installArtifactPaths(devflowDir)) {
    if (entry.isPrefix !== true) {
      resolved.push({ relPath: entry.relPath, isDir: entry.isDir });
      continue;
    }
    if (children === null) {
      try {
        children = await fs.readdir(devflowDir);
      } catch {
        children = [];
      }
    }
    for (const child of children) {
      if (!child.startsWith(entry.relPath)) continue;
      if (entry.shape !== undefined && !(typeof entry.shape === 'function' ? entry.shape(child) : entry.shape.test(child))) continue;
      if (entry.realDirOnly === true && !(await isRealDirectory(devflowDir, child))) continue;
      if (entry.realFileOnly === true && !(await isRegularFile(devflowDir, child))) continue;
      resolved.push({ relPath: child, isDir: entry.isDir });
    }
  }

  return resolved;
}

/**
 * Single source of truth for Devflow-owned install artifacts under `devflowDir`.
 *
 * Returns the paths that the artifact-removal loop inside `removeDevFlowInstallArtifacts`
 * removes. Note: manifest.json is removed by a separate step at the top of that
 * function and is NOT in this list. Having this as a standalone pure function
 * lets callers (dry-run display, tests) enumerate the artifact set without
 * duplicating the list.
 *
 * @D8 Nothing returned here may overlap with `userContentPaths` — the two lists
 * are the whole of what Devflow puts in `~/.devflow`, and a name in both is
 * deleted whatever the user answers to the full-wipe prompt. Checked two ways:
 * mechanically, by intersecting the `relPath` sets of the two functions and
 * checking no user path falls UNDER a prefix entry (so an entry added to either
 * list is covered the day it lands), and behaviourally, by test 9f — every
 * enumerated user item survives an artifact-only removal.
 *
 * Entries marked `isPrefix` name a FAMILY of per-invocation basenames rather
 * than one path; `resolveInstallArtifactPaths` is what turns them into paths.
 * Every consumer goes through that resolver, so a prefix entry is never treated
 * as a literal filename.
 *
 * @param devflowDir - Absolute path to ~/.devflow (used to resolve cache dir).
 */
export function installArtifactPaths(devflowDir: string): ReadonlyArray<InstallArtifactEntry> {
  return [
    // migration run-state — removed so migrations re-run cleanly on reinstall
    { relPath: 'migrations.json' },
    // per-agent model overrides — removed so stale keys (keyed to renamed/deleted agents
    // from the wave-4 agent roster rename) cannot silently re-apply on reinstall (AC-P1-F4)
    { relPath: 'agent-models.json' },
    // cost history — auto-generated session telemetry, not user-authored.
    // The whole costs/ tree is removed so sessions/ and archive.jsonl cannot
    // drift from their write sites in src/hud/cost-history.ts.
    { relPath: 'costs', isDir: true },
    { relPath: 'tokenmeter.json' },
    { relPath: 'report-copies', isDir: true },
    // proxy artifacts
    { relPath: 'proxy.json' },
    { relPath: 'proxy-routing.json' },
    { relPath: ROUTING_CANDIDATE_PREFIX, isPrefix: true, realFileOnly: true, shape: isRoutingCandidateName },
    { relPath: RELAY_PID_FILE },
    { relPath: RELAY_UPGRADE_FILE },
    { relPath: '.proxy-spawn.lock', isDir: true },
    { relPath: PROVIDER_STATE_FILE },
    { relPath: RELAY_HOLD_FILE },
    { relPath: OVERRIDE_FILE },
    { relPath: ROUTING_OWNED_FILE },
    { relPath: PROVIDER_NOTICE_CLAIM_DIR, isDir: true },
    { relPath: DOCTOR_MARKER_NAME },
    { relPath: PROXY_UPDATE_LOCK_NAME, isDir: true },
    { relPath: PROXY_UPDATE_LOCK_STALE_PREFIX, isDir: true, isPrefix: true, realDirOnly: true },
    // tracker runtime artifacts — the Setup agent's atomic claim file, the
    // per-provider inference attempt counters (and the single counter earlier
    // releases kept), and the machine provider sentinel the SessionStart hook
    // reads. All are machine state with no user-authored content, so they go on
    // this list; the conventions under `tracker/` beside them, and the legacy
    // `tracker.md` and its backups, are USER CONTENT (OD-15) and are deliberately
    // NOT here (@D8: the two lists stay disjoint).
    { relPath: TRACKER_CLAIM_FILE },
    ...TRACKER_ATTEMPTS_NAMES.map(name => ({ relPath: name })),
    { relPath: TRACKER_LEGACY_ATTEMPTS_FILE },
    { relPath: TRACKER_ENABLED_FILE },
    // The CLAUDE.md import audit's stamp (D-AUDIT-STAMP): machine state the SessionStart
    // hook and `devflow init` write, holding paths, existence flags and finding keys and no
    // user-authored content. Its sibling temp file, `<stamp>.tmp.<pid>`, is a prefix family:
    // a SIGKILL between the write and the rename leaves one behind.
    { relPath: CLAUDE_MD_AUDIT_STAMP_FILE },
    { relPath: CLAUDE_MD_AUDIT_STAMP_TMP_PREFIX, isPrefix: true },
    // The agent's scrubbed staging file, one per invocation under a mktemp name
    // it removes from a trap — a SIGKILL outruns the trap and leaves it behind.
    // A prefix, because the names exist only on disk. Content is a scrubbed copy
    // that was never placed, so it is machine state like the three above.
    { relPath: TRACKER_STAGED_PREFIX, isPrefix: true },
    // The curation move's per-root lock directory. A crash between taking the lock and
    // releasing it leaves one behind, and its name carries a hash that exists only on disk.
    // Only a real directory of exactly that shape goes; the move's skip markers sit under
    // logs/ and go with it.
    { relPath: MOVE_LOCK_PREFIX, isPrefix: true, isDir: true, shape: CURATION_MOVE_LOCK_SHAPE, realDirOnly: true },
    // The move's journal beside it. A crash between two renames of the ledger set leaves
    // one behind. Only a regular file of exactly that shape goes.
    { relPath: MOVE_LOCK_PREFIX, isPrefix: true, shape: CURATION_MOVE_JOURNAL_SHAPE, realFileOnly: true },
    // The manifest lock, and the directory a stale break moved aside. A crash inside the
    // critical section leaves the first; a failed cleanup leaves the second, whose name
    // carries a pid and a random suffix. Only a real directory of exactly that shape goes.
    { relPath: MANIFEST_LOCK_NAME, isPrefix: true, isDir: true, shape: MANIFEST_LOCK_SHAPE, realDirOnly: true },
    // per-project hook logs (logs/{project-slug}/) AND global logs — remove the
    // whole logs/ tree; covers proxy.log, debug logs, and any project-slug dirs.
    { relPath: 'logs', isDir: true },
    // Model-discovery + HUD component caches. hudCacheDir() is the authoritative
    // accessor for the cache/ parent (modelCacheDir() resolves beneath it), so the
    // removal site stays byte-locked to the write sites.
    { relPath: path.relative(devflowDir, hudCacheDir(devflowDir)), isDir: true },
  ];
}

const RELAY_PID_FILE = 'proxy.pid';

/**
 * @D-RELAY-RECORD-KEEP Return the live process of the PID record if the record must stay.
 * Without the record, a new install could not update or stop a relay that still runs.
 * The record goes only when its process is gone or the port shows that this process is not the relay.
 */
async function findRecordedRelay(devflowDir: string, mayRead: ChangeGuard): Promise<{ pid: number; confirmed: boolean } | undefined> {
  const pidPath = path.join(devflowDir, RELAY_PID_FILE);
  if (!await mayRead(pidPath)) return undefined;
  const pid = await readPidFile(pidPath);
  if (pid === null) return undefined;
  try { process.kill(pid, 0); } catch { return undefined; }

  // Without a port in proxy.json, nothing here can prove or disprove the relay.
  const state = await mayRead(path.join(devflowDir, 'proxy.json')) && await proxyJsonExists(devflowDir)
    ? await readProxyState(devflowDir, true) : undefined;
  if (!state?.ok) return { pid, confirmed: false };
  const { port } = state.value;
  if ((await proveOwnedRelay(pidPath, port)).ok) return { pid, confirmed: true };
  const identity = await verifyRelayIdentity(port);
  if (!identity.ok && identity.error !== 'unreadable') return undefined;
  const listener = await realResolveListeningPid(port);
  return listener === null || listener === pid ? { pid, confirmed: false } : undefined;
}

/** Uninstall never stops the relay. Say what still runs, and return true if the PID record stays. */
async function reportRecordedRelay(devflowDir: string, mayRead: ChangeGuard = changeUserOwned): Promise<boolean> {
  const relay = await findRecordedRelay(devflowDir, mayRead);
  if (relay === undefined) return false;
  const { pid, confirmed } = relay;
  const pidPath = path.join(devflowDir, RELAY_PID_FILE);
  p.log.warn(confirmed
    ? `The proxy relay (PID ${pid}) still runs. It runs until you stop it: kill ${pid}. Open replies through the relay end then. ` +
      `Devflow keeps ${pidPath}, so that a new install can manage the relay.`
    : `The process with PID ${pid} is alive, but Devflow cannot confirm that it is the proxy relay. Devflow keeps ${pidPath}. ` +
      `Check the process before you stop it: ps -p ${pid}`);
  return true;
}

/**
 * Remove the manifest and the files and directories in {@link installArtifactPaths}.
 * The full phase removes the scripts directory before these artifacts.
 *
 * Used for:
 *   - Local scope (always — never removes project data under .devflow/)
 *   - User scope when full-dir confirm is declined or session is non-interactive
 *
 * @D8 Nothing enumerated by enumerateUserDevFlowContent may appear in this list.
 * This function runs on the decline, cancel, non-interactive AND --keep-docs paths,
 * so an entry here is deleted even when the user answers "no" to the full wipe.
 * User-authored state (everything in `userContentPaths`: skill/rule shadows,
 * the install backups, preference-profile.md, the tracker conventions with the legacy tracker.md and
 * its backups, the global tuning file under both names, hud.json) is removed only by
 * the confirmed full-dir rm.
 * agent-models.json is an INSTALL ARTIFACT (stale per-agent overrides silently
 * re-apply to renamed/deleted agents on reinstall — AC-P1-F4) and therefore
 * belongs in this list, not in enumerateUserDevFlowContent.
 *
 * Each removal passes `mayChange` first, which skips one a symbolic link would
 * redirect in a legacy local install (D-CLI-NO-SYMLINK, legacyLocalChangeGuard).
 */
export async function removeDevFlowInstallArtifacts(
  devflowDir: string,
  verbose: boolean,
  mayChange: ChangeGuard = changeUserOwned,
  handle?: ProxyUpdateLock,
): Promise<boolean> {
  let complete = true;
  const manifestPath = path.join(devflowDir, 'manifest.json');
  if (await mayChange(manifestPath)) {
    try {
      await fs.rm(manifestPath, { force: true });
      if (verbose) {
        p.log.success('Removed manifest.json');
      }
    } catch (error) {
      if (process.platform === 'win32') {
        p.log.warn(`Could not remove ${escapeName(manifestPath)}.`);
        complete = false;
      } else p.log.warn(`Could not remove manifest.json: ${error}`);
    }
  }

  // Read the port from proxy.json before the sweep removes that file.
  if (!await mayChange(devflowDir)) return complete;
  const keepRelayRecord = await reportRecordedRelay(devflowDir, mayChange);

  // All install artifacts removed non-fatally. Resolved against
  // disk first, so a per-run staging basename is a real path by the time the
  // containment guard below sees it.
  for (const artifact of await resolveInstallArtifactPaths(devflowDir)) {
    const { relPath } = artifact;
    if (relPath === RELAY_PID_FILE && keepRelayRecord) continue;
    // The admission and lock owners remove these entries, not the artifact sweep.
    if (relPath === PROXY_UPDATE_LOCK_NAME || relPath === DOCTOR_MARKER_NAME) continue;
    if (relPath.startsWith(PROXY_UPDATE_LOCK_STALE_PREFIX) &&
      (handle === undefined || !canRemoveMovedProxyLock(handle, relPath))) continue;
    const fullPath = path.join(devflowDir, relPath);
    // Containment invariant: every artifact must resolve to a path STRICTLY inside
    // devflowDir. A derived relPath that ever collapsed to '' or '..' would turn the
    // recursive rm below into a wipe of devflowDir itself (or an ancestor). Asserting
    // it in production code — not only in tests — keeps the invariant load-bearing
    // (reliability rule) and never throws (engineering rule).
    if (!isContainedIn(devflowDir, artifact.relPath)) {
      continue;
    }
    if (!(await mayChange(fullPath))) continue;
    try {
      await fs.rm(fullPath, { force: true, recursive: artifact.isDir === true });
      if (verbose) p.log.success(`Removed ${artifact.relPath}`);
    } catch {
      if (process.platform === 'win32') {
        p.log.warn(`Could not remove ${escapeName(fullPath)}.`);
        complete = false;
      }
    }
  }
  return complete;
}

type PlannedScope = ScopeInstallPaths & { readonly scope: UninstallScope };
type SelectivePlan = { readonly links: LinkReport; readonly retained: PluginDefinition[] };
type PreparedScope = { readonly assets: UninstallPlan; readonly selective: SelectivePlan | null; readonly deferred: boolean; readonly archive?: ArchiveUninstallPlan };

/** A deferred uninstall leaves the live writer's files alone. */
function deferredGuard({ claudeDir, devflowDir }: ScopeInstallPaths): (target: string) => boolean {
  const { agentsDir } = getInstallTarget(claudeDir);
  const writerPaths = new Set([
    'manifest.json', 'agent-models.json', 'proxy.json', 'proxy-routing.json', RELAY_PID_FILE, RELAY_UPGRADE_FILE,
    '.proxy-spawn.lock', PROVIDER_STATE_FILE, RELAY_HOLD_FILE, OVERRIDE_FILE, ROUTING_OWNED_FILE, PROVIDER_NOTICE_CLAIM_DIR, 'logs', 'scripts',
  ].map(name => path.join(devflowDir, name)).concat(hudCacheDir(devflowDir)));
  return target => {
    const rel = path.relative(devflowDir, target);
    return !writerPaths.has(target) && !rel.startsWith(MANIFEST_LOCK_NAME) && !rel.startsWith(ROUTING_CANDIDATE_PREFIX) &&
      target !== agentsDir && !isContainedIn(agentsDir, target);
  };
}

async function checkUninstallBackup(backupDevflowDir: string, roots: readonly string[], gitRoot?: string | null): Promise<boolean> {
  const target = path.join(backupDevflowDir, BACKUP_ROOT_NAME);
  const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
  const inside = (a: string, b: string) => {
    const rel = path.relative(a, b);
    return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  try {
    let backup: string | undefined;
    for (let dir = target, n = target.split(path.sep).length; n > 0; n--, dir = path.dirname(dir)) {
      const real = await fs.realpath(dir).catch(error => { if (!missing(error)) throw error; });
      if (real !== undefined) { backup = path.join(real, path.relative(dir, target)); break; }
    }
    if (backup === undefined) {
      p.log.error(`Could not locate the backup folder ${escapeName(target)}. Nothing was changed.`);
      return false;
    }
    const project = gitRoot ? path.join(await fs.realpath(gitRoot), '.devflow') : null;
    const data = gitRoot && project && (inside(project, backup) || inside(backup, project))
      ? await resolveProjectDataPlan({ gitRoot, homeDir: getHomeDirectory(), machineDevflowDir: backupDevflowDir }) : null;
    const folders = data?.kind === 'plan' ? data.plan.remove.filter(e => e.isDir).map(e => path.join(data.plan.dir, e.name)) : [];
    for (const root of [...roots, ...folders]) {
      const stat = await fs.lstat(root).catch(error => {
        if (!missing(error) && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error;
      });
      if (!stat?.isDirectory()) continue;
      const real = await fs.realpath(root);
      if (inside(real, backup) || inside(backup, real)) {
        p.log.error(`Backup folder ${escapeName(target)} overlaps a folder uninstall can remove: ${escapeName(root)}. Nothing was changed.`);
        return false;
      }
    }
    return true;
  } catch {
    p.log.error(`Could not check the backup folder ${escapeName(target)}. Nothing was changed.`);
    return false;
  }
}

async function prepareScopes(
  scopes: readonly PlannedScope[], preview: boolean,
  selectedPlugins?: PluginDefinition[], workflowFolders?: readonly WorkflowFolder[], projectRoot?: string | null,
): Promise<ReadonlyMap<UninstallScope, PreparedScope> | null> {
  const packageRoot = getPackageRoot();
  const pkg = await loadPackagedHashes(packageRoot);
  if (!pkg.ok) {
    p.log.error(`Could not read the package at ${escapeName(pkg.path)} (${pkg.code}). Reinstall Devflow and retry. Nothing was removed.`);
    return null;
  }
  const inputs = [];
  const removed = new Set(selectedPlugins?.map(plugin => plugin.name));
  for (const paths of scopes) {
    const links = selectedPlugins === undefined ? undefined : newLinkReport();
    const mayRead = scopeChangeGuard(paths.scope, paths, links);
    let fault: string | undefined;
    const manifestPath = path.join(paths.devflowDir, 'manifest.json');
    const manifest = await mayRead(manifestPath, code => { fault = code; })
      ? await readManifest(paths.devflowDir, { heal: false, onReadError: code => { fault = code; } }) : null;
    if (fault !== undefined) {
      p.log.error(`Could not read ${escapeName(manifestPath)} (${fault}). Nothing was removed.`);
      return null;
    }
    inputs.push({ ...paths, mayRead, manifest, links });
  }
  const plans = new Map<UninstallScope, PreparedScope>();
  const backupDevflowDir = scopes.find(({ scope }) => scope === 'user')?.devflowDir ?? getDevFlowDirectory();
  const removalFolders: string[] = [];
  let copiedBytes = 0;
  const chargeCopy = (size: number) => (copiedBytes += size) <= MAX_INSTALL_COPY_BYTES;
  for (const { links, ...paths } of inputs) {
    let selective: SelectivePlan | null = null;
    let include: ((relative: string) => boolean) | undefined;
    if (links !== undefined && selectedPlugins !== undefined) {
      const installed = installedPluginsOf(paths.manifest);
      selective = { links, retained: installed.filter(plugin => !removed.has(plugin.name)) };
      const { commands, agents, rules, skills } = computeAssetsToRemove(selectedPlugins, installed,
        workflowFolders === undefined ? WORKFLOW_FOLDER_NAMES : workflowFolderNames(workflowFolders));
      const selected = new Set([
        ...commands.map(name => `commands/devflow/${mdFileName(name.replace(/^\//, ''))}`),
        ...agents.map(name => `agents/devflow/${mdFileName(name)}`),
        ...rules.map(name => `rules/devflow/${mdFileName(name)}`),
        ...skills.map(name => `skills/${skillFolderName(name)}`),
      ]);
      if (paths.scope === 'user' && removed.has('devflow-ambient')) selected.add('rules/devflow/commands.md');
      include = relative => selected.has(relative);
    }
    const fullUserPreview = preview && paths.scope === 'user' && selective === null;
    const admission = fullUserPreview ? inspectProxyUpdateAdmission(paths.devflowDir) : 'free';
    if (admission !== 'free' && admission !== 'busy') {
      const archive = admission === 'unverified' ? await inspectArchiveUninstall(paths.devflowDir) : undefined;
      p.log.error(archive?.kind === 'failed' ? archive.message : proxyUpdateLockMessage(admission));
      return null;
    }
    const archive = fullUserPreview ? await beginArchiveUninstall(paths.devflowDir, undefined, 'preview') : { kind: 'none' } as const;
    if (archive.kind === 'failed') return null;
    const deferred = fullUserPreview && (admission === 'busy' || peekDoctorMarker(paths.devflowDir) !== 'free');
    const prepared = await planUninstall({ ...paths, packageRoot, hashes: pkg.hashes, preview, include, workflowFolders, chargeCopy,
      previewFilter: deferred ? deferredGuard(paths) : undefined,
      backupDevflowDir: paths.scope === 'local' ? getDevFlowDirectory() : paths.devflowDir,
    }, (line, level = 'info') => p.log[level](line));
    if (!prepared.ok) {
      p.log.error(`${escapeName(prepared.reason)}. Nothing was removed.`);
      return null;
    }
    removalFolders.push(...prepared.plan.removalFolders);
    if (selective === null && await paths.mayRead(paths.devflowDir)) {
      const entries = ['scripts', ...(paths.scope === 'user' ? [ARCHIVE_DIR] : []),
        ...(await resolveInstallArtifactPaths(paths.devflowDir)).filter(entry => entry.isDir).map(entry => entry.relPath)];
      for (const entry of entries) {
        const target = path.join(paths.devflowDir, entry);
        if (isContainedIn(paths.devflowDir, entry) && await paths.mayRead(target)) removalFolders.push(target);
      }
    }
    plans.set(paths.scope, { assets: prepared.plan, selective, deferred, archive: archive.kind === 'ready' ? archive.plan : undefined });
  }
  return await checkUninstallBackup(backupDevflowDir, removalFolders, projectRoot) ? plans : null;
}

async function resolveScopes(scopes: readonly UninstallScope[], gitRoot: string | null): Promise<PlannedScope[]> {
  const result: PlannedScope[] = [];
  for (const scope of scopes) {
    const paths = await scopeInstallPaths(scope, gitRoot);
    if (paths !== null) result.push({ scope, ...paths });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Phase runners — extracted from the action function for readability and
// independent testability.  Each covers one logical stage of the uninstall.
// ---------------------------------------------------------------------------

/** List the non-asset parts of a full uninstall. */
export async function enumerateDryRunExtras(
  claudeDir: string,
  devflowDir: string,
  scope: UninstallScope = 'user',
  prepared?: PreparedScope,
  asksForStores = false,
): Promise<string[]> {
  const planned = prepared ?? (await prepareScopes([{ scope, claudeDir, devflowDir }], true))?.get(scope);
  if (planned === undefined) return [];
  const { assets, deferred } = planned;
  const { mayRead } = assets;
  const scripts = path.join(devflowDir, 'scripts');
  const showScripts = await mayRead(scripts);
  const archive = !deferred && planned.archive !== undefined
    ? await previewArchiveUninstall(planned.archive, asksForStores) : { lines: [], keepsScripts: false };
  const extras: string[] = [];
  if (prepared === undefined) {
    if (!await assets.saveCopies(deferred ? mayRead : undefined)) return [];
    await assets.remove(mayRead);
    extras.push(...assets.lines());
  }
  if (showScripts) {
    try {
      await fs.lstat(scripts);
      extras.push(archive.keepsScripts ? `${escapeName(scripts)} (kept: archive cleanup cannot complete)` : escapeName(scripts));
    } catch { /* absent */ }
  }

  // The real pass removes a link itself, even when its target is absent.
  const artifacts = await mayRead(devflowDir) ? await resolveInstallArtifactPaths(devflowDir) : [];
  for (const { relPath } of [{ relPath: 'manifest.json' }, ...artifacts]) {
    if (relPath === PROXY_UPDATE_LOCK_NAME || relPath === DOCTOR_MARKER_NAME) continue;
    if (relPath.startsWith(PROXY_UPDATE_LOCK_STALE_PREFIX) &&
      (scope !== 'user' || deferred || !isRemovableMovedProxyLock(devflowDir, relPath))) continue;
    const fullPath = path.join(devflowDir, relPath);
    if (!await mayRead(fullPath)) continue;
    try {
      await fs.lstat(fullPath);
      const kept = relPath === RELAY_PID_FILE && await findRecordedRelay(devflowDir, mayRead) !== undefined;
      extras.push(kept ? `${escapeName(fullPath)} (kept: its process still runs)` : escapeName(fullPath));
    } catch { /* absent — omit from dry-run preview */ }
  }

  extras.push(...archive.lines);
  return extras;
}

/** Whether a full uninstall in a terminal offers to delete the whole devflow folder. */
async function asksForFullWipe(devflowDir: string): Promise<boolean> {
  const userContent = await enumerateUserDevFlowContent(devflowDir);
  return resolveDevflowDirCleanup({ isTTY: true, userContent, devflowDir, homeDir: os.homedir() }) === 'prompt';
}

/** The `.claudeignore` that the cleanup phase asks about, or null. The preview reads the same answer. */
async function findClaudeignore(gitRoot: string | null, cwd: string): Promise<string | null> {
  const file = path.join(gitRoot ?? cwd, '.claudeignore');
  return fs.access(file).then(() => file, () => null);
}

/** The deny list that the cleanup phase asks about, or null. The preview reads the same answer. */
async function findDenyList(): Promise<{
  readonly userSettingsPath: string;
  readonly userJson: string | null;
  readonly user: boolean;
  readonly managedExists: boolean;
  readonly label: string;
} | null> {
  const userSettingsPath = getInstallTarget().settingsPath;
  const userSettings = await readRegularFileBytes(userSettingsPath, MAX_PREFLIGHT_FILE_BYTES);
  const userJson = userSettings.ok ? jsonFileText(userSettings.bytes.toString('utf8')) : null;
  const { user } = detectDenyState(userJson, false, null);
  const managedSettings = await readManagedSettings();
  if (!managedSettings.ok && managedSettings.error.kind !== 'unsupported') {
    p.log.warn(`Could not check managed settings. Kept ${managedSettings.error.path}.`);
  }
  const present = managedSettings.ok && managedSettings.value.kind === 'present' ? managedSettings.value : null;
  const managedExists = present !== null;
  const managed = hasDevflowDenyEntries(present?.settings.permissions?.deny ?? []);
  const places = [...(user ? ['user settings'] : []), ...(managed ? ['managed settings'] : [])];
  return places.length === 0 ? null : { userSettingsPath, userJson, user, managedExists, label: places.join(' + ') };
}

/** The shell profiles with the safe-delete function. The preview reads the same answer. */
async function findSafeDeleteProfiles(): Promise<string[]> {
  const candidates = allProfilePaths();
  const holdsBlock = await Promise.all(candidates.map(isAlreadyInstalled));
  return candidates.filter((_, index) => holdsBlock[index]);
}

function removesAmbientPlugin(plugins: readonly PluginDefinition[]): boolean {
  return plugins.some(plugin => plugin.name === 'devflow-ambient');
}

/** List on-disk assets through the same plan as the removal. */
export async function runDryRunPhase(opts: {
  scopesToUninstall: ReadonlyArray<UninstallScope>;
  isSelectiveUninstall: boolean;
  selectedPlugins: PluginDefinition[];
  keepDocs?: boolean;
}): Promise<boolean> {
  const { scopesToUninstall, isSelectiveUninstall, selectedPlugins } = opts;
  p.log.info(`Scope(s): ${scopesToUninstall.join(', ')} (dry-run shows all detected scopes)`);

  const extras: string[] = [];
  const gitRoot = await getGitRoot();
  const scopes = await resolveScopes(scopesToUninstall, gitRoot);
  const plans = await prepareScopes(scopes, true, isSelectiveUninstall ? selectedPlugins : undefined, undefined,
    !isSelectiveUninstall && !opts.keepDocs ? gitRoot : null);
  if (plans === null) return false;
  for (const paths of scopes) {
    const { scope, claudeDir, devflowDir } = paths;
    const prepared = plans.get(scope);
    if (prepared === undefined) return false;
    const { assets, selective } = prepared;
    if (!await assets.saveCopies(prepared.deferred ? assets.mayRead : undefined)) return false;
    if (!await assets.remove(assets.mayRead)) {
      for (const line of assets.lines().filter(line => line.includes(' (failed:'))) p.log.error(line);
      return false;
    }
    extras.push(...assets.lines());
    if (selective === null) {
      const asks = scope === 'user' && !opts.keepDocs;
      extras.push(...await enumerateDryRunExtras(claudeDir, devflowDir, scope, prepared, asks));
      if (asks && !prepared.deferred && await asksForFullWipe(devflowDir)) {
        extras.push(`Everything in ${escapeName(devflowDir)}/, with no copies (if confirmed)`);
      }
    }
    else logLinkReport(selective.links);
    if (prepared.deferred) {
      extras.push('The routing check or update must finish before Devflow can remove the other files.');
    } else if (selective === null || removesAmbientPlugin(selectedPlugins)) {
      const ok = await removeScopeSettings(scope, paths, false, {
        mode: selective === null ? 'full' : 'ambient', mayChange: assets.mayRead, preview: extras,
      });
      if (!ok) return false;
    }
  }
  if (!isSelectiveUninstall && !plans.get('user')?.deferred) {
    // Project data under <gitRoot>/.devflow — the same plan the real cleanup phase
    // resolves, so the preview lists exactly what a confirmed removal deletes.
    const projectRoot = await getGitRoot(process.cwd());
    const projectData = await resolveProjectDataPlan({
      gitRoot: projectRoot,
      homeDir: getHomeDirectory(),
      machineDevflowDir: getDevFlowDirectory(),
    });
    if (projectData.kind === 'plan') {
      const outcome = opts.keepDocs ? 'kept: --keep-docs' : 'if confirmed';
      for (const entry of projectData.plan.remove) {
        extras.push(`${path.join(projectData.plan.dir, entryLabel(entry))} (${outcome})`);
      }
      for (const entry of projectData.plan.keepPaused) {
        extras.push(`${path.join(projectData.plan.dir, entryLabel(entry))} (kept: ${KEEP_PAUSED_REASON_ONE})`);
      }
    } else {
      const skipped = formatProjectDataSkip(projectData.reason, projectRoot);
      if (skipped !== null) extras.push(skipped);
    }
    const claudeignore = await findClaudeignore(projectRoot, process.cwd());
    if (claudeignore !== null) extras.push(`${escapeName(claudeignore)} (if confirmed)`);
    // The deny list and the shell profiles belong to the machine (D-LEGACY-LOCAL-CLEANUP).
    if (scopesToUninstall.includes('user')) {
      const denyList = opts.keepDocs ? null : await findDenyList();
      if (denyList !== null) extras.push(`Security deny list in ${denyList.label} (if confirmed)`);
      for (const profile of await findSafeDeleteProfiles()) {
        extras.push(`Safe-delete function in ${escapeName(profile)} (if confirmed)`);
      }
    }
  }
  for (const line of extras) p.log.info(`  ${line}`);
  return true;
}

/**
 * After a selective uninstall removed a retired agent file, write the current commands
 * and agents of the plugins that stay installed.
 *
 * A retired agent file only exists on a machine that ran an older release. That
 * release's commands, for the plugins that stay, still spawn the retired name, and the
 * agents that replaced it are not installed. Removing the file without this step would
 * leave those plugins unable to spawn their agents until the next full `devflow init`.
 *
 * Writes only commands and agents, through the same copy path `devflow init` uses
 * ({@link installCommandsAndAgents}). It does not touch the hooks, the scripts or
 * settings.json, so the notice tells the user to run `devflow init` for those.
 *
 * Never runs in a legacy local scope (D-CLI-NO-SYMLINK): a repository can commit a command
 * file as a symbolic link, and the copy writes through it. `devflow init` can not update a
 * legacy local install either, so the warning tells the user to remove it in full.
 *
 * In the user scope the copy writes into neither folder when either is a link or not a folder,
 * whatever the caller's guard says: writing only one folder would pair old commands with new
 * agents. The refused folder is recorded in `links`. A command or agent file that is a link is
 * replaced by a real file and recorded in `links` too; what it pointed to is left as it was.
 *
 * Skipped, with a warning, when there is no readable manifest or it lists no known plugin (the
 * retained set would be a guess), or when a folder is a link, not a folder, or behind a link the
 * caller's guard refuses. Those warnings name `devflow init` as the remedy. When the copy fails, it stops
 * at the first failure: files it wrote before then stay, and the warning names the same
 * remedy. Never throws: an uninstall must finish.
 * Agent model lines are reverted again after the copy, as the selective phase does before
 * its removal, so a freshly written agent carries no external-model line. Like the
 * selective phase, it prints the warnings of that revert only with `verbose`.
 */
export async function refreshRetainedCommandsAndAgents(opts: {
  claudeDir: string;
  devflowDir: string;
  retained: PluginDefinition[];
  retiredAgents: readonly string[];
  /** The scope the directories belong to (default `user`). */
  scope?: UninstallScope;
  /** Whether to print the warnings of the agent model revert, as the selective phase does. */
  verbose?: boolean;
  mayChange?: ChangeGuard;
  /** Where the folders refused and the file links replaced are recorded, for the caller's summary. */
  links?: LinkReport;
}): Promise<void> {
  const { claudeDir, devflowDir, retained, retiredAgents } = opts;
  const scope = opts.scope ?? 'user';
  const verbose = opts.verbose ?? false;
  const mayChange = opts.mayChange ?? changeUserOwned;
  const links = opts.links ?? newLinkReport();
  const agentsDir = path.join(claudeDir, 'agents', 'devflow');
  const commandsDir = path.join(claudeDir, 'commands', 'devflow');
  const retired = `Removed the agent file(s) of an older Devflow release: ${retiredAgents.join(', ')}.`;
  const remedy = 'Run `devflow init` to update the commands, agents, hooks and scripts of the plugins that stay installed.';

  if (retained.length === 0) return;

  if (scope === 'local') {
    p.log.warn(`${retired} Devflow does not rewrite files in a legacy local install, so the remaining commands can still name the removed agents. Remove the legacy local install in full with \`devflow uninstall --scope local\`.`);
    return;
  }

  // readManifest returns null for a missing file and for one it can not parse or validate.
  const manifest = await readManifest(devflowDir, { heal: false }).catch(() => null);
  if (manifest === null) {
    p.log.warn(`${retired} There is no readable manifest, so Devflow did not rewrite the remaining files. ${remedy}`);
    return;
  }
  if (manifest.plugins.length === 0) {
    p.log.warn(`${retired} The manifest lists no plugins, so Devflow did not rewrite the remaining files. ${remedy}`);
    return;
  }
  // resolveInstalledPlugins falls back to the whole registry when no manifest name resolves, so
  // the retained set would hold plugins that were never installed.
  if (!manifest.plugins.some(name => DEVFLOW_PLUGINS.some(plugin => plugin.name === name))) {
    p.log.warn(`${retired} The manifest lists no known plugin, so Devflow did not rewrite the remaining files. ${remedy}`);
    return;
  }
  let blocked = !(await mayChange(agentsDir)) || !(await mayChange(commandsDir));
  if (!blocked) {
    // The caller's guard may pass everything. Neither folder is written when it is a link or not a folder.
    const agentsRefused = await refuseUnrealFolder(links, agentsDir);
    const commandsRefused = await refuseUnrealFolder(links, commandsDir);
    blocked = agentsRefused || commandsRefused;
  }
  if (blocked) {
    p.log.warn(`${retired} A linked folder blocks the rewrite. ${remedy}`);
    return;
  }

  try {
    await installCommandsAndAgents({
      plugins: retained,
      agentsMap: buildAssetMaps(retained).agentsMap,
      claudeDir,
      switches: machineSwitches(manifest.features),
      trackerServers: effectiveTrackerServers(manifest.features.tracker),
      links,
      warn: (msg) => p.log.warn(msg),
    });
  } catch (err) {
    p.log.warn(`${retired} Devflow could not write the current commands and agents (${err instanceof Error ? err.message : String(err)}). ${remedy}`);
    return;
  }

  try {
    await revertExternalAgents({ installDir: agentsDir, devflowDir, onWarning: (msg) => { if (verbose) p.log.warn(msg); } });
  } catch { /* the revert is best effort, as in the selective phase */ }

  p.log.info(`${retired} Devflow wrote the current commands and agents of the plugins that stay installed. Run \`devflow init\` to update the hooks and scripts.`);
}

/**
 * Re-render the installed orchestrator charter for the plugins that stay after a selective removal, so it
 * stops routing to a workflow whose skill was just removed.
 *
 * D-CHARTER-INSTALL-RENDER: the set comes from the MANIFEST record, read without a heal so the file stays
 * byte-identical, which still lists the removed plugins until the caller drops the record, never from the
 * registry fallback of {@link resolveInstalledPlugins}. The record is read only where the change guard lets
 * a change through. With no usable record there is nothing to render from and the installed charter stays
 * as it is. An uninstall never creates a file, so a machine whose charter is not installed gets none. A failure is a warning,
 * never a failure of the uninstall.
 */
async function rerenderCharterAfterRemoval(
  devflowDir: string,
  removedPluginNames: readonly string[],
  mayChange: ChangeGuard,
): Promise<void> {
  const scriptsDir = path.join(devflowDir, 'scripts');
  const warn = (msg: string): void => p.log.warn(msg);
  const recorded = (await mayChange(path.join(devflowDir, 'manifest.json'))) ? await readManifestPlugins(devflowDir) : null;
  const retained = charterPluginsAfterRemoval(recorded, removedPluginNames);
  if (retained === null) return;
  await installRenderedCharter({ scriptsDir, plugins: retained, warn, mayChange, mode: 'uninstall' });
}

/** Apply the selected assets, then update the install record and what stays. */
export async function runSelectivePhaseForScope(opts: {
  claudeDir: string;
  devflowDir: string;
  selectedPlugins: PluginDefinition[];
  verbose: boolean;
  scope?: UninstallScope;
  workflowFolders?: readonly WorkflowFolder[];
  prepared?: PreparedScope;
  handle?: ProxyUpdateLock;
}): Promise<LinkReport | null> {
  const { claudeDir, devflowDir, selectedPlugins, verbose, handle } = opts;
  const scope = opts.scope ?? 'user';
  const prepared = opts.prepared ?? (await prepareScopes([{ scope, claudeDir, devflowDir }], false,
    selectedPlugins, opts.workflowFolders))?.get(scope);
  if (prepared?.selective == null || (opts.prepared === undefined && !await prepared.assets.saveCopies())) return null;
  const { assets, selective: { links, retained } } = prepared;
  const mayChange: ChangeGuard = handle === undefined ? assets.mayRead : async (target, onError) =>
    await assets.mayRead(target, onError) && handle.stillHeld();
  if (removesAmbientPlugin(selectedPlugins) &&
    !await removeScopeSettings(scope, { claudeDir, devflowDir }, verbose, { mode: 'ambient', mayChange, stillHeld: handle?.stillHeld })) return null;
  const agentsInstallDir = path.join(claudeDir, 'agents', 'devflow');
  // Revert only the surviving agents, before the removal.
  if (await mayChange(agentsInstallDir) && await mayChange(path.join(devflowDir, 'agent-models.json')) &&
      await fs.access(agentsInstallDir).then(() => true, () => false)) {
    const reapply = { installDir: agentsInstallDir, devflowDir, linkPolicy: 'skip' as const,
      includeAgent: (name: string) => !assets.removesAgent(name),
      onWarning: (msg: string) => { if (verbose) p.log.warn(msg); },
    };
    if (handle?.devflowDir === path.resolve(devflowDir)) {
      await reapplyAgentMappingLocked(handle, { ...reapply, proxyEnabled: false });
    } else {
      await revertExternalAgents(reapply);
    }
  }
  const removed = await assets.remove(mayChange);

  // Commands of older releases can still call an agent that we just removed.
  const retiredAgents = assets.retiredAgentsRemoved();
  if (retiredAgents.length > 0) {
    await refreshRetainedCommandsAndAgents({ claudeDir, devflowDir, retained, retiredAgents, scope, verbose, mayChange, links });
  }
  if (!removed) return null;

  // Restamp after the refresh so review calls only the language skills that stay.
  await restampInstalledCommands({ claudeDir, effectivePlugins: retained, warn: msg => p.log.warn(msg), mayChange });

  // D-CHARTER-INSTALL-RENDER: the charter stops routing to the removed workflows. It reads the manifest
  // record, so it runs before the record is dropped below.
  await rerenderCharterAfterRemoval(devflowDir, selectedPlugins.map(sp => sp.name), mayChange);

  // D-UNINSTALL-DROPS-PLUGIN: the manifest is the install record `devflow init` seeds its plugin
  // selection from (a re-init keeps the prior selection), so a plugin removed here but still listed
  // would be installed again by the next plain init. Take the selected names off the list;
  // knownPlugins and every other key stay.
  // Behind the scope guard like every other write here. A failed write is a warning, never a failure.
  {
    const manifestPath = path.join(devflowDir, 'manifest.json');
    if (await mayChange(manifestPath)) {
      const recorded = await removeManifestPlugins(devflowDir, selectedPlugins.map(sp => sp.name));
      if (!recorded.ok) {
        p.log.warn(`Could not drop the plugin from manifest.json — a later devflow init would install it again: ${recorded.error}`);
      } else if (verbose && recorded.removed.length > 0) {
        p.log.success(`Removed ${recorded.removed.join(', ')} from manifest.json`);
      }
    }
  }

  logLinkReport(links);
  return links;
}

type SettingsRemoval = 'full' | 'hooks' | 'ambient';

async function stripScopeSettings(original: string, mode: SettingsRemoval, managedPort?: number): Promise<string> {
  let content = await removeAmbientHook(original, { purgeLegacyRule: false });
  if (mode === 'ambient') return content;
  content = removeMemoryHooks(content);
  content = removeCaptureHooks(content);
  content = removeDreamHook(content);
  content = removeHudStatusLine(content);
  content = removeContextHook(content);
  content = stripFlags(content);
  content = stripDevflowTeammateModeFromJson(content);
  if (mode === 'full') {
    const settings = JSON.parse(content) as Settings;
    if (applyProxyTeardownToSettings(settings, managedPort)) return JSON.stringify(settings, null, 2) + '\n';
  }
  return content;
}

function settingsRemovalLines(original: string, content: string, scope: UninstallScope): string[] {
  type Snapshot = Settings & { statusLine?: { command?: unknown } };
  const { hooks: before, statusLine: oldStatus, ...oldRest }: Snapshot = JSON.parse(original);
  const { hooks: after, statusLine: newStatus, ...newRest }: Snapshot = JSON.parse(content);
  const prefix = `settings.json (${scope}): `;
  const lines: string[] = [];
  const label = (command: string) => /\/scripts\/(?:hooks\/)?(run-hook [a-z0-9-]+|[a-z0-9-]+\.sh)$/i
    .exec(normalizeScriptCommand(command))?.[1] ?? 'Devflow script';
  const commands = (matchers: HookMatcher[] | undefined) => Array.isArray(matchers)
    ? matchers.flatMap(hooksOf).map(hook => hook?.command).filter(command => typeof command === 'string') : [];
  for (const [event, matchers] of Object.entries(before ?? {})) {
    const kept = new Set(commands(after?.[event]));
    for (const command of commands(matchers)) {
      if (!kept.has(command)) lines.push(`${prefix}${escapeName(event)} hook: ${label(command)}`);
    }
  }
  if (typeof oldStatus?.command === 'string' && newStatus === undefined) {
    lines.push(`${prefix}status line: ${label(oldStatus.command)}`);
  }
  if (JSON.stringify(oldRest) !== JSON.stringify(newRest)) lines.push(`${prefix}other Devflow settings`);
  return lines;
}

async function removeScopeSettings(
  scope: UninstallScope,
  paths: ScopeInstallPaths,
  verbose: boolean,
  {
    mode = 'hooks', preview, stillHeld,
    mayChange = scope === 'local' ? legacyLocalChangeGuard(paths, 'settings.json not edited') : changeUserOwned,
  }: { mode?: SettingsRemoval; preview?: string[]; stillHeld?: () => boolean; mayChange?: ChangeGuard } = {},
): Promise<boolean> {
  const { settingsPath } = getInstallTarget(paths.claudeDir);
  let checkFailed = false;
  const onError = () => { checkFailed = true; p.log.warn(`Could not check settings.json (${scope}).`); };
  if (!await mayChange(settingsPath, onError)) return !checkFailed;
  const read = await readRegularFileBytes(settingsPath, MAX_PREFLIGHT_FILE_BYTES);
  if (!read.ok) {
    if (read.code === 'ENOENT') return true;
    p.log.warn(`Could not read settings.json (${scope}).`);
    return false;
  }
  const original = jsonFileText(read.bytes.toString('utf8'));
  try {
    const { devflowDir } = paths;
    const state = mode === 'full' && await mayChange(path.join(devflowDir, 'proxy.json')) && await proxyJsonExists(devflowDir)
      ? await readProxyState(devflowDir) : undefined;
    let content = await stripScopeSettings(original, mode, state?.ok ? state.value.port : undefined);
    if (path.sep === path.win32.sep && scope === 'user' && mode === 'full' && await mayChange(path.join(devflowDir, 'manifest.json'))) {
      const saved = (await readManifest(devflowDir, { heal: false, allowUnknownVersion: true }))?.windowsTmpdir;
      if (saved !== undefined) {
        const settings = JSON.parse(content) as Settings;
        const updated = removeWindowsTmpdir(settings, saved);
        if (updated !== settings) content = JSON.stringify(updated, null, 2) + '\n';
      }
    }
    if (content === original) return true;
    if (preview !== undefined) {
      for (const line of settingsRemovalLines(original, content, scope)) preview.push(line);
    } else {
      if (!await mayChange(settingsPath, onError)) return !checkFailed;
      if (stillHeld === undefined) await writeTargetSettings(settingsPath, content);
      else if (!stillHeld() || !await writeTargetSettings(settingsPath, content, stillHeld)) return false;
      if (verbose) p.log.success(mode === 'ambient' ? 'Ambient mode hooks removed from settings.json'
        : `Devflow hooks removed from settings.json (${scope})`);
    }
    return true;
  } catch {
    p.log.warn(`Could not update settings.json (${scope}). Fix the file or its permissions, then retry the uninstall.`);
    return false;
  }
}

type FullUninstallOutcome = 'complete' | 'deferred' | 'failed' | 'incomplete';

/**
 * FULL PHASE (per scope): revert agent model overrides, remove all Devflow
 * assets from the scope, then perform scope-appropriate devflowDir cleanup.
 *
 * Local scope: remove only install artifacts — project data (memory, curation,
 *   docs, features) is always preserved under the git root.
 * User scope: interactive TTY with user-authored content → confirm before wiping
 *   ~/.devflow/; non-interactive or no user content → artifacts-only.
 *
 * @param opts.scope            - 'user' or a legacy 'local' install.
 * @param opts.claudeDir        - Target Claude Code directory for this scope.
 * @param opts.devflowDir       - Devflow data directory for this scope.
 * @param opts.devflowScriptsDir - scripts/ sub-directory of this scope.
 * @param opts.verbose          - Whether to emit verbose log lines.
 * @param opts.keepDocs         - When true, suppresses the full-dir prompt (artifacts-only).
 * @param opts.isTTY            - Whether the session is interactive. Injected rather than
 *   read from process.stdin so the prompt gate is an explicit input (matching
 *   resolveDevflowDirCleanup) instead of an ambient global a test cannot control.
 * @param opts.confirm          - The prompt for the full-dir wipe (default `p.confirm`).
 */
export async function runFullPhaseForScope(opts: {
  scope: UninstallScope;
  claudeDir: string;
  devflowDir: string;
  devflowScriptsDir: string;
  verbose: boolean;
  keepDocs: boolean;
  isTTY: boolean;
  confirm?: ConfirmPrompt;
  wipeEntryCap?: number;
  assets?: UninstallPlan;
  localAssets?: UninstallPlan;
  localHandle?: ProxyUpdateLock;
}): Promise<FullUninstallOutcome> {
  const { scope, claudeDir, devflowDir, devflowScriptsDir, verbose, keepDocs, isTTY } = opts;
  const assets = opts.assets ?? (await prepareScopes([{ scope, claudeDir, devflowDir }], false))?.get(scope)?.assets;
  if (assets === undefined) return 'failed';
  const confirm: ConfirmPrompt = opts.confirm ?? p.confirm;
  const purgeProjects = scope === 'user' && isTTY && !keepDocs
    ? await chooseArchivePurge(devflowDir, confirm)
    : new Set<string>();
  // A legacy local install must not read or change files through links.
  const mayChange = assets.mayRead;

  const agentsInstallDir = path.join(claudeDir, 'agents', 'devflow');
  const allowedWhileDeferred = deferredGuard(opts);

  const removeSettings = (handle?: ProxyUpdateLock): Promise<boolean> =>
    removeScopeSettings(scope, { claudeDir, devflowDir }, verbose, { mode: 'full', stillHeld: handle?.stillHeld, mayChange });

  /** @D-PROVIDER-CLEANUP-OWNER A deferred uninstall must not touch the live writer's inputs or outputs. */
  const assetGuard = (handle?: ProxyUpdateLock, defer = false): ChangeGuard => async (target, onError) => {
    if (!(await mayChange(target, onError))) return false;
    if (handle !== undefined && !handle.stillHeld()) return false;
    return !defer || allowedWhileDeferred(target);
  };
  const remove = async (handle?: ProxyUpdateLock, defer = false, wipe = false): Promise<boolean> => {
    const guard = assetGuard(handle, defer);
    // Revert only surviving agents in real folders.
    if (!defer && await guard(agentsInstallDir) && !(await isUnrealFolder(agentsInstallDir))) {
      const mappingPath = path.join(devflowDir, 'agent-models.json');
      if (await guard(mappingPath) && await fs.access(agentsInstallDir).then(() => true, () => false)) {
        const reapply = { installDir: agentsInstallDir, devflowDir, linkPolicy: 'skip' as const,
          includeAgent: (name: string) => !assets.removesAgent(name),
          onWarning: (msg: string) => { if (verbose) p.log.warn(msg); },
        };
        const result = handle?.devflowDir === path.resolve(devflowDir)
          ? await reapplyAgentMappingLocked(handle, { ...reapply, proxyEnabled: false })
          : await revertExternalAgents(reapply);
        if (result.failed.length > 0 && !verbose) p.log.warn('Cannot reapply the saved agent mapping.');
      }
    }
    if (!await assets.remove(guard, wipe)) return false;
    if (await guard(devflowScriptsDir)) {
      try {
        await fs.rm(devflowScriptsDir, { recursive: true, force: true });
        if (verbose) p.log.success('Removed Devflow scripts');
      } catch {
        p.log.warn(`Could not remove ${escapeName(devflowScriptsDir)}.`);
        if (process.platform === 'win32') return false;
      }
    }
    if (wipe && handle !== undefined) return wipeDevflowChildren(handle, opts.localAssets?.backupRun());
    return removeDevFlowInstallArtifacts(devflowDir, verbose, guard, defer ? undefined : handle);
  };

  const saveLocalCopies = async (handle?: ProxyUpdateLock): Promise<boolean> => {
    const local = opts.localAssets;
    if (local === undefined) return true;
    return local.saveCopies(process.platform === 'win32' && handle !== undefined
      ? async (file, onError) => await local.mayRead(file, onError) && handle.stillHeld()
      : undefined);
  };

  const deferRemoval = async (
    handle?: ProxyUpdateLock, state: 'busy' | 'unknown' = 'busy', archiveChecked = false,
  ): Promise<FullUninstallOutcome> => {
    if (!archiveChecked && (!await saveLocalCopies(handle) || !await assets.saveCopies(assetGuard(handle, true)))) return 'failed';
    if (!archiveChecked && (await beginArchiveUninstall(devflowDir, handle?.stillHeld)).kind === 'failed') return 'failed';
    await remove(handle, true);
    p.log.warn(state === 'unknown' ? DOCTOR_UNKNOWN_MESSAGE :
      'A routing check is still running; run devflow uninstall again after it ends.');
    return 'deferred';
  };

  const lockFailure = async (
    failure: Extract<Awaited<ReturnType<typeof withProxyUpdateLock>>, { ok: false }>,
  ): Promise<FullUninstallOutcome> => {
    if (failure.error === 'busy') return deferRemoval();
    // A linked root cannot take the update lock. Show the archive refusal if it applies.
    const inspected = failure.error === 'unverified' ? await inspectArchiveUninstall(devflowDir) : undefined;
    p.log.error(inspected?.kind === 'failed' ? inspected.message : proxyUpdateLockMessage(failure));
    return 'failed';
  };

  const reportLoss = (handle: ProxyUpdateLock, status: FullUninstallOutcome): FullUninstallOutcome => {
    if (process.platform !== 'win32' || handle.stillHeld()) return status;
    p.log.error('Uninstall ran in part. Devflow no longer holds the update lock. Run `devflow uninstall` again.');
    return 'failed';
  };

  const applyRemoval = async (handle: ProxyUpdateLock, wipe: boolean): Promise<FullUninstallOutcome> => {
    // The wipe covers only the user scope, never edits from a separate local install.
    if (!await saveLocalCopies(handle) || (!wipe && !await assets.saveCopies(assetGuard(handle)))) return 'failed';
    let copyDir: string | null = null;
    if (!wipe) {
      try {
        copyDir = await saveUninstallCopy(devflowDir, getInstallTarget(claudeDir).settingsPath);
      } catch (error) {
        p.log.error(`Could not save a copy of your choices, so nothing was removed: ${error instanceof Error ? error.message : error}`);
        return 'failed';
      }
    }
    const archive = await beginArchiveUninstall(devflowDir, handle.stillHeld);
    if (archive.kind === 'failed') return 'failed';
    const marker = peekDoctorMarker(devflowDir);
    if (marker !== 'free') return deferRemoval(handle, marker, true);
    if (archive.kind === 'ready' && !await cleanArchiveProjects(archive, devflowScriptsDir, purgeProjects, handle.stillHeld)) return 'failed';
    // Keep proxy.json and the archive bundle on a settings error so a retry can use them.
    if (!await removeSettings(handle)) return 'failed';
    if (archive.kind === 'ready' && !await removeArchiveInstall(archive, handle.stillHeld)) return 'failed';
    const cleanup = cleanupProviderState(handle, devflowDir, 'uninstall');
    if (process.platform === 'win32' && !handle.stillHeld()) return 'failed';
    if (cleanup !== 'done') return deferRemoval(handle, cleanup, true);
    const removed = await remove(handle, false, wipe);
    if (!handle.stillHeld()) return process.platform === 'win32' ? 'failed' : deferRemoval(undefined, 'busy', true);
    if (!removed) return 'incomplete';
    if (copyDir !== null) p.log.info(`Your choices are saved in ${copyDir}. To come back to them, run \`devflow init\`.`);
    return 'complete';
  };

  if (scope === 'local') {
    const handle = opts.localHandle;
    if (opts.localAssets === undefined && !await assets.saveCopies(handle === undefined ? undefined : assetGuard(handle))) return 'failed';
    if (!await removeSettings(handle)) return 'failed';
    if (!await remove(handle)) return 'incomplete';
    p.log.info('Local project data (memory, curation, features, docs) preserved');
    return 'complete';
  }

  const wipeInventory = () => assets.wipeInventory(
    userContentPaths(devflowDir).map(({ relPath }) => path.join(devflowDir, relPath)), opts.wipeEntryCap,
  );

  // An install may have assets but no state directory. Use the same lock even then.
  const created = await fs.mkdir(devflowDir, { mode: 0o700 }).then(() => true, () => false);
  const plan = await withProxyUpdateLock(devflowDir, { wait: 'bounded' }, async handle => {
    // Inspect without deleting. A full wipe needs confirmation and a fresh check.
    const marker = peekDoctorMarker(devflowDir);
    if (marker !== 'free') return { status: reportLoss(handle, await deferRemoval(handle, marker)) };
    const userContent = await enumerateUserDevFlowContent(devflowDir);
    if (resolveDevflowDirCleanup({ isTTY, userContent, devflowDir, homeDir: os.homedir(), keepDocs }) === 'prompt') {
      const { dev, ino } = await fs.lstat(devflowDir);
      return { status: 'confirm' as const, userContent, dev, ino, inventory: await wipeInventory() };
    }
    const status = reportLoss(handle, await applyRemoval(handle, false));
    if (status === 'complete' && !isTTY && userContent.length > 0) {
      p.log.info(`${devflowDir} preserved (non-interactive mode — removing scripts and install artifacts only)`);
    }
    return { status };
  });
  if (!plan.ok) {
    const status = await lockFailure(plan);
    if (created && status === 'failed') await removeEmptyDevflowRoot(devflowDir);
    return status;
  }
  if (plan.value.status !== 'confirm') {
    if (created && plan.value.status !== 'deferred') await removeEmptyDevflowRoot(devflowDir);
    return plan.value.status;
  }

  const { userContent, dev, ino, inventory } = plan.value;
  p.log.info(`User-authored content in ${devflowDir}:`);
  for (const item of userContent) p.log.info(`  ${item}`);
  if (assets.wipePaths.length > 0) {
    p.log.info('A yes also deletes these, with no copy:');
    for (const file of assets.wipePaths) p.log.info(`  ${escapeName(file)}`);
  }
  const answer = await confirm({
    message: `Remove entire ${devflowDir}? This deletes everything in this folder, even items not listed above.`,
    initialValue: false,
  });

  const applied = await withProxyUpdateLock(devflowDir, { wait: 'bounded' }, async handle => {
    let wipe = false;
    if (answer === true) {
      const current = await fs.lstat(devflowDir).catch(() => null);
      const contents = await enumerateUserDevFlowContent(devflowDir);
      const latest = await wipeInventory();
      wipe = inventory !== null && latest === inventory && current?.dev === dev && current.ino === ino &&
        contents.length === userContent.length && contents.every((entry, index) => entry === userContent[index]);
      if (!wipe) {
        const reason = inventory === null || latest === null ? 'could not check every file' : 'files changed while the question waited';
        p.log.info(`${escapeName(devflowDir)} stays: ${reason}`);
      }
    }
    const status = reportLoss(handle, await applyRemoval(handle, wipe));
    if (status === 'complete' && answer !== true) {
      const reason = p.isCancel(answer) ? 'full removal cancelled; ' : '';
      p.log.info(`${devflowDir} preserved (${reason}removing scripts and install artifacts only)`);
    }
    return { status, wipe };
  });
  if (!applied.ok) return lockFailure(applied);
  if (applied.value.status === 'complete' && applied.value.wipe && !opts.localAssets?.backupRun() &&
    !await archiveLstat(path.join(devflowDir, ARCHIVE_DIR)).catch(() => true) &&
    !await archiveLstat(path.join(devflowDir, RELAY_PID_FILE)).catch(() => true)) {
    const removal = await removeEmptyDevflowRoot(devflowDir);
    if (removal === 'removed') p.log.success(`${devflowDir} removed`);
    if (removal === 'failed' && process.platform === 'win32') return 'failed';
  }
  return applied.value.status;
}

const ARCHIVE_DIR = 'archive';
const MAX_ARCHIVE_ENTRIES = 4096;
// Match the name made by the consent writer, including the full UUID and end of the name.
const CONSENT_TEMP = /^consent\.json\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp(?![\s\S])/u;
const archivePathText = (value: string) => describeEchoedValue(value, 4096);
const archiveStoreStays = (store: RetainedArchiveStore): string =>
  `The store stays: ${formatArchiveStore(store)}. Deletion of the clone deletes it too. To delete it later, delete this folder.`;

const ARCHIVE_MCP_CHECK = 'Run `claude mcp get archive` in that folder. ' +
  'If a local entry still points to the old Devflow `archive.mjs` script, run `claude mcp remove archive -s local`.';

function manualArchiveProjectCleanup(packageSpec: string, root: string): string {
  return `In ${archivePathText(root)}, run: npx ${packageSpec} uninstall. ` +
    'If the hooks stay, remove only the entries for the old Devflow `archive.mjs` script from `.claude/settings.local.json`. ' +
    ARCHIVE_MCP_CHECK;
}

const archiveProjectGone = (packageSpec: string) => (root: string): string =>
  `The project folder at ${archivePathText(root)} does not exist. If it comes back, check its archive hooks and MCP entry. ` +
  manualArchiveProjectCleanup(packageSpec, root);

interface ArchiveUninstallPlan {
  readonly dir: string;
  readonly artifacts: readonly string[];
  readonly consentTemps: readonly string[];
  readonly projects: readonly string[];
  /** The npm name of the archive, with the selected version when it is valid. */
  readonly packageSpec: string;
  readonly bundle: string;
  readonly selectedDir: string | undefined;
  readonly consentPath: string;
  readonly hasConsent: boolean;
  readonly hasConsentLock: boolean;
  readonly keepsConsent: boolean;
}

type ArchiveUninstallInspection = { kind: 'none' } | { kind: 'failed'; message: string } |
  { kind: 'plan'; plan: ArchiveUninstallPlan };

async function archiveLstat(target: string) {
  try { return await fs.lstat(target); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function inspectArchiveUninstall(devflowDir: string): Promise<ArchiveUninstallInspection> {
  const dir = path.join(devflowDir, ARCHIVE_DIR);
  try {
    // Without an archive folder there is nothing to clean, also in a linked Devflow folder.
    const stat = await archiveLstat(dir);
    if (stat === undefined) return { kind: 'none' };
    if ((await archiveLstat(devflowDir))?.isSymbolicLink()) {
      return { kind: 'failed', message: `Replace the symbolic link at ${archivePathText(devflowDir)} with a regular directory to clean up the archive. Then run uninstall again.` };
    }
    if (!stat.isDirectory()) return { kind: 'failed', message: `The archive needs a regular folder at ${archivePathText(dir)}.` };
    const consent = loadArchiveConsent();
    if (!consent.ok) return { kind: 'failed', message: 'Archive scripts are not available.' };
    if (process.platform === 'win32' && await archiveLstat(consent.value.consentPath(devflowDir)) === undefined) {
      return { kind: 'none' };
    }
    const runtime = loadArchiveRuntime();
    if (!runtime.ok) return { kind: 'failed', message: 'Archive scripts are not available.' };
    const selected = consent.value.readConsent(devflowDir);
    if (!selected.ok) {
      return { kind: 'failed', message: `The archive consent file is invalid. Delete ${archivePathText(consent.value.consentPath(devflowDir))}. ` +
        'Then run uninstall again. Archive hooks in your projects can stay.' };
    }
    const entries = await fs.readdir(dir, { withFileTypes: true });
    if (entries.length > MAX_ARCHIVE_ENTRIES) return { kind: 'failed', message: 'The archive folder has too many entries.' };
    const artifacts = entries.filter(entry => entry.isDirectory() && (
      entry.name === 'compile-cache' ||
      entry.name.startsWith('.stage-') || runtime.value.isArchiveVersion(entry.name)
    )).map(entry => path.join(dir, entry.name));
    const hasConsent = selected.value.kind === 'valid';
    const projects = Object.entries(hasConsent ? selected.value.consent.projects : {});
    const bundle = hasConsent ? selected.value.consent.bundle : '';
    const validVersion = runtime.value.isArchiveVersion(bundle);
    return { kind: 'plan', plan: {
      packageSpec: validVersion ? `${ARCHIVE_PACKAGE}@${bundle}` : ARCHIVE_PACKAGE,
      selectedDir: validVersion ? path.join(dir, bundle) : undefined,
      dir, artifacts, bundle, projects: projects.map(([key]) => key), consentPath: consent.value.consentPath(devflowDir),
      consentTemps: entries.filter(entry => entry.isFile() && CONSENT_TEMP.test(entry.name)).map(entry => path.join(dir, entry.name)),
      hasConsent,
      hasConsentLock: entries.some(entry => entry.name === 'consent.lock' && entry.isDirectory()),
      keepsConsent: projects.some(([, entry]) => entry.state === 'no'),
    } };
  } catch {
    return { kind: 'failed', message: `Could not inspect the archive folder at ${archivePathText(dir)}.` };
  }
}

/** The projects whose stores to delete. Ask only when a store exists; the default keeps them. */
async function chooseArchivePurge(devflowDir: string, confirm: ConfirmPrompt): Promise<ReadonlySet<string>> {
  const inspection = await inspectArchiveUninstall(devflowDir);
  if (inspection.kind !== 'plan') return new Set();
  const withStores = inspection.plan.projects.filter(key => inspectArchiveProjectPath(key) === 'ready')
    .map(key => ({ key, stores: retainedArchiveStores({ key, root: path.dirname(key) }) }))
    .filter(({ stores }) => stores.length > 0);
  if (withStores.length === 0) return new Set();
  for (const { stores } of withStores) {
    stores.forEach((store, index) => p.log.info(`${index === 0 ? 'Store for this purge' : 'Older store that stays'}: ${formatArchiveStore(store)}.`));
  }
  p.log.info('All worktrees of each clone share its stores.');
  const answer = await confirm({ message: 'Delete the archive stores and their saved sessions?', initialValue: false });
  return new Set(answer === true ? withStores.map(({ key }) => key) : []);
}

/** With `asksForStores`, uninstall offers to delete the first store of each project, as in `chooseArchivePurge`. */
async function previewArchiveUninstall(plan: ArchiveUninstallPlan, asksForStores: boolean): Promise<{ lines: string[]; keepsScripts: boolean }> {
  const lines: string[] = [];
  let keepsScripts = false;
  let storesStay = false;
  let projectGone = false;
  for (const key of plan.projects) {
    const root = path.dirname(key);
    const state = inspectArchiveProjectPath(key);
    if (state === 'gone') {
      lines.push(archiveProjectGone(plan.packageSpec)(root));
      projectGone = true;
      continue;
    }
    if (state !== 'ready') {
      lines.push(`${archivePathText(root)} (archive cleanup cannot find or check this project)`);
      keepsScripts = true;
      continue;
    }
    const code = path.join(key, ARCHIVE_CODE);
    if ((await archiveLstat(code).catch(() => undefined))?.isFile()) lines.push(`${archivePathText(code)} (remove after archive cleanup)`);
    const stores = retainedArchiveStores({ key, root });
    storesStay ||= stores.length > 0;
    lines.push(...stores.map((store, index) =>
      asksForStores && index === 0 ? `${formatArchiveStore(store)} (if confirmed)` : archiveStoreStays(store)));
  }
  const consentStays = plan.keepsConsent || storesStay || projectGone || keepsScripts;
  const removal = keepsScripts ? 'kept: archive cleanup cannot complete' : 'remove after archive cleanup';
  lines.push(...[...plan.artifacts, ...plan.consentTemps].map(artifact => `${archivePathText(artifact)} (${removal})`));
  if (plan.hasConsentLock) lines.push(`${archivePathText(path.join(plan.dir, 'consent.lock'))} (remove if stale)`);
  if (plan.hasConsent) lines.push(`${archivePathText(plan.consentPath)} (${consentStays ? 'kept' : removal})`);
  lines.push(`${archivePathText(plan.dir)} (${consentStays ? 'kept' : 'remove if empty after archive cleanup'})`);
  return { lines, keepsScripts };
}

interface ArchiveUninstallReady {
  readonly kind: 'ready';
  readonly ctx: ArchiveContext;
  readonly plan: ArchiveUninstallPlan;
  readonly staleMarkers: readonly string[];
}

async function beginArchiveUninstall(
  devflowDir: string, stillHeld?: () => boolean, mode: 'apply' | 'preview' = 'apply',
): Promise<ArchiveUninstallReady | { kind: 'none' } | { kind: 'failed' }> {
  const inspected = await inspectArchiveUninstall(devflowDir);
  const fail = (message: string) => { p.log.error(message); return { kind: 'failed' } as const; };
  if (inspected.kind === 'none') return inspected;
  if (inspected.kind === 'failed') return fail(inspected.message);
  if (stillHeld?.() === false) return { kind: 'failed' };
  const ctx = loadArchiveContext(devflowDir, process.cwd());
  if (ctx === undefined) return fail('Archive scripts are not available.');
  const { plan } = inspected;
  // A setup creates its marker before it reads consent. Record off before the scan.
  if (mode === 'apply') {
    const change = ctx.consent.machineOff(devflowDir);
    if (!change.ok) return fail(`Could not save archive consent (${change.error}).`);
  } else {
    const blocker = ctx.consent.consentLockBlocker(devflowDir);
    if (blocker !== undefined) return fail(`Could not lock archive consent (${blocker}). Run uninstall again.`);
  }
  const markers = ctx.setup.listArchiveSetupMarkers(devflowDir);
  if (!markers.ok) return fail(`Could not check archive setup (${markers.error}). Run uninstall again.`);
  if (markers.value.live.length > 0) return fail('An archive setup is running. Run uninstall again after it ends.');
  return { kind: 'ready', ctx, plan, staleMarkers: markers.value.stale };
}

async function cleanArchiveProjects(
  { ctx, plan }: ArchiveUninstallReady, scripts: string, purgeProjects: ReadonlySet<string>, stillHeld: () => boolean,
): Promise<boolean> {
  try {
    const lib = path.join(scripts, 'lib');
    const launcherPaths = [ctx.dir, scripts, path.join(scripts, 'archive.mjs'), lib,
      path.join(lib, 'archive-consent.cjs'), path.join(lib, 'archive-runtime.cjs')];
    const linked = plan.projects.length > 0 ? await firstSymbolicLink(launcherPaths) : null;
    if (!stillHeld()) return false;
    if (linked !== null) {
      p.log.error(`Archive cleanup refused the symbolic link at ${archivePathText(linked)}.`);
      return false;
    }
    if (!await repairArchiveForUninstall(ctx, plan, stillHeld) || !stillHeld()) return false;
    if (readInactiveArchiveProjects(ctx, plan) === undefined) return false;
    return cleanDisabledArchiveProjects(ctx, {
      purgeProjects, retainedStoreMessage: archiveStoreStays, goneProjectMessage: archiveProjectGone(plan.packageSpec),
    }) === 0;
  } catch {
    p.log.error(`Could not clean up archive projects for ${archivePathText(plan.dir)}.`);
    return false;
  }
}

async function repairArchiveForUninstall(ctx: ArchiveContext, plan: ArchiveUninstallPlan, stillHeld: () => boolean): Promise<boolean> {
  const projects = plan.projects.filter(key => inspectArchiveProjectPath(key) === 'ready');
  if (projects.length === 0) return true;
  const installed = ctx.runtime.checkInstalledArchive(ctx.dir, plan.bundle);
  if (installed.ok) return true;
  if (typeof installed.error === 'object') { p.log.error(formatArchiveError(installed.error)); return false; }
  let cause: string = installed.error;
  if (installed.error === 'MISSING_BIN') {
    const source = await resolveArchivePackage();
    if (!stillHeld()) return false;
    if (!source.ok) cause += `; ${formatArchiveError(source.error)}`;
    else if (source.value.version !== plan.bundle) cause += `; the installed package has version ${source.value.version}`;
    else {
      const repaired = installArchiveBundle(ctx.dir, source.value);
      if (repaired.ok) return true;
      cause += `; ${formatArchiveError(repaired.error)}`;
    }
  }
  p.log.error(`Could not use the selected archive bundle (${cause}).`);
  for (const key of projects) p.log.info(manualArchiveProjectCleanup(plan.packageSpec, path.dirname(key)));
  if (plan.keepsConsent) p.log.warn('If you delete the consent file, recorded refusals are lost. To keep them, first install the selected package version.');
  p.log.info(`After project cleanup, delete ${archivePathText(plan.consentPath)}. Then run devflow uninstall again.`);
  return false;
}

async function removeArchiveInstall(archive: ArchiveUninstallReady, stillHeld: () => boolean): Promise<boolean> {
  const { ctx, plan } = archive;
  try {
    if (!stillHeld() || !await removeInactiveArchive(archive, stillHeld)) return false;
    if (!stillHeld() || await firstSymbolicLink([ctx.dir, plan.dir])) return false;
    if ((await fs.readdir(plan.dir)).length === 0) await fs.rmdir(plan.dir);
    return true;
  } catch {
    p.log.error(`Could not remove archive files at ${archivePathText(plan.dir)}.`);
    return false;
  }
}

function readInactiveArchiveProjects(ctx: ArchiveContext, plan: ArchiveUninstallPlan) {
  const after = ctx.consent.readConsent(ctx.dir);
  const selected = after.ok && after.value.kind === 'valid' ? after.value.consent : undefined;
  const projects = Object.entries(selected?.projects ?? {});
  if (!after.ok || (selected?.bundle ?? '') !== plan.bundle || selected?.all || projects.length !== plan.projects.length ||
    projects.some(([key, entry]) => entry.state === 'on' || !plan.projects.includes(key))) {
    p.log.error('Archive consent changed during cleanup. Run uninstall again.');
    return undefined;
  }
  return projects;
}

/** Keep the consent lock from the last check through removal. Never delete a new selection or grant. */
async function removeInactiveArchive(archive: ArchiveUninstallReady, stillHeld: () => boolean): Promise<boolean> {
  const { ctx, plan } = archive;
  const lock = ctx.consent.acquireConsentLock(ctx.dir);
  if (!lock.ok) {
    p.log.error(`Could not lock archive consent (${lock.error}). Run uninstall again.`);
    return false;
  }
  try {
    const projects = readInactiveArchiveProjects(ctx, plan);
    if (projects === undefined) return false;
    const keepsConsent = plan.keepsConsent || projects.some(([, entry]) => entry.state === 'no') ||
      plan.projects.some(key => archiveStoreExists(key) || inspectArchiveProjectPath(key) === 'gone');
    return await removeArchiveFiles(archive, keepsConsent, () => stillHeld() && lock.value.stillHeld());
  } finally {
    lock.value.release();
  }
}

/** Delete what the plan names. Stop when the lock is lost or a project or folder is no longer usable. */
async function removeArchiveFiles(
  { ctx, plan, staleMarkers }: ArchiveUninstallReady, keepsConsent: boolean, stillHeld: () => boolean,
): Promise<boolean> {
  const roots = [ctx.dir, plan.dir];
  for (const key of plan.projects) {
    const state = inspectArchiveProjectPath(key);
    if (!stillHeld() || (state !== 'ready' && state !== 'gone')) return false;
    if (state === 'ready' && !clearArchiveNotice(key)) return false;
  }
  for (const artifact of plan.artifacts) {
    if (artifact === plan.selectedDir) continue;
    if (await firstSymbolicLink(roots)) return false;
    const stat = await archiveLstat(artifact);
    if (!stillHeld()) return false;
    if (stat?.isDirectory()) await fs.rm(artifact, { recursive: true, force: true });
  }
  for (const file of [...staleMarkers, ...plan.consentTemps, ...(keepsConsent ? [] : [plan.consentPath])]) {
    if (await firstSymbolicLink(roots)) return false;
    const stat = await archiveLstat(file);
    if (!stillHeld()) return false;
    if (stat?.isFile()) await fs.unlink(file);
  }
  if (plan.selectedDir !== undefined) {
    if (await firstSymbolicLink(roots)) return false;
    const selected = await archiveLstat(plan.selectedDir);
    if (!stillHeld()) return false;
    if (selected?.isDirectory()) await fs.rm(plan.selectedDir, { recursive: true, force: true });
  }
  return true;
}

/** @D-PROVIDER-CLEANUP-OWNER Keep the lock's parent until all recursive removals finish. */
async function wipeDevflowChildren(handle: ProxyUpdateLock, localRun?: string | null): Promise<boolean> {
  const keepRelayRecord = await reportRecordedRelay(handle.devflowDir);
  let complete = true;
  try {
    for (const name of await fs.readdir(handle.devflowDir)) {
      if (!handle.stillHeld()) return false;
      if (name === PROXY_UPDATE_LOCK_NAME || name === DOCTOR_MARKER_NAME || name === ARCHIVE_DIR) continue;
      if (name === RELAY_PID_FILE && keepRelayRecord) continue;
      if (name.startsWith(PROXY_UPDATE_LOCK_STALE_PREFIX) && !canRemoveMovedProxyLock(handle, name)) continue;
      try {
        const target = path.join(handle.devflowDir, name);
        if (name.toLowerCase() === BACKUP_ROOT_NAME && localRun) {
          // This run did not exist when the user chose to wipe the old backups.
          if (path.dirname(localRun) !== target || !await isRealDirectory(handle.devflowDir, name)) continue;
          for (const run of await fs.readdir(target)) {
            if (!handle.stillHeld()) return false;
            if (run !== path.basename(localRun)) await fs.rm(path.join(target, run), { recursive: true, force: true });
          }
        } else await fs.rm(target, { recursive: true, force: true });
      } catch {
        if (process.platform === 'win32') {
          p.log.warn(`Could not remove ${escapeName(path.join(handle.devflowDir, name))}.`);
          complete = false;
        } else p.log.warn('Could not remove an item from the Devflow folder.');
      }
    }
  } catch {
    p.log.warn('Could not list the Devflow folder for removal.');
    if (process.platform === 'win32') return false;
  }
  return complete;
}

async function removeEmptyDirectory(dir: string): Promise<'removed' | 'kept' | 'failed'> {
  try {
    await fs.rmdir(dir);
    return 'removed';
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (process.platform === 'win32' && (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST')) return 'kept';
    return 'failed';
  }
}

async function removeEmptyDevflowRoot(devflowDir: string): ReturnType<typeof removeEmptyDirectory> {
  const removal = await removeEmptyDirectory(devflowDir);
  if (removal !== 'removed') p.log.warn('The Devflow folder was not empty or could not be removed.');
  return removal;
}

/**
 * The project-data step of the cleanup phase: list what a confirmed cleanup removes
 * from `<gitRoot>/.devflow` and what it keeps, then remove on an explicit yes.
 *
 * D-UNINSTALL-CARVE-OUT: DEVFLOW_TRACKED_PATHS are never removed. `--keep-docs`,
 * a non-interactive run, a decline and a cancel all leave the directory untouched,
 * and a cancel continues the uninstall rather than exiting. The
 * directory itself is removed only when nothing tracked was in it.
 */
async function runProjectDataStep(
  plan: ProjectDataPlan,
  gates: { keepDocs: boolean; isTTY: boolean; confirm: ConfirmPrompt },
): Promise<boolean> {
  const shown = `${plan.dir}/`;
  if (plan.remove.length === 0) {
    p.log.info(plan.keepPaused.length === 0
      ? `${shown} preserved (holds only files shared via git)`
      : `${shown} preserved (holds only files shared via git, and ${entryList(plan.keepPaused)}, which stay: ${KEEP_PAUSED_REASON})`);
    return true;
  }
  if (gates.keepDocs) {
    p.log.info(`${shown} preserved (--keep-docs)`);
    return true;
  }
  if (!gates.isTTY) {
    p.log.info(`${shown} preserved (non-interactive mode)`);
    return true;
  }

  for (const line of formatProjectDataPlan(plan)) p.log.info(line);
  const answer = await gates.confirm({
    message: `Remove the project data listed above from ${shown}?`,
    initialValue: false,
  });
  if (!resolveProjectDataCleanup(answer)) {
    p.log.info(p.isCancel(answer)
      ? `${shown} preserved (prompt cancelled — continuing cleanup)`
      : `${shown} preserved`);
    return true;
  }

  // Each removal is non-fatal: a failure is reported and the remaining cleanup
  // steps (settings.json hooks above all) still run.
  const removed: ProjectDataEntry[] = [];
  const failed: string[] = [];
  for (const entry of plan.remove) {
    try {
      await fs.rm(path.join(plan.dir, entry.name), { recursive: true, force: true });
      removed.push(entry);
    } catch (err) {
      failed.push(`${entryLabel(entry)} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})`);
    }
  }
  if (plan.keep.length === 0 && plan.keepPaused.length === 0 && failed.length === 0) {
    // Nothing tracked was there: drop the now-empty directory. rmdir refuses a
    // directory something wrote into meanwhile, which is then left in place.
    const removal = await removeEmptyDirectory(plan.dir);
    if (process.platform === 'win32' && removal === 'failed') failed.push('Could not remove the empty folder');
  }
  if (removed.length > 0) p.log.success(`Removed from ${shown}: ${entryList(removed)}`);
  if (failed.length > 0) p.log.warn(`Could not remove from ${shown}: ${failed.join(', ')}`);
  if (plan.keep.length > 0) p.log.info(`Kept: ${entryList(plan.keep)}`);
  if (plan.keepPaused.length > 0) p.log.info(`Kept: ${entryList(plan.keepPaused)} (${KEEP_PAUSED_REASON})`);
  return failed.length === 0;
}

/**
 * CLEANUP PHASE: post-loop extras run only on full uninstall.
 *
 * Steps (all non-fatal, every interactive path gated on opts.isTTY):
 *   1. Project data under `<gitRoot>/.devflow`, minus DEVFLOW_TRACKED_PATHS
 *      (resolveProjectDataPlan; skipped outside a repo, in one rooted at HOME, and
 *      when `.devflow` is a symbolic link)
 *   2. .claudeignore
 *   3. settings.json — remove all Devflow hooks and flags
 *   4. Security deny list
 *   5. Safe-delete shell function
 *
 * This phase touches machine-wide state outside `cwd` — the user's settings.json
 * and shell profile — so both of its ambient inputs are injected: `cwd` (which now
 * also seeds the git-root lookup) and `isTTY`. Reading process.stdin.isTTY directly
 * would leave every destructive prompt gated on a global the caller cannot set,
 * which under a TTY test runner points the prompts at the developer's real files.
 *
 * @param opts.scopesToUninstall - Scopes processed by the scope loop. Steps 4 and 5
 *                                 edit machine-wide files under HOME, so they run
 *                                 only when this includes `user` — a legacy
 *                                 local-only cleanup skips machine settings
 *                                 (D-LEGACY-LOCAL-CLEANUP).
 * @param opts.keepDocs          - When true, the project-data and security prompts are suppressed.
 * @param opts.verbose           - Whether to emit verbose log lines.
 * @param opts.cwd               - Working directory the git root is resolved from; it
 *                                 locates `<gitRoot>/.devflow` and `.claudeignore`
 *                                 (the cwd itself is the `.claudeignore` fallback).
 * @param opts.isTTY             - Whether the session is interactive. Every confirm
 *                                 prompt in this phase is gated on it.
 */
export async function runCleanupPhase(opts: {
  scopesToUninstall: ReadonlyArray<UninstallScope>;
  keepDocs: boolean;
  verbose: boolean;
  cwd: string;
  isTTY: boolean;
  /** The full phase removes settings hooks with the other install artifacts. */
  settingsAlreadyRemoved?: boolean;
  /** The prompt every confirm in this phase goes through (default `p.confirm`). */
  confirm?: ConfirmPrompt;
  onSettingsFailure?: () => void;
}): Promise<boolean> {
  const { scopesToUninstall, keepDocs, verbose, cwd, isTTY } = opts;
  const confirm: ConfirmPrompt = opts.confirm ?? p.confirm;
  let complete = true;
  // Resolve the git root from the injected cwd, not process.cwd(): otherwise
  // .devflow/ resolves under `cwd` while .claudeignore resolves under the process
  // directory, and the two halves of this phase act on different repositories.
  const gitRoot = await getGitRoot(cwd);

  // 1. Project data under <gitRoot>/.devflow (D-UNINSTALL-CARVE-OUT)
  const projectData = await resolveProjectDataPlan({
    gitRoot,
    homeDir: getHomeDirectory(),
    machineDevflowDir: getDevFlowDirectory(),
  });
  if (projectData.kind === 'plan') {
    complete = await runProjectDataStep(projectData.plan, { keepDocs, isTTY, confirm });
  } else {
    const skipped = formatProjectDataSkip(projectData.reason, gitRoot);
    if (skipped !== null) p.log.info(skipped);
  }

  // 2. .claudeignore
  const claudeignore = await findClaudeignore(gitRoot, cwd);
  if (claudeignore !== null) {
    if (isTTY) {
      const removeClaudeignore = await confirm({
        message: '.claudeignore found. Remove it? (may contain custom rules)',
        initialValue: false,
      });

      if (!p.isCancel(removeClaudeignore) && removeClaudeignore) {
        await fs.rm(claudeignore, { force: true });
        p.log.success('.claudeignore removed');
      } else {
        p.log.info('.claudeignore preserved');
      }
    } else {
      p.log.info('.claudeignore preserved (non-interactive mode)');
    }
  }

  // 3. Settings hooks, when this phase runs on its own. Proxy teardown belongs to the full phase.
  if (!opts.settingsAlreadyRemoved) {
    for (const scope of scopesToUninstall) {
      const paths = await scopeInstallPaths(scope, gitRoot);
      if (paths !== null) await removeScopeSettings(scope, paths, verbose);
    }
  }

  // Steps 4 and 5 edit the user's settings.json and shell profile: a legacy
  // local-only uninstall stops here (D-LEGACY-LOCAL-CLEANUP).
  if (!scopesToUninstall.includes('user')) return complete;

  // 4. Security deny list
  const denyList = keepDocs ? null : await findDenyList();
  if (denyList !== null) {
    const locationLabel = denyList.label;
    const securityDecision = resolveSecurityRemovalDecision({ anySecurityPresent: true, keepDocs, isTTY });

    let shouldRemoveSecurity = false;

    if (securityDecision === 'prompt') {
      const removeDenyConfirm = await confirm({
        message: `Remove Devflow security deny list from ${locationLabel}?`,
        initialValue: false,
      });

      if (!p.isCancel(removeDenyConfirm) && removeDenyConfirm) {
        shouldRemoveSecurity = true;
      } else {
        p.log.info(`Security deny list preserved (${locationLabel})`);
      }
    } else if (securityDecision === 'preserve') {
      p.log.info(`Security deny list preserved (${locationLabel}, non-interactive mode)`);
    }

    if (shouldRemoveSecurity) {
      if (denyList.user && denyList.userJson !== null &&
          !await removeConfirmedUserDenyList(denyList.userSettingsPath, denyList.userJson)) {
        complete = false;
        opts.onSettingsFailure?.();
      }
      // Strip from managed settings (ENOENT-tolerant via removeManagedSettings)
      if (denyList.managedExists) {
        await removeManagedSettings(getPackageRoot(), verbose);
      }
    }
  }

  // 5. Safe-delete shell function
  const installedPaths = await findSafeDeleteProfiles();
  if (installedPaths.length > 0) {
    const files = installedPaths.join(' and ');
    if (isTTY) {
      const removeConfirmed = await confirm({
        message: `Remove safe-delete function from ${files}?`,
        initialValue: false,
      });

      if (!p.isCancel(removeConfirmed) && removeConfirmed) {
        for (const removal of await removeSafeDelete(installedPaths)) {
          if (removal.kind === 'removed') {
            p.log.success(`Safe-delete removed from ${removal.profilePath}`);
          } else {
            p.log.warn(`Could not remove safe-delete from ${removal.profilePath}: ${removal.reason}`);
            complete = false;
          }
        }
      } else {
        p.log.info('Safe-delete preserved in shell profile');
      }
    } else {
      p.log.info(`Safe-delete function preserved in ${files} (non-interactive mode)`);
    }
  }
  return complete;
}

/** A reinstall can change settings during the deny-list prompt. Never replace its settings with the preview. */
async function removeConfirmedUserDenyList(settingsPath: string, preview: string): Promise<boolean> {
  const { devflowDir } = getInstallationPaths();
  const created = await fs.mkdir(devflowDir, { mode: 0o700 }).then(() => true, () => false);
  const result = await withProxyUpdateLock(devflowDir, { wait: 'bounded' }, async handle => {
    const current = await readRegularFileBytes(settingsPath, MAX_PREFLIGHT_FILE_BYTES);
    const marker = peekDoctorMarker(devflowDir);
    if (marker === 'unknown') return 'unknown';
    if (!current.ok) return current.code === 'ENOENT' ? 'kept' : 'failed';
    if (jsonFileText(current.bytes.toString('utf8')) !== preview || marker !== 'free') return 'kept';
    const { json, removed } = stripUserDenyList(preview, DEVFLOW_HISTORICAL_DENY);
    if (!handle.stillHeld() || !await writeSettingsFileAtomic(settingsPath, json, handle.stillHeld)) return 'failed';
    p.log.success(`Security deny list removed from user settings (${removed.length} entries)`);
    return 'removed';
  });
  if (result.ok && result.value === 'unknown') p.log.warn(`The user deny list stays in place. ${DOCTOR_UNKNOWN_MESSAGE}`);
  else if (!result.ok && result.error === 'refused') p.log.warn(proxyUpdateLockMessage(result, 'diagnostic'));
  else if (!result.ok || result.value !== 'removed') p.log.warn('Could not confirm the change. The user deny list stays in place.');
  const rootRemoval = created ? await removeEmptyDevflowRoot(devflowDir) : 'kept';
  return result.ok && result.value !== 'failed' && rootRemoval !== 'failed';
}

export const uninstallCommand = new Command('uninstall')
  .description('Uninstall Devflow from Claude Code')
  .option('--keep-docs', 'Keep .devflow/ directory and project data')
  .option('--scope <type>', 'Uninstall from one scope only: user, or local to remove a legacy project-local install (default: auto-detect both)', /^(user|local)$/i)
  .option('--plugin <names>', 'Uninstall specific plugin(s), comma-separated (e.g., implement,code-review)')
  .option('--yes', 'Permit a full uninstall when there is no terminal')
  .option('--verbose', 'Show detailed uninstall output')
  .option('--dry-run', 'Show what would be removed without actually removing anything')
  .action(async (options) => {
    const dryRun = options.dryRun ?? false;

    p.intro(color.bgRed(color.white(dryRun ? ' Devflow Uninstall (dry run) ' : ' Uninstalling Devflow ')));

    const verbose = options.verbose ?? false;

    // Parse plugin selection
    let selectedPluginNames: string[] = [];
    // An empty list is an unknown plugin, never a full uninstall.
    if (options.plugin !== undefined) {
      // Friendly redirect for retired feature plugins (e.g. devflow-compliance → `devflow compliance`).
      // Strip retired names, emit the notice, and continue with the remaining plugins so that a
      // mixed list like `devflow-implement,devflow-compliance` still uninstalls devflow-implement.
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
      selectedPluginNames = selected;
      if (invalid.length > 0) {
        p.log.error(`Unknown plugin(s): ${invalid.join(', ')}`);
        p.log.info(`Valid plugins: ${DEVFLOW_PLUGINS.map(pl => pl.name).join(', ')}`);
        process.exit(1);
      }
    }

    const isSelectiveUninstall = selectedPluginNames.length > 0;
    const selectedPlugins = isSelectiveUninstall
      ? DEVFLOW_PLUGINS.filter(p => selectedPluginNames.includes(p.name))
      : [];

    // D-UNINSTALL-NEEDS-YES: with no terminal nobody can be asked, so only --yes permits the
    // removal of the whole install. The refusal comes after the read-only scope detection.
    const needsYes = !isSelectiveUninstall && !dryRun && !process.stdin.isTTY && options.yes !== true;

    // Determine which scopes to uninstall
    let scopesToUninstall: UninstallScope[] = [];
    const gitRoot = await getGitRoot();

    if (options.scope) {
      scopesToUninstall = [options.scope.toLowerCase() as UninstallScope];
      // A local-only uninstall with no repo-local install to act on stops here,
      // before its cleanup phase can reach the cwd — HOME, in a repo rooted there.
      if (scopesToUninstall[0] === 'local' && await scopeInstallPaths('local', gitRoot) === null) {
        p.log.error('No legacy project-local install here: not in a git repository, or the repository root holds the machine-wide install');
        process.exit(1);
      }
    } else {
      const { claudeDir } = getInstallTarget();
      const devflowDir = getDevFlowDirectory();
      if (await isDevFlowInstalled(claudeDir, devflowDir) || (!isSelectiveUninstall && await proxyJsonExists(devflowDir))) {
        scopesToUninstall.push('user');
      }

      const legacyPaths = gitRoot === null ? null : await legacyLocalInstallPaths(gitRoot);
      if (legacyPaths !== null && await isDevFlowInstalled(legacyPaths.claudeDir, legacyPaths.devflowDir, scopeChangeGuard('local', legacyPaths))) {
        scopesToUninstall.push('local');
      }

      if (scopesToUninstall.length === 0) {
        p.log.error('No Devflow installation found');
        p.log.info(`Checked user scope (${claudeDir}/) and legacy local scope (git-root/.claude/)`);
        const printFinish = (scope: UninstallScope) =>
          p.log.info(`Part of an earlier install is still here. To finish, run: npx devflow-kit uninstall --scope ${scope}`);
        if (await isRegularFile(getDevFlowDirectory(), 'manifest.json', true)) printFinish('user');
        if (legacyPaths !== null && await scopeChangeGuard('local', legacyPaths)(path.join(legacyPaths.devflowDir, 'manifest.json')) &&
            await isRegularFile(legacyPaths.devflowDir, 'manifest.json')) printFinish('local');
        process.exit(1);
      }

      if (scopesToUninstall.length > 1 && !dryRun && !needsYes) {
        if (process.stdin.isTTY) {
          const scopeChoice = await p.select({
            message: 'Found Devflow in multiple scopes. Uninstall from:',
            options: [
              { value: 'both', label: 'Both', hint: 'user + local' },
              { value: 'user', label: 'User scope', hint: `${claudeDir}/` },
              { value: 'local', label: 'Local scope', hint: 'git-root/.claude/' },
            ],
          });

          if (p.isCancel(scopeChoice)) {
            p.cancel('Uninstall cancelled.');
            process.exit(0);
          }

          if (scopeChoice !== 'both') {
            scopesToUninstall = [scopeChoice as UninstallScope];
          }
        } else {
          p.log.info('Multiple scopes detected, uninstalling from both...');
        }
      }
    }

    if (needsYes) {
      p.log.error('With no terminal, a full uninstall needs the --yes flag. Nothing was changed.');
      process.exit(1);
    }

    // === DRY RUN: show plan and exit ===
    if (dryRun) {
      const ok = await runDryRunPhase({ scopesToUninstall, isSelectiveUninstall, selectedPlugins, keepDocs: options.keepDocs });
      if (!ok) process.exitCode = 1;
      p.outro(color.dim('No changes made (dry run)'));
      return;
    }

    // Uninstall from each scope. The folders a selective uninstall refused are counted across the
    // scopes, so the last line can say the removal was done in part. A refusal is reported, not a
    // failure: the exit status stays 0, as it does for a legacy install whose links were skipped.
    const refusedFolders = new Set<string>();
    let incomplete = false;
    const both = scopesToUninstall.includes('local') && scopesToUninstall.includes('user');
    const scopes = await resolveScopes(both && !isSelectiveUninstall ? ['user', 'local'] : scopesToUninstall, gitRoot);
    const allowEmpty = isSelectiveUninstall && !removesAmbientPlugin(selectedPlugins);
    for (const { claudeDir } of scopes) {
      const checkedSettings = await readSettingsForUpdate(getInstallTarget(claudeDir).settingsPath, { beforeChanges: true, allowEmpty });
      if (!checkedSettings.ok) {
        p.log.error(checkedSettings.error);
        process.exitCode = 1;
        return;
      }
    }
    const plans = await prepareScopes(scopes, false, isSelectiveUninstall ? selectedPlugins : undefined, undefined,
      !isSelectiveUninstall && !options.keepDocs && process.stdin.isTTY ? gitRoot : null);
    if (plans === null) {
      process.exitCode = 1;
      return;
    }
    let copyFailed = false;
    const apply = async (handle?: ProxyUpdateLock): Promise<void> => {
      if (isSelectiveUninstall) {
        for (const { assets } of plans.values()) {
          const guard: ChangeGuard | undefined = handle === undefined ? undefined : async (file, onError) =>
            await assets.mayRead(file, onError) && handle.stillHeld();
          if (!await assets.saveCopies(guard)) {
            copyFailed = true;
            return;
          }
        }
      }
      const localAssets = both ? plans.get('local')?.assets : undefined;
      for (const { scope, claudeDir, devflowDir } of scopes) {
        if (handle?.stillHeld() === false) return;
        const prepared = plans.get(scope);
        if (prepared === undefined) continue;
        const devflowScriptsDir = path.join(devflowDir, 'scripts');

        if (scope === 'user') {
          p.log.step(`Uninstalling user scope (${claudeDir})`);
        } else {
          p.log.step('Uninstalling legacy local scope (git-root/.claude/)');
        }

        const scopeRefused = new Set<string>();
        if (isSelectiveUninstall) {
          const links = await runSelectivePhaseForScope({
            claudeDir,
            devflowDir,
            selectedPlugins,
            verbose,
            scope, prepared, handle,
          });
          if (links === null) {
            incomplete = true;
            break;
          }
          for (const folder of links.refusedFolders) {
            scopeRefused.add(folder);
            refusedFolders.add(folder);
          }
        } else {
          const outcome = await runFullPhaseForScope({
            scope, claudeDir, devflowDir, devflowScriptsDir, verbose, keepDocs: !!options.keepDocs, isTTY: !!process.stdin.isTTY,
            assets: prepared.assets, localAssets, localHandle: handle,
          });
          if (outcome !== 'complete') {
            incomplete = true;
            if (outcome === 'failed') break;
            continue;
          }
        }
        if (handle?.stillHeld() === false) return;

        const pluginLabel = isSelectiveUninstall
          ? ` (${selectedPluginNames.join(', ')})`
          : '';
        const removed = formatPluginRemovedLine(pluginLabel, scopeRefused.size);
        p.log[removed.level](removed.message);
      }
    };

    if (process.platform === 'win32' && (isSelectiveUninstall || !plans.has('user'))) {
      const devflowDir = getDevFlowDirectory();
      const created = await fs.mkdir(devflowDir, { mode: 0o700 }).then(() => true, () => false);
      let started = false;
      const lock = await withProxyUpdateLock(devflowDir, { wait: 'bounded' }, async handle => {
        started = true;
        await apply(handle);
        if (handle.stillHeld()) return;
        p.log.error('Uninstall ran in part. Devflow no longer holds the update lock. Run `devflow uninstall` again.');
        incomplete = true;
      });
      if (!lock.ok) {
        if (started) {
          p.log.error('Uninstall ran in part. Run `devflow uninstall` again.');
          incomplete = true;
        } else if (lock.error === 'refused') {
          p.log.error(proxyUpdateLockMessage(lock));
          incomplete = true;
        } else {
          await apply();
        }
      }
      if (created) await fs.rmdir(devflowDir).catch(() => { /* Leave backup copies in place. */ });
    } else {
      await apply();
    }

    // === CLEANUP EXTRAS (only for full uninstall) ===
    if (!incomplete && !copyFailed && !isSelectiveUninstall) {
      const complete = await runCleanupPhase({
        scopesToUninstall, keepDocs: !!options.keepDocs, verbose, cwd: process.cwd(), isTTY: !!process.stdin.isTTY,
        settingsAlreadyRemoved: true, onSettingsFailure: () => { incomplete = true; },
      });
      incomplete ||= process.platform === 'win32' && !complete;
    }
    if (incomplete || copyFailed) {
      process.exitCode = 1;
      if (incomplete) {
        if (process.platform === 'win32' && !isSelectiveUninstall) {
          for (const scope of scopesToUninstall) p.log.info(`To finish, run: npx devflow-kit uninstall --scope ${scope}`);
        }
        p.outro(color.yellow('Devflow uninstall did not complete.'));
      }
      return;
    }
    p.outro(formatUninstallOutro(refusedFolders.size));
  });
