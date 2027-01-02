/**
 * End-to-end: `devflow init --recommended` asks nothing, also in a terminal. A run with no terminal selects the same plugins.
 *
 * These drive the real compiled CLI. For a terminal run, a preload makes the child read its stdin as a terminal, so each
 * prompt that init can show opens, and each open prompt prints one mark. Every spawn has its HOME pinned to a temp dir.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, realpathSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ManifestData } from '../src/core/manifest.js';
import { makeManifest, managedCliArgs, requireBuiltCli, sandboxEnv } from './helpers.js';
import { PREVIOUS_COMMAND_PLUGINS } from '../src/core/plugins.js';

const CLI = requireBuiltCli();
const SPAWN_MS = 60_000;
const TEST_MS = 4 * SPAWN_MS;
/** What the preload prints when a prompt takes the keyboard. The spinner takes it too, and is no question. */
const QUESTION = 'PROMPT-OPENED';

const hasManagedSettings = process.platform === 'darwin' || process.platform === 'linux';
let home: string;
let repo: string;
let terminal: string;
let managedSettings: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'devflow-recommended-')));
  repo = path.join(home, 'repo');
  mkdirSync(path.join(home, '.claude'), { recursive: true });
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo], { env: sandboxEnv(home), timeout: SPAWN_MS, killSignal: 'SIGKILL' });
  managedSettings = path.join(home, 'managed-settings.json');
  terminal = path.join(home, 'terminal.cjs');
  writeFileSync(terminal, [
    'process.stdin.isTTY = true;',
    'process.stdin.setRawMode = on => {',
    `  if (on && /\\.prompt \\(/.test(new Error().stack)) process.stdout.write('${QUESTION}\\n');`,
    '  return process.stdin;',
    '};',
  ].join('\n'));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

interface Run { status: number | null; out: string }

