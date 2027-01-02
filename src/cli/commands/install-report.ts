/**
 * Rendering for the post-install summary — pure functions that turn an
 * {@link InstallReport} into lines, logging nothing.
 *
 * Its own module rather than a section of init.ts because `devflow tracker --set`
 * renders the same overlay outcomes from a different command. A CLI command
 * importing a renderer out of a 2,450-line sibling couples two commands through
 * a file neither of them owns; both import from here instead (design review M5).
 */
import { isAbsolute, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import color from 'picocolors';

import { overlayUnitLabel, type InstallReport, type OverlayFailureState } from '../../targets/claude-code/installer.js';
import { escapeName, formatCappedList, type BackupSnapshot, type FailureRecord } from '../../targets/claude-code/install-backup.js';
import type { SecurityMode } from '../../targets/claude-code/post-install.js';
import { refusedFolderMessage, replacedLinkMessage } from '../../targets/claude-code/linked-folder.js';
import { SKILL_REFS_SKILL_NAME } from '../../core/mds-variants.js';
import { prefixSkillName, type PluginDefinition } from '../../core/plugins.js';
import { TRACKER_PROVIDERS, type TrackerProvider } from '../../core/tracker.js';
import { detectUpgrade, type ManifestData } from '../../core/manifest.js';
import type { ArchiveBundleError, KeptArchiveBundle } from '../../core/archive-bundle.js';
import { describeEchoedValue } from '../../core/echo-value.js';
import { ARCHIVE_LESSONS_LINE, ARCHIVE_NAME, ARCHIVE_STORAGE_LINE } from './archive-copy.js';
import { DEFAULT_GATE_LEVEL, MALFORMED_GATE_LEVEL_READS_AS, parseGateLevel } from '../../core/gate-level.js';
import type { SafeDeleteInfo } from '../../core/safe-delete.js';
import type { ProfileChange, ProfileRemoval, SafeDeleteState } from '../../core/safe-delete-install.js';
import { INIT_SETTINGS, MOVED_DEFAULT_SWITCHES } from './init-seed.js';
import type { CaptureCleanupResult } from './capture.js';
import type { InitAsk } from './prompt-io.js';

/** One line of post-install summary output, with the severity it should be logged at. */
export interface SummaryLine {
  level: 'success' | 'info' | 'warn';
  message: string;
}

const archiveOffLine = `${ARCHIVE_NAME}: off.`;

export function formatArchiveBundleKept({ saved, packaged, comparison }: KeptArchiveBundle, damaged: boolean, archiveOn: boolean): string {
  const savedName = `Archive ${describeEchoedValue(saved)}`;
  const outcome = archiveOn ? `${ARCHIVE_NAME} keeps ${savedName}.` : `${ARCHIVE_NAME} stays off. The saved version is ${savedName}.`;
  const packagedName = `Archive ${describeEchoedValue(packaged)}`;
  const reason = comparison === 'lower'
    ? `This DevFlow has the older ${packagedName}.`
    : `This DevFlow has ${packagedName} and does not know if both have the same limits.`;
  return `${outcome}${damaged ? ' The saved copy is damaged.' : ''} ${reason} To update DevFlow: npx devflow-kit@latest init`;
}

export function formatArchiveError(issue: ArchiveBundleError): string {
  if (typeof issue === 'object') return `Replace the symbolic link at ${describeEchoedValue(issue.path, 4096)} with a regular directory to use ${ARCHIVE_NAME}.`;
  if (issue === 'ARCHIVE_PACKAGE_UNAVAILABLE') return 'The archive package is not available.';
  if (issue === 'UNSUPPORTED_PLATFORM') return `${ARCHIVE_NAME} needs macOS or Linux.`;
  if (issue === 'UNSUPPORTED_NODE') return `${ARCHIVE_NAME} needs Node 22.22 or later.`;
  return `${ARCHIVE_NAME} is not available (${issue}). Run devflow init.`;
}

export function formatInitArchiveUnavailable(error: ArchiveBundleError, staysOn: boolean): SummaryLine[] {
  let reason: string;
  if (error === 'UNSUPPORTED_PLATFORM') reason = 'It needs macOS or Linux.';
  else if (error === 'UNSUPPORTED_NODE') reason = 'It needs Node.js 22.22 or later.';
  else if (error === 'ARCHIVE_PACKAGE_UNAVAILABLE' || error === 'MISSING_BIN') reason = 'Its package is not installed.';
  else reason = formatArchiveError(error);
  const off = `${archiveOffLine} ${reason}`;
  return [{ level: 'warn', message: staysOn
    ? `${reason}\n${ARCHIVE_NAME} stays on.\nTo turn it off: npx devflow-kit init --no-archive`
    : off.length <= 77 ? off : `${archiveOffLine}\n${reason}` }];
}

export function formatInitArchiveOutcome(outcome: 'ready' | 'not-ready' | 'no-project' | 'on' | 'off' | 'projects-only' | 'unchecked'): SummaryLine[] {
  if (outcome === 'unchecked') return [{ level: 'warn', message: `${ARCHIVE_NAME}: init could not check consent.` }];
  if (outcome === 'projects-only') return [{ level: 'info', message: `${ARCHIVE_NAME}: on for some projects only.` }];
  if (outcome === 'off') {
    return [{ level: 'info', message: `${archiveOffLine}\nTo turn it on: ${INIT_SETTINGS.archive.command}` }];
  }
  const readiness = {
    ready: 'This project is set up now, and its next session is stored.\nIn other projects, setup occurs at the first session.\nThe next session is stored.',
    'not-ready': 'This project is not ready.\nIn other projects, setup occurs at the first session.\nThe next session is stored.',
    'no-project': 'In each project, setup occurs at the first session.\nThe next session is stored.',
    on: '',
  }[outcome];
  return [
    { level: 'info', message: `${ARCHIVE_NAME}: on.\n${ARCHIVE_STORAGE_LINE}.\n${ARCHIVE_LESSONS_LINE}` },
    ...(readiness ? [{ level: 'info' as const, message: readiness }] : []),
    { level: 'info', message: 'To turn it off: npx devflow-kit archive --disable' },
  ];
}

export function formatNewSettingLine(setting: { label: string; command: string }, off: boolean): string {
  if (off) return `New and off: ${setting.label}. To turn it on: ${setting.command}`;
  return `New setting: ${setting.label}. To change it: ${setting.command}`;
}

export function formatNewFlagLine(flag: { label: string }): string {
  return `New and unchanged: ${flag.label}. To change it: npx devflow-kit flags`;
}

export function formatNewCommandLine(plugin: PluginDefinition): string {
  const name = shortPluginName(plugin.name);
  return `New and not installed: ${name}. To add it: npx devflow-kit init --plugin ${name}`;
}

export const REJECTED_MANIFEST_WARNING = 'Could not read the saved settings. Init uses start values when no saved value is available. Feature knowledge starts off.';

/** Name only registry keys, not the contents of the user's settings. */
export function formatFlagSettingsLine(keys: readonly string[], reset: boolean): string | null {
  if (keys.length === 0) return null;
  const label = reset ? 'Reset Claude Code settings' : 'Kept Claude Code settings set by hand';
  return `${label}: ${keys.join(', ')}.`;
}

/** First release with the new init flow. Set this to the release version before publication. */
export const INIT_FLOW_VERSION = '3.41.0';

/** Check for a saved version below the release and a running version at or above it. */
export function initFlowNoticeDue(prior: string | null, running: string | null, since = INIT_FLOW_VERSION): boolean {
  if (running === null || typeof prior !== 'string') return false;
  const next = detectUpgrade(running, since);
  return (next.isUpgrade || next.isSameVersion) && detectUpgrade(since, prior).isUpgrade;
}

export function formatClaudeignoreNotice(): SummaryLine[] {
  return [{ level: 'info', message:
    'Claude Code does not read .claudeignore, and this project has one.\n' +
    'Move your entries to Read deny rules in the Claude Code settings.',
  }];
}

/** Report moved defaults from the feature snapshot the run saved. */
export function formatDefaultSwitchLines(input: {
  readonly prior: string | null;
  readonly running: string | null;
  readonly reset: boolean;
  readonly manifestWritten: boolean;
  readonly saved: ManifestData['features'];
}): SummaryLine[] {
  if (input.reset || !input.manifestWritten || !initFlowNoticeDue(input.prior, input.running, '3.30.0')) return [];
  return MOVED_DEFAULT_SWITCHES.filter(({ key }) => input.saved[key]).map(({ label, disable }) => ({
    level: 'info', message: `${label} is on. New installs now start with it off. To turn it off: ${disable}`,
  }));
}

const shortPluginName = (name: string): string => name.replace('devflow-', '');

export const CUSTOMIZE_INIT = 'npx devflow-kit init --customize';

type InitFeatures = ManifestData['features'];

export function sameInitFeatures(prior: InitFeatures, saved: InitFeatures, except?: ReadonlySet<string>): boolean {
  const defined = (features: InitFeatures) =>
    Object.fromEntries(Object.entries(features).filter(([key, value]) => value !== undefined && !except?.has(key)));
  return isDeepStrictEqual(defined(prior), defined(saved));
}

export function otherInitSettingsUnchanged(input: {
  readonly ask: InitAsk;
  readonly askedSetting: boolean;
  readonly prior: InitFeatures | null;
  readonly saved: InitFeatures;
  readonly writesSucceeded: boolean;
  readonly answeredSettings: ReadonlySet<string>;
  readonly answeredFlags: boolean;
  readonly askedCommands: boolean;
  readonly pluginsUnchanged: boolean;
  readonly denyListChanged: boolean;
  readonly safeDeleteChanged: boolean;
}): boolean {
  if (input.ask !== 'new' || !(input.askedSetting || input.answeredFlags || input.askedCommands) ||
      input.prior === null || !input.writesSucceeded) return false;
  if (!input.pluginsUnchanged && !input.askedCommands) return false;
  if (input.denyListChanged && !input.answeredSettings.has(INIT_SETTINGS.security.id)) return false;
  if (input.safeDeleteChanged && !input.answeredSettings.has(INIT_SETTINGS.safeDelete.id)) return false;

  const except = new Set(Object.entries(INIT_SETTINGS)
    .filter(([, { id }]) => input.answeredSettings.has(id)).map(([key]) => key));
  if (input.answeredFlags) except.add('flags');
  return sameInitFeatures(input.prior, input.saved, except);
}

export function formatMissingLanguages(installed: readonly PluginDefinition[], detected: readonly string[]): SummaryLine[] {
  const names = new Set(installed.map(plugin => plugin.name));
  const missing = detected.filter(name => !names.has(name)).map(shortPluginName);
  if (missing.length === 0) return [];
  return [{ level: 'info', message: `This project also has files for: ${missing.join(', ')}.\n` +
    `To add support, run: ${color.cyan(`npx devflow-kit init --plugin=${missing.join(',')}`)}` }];
}

export function formatInitResult(input: {
  readonly commands: readonly string[];
  readonly languages: readonly string[];
  readonly switches: readonly (readonly [label: string, applied: boolean | null])[];
  readonly gate: unknown;
  readonly tracker: TrackerProvider | null;
  readonly saved: boolean;
}): SummaryLine[] {
  const lines: SummaryLine[] = [{ level: 'success', message:
    `Installed: ${input.commands.map(command => command.slice(1)).join(', ') || 'no commands'}\n` +
    `Languages: ${input.languages.map(shortPluginName).join(', ') || 'none'}` }];
  const on = input.switches.filter(([, state]) => state === true).map(([label]) => label);
  const off = input.switches.filter(([, state]) => state === false).map(([label]) => label);
  const rows: string[] = [];
  if (on.length > 0) rows.push(`On: ${on.join(', ')}`);
  if (input.saved) {
    const gate = parseGateLevel(input.gate);
    const level = input.gate === undefined ? DEFAULT_GATE_LEVEL : gate.ok ? gate.value : MALFORMED_GATE_LEVEL_READS_AS;
    rows.push(`Quality gate level: ${level}.`);
  }
  if (input.tracker !== null) rows.push(`Issue tracker: ${TRACKER_PROVIDERS.find(row => row.id === input.tracker)?.label ?? input.tracker}.`);
  if (off.length > 0) rows.push(`Off: ${off.join(', ')}`);
  if (rows.length > 0) lines.push({ level: 'info', message: rows.join('\n') });
  return lines;
}

export function formatInitReady(commands: readonly string[]): string {
  const names = commands.map(command => command.slice(1));
  const name = names.includes('plan') ? 'plan' : names[0];
  return name === undefined ? 'Ready' : `Ready. Open Claude Code and run /devflow:${name}`;
}

export function formatInitSettingsSkip(file: string, skipped: readonly string[], denyEffect = ''): string {
  const parts = skipped.length === 0 ? '' : ` Not applied: ${skipped.join(', ')}.`;
  return `Init cannot check ${escapeName(file)}.${parts}${denyEffect ? ` ${denyEffect}` : ''}`;
}

export function formatInitDenyList(
  mode: SecurityMode, notice: 'both' | 'kept' | 'removed' | undefined, recommended: boolean, showDetails: boolean,
  wasOff: boolean,
): SummaryLine[] {
  if (notice === 'both') return showDetails ? [{ level: 'info', message: 'The deny list stays in both files.' }] : [];
  if (notice === 'kept' && mode !== 'none') {
    return showDetails ? [{ level: 'info', message: `The deny list stays in ${mode} settings.` }] : [];
  }
  if (mode !== 'none' || wasOff) return [];
  const command = color.cyan(INIT_SETTINGS.security.command);
  if (recommended && notice !== 'removed') {
    return [{ level: 'info', message: `To turn on the deny list: ${command}` }];
  }
  return [{ level: 'warn', message: `Deny list: off. To turn it on: ${command}` }];
}

export function formatSafeDeletePath(file: string, homeDir: string): string {
  const fromHome = relative(homeDir, file);
  const belowHome = fromHome !== '' && fromHome !== '..' && !fromHome.startsWith(`..${sep}`) && !isAbsolute(fromHome);
  return escapeName(belowHome ? `~/${fromHome.split(sep).join('/')}` : file);
}

/**
 * What init says about safe-delete once the install has run.
 *
 * The outcome comes first: each file this run changed or could not change, or the
 * current blocks it found in place. Failing an outcome, the one step left to the
 * user is installing the platform's trash command, which init cannot do for
 * them. Report the action that applies, even when init asks no questions.
 *
 * Pure function — returns lines, logs nothing.
 *
 * @param states - The final states, in profile path order; empty when no profile was checked.
 * @param changes - What this run did to each profile; empty when it left them alone.
 */
export function formatSafeDeleteStatus(input: {
  readonly interactive: boolean;
  readonly homeDir: string;
  readonly changes: readonly (ProfileChange | ProfileRemoval)[];
  readonly states: readonly SafeDeleteState[];
  readonly showCurrent?: boolean;
  readonly partial?: boolean;
  readonly available: boolean;
  readonly profilePaths: readonly string[];
  readonly info: SafeDeleteInfo;
}): SummaryLine[] {
  const { profilePaths, info } = input;
  const displayPath = (file: string): string => color.dim(formatSafeDeletePath(file, input.homeDir));
  if (profilePaths.length > 0) {
    const installed: string[] = [];
    const upgraded: string[] = [];
    const outcomes: SummaryLine[] = [];
    for (const change of input.changes) {
      const file = displayPath(change.profilePath);
      switch (change.kind) {
        case 'installed': installed.push(file); break;
        case 'upgraded': upgraded.push(file); break;
        case 'removed': outcomes.push({ level: 'success', message: `Safe-delete removed from ${file}` }); break;
        case 'failed': outcomes.push({ level: 'warn', message: `Safe-delete: could not change ${file}: ${change.reason}` }); break;
        case 'current': break;
        default: {
          const _exhaustive: never = change;
          return _exhaustive;
        }
      }
    }
    if (input.changes.some(change => change.kind === 'removed')) {
      outcomes.push({ level: 'info', message: 'Open shells keep the function until you restart them.' });
    }
    const changed = [
      ...(installed.length > 0 ? [`Changed outside Claude Code: ${installed.join(', ')}.`] : []),
      ...(upgraded.length > 0 ? [`Safe-delete upgraded in ${upgraded.join(', ')}.`] : []),
    ];
    const failed = new Set(input.changes.filter(change => change.kind === 'failed').map(change => change.profilePath));
    const current = profilePaths.filter((file, i) => input.states[i] === 'current' && !failed.has(file));
    for (const [i, file] of profilePaths.entries()) {
      if (input.states[i] === 'unreadable' && !failed.has(file)) {
        outcomes.push({ level: 'warn', message: `Safe-delete: could not check ${displayPath(file)}.` });
      }
    }
    if (changed.length > 0) {
      const coverage = current.length === profilePaths.length
        ? ' Now rm moves files to the trash.\nIt works in new terminals and new Claude Code sessions.' : '';
      outcomes.push({ level: 'info', message: `${changed.join('\n')}${coverage}\n` +
        `To undo: ${color.cyan('npx devflow-kit safe-delete --disable')}` });
    } else if (current.length > 0 && (input.showCurrent || outcomes.length > 0)) {
      outcomes.push({ level: 'info', message: `Safe-delete already configured in ${current.map(displayPath).join(' and ')}` });
    }
    if (input.partial) {
      outcomes.push({ level: 'info', message: `Safe-delete is in some shell files. To add it to the others, run: ${color.cyan(INIT_SETTINGS.safeDelete.command)}` });
    }
    if (outcomes.length > 0) return outcomes;
  }
  if (input.available || info.installHint === null) return [];
  if (!input.interactive) {
    return [{ level: 'info', message: `Safe-delete: off. It needs a trash command.\nInstall: ${color.cyan(info.installHint)}` }];
  }
  if (profilePaths.length === 0) return [];
  return [
    { level: 'info', message: `Install ${color.cyan(info.command ?? 'trash')} first: ${color.dim(info.installHint)}` },
    { level: 'info', message: `Then run: ${color.cyan(INIT_SETTINGS.safeDelete.command)}` },
  ];
}

const UNSAVED_SWITCH_LABELS = {
  ambient: 'Ambient mode',
  memory: 'Working memory',
  hud: 'HUD',
  knowledge: 'Knowledge',
  curation: 'Curation',
  rules: 'Rules',
  behavior: 'Behavior',
  tdd: 'TDD',
  design: 'Design',
  proxy: 'Proxy',
} as const;

type UnsavedSwitch = keyof typeof UNSAVED_SWITCH_LABELS;
export type ManifestSwitchSnapshot = Readonly<Pick<ManifestData['features'], UnsavedSwitch>> & {
  readonly compliance: { readonly enabled: boolean };
};

/** Report only fixed switch labels and prior on or off values. */
export function unsavedManifestLines(input: {
  readonly priorReadable: boolean;
  readonly persisted: boolean;
  readonly cleanup: CaptureCleanupResult | null;
  readonly captureMayBeOn: boolean;
  readonly prior: ManifestSwitchSnapshot | null;
  readonly intended: ManifestSwitchSnapshot;
}): SummaryLine[] {
  if (input.persisted) return [];

  const { prior, intended, cleanup } = input;
  if (!input.priorReadable || prior === null) {
    if (!input.captureMayBeOn && cleanup !== 'read-failed' && cleanup !== 'write-failed') return [];
    return [{ level: 'warn', message: 'Settings were not saved. Session capture stays on until devflow init succeeds.' }];
  }

  const changes: string[] = [];
  const nameChange = (label: string, before: boolean, after: boolean): void => {
    if (before !== after) changes.push(`${label} ${before ? 'on' : 'off'}`);
  };
  for (const key of Object.keys(UNSAVED_SWITCH_LABELS) as UnsavedSwitch[]) {
    nameChange(UNSAVED_SWITCH_LABELS[key], prior[key], intended[key]);
  }
  nameChange('Compliance', prior.compliance.enabled, intended.compliance.enabled);

  const message = changes.length === 0
    ? 'Settings were not saved, so the saved settings stay as they are until devflow init succeeds.'
    : `Settings were not saved, so these keep their old values until devflow init succeeds: ${changes.join(', ')}.`;
  const capture = prior.memory || prior.curation ? ' Session capture stays on.' : '';
  return [{ level: 'warn', message: message + capture }];
}

/**
 * Turn the reference-overlay half of an InstallReport into summary lines.
 *
 * The overlay rewrites files inside an installed skill directory the user may have
 * shadowed, and a unit it could not refresh is left in one of the states
 * {@link OverlayFailureState} enumerates — running on the previous install, half
 * replaced, absent, or recoverable only from a backup path. None of that is visible from
 * the filesystem at a glance, so all of it reaches the summary — a report field
 * with no render site is not a report, and a render site that flattens four states into
 * one sentence is the same defect one layer up.
 *
 * Pure function — returns lines, logs nothing.
 *
 * @param skillName - Bare name of the skill hosting the generated references,
 *   rendered `devflow:`-prefixed. Defaults to the core constant the build path and
 *   the installer's overlay trigger both read, so the renderer is never a third
 *   independent statement of which skill owns them — a divergence where changing
 *   the answer means finding every retyped spelling and nothing fails if one is
 *   missed.
 */
export function formatOverlaySummary(
  report: Pick<InstallReport, 'overlaidRefs' | 'overlayFailures'>,
  skillName: string = SKILL_REFS_SKILL_NAME,
): SummaryLine[] {
  const lines: SummaryLine[] = [];

  if (report.overlaidRefs.length > 0) {
    lines.push({
      level: 'info',
      message:
        `Installed ${report.overlaidRefs.length} generated skill reference(s) for ` +
        prefixSkillName(skillName),
    });
  }

  for (const failure of report.overlayFailures) {
    lines.push({
      level: 'warn',
      message:
        `Could not refresh the generated references for ${overlayUnitLabel(failure.unit)} ` +
        `(${failure.error}) — ${describeOverlayFailureState(failure.state)}`,
    });
  }

  return lines;
}

/**
 * Turn the replaced-link half of an InstallReport into summary lines, one per link.
 *
 * An install removes a link it finds where it keeps one of its own files or folders and writes a
 * real file or folder there. What the link pointed to is not touched, which looks the same from the
 * filesystem as an install that never met the link, so the line says both.
 *
 * Pure function — returns lines, logs nothing.
 */
export function formatReplacedLinksSummary(report: Pick<InstallReport, 'replacedLinks'>): SummaryLine[] {
  return report.replacedLinks.map(linkPath => ({ level: 'warn', message: replacedLinkMessage(linkPath) }));
}

/**
 * Turn the refused-folder half of an InstallReport into summary lines, one per folder.
 *
 * An install writes nothing at a path that is a link it could not remove, or not a folder where it
 * needs one, and leaves the entry as it was. That looks the same on disk as an install that refreshed
 * the path, so the line says what was skipped and what to do about it.
 *
 * Pure function — returns lines, logs nothing.
 */
export function formatRefusedFoldersSummary(report: Pick<InstallReport, 'refusedFolders'>): SummaryLine[] {
  return report.refusedFolders.map(folder => ({ level: 'warn', message: refusedFolderMessage(folder) }));
}

/**
 * Both halves in one list, the replaced links first: for a command that prints the links one
 * converge met and has no other summary of its own.
 *
 * Pure function — returns lines, logs nothing.
 */
export function formatLinksSummary(report: Pick<InstallReport, 'replacedLinks' | 'refusedFolders'>): SummaryLine[] {
  return [...formatReplacedLinksSummary(report), ...formatRefusedFoldersSummary(report)];
}

/**
 * The half of an overlay warning that describes what is actually on disk.
 *
 * One sentence per state, each true of that state and of no other. A single shared
 * sentence — "the previously installed files were left unchanged" — is true of the first
 * arm only, and would read loudest over the arms it fits worst: a set left
 * half-refreshed, and a unit whose only surviving copy is a backup path the user has to
 * be told about.
 *
 * Exported because `devflow tracker --set` renders the same states when it aborts
 * on an overlay failure (one sentence per state, in one place,
 * rather than a second wording that drifts).
 *
 * Exhaustive over {@link OverlayFailureState} — a new state added to the union without a
 * sentence here is a compile error, not a state that silently prints nothing.
 */
export function describeOverlayFailureState(state: OverlayFailureState): string {
  switch (state.kind) {
    case 'installed-unchanged':
      return 'the previously installed files were left unchanged';
    case 'not-installed':
      return (
        `nothing is installed in their place, so ${state.absent.length} reference(s) the ` +
        `agent is told to load are absent: ${state.absent.join(', ')}`
      );
    case 'partially-refreshed':
      return (
        `${state.refreshed.length} of ${state.refreshed.length + state.stale.length} ` +
        `document(s) had already been replaced, so the set is part new and part old — ` +
        `still on the previous install: ${state.stale.join(', ') || 'none'}`
      );
    case 'restore-failed':
      return (
        `the displaced copy could NOT be put back (${state.restoreError}), so nothing is ` +
        `installed there now — the only surviving copy is "${state.recoveryPath}", which ` +
        `this run's stale-reference prune was skipped to preserve`
      );
    default: {
      const _exhaustive: never = state;
      void _exhaustive;
      return 'the state it was left in is unknown';
    }
  }
}

/**
 * The install summary's tracker rows.
 *
 * Two facts the install has no other visible trace of:
 *
 *   - WHICH provider is the machine default. The sentinel is a dotfile and every
 *     provider's mechanics are installed (D-INSTALL-ALL-PROVIDERS), so nothing on
 *     disk says which one the machine selected. `(default)` distinguishes "github
 *     because I chose it" from "github because nothing was chosen"; `(was jira)`
 *     is what makes a self-heal or a `--reset` collapse legible rather than silent.
 *   - WHAT this run moved: references written or pruned, and the Setup agent
 *     when this run wrote it.
 *
 * The delta line is emitted only when something moved: on a steady-state re-init
 * the counts are noise.
 *
 * Pure function — returns lines, logs nothing.
 *
 * @param previous - The provider recorded by the PRIOR manifest, or undefined on
 *   a first install. Rendered only when it differs from `provider`.
 * @param isDefault - Whether `provider` is the registry default.
 */
export function formatTrackerAssetSummary(input: {
  readonly provider: string;
  readonly previous: string | undefined;
  readonly isDefault: boolean;
  readonly installedRefs: number;
  readonly removedRefs: number;
  readonly agent: 'installed' | 'unchanged';
}): SummaryLine[] {
  const lines: SummaryLine[] = [];

  const changed = input.previous !== undefined && input.previous !== input.provider;
  const qualifier = changed
    ? ` ${color.dim(`(was ${input.previous})`)}`
    : input.isDefault ? ` ${color.dim('(default)')}` : '';
  lines.push({ level: 'info', message: `Tracker: ${input.provider}${qualifier}` });

  const agentNote = input.agent === 'unchanged' ? '' : `, Setup agent ${input.agent}`;
  if (input.installedRefs > 0 || input.removedRefs > 0 || agentNote !== '') {
    lines.push({
      level: 'info',
      message:
        `Tracker assets: +${input.installedRefs} reference(s), ` +
        `−${input.removedRefs} reference(s)${agentNote}`,
    });
  }

  return lines;
}

/**
 * Did this run's plugin selection match the one already on disk?
 *
 * The question {@link formatSkillScopeSummary}'s `pluginListUnchanged` asks, and
 * a separate function because the two halves fail differently and only one of
 * them had executed evidence (design review L2): the renderer's behaviour given
 * an answer, and the answer itself.
 *
 * Two clauses, and the first one is the one a set comparison alone would lose:
 *
 *   - **A prior manifest must EXIST.** `null` is a first install. Nothing was
 *     removed from a user who had nothing, so there is no upgrade to explain,
 *     and comparing "no previous selection" against this run's would otherwise
 *     read as a match whenever both are empty.
 *   - **The plugin SETS must be equal**, not the arrays: order is an artifact of
 *     how the selection was assembled, and a duplicate name in either list is a
 *     manifest detail rather than a different selection.
 *
 * Pure function.
 *
 * @param previousPlugins - `manifest.plugins` as it stands before this run, or
 *   `null` when there is no prior manifest.
 * @param effectivePluginNames - What this run installs.
 */
export function isPluginListUnchanged(
  previousPlugins: readonly string[] | null,
  effectivePluginNames: readonly string[],
): boolean {
  if (previousPlugins === null) return false;
  const previous = new Set(previousPlugins);
  const effective = new Set(effectivePluginNames);
  return previous.size === effective.size && [...effective].every(name => previous.has(name));
}

/**
 * Turn the skill-scoping half of an InstallReport into summary lines.
 *
 * Two facts the filesystem cannot tell the user apart from an install that never
 * happened:
 *
 *   - a REMOVED skill. Scoping the install means a re-init after deselecting a
 *     plugin silently deletes skills the previous install carried. The line is
 *     emitted only when the plugin list is UNCHANGED, because that is the case
 *     the user did not ask for: they re-ran init expecting nothing to move, and
 *     the scoping change is what moved it. When they deselected a plugin
 *     themselves, the removal is the thing they asked for and needs no notice.
 *   - a DORMANT shadow. `~/.devflow/skills/{name}/` is never deleted, so an
 *     inactive shadow and an applied one look identical from disk.
 *
 * `pluginListUnchanged` is the caller's answer to "did the selection move?", and
 * it is FALSE when there is no prior manifest: a first install removed nothing a
 * user had, so there is no upgrade to explain (design review L2).
 *
 * Pure function — returns lines, logs nothing.
 */
export function formatSkillScopeSummary(
  report: Pick<InstallReport, 'removedSkills' | 'dormantShadows'>,
  pluginListUnchanged: boolean,
): SummaryLine[] {
  const lines: SummaryLine[] = [];

  if (pluginListUnchanged && report.removedSkills.length > 0) {
    const names = [...report.removedSkills].sort().join(', ');
    lines.push({
      level: 'info',
      message:
        `Removed ${report.removedSkills.length} skill(s) no selected plugin requires: ${names}. ` +
        `Re-run devflow init and select the plugin that provides them to keep them.`,
    });
  }

  for (const name of report.dormantShadows) {
    lines.push({
      level: 'info',
      message:
        `Shadow for ${name} is inactive — the plugin that uses it is not selected ` +
        `(${color.dim('kept in ~/.devflow/skills/')})`,
    });
  }

  return lines;
}

const BACKUP_SHOWN_UNITS = 5;

/** One moved unit as `original -> backup`; a folder carries a trailing slash. */
function movedUnitLabel(unit: BackupSnapshot['moved'][number]): string {
  const slash = unit.kind === 'directory' ? '/' : '';
  return `${unit.original}${slash} -> ${unit.backup}${slash}`;
}

function failureLine(failure: FailureRecord): SummaryLine {
  const where = escapeName(failure.path);
  const reason = escapeName(failure.reason);
  switch (failure.action) {
    case 'move':
      return { level: 'warn', message: `Could not move ${where} to the backup folder (${reason}) — it stays where it is` };
    case 'scan':
      return { level: 'warn', message: `Could not scan ${where} (${reason}) — nothing in it was moved or removed` };
    case 'remove':
      return { level: 'warn', message: `Could not remove ${where} (${reason}) — it stays where it is` };
    default: {
      const _exhaustive: never = failure.action;
      void _exhaustive;
      return { level: 'warn', message: `Could not finish a step on ${where} (${reason})` };
    }
  }
}

/**
 * The lines for the bare legacy skill folders that init kept because it could not tell if devflow
 * made them (`sweepLegacySkillFolders`): one line per folder for the first five, then one line that
 * counts the rest. A run that kept none gives no lines. Every printed path goes through `escapeName`.
 */
export function formatKeptLegacySkills(kept: readonly string[]): SummaryLine[] {
  const lines = kept.slice(0, BACKUP_SHOWN_UNITS).map((folder): SummaryLine => ({
    level: 'info',
    message: `Kept ${escapeName(folder)}: devflow could not tell if it made this folder`,
  }));
  if (kept.length > BACKUP_SHOWN_UNITS) {
    lines.push({ level: 'info', message: `Kept ${kept.length - BACKUP_SHOWN_UNITS} more folder(s) for the same reason` });
  }
  return lines;
}

/**
 * Turn the backup session's record into summary lines: what moved aside, what stayed because it
 * could not move, and which retired files were removed. An empty snapshot gives no lines, so a
 * clean run prints nothing.
 *
 * A move is not a removal. The moved line has its own wording and counts only moved units (a moved
 * folder is one), and it never feeds the "Removed N orphaned asset(s)" line of `formatSweepSummary`.
 * One removed name prints on one line only, by the kind of removal:
 *
 *   - the retired line below lists the retired files the session removed itself, with
 *     `BackupSession.removeListed` (the earlier releases' commands, agents, rules and skill files)
 *     or `BackupSession.removeExact` (the legacy sweep's command and rule names, and the legacy
 *     hook scripts);
 *   - `formatSweepSummary` lists the names the registry-diff sweeps removed, which the install
 *     report records in `sweptOrphans`. A sweep removes a name only after the session has not,
 *     and the session removes no name that a sweep records.
 *
 * Every printed name goes through `escapeName`. Pure function — returns lines, logs nothing.
 */
export function formatBackupSummary(snapshot: BackupSnapshot): SummaryLine[] {
  const lines: SummaryLine[] = [];

  if (snapshot.moved.length > 0) {
    lines.push({
      level: 'info',
      message:
        `Moved ${snapshot.moved.length} item(s) that devflow does not ship out of its folders: ` +
        formatCappedList(snapshot.moved.map(movedUnitLabel), BACKUP_SHOWN_UNITS),
    });
  }

  if (snapshot.copied.length > 0) {
    const count = snapshot.copied.length;
    lines.push({
      level: 'info',
      message: `Devflow copied ${count} file${count === 1 ? '' : 's'} with content that differs from this version.`,
    });
  }
  for (const copy of snapshot.copied) {
    lines.push({
      level: 'info',
      message: `Copy of ${escapeName(copy.original)}: ${escapeName(copy.backup)}`,
    });
  }

  if (snapshot.runFolder !== null && (snapshot.moved.length > 0 || snapshot.copied.length > 0)) {
    lines.push({ level: 'info', message: `Backup folder: ${escapeName(snapshot.runFolder)}` });
  }

  if (snapshot.retiredRemoved.length > 0) {
    lines.push({
      level: 'info',
      message:
        `Removed ${snapshot.retiredRemoved.length} retired devflow file(s): ` +
        formatCappedList(snapshot.retiredRemoved, BACKUP_SHOWN_UNITS),
    });
  }

  for (const failure of snapshot.failures) lines.push(failureLine(failure));

  for (const hit of snapshot.capHits) {
    lines.push({
      level: 'warn',
      message:
        `${escapeName(hit.folder)} holds ${hit.entries} entries, more than the limit of ${hit.cap} — ` +
        'devflow left it whole and moved nothing out of it',
    });
  }

  if (snapshot.rootRefusal !== null) {
    lines.push({
      level: 'warn',
      message:
        `Could not use the backup folder ${escapeName(snapshot.rootRefusal.path)} ` +
        `(${escapeName(snapshot.rootRefusal.reason)}) — nothing was moved aside in this run`,
    });
  }

  return lines;
}
