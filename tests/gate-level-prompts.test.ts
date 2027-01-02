import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  STORED_GATE_LEVEL_ORIGINS,
  carriedGateLevel,
  classifyGateLevel,
  describeGateLevel,
  formatGateLevelSummary,
  gateLevelPromptSeed,
  readStoredGateState,
  resolveGateLevelForInit,
  resolveGateLevelInitState,
  runGateLevelStep,
  storedGateLevelFromRaw,
  type GateLevelPromptIO,
} from '../src/cli/commands/gate-level-prompts.js';
import { resolveAsk, shouldAsk, type PromptOutcome } from '../src/cli/commands/prompt-io.js';
import { GATE_LEVEL_EFFECT, GATE_LEVEL_MEANINGS, renderGateStatus } from '../src/cli/commands/gates.js';
import {
  DEFAULT_GATE_LEVEL,
  GATE_LEVELS,
  MALFORMED_GATE_LEVEL_READS_AS,
  parseGateLevel,
  type GateLevel,
  type GateManifestRead,
} from '../src/core/gate-level.js';
import { FEATURE_DEFAULTS, resolveSeedFeatures } from '../src/cli/commands/init-seed.js';
import { readManifest } from '../src/core/manifest.js';
import { makeManifest, tableRows } from './helpers.js';

const REVIEW_SOURCE = new URL('../src/assets/commands/code-review.mds', import.meta.url);
const REVIEW_LEVELS = new URL('../src/assets/skills/agent-references/references/commands/code-review-levels.md', import.meta.url);
const CLI_REFERENCE = new URL('../docs/cli-reference.md', import.meta.url);
const ASSETS = new URL('../src/assets/', import.meta.url);

function reviewCounts(command: string, levels: string) {
  const rows = tableRows(command);
  const core = rows.filter(([, kind]) => kind === 'core').map(([name]) => name);
  const triggerTable = /\| Condition \| Adds Review \|\n(?:\|[^\n]+\n)+/.exec(command)?.[0] ?? '';
  const triggers = new Set(tableRows(triggerTable).slice(1).map(([, name]) => name));
  const all = [...core, ...rows.filter(([name, kind]) =>
    (kind === 'stamp-gated' || kind === 'conditional') && triggers.has(name)).map(([name]) => name)];
  const docs = /^- `docs-only`: (.+)$/m.exec(command)?.[1].split(', ');
  const code = tableRows(levels).find(([kind]) => kind === '`code`');
  const docsRow = tableRows(levels).find(([kind]) => kind === '`docs-only`');
  const drop = /^drop: ([a-z, ]+) \(([a-z]+) stays when a listed manifest changed\)$/.exec(code?.[1] ?? '');
  const lean = code?.[2]?.match(/^keep: ([a-z, ]+)$/)?.[1].split(', ');
  const lens = rows.filter(([, kind]) => kind === 'lens-gated').map(([name]) => name);
  if (core.length === 0 || all.length <= core.length || !docs || !drop || !lean || !docsRow) {
    throw new Error('The code review sources do not list all focus sets');
  }
  const dropped = drop[1].split(', ');
  return {
    code: [
      `${core.length} to ${all.length}`,
      `${core.filter(name => !dropped.includes(name)).length} to ${all.filter(name => !dropped.includes(name) || name === drop[2]).length}`,
      String(all.filter(name => lean.includes(name)).length),
    ],
    docs: [String(docs.length), ...docsRow.slice(1).map(cell => String(docs.filter(name => cell.startsWith('keep: ') && cell.slice(6).split(', ').includes(name)).length))],
    lens,
  };
}

function displayedRow(note: string, label: string): string[] | undefined {
  return note.split('\n').map(line => line.trim().split(/ {2,}/)).find(([name]) => name === label)?.slice(1);
}

it('the gate box uses the review counts from the command and its level reference', async () => {
  const [command, levels, docs] = await Promise.all([REVIEW_SOURCE, REVIEW_LEVELS, CLI_REFERENCE].map(file => fs.readFile(file, 'utf8')));
  const counts = reviewCounts(command, levels);
  expect(counts.lens).toEqual(['compliance']);
  expect(command).toContain('add `compliance` to REVIEW_FOCUS_LIST after the narrowing');
  expect(reviewCounts(command.replace('| performance | core | diff.patch |', '| performance | other | diff.patch |'), levels).code)
    .not.toEqual(counts.code);

  const { prompts, levelQueue, notes } = makePrompts();
  levelQueue.push({ kind: 'accept' });
  await runGateLevelStep({ stored: undefined, prompts });
  expect(notes).toHaveLength(1);
  const box = notes[0].message;
  expect(displayedRow(box, 'Review agents for code changes')).toEqual(counts.code);
  expect(displayedRow(box, 'Review agents for docs only')).toEqual(counts.docs);
  expect(box).toContain('With compliance on: one more review agent at each level.');
  const table = tableRows(docs.split('The quality gate level box summarizes these checks:')[1]?.split('\n\nWith compliance on:')[0] ?? '');
  expect(table).toHaveLength(10);
  expect(table[0]).toEqual(['Check', ...GATE_LEVELS.map(level => `\`${level}\``)]);
  for (const [label, ...values] of table.slice(1)) {
    expect(displayedRow(box, label), label).toEqual(values);
  }
  expect(docs).toContain('With compliance on: one more review agent at each level.');
});

