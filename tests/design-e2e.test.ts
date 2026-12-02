import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import { promises as fs, readFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { snapshotTree } from './decisions/curation-fixtures.js';
import { ROOT, requireBuiltCli, sandboxEnv } from './helpers.js';
import {
  VARIANT_MANIFEST_REL_PATH,
  machineVariantKey,
  offAxesOf,
  parseVariantManifest,
  variantOffRelPath,
  type VariantKey,
  type VariantManifestHost,
} from '../src/core/curation-variants.js';
import { readInstalledVariants } from '../src/core/installed-variants.js';

const CLI = requireBuiltCli();
const INIT_ARGS = ['--recommended', '--no-ambient', '--no-memory', '--no-knowledge', '--no-rules'];
/** The slowest of 18 local CLI spawns took 318 ms. Leave room for host load. */
const SUBPROCESS_TIMEOUT_MS = 20_000;
const SCENARIO_TIMEOUT_MS = 120_000;
let home: string;
const claudeDir = (): string => path.join(home, '.claude');

function run(...args: string[]): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: home,
    env: sandboxEnv(home),
    encoding: 'utf-8',
    timeout: SUBPROCESS_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) {
    throw new Error(
      `devflow ${args.join(' ')} failed (limit ${SUBPROCESS_TIMEOUT_MS} ms): ${result.error.message}`,
      { cause: result.error },
    );
  }
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function ok(...args: string[]): string {
  const { status, output } = run(...args);
  expect(status, output).toBe(0);
  return output;
}

async function manifest(): Promise<unknown> {
  return JSON.parse(await fs.readFile(path.join(home, '.devflow', 'manifest.json'), 'utf-8'));
}

/** The prompts the build gives a design arm, read from the build's own variant manifest. */
function designHosts(): VariantManifestHost[] {
  const parsed = parseVariantManifest(readFileSync(path.join(ROOT, VARIANT_MANIFEST_REL_PATH), 'utf-8'));
  if (!parsed.ok) throw new Error(`${VARIANT_MANIFEST_REL_PATH} is unreadable (${parsed.error.kind}): run \`npm run build\``);
  return parsed.value.filter(host => host.axes.design);
}

const installedPath = (host: VariantManifestHost): string => path.join(host.kind, 'devflow', `${host.name}.md`);

/** The installed paths the design switch may change: one per design prompt, sorted as `changedPaths` sorts. */
const designPromptPaths = (): string[] => designHosts().map(installedPath).sort();

/** The built file of a prompt under one variant key. */
const builtPath = (host: VariantManifestHost, key: VariantKey): string => key === 'on'
  ? path.join(ROOT, 'dist', host.kind, `${host.name}.md`)
  : path.join(ROOT, ...variantOffRelPath(key, host.kind, `${host.name}.md`).split('/'));

/** Every installed path whose bytes, or presence, differ between two snapshots. */
function changedPaths(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file)).sort();
}

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-design-e2e-'));
  await fs.mkdir(claudeDir());
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

