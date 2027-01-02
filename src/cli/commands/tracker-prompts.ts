/** Issue tracker question for devflow init. */
import { clackNote, clackSelect, formatQuestionBox, type PromptOutcome, type WizardPromptIO } from './prompt-io.js';
import {
  DEFAULT_TRACKER_PROVIDER,
  TRACKER_PROVIDERS,
  type TrackerFeatureState,
  type TrackerProvider,
} from '../../core/tracker.js';

/** Format tracker state for the install summary. */
export function formatTrackerSummary(provider: TrackerProvider): string {
  return provider === DEFAULT_TRACKER_PROVIDER ? `${provider} (default)` : provider;
}

export interface TrackerPromptIO extends Pick<WizardPromptIO, 'note'> {
  selectProvider: (opts: {
    message: string;
    options: Array<{ value: TrackerProvider; label: string }>;
    initialValue: TrackerProvider;
  }) => Promise<PromptOutcome<TrackerProvider>>;
}

/**
 * Build the real (clack) TrackerPromptIO adapter.
 * Delegates the shared note + select to the shared adapters (prompt-io.ts).
 * Translates clack's cancel symbol into the PromptOutcome discriminated union.
 */
export function buildClackTrackerPrompts(): TrackerPromptIO {
  return {
    note: clackNote,
    selectProvider: clackSelect,
  };
}

// ── Step runner ────────────────────────────────────────────────────────────────

/** Message emitted after the tracker step resolves. */
export interface TrackerStepMessage {
  level: 'success' | 'info';
  text: string;
}

/** The tracker step completed (user picked a provider). */
export interface TrackerStepResolved {
  kind: 'resolved';
  state: TrackerFeatureState;
  messages: TrackerStepMessage[];
}

/** The tracker step was cancelled (user pressed Escape). */
export interface TrackerStepCancelled {
  kind: 'cancelled';
}

export type TrackerStepOutcome = TrackerStepResolved | TrackerStepCancelled;

/** Show the saved provider and let the user keep or change it. */
export async function runTrackerStep(opts: {
  seed: TrackerFeatureState;
  prompts: TrackerPromptIO;
}): Promise<TrackerStepOutcome> {
  const { seed, prompts } = opts;

  const label = TRACKER_PROVIDERS.find(({ id }) => id === seed.provider)?.label ?? seed.provider;
  prompts.note(formatQuestionBox({
    text: 'Where Devflow reads and writes issues. Pull requests stay on GitHub.\n' +
      'Jira and Linear need their MCP server in Claude Code.',
    current: seed.provider === DEFAULT_TRACKER_PROVIDER ? `${label} (default)` : label,
  }), 'Issue tracker');

  const outcome = await prompts.selectProvider({
    message: 'Which issue tracker?',
    options: TRACKER_PROVIDERS.map(({ id, label }) => ({ value: id, label })),
    initialValue: seed.provider,
  });

  if (outcome.kind === 'cancel') return { kind: 'cancelled' };

  const provider = outcome.value;

  return {
    kind: 'resolved',
    // Fresh object — never alias the seed the caller still holds.
    state: { provider },
    messages: [
      provider === DEFAULT_TRACKER_PROVIDER
        ? { level: 'info', text: `Tracker: ${provider} (default) — change later with devflow tracker --set <id>` }
        : { level: 'success', text: `Tracker: ${provider}` },
    ],
  };
}