it('the gate box agrees with the implement and resolve command sources', async () => {
  const [implement, resolve, resolveLevels, validate, triage, tiers] = await Promise.all([
    'commands/implement.mds', 'commands/resolve.mds',
    'skills/agent-references/references/commands/resolve-levels.md', 'agents/validate.md', 'agents/triage.mds',
    'skills/agent-references/references/triage/severity-tiers.md',
  ].map(file => fs.readFile(new URL(file, ASSETS), 'utf8')));
  const { prompts, levelQueue, notes } = makePrompts();
  levelQueue.push({ kind: 'accept' });
  await runGateLevelStep({ stored: undefined, prompts });
  expect(notes).toHaveLength(1);
  const box = notes[0].message;

  expect(implement).toMatch(/At `standard` and `lean`, skip the Polish spawn/u);
  expect(implement).toContain('Agent(subagent_type="Polish")');
  expect(resolve).toContain('Agent(subagent_type="Polish", run_in_background=false)');
  expect(tableRows(resolveLevels)).toContainEqual(['6 Polish', 'skip', 'skip']);
  expect(displayedRow(box, 'Polish (cleans up the code)')).toEqual(['yes', 'no', 'no']);

  expect(implement).toContain('Validate, the CI gate, the evidence claims and the compliance directive run at every level.');
  expect(implement).toMatch(/Agent\(subagent_type="Validate"\):\n"GATE_LEVEL: \{GATE_LEVEL\}[^"\n]*\n[^"\n]+\n[^"\n]+\n[^"\n]+\nRun build, typecheck, lint, test\./u);
  expect(validate).toMatch(/Only if the first `GATE_LEVEL:` line is exactly `lean`, run it last/u);
  expect(validate).toContain('npm run -s lint-pack');
  expect(displayedRow(box, 'Tests and lint')).toEqual(['yes', 'yes', 'yes (1)']);
  expect(box).toContain('(1) implement also runs the lint-pack script');

  expect(resolve).toContain('No level changes the Triage security gate or the ESCALATED route.');
  expect(resolve.includes('Agent(subagent_type="Triage")'), 'Resolve spawns Triage').toBe(true);
  expect(tableRows(resolveLevels)).toContainEqual(['2 Global Triage', 'pass level', 'pass level']);
  expect(resolveLevels).toContain('puts the line `GATE_LEVEL: {GATE_LEVEL}` first');
  expect(triage).toContain('A security finding keeps its matrix verdict, FIX_NOW or ESCALATED, at every severity');
  expect(displayedRow(box, 'security')).toEqual(['yes (2)', 'yes (2)', 'yes (2)']);
  expect(box).toContain('(2) Or it asks you to decide.');

  expect(triage).toMatch(/At `full`, skip this section and triage as written\. At `standard` or `lean`/u);
  expect(triage).toContain('**3. FIX_NOW** (DEFAULT for valid issues)');
  expect(triage).toContain('In all other cases, severity, age and confidence never decide.');
  expect(tiers).toContain('CRITICAL or HIGH → FIX_NOW');
  expect(tiers).toContain('LOW, except a security finding → DEFER');
  expect(tiers).toContain('Pre-existing, except a security finding → FIX_SEPARATE');
  expect(tiers).toMatch(/^0\. A security finding keeps its matrix verdict/mu);
  expect(tiers).toContain('BATCH: FIX_NOW');
  expect(tiers).toContain('Anything else (duplication, complexity, types, architecture, performance, dead code, missing or flaky tests) → DEFER.');
  expect(displayedRow(box, 'critical and high')).toEqual(['yes', 'yes', 'yes']);
  expect(displayedRow(box, 'medium')).toEqual(['yes', 'some (3)', 'some (3)']);
  expect(displayedRow(box, 'low')).toEqual(['yes', 'no', 'no']);
  expect(displayedRow(box, 'older than your change (4)')).toEqual(['yes', 'no', 'no']);
  expect(box).toContain('(4) Security findings always count.');
});

// ── Fake prompt builder ────────────────────────────────────────────────────────

/**
 * What a test answers at the level prompt: a chosen level, a cancel, or `accept`, which
 * is Enter on the value the prompt showed. `accept` returns what the prompt offered as
 * `initialValue`, so a test that accepts checks that the shown start value is what Enter writes.
 */
type LevelAnswer = PromptOutcome<GateLevel> | { kind: 'accept' };

/**
 * Build a fake GateLevelPromptIO from queued responses. Responses are consumed in
 * order; the test fails loudly if a prompt is called more times than responses
 * were queued (non-vacuous assertions).
 */
function makePrompts() {
  const levelQueue: LevelAnswer[] = [];
  const notes: Array<{ message: string; title: string }> = [];
  const asked: Array<Parameters<GateLevelPromptIO['selectLevel']>[0]> = [];

  const prompts: GateLevelPromptIO = {
    note: (message, title) => { notes.push({ message, title }); },
    selectLevel: async (opts): Promise<PromptOutcome<GateLevel>> => {
      asked.push(opts);
      const next = levelQueue.shift();
      if (!next) throw new Error('No selectLevel response queued — test missing a queued outcome');
      if (next.kind === 'accept') return { kind: 'value', value: opts.initialValue };
      return next;
    },
  };

  return { prompts, levelQueue, notes, asked };
}

/** A prompt set that fails the test if anything is shown. */
function neverPrompts(): GateLevelPromptIO {
  const fail = (): never => { throw new Error('no prompt may be shown on this path'); };
  return { note: fail, selectLevel: fail };
}

// ── resolveGateLevelInitState — the --gate-level boundary ─────────────────────

describe('resolveGateLevelInitState', () => {
  it('returns undefined when the option was not passed', () => {
    expect(resolveGateLevelInitState(undefined, false)).toBeUndefined();
  });

  it('accepts each of the three levels', () => {
    expect(GATE_LEVELS).toHaveLength(3);
    for (const level of GATE_LEVELS) {
      expect(resolveGateLevelInitState(level, false)).toEqual({ ok: true, value: level });
    }
  });

  it('rejects a value that is not exactly one of the three words, naming the valid ones', () => {
    const BAD = ['Lean', 'lean ', ' lean', 'FULL', 'strict', '', 'standard,lean'];
    expect(BAD).toHaveLength(7);
    for (const value of BAD) {
      const result = resolveGateLevelInitState(value, false);
      expect(result?.ok, `expected ${JSON.stringify(value)} to be rejected`).toBe(false);
      if (result !== undefined && !result.ok) {
        expect(result.error).toContain('Valid levels: full, standard, lean');
      }
    }
  });

  it('passes the parser error through unchanged, as the tracker and compliance parsers do', () => {
    for (const value of ['Lean', 'strict', '']) {
      const parsed = parseGateLevel(value);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(resolveGateLevelInitState(value, false)).toEqual({ ok: false, error: parsed.error });
      }
    }
  });

  it('refuses --hud-only with a valid level instead of ignoring the flag', () => {
    const result = resolveGateLevelInitState('lean', true);
    expect(result?.ok).toBe(false);
    if (result !== undefined && !result.ok) expect(result.error).toContain('--hud-only');
  });

  it('reports a bad value before the --hud-only conflict', () => {
    const result = resolveGateLevelInitState('Lean', true);
    expect(result?.ok).toBe(false);
    if (result !== undefined && !result.ok) expect(result.error).toContain('Valid levels');
  });
});

describe('the shared gate for the level question', () => {
  const fresh = { isTTY: true, source: 'new' } as const;
  it.each([
    ['--recommended', { ...fresh, recommended: true }, false, false, false],
    ['no terminal', { ...fresh, isTTY: false }, false, false, false],
    ['interactive Yes', { ...fresh, recommendedAnswer: true }, false, false, false],
    ['--customize', { ...fresh, customize: true }, false, false, true],
    ['interactive No', { ...fresh, recommendedAnswer: false }, false, false, true],
    ['plain re-init', { ...fresh, source: 'saved' }, false, false, false],
    ['new setting on re-init', { ...fresh, source: 'saved' }, true, false, true],
    ['--gate-level with interactive No', { ...fresh, recommendedAnswer: false }, false, true, false],
    ['--gate-level with --customize', { ...fresh, customize: true }, false, true, false],
    ['--gate-level with no terminal', { ...fresh, isTTY: false }, false, true, false],
  ] as const)('%s: asks when required', (_name, input, isNew, hasCliOverride, expected) => {
    expect(shouldAsk({ ask: resolveAsk(input), isNew, hasCliOverride, canRunHere: true })).toBe(expected);
  });
});

