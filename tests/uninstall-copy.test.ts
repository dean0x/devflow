/**
 * A full uninstall can be undone, and it never starts by accident.
 *
 * D-UNINSTALL-NEEDS-YES: with no terminal, only `--yes` permits a full uninstall.
 * D-UNINSTALL-COPY: a full uninstall first copies the manifest and the settings file, and
 * `devflow init` starts from that copy when it finds no manifest.
 *
 * The CLI arms spawn the built CLI under `sandboxEnv`, which asserts that HOME is a temp dir.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs, readdirSync, readFileSync, lstatSync } from 'fs';
import { spawnSync } from 'child_process';
import * as os from 'os';
import * as path from 'path';

import * as clack from '@clack/prompts';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from './helpers.js';
import { runFullPhaseForScope } from '../src/cli/commands/uninstall.js';
import { getUninstallCopyDir, saveUninstallCopy } from '../src/core/uninstall-copy.js';
import type { ManifestData } from '../src/core/manifest.js';

const SPAWN_TIMEOUT_MS = 60_000;

let home: string;
let claudeDir: string;
let devflowDir: string;
let copyDir: string;
let manifestPath: string;
let settingsPath: string;

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-uninstall-copy-')));
  claudeDir = path.join(home, '.claude');
  devflowDir = path.join(home, '.devflow');
  copyDir = getUninstallCopyDir(devflowDir);
  manifestPath = path.join(devflowDir, 'manifest.json');
  settingsPath = path.join(claudeDir, 'settings.json');
  await fs.mkdir(claudeDir);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

const read = (...parts: string[]): string => readFileSync(path.join(...parts), 'utf-8');
const exists = (file: string): Promise<boolean> => fs.access(file).then(() => true, () => false);
const mode = (file: string): number => lstatSync(file).mode & 0o777;

/** Every entry under `root` with its mode, and its bytes when it is a file. */
function treeState(root: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[]).sort().map(name => {
    const file = path.join(root, name);
    const stat = lstatSync(file);
    return `${name} ${stat.mode} ${stat.isFile() ? readFileSync(file).toString('base64') : ''}`;
  });
}

