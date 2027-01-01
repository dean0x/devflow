import * as p from '@clack/prompts';
import { loadArchiveConsent, type ArchiveConsentRead } from '../../core/archive-consent.js';
import type { ComplianceFeatureState } from '../../core/compliance.js';
import type { GateLevel } from '../../core/gate-level.js';
import type { ManifestData } from '../../core/manifest.js';
import { DEFAULT_TRACKER_PROVIDER, type TrackerFeatureState, type TrackerProvider } from '../../core/tracker.js';
import { limitHere } from '../../core/windows-limits.js';
import { runArchiveStep, type ArchiveInitChoice } from './archive-prompts.js';
import { buildClackCompliancePrompts, runComplianceStep, shouldRunComplianceStep, type CompliancePromptIO } from './compliance-prompts.js';
import { buildClackGateLevelPrompts, carriedGateLevel, resolveGateLevelForInit, type GateLevelDecision, type GateLevelPromptIO, type StoredGateLevel } from './gate-level-prompts.js';
import type { FeatureSeed } from './init-seed.js';
import { clackNote, clackSelect, type PromptOutcome } from './prompt-io.js';
import { buildClackTrackerPrompts, formatTrackerSummary, runTrackerStep, shouldRunTrackerStep, type TrackerPromptIO, type TrackerStepMessage } from './tracker-prompts.js';

interface WizardPath {
  readonly mode: 'recommended' | 'advanced';
  readonly modePromptShown: boolean;
  readonly isTTY: boolean;
}

interface RoutingAnswer {
  readonly enabled: boolean;
  /** A flag, answer or platform limit took precedence over the seed. */
  readonly choice: boolean | undefined;
}

export interface InitAnswers {
  readonly archive: ArchiveInitChoice;
  readonly routing: RoutingAnswer;
  readonly compliance: Readonly<ComplianceFeatureState>;
  readonly tracker: TrackerProvider;
  readonly gateLevel: GateLevelDecision & Pick<StoredGateLevel, 'origin'>;
}

interface InitQuestionInput extends WizardPath {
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

interface RoutingPromptIO {
  note(message: string, title: string): void;
  confirm(options: { message: string; initialValue: boolean }): Promise<PromptOutcome<boolean>>;
}

export interface InitQuestionPrompts {
  readonly routing: RoutingPromptIO;
  readonly compliance: CompliancePromptIO;
  readonly tracker: TrackerPromptIO;
  readonly gateLevel: GateLevelPromptIO;
  info(text: string): void;
  success(text: string): void;
}

interface ArchiveQuestionInput extends WizardPath {
  readonly devflowDir: string;
  readonly reset: boolean;
  readonly override?: boolean;
}

type QuestionOutcome<T> = { readonly kind: 'resolved'; readonly value: T } | { readonly kind: 'cancelled' };
type InitQuestionOutcome = { readonly kind: 'resolved'; readonly answers: InitAnswers } | { readonly kind: 'cancelled' };

function readArchiveConsent(devflowDir: string): ArchiveConsentRead | undefined {
  const archiveConsent = loadArchiveConsent();
  return archiveConsent.ok ? archiveConsent.value.readConsent(devflowDir) : undefined;
}

/** The archive step comes before the rest of the feature questions on both paths. */
export function askArchiveQuestion(
  { devflowDir, ...input }: ArchiveQuestionInput,
  prompts: Parameters<typeof runArchiveStep>[1] = { note: clackNote, select: clackSelect, info: p.log.info, warn: p.log.warn },
  readConsent = readArchiveConsent,
): Promise<ArchiveInitChoice> {
  const savedArchive = readConsent(devflowDir);
  const priorArchive = savedArchive?.ok === true && savedArchive.value.kind === 'valid' ? savedArchive.value.consent : undefined;
  return runArchiveStep({
    ...input,
    current: priorArchive?.all === true,
    hasEnabledProject: Object.values(priorArchive?.projects ?? {}).some(entry => entry.state === 'on'),
  }, prompts);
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

async function askRoutingQuestion(
  mode: WizardPath['mode'], seed: boolean, override: boolean | undefined, prompts: RoutingPromptIO,
): Promise<QuestionOutcome<RoutingAnswer>> {
  // Recommended keeps the saved value unless a flag or platform limit replaces it.
  if (override !== undefined || mode === 'recommended') {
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

/** D-TRACKER-CALLSHAPE: both paths share one gate and one prompt adapter. */
async function runTrackerStepAt(
  { mode, modePromptShown, isTTY }: WizardPath,
  seedProvider: TrackerProvider,
  cliTrackerOverride: TrackerFeatureState | undefined,
  prompts: InitQuestionPrompts,
  emitMessages: boolean,
): Promise<QuestionOutcome<TrackerProvider>> {
  if (shouldRunTrackerStep({
    mode,
    modePromptShown,
    isTTY,
    hasCliOverride: cliTrackerOverride !== undefined,
  })) {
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
    routing: {
      note: clackNote,
      confirm: async options => {
        const answer = await p.confirm(options);
        return p.isCancel(answer) ? { kind: 'cancel' } : { kind: 'value', value: answer };
      },
    },
    compliance: buildClackCompliancePrompts(),
    tracker: buildClackTrackerPrompts(),
    gateLevel: buildClackGateLevelPrompts(),
    info: p.log.info,
    success: p.log.success,
  };
}

/** Ask in screen order. Recommended uses its summary instead of per-step lines. */
export async function askInitQuestions(
  { archive, seed, manifest, reset, storedGate, overrides, ...path }: InitQuestionInput,
  prompts = buildClackInitQuestionPrompts(),
): Promise<InitQuestionOutcome> {
  const { mode, modePromptShown, isTTY } = path;
  const emitMessages = mode === 'advanced';
  const carriedGate = carriedGateLevel({
    manifest,
    reset,
    stored: storedGate,
    seedLevel: seed.gateLevel,
  });

  const routing = await askRoutingQuestion(mode, seed.proxy, overrides.routing, prompts.routing);
  if (routing.kind === 'cancelled') return routing;

  let compliance = overrides.compliance ?? seed.compliance;
  if (shouldRunComplianceStep({ mode, modePromptShown, isTTY, hasCliOverride: overrides.compliance !== undefined })) {
    const step = await runComplianceStep({ seed: seed.compliance, prompts: prompts.compliance });
    if (step.kind === 'cancelled') return step;
    compliance = step.state;
    if (emitMessages) emitStepMessages(step.messages, prompts);
  }

  const tracker = await runTrackerStepAt(path, seed.tracker.provider, overrides.tracker, prompts, emitMessages);
  if (tracker.kind === 'cancelled') return tracker;

  // The helper alone decides: flag, then answer, then the raw stored level.
  const gateDecision = await resolveGateLevelForInit({
    cliLevel: overrides.gateLevel,
    stored: carriedGate.value,
    storedOrigin: carriedGate.origin,
    mode,
    modePromptShown,
    isTTY,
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