// ── Seeding: first install default, re-init keeps the stored level ─────────────

describe('gateLevelPromptSeed and describeGateLevel', () => {
  it('a first install (no manifest) starts on the default level', () => {
    expect(DEFAULT_GATE_LEVEL).toBe('standard');
    expect(gateLevelPromptSeed(resolveSeedFeatures(null).gateLevel)).toBe('standard');
    expect(describeGateLevel(resolveSeedFeatures(null).gateLevel)).toBe('standard (default)');
  });

  it('a registry seed starts on the default level', () => {
    expect(gateLevelPromptSeed(FEATURE_DEFAULTS.gateLevel)).toBe('standard');
  });

  it('a re-init over a manifest with no key starts on the default level', () => {
    expect(gateLevelPromptSeed(resolveSeedFeatures(makeManifest()).gateLevel)).toBe('standard');
  });

  it('a re-init starts on, and names, the stored level', () => {
    for (const level of GATE_LEVELS) {
      const features = { ...makeManifest().features, gateLevel: level };
      const seed = resolveSeedFeatures(makeManifest({ features }));
      expect(gateLevelPromptSeed(seed.gateLevel)).toBe(level);
      expect(describeGateLevel(seed.gateLevel)).toBe(level);
    }
  });

  it('a malformed stored value starts on the level it reads as (full) and says why', () => {
    const MALFORMED: unknown[] = ['Lean', 'lean ', '', null, false, 0, 5, { level: 'lean' }];
    expect(MALFORMED).toHaveLength(8);
    for (const value of MALFORMED) {
      expect(gateLevelPromptSeed(value), `expected ${JSON.stringify(value)} to read as full`).toBe('full');
      expect(describeGateLevel(value)).toBe(`invalid (manifest.json; reads as ${MALFORMED_GATE_LEVEL_READS_AS})`);
    }
  });

  it('a level that cannot be read starts on the level that applies, and names no stored level', () => {
    expect(gateLevelPromptSeed(undefined, 'unreadable')).toBe(DEFAULT_GATE_LEVEL);
  });
});

describe('classifyGateLevel', () => {
  it('reads an absent value as the default', () => {
    expect(classifyGateLevel(undefined)).toEqual({ kind: 'default' });
    expect(classifyGateLevel(undefined, 'manifest')).toEqual({ kind: 'default' });
    expect(classifyGateLevel(undefined, 'rejected')).toEqual({ kind: 'default' });
  });

  it('reads each of the three words as that level', () => {
    for (const level of GATE_LEVELS) {
      expect(classifyGateLevel(level)).toEqual({ kind: 'level', level });
    }
  });

  it('reads every other present value as malformed, null and the empty string included', () => {
    const MALFORMED: unknown[] = ['Lean', 'lean ', '', null, false, 0, 5, { level: 'lean' }];
    expect(MALFORMED).toHaveLength(8);
    for (const value of MALFORMED) {
      expect(classifyGateLevel(value), `stored ${JSON.stringify(value)}`).toEqual({ kind: 'malformed' });
    }
  });

  it('reads an absent value from a manifest that cannot be read as unreadable, never as the default', () => {
    expect(classifyGateLevel(undefined, 'unreadable')).toEqual({ kind: 'unreadable' });
  });

  it('reads a value that is present as itself whatever the origin, so a recorded level is never unknown', () => {
    expect(classifyGateLevel('lean', 'unreadable')).toEqual({ kind: 'level', level: 'lean' });
    expect(classifyGateLevel('Lean', 'rejected')).toEqual({ kind: 'malformed' });
  });
});

/** An array nested `depth` levels deep, built without recursion. */
function nestedArray(depth: number): unknown {
  let value: unknown = [];
  for (let level = 0; level < depth; level++) value = [value];
  return value;
}

/** Deep enough that JSON.stringify runs out of stack, shallow enough that JSON.parse still reads it. */
const DEEP_NESTING = 200_000;

describe('storedGateLevelFromRaw', () => {
  const rawManifest = (features: Record<string, unknown>): Record<string, unknown> => ({ features });

  it('reads no level from a machine without a manifest, so a first install stays a first install', () => {
    expect(storedGateLevelFromRaw({ kind: 'absent' })).toEqual({ origin: 'manifest', value: undefined });
  });

  it('keeps the raw level of a manifest readManifest refuses, whatever the value is', () => {
    const VALUES: unknown[] = ['full', 'standard', 'lean', 'Lean', '', null, 5, false];
    expect(VALUES).toHaveLength(8);
    for (const value of VALUES) {
      const read: GateManifestRead = { kind: 'rejected', raw: rawManifest({ gateLevel: value }) };
      expect(storedGateLevelFromRaw(read), `stored ${JSON.stringify(value)}`).toEqual({ origin: 'rejected', value });
    }
  });

  it('reads no level from a refused manifest that records none', () => {
    expect(storedGateLevelFromRaw({ kind: 'rejected', raw: rawManifest({ ambient: true }) }))
      .toEqual({ origin: 'manifest', value: undefined });
  });

  it('reports a manifest that cannot be read as unreadable, and never invents a level for it', () => {
    expect(storedGateLevelFromRaw({ kind: 'corrupt' })).toEqual({ origin: 'unreadable', value: undefined });
  });

  it('reads the level of a manifest readManifest would accept as an ordinary stored level', () => {
    expect(storedGateLevelFromRaw({ kind: 'object', raw: rawManifest({ gateLevel: 'lean' }) }))
      .toEqual({ origin: 'manifest', value: 'lean' });
    expect(storedGateLevelFromRaw({ kind: 'object', raw: rawManifest({}) }))
      .toEqual({ origin: 'manifest', value: undefined });
  });

  it('reports a level that cannot be written back as JSON as unreadable, so the write that replaces the manifest cannot fail on it', () => {
    const deep = nestedArray(DEEP_NESTING);
    // The precondition: this value parses, and serializing it fails.
    expect(() => JSON.stringify(deep)).toThrow(RangeError);
    for (const kind of ['rejected', 'object'] as const) {
      const stored = storedGateLevelFromRaw({ kind, raw: rawManifest({ gateLevel: deep }) });
      expect(stored, kind).toEqual({ origin: 'unreadable', value: undefined });
    }
  });
});

