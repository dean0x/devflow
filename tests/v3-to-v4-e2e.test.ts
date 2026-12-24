import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ROOT, requireBuiltCli } from './helpers.js';
import {
  createSandbox, diffTree, excludeGit, readPackageVersion, readSandbox, readTree, removeSandbox,
  runCli, runCliOk, sandboxChildEnv, SUBPROCESS_TIMEOUT_MS, type Sandbox,
} from './install-snapshot-helpers.js';

const FIXTURE = join(ROOT, 'tests', 'fixtures', 'v3-install');
const V3_BYTES = readFileSync(join(FIXTURE, 'manifest.json'), 'utf-8');
const V3_PATHS = readFileSync(join(FIXTURE, 'paths.txt'), 'utf-8').trimEnd().split('\n');
const V3_SETTINGS = readFileSync(join(FIXTURE, 'settings.json'), 'utf-8');
const INIT = ['init', '--security', 'user'];
const PARTIALS = [
  ['init', '--plugin=typescript', '--security', 'user'],
  ['init', '--hud-only'],
  ['uninstall', '--plugin=code-review'],
  ['uninstall', '--plugin=code-review', '--dry-run'],
];
const REFUSAL_START = 'This install is from devflow 3, or its update did not finish. ';
const INIT_REFUSAL = `${REFUSAL_START}Finish open devflow commands, then run devflow init one time with no --plugin or --hud-only. Nothing was changed.`;
const UNINSTALL_REFUSAL = `${REFUSAL_START}Run devflow init one time, then run this command again. Nothing was changed.`;

function installV3(sb: Sandbox): string {
  for (const rel of V3_PATHS) {
    const abs = join(sb.root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, '');
  }
  const settings = join(sb.home, '.claude', 'settings.json');
  writeFileSync(settings, V3_SETTINGS.replaceAll('<HOME>', sb.home));
  const rule = join(sb.home, '.claude', 'rules', 'devflow', 'commands.md');
  mkdirSync(dirname(rule), { recursive: true });
  writeFileSync(rule, readFileSync(join(FIXTURE, 'commands.md')));
  const manifest = join(sb.home, '.devflow', 'manifest.json');
  writeFileSync(manifest, V3_BYTES);
  return manifest;
}

function allPartialsRefuse(sb: Sandbox): void {
  const before = readSandbox(sb);
  for (const args of PARTIALS) {
    const { status, output } = runCli(sb, args);
    expect(status, `${args.join(' ')}: ${output}`).toBe(1);
    expect(output).toContain(args[0] === 'init' ? INIT_REFUSAL : UNINSTALL_REFUSAL);
    expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });
  }
}

