import * as p from '@clack/prompts';
import { loadArchiveConsent, type ArchiveConsentRead } from '../../core/archive-consent.js';
import type { ComplianceFeatureState } from '../../core/compliance.js';
import type { ClaudeCodeFlag } from '../../core/flags.js';
import type { GateLevel } from '../../core/gate-level.js';
import type { ManifestData, SecurityMode } from '../../core/manifest.js';
import { DEVFLOW_PLUGINS, parsePluginSelection, partitionSelectablePlugins, resolveFeatureRedirect, type PluginDefinition } from '../../core/plugins.js';
import { detectLanguagePlugins } from '../../core/project-languages.js';
import { detectPlatform, getSafeDeleteInfo, hasSafeDelete, safeDeleteTargets, type SafeDeleteTarget } from '../../core/safe-delete.js';
import { readSafeDeleteState, type SafeDeleteState } from '../../core/safe-delete-install.js';
import { DEFAULT_TRACKER_PROVIDER, type TrackerFeatureState, type TrackerProvider } from '../../core/tracker.js';
import { limitHere } from '../../core/windows-limits.js';
import type { DenyPlacement } from '../../targets/claude-code/post-install.js';
import { runArchiveStep, type ArchiveInitChoice } from './archive-prompts.js';
import { buildClackCompliancePrompts, runComplianceStep, type CompliancePromptIO } from './compliance-prompts.js';
import { buildClackGateLevelPrompts, carriedGateLevel, resolveGateLevelForInit, type GateLevelDecision, type GateLevelPromptIO, type StoredGateLevel } from './gate-level-prompts.js';
import { INIT_SETTINGS, resolveUnaskedPlugins, type FeatureSeed, type InitSeed } from './init-seed.js';
import { clackNote, clackSelect, formatQuestionBox, type PromptOutcome, type WizardPromptIO } from './prompt-io.js';
import { buildClackTrackerPrompts, formatTrackerSummary, runTrackerStep, type TrackerPromptIO, type TrackerStepMessage } from './tracker-prompts.js';

const denyPlacementLabel: Record<DenyPlacement, string> = {
  user: 'user settings', managed: 'managed settings', both: 'both files', none: 'off',
};

export function askDenyListQuestion(disk: DenyPlacement, saved: SecurityMode | undefined, managedAvailable: boolean): Promise<PromptOutcome<SecurityMode>> {
  const current = disk === 'none' && saved === undefined ? 'not set' : denyPlacementLabel[disk];
  const mismatch = saved !== undefined && saved !== disk
    ? `\n\nSaved: ${denyPlacementLabel[saved]}. Found: ${denyPlacementLabel[disk]}.` : '';
  const text = 'Claude Code can refuse commands and prevent reads of private files.' +
    (managedAvailable ? '\nUser settings cannot override the system file.' : '') + mismatch;
  clackNote(formatQuestionBox({ text, current }), 'Deny list');
  let initialValue: SecurityMode = disk === 'both' ? 'managed' : disk;
  if (disk === 'none' && saved === undefined) initialValue = INIT_SETTINGS.security.start;
  return clackSelect<SecurityMode>({
    message: 'Turn on the deny list?',
    options: [
      { value: 'user', label: 'Yes, in your user settings' },
      ...(managedAvailable ? [{ value: 'managed' as const, label: 'Yes, in managed settings' }] : []),
      { value: 'none', label: 'No' },
    ],
    initialValue,
  });
}

export function askManagedDenyChange(target: string, disk: DenyPlacement, write: boolean): Promise<PromptOutcome<boolean>> {
  const effect = write ? 'Writes the deny list to this system file.' : 'Removes the Devflow entries from this system file.';
  const text = `${effect}\n${target}\nThe system may ask for your password.`;
  clackNote(formatQuestionBox({ text, current: denyPlacementLabel[disk] }), 'Managed settings');
  return clackSelect<boolean>({
    message: write ? 'Write the system file?' : 'Change the system file?',
    options: [
      { value: true, label: 'Yes' },
      { value: false, label: write ? 'No, use the user settings' : 'No, keep the system file' },
    ],
    initialValue: true,
  });
}