describe('readStoredGateState', () => {
  let devflowDir: string;
  beforeEach(async () => {
    devflowDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-stored-gate-'));
  });
  afterEach(async () => {
    await fs.rm(devflowDir, { recursive: true, force: true });
  });
  const writeManifestText = (text: string): Promise<void> => fs.writeFile(path.join(devflowDir, 'manifest.json'), text, 'utf-8');

  it.each([false, true])('uses a readable legacy manifest without a raw read (reset: %s)', async reset => {
    const manifest = makeManifest();
    const { memory, ...features } = manifest.features;
    await writeManifestText(JSON.stringify({ ...manifest, features: { ...features, gateLevel: 'lean' } }));
    const prior = await readManifest(devflowDir, { heal: false });
    expect(prior?.features.memory).toBe(true);

    expect(await readStoredGateState(devflowDir, prior, reset)).toEqual({
      stored: { origin: 'manifest', value: 'lean' }, rawKind: null,
    });
  });

  it('reports a missing file as absent, not unreadable', async () => {
    expect(await readStoredGateState(devflowDir, null, false)).toEqual({
      stored: { origin: 'manifest', value: undefined }, rawKind: 'absent',
    });
  });

  it.each(['full', 'Lean', null])('keeps the raw level %s from a rejected manifest', async value => {
    await writeManifestText(JSON.stringify({ features: { gateLevel: value } }));
    expect(await readStoredGateState(devflowDir, null, false)).toEqual({
      stored: { origin: 'rejected', value }, rawKind: 'rejected',
    });
  });

  it('reports a rejection for a missing ambient key even when there is no gate level', async () => {
    const manifest = makeManifest();
    const { ambient, ...features } = manifest.features;
    await writeManifestText(JSON.stringify({ ...manifest, features }));
    const prior = await readManifest(devflowDir, { heal: false });
    expect(prior).toBeNull();

    expect(await readStoredGateState(devflowDir, prior, false)).toEqual({
      stored: { origin: 'manifest', value: undefined }, rawKind: 'rejected',
    });
  });

  it('reports a corrupt manifest as unreadable', async () => {
    await writeManifestText('{not json');
    expect(await readStoredGateState(devflowDir, null, false)).toEqual({
      stored: { origin: 'unreadable', value: undefined }, rawKind: 'corrupt',
    });
  });

  it('reports a level nested too deeply to write back as unreadable', async () => {
    await writeManifestText(`{"features":{"gateLevel":${'['.repeat(DEEP_NESTING)}${']'.repeat(DEEP_NESTING)}}}`);
    expect(await readStoredGateState(devflowDir, null, false)).toEqual({
      stored: { origin: 'unreadable', value: undefined }, rawKind: 'rejected',
    });
  });

  it('on reset, reads a rejected manifest level as the level the run replaces', async () => {
    await writeManifestText(JSON.stringify({ features: { gateLevel: 'full' } }));
    expect(await readStoredGateState(devflowDir, null, true)).toEqual({
      stored: { origin: 'rejected', value: 'full' }, rawKind: 'rejected',
    });
  });

  it('reports the raw corruption even when reset suppresses the gate warning', async () => {
    await writeManifestText('{not json');
    expect(await readStoredGateState(devflowDir, null, true)).toEqual({
      stored: { origin: 'manifest', value: undefined }, rawKind: 'corrupt',
    });
  });
});

describe('carriedGateLevel', () => {
  const manifest = makeManifest({ features: { ...makeManifest().features, gateLevel: 'lean' } });

  it('over a manifest readManifest returned, carries the seed level', () => {
    expect(carriedGateLevel({ manifest, reset: false, stored: { origin: 'manifest', value: 'lean' }, seedLevel: 'lean' }))
      .toEqual({ origin: 'manifest', value: 'lean' });
  });

  it('when readManifest returned none, carries the level read raw, malformed and null included', () => {
    for (const value of ['full', 'Lean', null]) {
      expect(carriedGateLevel({ manifest: null, reset: false, stored: { origin: 'rejected', value }, seedLevel: undefined }), `stored ${JSON.stringify(value)}`)
        .toEqual({ origin: 'rejected', value });
    }
  });

  it('when the raw read finds a manifest readManifest returned none for, carries its level, as --hud-only does', () => {
    expect(carriedGateLevel({ manifest: null, reset: false, stored: { origin: 'manifest', value: 'full' }, seedLevel: undefined }))
      .toEqual({ origin: 'manifest', value: 'full' });
  });

  it('carries no level for a manifest that cannot be read, and keeps the origin', () => {
    expect(carriedGateLevel({ manifest: null, reset: false, stored: { origin: 'unreadable', value: undefined }, seedLevel: undefined }))
      .toEqual({ origin: 'unreadable', value: undefined });
  });

  it('on a first install carries no level', () => {
    expect(carriedGateLevel({ manifest: null, reset: false, stored: { origin: 'manifest', value: undefined }, seedLevel: undefined }))
      .toEqual({ origin: 'manifest', value: undefined });
  });

  it('under --reset carries the seed level alone, whatever was stored', () => {
    const STORED = [
      { origin: 'rejected', value: 'full' },
      { origin: 'manifest', value: 'full' },
      { origin: 'unreadable', value: undefined },
    ] as const;
    for (const stored of STORED) {
      expect(carriedGateLevel({ manifest: null, reset: true, stored, seedLevel: undefined }), stored.origin)
        .toEqual({ origin: 'manifest', value: undefined });
    }
    expect(carriedGateLevel({ manifest, reset: true, stored: { origin: 'manifest', value: 'lean' }, seedLevel: undefined }))
      .toEqual({ origin: 'manifest', value: undefined });
  });
});

const GATE_LEVEL_NOTE_LINE_MAX = 72;

/** One note the step showed, and the origin of the stored level it was built for. */
interface PromptNote {
  readonly origin: string;
  readonly stored: string;
  readonly message: string;
}

function collectGateLevelPromptLengthDefects(notes: readonly PromptNote[]): string[] {
  return notes.flatMap(note => note.message.split('\n').flatMap((line, index) =>
    line.length <= GATE_LEVEL_NOTE_LINE_MAX ? [] : [
      `a note line (${note.origin} origin, stored ${note.stored}, line ${index + 1}) is ${line.length} characters, `
      + `over the ${GATE_LEVEL_NOTE_LINE_MAX} limit`,
    ]));
}

/** The stored values a note is built for: nothing recorded, every level, and a malformed value. */
const NOTE_STORED_VALUES: readonly unknown[] = [undefined, ...GATE_LEVELS, 'ZZ-raw-canary'];

/** The note the real step shows, for every origin of the stored level and every stored value. */
async function showRealNotes(): Promise<PromptNote[]> {
  const out: PromptNote[] = [];
  for (const origin of STORED_GATE_LEVEL_ORIGINS) {
    for (const stored of NOTE_STORED_VALUES) {
      const { prompts, levelQueue, notes } = makePrompts();
      levelQueue.push({ kind: 'accept' });
      await runGateLevelStep({ stored, storedOrigin: origin, prompts });
      expect(notes).toHaveLength(1);
      out.push({ origin, stored: JSON.stringify(stored) ?? 'undefined', message: notes[0].message });
    }
  }
  return out;
}

