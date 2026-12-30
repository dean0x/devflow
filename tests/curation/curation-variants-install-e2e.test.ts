/**
 * End to end: the machine's tdd and compliance switches decide which prompts and
 * which skill the install carries (D-VARIANT-INSTALL, and #648).
 *
 * Drives the REAL compiled CLI (`node dist/cli.js`) against isolated temp HOMEs, because
 * the unit tests in curation-variants-install.test.ts call the converge with hand-built
 * trees and therefore cannot see a wiring mistake between the CLI, the installer and the
 * converge. Every claim here is about what a user's ~/.claude holds afterwards.
 *
 * A fresh machine has compliance off, so the file an installed prompt must equal is the one
 * built for the machine's recorded switches, not the tdd-only tree: `expectedFile`
 * reads the switches from the manifest and picks the tree with `machineVariantKey`.
 *
 * HOME safety (the near-miss in the pitfalls ledger): every spawn gets its env from the
 * shared `sandboxEnv(tmpHome)`, which pins HOME to a temp directory and refuses a real
 * home, and the HOME is seeded with `~/.claude` first, because without it init exits 0
 * at Claude Code detection before reaching the code under test. The first assertion of
 * each scenario is on installed bytes, never on an exit code a short-circuit also returns.
 *
 * Requires a build (`npm run build`): the spawned CLI reads dist/ and dist/tdd-off.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { createHash } from 'crypto';
import { spawnSync } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ALL_SWITCHES_ON,
  machineVariantKey,
  parseVariantManifest,
  variantOffRelPath,
  type VariantManifestHost,
  type VariantSwitches,
} from '../../src/core/curation-variants.js';
import { requireBuiltCli, sandboxEnv } from '../helpers.js';
import { assertTempHome } from '../setup/home-isolation.js';

const CLI = requireBuiltCli();
const ROOT = path.resolve(import.meta.dirname, '../..');
const SKILL_SOURCE = path.join(ROOT, 'src', 'assets', 'skills', 'test-driven-development', 'SKILL.md');

/** One CLI spawn under load runs well past vitest's 5 s default. */
const SUBPROCESS_TIMEOUT_MS = 120_000;
/** A scenario that chains several spawns gets a budget of several. */
const SCENARIO_TIMEOUT_MS = 4 * SUBPROCESS_TIMEOUT_MS;

/** Flags that keep every install down to the prompts, skills and manifest this file is about. */
const QUIET = ['--no-knowledge', '--no-rules'] as const;

type Kind = 'commands' | 'agents';
type Variant = 'on' | 'off' | 'other' | 'missing';

let tmpHome: string;

const claudeDir = (): string => path.join(tmpHome, '.claude');
const devflowDir = (): string => path.join(tmpHome, '.devflow');
const installedPrompt = (kind: Kind, file: string): string => path.join(claudeDir(), kind, 'devflow', file);
const skillDir = (): string => path.join(claudeDir(), 'skills', 'devflow:test-driven-development');

interface Run { status: number | null; out: string }