function legacyQuestionPath(ask: boolean, isTTY: boolean) {
  const mode = ask ? 'advanced' as const : 'recommended' as const;
  return { mode, isTTY, modePromptShown: false };
}

export type AskInitSetting = (key: keyof typeof INIT_SETTINGS, hasCliOverride?: boolean, canRunHere?: boolean) => boolean;

export function askRecommendedQuestion(settings: Readonly<DisplayAnswers & {
  rules: boolean;
  safeDelete: boolean;
  github: boolean;
}>): Promise<PromptOutcome<boolean>> {
  const enabled = [
    settings.hud && 'Status line        Git state, context use and cost',
    settings.knowledge && 'Feature knowledge  Notes on your code',
    settings.rules && 'Rules              Short engineering rules for Claude',
    settings.safeDelete && 'Safe-delete        rm moves files to the trash (changes shell profiles)',
  ].filter(Boolean);
  const text = [
    ...(enabled.length > 0 ? ['Recommended turns on:', enabled.join('\n')] : []),
    ...(settings.github ? ['It uses GitHub as the issue tracker.'] : []),
    'No: you choose each setting.',
  ].join('\n\n');
  clackNote(formatQuestionBox({ text, current: 'not set' }), 'Recommended settings');
  return clackSelect({
    message: 'Use the recommended settings?',
    options: [
      { value: true, label: 'Yes', hint: '' },
      { value: false, label: 'No, I choose each setting', hint: '' },
    ],
    initialValue: true,
  });
}

interface RoutingAnswer {
  readonly enabled: boolean;
  /** A flag, answer or platform limit took precedence over the seed. */
  readonly choice: boolean | undefined;
}

interface SetupAnswers {
  readonly archive: ArchiveInitChoice;
  readonly routing: RoutingAnswer;
  readonly compliance: Readonly<ComplianceFeatureState>;
  readonly tracker: TrackerProvider;
  readonly gateLevel: GateLevelDecision & Pick<StoredGateLevel, 'origin'>;
}

interface DisplayAnswers {
  readonly hud: boolean;
  readonly knowledge: boolean;
}

interface PluginSelection {
  readonly selected: readonly string[];
  readonly projectLanguages: readonly string[];
}

/** What this run does to the safe-delete block: decided before the install, carried out after it. */
export type SafeDeleteAction = 'install' | 'upgrade' | 'remove' | 'skip';

export interface InitAnswers extends SetupAnswers, DisplayAnswers {
  readonly plugins: PluginSelection;
  readonly rules: boolean;
  readonly safeDelete: SafeDeleteAction;
}

interface InitQuestionInput {
  readonly askSetting: AskInitSetting;
  readonly recommendedGateLevel?: GateLevel;
  readonly emitMessages: boolean;
  readonly routingAvailable: boolean;
  readonly archive: ArchiveInitChoice;
  readonly seed: Readonly<Pick<FeatureSeed, 'proxy' | 'compliance' | 'tracker' | 'gateLevel'>>;
  readonly manifest: ManifestData | null;
  readonly reset: boolean;
  readonly storedGate: StoredGateLevel;
  readonly overrides: {
    readonly routing?: boolean;
    readonly compliance?: ComplianceFeatureState;
    readonly tracker?: TrackerFeatureState;
    readonly gateLevel?: GateLevel;
  };
}

interface ConfirmPromptIO {
  note(message: string, title: string): void;
  confirm(options: { message: string; initialValue: boolean }): Promise<PromptOutcome<boolean>>;
}

export interface InitQuestionPrompts {
  readonly routing: ConfirmPromptIO;
  readonly compliance: CompliancePromptIO;
  readonly tracker: TrackerPromptIO;
  readonly gateLevel: GateLevelPromptIO;
  info(text: string): void;
  success(text: string): void;
}