describe('the gate-level prompt fits an 80-column terminal', () => {
  it('fits every stored value and origin', async () => {
    const notes = await showRealNotes();
    expect(new Set(notes.map(note => note.origin))).toEqual(new Set(STORED_GATE_LEVEL_ORIGINS));
    expect(notes).toHaveLength(STORED_GATE_LEVEL_ORIGINS.length * NOTE_STORED_VALUES.length);
    for (const { message } of notes) {
      expect(message).toContain('Review agents for code changes');
      expect(message).toContain('Current setting:');
    }
    expect(collectGateLevelPromptLengthDefects(notes)).toEqual([]);
  });

  it('reports an overlong note line for each origin', () => {
    const text = (length: number): string => 'x'.repeat(length);
    const note = (origin: string, message: string): PromptNote => ({ origin, stored: '"lean"', message });
    expect(collectGateLevelPromptLengthDefects([note('manifest', text(GATE_LEVEL_NOTE_LINE_MAX))])).toEqual([]);
    for (const origin of STORED_GATE_LEVEL_ORIGINS) {
      expect(collectGateLevelPromptLengthDefects([note(origin, `line 1\n${text(GATE_LEVEL_NOTE_LINE_MAX + 1)}`)])).toEqual([
        `a note line (${origin} origin, stored "lean", line 2) is ${GATE_LEVEL_NOTE_LINE_MAX + 1} characters, `
        + `over the ${GATE_LEVEL_NOTE_LINE_MAX} limit`,
      ]);
    }
  });
});

// ── runGateLevelStep ───────────────────────────────────────────────────────────

describe('runGateLevelStep', () => {
  it('first install: the select starts on the default level and offers all three', async () => {
    const { prompts, levelQueue, asked } = makePrompts();
    levelQueue.push({ kind: 'accept' });

    await runGateLevelStep({ stored: undefined, prompts });

    expect(asked).toHaveLength(1);
    expect(asked[0].message).toBe('Which level?');
    expect(asked[0].initialValue).toBe('standard');
    expect(asked[0].options).toEqual(GATE_LEVELS.map(level => ({ value: level, label: level })));
  });

  it('re-init: the select starts on the stored level, and accepting it keeps it', async () => {
    for (const stored of GATE_LEVELS) {
      const { prompts, levelQueue, asked } = makePrompts();
      // Accept the prompt exactly as shown: Enter on whatever it starts on.
      levelQueue.push({ kind: 'accept' });

      const outcome = await runGateLevelStep({ stored, prompts });

      expect(asked[0].initialValue).toBe(stored);
      expect(outcome).toEqual({ kind: 'resolved', level: stored });
    }
  });

  it('the note shows the current machine value', async () => {
    const { prompts, levelQueue, notes } = makePrompts();
    levelQueue.push({ kind: 'accept' });

    await runGateLevelStep({ stored: 'lean', prompts });

    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe('Quality gate level');
    expect(notes[0].message).toContain('Current setting: lean');
  });

  it('the table names all three levels in select order', async () => {
    const { prompts, levelQueue, notes } = makePrompts();
    levelQueue.push({ kind: 'accept' });
    await runGateLevelStep({ stored: undefined, prompts });
    expect(notes[0].message.split('\n').map(line => line.trim().split(/ {2,}/))).toContainEqual(GATE_LEVELS);
  });

  it('the note on a first install names the default', async () => {
    const { prompts, levelQueue, notes } = makePrompts();
    levelQueue.push({ kind: 'accept' });

    await runGateLevelStep({ stored: undefined, prompts });

    expect(notes[0].message).toContain('Current setting: standard (default)');
  });

  it('a level read from a refused manifest: the note names it and the select starts on it', async () => {
    const { prompts, levelQueue, notes, asked } = makePrompts();
    levelQueue.push({ kind: 'accept' });

    const outcome = await runGateLevelStep({ stored: 'full', storedOrigin: 'rejected', prompts });

    expect(notes[0].message).toContain('Current setting: full');
    expect(notes[0].message).toContain('devflow rejects');
    expect(notes[0].message).not.toContain('standard (default)');
    expect(asked[0].initialValue).toBe('full');
    expect(outcome).toEqual({ kind: 'resolved', level: 'full' });
  });

  it('a malformed level read from a refused manifest: the note says how it reads, never the raw value', async () => {
    const { prompts, levelQueue, notes, asked } = makePrompts();
    levelQueue.push({ kind: 'accept' });

    await runGateLevelStep({ stored: 'ZZ-raw-canary', storedOrigin: 'rejected', prompts });

    expect(notes[0].message).toContain('Current setting: invalid (manifest.json; reads as full)');
    expect(notes[0].message).not.toContain('ZZ-raw-canary');
    expect(asked[0].initialValue).toBe('full');
  });

  it('a stored level that cannot be read: the note says so and never shows the default as if it were stored', async () => {
    const { prompts, levelQueue, notes, asked } = makePrompts();
    levelQueue.push({ kind: 'accept' });

    await runGateLevelStep({ stored: undefined, storedOrigin: 'unreadable', prompts });

    expect(notes[0].message).toContain('Current setting: unknown');
    expect(notes[0].message).toContain('cannot be read');
    expect(notes[0].message).toContain('standard applies');
    expect(notes[0].message).not.toContain('standard (default)');
    expect(asked[0].initialValue).toBe('standard');
  });

  it('returns the chosen level when it differs from the starting one', async () => {
    const { prompts, levelQueue } = makePrompts();
    levelQueue.push({ kind: 'value', value: 'lean' });

    expect(await runGateLevelStep({ stored: 'full', prompts })).toEqual({ kind: 'resolved', level: 'lean' });
  });

  it('returns cancelled when the user presses Escape, without throwing', async () => {
    const { prompts, levelQueue } = makePrompts();
    levelQueue.push({ kind: 'cancel' });

    expect(await runGateLevelStep({ stored: 'lean', prompts })).toEqual({ kind: 'cancelled' });
  });

  it('does not exit the process', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    try {
      const { prompts, levelQueue } = makePrompts();
      levelQueue.push({ kind: 'cancel' });
      await runGateLevelStep({ stored: undefined, prompts });
      expect(exit).not.toHaveBeenCalled();
    } finally {
      exit.mockRestore();
    }
  });
});

// ── resolveGateLevelInitState + resolveGateLevelForInit: the init paths ───────

