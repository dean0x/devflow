import * as p from '@clack/prompts';
import { ARCHIVE_NAME, archiveDisclosure } from './archive-copy.js';
import type { ComplianceFeatureState } from '../../core/compliance.js';
import type { ClaudeCodeFlag } from '../../core/flags.js';
import { parseGateLevel, type GateLevel } from '../../core/gate-level.js';
import type { ManifestData, SecurityMode } from '../../core/manifest.js';
import { DEVFLOW_PLUGINS, parsePluginSelection, partitionSelectablePlugins, resolveFeatureRedirect, type PluginDefinition } from '../../core/plugins.js';
import { detectLanguagePlugins } from '../../core/project-languages.js';
import { detectPlatform, getSafeDeleteInfo, hasSafeDelete, safeDeleteTargets, type SafeDeleteTarget } from '../../core/safe-delete.js';
import { readSafeDeleteState, type SafeDeleteState } from '../../core/safe-delete-install.js';
import { DEFAULT_TRACKER_PROVIDER, TRACKER_PROVIDERS, type TrackerFeatureState, type TrackerProvider } from '../../core/tracker.js';
import { limitHere } from '../../core/windows-limits.js';
import { escapeName } from '../../targets/claude-code/install-backup.js';
import type { DenyPlacement } from '../../targets/claude-code/post-install.js';
import { runArchiveStep, type ArchiveInitChoice } from './archive-prompts.js';
import { buildClackCompliancePrompts, runComplianceStep, type CompliancePromptIO } from './compliance-prompts.js';
import { buildClackGateLevelPrompts, carriedGateLevel, resolveGateLevelForInit, type GateLevelDecision, type GateLevelPromptIO, type StoredGateLevel } from './gate-level-prompts.js';
import { INIT_SETTINGS, resolveUnaskedPlugins, type FeatureSeed, type InitSeed } from './init-seed.js';
import { formatSafeDeletePath } from './install-report.js';
import { clackNote, clackSelect, formatQuestionBox, type PromptOutcome, type WizardPromptIO } from './prompt-io.js';
import { buildClackTrackerPrompts, formatTrackerSummary, runTrackerStep, type TrackerPromptIO, type TrackerStepMessage } from './tracker-prompts.js';

const denyPlacementLabel: Record<DenyPlacement, string> = {
  user: 'user settings', managed: 'managed settings', both: 'both files', none: 'off',
};