describe('devflow design', () => {
  it.each([
    { label: 'on', enabled: true, args: ['--compliance', 'gdpr'] },
    { label: 'off', enabled: false, args: ['--no-compliance'] },
  ])('changes only the design prompts and restores every installed byte with compliance $label', async ({ enabled, args }) => {
    const expectState = async (design: boolean): Promise<void> => {
      expect(await manifest()).toMatchObject({
        features: { design, compliance: { enabled } },
        installedVariants: { design, compliance: enabled },
      });
    };

    ok('init', ...INIT_ARGS, ...args);
    await expectState(false);
    const before = snapshotTree(claudeDir());
    const agent = path.join('agents', 'devflow', 'evaluate.md');
    const command = path.join('commands', 'devflow', 'implement.md');
    expect(before.get(agent)?.length).toBeGreaterThan(0);
    expect(before.get(command)?.length).toBeGreaterThan(0);
    const designTrace = /DESIGN_FILES|UI design attached|Design check:|Design files not read/;
    for (const [file, text] of before) {
      if (file.startsWith('skills/devflow:ui-design/') || file === 'rules/devflow/ui-design.md') continue;
      expect(text, file).not.toMatch(designTrace);
    }

    ok('design', '--enable');
    await expectState(true);
    const afterEnable = snapshotTree(claudeDir());
    expect(changedPaths(before, afterEnable)).toEqual(designPromptPaths());
    expect(afterEnable.get(agent)).toContain('Design files not read:');
    expect(afterEnable.get(command)).toContain('UI design attached');
    expect(ok('design', '--status')).toMatch(/State: +enabled[\s\S]*Prompts: +on/);

    ok('design', '--disable');
    await expectState(false);
    expect(ok('design', '--status')).toMatch(/State: +disabled[\s\S]*Prompts: +off/);
    expect(snapshotTree(claudeDir())).toEqual(before);
  }, SCENARIO_TIMEOUT_MS);

  it('keeps design on at plain re-init and sets it off at reset', async () => {
    ok('init', ...INIT_ARGS);
    ok('design', '--enable');
    ok('init', ...INIT_ARGS);
    expect(await manifest()).toMatchObject({ features: { design: true }, installedVariants: { design: true } });

    ok('init', ...INIT_ARGS, '--reset');
    expect(await manifest()).toMatchObject({ features: { design: false }, installedVariants: { design: false } });
  }, SCENARIO_TIMEOUT_MS);

  it('shows usage with no flag and refuses conflicting or valued flags', () => {
    expect(ok('design')).toContain('devflow design --enable | --disable | --status');
    expect(run('design', '--enable', '--status')).toMatchObject({ status: 1, output: expect.stringContaining('Use only one of') });
    expect(run('design', '--enable=false').status).not.toBe(0);
  }, SCENARIO_TIMEOUT_MS);
});

describe('devflow init --design / --no-design', () => {
  it('installs the design build into the design prompts only, keeps it at re-init, and restores every byte with --no-design', async () => {
    ok('init', ...INIT_ARGS);
    const before = snapshotTree(claudeDir());
    const agent = path.join('agents', 'devflow', 'evaluate.md');

    expect(ok('init', ...INIT_ARGS, '--design')).toContain('UI design check: enabled');
    expect(await manifest()).toMatchObject({ features: { design: true }, installedVariants: { design: true } });
    const afterDesign = snapshotTree(claudeDir());
    expect(changedPaths(before, afterDesign)).toEqual(designPromptPaths());
    expect(afterDesign.get(agent)).toContain('Design files not read:');
    expect(ok('design', '--status')).toMatch(/State: +enabled[\s\S]*Prompts: +on/);

    ok('init', ...INIT_ARGS);
    expect(await manifest()).toMatchObject({ features: { design: true }, installedVariants: { design: true } });

    ok('init', ...INIT_ARGS, '--no-design');
    expect(await manifest()).toMatchObject({ features: { design: false }, installedVariants: { design: false } });
    expect(snapshotTree(claudeDir())).toEqual(before);
  }, SCENARIO_TIMEOUT_MS);

  it('--reset turns a recorded design check off', async () => {
    ok('init', ...INIT_ARGS, '--design');
    ok('init', ...INIT_ARGS, '--reset');
    expect(await manifest()).toMatchObject({ features: { design: false }, installedVariants: { design: false } });
  }, SCENARIO_TIMEOUT_MS);

  it('a fresh install records the design check off and installs the design-off build of each design prompt', async () => {
    expect(ok('init', ...INIT_ARGS)).toContain('UI design check: disabled');
    const record = await manifest();
    expect(record).toMatchObject({ features: { design: false }, installedVariants: { design: false } });
    const switches = readInstalledVariants((record as { installedVariants?: unknown }).installedVariants);
    if (switches === null) throw new Error('the manifest records no installed variants');

    const hosts = designHosts();
    expect(hosts.length).toBeGreaterThan(0);
    for (const host of hosts) {
      const key = machineVariantKey(switches, host.axes);
      expect(offAxesOf(key), installedPath(host)).toContain('design');
      const installed = await fs.readFile(path.join(claudeDir(), installedPath(host)), 'utf-8');
      expect(installed, installedPath(host)).toBe(readFileSync(builtPath(host, key), 'utf-8'));
    }
  }, SCENARIO_TIMEOUT_MS);
});