describe('resolveGateLevelForInit', () => {
  const base = { cliLevel: undefined, stored: undefined, storedOrigin: 'manifest', ask: false } as const;

  it.each([undefined, 'full', 'standard', 'lean', 'Lean', '', null, 5])('without a choice, carries %s as stored', async stored => {
    expect(await resolveGateLevelForInit({ ...base, stored, prompts: neverPrompts() }))
      .toEqual({ kind: 'resolved', level: stored, carried: true });
  });

  it.each(['full', 'ZZ-raw-canary', null])('carries %s from a rejected manifest when there is no question', async stored => {
    expect(await resolveGateLevelForInit({ ...base, stored, storedOrigin: 'rejected', prompts: neverPrompts() }))
      .toEqual({ kind: 'resolved', level: stored, carried: true });
  });

  it('records Recommended only if there is no stored choice', async () => {
    const opts = { ...base, recommendedLevel: 'lean', prompts: neverPrompts() } as const;
    expect(await resolveGateLevelForInit(opts)).toEqual({ kind: 'resolved', level: 'lean', carried: false });
    for (const stored of ['full', null]) {
      expect(await resolveGateLevelForInit({ ...opts, stored })).toEqual({ kind: 'resolved', level: stored, carried: true });
    }
  });

  it.each(['manifest', 'rejected', 'unreadable'] as const)('uses the flag without a question, with origin %s', async storedOrigin => {
    expect(await resolveGateLevelForInit({
      ...base, ask: true, cliLevel: 'lean', stored: 'Lean', storedOrigin, recommendedLevel: 'full', prompts: neverPrompts(),
    })).toEqual({ kind: 'resolved', level: 'lean', carried: false });
  });

  it.each([
    ['manifest', undefined, 'standard', 'Current setting: standard (default)'],
    ['manifest', 'full', 'full', 'Current setting: full'],
    ['rejected', 'full', 'full', 'devflow rejects'],
    ['unreadable', undefined, 'standard', 'Current setting: unknown'],
  ] as const)('accepts the shown level for origin %s and value %s', async (storedOrigin, stored, initialValue, current) => {
    const { prompts, levelQueue, notes, asked } = makePrompts();
    levelQueue.push({ kind: 'accept' });
    expect(await resolveGateLevelForInit({ ...base, stored, storedOrigin, ask: true, prompts }))
      .toEqual({ kind: 'resolved', level: initialValue, carried: false });
    expect(asked[0].initialValue).toBe(initialValue);
    expect(notes[0].message).toContain(current);
  });

  it('uses a different answer in place of the stored level', async () => {
    const { prompts, levelQueue } = makePrompts();
    levelQueue.push({ kind: 'value', value: 'lean' });
    expect(await resolveGateLevelForInit({ ...base, ask: true, stored: 'full', prompts }))
      .toEqual({ kind: 'resolved', level: 'lean', carried: false });
  });

  it('returns a cancelled question without a level', async () => {
    const { prompts, levelQueue } = makePrompts();
    levelQueue.push({ kind: 'cancel' });
    expect(await resolveGateLevelForInit({ ...base, ask: true, stored: 'lean', prompts }))
      .toEqual({ kind: 'cancelled' });
  });
});

// ── formatGateLevelSummary ─────────────────────────────────────────────────────