function runCli(cwd: string, ...args: string[]): Run {
  const result = spawnSync('node', [CLI, ...args], {
    encoding: 'utf-8',
    timeout: SUBPROCESS_TIMEOUT_MS,
    cwd,
    env: sandboxEnv(tmpHome),
  });
  if (result.error) throw result.error;
  return { status: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function okCli(cwd: string, ...args: string[]): string {
  const { status, out } = runCli(cwd, ...args);
  expect(status, `devflow ${args.join(' ')} failed:\n${out}`).toBe(0);
  return out;
}

const init = (...flags: string[]): string => okCli(os.tmpdir(), 'init', ...QUIET, ...flags);

async function exists(p: string): Promise<boolean> {
  try { await fs.access(p); return true; } catch { return false; }
}

/** The compiled hosts of the package under test, from the build manifest `dist/variant-axes.json`. */
async function builtHosts(): Promise<readonly VariantManifestHost[]> {
  const parsed = parseVariantManifest(await fs.readFile(path.join(ROOT, 'dist', 'variant-axes.json'), 'utf-8'));
  if (!parsed.ok) throw new Error(`dist/variant-axes.json is unusable: ${parsed.error.kind}`);
  return parsed.value;
}

/** The files of one kind that carry a tdd arm: the roster the tdd switch is asserted on. */
async function rosterOf(kind: Kind): Promise<string[]> {
  return (await builtHosts()).filter(h => h.kind === kind && h.axes.tdd).map(h => `${h.name}.md`).sort();
}

/** The built file an installed prompt must equal on a machine with these switches (AC-27). */
async function expectedFile(kind: Kind, file: string, machine: VariantSwitches): Promise<Buffer> {
  const host = (await builtHosts()).find(h => h.kind === kind && `${h.name}.md` === file);
  const key = machineVariantKey(machine, host?.axes ?? { compliance: false, tdd: false, design: false });
  return fs.readFile(path.join(ROOT, key === 'on' ? path.join('dist', kind, file) : variantOffRelPath(key, kind, file)));
}

/** Which tdd variant the installed file is, on the compliance switch the manifest records. */
async function variantOf(kind: Kind, file: string): Promise<Variant> {
  let installed: Buffer;
  try { installed = await fs.readFile(installedPrompt(kind, file)); } catch { return 'missing'; }
  const machine = await machineOf();
  if (installed.equals(await expectedFile(kind, file, { ...machine, tdd: false }))) return 'off';
  if (installed.equals(await expectedFile(kind, file, { ...machine, tdd: true }))) return 'on';
  return 'other';
}

/** Every roster file grouped by the variant it is installed as. */
async function installedVariants(): Promise<Record<Variant, string[]>> {
  const groups: Record<Variant, string[]> = { on: [], off: [], other: [], missing: [] };
  for (const kind of ['commands', 'agents'] as const) {
    for (const file of await rosterOf(kind)) groups[await variantOf(kind, file)].push(`${kind}/${file}`);
  }
  return groups;
}

/** The sorted `kind/file` list of everything installed under commands, agents and skills. */
async function installedTree(): Promise<string[]> {
  const out: string[] = [];
  for (const kind of ['commands', 'agents'] as const) {
    for (const file of await fs.readdir(path.join(claudeDir(), kind, 'devflow')).catch(() => [] as string[])) out.push(`${kind}/${file}`);
  }
  for (const skill of await fs.readdir(path.join(claudeDir(), 'skills')).catch(() => [] as string[])) out.push(`skills/${skill}`);
  return out.sort();
}

/** `kind/file -> sha256` for every installed command and agent. */
async function promptDigest(): Promise<Map<string, string>> {
  const digest = new Map<string, string>();
  for (const kind of ['commands', 'agents'] as const) {
    const dir = path.join(claudeDir(), kind, 'devflow');
    for (const file of await fs.readdir(dir).catch(() => [] as string[])) {
      digest.set(`${kind}/${file}`, createHash('sha256').update(await fs.readFile(path.join(dir, file))).digest('hex'));
    }
  }
  return digest;
}

const manifestFile = (): string => path.join(devflowDir(), 'manifest.json');

/** The tdd switch as the manifest records it. */
async function manifestTdd(): Promise<boolean | undefined> {
  const manifest = JSON.parse(await fs.readFile(manifestFile(), 'utf-8')) as { features: { tdd?: boolean } };
  return manifest.features.tdd;
}

/** The switches as the manifest records them. A fresh machine has compliance off and tdd on. */
async function machineOf(): Promise<VariantSwitches> {
  const manifest = JSON.parse(await fs.readFile(manifestFile(), 'utf-8')) as {
    features: { compliance?: { enabled?: boolean }; tdd?: boolean; design?: boolean };
  };
  return {
    compliance: manifest.features.compliance?.enabled === true,
    tdd: manifest.features.tdd !== false,
    design: manifest.features.design === true,
  };
}

/** Assert every installed roster file is the given variant, and that enough of them exist to mean it. */
async function expectAll(variant: 'on' | 'off', minimum = 1): Promise<void> {
  const groups = await installedVariants();
  const other = variant === 'on' ? 'off' : 'on';
  expect(groups[other], `files still the tdd-${other} variant`).toEqual([]);
  expect(groups.other, 'files that are neither variant').toEqual([]);
  expect(groups[variant].length, `installed tdd-${variant} files (non-vacuity)`).toBeGreaterThanOrEqual(minimum);
}

beforeEach(async () => {
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-curation-e2e-'));
  expect(() => assertTempHome(tmpHome)).not.toThrow();
  // init refuses a HOME with no ~/.claude: Claude Code's presence check, not under test.
  await fs.mkdir(claudeDir(), { recursive: true });
});

afterEach(async () => {
  await fs.rm(tmpHome, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

/** A full install, then the tdd switch turned off with the real command. */
function initTddOff(): void {
  init('--recommended');
  okCli(os.tmpdir(), 'tdd', '--disable');
}

describe('init follows the machine switch (AC-139, AC-148)', () => {
  it('init on a machine with tdd off installs the tdd-off prompts and no test-driven-development skill', async () => {
    initTddOff();

    init('--recommended');

    await expectAll('off');
    expect(await exists(skillDir()), 'the skill has no reader on a tdd-off machine').toBe(false);
    expect(await manifestTdd()).toBe(false);
  }, SCENARIO_TIMEOUT_MS);

  it('init with tdd on installs the tdd-on prompts and the skill, byte for byte', async () => {
    init('--recommended');

    await expectAll('on');
    expect(await fs.readFile(path.join(skillDir(), 'SKILL.md'), 'utf-8')).toBe(await fs.readFile(SKILL_SOURCE, 'utf-8'));
    expect(await manifestTdd()).toBe(true);
  }, SCENARIO_TIMEOUT_MS);

  it('a prompt with no tdd-off file is installed once, the same on both sides of the switch', async () => {
    init('--recommended');
    const onInstall = await fs.readFile(installedPrompt('agents', 'evaluate.md'));
    okCli(os.tmpdir(), 'tdd', '--disable');
    init('--recommended');
    const offInstall = await fs.readFile(installedPrompt('agents', 'evaluate.md'));

    expect(await exists(path.join(ROOT, 'dist', 'tdd-off', 'agents', 'evaluate.md'))).toBe(false);
    expect(offInstall.equals(onInstall)).toBe(true);
  }, SCENARIO_TIMEOUT_MS);

  it('a --plugin init on a tdd-off manifest converges the prompts it did not copy', async () => {
    init('--recommended');
    await expectAll('on', 2);
    expect(await exists(skillDir())).toBe(true);
    const manifest = JSON.parse(await fs.readFile(manifestFile(), 'utf-8')) as { features: Record<string, unknown> };
    await fs.writeFile(manifestFile(), JSON.stringify({ ...manifest, features: { ...manifest.features, tdd: false } }, null, 2));

    // A partial install copies one plugin's files. The converge flips the other prompts
    // and removes the gated skill.
    init('--plugin=implement');

    await expectAll('off', 2);
    expect(await exists(skillDir())).toBe(false);
    expect(await manifestTdd()).toBe(false);
  }, SCENARIO_TIMEOUT_MS);

  it('a re-init on the same switch moves nothing: every installed prompt and the file list are identical', async () => {
    initTddOff();
    init('--recommended');
    const before = await promptDigest();
    expect(before.size, 'non-vacuity: prompts were installed').toBeGreaterThan(20);

    init('--recommended');

    expect(await promptDigest()).toEqual(before);
    expect(await installedTree()).toEqual([...new Set(await installedTree())]);
  }, SCENARIO_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// devflow tdd --enable / --disable
// ---------------------------------------------------------------------------

describe('devflow tdd --enable/--disable converges the install (AC-140, AC-141)', () => {
  it('--disable removes the tdd-on prompts and the skill, and --enable restores them', async () => {
    init('--recommended');
    await expectAll('on');

    const disabled = okCli(os.tmpdir(), 'tdd', '--disable');
    await expectAll('off');
    expect(await exists(skillDir())).toBe(false);
    expect(await manifestTdd()).toBe(false);
    expect(disabled).toContain('the test-driven-development skill removed');

    const enabled = okCli(os.tmpdir(), 'tdd', '--enable');
    await expectAll('on');
    expect(await fs.readFile(path.join(skillDir(), 'SKILL.md'), 'utf-8')).toBe(await fs.readFile(SKILL_SOURCE, 'utf-8'));
    expect(await manifestTdd()).toBe(true);
    expect(enabled).toContain('the test-driven-development skill installed');
  }, SCENARIO_TIMEOUT_MS);

  it('a toggle to the value already installed changes no installed file', async () => {
    initTddOff();
    const tree = await installedTree();
    const digest = await promptDigest();

    okCli(os.tmpdir(), 'tdd', '--disable');

    expect(await installedTree()).toEqual(tree);
    expect(await promptDigest()).toEqual(digest);
    await expectAll('off');
  }, SCENARIO_TIMEOUT_MS);

  it('an agent model/effort override survives a toggle in both directions (AC-142)', async () => {
    init('--recommended');
    okCli(os.tmpdir(), 'agents', '--set', 'code', '--effort', 'low');
    const frontmatterOf = async (): Promise<string> => (await fs.readFile(installedPrompt('agents', 'code.md'), 'utf-8')).split('\n---\n')[0];
    expect(await frontmatterOf(), 'the override is in the installed file before the toggle').toMatch(/^effort: low$/m);

    okCli(os.tmpdir(), 'tdd', '--disable');
    const off = await fs.readFile(installedPrompt('agents', 'code.md'), 'utf-8');
    expect(off, 'still the override').toMatch(/^effort: low$/m);
    expect(off, 'and the tdd-off body, with no test-driven-development preload').not.toContain('devflow:test-driven-development');

    okCli(os.tmpdir(), 'tdd', '--enable');
    const on = await fs.readFile(installedPrompt('agents', 'code.md'), 'utf-8');
    expect(on).toMatch(/^effort: low$/m);
    expect(on, 'back to the tdd-on body').toContain('devflow:test-driven-development');
  }, SCENARIO_TIMEOUT_MS);

  it('a --plugin install gains no other plugin\'s files when the switch is toggled (AC-143)', async () => {
    init('--plugin=implement');
    const installed = await installedTree();
    expect(installed, 'a partial install carries one plugin\'s command').toContain('commands/implement.md');
    expect(installed).not.toContain('commands/research.md');
    const gated = ['skills/devflow:test-driven-development'];
    expect(installed).toEqual(expect.arrayContaining(gated));

    okCli(os.tmpdir(), 'tdd', '--disable');
    expect(await installedTree(), 'only the gated skill is removed').toEqual(installed.filter(f => !gated.includes(f)));
    expect(await variantOf('agents', 'code.md')).toBe('off');

    okCli(os.tmpdir(), 'tdd', '--enable');
    expect(await installedTree(), 'enabling restores exactly what the install carried').toEqual(installed);
    expect(await variantOf('agents', 'code.md')).toBe('on');
  }, SCENARIO_TIMEOUT_MS);

  it('a manifest from another version skips the converge with a run-devflow-init message (AC-145)', async () => {
    init('--recommended');
    const manifestPath = path.join(devflowDir(), 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8')) as { version: string };
    await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, version: '0.0.1' }, null, 2));

    const { out } = runCli(os.tmpdir(), 'tdd', '--disable');

    expect(out).toContain('devflow init');
    expect(out).toContain('0.0.1');
    await expectAll('on');
    expect(await exists(skillDir())).toBe(true);
  }, SCENARIO_TIMEOUT_MS);

  it('a converge failure warns, records the switch and converges the rest (AC-146)', async () => {
    init('--recommended');
    const priorRecord = await installedRecord();
    // A directory where an installed agent belongs: it cannot be read as the file it should be.
    await fs.rm(installedPrompt('agents', 'code.md'));
    await fs.mkdir(installedPrompt('agents', 'code.md'));

    const { out } = runCli(os.tmpdir(), 'tdd', '--disable');

    expect(out).toContain('code.md');
    expect(await manifestTdd()).toBe(false);
    expect(await variantOf('agents', 'triage.md'), 'the rest of the fan-out still converged').toBe('off');
    expect(await exists(skillDir())).toBe(false);
    expect(await installedRecord(), 'an unclean converge writes no new record').toEqual(priorRecord);
  }, SCENARIO_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// Shadows
// ---------------------------------------------------------------------------

describe('a skill shadow follows the switch', () => {
  it('stays dormant under tdd off, is never deleted, and is installed again on enable', async () => {
    const shadow = path.join(devflowDir(), 'skills', 'test-driven-development', 'SKILL.md');
    await fs.mkdir(path.dirname(shadow), { recursive: true });
    await fs.writeFile(shadow, '---\nname: test-driven-development\ndescription: mine\n---\nmy own test-driven-development\n');

    initTddOff();
    expect(await exists(skillDir()), 'not installed with tdd off').toBe(false);
    expect(await fs.readFile(shadow, 'utf-8'), 'a shadow is user content').toContain('my own test-driven-development');

    okCli(os.tmpdir(), 'tdd', '--enable');
    expect(await fs.readFile(path.join(skillDir(), 'SKILL.md'), 'utf-8')).toContain('my own test-driven-development');

    okCli(os.tmpdir(), 'tdd', '--disable');
    expect(await exists(skillDir())).toBe(false);
    expect(await exists(shadow)).toBe(true);
  }, SCENARIO_TIMEOUT_MS);
});

// ---------------------------------------------------------------------------
// The compliance switch (#648)
// ---------------------------------------------------------------------------

/** The fixed line every compliance-off command records when the repository requires evidence (AC-18). */
const DEGRADED_LINE = 'compliance off on this machine; the repository requires evidence';

/** The four machines of the compliance and tdd switches. */
const MACHINES: readonly VariantSwitches[] = [
  { compliance: true, tdd: true, design: false },
  { compliance: false, tdd: true, design: false },
  { compliance: true, tdd: false, design: false },
  { compliance: false, tdd: false, design: false },
];

const labelOf = (m: VariantSwitches): string => `compliance ${m.compliance ? 'on' : 'off'}, tdd ${m.tdd ? 'on' : 'off'}`;

/**
 * An init of one machine. Compliance on names one framework, so a bare `--compliance` never prompts.
 * Init has no tdd flag: a tdd-off machine is turned off with the command and then installed again.
 */
function initMachine(m: VariantSwitches): string {
  const flags = ['--recommended', ...(m.compliance ? ['--compliance', 'gdpr'] : ['--no-compliance'])];
  const out = init(...flags);
  if (m.tdd) return out;
  okCli(os.tmpdir(), 'tdd', '--disable');
  return init(...flags);
}

/** Toggle an installed machine to another with the real `tdd` and `compliance` commands, one axis at a time. */
function toggleMachine(from: VariantSwitches, to: VariantSwitches): void {
  if (from.tdd !== to.tdd) okCli(os.tmpdir(), 'tdd', to.tdd ? '--enable' : '--disable');
  if (from.compliance !== to.compliance) {
    if (to.compliance) okCli(os.tmpdir(), 'compliance', '--set', 'gdpr');
    else okCli(os.tmpdir(), 'compliance', '--disable');
  }
}

/** The folders under ~/.claude that the switches decide, as installed. */
const DIGEST_ROOTS = ['commands/devflow', 'agents/devflow', 'skills', 'rules'] as const;
/** The deepest folder the digest walks below a root: skills nest a references folder. */
const MAX_DIGEST_DEPTH = 6;

async function digestInto(dir: string, rel: string, depth: number, out: Map<string, string>): Promise<void> {
  expect(depth, `the install tree under ${rel} is deeper than ${MAX_DIGEST_DEPTH}`).toBeLessThanOrEqual(MAX_DIGEST_DEPTH);
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const entryRel = `${rel}/${entry.name}`;
    if (entry.isDirectory()) await digestInto(path.join(dir, entry.name), entryRel, depth + 1, out);
    else out.set(entryRel, createHash('sha256').update(await fs.readFile(path.join(dir, entry.name))).digest('hex'));
  }
}

/** `relative path -> sha256` of every installed command, agent, skill and rule. */
async function installDigest(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const root of DIGEST_ROOTS) await digestInto(path.join(claudeDir(), root), root, 0, out);
  return out;
}

/** The record of installed variants the manifest carries. */
async function installedRecord(): Promise<unknown> {
  return (JSON.parse(await fs.readFile(manifestFile(), 'utf-8')) as { installedVariants?: unknown }).installedVariants;
}

const stripAnsi = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, '');

describe('a toggled install equals a fresh init of the same machine (TP-40, AC-27, AC-29)', () => {
  const freshDigest = new Map<string, Map<string, string>>();
  const freshRecord = new Map<string, unknown>();

  beforeAll(async () => {
    for (const machine of MACHINES) {
      tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-curation-e2e-fresh-'));
      expect(() => assertTempHome(tmpHome)).not.toThrow();
      await fs.mkdir(claudeDir(), { recursive: true });
      try {
        initMachine(machine);
        freshDigest.set(labelOf(machine), await installDigest());
        freshRecord.set(labelOf(machine), await installedRecord());
      } finally {
        await fs.rm(tmpHome, { recursive: true, force: true });
      }
    }
  }, 4 * SCENARIO_TIMEOUT_MS);

  it('non-vacuity: the four fresh machines install four different trees', () => {
    const trees = MACHINES.map(m => JSON.stringify([...(freshDigest.get(labelOf(m)) ?? new Map())]));
    expect(new Set(trees).size).toBe(MACHINES.length);
    for (const tree of freshDigest.values()) expect(tree.size).toBeGreaterThan(20);
  });

  for (const from of MACHINES) {
    for (const to of MACHINES) {
      if (from === to) continue;
      it(`${labelOf(from)} toggled to ${labelOf(to)}`, async () => {
        initMachine(from);
        expect(await machineOf(), 'the start machine is the one asked for').toEqual(from);

        toggleMachine(from, to);

        expect(await machineOf()).toEqual(to);
        expect(await installDigest()).toEqual(freshDigest.get(labelOf(to)));
        expect(await installedRecord(), 'the record says what the converge installed').toEqual(to);
      }, SCENARIO_TIMEOUT_MS);
    }
  }

  it('a fresh init of each machine records the variants it installed', () => {
    for (const machine of MACHINES) expect(freshRecord.get(labelOf(machine)), labelOf(machine)).toEqual(machine);
  });
});

describe('devflow compliance converges the install (AC-27, AC-28, AC-31)', () => {
  it('a compliance-off install records the fixed degraded line once in plan and release, and --set takes it away', async () => {
    init('--recommended', '--no-compliance');
    const readCommand = (name: string): Promise<string> => fs.readFile(installedPrompt('commands', `${name}.md`), 'utf-8');
    for (const name of ['plan', 'release']) {
      const text = await readCommand(name);
      expect(text.split(DEGRADED_LINE).length - 1, `${name} records the line once`).toBe(1);
    }
    expect(await readCommand('plan'), 'the compliance-off plan has no reviewer focus areas').not.toContain('Reviewer Focus Areas');

    okCli(os.tmpdir(), 'compliance', '--set', 'gdpr');

    for (const name of ['plan', 'release']) expect(await readCommand(name), name).not.toContain(DEGRADED_LINE);
    expect(await readCommand('plan')).toContain('Reviewer Focus Areas');
  }, SCENARIO_TIMEOUT_MS);

  it('--disable says the posting steps were removed, and --status reads the record', async () => {
    init('--recommended', '--compliance', 'gdpr');
    expect(stripAnsi(okCli(os.tmpdir(), 'compliance', '--status'))).toMatch(/Posting: +installed +│/);

    const out = okCli(os.tmpdir(), 'compliance', '--disable');

    expect(out).toContain('every posting step removed');
    expect(stripAnsi(okCli(os.tmpdir(), 'compliance', '--status'))).toMatch(/Posting: +not installed +│/);
  }, SCENARIO_TIMEOUT_MS);

  it('--status of an install with no record says unknown and names devflow init', async () => {
    init('--recommended', '--compliance', 'gdpr');
    const manifest = JSON.parse(await fs.readFile(manifestFile(), 'utf-8')) as Record<string, unknown>;
    delete manifest.installedVariants;
    await fs.writeFile(manifestFile(), JSON.stringify(manifest, null, 2));

    expect(stripAnsi(okCli(os.tmpdir(), 'compliance', '--status'))).toMatch(/Posting: +unknown \(run devflow init\) +│/);
  }, SCENARIO_TIMEOUT_MS);

  it('a manifest from another version exits non-zero on disable and names the posting steps (TP-42)', async () => {
    init('--recommended', '--compliance', 'gdpr');
    const manifest = JSON.parse(await fs.readFile(manifestFile(), 'utf-8')) as { version: string };
    await fs.writeFile(manifestFile(), JSON.stringify({ ...manifest, version: '0.0.1' }, null, 2));

    const { status, out } = runCli(os.tmpdir(), 'compliance', '--disable');

    expect(status, out).toBe(1);
    expect(out).toContain('posting steps remain installed until devflow init');
    expect(out).not.toContain('Compliance disabled');
    const plan = await fs.readFile(installedPrompt('commands', 'plan.md'));
    expect(plan.equals(await expectedFile('commands', 'plan.md', ALL_SWITCHES_ON)), 'nothing was converged: the installed plan is still the compliance-on one').toBe(true);
    expect(JSON.parse(await fs.readFile(manifestFile(), 'utf-8')).features.compliance.enabled, 'the switch itself is still recorded').toBe(false);
  }, SCENARIO_TIMEOUT_MS);
});
