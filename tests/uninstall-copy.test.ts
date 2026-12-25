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
import { promises as fs, existsSync, readdirSync, readFileSync, lstatSync } from 'fs';
import { spawnSync } from 'child_process';
import * as os from 'os';
import * as path from 'path';

import * as clack from '@clack/prompts';
import { requireBuiltCli, sandboxEnv } from './helpers.js';
import { runFullPhaseForScope } from '../src/cli/commands/uninstall.js';
import { getUninstallCopyDir, saveUninstallCopy } from '../src/core/uninstall-copy.js';
import { getManagedSettingsPath } from '../src/targets/claude-code/claude-paths.js';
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
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: home, env: sandboxEnv(home, { SHELL: '/bin/zsh' }), encoding: 'utf-8', timeout: SPAWN_TIMEOUT_MS,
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
    // A deny list in the machine's own managed settings file wins over a saved "none".
    const security: unknown = existsSync(getManagedSettingsPath()) ? expect.any(String) : 'none';
    expect(manifest().features).toEqual({ ...before.features, security });
  }, SPAWN_TIMEOUT_MS * 7);

  /** Install choices that all differ from the defaults, and return the saved plugins. */
  function manifestPluginsAfterInstall(): string[] {
    const first = run('init', '--plugin=implement,go', '--no-hud', '--no-rules', '--no-knowledge',
      '--memory', '--behavior', '--tracker', 'jira', '--gate-level', 'lean', '--security', 'none');
    expect(first.status, first.out).toBe(0);
    const { plugins, features } = manifest();
    expect(features).toMatchObject({
      hud: false, rules: false, knowledge: false, memory: true, behavior: true,
      tracker: { provider: 'jira' }, gateLevel: 'lean', security: 'none',
    });
    expect(plugins).toContain('devflow-go');
    expect(plugins).not.toContain('devflow-debug');
    return plugins;
  }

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

  async function seedCopy(features: Record<string, boolean>): Promise<void> {
    await fs.mkdir(copyDir, { recursive: true });
    await fs.writeFile(path.join(copyDir, 'manifest.json'), JSON.stringify({
      version: '3.33.0', plugins: ['devflow-implement'], scope: 'user',
      features: { ambient: false, memory: false, ...features },
      installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }));
  }
});

describe('the saved copy', () => {
  beforeEach(async () => {
    vi.stubEnv('HOME', home);
    await fs.mkdir(devflowDir);
    await fs.writeFile(manifestPath, '{"install":1}');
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

    await fs.writeFile(manifestPath, '{"install":2}');
    await fs.rm(settingsPath);
    await saveUninstallCopy(devflowDir, settingsPath);
    expect(readdirSync(copyDir)).toEqual(['manifest.json']);
    expect(read(copyDir, 'manifest.json')).toBe('{"install":2}');
  });

  it('an uninstall with no manifest leaves an older copy as it is', async () => {
    await saveUninstallCopy(devflowDir, settingsPath);
    await fs.rm(manifestPath);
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

  it('removes nothing when the copy cannot be written', async () => {
    await fs.writeFile(copyDir, 'a file in the way');
    const state = treeState(home);
    const error = vi.spyOn(clack.log, 'error');
    expect(await uninstall({ isTTY: false })).toBe('failed');
    expect(error).toHaveBeenCalledWith(expect.stringContaining('nothing was removed'));
    expect(treeState(home)).toEqual(state);
  });
});