describe('formatGateLevelSummary', () => {
  it('names the level the run recorded, as the machine default', () => {
    const lines = formatGateLevelSummary({ level: 'lean', priorLevel: 'full', kept: false, manifestWritten: true });
    expect(lines).toHaveLength(1);
    expect(lines[0].level).toBe('info');
    expect(lines[0].message).toContain('Gate level: lean');
    expect(lines[0].message).toContain('machine default');
    expect(lines[0].message).toContain('devflow gates --set');
  });

  it('names the default when no level is recorded', () => {
    const [line] = formatGateLevelSummary({ level: undefined, priorLevel: undefined, kept: false, manifestWritten: true });
    expect(line.message).toContain('Gate level: standard (default)');
  });

  it('shows the level a malformed stored value reads as, not the raw value', () => {
    const [line] = formatGateLevelSummary({ level: 'ZZ-raw-canary', priorLevel: 'ZZ-raw-canary', kept: false, manifestWritten: true });
    expect(line.message).toContain('Gate level: invalid (manifest.json; reads as full)');
    expect(line.message).not.toContain('ZZ-raw-canary');
  });

  it('when the manifest was not written, reports the prior level and warns that the gate level did not change', () => {
    const [line] = formatGateLevelSummary({ level: 'lean', priorLevel: 'full', kept: false, manifestWritten: false });
    expect(line.level).toBe('warn');
    expect(line.message).toContain('Gate level: full');
    expect(line.message).not.toContain('lean');
    expect(line.message).toContain('so the gate level did not change');
    expect(line.message).not.toContain('changed nothing');
  });

  describe('a run that changes the level names the prior one', () => {
    const only = (input: Parameters<typeof formatGateLevelSummary>[0]): string => {
      const lines = formatGateLevelSummary(input);
      expect(lines).toHaveLength(1);
      expect(lines[0].level).toBe('info');
      return lines[0].message;
    };

    it('--reset over a stored level: the default it falls back to, and the level it replaced', () => {
      expect(only({ level: undefined, priorLevel: 'lean', kept: false, manifestWritten: true }))
        .toContain('Gate level: standard (default) (was lean) — the machine default');
    });

    it('a chosen level over another: the level it replaced', () => {
      expect(only({ level: 'lean', priorLevel: 'full', kept: false, manifestWritten: true }))
        .toContain('Gate level: lean (was full) — the machine default');
    });

    it('a chosen level over a default nobody recorded: the level that applied until now', () => {
      expect(only({ level: 'lean', priorLevel: undefined, kept: false, manifestWritten: true }))
        .toContain('Gate level: lean (was standard) — the machine default');
    });

    it('a chosen level over a malformed one: the level that malformed value read as, never the raw value', () => {
      const message = only({ level: 'lean', priorLevel: 'ZZ-raw-canary', kept: false, manifestWritten: true });
      expect(message).toContain('Gate level: lean (was full)');
      expect(message).not.toContain('ZZ-raw-canary');
    });

    it('is silent when the level that applies did not change', () => {
      const SAME: Array<[unknown, unknown, string]> = [
        ['lean', 'lean', 'the same level'],
        [undefined, undefined, 'a first install'],
        ['standard', undefined, 'an explicit standard over the default'],
        [undefined, 'standard', 'the default over a stored standard'],
        ['ZZ-raw-canary', 'ZZ-raw-canary', 'a malformed value written back as it was stored'],
        ['full', 'ZZ-raw-canary', 'the level a malformed value reads as, accepted at the prompt'],
        [null, null, 'a null written back as it was stored'],
      ];
      expect(SAME).toHaveLength(7);
      for (const [level, priorLevel, label] of SAME) {
        expect(only({ level, priorLevel, kept: false, manifestWritten: true }), label).not.toContain('(was');
      }
    });
  });

  describe('a level read from a refused manifest', () => {
    it('--reset over it: the default it falls back to, the level it replaced, and no claim that it was kept', () => {
      const lines = formatGateLevelSummary({ level: undefined, priorLevel: 'full', priorOrigin: 'rejected', kept: false, manifestWritten: true });
      expect(lines).toHaveLength(1);
      expect(lines[0].level).toBe('info');
      expect(lines[0].message).toContain('Gate level: standard (default) (was full) — the machine default');
    });

    it('names the kept level, and warns that init kept it while it replaced the refused manifest', () => {
      const lines = formatGateLevelSummary({ level: 'full', priorLevel: 'full', priorOrigin: 'rejected', kept: true, manifestWritten: true });
      expect(lines).toHaveLength(2);
      expect(lines[0].level).toBe('info');
      expect(lines[0].message).toContain('Gate level: full');
      expect(lines[0].message).not.toContain('(default)');
      expect(lines[1].level).toBe('warn');
      expect(lines[1].message).toContain('kept the stored gate level');
      expect(lines[1].message).toContain('replaced a manifest that devflow rejects');
    });

    it('names no prior level for a level it kept', () => {
      const lines = formatGateLevelSummary({ level: 'full', priorLevel: 'full', priorOrigin: 'rejected', kept: true, manifestWritten: true });
      expect(lines[0].message).not.toContain('(was');
    });

    it('says nothing of a kept level when the run set another one, and names the level it replaced', () => {
      const lines = formatGateLevelSummary({ level: 'lean', priorLevel: 'full', priorOrigin: 'rejected', kept: false, manifestWritten: true });
      expect(lines).toHaveLength(1);
      expect(lines[0].message).toContain('Gate level: lean (was full)');
    });

    it('says nothing of a kept level when the user chose the level the manifest stored (--gate-level, or an answer at the prompt)', () => {
      for (const priorLevel of ['full', 'ZZ-raw-canary']) {
        const lines = formatGateLevelSummary({ level: priorLevel, priorLevel, priorOrigin: 'rejected', kept: false, manifestWritten: true });
        expect(lines, `stored ${priorLevel}`).toHaveLength(1);
        expect(lines[0].level).toBe('info');
        expect(lines[0].message).not.toContain('kept');
      }
    });

    it('keeps a malformed level as it is stored, names how it reads, and never prints the raw value', () => {
      const lines = formatGateLevelSummary({ level: 'ZZ-raw-canary', priorLevel: 'ZZ-raw-canary', priorOrigin: 'rejected', kept: true, manifestWritten: true });
      expect(lines).toHaveLength(2);
      expect(lines[0].message).toContain('Gate level: invalid (manifest.json; reads as full)');
      expect(lines[0].message).not.toContain('(was');
      expect(lines.map(line => line.message).join('\n')).not.toContain('ZZ-raw-canary');
    });

    it('when the manifest was not written, names the level still on disk and claims nothing was kept', () => {
      const lines = formatGateLevelSummary({ level: 'full', priorLevel: 'full', priorOrigin: 'rejected', kept: true, manifestWritten: false });
      expect(lines).toHaveLength(1);
      expect(lines[0].level).toBe('warn');
      expect(lines[0].message).toContain('Gate level: full');
      expect(lines[0].message).toContain('so the gate level did not change');
    });
  });

  describe('a stored level that cannot be read', () => {
    it('warns that it could not be read, names the level that applies, and says how to set it again', () => {
      const lines = formatGateLevelSummary({ level: undefined, priorLevel: undefined, priorOrigin: 'unreadable', kept: false, manifestWritten: true });
      expect(lines).toHaveLength(1);
      expect(lines[0].level).toBe('warn');
      expect(lines[0].message).toContain('could not be read');
      expect(lines[0].message).toContain('standard');
      expect(lines[0].message).toContain('machine default');
      expect(lines[0].message).toContain('devflow gates --set <level>');
      expect(lines[0].message).not.toContain('standard (default)');
    });

    it('is a plain summary line when the run recorded a level, with no prior level invented for it', () => {
      const lines = formatGateLevelSummary({ level: 'lean', priorLevel: undefined, priorOrigin: 'unreadable', kept: false, manifestWritten: true });
      expect(lines).toHaveLength(1);
      expect(lines[0].level).toBe('info');
      expect(lines[0].message).toContain('Gate level: lean');
      expect(lines[0].message).not.toContain('(was');
    });

    it('when the manifest was not written, does not show the default as the prior level', () => {
      const lines = formatGateLevelSummary({ level: undefined, priorLevel: undefined, priorOrigin: 'unreadable', kept: false, manifestWritten: false });
      expect(lines).toHaveLength(1);
      expect(lines[0].level).toBe('warn');
      expect(lines[0].message).toContain('cannot be read');
      expect(lines[0].message).toContain('so the gate level did not change');
      expect(lines[0].message).not.toContain('standard (default)');
    });
  });
});

// ── Parity with devflow gates ──────────────────────────────────────────────────