function runNode(args: string[], cwd = repo, fault?: 'read' | 'read-user' | 'rename-denied'): Run {
  const result = spawnSync(process.execPath, managedCliArgs(args), {
    cwd, env: sandboxEnv(home, fault === undefined ? {} : { DEVFLOW_TEST_MANAGED_FAULT: fault }),
    encoding: 'utf-8', timeout: SPAWN_MS, killSignal: 'SIGKILL',
  });
  return { status: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

const runInTerminal = (...args: string[]): Run => runNode(['-r', terminal, CLI, 'init', ...args]);

/** The child gets a pipe as its stdin, and no mode flag. */
function initWithNoTerminal(...args: string[]): string {
  const { status, out } = runNode([CLI, 'init', ...args]);
  expect(status, `init with no terminal failed:\n${out}`).toBe(0);
  return out;
}

function initInTerminal(...args: string[]): string {
  const { status, out } = runInTerminal(...args);
  expect(status, `init ${args.join(' ')} failed:\n${out}`).toBe(0);
  return out;
}

const manifestPath = (): string => path.join(home, '.devflow', 'manifest.json');
const readManifest = (): ManifestData => JSON.parse(readFileSync(manifestPath(), 'utf-8')) as ManifestData;
const installed = (): string[] => readManifest().plugins;
const userSettingsPath = (): string => path.join(home, '.claude', 'settings.json');
const userDenyList = (): unknown[] | undefined =>
  (JSON.parse(readFileSync(userSettingsPath(), 'utf-8')) as { permissions?: { deny?: unknown[] } }).permissions?.deny;

function saveDenyListMode(security: 'none' | 'user' | 'managed'): void {
  const manifest = readManifest();
  writeFileSync(manifestPath(), JSON.stringify({ ...manifest, features: { ...manifest.features, security } }));
}

function refuseRename(target: string): string {
  const preload = path.join(home, 'skip-write.cjs');
  writeFileSync(preload, `
    const fs = require('node:fs').promises;
    const rename = fs.rename;
    fs.rename = (from, to) => to === ${JSON.stringify(target)}
      ? Promise.reject(new Error('Settings write refused')) : rename(from, to);
  `);
  return preload;
}

describe('init --recommended in a terminal', () => {
  it.each([
    [['--reset', '--security', 'other'], '--security'],
    [['--plugin', ''], '--plugin requires a plugin name.'],
    [['--plugin', '   '], '--plugin requires a plugin name.'],
  ])(
    'refuses the invalid value in %j before it changes any file', (args, message) => {
      const result = runInTerminal('--recommended', ...args);
      expect(result.status).toBe(1);
      expect(result.out).toContain(message);
      expect(result.out).not.toContain(QUESTION);
      expect(existsSync(manifestPath())).toBe(false);
      expect(existsSync(userSettingsPath())).toBe(false);
    }, TEST_MS,
  );

  it('uses the same deny list mode for upper and lower case', () => {
    initInTerminal('--recommended', '--security', 'USER');
    expect(readManifest().features.security).toBe('user');
    expect(userDenyList()?.length).toBeGreaterThan(0);
  }, TEST_MS);

  it('control: a run with no mode flag opens a question', () => {
    expect(runInTerminal().out).toContain(QUESTION);
  }, TEST_MS);

  it('asks nothing and installs the defaults with the languages of the project', () => {
    writeFileSync(path.join(repo, 'main.go'), 'package main\n');
    const out = initInTerminal('--recommended');

    expect(out).not.toContain(QUESTION);
    expect(out).not.toContain('Recommended turns this on.');
    expect(out).toContain('Unified long-term memory: off.');
    expect(existsSync(path.join(home, '.devflow', 'archive', 'consent.json'))).toBe(false);
    expect(installed()).toEqual(expect.arrayContaining(['devflow-plan', 'devflow-implement', 'devflow-code-review', 'devflow-go']));
    expect(installed()).not.toContain('devflow-python');
    expect(readManifest().features).toMatchObject({ knowledge: process.platform !== 'win32', security: 'none' });
    expect(userDenyList()).toBeUndefined();
    expect(existsSync(managedSettings)).toBe(false);
    expect(out).toContain('Installed: plan, implement, code-review, resolve');
    expect(out).toContain('Languages: go');
    expect(out).toMatch(/Off: .*deny list/);
    expect(out).toContain('To turn on the deny list: npx devflow-kit security --enable');
    expect(out).toContain('Changed in this project: .gitignore');
    expect(out).toContain('npx devflow-kit init --customize');
    expect(out).toContain('Ready. Open Claude Code and run /devflow:plan');
    expect(out).not.toContain('Recommended settings applied');
  }, TEST_MS);

  it('names no command after an install with only a language', () => {
    const out = initInTerminal('--recommended', '--plugin=go');
    expect(out).toContain('Languages: go');
    expect(out).toMatch(/└\s+Ready\s*$/);
    expect(out).not.toContain('/devflow:');
  }, TEST_MS);

  it('does not say settings are unchanged after a settings write fails', () => {
    initInTerminal('--recommended');
    const saved = readManifest();
    const settings = readFileSync(userSettingsPath(), 'utf-8');
    const result = runNode(['-r', refuseRename(userSettingsPath()), CLI, 'init', '--no-hud', '--ambient']);
    expect(result.out).toContain('Settings write refused');
    expect(result.out).not.toContain('Settings unchanged');
    expect(readFileSync(userSettingsPath(), 'utf-8')).toBe(settings);
    expect(readManifest().features).toMatchObject({ hud: saved.features.hud, ambient: saved.features.ambient });
  }, TEST_MS);

  it('keeps working memory off as requested after a settings write fails', () => {
    initInTerminal('--recommended', '--memory');
    expect(readManifest().features.memory).toBe(true);
    const settings = readFileSync(userSettingsPath(), 'utf-8');
    const result = runNode(['-r', refuseRename(userSettingsPath()), CLI, 'init', '--no-memory']);
    expect(result.out).toContain('Settings write refused');
    expect(readFileSync(userSettingsPath(), 'utf-8')).toBe(settings);
    expect(readManifest().features.memory).toBe(false);
  }, TEST_MS);

  it('exits 1 and keeps the file if it cannot remove the deny list from user settings', () => {
    initWithNoTerminal('--security', 'user');
    const settings = readFileSync(userSettingsPath(), 'utf-8');

    const result = runNode(['-r', refuseRename(userSettingsPath()), CLI, 'init', '--security', 'none']);

    expect(result.status, result.out).toBe(1);
    if (process.platform !== 'win32') expect(result.out).toContain('Could not remove the deny list');
    expect(readFileSync(userSettingsPath(), 'utf-8')).toBe(settings);
    expect(result.out).not.toContain('Settings unchanged');
  }, TEST_MS);

  it('warns if the HUD install cannot save its choice', () => {
    initInTerminal('--recommended', '--no-hud');
    const result = runNode(['-r', refuseRename(manifestPath()), CLI, 'init', '--hud-only']);
    expect(result.out).toContain('Could not save the HUD choice');
    expect(readManifest().features.hud).toBe(false);
  }, TEST_MS);

  it('does not say settings are unchanged after it rejects a manifest', () => {
    mkdirSync(path.dirname(manifestPath()));
    writeFileSync(manifestPath(), '{"features":{"gateLevel":"lean"}}');
    const out = initWithNoTerminal('--recommended');
    expect(out).toContain('Could not read the saved settings');
    expect(out).not.toContain('Settings unchanged');
  }, TEST_MS);

  it('keeps the saved selection on a second run, and names a language that is not installed', () => {
    initInTerminal('--recommended', '--plugin=implement');
    const saved = installed();
    writeFileSync(path.join(repo, 'tool.py'), '\n');
    const out = initInTerminal('--recommended');

    expect(out).not.toContain(QUESTION);
    expect(installed().sort()).toEqual([...saved].sort());
    expect(out).toContain('npx devflow-kit init --plugin=python');
  }, TEST_MS);

  it.each([
    { version: '1.9.0', legacy: {}, curation: false, knowledge: false, memory: true },
    { version: '1.9.0', legacy: { decisions: true, kb: true }, curation: true, knowledge: true, memory: true },
    { version: '1.9.0', legacy: { learning: true }, curation: true, knowledge: false, memory: true },
    { version: '2.0.0', legacy: {}, curation: true, knowledge: true, memory: true },
    { version: '2.1.0-rc.1', legacy: {}, curation: true, knowledge: true, memory: true },
    { version: '0.9.0', legacy: {}, curation: false, knowledge: false, memory: false },
  ])('keeps the switches known to $version or stored as $legacy', ({ version, legacy, curation, knowledge, memory }) => {
    initWithNoTerminal('--recommended');
    const { knownSettings: _known, features, ...manifest } = readManifest();
    const raw: Record<string, unknown> = { ...features };
    for (const key of ['curation', 'learning', 'knowledge', 'memory']) delete raw[key];
    writeFileSync(manifestPath(), JSON.stringify({ ...manifest, version, features: { ...raw, ...legacy } }));

    const out = initWithNoTerminal();
    const memoryOn = memory && process.platform !== 'win32';
    expect(readManifest().features).toMatchObject({ curation, learning: curation, knowledge: knowledge && process.platform !== 'win32', memory: memoryOn });
    expect(readFileSync(userSettingsPath(), 'utf-8').includes('memory-worker')).toBe(memoryOn);
    expect(out).not.toMatch(/New and [^:]+: (Curation|Working memory)/);
    expect(readManifest().knownSettings?.curation).toBe(version === '2.0.0' ? '2.0.0' : undefined);
  }, TEST_MS);

  it('keeps the known settings record without opening a question or printing its ids', () => {
    initInTerminal('--recommended');
    const knownSettings = { ...readManifest().knownSettings, 'later-setting': '9.0.0' };
    writeFileSync(manifestPath(), JSON.stringify({ ...readManifest(), knownSettings }));

    const out = initInTerminal('--recommended');
    expect(readManifest().knownSettings).toEqual(knownSettings);
    expect(out).not.toContain(QUESTION);
    expect(out).not.toContain('later-setting');
  }, TEST_MS);

  it('keeps a user deny list on reset with Recommended', () => {
    initInTerminal('--recommended', '--security', 'user');
    const before = userDenyList();
    expect(before?.length).toBeGreaterThan(0);

    initInTerminal('--reset', '--recommended');
    expect(userDenyList()).toEqual(before);
    expect(readManifest().features.security).toBe('user');
  }, TEST_MS);

  it('keeps the deny list as it is on disk when the saved mode does not agree', () => {
    initInTerminal('--recommended', '--security', 'user');
    saveDenyListMode('none');
    const before = userDenyList();
    const out = initInTerminal('--recommended');

    expect(out).not.toContain(QUESTION);
    expect(out).not.toContain('The deny list stays in user settings.');
    expect(readManifest().features.security).toBe('user');
    expect(before?.length).toBeGreaterThan(0);
    expect(userDenyList()).toEqual(before);
  }, TEST_MS);

  it('keeps the deny list off when the saved mode says it is on', () => {
    initInTerminal('--recommended', '--security', 'user');
    expect(userDenyList()?.length).toBeGreaterThan(0);
    const { permissions: _permissions, ...settings } = JSON.parse(readFileSync(userSettingsPath(), 'utf-8')) as Record<string, unknown>;
    writeFileSync(userSettingsPath(), JSON.stringify(settings));
    const out = initInTerminal('--recommended');

    expect(out).not.toContain(QUESTION);
    expect(out).toContain('Deny list: off. To turn it on: npx devflow-kit security --enable');
    expect(userDenyList()).toBeUndefined();
    expect(readManifest().features.security).toBe('none');

    // The list is off now, and nothing changes: the next init does not say it again.
    expect(initInTerminal('--recommended')).not.toMatch(/deny list/i);
  }, TEST_MS);

  it('says that the deny list is off if another program adds an entry while init runs', () => {
    initInTerminal('--recommended');
    expect(readManifest().features.security).toBe('none');
    const preload = path.join(home, 'late-entry.cjs');
    writeFileSync(preload, `
      const fs = require('node:fs');
      const rename = fs.promises.rename;
      let added = false;
      fs.promises.rename = async (from, to) => {
        await rename(from, to);
        if (added || to !== ${JSON.stringify(userSettingsPath())}) return;
        added = true;
        const settings = JSON.parse(fs.readFileSync(to, 'utf-8'));
        fs.writeFileSync(to, JSON.stringify({ ...settings, permissions: { deny: ['Bash(rm -rf /*)'] } }));
        console.log('LATE-ENTRY');
      };
    `);
    const { status, out } = runNode(['-r', terminal, '-r', preload, CLI, 'init', '--recommended', '--no-hud', '--security', 'none']);

    expect(status, out).toBe(0);
    expect(out).toContain('LATE-ENTRY');
    expect(userDenyList() ?? []).toEqual([]);
    expect(out).toContain('To turn it on: npx devflow-kit security --enable');
  }, TEST_MS);

  it('says that the deny list is off after init removes it', () => {
    initInTerminal('--recommended', '--security', 'user');
    saveDenyListMode('none');
    const out = initInTerminal('--recommended', '--security', 'none');

    expect(userDenyList() ?? []).toEqual([]);
    expect(out).toContain('To turn it on: npx devflow-kit security --enable');
  }, TEST_MS);

  it.skipIf(!hasManagedSettings).each(['none', 'user', 'managed'] as const)(
    'keeps a managed-only deny list when the saved mode is %s', (savedMode) => {
      initInTerminal('--recommended', '--security', 'user');
      saveDenyListMode(savedMode);
      const managed = JSON.stringify({ permissions: { deny: userDenyList() } });
      writeFileSync(managedSettings, managed);
      writeFileSync(userSettingsPath(), '{}');

      const out = initInTerminal('--recommended', '--verbose');

      expect(userDenyList()).toBeUndefined();
      expect(readFileSync(managedSettings, 'utf-8')).toBe(managed);
      expect(readManifest().features.security).toBe('managed');
      if (savedMode !== 'managed') expect(out).toContain('The deny list stays in managed settings.');
      expect(out).not.toContain(QUESTION);
    }, TEST_MS,
  );

  it('adds missing entries to a saved user list and gives the count', () => {
    initWithNoTerminal();
    const entries = userDenyList() ?? [];
    expect(entries.length).toBeGreaterThan(1);
    writeFileSync(userSettingsPath(), JSON.stringify({ permissions: { deny: entries.slice(1) } }));

    const out = initInTerminal('--recommended');

    expect(out).toContain('Added 1 missing entries');
    expect(userDenyList()).toEqual(expect.arrayContaining(entries));
    expect(readManifest().features.security).toBe('user');
  }, TEST_MS);

  it('restores a saved list when the user settings file is absent', () => {
    initWithNoTerminal();
    saveDenyListMode('managed');
    rmSync(userSettingsPath());

    initInTerminal('--recommended');

    expect(userDenyList()?.length).toBeGreaterThan(0);
    expect(readManifest().features.security).toBe('user');
  }, TEST_MS);

  it('restores an enabled list from the uninstall copy with Recommended', () => {
    initWithNoTerminal();
    expect(userDenyList()?.length).toBeGreaterThan(0);
    const uninstall = runNode([CLI, 'uninstall', '--yes'], home);
    expect(uninstall.status, uninstall.out).toBe(0);
    expect(existsSync(manifestPath())).toBe(false);

    initInTerminal('--recommended');

    expect(userDenyList()?.length).toBeGreaterThan(0);
    expect(readManifest().features.security).toBe('user');
  }, TEST_MS);

  it.skipIf(!hasManagedSettings)('keeps the deny choice from the uninstall copy after HUD-only if the managed file fails its check', () => {
    initWithNoTerminal();
    const before = readManifest();
    expect(before.features.security).toBe('user');
    const uninstall = runNode([CLI, 'uninstall', '--yes'], home);
    expect(uninstall.status, uninstall.out).toBe(0);
    initWithNoTerminal('--hud-only');
    writeFileSync(managedSettings, '{');

    const out = initInTerminal('--recommended');
    expect(out).toContain('The deny list stays unchanged.');
    expect(readManifest().features.security).toBe('user');
    expect(readManifest().knownSettings?.security).toBe(before.knownSettings?.security);
  }, TEST_MS);

  it.skipIf(!hasManagedSettings).each(['user', 'managed'] as const)(
    'keeps both lists when the saved mode is %s', saved => {
      initWithNoTerminal();
      saveDenyListMode(saved);
      const deny = userDenyList();
      const managed = JSON.stringify({ permissions: { deny: deny?.slice(1) } });
      writeFileSync(managedSettings, managed);

      const out = initInTerminal('--recommended');

      expect(out).not.toContain('The deny list stays in both files.');
      expect(userDenyList()).toEqual(deny);
      expect(readFileSync(managedSettings, 'utf-8')).toBe(managed);
      expect(readManifest().features.security).toBe('managed');
    }, TEST_MS,
  );

  it.skipIf(!hasManagedSettings)('names the update for a managed list with missing entries', () => {
    initWithNoTerminal();
    const entries = userDenyList() ?? [];
    expect(entries.length).toBeGreaterThan(1);
    const managed = JSON.stringify({ permissions: { deny: entries.slice(1) } });
    writeFileSync(managedSettings, managed);
    writeFileSync(userSettingsPath(), '{}');
    saveDenyListMode('managed');

    const out = initWithNoTerminal();

    expect(out).toContain('npx devflow-kit security --enable --managed');
    expect(readFileSync(managedSettings, 'utf-8')).toBe(managed);
    expect(userDenyList()).toBeUndefined();
  }, TEST_MS);

  const faultPreload = path.join(import.meta.dirname, 'fixtures', 'managed-settings-faults.cjs');
  const customDeny = 'Bash(example-command)';

  function expectSkippedDenyCheck({ status, out }: Run, file: string): void {
    expect(status, out).toBe(0);
    expect(out.match(/Init cannot check[^\r\n]*/g)).toEqual([
      expect.stringContaining(path.basename(file)),
    ]);
    expect(out).not.toContain(QUESTION);
  }

  /** Valid settings that are larger than init uses. It leaves such a file alone and installs the rest. */
  const tooLarge = (settings: Record<string, unknown>): string => JSON.stringify({ ...settings, pad: 'x'.repeat(1024 * 1024) });

  /** Each file and its bytes below the scratch home. */
  const files = (dir = home): Record<string, string> => Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .map(entry => path.join(entry.parentPath, entry.name)).map(file => [file, readFileSync(file, 'base64')]),
  );

  it.each(['{', 'read-user'] as const)('changes no file and asks nothing if user settings fail the %s check', body => {
    initWithNoTerminal();
    writeFileSync(managedSettings, JSON.stringify({ permissions: { deny: userDenyList() } }));
    saveDenyListMode('managed');
    writeFileSync(path.join(home, '.devflow', 'proxy.json'), JSON.stringify({ enabled: true, port: 49123 }));
    if (body === '{') writeFileSync(userSettingsPath(), body);
    const before = files();

    const modes = [
      ['--recommended'], ['--reset', '--recommended'], ['--hud-only'], ['--recommended', '--no-proxy'], ['--recommended', '--proxy'],
      ['--security', 'user'], ['--security', 'managed'], ['--security', 'none'],
    ];
    for (const args of modes) {
      const { status, out } = runNode(
        ['-r', terminal, '-r', faultPreload, CLI, 'init', ...args], repo, body === 'read-user' ? body : undefined,
      );
      expect(status, `${args.join(' ')}\n${out}`).toBe(1);
      expect(out).toContain(body === '{'
        ? `${userSettingsPath()} is not valid JSON. Correct the file, then run the command again. No change was made.`
        : `Cannot read ${userSettingsPath()}: EACCES. Make sure the file can be read, then run the command again. No change was made.`);
      expect(out).not.toContain(QUESTION);
      expect(files()).toEqual(before);
    }
  }, TEST_MS * 2);

  it.each(['', '[]', '{"permissions":{"deny":1}}'] as const)(
    'installs without a saved deny mode if user settings hold %j', settings => {
      writeFileSync(userSettingsPath(), settings);
      const memory = process.platform !== 'win32';

      const result = runInTerminal('--recommended', '--ambient', ...(memory ? ['--memory'] : []));

      expectSkippedDenyCheck(result, userSettingsPath());
      expect(installed()).toContain('devflow-plan');
      expect(readManifest().features).not.toHaveProperty('security');
      expect(readManifest().knownSettings).not.toHaveProperty('security');
      if (settings.startsWith('{')) {
        expect(result.out).toContain(`Init cannot check ${userSettingsPath()}. The deny list stays unchanged.`);
        expect(userDenyList()).toBe(1);
        expect(readFileSync(userSettingsPath(), 'utf-8')).toContain('session-start');
      } else {
        const parts = ['Devflow hooks', 'Ambient mode', ...(memory ? ['Working memory'] : []), 'Status line', 'Claude Code flags'];
        expect(result.out).toContain(`Init cannot check ${userSettingsPath()}. Not applied: ${parts.join(', ')}. The deny list stays unchanged.`);
        expect(result.out).not.toMatch(/(?:Ambient mode|Working memory|HUD):\s+enabled|Claude Code flags:\s+\d+ configured/);
        expect(readFileSync(userSettingsPath(), 'utf-8')).toBe(settings);
        const { flags, ...features } = readManifest().features;
        expect(features).toMatchObject({ hud: true, memory, ambient: true });
        expect(flags).toEqual({});
        expect(readManifest().knownSettings).not.toHaveProperty('ambient');
        expect(readManifest().knownSettings).not.toHaveProperty('memory');

        writeFileSync(userSettingsPath(), '{ "model": "sonnet" }\n');
        initInTerminal('--recommended');
        const repaired = readFileSync(userSettingsPath(), 'utf-8');
        expect(repaired).toContain('session-start-context');
        expect(repaired).toContain('hud.sh');
        expect(repaired).toContain('run-hook preamble');
        if (memory) expect(repaired).toContain('memory-worker');
        expect(repaired).not.toContain('"tui"');
        expect(repaired).toContain('"model": "sonnet"');
        const enable = runNode([CLI, 'flags', '--enable', 'tui']);
        expect(enable.status, enable.out).toBe(0);
        expect(readFileSync(userSettingsPath(), 'utf-8')).toContain('"tui": "fullscreen"');
      }
      expect(existsSync(managedSettings)).toBe(false);
    }, TEST_MS,
  );

  it('does not claim a matching hand-set flag in settings that it cannot use', () => {
    const handSet = { tui: 'fullscreen', model: 'sonnet' };
    const settings = tooLarge(handSet);
    writeFileSync(userSettingsPath(), settings);

    const result = runNode([CLI, 'init', '--recommended']);

    expect(result.status, result.out).toBe(0);
    expect(readFileSync(userSettingsPath(), 'utf-8')).toBe(settings);
    expect(readManifest().features.flags).not.toHaveProperty('tui');

    writeFileSync(userSettingsPath(), JSON.stringify(handSet));
    initInTerminal('--recommended');
    expect(readFileSync(userSettingsPath(), 'utf-8')).toContain('"tui": "fullscreen"');
    expect(readManifest().features.flags).not.toHaveProperty('tui');
  }, TEST_MS);

  it.each([false, true])('handles routing with user settings that it cannot use (requested: %s)', enabled => {
    initInTerminal('--recommended');
    const proxyPath = path.join(home, '.devflow', 'proxy.json');
    const proxy = JSON.stringify({ enabled: true, port: 49123 });
    writeFileSync(proxyPath, proxy);
    writeFileSync(userSettingsPath(), '[]');

    const result = runNode([CLI, 'init', '--recommended', enabled ? '--proxy' : '--no-proxy']);

    expect(result.status, result.out).toBe(0);
    expect(readManifest().features.proxy).toBe(enabled);
    expect(readManifest().features.proxyPending).toBe(enabled ? true : undefined);
    const saved = readFileSync(proxyPath, 'utf-8');
    if (enabled) expect(saved).toBe(proxy);
    else {
      expect.soft(JSON.parse(saved)).toMatchObject({ enabled: false });
      expect(result.out).toContain('External model routing hooks and environment settings can stay in settings.json. Fix the file, then run `npx devflow-kit init --no-proxy`.');
    }
  }, TEST_MS);

  it.each([
    ['a file that init cannot use', 'shape', '{}', 'focus', true],
    ['a write failure', 'write', '{}', 'focus', true],
    ['a different hand value', 'shape', '{"viewMode":"verbose"}', 'verbose', false],
  ] as const)('keeps the uninstall flag choice separate from ownership after %s', (_label, fault, repair, expected, owned) => {
    const copyDir = path.join(home, '.devflow', 'uninstall-copy');
    mkdirSync(copyDir, { recursive: true });
    const manifest = makeManifest();
    writeFileSync(path.join(copyDir, 'manifest.json'), JSON.stringify({ ...manifest, features: { ...manifest.features, flags: { 'view-mode': 'focus' } } }));
    writeFileSync(userSettingsPath(), fault === 'write' ? '{}' : '[]');
    const preload = fault === 'write' ? ['-r', refuseRename(userSettingsPath())] : [];

    const failed = runNode([...preload, CLI, 'init', '--recommended']);
    expect(failed.status, failed.out).toBe(0);
    expect(readManifest().features.flags).not.toHaveProperty('view-mode');

    writeFileSync(userSettingsPath(), repair);
    initInTerminal('--recommended');
    expect(JSON.parse(readFileSync(userSettingsPath(), 'utf-8'))).toMatchObject({ viewMode: expected });
    expect(readManifest().features.flags['view-mode']).toBe(owned ? 'focus' : 'default');
    expect(readManifest().features).not.toHaveProperty('pendingRestoredFlags');
  }, TEST_MS);

  it('reports a custom status line instead of listing the Devflow status line as on', () => {
    const statusLine = { type: 'command', command: 'my-status-line' };
    writeFileSync(userSettingsPath(), JSON.stringify({ statusLine }));

    const out = initInTerminal('--recommended', '--verbose');

    expect(JSON.parse(readFileSync(userSettingsPath(), 'utf-8'))).toMatchObject({ statusLine });
    expect.soft(out).not.toMatch(/On: [^\n]*status line|HUD enabled/);
    expect(out).toContain('Init kept your status line. To replace it: npx devflow-kit hud --enable');

    const second = runInTerminal();
    expect(second.status, second.out).toBe(0);
    expect(second.out, 'the person already made this choice').not.toContain(QUESTION);
  }, TEST_MS * 2);

  it('reapplies saved flags after repair without claiming new flags during the skip', () => {
    initInTerminal('--recommended');
    const manifest = readManifest();
    const flags = { tui: true };
    writeFileSync(manifestPath(), JSON.stringify({ ...manifest, features: { ...manifest.features, flags } }));
    writeFileSync(userSettingsPath(), '[]');

    initInTerminal('--recommended');
    const skippedFlags = readManifest().features.flags;

    writeFileSync(userSettingsPath(), '{}');
    initInTerminal('--recommended');
    expect(readFileSync(userSettingsPath(), 'utf-8')).toContain('"tui": "fullscreen"');
    expect(skippedFlags).toEqual(flags);
  }, TEST_MS);

  it.each(['{', '[]', 'read-user'] as const)('keeps the settings file when --hud-only fails the %s check', body => {
    const settings = body === 'read-user' ? '{ "model": "sonnet" }\n' : body;
    writeFileSync(userSettingsPath(), settings);

    const result = runNode(['-r', faultPreload, CLI, 'init', '--hud-only'], repo, body === 'read-user' ? body : undefined);

    expect(result.status).toBe(1);
    const message = {
      '{': `${userSettingsPath()} is not valid JSON. Correct the file, then run the command again. No change was made.`,
      '[]': `Init cannot check ${userSettingsPath()}. Not applied: Status line.`,
      'read-user': `Cannot read ${userSettingsPath()}: EACCES. Make sure the file can be read, then run the command again. No change was made.`,
    };
    expect(result.out).toContain(message[body]);
    expect(readFileSync(userSettingsPath(), 'utf-8')).toBe(settings);
    expect(existsSync(manifestPath())).toBe(false);
    expect(result.out).not.toContain('HUD installed');

    writeFileSync(userSettingsPath(), '{ "model": "sonnet" }\n');
    initWithNoTerminal('--hud-only');
    expect(readFileSync(userSettingsPath(), 'utf-8')).toContain('hud.sh');
  }, TEST_MS);

  it.skipIf(!hasManagedSettings).each(['{', '{"permissions":{"deny":1}}', 'read'] as const)(
    'continues a reinstall and keeps the saved deny mode if managed settings fail the %s check', body => {
      initWithNoTerminal();
      const before = userDenyList();
      const settings = body === 'read' ? '{}' : body;
      writeFileSync(managedSettings, settings);
      const fault = body === 'read' ? body : undefined;

      const result = runNode(['-r', terminal, '-r', faultPreload, CLI, 'init', '--recommended', '--no-hud'], repo, fault);

      expectSkippedDenyCheck(result, managedSettings);
      expect(readManifest().features).toMatchObject({ security: 'user', hud: false });
      expect(userDenyList()).toEqual(before);
      expect(readFileSync(managedSettings, 'utf-8')).toBe(settings);
    }, TEST_MS,
  );

  it.skipIf(!hasManagedSettings).each(['user', 'managed', 'none'] as const)(
    'respects --security %s in readable user settings only', mode => {
      initWithNoTerminal();
      const installedDeny = userDenyList() ?? [];
      expect(installedDeny.length).toBeGreaterThan(0);
      const deny = mode === 'user' ? [customDeny] : [...installedDeny, customDeny];
      writeFileSync(userSettingsPath(), JSON.stringify({ permissions: { deny } }));
      writeFileSync(managedSettings, '{');

      const result = runInTerminal('--recommended', '--security', mode);

      expectSkippedDenyCheck(result, managedSettings);
      expect(readFileSync(managedSettings, 'utf-8')).toBe('{');
      if (mode === 'user') expect(userDenyList()).toEqual([customDeny, ...installedDeny]);
      if (mode === 'none') expect(userDenyList()).toEqual([customDeny]);
      if (mode === 'managed') {
        expect(userDenyList()).toEqual(deny);
        expect(result.out).toContain('The deny list stays unchanged.');
      }
    }, TEST_MS,
  );

  it.skipIf(!hasManagedSettings).each(['user', 'managed', 'none'] as const)(
    'keeps both lists without a password question for --security %s if init cannot use the user settings', mode => {
      initWithNoTerminal();
      const settings = tooLarge(JSON.parse(readFileSync(userSettingsPath(), 'utf-8')));
      const managed = JSON.stringify({ permissions: { deny: userDenyList() } });
      writeFileSync(managedSettings, managed);
      writeFileSync(userSettingsPath(), settings);
      saveDenyListMode('managed');

      const result = runInTerminal('--security', mode);

      expectSkippedDenyCheck(result, userSettingsPath());
      expect(result.out).toContain('The deny list stays unchanged.');
      expect(readFileSync(userSettingsPath(), 'utf-8')).toBe(settings);
      expect(readFileSync(managedSettings, 'utf-8')).toBe(managed);
      expect(readManifest().features.security).toBe('managed');
    }, TEST_MS,
  );

  it.skipIf(!hasManagedSettings).each([undefined, 'rename-denied'] as const)(
    'removes managed deny entries without a terminal if access permits (%s)', fault => {
      initWithNoTerminal();
      const deny = userDenyList() ?? [];
      expect(deny.length).toBeGreaterThan(0);
      const managed = JSON.stringify({ permissions: { deny: [...deny, customDeny] } });
      writeFileSync(managedSettings, managed);
      saveDenyListMode('managed');

      const result = runNode(['-r', faultPreload, CLI, 'init', '--recommended', '--security', 'none'], repo, fault);

      expect(result.status, result.out).toBe(0);
      const remaining = readFileSync(managedSettings, 'utf-8');
      if (fault === undefined) {
        expect(JSON.parse(remaining)).toEqual({ permissions: { deny: [customDeny] } });
        expect(readManifest().features.security).toBe('none');
        expect(userDenyList()).toBeUndefined();
      } else {
        expect(remaining).toBe(managed);
        expect(readManifest().features.security).toBe('managed');
        const notices = result.out.split('\n').filter(line => /Could not .*managed settings|deny list stays in managed settings/.test(line));
        expect(notices).toHaveLength(1);
        expect(notices[0]).toContain('npx devflow-kit init --security none');
      }
    }, TEST_MS,
  );

  it('uses user settings for an explicit managed request with Recommended', () => {
    const out = initInTerminal('--recommended', '--security', 'managed');

    expect(out).not.toContain(QUESTION);
    expect(out).toContain('The deny list is in your user settings.');
    expect(userDenyList()?.length).toBeGreaterThan(0);
    expect(existsSync(managedSettings)).toBe(false);
    expect(readManifest().features.security).toBe('user');
  }, TEST_MS);

  it('refuses both modes before it asks anything', () => {
    const { status, out } = runInTerminal('--recommended', '--advanced');
    expect(status).toBe(1);
    expect(out).not.toContain(QUESTION);
  }, TEST_MS);
});

describe('malformed known settings', () => {
  it.each([
    ['array', '["array-output-marker"]', ['array-output-marker']],
    ['prototype key', '{"__proto__":"7.31.41"}', ['__proto__', '7.31.41']],
    ['long id', JSON.stringify({ ['long-setting-id-'.repeat(4)]: '7.32.42' }), ['long-setting-id-', '7.32.42']],
    ['version suffix', '{"hud":"1.8.0-output-marker"}', ['1.8.0', 'output-marker']],
    ['huge version', '{"hud":"99999999999999999999.0.0"}', ['99999999999999999999']],
  ])('does not print the contents of a record with %s', (_case, record, markers) => {
    mkdirSync(path.dirname(manifestPath()), { recursive: true });
    const manifest = JSON.stringify(makeManifest());
    writeFileSync(manifestPath(), `${manifest.slice(0, -1)},"knownSettings":${record}}`);
    const out = initWithNoTerminal('--recommended');
    for (const marker of markers) expect(out).not.toContain(marker);
  }, TEST_MS);
});

describe('profiles with no terminal', () => {
  it.each([
    { args: [], knowledge: false, security: 'user', level: undefined },
    { args: ['--recommended'], knowledge: process.platform !== 'win32', security: 'none', level: 'lean' },
    { args: ['--recommended', '--gate-level', 'full'], knowledge: process.platform !== 'win32', security: 'none', level: 'full' },
  ])('writes the requested profile for $args', ({ args, knowledge, security, level }) => {
    const out = initWithNoTerminal(...args);
    expect(out).not.toContain('Which level?');
    const { features } = readManifest();
    expect(features).toMatchObject({ knowledge, security, proxy: false });
    if (level === undefined) expect(features).not.toHaveProperty('gateLevel');
    else expect(features.gateLevel).toBe(level);
    expect(Boolean(userDenyList()?.length)).toBe(security === 'user');
  }, TEST_MS);

  it('keeps saved choices with Recommended, then uses Recommended on reset', () => {
    expect(PREVIOUS_COMMAND_PLUGINS).toHaveLength(10);
    initWithNoTerminal('--no-knowledge', '--no-hud', '--security', 'none',
      '--plugin', PREVIOUS_COMMAND_PLUGINS.map(name => name.slice('devflow-'.length)).join(','));
    const saved = installed();
    expect(saved).toEqual(expect.arrayContaining([...PREVIOUS_COMMAND_PLUGINS]));
    const consent = path.join(home, '.devflow', 'archive', 'consent.json');
    const savedConsent = '{"v":1,"all":false,"bundle":"0.2.5","projects":{}}\n';
    mkdirSync(path.dirname(consent), { recursive: true, mode: 0o700 });
    writeFileSync(consent, savedConsent, { mode: 0o600 });
    initWithNoTerminal('--recommended');
    expect(readFileSync(consent, 'utf8')).toBe(savedConsent);
    expect(readManifest().features).toMatchObject({ knowledge: false, hud: false, security: 'none' });
    expect(readManifest().features).not.toHaveProperty('gateLevel');
    expect(installed()).toEqual(saved);

    initWithNoTerminal('--reset', '--recommended');
    expect(readManifest().features).toMatchObject({ knowledge: process.platform !== 'win32', hud: true, security: 'none', gateLevel: 'lean' });
    expect(userDenyList()).toBeUndefined();
  }, TEST_MS);
});

describe('init with no terminal and no flag', () => {
  it('installs the language plugins on a new install, and keeps the saved plugins on a second run', () => {
    writeFileSync(path.join(repo, 'main.go'), 'package main\n');
    const first = initWithNoTerminal();
    const saved = installed();

    expect(saved).toEqual(expect.arrayContaining(['devflow-plan', 'devflow-implement', 'devflow-code-review', 'devflow-go']));
    expect(saved).not.toContain('devflow-python');
    expect(first).toContain('No terminal: Devflow asks nothing and uses the default settings.');
    expect(first).toContain('Languages: go');

    writeFileSync(path.join(repo, 'tool.py'), '\n');
    const second = initWithNoTerminal();

    expect(installed().sort()).toEqual([...saved].sort());
    expect(second).toContain('npx devflow-kit init --plugin=python');
  }, TEST_MS);
});
