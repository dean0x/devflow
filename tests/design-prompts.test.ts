/**
 * The design check wizard step: a pure gate and a step runner over the shared prompt-IO
 * seam. The step is Advanced-only, like the behavior rule; the Recommended path and every
 * non-TTY path keep the seeded value, which --design / --no-design replace.
 */
import { describe, it, expect } from 'vitest';
import { shouldRunDesignStep, runDesignStep, buildClackDesignPrompts } from '../src/cli/commands/design-prompts.js';
import type { WizardPromptIO, PromptOutcome } from '../src/cli/commands/prompt-io.js';

function fakePrompts(answer: PromptOutcome<boolean>): { io: WizardPromptIO; notes: Array<{ message: string; title: string }>; seenInitial: boolean[] } {
  const notes: Array<{ message: string; title: string }> = [];
  const seenInitial: boolean[] = [];
  return {
    notes,
    seenInitial,
    io: {
      note: (message, title) => { notes.push({ message, title }); },
      select: async (opts) => {
        seenInitial.push(opts.initialValue);
        return answer;
      },
    },
  };
}

describe('shouldRunDesignStep (pure gate)', () => {
  const base = { mode: 'advanced' as const, isTTY: true, hasCliOverride: false };

  it('runs on the Advanced path on an interactive terminal with no flag', () => {
    expect(shouldRunDesignStep(base)).toBe(true);
  });

  it('never runs on the Recommended path, so it keeps the seeded value', () => {
    expect(shouldRunDesignStep({ ...base, mode: 'recommended' })).toBe(false);
  });

  it('does not run without a terminal', () => {
    expect(shouldRunDesignStep({ ...base, isTTY: false })).toBe(false);
  });

  it('does not run when --design or --no-design was passed', () => {
    expect(shouldRunDesignStep({ ...base, hasCliOverride: true })).toBe(false);
  });
});

describe('runDesignStep', () => {
  it('starts on No on a fresh machine (seed false)', async () => {
    const { io, seenInitial } = fakePrompts({ kind: 'value', value: false });
    const outcome = await runDesignStep({ seed: false, prompts: io });
    expect(seenInitial).toEqual([false]);
    expect(outcome).toMatchObject({ kind: 'resolved', enabled: false });
  });

  it('starts on the recorded value on re-init (seed true)', async () => {
    const { io, seenInitial } = fakePrompts({ kind: 'value', value: true });
    const outcome = await runDesignStep({ seed: true, prompts: io });
    expect(seenInitial).toEqual([true]);
    expect(outcome).toMatchObject({ kind: 'resolved', enabled: true });
  });

  it('returns the answer, and a message that names the way to change it later', async () => {
    const yes = await runDesignStep({ seed: false, prompts: fakePrompts({ kind: 'value', value: true }).io });
    expect(yes).toMatchObject({ kind: 'resolved', enabled: true });
    if (yes.kind === 'resolved') expect(yes.messages.map(m => m.text).join('\n')).toMatch(/enabled/i);
    const no = await runDesignStep({ seed: true, prompts: fakePrompts({ kind: 'value', value: false }).io });
    expect(no).toMatchObject({ kind: 'resolved', enabled: false });
    if (no.kind === 'resolved') expect(no.messages.map(m => m.text).join('\n')).toContain('devflow design --enable');
  });

  it('shows one note that states what the check does', async () => {
    const { io, notes } = fakePrompts({ kind: 'value', value: false });
    await runDesignStep({ seed: false, prompts: io });
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe('UI Design Check');
    expect(notes[0].message).toContain('/implement');
  });

  it('reports a cancel without exiting or throwing', async () => {
    const outcome = await runDesignStep({ seed: false, prompts: fakePrompts({ kind: 'cancel' }).io });
    expect(outcome).toEqual({ kind: 'cancelled' });
  });
});

describe('buildClackDesignPrompts', () => {
  it('returns the shared note and select adapters', () => {
    const io = buildClackDesignPrompts();
    expect(typeof io.note).toBe('function');
    expect(typeof io.select).toBe('function');
  });
});
