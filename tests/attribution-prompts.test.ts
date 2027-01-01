/**
 * Tests for attribution-prompts.ts (D27).
 *
 * Coverage:
 *  - shouldRunAttributionStep: exhaustive gate matrix (the step is reachable only on
 *    the Advanced path with a TTY)
 *  - structural reachability guard: init.ts asks only when the shared scope is all
 *  - runAttributionStep: step runner with injected DI seam (never throws, never calls
 *    process.exit)
 *  - applyAttributionAnswer: immutable merge of wizard answer into FlagsRecord
 *  - attributionSeedFrom: boolean seed derivation from FlagsRecord
 */

import { describe, it, expect } from 'vitest';
import * as path from 'path';
import * as fs from 'fs';
import { fileURLToPath } from 'url';
import {
  shouldRunAttributionStep,
  runAttributionStep,
  applyAttributionAnswer,
  attributionSeedFrom,
  type AttributionPromptIO,
  type AttributionStepResolved,
} from '../src/cli/commands/attribution-prompts.js';
import type { FlagsRecord } from '../src/core/flags.js';

// ── shouldRunAttributionStep ──────────────────────────────────────────────────

describe('shouldRunAttributionStep — gate predicate (D27)', () => {
  it('exhaustive gate matrix: only (advanced, TTY) is true', () => {
    const matrix: Array<[('recommended' | 'advanced'), boolean, boolean]> = [
      ['advanced', true, true],
      ['advanced', false, false],
      ['recommended', true, false],
      ['recommended', false, false],
    ];
    for (const [mode, isTTY, expected] of matrix) {
      expect(shouldRunAttributionStep({ mode, isTTY }), `mode=${mode} isTTY=${isTTY}`).toBe(expected);
    }
  });
});

// ── Structural reachability guard ─────────────────────────────────────────────