interface ArchiveQuestionInput {
  readonly ask: boolean;
  readonly isTTY: boolean;
  readonly devflowDir: string;
  readonly nameOff?: boolean;
  readonly reset: boolean;
  readonly override?: boolean;
}

type QuestionOutcome<T> = { readonly kind: 'resolved'; readonly value: T } | { readonly kind: 'cancelled' };
type InitQuestionOutcome = { readonly kind: 'resolved'; readonly answers: SetupAnswers } | { readonly kind: 'cancelled' };

type PluginSeed = Readonly<Pick<InitSeed, 'workflowPlugins' | 'languagePlugins'>>;

interface PluginQuestionInput {
  readonly ask: boolean;
  readonly seed: PluginSeed;
  readonly hasSavedSeed: boolean;
  readonly gitRoot: string | null;
  readonly override?: string;
}

interface PluginPromptIO {
  multiselect(options: p.MultiSelectOptions<string>): Promise<PromptOutcome<string[]>>;
  info(text: string): void;
  warn(text: string): void;
}

type PluginQuestionOutcome = QuestionOutcome<PluginSelection>
  | { readonly kind: 'no-plugins' }
  | { readonly kind: 'redirected' }
  | { readonly kind: 'invalid'; readonly invalid: readonly string[] };

const pluginPrompts: PluginPromptIO = {
  multiselect: async options => {
    const answer = await p.multiselect(options);
    return p.isCancel(answer) ? { kind: 'cancel' } : { kind: 'value', value: answer };
  },
  info: p.log.info,
  warn: p.log.warn,
};

// Short hints to prevent overflow in multiselect — full descriptions live in plugins.ts.
const pluginHints: Readonly<Record<string, string>> = {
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

function pluginChoice(plugin: PluginDefinition) {
  return { value: plugin.name, label: plugin.name.replace('devflow-', ''), hint: pluginHints[plugin.name] ?? plugin.description };
}

export function askNewFlagsQuestion(
  flags: readonly ClaudeCodeFlag[], prompts: WizardPromptIO = { note: clackNote, select: clackSelect },
): Promise<PromptOutcome<boolean>> {
  const text = ['Devflow can now set these:', ...flags.map(flag => `${flag.label}: ${flag.description}`)].join('\n');
  prompts.note(formatQuestionBox({ text, current: 'not set' }), 'Claude Code settings');
  return prompts.select({
    message: 'Turn on the new settings?',
    options: [{ value: true, label: 'Yes' }, { value: false, label: 'No' }],
    initialValue: true,
  });
}

export function askNewCommandsQuestion(
  commands: readonly PluginDefinition[],
  prompts = { note: clackNote, multiselect: pluginPrompts.multiselect },
): Promise<PromptOutcome<string[]>> {
  const options = commands.map(pluginChoice);
  const text = [...options.map(({ label, hint }) => `${label}: ${hint}`), '', 'Space selects. Enter continues.'].join('\n');
  prompts.note(formatQuestionBox({ text, current: 'not installed' }), 'New commands');
  return prompts.multiselect({ message: 'Which new commands?', options, initialValues: [], required: false });
}

/** Combine the two plugin groups. An empty selection is not valid. */
export function combineSelection(
  workflowSelected: readonly string[],
  languageSelected: readonly string[],
): { plugins: string[]; accepted: boolean } {
  const plugins = [...workflowSelected, ...languageSelected];
  return { plugins, accepted: plugins.length > 0 };
}

export function shouldRetry(attempt: number, maxAttempts: number, accepted: boolean): boolean {
  if (accepted) return false;
  return attempt < maxAttempts;
}

async function selectPlugins(
  seed: PluginSeed,
  projectLanguages: readonly string[],
  prompts: PluginPromptIO,
  allowEmpty: boolean,
): Promise<PluginQuestionOutcome> {
  const { workflow, language } = partitionSelectablePlugins(DEVFLOW_PLUGINS);
  const workflowChoices = workflow.map(pluginChoice);
  const languageChoices = language.map(pluginChoice);
  const maxAttempts = 3;
  const emptySelection: PromptOutcome<readonly string[]> = { kind: 'value', value: [] };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const workflowStep = workflowChoices.length > 0 ? await prompts.multiselect({
      message: 'Which commands?',
      options: workflowChoices,
      initialValues: [...seed.workflowPlugins],
      required: false,
    }) : emptySelection;
    if (workflowStep.kind === 'cancel') return { kind: 'cancelled' };

    const languageStep = languageChoices.length > 0 ? await prompts.multiselect({
      message: 'Which languages?',
      options: languageChoices,
      initialValues: [...seed.languagePlugins],
      required: false,
    }) : emptySelection;
    if (languageStep.kind === 'cancel') return { kind: 'cancelled' };

    const { plugins: selected, accepted } = combineSelection(workflowStep.value, languageStep.value);
    if (accepted || allowEmpty) return { kind: 'resolved', value: { selected, projectLanguages } };
    if (shouldRetry(attempt, maxAttempts, accepted)) prompts.warn('Select at least one plugin.');
  }
  return { kind: 'no-plugins' };
}