describe('the init prompt and devflow gates describe the same levels', () => {
  const sorted = (keys: readonly string[]): string[] => [...keys].sort();

  describe('the exact text of the tables is pinned', () => {
    const UPDATE_BOTH =
      'The init prompt and devflow gates (GATE_LEVEL_EFFECT, GATE_LEVEL_MEANINGS) '
      + 'describe the same levels. Update the other table too, then update this pin.';

    it('GATE_LEVEL_EFFECT', () => {
      expect(
        GATE_LEVEL_EFFECT,
        `GATE_LEVEL_EFFECT changed. ${UPDATE_BOTH}`,
      ).toBe(
        '/devflow:code-review and /devflow:plan read the level: standard and lean run fewer review focuses and fewer planning agents. '
        + 'At lean, /devflow:implement has Validate run the project\'s lint pack. '
        + '/devflow:implement and /devflow:resolve also read the level and name it in their report; at standard and lean they skip Polish, and full keeps it. '
        + 'At lean, /devflow:implement skips Harden on a docs-only diff. '
        + 'At standard and lean, /devflow:implement runs one initial Evaluate pass and at most one Fix round. After a complete Fix, it checks only the security misalignments again, at most once. '
        + 'At standard and lean, /devflow:resolve applies severity tiers: it fixes or escalates every security finding, fixes CRITICAL, HIGH and severe MEDIUM findings in the branch\'s own code, fixes prose-only MEDIUM findings with text edits alone, and defers lower findings and pre-existing non-security findings: to one backlog issue with compliance on, else to the final report and a local file. '
        + 'The effect check can send a deferred MEDIUM finding to Code, never a LOW or pre-existing one, and gives findings with no real effect no fix or ticket. '
        + 'At full, /devflow:resolve fixes each real fault in a touched file and drops what is no real fault.'
        + ' For a code change, review uses 8 to 19 reviewers at full, 8 to 18 at standard, and 3 at lean. A docs-only change uses 3 at each level. With compliance on: one more reviewer at each level.',
      );
    });

    it('GATE_LEVEL_MEANINGS', () => {
      expect({ ...GATE_LEVEL_MEANINGS }, `GATE_LEVEL_MEANINGS changed. ${UPDATE_BOTH}`).toEqual({
        full: 'the most checking; any value that is not a level also reads as full',
        standard: 'the default when no level is set',
        lean: 'the least checking',
      });
    });
  });

  it('gates describes every level in the registry', () => {
    expect(sorted(Object.keys(GATE_LEVEL_MEANINGS))).toEqual(sorted(GATE_LEVELS));
    for (const level of GATE_LEVELS) {
      expect(GATE_LEVEL_MEANINGS[level].length, `meaning for ${level}`).toBeGreaterThan(0);
    }
  });

  it('both name the one level a malformed value reads as, and no other', () => {
    const meaningsThatFold = GATE_LEVELS.filter(level => GATE_LEVEL_MEANINGS[level].includes('reads as'));
    expect(meaningsThatFold).toEqual([MALFORMED_GATE_LEVEL_READS_AS]);
    expect(GATE_LEVEL_MEANINGS[MALFORMED_GATE_LEVEL_READS_AS]).toContain(`reads as ${MALFORMED_GATE_LEVEL_READS_AS}`);
    expect(describeGateLevel('Lean')).toContain(`reads as ${MALFORMED_GATE_LEVEL_READS_AS}`);
    expect(gateLevelPromptSeed('Lean')).toBe(MALFORMED_GATE_LEVEL_READS_AS);
  });

  it('init words a malformed value exactly as the Machine line of devflow gates does', () => {
    const { lines } = renderGateStatus({
      kind: 'resolved',
      manifest: 'readable',
      manifestPath: '/home/user/.devflow/manifest.json',
      level: MALFORMED_GATE_LEVEL_READS_AS,
      source: 'machine',
      invalid: true,
      machine: 'invalid',
      trackedWarning: null,
    });
    expect(lines).toContain(`Machine:   ${describeGateLevel('Lean')}`);
  });

  it('matches the Polish and lint-pack effects', async () => {
    const { prompts, levelQueue, notes } = makePrompts();
    levelQueue.push({ kind: 'accept' });
    await runGateLevelStep({ stored: undefined, prompts });
    const polish = displayedRow(notes[0].message, 'Polish (cleans up the code)');
    const lint = displayedRow(notes[0].message, 'Tests and lint');
    expect(polish).toHaveLength(GATE_LEVELS.length);
    expect(lint).toHaveLength(GATE_LEVELS.length);
    const noPolish = GATE_LEVELS.filter((_, i) => polish?.[i] === 'no');
    const lintPack = GATE_LEVELS.filter((_, i) => lint?.[i] === 'yes (1)');
    expect(noPolish).toEqual(['standard', 'lean']);
    expect(lintPack).toEqual(['lean']);
    expect(GATE_LEVEL_EFFECT).toContain(`at ${noPolish.join(' and ')} they skip Polish, and full keeps it`);
    expect(GATE_LEVEL_EFFECT).toMatch(new RegExp(`At ${lintPack[0]}, .*lint pack`));
  });
});

// ── Both wizard paths reach one gate decision ─────────────────────────────────

describe('init gate level wiring', () => {
  const INIT_SOURCE = new URL('../src/cli/commands/init.ts', import.meta.url);
  const QUESTIONS_SOURCE = new URL('../src/cli/commands/init-questions.ts', import.meta.url);

  /** The `resolveGateLevelForInit({...})` call, verbatim. Throws when it is not findable. */
  function gateCall(source: string): string {
    const call = /resolveGateLevelForInit\(\{[\s\S]*?\}\)/.exec(source);
    if (call === null) throw new Error('Cannot find the resolveGateLevelForInit call in init-questions.ts');
    return call[0];
  }

  it('calls the one shared helper in the question flow', async () => {
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    const questions = await fs.readFile(QUESTIONS_SOURCE, 'utf-8');
    expect(questions.match(/resolveGateLevelForInit\(\{/g)).toHaveLength(1);
    expect(source.match(/await askInitQuestions\(questionInput\)/g)).toHaveLength(1);
  });

  it('takes the gate level and carried marker from the one decision', async () => {
    const questions = await fs.readFile(QUESTIONS_SOURCE, 'utf-8');
    expect(questions.match(/\bconst gateDecision = await resolveGateLevelForInit\(/g)).toHaveLength(1);
    expect(questions).toContain('gateLevel: { level: gateDecision.level, carried: gateDecision.carried, origin: carriedGate.origin },');
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    expect(source).not.toMatch(/\b(?:carriedGateLevel|resolveGateLevelForInit)\(/);
    expect(source).toContain('{ gateLevel: answers.gateLevel.level }');
  });

  it('starts the gate level from the one shared decision over the seed and stored reading', async () => {
    const init = await fs.readFile(INIT_SOURCE, 'utf-8');
    const input = /const questionInput = \{[\s\S]*?\n    \};/.exec(init);
    expect(input?.[0]).toContain('seed, manifest: seedManifest, reset: !!options.reset, storedGate,');
    const source = await fs.readFile(QUESTIONS_SOURCE, 'utf-8');
    const call = /const carriedGate = carriedGateLevel\(\{[\s\S]*?\}\);/.exec(source);
    expect(call, 'Cannot find the carriedGateLevel call in init-questions.ts').not.toBeNull();
    const lines = (call?.[0] ?? '').split('\n').map(line => line.trim());
    expect(lines).toContain('manifest,');
    expect(lines).toContain('reset,');
    expect(lines).toContain('stored: storedGate,');
    expect(lines).toContain('seedLevel: seed.gateLevel,');
  });

  it('forwards the shared setting gate directly', async () => {
    const call = gateCall(await fs.readFile(QUESTIONS_SOURCE, 'utf-8'));
    expect(call).toContain("ask: askSetting('gateLevel', overrides.gateLevel !== undefined)");
  });

  it('forwards the carried level and where init found it', async () => {
    const lines = gateCall(await fs.readFile(QUESTIONS_SOURCE, 'utf-8')).split('\n').map(line => line.trim());
    expect(lines).toContain('stored: carriedGate.value,');
    expect(lines).toContain('storedOrigin: carriedGate.origin,');
  });

  it('tells the summary the stored level was kept only when it is the carried level of a refused manifest', async () => {
    const source = await fs.readFile(INIT_SOURCE, 'utf-8');
    const call = /formatGateLevelSummary\(\{\s*level: answers\.gateLevel\.level,[\s\S]*?\}\)/.exec(source);
    expect(call, 'the init summary call is not findable in init.ts').not.toBeNull();
    const lines = (call?.[0] ?? '').split('\n').map(line => line.trim());
    expect(lines).toContain("kept: answers.gateLevel.carried && answers.gateLevel.origin === 'rejected',");
  });
});