describe('init attribution reachability', () => {
  const source = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/cli/commands/init.ts'), 'utf8');

  it('takes the question scope from the shared resolver', () => {
    expect(source).toMatch(/const ask = resolveAsk\(/);
  });

  it('has only one attribution question', () => {
    expect([...source.matchAll(/\brunAttributionStep\(/g)]).toHaveLength(1);
  });

  it('asks about attribution only in all scope and outside reset', () => {
    expect(source).toMatch(
      /if \(ask === 'all'\) \{\s*if \(!options\.reset && shouldRunAttributionStep\([^\n]+\) \{\s*const attributionStep = await runAttributionStep\(/,
    );
  });
});

// ── runAttributionStep ────────────────────────────────────────────────────────

/** Build a no-op AttributionPromptIO that always yields the given select result. */
function makeIO(selectResult: boolean | 'cancel'): AttributionPromptIO {
  return {
    note: () => {},
    select: async () =>
      selectResult === 'cancel'
        ? { kind: 'cancel' }
        : { kind: 'value', value: selectResult },
  };
}

describe('runAttributionStep — step runner', () => {
  it('user selects Yes (true) → resolved with suppress:true and success message', async () => {
    const result = await runAttributionStep({ seed: false, prompts: makeIO(true) });
    expect(result.kind).toBe('resolved');
    if (result.kind === 'resolved') {
      expect(result.suppress).toBe(true);
      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]?.level).toBe('success');
      expect(result.messages[0]?.text).toContain('suppressed');
    }
  });

  it('user selects No (false) → resolved with suppress:false and info message', async () => {
    const result = await runAttributionStep({ seed: true, prompts: makeIO(false) });
    expect(result.kind).toBe('resolved');
    if (result.kind === 'resolved') {
      expect(result.suppress).toBe(false);
      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]?.level).toBe('info');
      expect(result.messages[0]?.text).toContain('shown (default)');
    }
  });

  it('cancel → kind:cancelled (never throws)', async () => {
    const result = await runAttributionStep({ seed: false, prompts: makeIO('cancel') });
    expect(result.kind).toBe('cancelled');
  });

  it('note is called with "suppressed" when seed=true', async () => {
    let noteMsg = '';
    const io: AttributionPromptIO = {
      note: (msg) => { noteMsg = msg; },
      select: async () => ({ kind: 'value', value: false }),
    };
    await runAttributionStep({ seed: true, prompts: io });
    expect(noteMsg).toContain('suppressed');
    expect(noteMsg).not.toContain('shown (default)');
  });

  it('note is called with "shown (default)" when seed=false', async () => {
    let noteMsg = '';
    const io: AttributionPromptIO = {
      note: (msg) => { noteMsg = msg; },
      select: async () => ({ kind: 'value', value: false }),
    };
    await runAttributionStep({ seed: false, prompts: io });
    expect(noteMsg).toContain('shown (default)');
  });

  it('does not throw — never calls process.exit()', async () => {
    // The step runner must return a value, never throw or process.exit.
    await expect(runAttributionStep({ seed: false, prompts: makeIO(false) })).resolves.toBeDefined();
    await expect(runAttributionStep({ seed: false, prompts: makeIO('cancel') })).resolves.toBeDefined();
  });

  it('seeded true → initialValue passed as true to select prompt', async () => {
    let capturedInitialValue: boolean | undefined;
    const io: AttributionPromptIO = {
      note: () => {},
      select: async (opts) => {
        capturedInitialValue = opts.initialValue;
        return { kind: 'value', value: opts.initialValue };
      },
    };
    await runAttributionStep({ seed: true, prompts: io });
    expect(capturedInitialValue).toBe(true);
  });

  it('seeded false → initialValue passed as false to select prompt', async () => {
    let capturedInitialValue: boolean | undefined;
    const io: AttributionPromptIO = {
      note: () => {},
      select: async (opts) => {
        capturedInitialValue = opts.initialValue;
        return { kind: 'value', value: opts.initialValue };
      },
    };
    await runAttributionStep({ seed: false, prompts: io });
    expect(capturedInitialValue).toBe(false);
  });
});

// ── applyAttributionAnswer ────────────────────────────────────────────────────

describe('applyAttributionAnswer — immutable FlagsRecord merge (D27)', () => {
  function makeResolved(suppress: boolean): AttributionStepResolved {
    return {
      kind: 'resolved',
      suppress,
      messages: [],
    };
  }

  it('suppress:true → suppress-attribution written as true', () => {
    const flags: FlagsRecord = {};
    const result = applyAttributionAnswer(flags, makeResolved(true));
    expect(result['suppress-attribution']).toBe(true);
  });

  it('suppress:false → suppress-attribution written as false', () => {
    const flags: FlagsRecord = { 'suppress-attribution': true };
    const result = applyAttributionAnswer(flags, makeResolved(false));
    expect(result['suppress-attribution']).toBe(false);
  });

  it('neighbouring entries survive the spread (immutable merge)', () => {
    const flags: FlagsRecord = {
      'brief': true,
      'thinking-summaries': false,
      'suppress-attribution': false,
    };
    const result = applyAttributionAnswer(flags, makeResolved(true));
    expect(result['suppress-attribution']).toBe(true);
    expect(result['brief']).toBe(true);
    expect(result['thinking-summaries']).toBe(false);
  });

  it('input object is not mutated', () => {
    const flags: FlagsRecord = { 'suppress-attribution': false, 'brief': true };
    const before = { ...flags };
    applyAttributionAnswer(flags, makeResolved(true));
    expect(flags).toEqual(before);
  });
});

// ── attributionSeedFrom ───────────────────────────────────────────────────────

describe('attributionSeedFrom — boolean seed from FlagsRecord', () => {
  it('true stored → returns true (real boolean)', () => {
    const result = attributionSeedFrom({ 'suppress-attribution': true });
    expect(result).toBe(true);
    expect(typeof result).toBe('boolean');
  });

  it('false stored → returns false (real boolean)', () => {
    const result = attributionSeedFrom({ 'suppress-attribution': false });
    expect(result).toBe(false);
    expect(typeof result).toBe('boolean');
  });

  it('absent key → returns false (real boolean)', () => {
    const result = attributionSeedFrom({});
    expect(result).toBe(false);
    expect(typeof result).toBe('boolean');
  });

  it('null stored → returns false (real boolean)', () => {
    const result = attributionSeedFrom({ 'suppress-attribution': null });
    expect(result).toBe(false);
    expect(typeof result).toBe('boolean');
  });
});