/** Ask before the recommended settings. An explicit plugin list takes precedence on either path. */
export async function askPluginQuestion(
  { ask, seed, hasSavedSeed, gitRoot, override }: PluginQuestionInput,
  prompts = pluginPrompts,
  detect = detectLanguagePlugins,
): Promise<PluginQuestionOutcome> {
  if (override) {
    // A mixed list still installs the non-retired plugins.
    const redirect = resolveFeatureRedirect(override.split(',').map(name => name.trim()));
    if (redirect.notice) prompts.info(redirect.notice);
    if (redirect.remaining.length === 0) return { kind: 'redirected' };
    const { selected, invalid } = parsePluginSelection(redirect.remaining.join(','), DEVFLOW_PLUGINS);
    if (invalid.length > 0) return { kind: 'invalid', invalid };
    return { kind: 'resolved', value: { selected, projectLanguages: [] } };
  }
  const projectLanguages = gitRoot === null
    ? []
    : await detect(gitRoot, partitionSelectablePlugins(DEVFLOW_PLUGINS).language);
  if (ask) {
    const languagePlugins = hasSavedSeed ? seed.languagePlugins : projectLanguages;
    const allowEmpty = hasSavedSeed && seed.workflowPlugins.length === 0 && languagePlugins.length === 0;
    return selectPlugins({ ...seed, languagePlugins: [...languagePlugins] }, projectLanguages, prompts, allowEmpty);
  }
  const selected = resolveUnaskedPlugins(hasSavedSeed ? seed : null, projectLanguages, DEVFLOW_PLUGINS);
  return { kind: 'resolved', value: { selected, projectLanguages } };
}

function readArchiveConsent(devflowDir: string): ArchiveConsentRead | undefined {
  const archiveConsent = loadArchiveConsent();
  return archiveConsent.ok ? archiveConsent.value.readConsent(devflowDir) : undefined;
}

/** The archive step comes before the rest of the feature questions on both paths. */
export async function askArchiveQuestion(
  { devflowDir, ask, isTTY, nameOff, ...input }: ArchiveQuestionInput,
  prompts: Parameters<typeof runArchiveStep>[1] = { note: clackNote, select: clackSelect, info: p.log.info, warn: p.log.warn },
  readConsent = readArchiveConsent,
): Promise<ArchiveInitChoice> {
  const savedArchive = readConsent(devflowDir);
  const priorArchive = savedArchive?.ok === true && savedArchive.value.kind === 'valid' ? savedArchive.value.consent : undefined;
  const current = priorArchive?.all === true;
  const hasEnabledProject = Object.values(priorArchive?.projects ?? {}).some(entry => entry.state === 'on');
  const choice = await runArchiveStep({
    ...input, ...legacyQuestionPath(ask, isTTY), current: priorArchive?.all, hasEnabledProject, nameOff,
  }, prompts);
  if (choice.kind === 'keep' && nameOff && !ask && !current && !hasEnabledProject && savedArchive?.ok === true) {
    const { label, command } = INIT_SETTINGS.archive;
    prompts.info(`${label} is off. To turn it on: ${command}`);
  }
  return choice;
}

