/** Compliance question for devflow init and choices for devflow compliance. */
import * as p from '@clack/prompts';
import { COMPLIANCE_FRAMEWORKS, type ComplianceFeatureState } from '../../core/compliance.js';
import { clackNote, clackSelect, formatQuestionBox, type WizardPromptIO } from './prompt-io.js';

// Re-export PromptOutcome so callers that import it from this module continue
// to compile (e.g. tests/compliance-prompts.test.ts).
export type { PromptOutcome } from './prompt-io.js';

// ── Shared prompt content ──────────────────────────────────────────────────────

/** Message shown on the compliance framework multiselect prompt. */
export const FRAMEWORK_SELECT_MESSAGE =
  'Select compliance frameworks (Enter to skip — generic controls only)';

/** Build clack multiselect/select options for the compliance framework list. */
export function frameworkChoices(): Array<{ value: string; label: string; hint: string }> {
  return COMPLIANCE_FRAMEWORKS.map(fw => ({
    value: fw.id,
    label: fw.label,
    hint: fw.hint,
  }));
}

/** Format compliance state for the install summary. */
export function formatComplianceSummary(enabled: boolean, frameworks: string[]): string {
  if (!enabled) return 'disabled';
  if (frameworks.length > 0) return `enabled (${frameworks.join(', ')})`;
  return 'enabled (generic controls only)';
}

function formatCurrentCompliance({ enabled, frameworks }: ComplianceFeatureState): string {
  const labels = frameworks.map(framework =>
    COMPLIANCE_FRAMEWORKS.find(({ id }) => id === framework)?.label ?? framework,
  ).join(', ');
  if (enabled) return `On (${labels || 'general checks'})`;
  return labels ? `Off (saved: ${labels})` : 'not set';
}

// ── DI seam ────────────────────────────────────────────────────────────────────

/**
 * Injectable prompt interface for runComplianceStep.
 * Extends WizardPromptIO (from prompt-io.ts) with the compliance-specific
 * multiselect prompt. The shared note + select seam is inherited.
 * Mirrors the ProxyPreflightDeps seam (src/cli/commands/proxy.ts:346).
 * Enables unit tests to drive all branches without a real TTY.
 */
export interface CompliancePromptIO extends WizardPromptIO {
  multiselect: (opts: {
    message: string;
    options: Array<{ value: string; label: string }>;
    initialValues: string[];
    required: boolean;
  }) => Promise<import('./prompt-io.js').PromptOutcome<string[]>>;
}

/**
 * Build the real (clack) CompliancePromptIO adapter.
 * Delegates the shared note + select to the shared adapters (prompt-io.ts).
 * Translates clack's cancel symbol into the PromptOutcome discriminated union.
 */
export function buildClackCompliancePrompts(): CompliancePromptIO {
  return {
    note: clackNote,

    select: (opts) => clackSelect(opts),

    multiselect: async (opts) => {
      const result = await p.multiselect({
        message: opts.message,
        options: opts.options,
        initialValues: opts.initialValues,
        required: opts.required,
      });
      if (p.isCancel(result)) return { kind: 'cancel' };
      return { kind: 'value', value: result };
    },
  };
}

// ── Step runner ────────────────────────────────────────────────────────────────

/** Message emitted after the compliance step resolves. */
export interface ComplianceStepMessage {
  level: 'success' | 'info';
  text: string;
}

/** The compliance step completed (user answered Yes or No). */
export interface ComplianceStepResolved {
  kind: 'resolved';
  state: ComplianceFeatureState;
  messages: ComplianceStepMessage[];
}

/** The compliance step was cancelled (user pressed Escape). */
export interface ComplianceStepCancelled {
  kind: 'cancelled';
}

export type ComplianceStepOutcome = ComplianceStepResolved | ComplianceStepCancelled;

/** Show the saved state. Ask for standards only after Yes. */
export async function runComplianceStep(opts: {
  seed: ComplianceFeatureState;
  prompts: CompliancePromptIO;
}): Promise<ComplianceStepOutcome> {
  const { seed, prompts } = opts;

  prompts.note(formatQuestionBox({
    text: 'Adds checks for GDPR, HIPAA, PCI DSS, SOC 2, ISO 27001 or SOX.\n' +
      'It posts test and review results to GitHub or your issue tracker.\n' +
      'After Yes you choose the standards. None selected = general checks.',
    cost: 'Cost: one more reviewer in each code review.',
    current: formatCurrentCompliance(seed),
  }), 'Compliance');

  const enableOutcome = await prompts.select({
    message: 'Turn on compliance?',
    options: [{ value: true, label: 'Yes' }, { value: false, label: 'No' }],
    initialValue: seed.enabled,
  });

  if (enableOutcome.kind === 'cancel') return { kind: 'cancelled' };

  const enabled = enableOutcome.value;

  if (!enabled) {
    return {
      kind: 'resolved',
      // Never alias seed.frameworks — defensive copy.
      state: { enabled: false, frameworks: [...seed.frameworks] },
      messages: [{
        level: 'info',
        text: 'Compliance: disabled — no step that posts is installed; enable later with devflow compliance --enable',
      }],
    };
  }

  // enabled=true: show framework multiselect
  const multiselectOutcome = await prompts.multiselect({
    message: 'Which standards?',
    options: COMPLIANCE_FRAMEWORKS.map(({ id, label }) => ({ value: id, label })),
    // Defensive copy: never alias seed.frameworks.
    initialValues: [...seed.frameworks],
    required: false,
  });

  if (multiselectOutcome.kind === 'cancel') return { kind: 'cancelled' };

  const frameworks = multiselectOutcome.value;
  const fwLabel = frameworks.length > 0 ? frameworks.join(', ') : 'generic controls only';

  return {
    kind: 'resolved',
    state: { enabled: true, frameworks },
    messages: [{ level: 'success', text: `Compliance: enabled (${fwLabel}) — the steps that post are installed` }],
  };
}
