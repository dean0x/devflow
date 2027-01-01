/**
 * `devflow init` passes the settled machine switches to the installer. A staged package
 * without a variant manifest permits an install only when all four axes are on.
 * Every CLI subprocess uses a separate temporary home through `sandboxEnv`.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { managedCliArgs, makeManifest, requireBuiltCli, sandboxEnv } from './helpers.js';
import { stagePackage, type StagedPackage } from './helpers/staged-package.js';
import { VARIANT_MANIFEST_REL_PATH } from '../src/core/curation-variants.js';
import { writeManifest } from '../src/core/manifest.js';

// The repository build must be current before it is copied.
requireBuiltCli();

/** One CLI spawn under full-suite load runs well past vitest's 5 s default. */
const SUBPROCESS_TIMEOUT_MS = 60_000;

/** `--security user` keeps the deny list in the temporary home. */
const INIT_ARGS = [
  'init', '--recommended', '--no-ambient', '--no-memory', '--no-knowledge',
  '--no-rules', '--no-hud', '--no-proxy', '--security', 'user',
];

let staged: StagedPackage;
let home: string;

beforeAll(async () => {
  staged = await stagePackage({ withVariantManifest: false });
}, SUBPROCESS_TIMEOUT_MS);

afterAll(async () => {
  await staged.remove();
});

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'df-init-compliance-wiring-')));
  // init stops with "Claude Code not detected" without a Claude directory.
  await fs.mkdir(path.join(home, '.claude'), { recursive: true });
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

async function seedDesignOn(): Promise<void> {
  const manifest = makeManifest();
  await writeManifest(path.join(home, '.devflow'), {
    ...manifest,
    features: { ...manifest.features, design: true },
  });
}

function runStagedInit(...flags: string[]): { status: number | null; out: string } {
  const result = spawnSync(process.execPath, managedCliArgs([path.join(staged.root, 'dist', 'cli.js'), ...INIT_ARGS, ...flags]), {
    cwd: home,
    env: sandboxEnv(home),
    encoding: 'utf-8',
    timeout: SUBPROCESS_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return { status: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

describe('init passes the settled prompt switches to the installer', () => {
  it.each([
    { off: 'compliance', designOn: true, flags: ['--curation', '--no-compliance'] },
    { off: 'curation and design', designOn: false, flags: ['--no-curation', '--compliance', 'gdpr'] },
  ])('refuses an install with $off off and no variant manifest', async ({ designOn, flags }) => {
    const manifestPath = path.join(home, '.devflow', 'manifest.json');
    if (designOn) await seedDesignOn();
    const manifestBefore = designOn ? await fs.readFile(manifestPath) : undefined;
    const run = runStagedInit(...flags);

    expect(run.status, run.out).toBe(1);
    expect(run.out, 'the refusal names the missing manifest').toContain(VARIANT_MANIFEST_REL_PATH);
    expect(existsSync(path.join(home, '.claude', 'commands', 'devflow')), 'no command was written').toBe(false);
    expect(existsSync(path.join(home, '.claude', 'agents', 'devflow')), 'no agent was written').toBe(false);
    const manifestAfter = existsSync(manifestPath) ? await fs.readFile(manifestPath) : undefined;
    expect(manifestAfter, 'refused init does not create or change the manifest').toEqual(manifestBefore);
  }, SUBPROCESS_TIMEOUT_MS);

  it('refuses a fresh install with default prompt switches and no variant manifest', () => {
    const run = runStagedInit();

    expect(run.status, run.out).toBe(1);
    expect(run.out, 'the refusal names the missing manifest').toContain('dist/variant-axes.json');
    expect(existsSync(path.join(home, '.claude', 'commands')), 'no commands folder was written').toBe(false);
    expect(existsSync(path.join(home, '.claude', 'agents')), 'no agents folder was written').toBe(false);
    expect(existsSync(path.join(home, '.devflow', 'manifest.json')), 'no install manifest was written').toBe(false);
  }, SUBPROCESS_TIMEOUT_MS);

  it('installs without a variant manifest when all four axes are on', async () => {
    await seedDesignOn();
    const run = runStagedInit('--curation', '--compliance', 'gdpr');

    expect(run.status, run.out).toBe(0);
    expect(run.out, 'no refusal for a missing manifest').not.toContain(VARIANT_MANIFEST_REL_PATH);
    const command = await fs.readFile(path.join(home, '.claude', 'commands', 'devflow', 'implement.md'), 'utf8');
    expect(command).toContain('UI design attached');
    const manifest: unknown = JSON.parse(await fs.readFile(path.join(home, '.devflow', 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ installedVariants: { curation: true, compliance: true, tdd: true, design: true } });
  }, SUBPROCESS_TIMEOUT_MS);
});