/** D-WINDOWS-LIMITS: warn before the other platform limits and do not ask about routing. */
export function resolveRoutingOverride(
  override: boolean | undefined,
  warn: (text: string) => void,
  routingLimit = limitHere('routing'),
): boolean | undefined {
  if (override === true && routingLimit !== null) warn(routingLimit);
  return routingLimit === null ? override : false;
}

/** Warn at the platform checks, before any of the feature questions. */
export function resolveKnowledgeOverride(
  override: boolean | undefined,
  warn: (text: string) => void,
  knowledgeLimit = limitHere('knowledge'),
): boolean | undefined {
  if (override === true && knowledgeLimit !== null) warn(knowledgeLimit);
  return knowledgeLimit === null ? override : false;
}

const confirmPrompts: ConfirmPromptIO = {
  note: clackNote,
  confirm: async options => {
    const answer = await p.confirm(options);
    return p.isCancel(answer) ? { kind: 'cancel' } : { kind: 'value', value: answer };
  },
};

function resolved<T>(value: T): QuestionOutcome<T> {
  return { kind: 'resolved', value };
}

async function confirmFeature(
  ask: boolean, seed: boolean, override: boolean | undefined,
  note: string, title: string, message: string, prompts: ConfirmPromptIO,
): Promise<QuestionOutcome<boolean>> {
  if (override !== undefined || !ask) return resolved(override ?? seed);
  prompts.note(note, title);
  const answer = await prompts.confirm({ message, initialValue: seed });
  return answer.kind === 'cancel' ? { kind: 'cancelled' } : resolved(answer.value);
}

/** Ask about the HUD before feature knowledge. */
export async function askDisplayQuestions(
  ask: Readonly<DisplayAnswers>,
  seed: DisplayAnswers,
  overrides: Readonly<Partial<DisplayAnswers>>,
  prompts = confirmPrompts,
): Promise<QuestionOutcome<DisplayAnswers>> {
  const hud = await confirmFeature(ask.hud, seed.hud, overrides.hud,
    'The HUD displays git branch, context usage, and session stats\n' +
    'in the Claude Code status bar. Configurable via devflow hud.',
    'HUD', 'Enable HUD? (Recommended)', prompts,
  );
  if (hud.kind === 'cancelled') return hud;
  const knowledge = await confirmFeature(ask.knowledge, seed.knowledge, overrides.knowledge,
    'Per-feature knowledge bases capture cross-cutting patterns,\n' +
    'conventions, and gotchas. /devflow:implement can create the first base\n' +
    'from durable knowledge. Workflows update bases in documented areas.\n' +
    'Applies to every project.',
    'Feature Knowledge Bases', 'Enable feature knowledge bases? (Recommended)', prompts,
  );
  if (knowledge.kind === 'cancelled') return knowledge;
  return resolved({ hud: hud.value, knowledge: knowledge.value });
}

export function askRulesQuestion(
  ask: boolean, seed: boolean, override: boolean | undefined, prompts = confirmPrompts,
): Promise<QuestionOutcome<boolean>> {
  return confirmFeature(ask, seed, override,
    'Rules are ultra-condensed engineering principles (~10-15 lines each).\n' +
    'Language rules only load for matching files (e.g., TypeScript rules\n' +
    'activate for .ts files) — minimal token cost. The compliance rule is\n' +
    'always available via `devflow compliance`.',
    'Rules', 'Enable rules? (Recommended)', prompts,
  );
}