describe('the CLI with no terminal', () => {
  const cli = requireBuiltCli();

  function run(...args: string[]): { status: number | null; out: string } {
    const result = spawnSync(process.execPath, managedCliArgs([cli, ...args]), {
      cwd: home, env: sandboxEnv(home, { SHELL: '/bin/zsh', PATH: `${path.join(home, 'bin')}${path.delimiter}${process.env.PATH}` }),
      encoding: 'utf-8', timeout: SPAWN_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    if (result.error) throw result.error;
    return { status: result.status, out: `${result.stdout}${result.stderr}` };
  }

  const manifest = (): ManifestData => JSON.parse(read(manifestPath)) as ManifestData;

  it('refuses a full uninstall without --yes, saves the choices with it, and init comes back to them', () => {
    const plugins = manifestPluginsAfterInstall();
    const before = manifest();
    const settings = read(settingsPath);
    const state = treeState(home);

    for (const args of [[], ['--scope', 'user'], ['--keep-docs'], ['--plugin', '']]) {
      const refused = run('uninstall', ...args);
      expect(refused.status, refused.out).toBe(1);
      expect(treeState(home).join('\n') === state.join('\n'), `HOME changed: uninstall ${args.join(' ')}`).toBe(true);
      if (args[0] !== '--plugin') expect(refused.out.split('\n').filter(line => line.includes('--yes'))).toHaveLength(1);
    }

    const removed = run('uninstall', '--yes');
    expect(removed.status, removed.out).toBe(0);
    expect(removed.out.split('\n').filter(line => line.includes(copyDir) && line.includes('devflow init'))).toHaveLength(1);
    expect(read(copyDir, 'settings.json') === settings, 'the settings copy is the file before the uninstall').toBe(true);
    expect(JSON.parse(read(copyDir, 'manifest.json'))).toEqual(before);

    const restored = run('init', '--recommended');
    expect(restored.status, restored.out).toBe(0);
    expect(restored.out).toContain(copyDir);
    expect(manifest().plugins).toEqual(plugins);
    expect(manifest().features).toEqual(before.features);
  }, SPAWN_TIMEOUT_MS * 7);

  /** Install choices that all differ from the defaults, and return the saved plugins. */
  function manifestPluginsAfterInstall(): string[] {
    const first = run('init', '--plugin=implement,go', '--no-hud', '--no-rules', '--no-knowledge',
      '--memory', '--behavior', '--tracker', 'jira', '--gate-level', 'lean', '--security', 'user');
    expect(first.status, first.out).toBe(0);
    const { plugins, features } = manifest();
    expect(features).toMatchObject({
      hud: false, rules: false, knowledge: false, memory: true, behavior: true,
      tracker: { provider: 'jira' }, gateLevel: 'lean',
    });
    expect(plugins).toContain('devflow-go');
    expect(plugins).not.toContain('devflow-debug');
    return plugins;
  }

  it('after HUD-only init uses the uninstall copy but keeps the HUD and its gate level', async () => {
    await seedCopy({ hud: false, rules: false, tracker: { provider: 'jira' }, gateLevel: 'full' });
    const hud = run('init', '--hud-only');
    expect(hud.status, hud.out).toBe(0);
    const record = manifest();
    expect(record.plugins).toEqual([]);
    expect(record).not.toHaveProperty('knownPlugins');
    await fs.writeFile(manifestPath, JSON.stringify({ ...record, features: { ...record.features, gateLevel: 'lean' } }));

    const restored = run('init', '--recommended');
    expect(restored.status, restored.out).toBe(0);
    expect(restored.out).toContain(copyDir);
    expect(manifest().features).toMatchObject({ hud: true, rules: false, tracker: { provider: 'jira' }, gateLevel: 'lean' });
  }, SPAWN_TIMEOUT_MS * 2);

  it.skipIf(process.platform === 'win32')('names safe-delete but does not add its missing block when it uses a copy', async () => {
    const bin = path.join(home, 'bin');
    await fs.mkdir(bin);
    await fs.writeFile(path.join(bin, process.platform === 'darwin' ? 'trash' : 'trash-put'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    await seedCopy({});

    const restored = run('init', '--recommended');
    expect(restored.status, restored.out).toBe(0);
    expect(restored.out).toContain('npx devflow-kit safe-delete --enable');
    expect(await exists(path.join(home, '.zshrc'))).toBe(false);
  }, SPAWN_TIMEOUT_MS);

  it('init --reset ignores the saved choices', async () => {
    await seedCopy({ hud: false });
    const result = run('init', '--recommended', '--reset');
    expect(result.status, result.out).toBe(0);
    expect(result.out).not.toContain(copyDir);
    expect(manifest().features.hud).toBe(true);
  }, SPAWN_TIMEOUT_MS);

  it('a manifest that is there wins over the saved choices, also when devflow rejects it', async () => {
    await seedCopy({ hud: false });
    await fs.writeFile(manifestPath, '{"features":{}}');
    const result = run('init', '--recommended');
    expect(result.status, result.out).toBe(0);
    expect(result.out).not.toContain(copyDir);
    expect(manifest().features.hud).toBe(true);
  }, SPAWN_TIMEOUT_MS);

  it('a value that the user set after the uninstall wins over a saved flag', async () => {
    await seedCopy({ flags: { 'subagent-cache-5m': true, 'suppress-attribution': true } });
    const attribution = { commit: 'mine', pr: 'mine' };
    await fs.writeFile(settingsPath, JSON.stringify({ subagentPromptCacheTtl: '1h', attribution }));
    const result = run('init', '--recommended');
    expect(result.status, result.out).toBe(0);
    expect(JSON.parse(read(settingsPath))).toMatchObject({ subagentPromptCacheTtl: '1h', attribution });
    expect(manifest().features.flags).toMatchObject({ 'subagent-cache-5m': false, 'suppress-attribution': false });
  }, SPAWN_TIMEOUT_MS);

  // A managed settings file with the deny list wins over a saved "none", so this needs a machine without one.
  it('a saved "none" keeps the deny list out', async () => {
    await seedCopy({ security: 'none' });
    const result = run('init', '--recommended');
    expect(result.status, result.out).toBe(0);
    expect(manifest().features.security).toBe('none');
    expect(JSON.parse(read(settingsPath))).not.toHaveProperty('permissions.deny');
  }, SPAWN_TIMEOUT_MS);

  async function seedCopy(features: Record<string, unknown>): Promise<void> {
    await fs.mkdir(copyDir, { recursive: true });
    await fs.writeFile(path.join(copyDir, 'manifest.json'), manifestText('2026-01-01', features));
  }
});

/** A manifest that devflow reads. `day` tells one install from another. */
function manifestText(day: string, features: Record<string, unknown> = {}): string {
  const at = `${day}T00:00:00.000Z`;
  return JSON.stringify({
    version: '3.33.0', plugins: ['devflow-implement'], scope: 'user',
    features: { ambient: false, memory: false, ...features }, installedAt: at, updatedAt: at,
  });
}

describe('the saved copy', () => {
  beforeEach(async () => {
    vi.stubEnv('HOME', home);
    await fs.mkdir(devflowDir);
    await fs.writeFile(manifestPath, manifestText('2026-01-01'));
    await fs.writeFile(settingsPath, '{"env":{"MINE":"1"}}', { mode: 0o644 });
  });

  const uninstall = (opts: { isTTY: boolean; confirm?: () => Promise<boolean> }) => runFullPhaseForScope({
    scope: 'user', claudeDir, devflowDir, devflowScriptsDir: path.join(devflowDir, 'scripts'),
    verbose: false, keepDocs: false, ...opts,
  });

  it('only the user can read it', async () => {
    await saveUninstallCopy(devflowDir, settingsPath);
    expect([copyDir, path.join(copyDir, 'manifest.json'), path.join(copyDir, 'settings.json')].map(mode))
      .toEqual([0o700, 0o600, 0o600]);
  });

  it('a retry keeps the settings from before the first try, and the next install replaces the copy', async () => {
    await saveUninstallCopy(devflowDir, settingsPath);
    await fs.writeFile(settingsPath, '{}');
    await saveUninstallCopy(devflowDir, settingsPath);
    expect(read(copyDir, 'settings.json')).toBe('{"env":{"MINE":"1"}}');

    await fs.writeFile(manifestPath, manifestText('2026-01-02'));
    await fs.rm(settingsPath);
    await saveUninstallCopy(devflowDir, settingsPath);
    expect(readdirSync(copyDir)).toEqual(['manifest.json']);
    expect(read(copyDir, 'manifest.json')).toBe(manifestText('2026-01-02'));
  });

  it('a retry replaces settings that were not JSON at the first try', async () => {
    await fs.writeFile(settingsPath, '{ broken');
    expect(await uninstall({ isTTY: false })).toBe('failed');
    await fs.writeFile(settingsPath, '{"env":{"MINE":"2"}}');
    expect(await uninstall({ isTTY: false })).toBe('complete');
    expect(read(copyDir, 'settings.json')).toBe('{"env":{"MINE":"2"}}');
  });

  it.each(['no', 'a rejected'])('an uninstall with %s manifest leaves an older copy as it is', async kind => {
    await saveUninstallCopy(devflowDir, settingsPath);
    if (kind === 'no') await fs.rm(manifestPath);
    else await fs.writeFile(manifestPath, '{"features":{}}');
    await fs.writeFile(settingsPath, '{}');
    expect(await saveUninstallCopy(devflowDir, settingsPath)).toBeNull();
    expect(read(copyDir, 'settings.json')).toBe('{"env":{"MINE":"1"}}');
  });

  it('adds no question in a terminal, and stays after the uninstall', async () => {
    const confirm = vi.fn(async () => true);
    expect(await uninstall({ isTTY: true, confirm })).toBe('complete');
    expect(confirm).not.toHaveBeenCalled();
    expect(await exists(manifestPath)).toBe(false);
    expect(readdirSync(copyDir).sort()).toEqual(['manifest.json', 'settings.json']);
  });

  it('a confirmed removal of the whole folder keeps no copy and names none', async () => {
    await fs.writeFile(path.join(devflowDir, 'hud.json'), '{}');
    await saveUninstallCopy(devflowDir, settingsPath);
    const info = vi.spyOn(clack.log, 'info');
    expect(await uninstall({ isTTY: true, confirm: async () => true })).toBe('complete');
    expect(await exists(devflowDir)).toBe(false);
    expect(info.mock.calls.flat().join('\n')).not.toContain(copyDir);
  });

  it.each(['written', 'read'])('removes nothing when a file cannot be %s', async kind => {
    if (kind === 'written') await fs.writeFile(copyDir, 'a file in the way');
    else {
      await fs.rm(settingsPath);
      await fs.mkdir(settingsPath);
    }
    const state = treeState(home);
    const error = vi.spyOn(clack.log, 'error');
    expect(await uninstall({ isTTY: false })).toBe('failed');
    expect(error).toHaveBeenCalledWith(expect.stringContaining('nothing was removed'));
    expect(treeState(home)).toEqual(state);
  });
});