export function askDenyListQuestion(disk: DenyPlacement, saved: SecurityMode | undefined, managedAvailable: boolean): Promise<PromptOutcome<SecurityMode>> {
  const current = disk === 'none' && saved === undefined ? 'not set' : denyPlacementLabel[disk];
  const mismatch = saved !== undefined && saved !== disk
    ? `\n\nSaved: ${denyPlacementLabel[saved]}. Found: ${denyPlacementLabel[disk]}.` : '';
  const text = 'Claude Code refuses commands such as sudo and eval.\nIt blocks reads of files such as .env files and private keys.' +
    (managedAvailable ? '\nManaged settings: a system file. User settings cannot override it.' : '') + mismatch;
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
  const text = `${effect}\n${escapeName(target)}\nIf init needs sudo, the system may ask for your password.`;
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

export type AskInitSetting = (key: keyof typeof INIT_SETTINGS, hasCliOverride?: boolean, canRunHere?: boolean) => boolean;

export function askRecommendedQuestion(settings: Readonly<DisplayAnswers & {
  rules: boolean;
  safeDeleteFiles?: readonly string[];
  gateLevelOverride?: GateLevel;
  gateLevelSource: Parameters<typeof carriedGateLevel>[0];
  tracker: TrackerProvider;
  archive: boolean;
}>): Promise<PromptOutcome<boolean>> {
  const storedLevel = carriedGateLevel(settings.gateLevelSource).value;
  const gateLevel = parseGateLevel(settings.gateLevelOverride ??
    (storedLevel === undefined ? INIT_SETTINGS.gateLevel.recommended : storedLevel));
  const safeDeleteFiles = settings.safeDeleteFiles?.join(', ');
  const enabled = [
    settings.archive && `${ARCHIVE_NAME}\n${archiveDisclosure('machine')}`,
    settings.hud && 'Status line        Git state, context use and cost',
    settings.knowledge && 'Feature knowledge  Notes on your code, in files that Git shares',
    settings.rules && 'Rules              Short engineering rules for Claude',
    settings.safeDeleteFiles !== undefined && ('Safe-delete        rm moves files to the trash' +
      (safeDeleteFiles ? ` (changes ${safeDeleteFiles})` : '')),
  ].filter(Boolean);
  const tracker = TRACKER_PROVIDERS.find(({ id }) => id === settings.tracker)?.label ?? settings.tracker;
  const changes = [
    ...(gateLevel.ok ? [`the quality gate level to ${gateLevel.value}`] : []),
    `the issue tracker to ${tracker}`,
  ];
  const text = [
    ...(enabled.length > 0 ? ['Recommended turns on:', enabled.join('\n')] : []),
    `It also sets ${changes.join(' and ')}.`,
    'No: you go through each setting and choose.',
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
  readonly routingCurrent?: boolean;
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

export interface InitQuestionPrompts {
  readonly routing: WizardPromptIO;
  readonly compliance: CompliancePromptIO;
  readonly tracker: TrackerPromptIO;
  readonly gateLevel: GateLevelPromptIO;
  info(text: string): void;
  success(text: string): void;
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
  note(text: string, title: string): void;
  multiselect(options: p.MultiSelectOptions<string>): Promise<PromptOutcome<string[]>>;
  info(text: string): void;
  warn(text: string): void;
}

type PluginQuestionOutcome = QuestionOutcome<PluginSelection>
  | { readonly kind: 'no-plugins' }
  | { readonly kind: 'redirected' }
  | { readonly kind: 'invalid'; readonly invalid: readonly string[] };

const pluginPrompts: PluginPromptIO = {
  note: clackNote,
  multiselect: async options => {
    const answer = await p.multiselect(options);
    return p.isCancel(answer) ? { kind: 'cancel' } : { kind: 'value', value: answer };
  },
  info: p.log.info,
  warn: p.log.warn,
};

// Short descriptions for the workflow boxes.
const workflowDescriptions: Readonly<Record<string, string>> = {
  'devflow-plan': 'writes a plan before the code changes',
  'devflow-implement': 'builds a task, tests it and opens a pull request',
  'devflow-code-review': 'reviews a branch with several agents',
  'devflow-resolve': 'fixes the findings of a review',
  'devflow-debug': 'finds the cause of a fault',
  'devflow-explore': 'explains a part of the code',
  'devflow-research': 'answers a question, and can use the web',
  'devflow-release': 'makes a release',
  'devflow-self-review': 'cleans up and checks your own changes',
  'devflow-bug-analysis': 'looks for bugs',
};

function pluginChoice(plugin: PluginDefinition) {
  return { value: plugin.name, label: plugin.name.replace('devflow-', '') };
}

function workflowDescription(plugin: PluginDefinition): string {
  return workflowDescriptions[plugin.name] ?? plugin.description;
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
  const options = commands.map(plugin => ({ ...pluginChoice(plugin), hint: workflowDescription(plugin) }));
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

function pluginSelectionLabel(choices: readonly string[] | undefined): string {
  if (choices === undefined) return 'not set';
  const labels = choices.map(name => name.replace('devflow-', ''));
  const full = labels.join(', ');
  if (labels.length <= 3 || full.length <= 55) return full || 'none';
  return `${labels.slice(0, 3).join(', ')} (+${labels.length - 3} more)`;
}

async function selectPlugins(
  seed: PluginSeed,
  projectLanguages: readonly string[],
  prompts: PluginPromptIO,
  hasSavedSeed: boolean,
): Promise<PluginQuestionOutcome> {
  const { workflow, language } = partitionSelectablePlugins(DEVFLOW_PLUGINS);
  const workflowChoices = workflow.map(pluginChoice);
  const languageChoices = language.map(pluginChoice);
  const allowEmpty = hasSavedSeed && seed.workflowPlugins.length === 0 && seed.languagePlugins.length === 0;
  const maxAttempts = 3;
  const emptySelection: PromptOutcome<readonly string[]> = { kind: 'value', value: [] };
  const workflowText = [
    ...workflow.map(plugin => `${pluginChoice(plugin).label.padEnd(14)}${workflowDescription(plugin)}`),
    '', 'In Claude Code, each name starts with /devflow:', 'Space selects, Enter continues.',
  ].join('\n');
  const languageText = 'Each one adds a skill and a rule for files of that type, and a reviewer\n' +
    'in code-review.\n' + (hasSavedSeed ? 'Selected below: your saved languages.' :
      'Selected below: the ones that fit the files of this project.');

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt === 1 && workflowChoices.length > 0) {
      const current = pluginSelectionLabel(hasSavedSeed ? seed.workflowPlugins : undefined);
      prompts.note(formatQuestionBox({ text: workflowText, current }), 'Workflow commands');
    }
    const workflowStep = workflowChoices.length > 0 ? await prompts.multiselect({
      message: 'Which commands?',
      options: workflowChoices,
      initialValues: [...seed.workflowPlugins],
      required: false,
    }) : emptySelection;
    if (workflowStep.kind === 'cancel') return { kind: 'cancelled' };

    if (attempt === 1 && languageChoices.length > 0) {
      const current = pluginSelectionLabel(hasSavedSeed ? seed.languagePlugins : undefined);
      prompts.note(formatQuestionBox({ text: languageText, current }), 'Languages');
    }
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
    return selectPlugins({ ...seed, languagePlugins: [...languagePlugins] }, projectLanguages, prompts, hasSavedSeed);
  }
  const selected = resolveUnaskedPlugins(hasSavedSeed ? seed : null, projectLanguages, DEVFLOW_PLUGINS);
  return { kind: 'resolved', value: { selected, projectLanguages } };
}

export function askArchiveQuestion(input: Parameters<typeof runArchiveStep>[0], prompts: WizardPromptIO = {
  note: clackNote, select: clackSelect,
}): Promise<ArchiveInitChoice> {
  return runArchiveStep(input, prompts);
}

export function showRecommendedArchiveNotice(): void {
  clackNote(archiveDisclosure('recommended'), ARCHIVE_NAME);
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

const booleanPrompts: WizardPromptIO = { note: clackNote, select: clackSelect };

function resolved<T>(value: T): QuestionOutcome<T> {
  return { kind: 'resolved', value };
}

async function askBooleanSetting({ title, text, message, current, initialValue }: {
  title: string;
  text: string;
  message: string;
  current: boolean | undefined;
  initialValue: boolean;
}, prompts: WizardPromptIO): Promise<QuestionOutcome<boolean>> {
  const currentLabel = current === undefined ? 'not set' : current ? 'on' : 'off';
  prompts.note(formatQuestionBox({ text, current: currentLabel }), title);
  const answer = await prompts.select({
    message, initialValue, options: [{ value: true, label: 'Yes' }, { value: false, label: 'No' }],
  });
  return answer.kind === 'cancel' ? { kind: 'cancelled' } : resolved(answer.value);
}

/** Ask about the HUD before feature knowledge. */
export async function askDisplayQuestions(
  ask: Readonly<DisplayAnswers>,
  seed: DisplayAnswers,
  overrides: Readonly<Partial<DisplayAnswers>>,
  current: Readonly<Partial<DisplayAnswers>>,
  prompts = booleanPrompts,
): Promise<QuestionOutcome<DisplayAnswers>> {
  const hud = ask.hud && overrides.hud === undefined ? await askBooleanSetting({
    title: INIT_SETTINGS.hud.label,
    text: 'Shows Git state, context use and cost at the bottom of Claude Code.\n' +
      'It checks npm for a new Devflow version.\n' +
      'It waits a day after a successful check and an hour after a failure.',
    message: 'Turn on the status line?', current: current.hud, initialValue: seed.hud,
  }, prompts) : resolved(overrides.hud ?? seed.hud);
  if (hud.kind === 'cancelled') return hud;
  const knowledge = ask.knowledge && overrides.knowledge === undefined ? await askBooleanSetting({
    title: INIT_SETTINGS.knowledge.label,
    text: 'Agents write notes on parts of your code and read them in later work.\n' +
      'They commit the notes to your branch, in .devflow/features/.\n' +
      'Cost: one more agent when a command writes notes.',
    message: 'Turn on feature knowledge?', current: current.knowledge, initialValue: seed.knowledge,
  }, prompts) : resolved(overrides.knowledge ?? seed.knowledge);
  if (knowledge.kind === 'cancelled') return knowledge;
  return resolved({ hud: hud.value, knowledge: knowledge.value });
}

export async function askRulesQuestion(
  ask: boolean, seed: boolean, override: boolean | undefined, current: boolean | undefined, prompts = booleanPrompts,
): Promise<QuestionOutcome<boolean>> {
  if (override !== undefined || !ask) return resolved(override ?? seed);
  return askBooleanSetting({
    title: INIT_SETTINGS.rules.label,
    text: 'Gives Claude short engineering rules in each project.\n' +
      'The rules of a language load only for files of that language.\n' +
      'Cost: depends on the rules that load.',
    message: 'Turn on rules?', current, initialValue: seed,
  }, prompts);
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
  const states = available ? await Promise.all(files.map(({ profilePath, shell }) => io.readState(profilePath, shell))) : [];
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
  readonly homeDir: string;
  readonly state: SafeDeleteState | null;
}

export async function askSafeDeleteQuestion(
  { ask, installByDefault, newInstall, paths, homeDir, state }: SafeDeleteQuestionInput,
  prompts = booleanPrompts,
): Promise<QuestionOutcome<SafeDeleteAction>> {
  if (state === null || state === 'unreadable') return resolved('skip');
  if (!ask) {
    if (installByDefault) return resolved('install');
    return resolved(state === 'outdated' ? 'upgrade' : 'skip');
  }
  const installed = state === 'current' || state === 'outdated';
  const answer = await askBooleanSetting({
    title: INIT_SETTINGS.safeDelete.label,
    text: 'Makes rm move files to the trash in your terminal and in Claude Code.\n' +
      `It adds a function to these files:\n${paths.map(file => formatSafeDeletePath(file, homeDir)).join('\n')}`,
    message: 'Turn on safe-delete?',
    current: newInstall && !installed ? undefined : installed,
    initialValue: newInstall ? INIT_SETTINGS.safeDelete.start : installed,
  }, prompts);
  if (answer.kind === 'cancelled') return answer;
  if (answer.value) return resolved('install');
  return resolved(installed ? 'remove' : 'skip');
}

async function askRoutingQuestion(
  ask: boolean, seed: boolean, override: boolean | undefined, current: boolean | undefined, prompts: WizardPromptIO,
): Promise<QuestionOutcome<RoutingAnswer>> {
  if (!ask) return resolved({ choice: override, enabled: override ?? seed });
  const answer = await askBooleanSetting({
    title: INIT_SETTINGS.proxy.label,
    text: 'Lets Devflow agents use models of other providers, such as GPT or Kimi.\n' +
      'The work of these agents goes to that provider, through a local program.\n' +
      'Cost: depends on your provider plan. Sign in to each provider you use.',
    message: 'Turn on external models?', current, initialValue: seed,
  }, prompts);
  if (answer.kind === 'cancelled') return answer;
  return resolved({ choice: answer.value, enabled: answer.value });
}

function emitStepMessages(messages: readonly TrackerStepMessage[], prompts: InitQuestionPrompts): void {
  for (const msg of messages) {
    if (msg.level === 'success') prompts.success(msg.text);
    else prompts.info(msg.text);
  }
}

/** D-TRACKER-CLI-SURFACE: a flag that skips the question still prints a line. */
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
    routing: booleanPrompts,
    compliance: buildClackCompliancePrompts(),
    tracker: buildClackTrackerPrompts(),
    gateLevel: buildClackGateLevelPrompts(),
    info: p.log.info,
    success: p.log.success,
  };
}

/** Ask in screen order. Recommended uses its summary instead of per-step lines. */
export async function askInitQuestions(
  { archive, seed, manifest, reset, storedGate, overrides, askSetting, recommendedGateLevel, emitMessages, routingAvailable, routingCurrent }: InitQuestionInput,
  prompts = buildClackInitQuestionPrompts(),
): Promise<InitQuestionOutcome> {
  const carriedGate = carriedGateLevel({
    manifest,
    reset,
    stored: storedGate,
    seedLevel: seed.gateLevel,
  });

  const routing = await askRoutingQuestion(
    askSetting('proxy', overrides.routing !== undefined, routingAvailable),
    seed.proxy, overrides.routing, routingCurrent, prompts.routing,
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