interface SafeDeleteSetupIO {
  hasSafeDelete: typeof hasSafeDelete;
  targets(): readonly SafeDeleteTarget[];
  readState: typeof readSafeDeleteState;
}

export async function readSafeDeleteSetup(
  platform = detectPlatform(),
  io: SafeDeleteSetupIO = { hasSafeDelete, targets: safeDeleteTargets, readState: readSafeDeleteState },
) {
  const info = getSafeDeleteInfo(platform);
  // The function cannot reach a Claude Code session on Windows.
  const available = platform !== 'windows' && io.hasSafeDelete(platform);
  const files = platform === 'windows' ? [] : io.targets();
  const paths = files.map(target => target.profilePath);
  const states = available ? await Promise.all(paths.map(file => io.readState(file))) : [];
  const state = summarizeSafeDeleteState(states);
  return { info, available, files, paths, state, states };
}

function summarizeSafeDeleteState(states: readonly SafeDeleteState[]): SafeDeleteState | null {
  if (states.length === 0) return null;
  if (states.includes('outdated')) return 'outdated';
  if (states.includes('current')) return 'current';
  return states.includes('unreadable') ? 'unreadable' : 'missing';
}

export function hasPartialSafeDelete(states: readonly SafeDeleteState[]): boolean {
  return states.includes('missing') && (states.includes('current') || states.includes('outdated'));
}

interface SafeDeleteQuestionInput {
  readonly ask: boolean;
  readonly installByDefault: boolean;
  readonly newInstall: boolean;
  readonly paths: readonly string[];
  readonly state: SafeDeleteState | null;
}

export async function askSafeDeleteQuestion(
  { ask, installByDefault, newInstall, paths, state }: SafeDeleteQuestionInput,
  prompts = confirmPrompts,
): Promise<QuestionOutcome<SafeDeleteAction>> {
  if (state === null || state === 'unreadable') return resolved('skip');
  if (!ask) {
    if (installByDefault) return resolved('install');
    return resolved(state === 'outdated' ? 'upgrade' : 'skip');
  }
  const installed = state === 'current' || state === 'outdated';
  prompts.note(formatQuestionBox({
    text: `Makes rm move files to the trash.\nAdds a function to:\n${paths.join('\n')}`,
    current: installed ? 'on' : newInstall ? 'not set' : 'off',
  }), 'Safe-delete');
  const answer = await prompts.confirm({
    message: 'Turn on safe-delete?',
    initialValue: newInstall ? INIT_SETTINGS.safeDelete.start : installed,
  });
  if (answer.kind === 'cancel') return { kind: 'cancelled' };
  if (answer.value) return resolved('install');
  return resolved(installed ? 'remove' : 'skip');
}

async function askRoutingQuestion(
  ask: boolean, seed: boolean, override: boolean | undefined, prompts: ConfirmPromptIO,
): Promise<QuestionOutcome<RoutingAnswer>> {
  if (!ask) {
    return { kind: 'resolved', value: { choice: override, enabled: override ?? seed } };
  }

  prompts.note(
    'Routes compatible agents through a local relay that forwards requests to\n' +
    'GPT models via your OpenAI/Codex subscription.\n\n' +
    'Sign in to each provider that you want to use (for example `codex login`). ' +
    'Takes effect in new\nClaude Code sessions. Disable leaves a running relay alone until reboot.\n\n' +
    'GPT model assignments are preserved (dormant) while routing is off and\n' +
    're-activate when you re-enable routing. Use `devflow agents` to configure.',
    'External Model Routing',
  );
  const answer = await prompts.confirm({
    message: 'Enable external model routing (GPT models via your OpenAI/Codex subscription)?',
    initialValue: seed,
  });
  if (answer.kind === 'cancel') return { kind: 'cancelled' };
  return { kind: 'resolved', value: { choice: answer.value, enabled: answer.value } };
}

