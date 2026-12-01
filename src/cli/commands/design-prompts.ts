/**
 * Design check wizard step for devflow init.
 *
 * The UI design check is opt-in and off by default, like the behavior rule, so the wizard
 * asks one two-action question (No is the default on a fresh machine) and nothing else.
 * The step lives in the Advanced path only: the Recommended path and every non-TTY path
 * carry the seeded value unchanged (off on a fresh machine and after --reset, the recorded
 * value on re-init) and take `--design` / `--no-design` as overrides.
 *
 * CLI-layer module over the shared prompt-IO seam (prompt-io.ts): the gate is a pure
 * predicate, all I/O goes through the injected `WizardPromptIO`, and runDesignStep never
 * calls process.exit() or throws — the caller owns the cancel idiom.
 */
import { clackNote, clackSelect, type WizardPromptIO } from './prompt-io.js';

// ── Gate predicate ─────────────────────────────────────────────────────────────

/**
 * Whether the design check wizard step should run.
 *
 * Gate table:
 *
 *   --design / --no-design passed   → no (the flag wins)
 *   no interactive terminal         → no (promptless contract preserved)
 *   Recommended path                → no (the seeded value is kept)
 *   Advanced path                   → yes
 *
 * Pure predicate — no side effects, fully testable without a TTY. The mode is an input,
 * not the call site's position, so the Recommended row stays reachable in tests.
 */
export function shouldRunDesignStep(input: {
  mode: 'recommended' | 'advanced';
  isTTY: boolean;
  hasCliOverride: boolean;
}): boolean {
  if (input.hasCliOverride) return false;
  if (!input.isTTY) return false;
  return input.mode === 'advanced';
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
