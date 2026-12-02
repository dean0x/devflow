/**
 * Design check wizard step for devflow init.
 *
 * The UI design check is opt-in and off by default, like the behavior rule, so the wizard
 * asks one two-action question (No is the default on a fresh machine) and nothing else.
 * The step runs on both wizard paths through the shared gate table, like the compliance and
 * gate-level steps: Advanced always asks, Recommended asks only when the Setup-mode prompt
 * ran. `--recommended`, every non-TTY path and `--design` / `--no-design` never ask; the
 * first two carry the seeded value unchanged (off on a fresh machine and after --reset, the
 * recorded value on re-init) and the flags replace it.
 *
 * CLI-layer module over the shared prompt-IO seam (prompt-io.ts): the gate is a pure
 * predicate, all I/O goes through the injected `WizardPromptIO`, and neither runDesignStep
 * nor resolveDesignForInit calls process.exit() or throws — the caller owns the cancel idiom.
 */
import {
  clackNote,
  clackSelect,
  shouldRunPromptedWizardStep,
  type WizardPromptIO,
} from './prompt-io.js';

// ── Gate predicate ─────────────────────────────────────────────────────────────

/**
 * Whether the design check wizard step should run.
 *
 * The gate table, keyed on modePromptShown and never on the mode name, is
 * `shouldRunPromptedWizardStep` in prompt-io.ts: the one authority for both wizard paths,
 * which reach it through resolveDesignForInit. `--design` / `--no-design` is the CLI
 * override that suppresses the step on every path.
 *
 * Pure predicate — no side effects, fully testable without a TTY.
 */
export function shouldRunDesignStep(input: {
  mode: 'recommended' | 'advanced';
  modePromptShown: boolean;
  isTTY: boolean;
  hasCliOverride: boolean;
}): boolean {
  return shouldRunPromptedWizardStep(input);
}

// ── DI seam ────────────────────────────────────────────────────────────────────

/** Build the real (clack) prompt adapter: the shared note and select, nothing more. */
export function buildClackDesignPrompts(): WizardPromptIO {
  return { note: clackNote, select: clackSelect };
}

// ── Step runner ────────────────────────────────────────────────────────────────

/** Message emitted after the design step resolves. */
export interface DesignStepMessage {
  level: 'success' | 'info';
  text: string;
}

export type DesignStepOutcome =
  | { kind: 'resolved'; enabled: boolean; messages: DesignStepMessage[] }
  | { kind: 'cancelled' };

/**
 * Run the design check wizard step.
 *
 * Flow: one note that says what the check does, then a labeled Yes / No select seeded
 * from the prior state (`false` on a fresh machine).
 *
 * Returns `{kind:'resolved', enabled, messages}` once the user answers, or
 * `{kind:'cancelled'}` on Escape; the caller runs p.cancel + process.exit(0).
 */
export async function runDesignStep(opts: {
  seed: boolean;
  prompts: WizardPromptIO;
}): Promise<DesignStepOutcome> {
  const { seed, prompts } = opts;

  prompts.note(
    'Adds a UI design check to /implement: Evaluate compares the code for the\n' +
    'requested screens with UI design files in the worktree or a claude.ai\n' +
    'artifact link you type. It does not render screens. Off by default;\n' +
    'applies to every project.',
    'UI Design Check',
  );

  const choice = await prompts.select({
    message: 'Enable the UI design check?',
    options: [
      { value: true, label: 'Yes', hint: 'Evaluate checks UI design files in /implement' },
      { value: false, label: 'No', hint: 'enable later with devflow design --enable' },
    ],
    initialValue: seed,
  });

  if (choice.kind === 'cancel') return { kind: 'cancelled' };

  return choice.value
    ? {
        kind: 'resolved',
        enabled: true,
        messages: [{ level: 'success', text: 'UI design check: enabled' }],
      }
    : {
        kind: 'resolved',
        enabled: false,
        messages: [{ level: 'info', text: 'UI design check: disabled — enable later with devflow design --enable' }],
      };
}

// ── Init decision ──────────────────────────────────────────────────────────────

/**
 * Decide the design switch for one init wizard path.
 *
 * Precedence: --design / --no-design > wizard answer > the seed (on only for a stored
 * `true`; off on a fresh install and after --reset). Both wizard paths call this with their
 * own `mode`; they share one gate, one prompt adapter and this one precedence site, so the
 * paths cannot drift. `messages` is empty when no prompt ran.
 */
export async function resolveDesignForInit(opts: {
  cliDesign: boolean | undefined;
  seed: boolean;
  mode: 'recommended' | 'advanced';
  modePromptShown: boolean;
  isTTY: boolean;
  prompts: WizardPromptIO;
}): Promise<DesignStepOutcome> {
  const { cliDesign, seed, mode, modePromptShown, isTTY, prompts } = opts;
  if (shouldRunDesignStep({ mode, modePromptShown, isTTY, hasCliOverride: cliDesign !== undefined })) {
    return runDesignStep({ seed, prompts });
  }
  return { kind: 'resolved', enabled: cliDesign ?? seed, messages: [] };
}