function emitStepMessages(messages: readonly TrackerStepMessage[], prompts: InitQuestionPrompts): void {
  for (const msg of messages) {
    if (msg.level === 'success') prompts.success(msg.text);
    else prompts.info(msg.text);
  }
}

/** D-TRACKER-CLI-SURFACE: the Advanced path needs a line even when a flag skips the question. */
export function trackerOverrideMessage(provider: TrackerProvider): TrackerStepMessage {
  return {
    level: provider === DEFAULT_TRACKER_PROVIDER ? 'info' : 'success',
    text: `Tracker: ${formatTrackerSummary(provider)}`,
  };
}

async function runTrackerStepAt(
  ask: boolean,
  seedProvider: TrackerProvider,
  cliTrackerOverride: TrackerFeatureState | undefined,
  prompts: InitQuestionPrompts,
  emitMessages: boolean,
): Promise<QuestionOutcome<TrackerProvider>> {
  if (ask) {
    const step = await runTrackerStep({ seed: { provider: seedProvider }, prompts: prompts.tracker });
    if (step.kind === 'cancelled') return step;
    if (emitMessages) emitStepMessages(step.messages, prompts);
    return { kind: 'resolved', value: step.state.provider };
  } else if (cliTrackerOverride !== undefined) {
    const trackerProvider = cliTrackerOverride.provider;
    if (emitMessages) emitStepMessages([trackerOverrideMessage(trackerProvider)], prompts);
    return { kind: 'resolved', value: trackerProvider };
  }
  return { kind: 'resolved', value: seedProvider };
}

function buildClackInitQuestionPrompts(): InitQuestionPrompts {
  return {
    routing: confirmPrompts,
    compliance: buildClackCompliancePrompts(),
    tracker: buildClackTrackerPrompts(),
    gateLevel: buildClackGateLevelPrompts(),
    info: p.log.info,
    success: p.log.success,
  };
}

/** Ask in screen order. Recommended uses its summary instead of per-step lines. */
export async function askInitQuestions(
  { archive, seed, manifest, reset, storedGate, overrides, askSetting, recommendedGateLevel, emitMessages, routingAvailable }: InitQuestionInput,
  prompts = buildClackInitQuestionPrompts(),
): Promise<InitQuestionOutcome> {
  const carriedGate = carriedGateLevel({
    manifest,
    reset,
    stored: storedGate,
    seedLevel: seed.gateLevel,
  });

  const routing = await askRoutingQuestion(
    askSetting('proxy', overrides.routing !== undefined, routingAvailable), seed.proxy, overrides.routing, prompts.routing,
  );
  if (routing.kind === 'cancelled') return routing;

  let compliance = overrides.compliance ?? seed.compliance;
  if (askSetting('compliance', overrides.compliance !== undefined)) {
    const step = await runComplianceStep({ seed: seed.compliance, prompts: prompts.compliance });
    if (step.kind === 'cancelled') return step;
    compliance = step.state;
    if (emitMessages) emitStepMessages(step.messages, prompts);
  }

  const tracker = await runTrackerStepAt(
    askSetting('tracker', overrides.tracker !== undefined), seed.tracker.provider, overrides.tracker, prompts, emitMessages,
  );
  if (tracker.kind === 'cancelled') return tracker;

  const gateDecision = await resolveGateLevelForInit({
    cliLevel: overrides.gateLevel,
    stored: carriedGate.value,
    storedOrigin: carriedGate.origin,
    ask: askSetting('gateLevel', overrides.gateLevel !== undefined),
    recommendedLevel: recommendedGateLevel,
    prompts: prompts.gateLevel,
  });
  if (gateDecision.kind === 'cancelled') return gateDecision;
  return {
    kind: 'resolved',
    answers: {
      archive,
      routing: routing.value,
      compliance,
      tracker: tracker.value,
      gateLevel: { level: gateDecision.level, carried: gateDecision.carried, origin: carriedGate.origin },
    },
  };
}
