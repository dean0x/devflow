/**
 * The design check wizard step: a pure gate, a step runner over the shared prompt-IO seam
 * and the one init precedence site. The step runs on both wizard paths through the shared
 * gate table, like the compliance and gate-level steps: Advanced always asks, Recommended
 * asks only when the Setup-mode prompt ran, and --recommended, every non-TTY path and
 * --design / --no-design never ask.
 */
import { describe, it, expect } from 'vitest';
import { promises as fs } from 'fs';
import {
  shouldRunDesignStep,
  runDesignStep,
  resolveDesignForInit,
  buildClackDesignPrompts,
} from '../src/cli/commands/design-prompts.js';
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
  const base = { mode: 'advanced' as const, modePromptShown: false, isTTY: true, hasCliOverride: false };

  it('runs on the Advanced path on an interactive terminal with no flag', () => {
    expect(shouldRunDesignStep(base)).toBe(true);
    expect(shouldRunDesignStep({ ...base, modePromptShown: true })).toBe(true);
  });

  it('runs on the Recommended path when the Setup-mode prompt ran', () => {
    expect(shouldRunDesignStep({ ...base, mode: 'recommended', modePromptShown: true })).toBe(true);
  });

  it('does not run on the Recommended path without the Setup-mode prompt (--recommended)', () => {
    expect(shouldRunDesignStep({ ...base, mode: 'recommended', modePromptShown: false })).toBe(false);
  });

  it('does not run without a terminal', () => {
    expect(shouldRunDesignStep({ ...base, isTTY: false })).toBe(false);
    expect(shouldRunDesignStep({ ...base, mode: 'recommended', modePromptShown: true, isTTY: false })).toBe(false);
  });

  it('does not run when --design or --no-design was passed, on either path', () => {
    expect(shouldRunDesignStep({ ...base, hasCliOverride: true })).toBe(false);
    expect(shouldRunDesignStep({ ...base, mode: 'recommended', modePromptShown: true, hasCliOverride: true })).toBe(false);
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

describe('resolveDesignForInit (flag, then the wizard answer, then the seed)', () => {
  const interactive = { mode: 'recommended' as const, modePromptShown: true, isTTY: true };

  it('asks on the Recommended path after the Setup-mode prompt, starting on the seed', async () => {
    const { io, seenInitial } = fakePrompts({ kind: 'value', value: true });
    const outcome = await resolveDesignForInit({ ...interactive, cliDesign: undefined, seed: false, prompts: io });
    expect(seenInitial).toEqual([false]);
    expect(outcome).toMatchObject({ kind: 'resolved', enabled: true });
  });

  it('keeps the seed with no prompt when the Setup-mode prompt did not run', async () => {
    const { io, seenInitial } = fakePrompts({ kind: 'value', value: false });
    const outcome = await resolveDesignForInit({
      ...interactive, modePromptShown: false, cliDesign: undefined, seed: true, prompts: io,
    });
    expect(seenInitial).toEqual([]);
    expect(outcome).toEqual({ kind: 'resolved', enabled: true, messages: [] });
  });

  it('takes --design / --no-design over the seed with no prompt, on either path', async () => {
    for (const mode of ['recommended', 'advanced'] as const) {
      const { io, seenInitial } = fakePrompts({ kind: 'value', value: true });
      const off = await resolveDesignForInit({ ...interactive, mode, cliDesign: false, seed: true, prompts: io });
      const on = await resolveDesignForInit({ ...interactive, mode, cliDesign: true, seed: false, prompts: io });
      expect(seenInitial).toEqual([]);
      expect(off).toEqual({ kind: 'resolved', enabled: false, messages: [] });
      expect(on).toEqual({ kind: 'resolved', enabled: true, messages: [] });
    }
  });

  it('keeps the seed with no prompt on a non-interactive run', async () => {
    const { io, seenInitial } = fakePrompts({ kind: 'value', value: true });
    const outcome = await resolveDesignForInit({
      mode: 'advanced', modePromptShown: false, isTTY: false, cliDesign: undefined, seed: false, prompts: io,
    });
    expect(seenInitial).toEqual([]);
    expect(outcome).toEqual({ kind: 'resolved', enabled: false, messages: [] });
  });

  it('reports a cancel without exiting or throwing', async () => {
    const outcome = await resolveDesignForInit({
      ...interactive, cliDesign: undefined, seed: false, prompts: fakePrompts({ kind: 'cancel' }).io,
    });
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

// ── init.ts wiring: both wizard paths reach the one shared helper ──────────────

/**
 * A spawned child has no TTY, so the end-to-end suite cannot reach the prompt. These read
 * init.ts and pin the wiring the tests above assume: one precedence site, reached once on
 * each wizard path with the caller's own mode and modePromptShown, and the settled value
 * as the only thing the design switch takes from it.
 */
describe('init.ts design wiring', () => {
  const INIT_SOURCE = new URL('../src/cli/commands/init.ts', import.meta.url);

  /** The `resolveDesignForInit({...})` call, verbatim. Throws when it is not findable. */
  function designCall(source: string): string {
    const call = /resolveDesignForInit\(\{[\s\S]*?\}\)/.exec(source);
    if (call === null) {
      throw new Error('the resolveDesignForInit call is not findable in init.ts, so no assertion below reads it');
    }
    return call[0];
  }

  it('calls the one shared helper, once on each wizard path, and settles designEnabled from it', async () => {
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    expect((source.match(/resolveDesignForInit\(\{/g) ?? []).length).toBe(1);
    expect((source.match(/designEnabled = await runDesignStepAt\('recommended', false\)/g) ?? []).length).toBe(1);
    expect((source.match(/designEnabled = await runDesignStepAt\('advanced', true\)/g) ?? []).length).toBe(1);
    expect((source.match(/\blet designEnabled = seed\.features\.design;/g) ?? []).length).toBe(1);
    expect((source.match(/\bdesignEnabled = /g) ?? []).length).toBe(3);
    expect((source.match(/await runDesignStep\(\{/g) ?? []).length).toBe(0);
  });

  it('forwards the caller\'s mode and modePromptShown, never a literal, and the flag and the seed', async () => {
    const lines = designCall(await fs.readFile(INIT_SOURCE, 'utf-8')).split('\n').map(line => line.trim());
    expect(lines).toContain('mode,');
    expect(lines).toContain('modePromptShown,');
    expect(lines).toContain('cliDesign: options.design,');
    expect(lines).toContain('seed: seed.features.design,');
  });

  it('asks on the Recommended path before the compliance step, as on the Advanced path', async () => {
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    const recommendedStart = source.indexOf('if (useRecommended) {');
    const designAt = source.indexOf("runDesignStepAt('recommended'");
    const complianceAt = source.indexOf('shouldRunComplianceStep({', recommendedStart);
    expect(recommendedStart).toBeGreaterThan(-1);
    expect(designAt).toBeGreaterThan(recommendedStart);
    expect(designAt).toBeLessThan(complianceAt);
  });

  it('feeds the settled value, never the seed, to the machine switches and the summary row', async () => {
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    const switches = /machineSwitches\(\{[\s\S]*?\}\)/.exec(source)?.[0] ?? '';
    expect(switches).toContain('design: designEnabled,');
    expect(source).toContain("`UI design check: ${designEnabled ? 'enabled' : 'disabled'}`");
  });
});