/** Fail the real atomic write at its final rename, without permissions that vary by test runner. */
function initWithFailedRename(sb: Sandbox, target: string): { status: number | null; output: string } {
  const preload = join(sb.root, 'fail-rename.mjs');
  writeFileSync(preload, `import { promises as fs } from 'node:fs';
const rename = fs.rename;
fs.rename = (from, to) => to === ${JSON.stringify(target)}
  ? Promise.reject(new Error('fixture rename failure')) : rename(from, to);
`);
  const result = spawnSync('node', ['--import', preload, requireBuiltCli(), ...INIT], {
    cwd: sb.repo, env: sandboxChildEnv(sb), encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

function readManifestJson(file: string) {
  return JSON.parse(readFileSync(file, 'utf-8'));
}

// Each case gets a new HOME. Only the installed artifacts and machine choices come from v3.
describe('version 3 installs', () => {
  let sb: Sandbox;
  let manifest: string;
  beforeEach(() => {
    sb = createSandbox();
    manifest = installV3(sb);
  });
  afterEach(() => removeSandbox(sb));

  it.each(['version 3', 'missing manifest', 'missing version', 'unreadable manifest', 'old mark'])(
    'refuses partial commands before any writes: %s', (state) => {
      const data = readManifestJson(manifest);
      switch (state) {
        case 'missing manifest': unlinkSync(manifest); break;
        case 'missing version':
          delete data.version;
          writeFileSync(manifest, JSON.stringify({ ...data, installFormat: 1 }));
          break;
        case 'unreadable manifest': writeFileSync(manifest, 'not JSON'); break;
        case 'old mark': writeFileSync(manifest, JSON.stringify({ ...data, installFormat: 0 })); break;
      }
      allPartialsRefuse(sb);
    }, 120_000,
  );

  it('recovers individual choices from a versionless manifest', () => {
    const data = readManifestJson(manifest);
    delete data.version;
    delete data.features.ambient;
    data.features.proxy = 'invalid';
    data.features.gateLevel = 'lean';
    data.plugins = ['devflow-plan', 'devflow-core-skills'];
    writeFileSync(manifest, JSON.stringify(data));

    runCliOk(sb, INIT);

    const saved = readManifestJson(manifest);
    expect(saved.version).toBe(readPackageVersion());
    expect([...saved.plugins].sort()).toEqual([...data.plugins].sort());
    expect(saved.installedAt).toBe(data.installedAt);
    expect(saved.features).toMatchObject({ ambient: false, memory: true, curation: true, learning: true, proxy: false, gateLevel: 'lean' });
  }, 120_000);

  it.each(['{', JSON.stringify({ features: [] })])('stops without writes on %s, but reset can replace it', bytes => {
    writeFileSync(manifest, bytes);
    const before = readSandbox(sb);

    const { status, output } = runCli(sb, INIT);

    expect(status).toBe(1);
    expect(output).toContain(`devflow can not read ${manifest}. Nothing was changed. Restore this file from a backup and run devflow init again. Or run devflow init --reset to start again without your old choices.`);
    expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });
    runCliOk(sb, [...INIT, '--reset']);
    expect(readManifestJson(manifest).features).toMatchObject({ ambient: false, memory: false, curation: false, learning: false });
  }, 120_000);

  it('allows partial commands after a full init without a package version change', () => {
    runCliOk(sb, INIT);
    const upgraded = readManifestJson(manifest);
    expect(upgraded.installFormat).toBe(1);
    expect(upgraded.version).toBe(readPackageVersion());

    runCliOk(sb, PARTIALS[0]);
    expect(readManifestJson(manifest).plugins).toContain('devflow-typescript');
    runCliOk(sb, PARTIALS[1]);
    expect(readManifestJson(manifest).features.hud).toBe(true);
    runCliOk(sb, PARTIALS[2]);
    expect(readManifestJson(manifest).plugins).not.toContain('devflow-code-review');
    expect(readManifestJson(manifest).installFormat).toBe(upgraded.installFormat);
  }, 120_000);

  it.each(['settings', 'manifest'])('retries a failed %s write without marking the update complete', which => {
    const settings = join(sb.home, '.claude', 'settings.json');
    const settingsWithoutHud = readManifestJson(settings);
    delete settingsWithoutHud.statusLine;
    writeFileSync(settings, JSON.stringify(settingsWithoutHud));
    writeFileSync(manifest, V3_BYTES.replace('3.32.0', '3.31.0'));
    const old = readFileSync(manifest, 'utf-8');
    const { status, output } = initWithFailedRename(sb, which === 'settings' ? settings : manifest);

    expect(status).toBe(1);
    expect(output).toContain('fixture rename failure');
    expect(output).toContain('devflow init');
    expect(readFileSync(manifest, 'utf-8')).toBe(old);
    allPartialsRefuse(sb);
    runCliOk(sb, INIT);
    const upgraded = readManifestJson(manifest);
    expect(upgraded).toMatchObject({ installFormat: 1, version: readPackageVersion() });
    const installedTree = () => readTree(sb.home, (rel, name) =>
      excludeGit(rel, name) || rel === '.devflow/backups' || rel === '.devflow/manifest.json', true);
    const before = installedTree();
    runCliOk(sb, INIT);
    expect(diffTree(before, installedTree())).toEqual({ added: [], modified: [], removed: [] });
    expect(readManifestJson(manifest)).toEqual({ ...upgraded, updatedAt: expect.any(String) });
  }, 120_000);

  it('keeps the earlier choices on read and drops the mark on write in 3.32', async () => {
    const frozen: {
      readManifest(dir: string): Promise<unknown>;
      writeManifest(dir: string, data: unknown): Promise<void>;
    } = await import(pathToFileURL(join(FIXTURE, 'manifest-v332.mjs')).href);
    const dir = dirname(manifest);
    const earlier = await frozen.readManifest(dir);
    expect(earlier).toMatchObject({ features: { ambient: true, memory: true, curation: true } });
    runCliOk(sb, INIT);
    const upgraded = readManifestJson(manifest);
    expect(upgraded.installFormat).toBe(1);

    const downgraded = await frozen.readManifest(dir);
    expect(downgraded).toMatchObject({ plugins: upgraded.plugins, features: { ambient: true, memory: true, curation: true } });
    await frozen.writeManifest(dir, downgraded);
    expect(readManifestJson(manifest)).not.toHaveProperty('installFormat');
    expect(readManifestJson(manifest).features.learning).toBe(true);
    allPartialsRefuse(sb);
  }, 120_000);
});

it.each([{ args: PARTIALS[0] }, { args: PARTIALS[1] }])('marks a first partial install: $args', ({ args }) => {
  const sb = createSandbox();
  try {
    runCliOk(sb, args);
    expect(readManifestJson(join(sb.home, '.devflow', 'manifest.json')).installFormat).toBe(1);
  } finally {
    removeSandbox(sb);
  }
}, 120_000);

it('records memory, ambient mode and both curation keys as off for a new install', () => {
  const sb = createSandbox();
  try {
    runCliOk(sb, INIT);
    expect(readManifestJson(join(sb.home, '.devflow', 'manifest.json')).features)
      .toMatchObject({ memory: false, ambient: false, curation: false, learning: false });
  } finally {
    removeSandbox(sb);
  }
}, 120_000);
