/**
 * End-to-end: `devflow init --recommended` asks nothing, also in a terminal. A run with no terminal selects the same plugins.
 *
 * These drive the real compiled CLI. For a terminal run, a preload makes the child read its stdin as a terminal, so each
 * prompt that init can show opens, and each open prompt prints one mark. Every spawn has its HOME pinned to a temp dir.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, realpathSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ManifestData } from '../src/core/manifest.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from './helpers.js';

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

function runNode(args: string[]): Run {
  const result = spawnSync(process.execPath, managedCliArgs(args), {
    cwd: repo, env: sandboxEnv(home), encoding: 'utf-8', timeout: SPAWN_MS, killSignal: 'SIGKILL',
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

function saveDenyListMode(security: 'none' | 'managed'): void {
  const manifest = readManifest();
  writeFileSync(manifestPath(), JSON.stringify({ ...manifest, features: { ...manifest.features, security } }));
}

describe('init --recommended in a terminal', () => {
  it('control: a run with no mode flag opens a question', () => {
    expect(runInTerminal().out).toContain(QUESTION);
  }, TEST_MS);

  it('asks nothing and installs the defaults with the languages of the project', () => {
    writeFileSync(path.join(repo, 'main.go'), 'package main\n');
    const out = initInTerminal('--recommended');

    expect(out).not.toContain(QUESTION);
    expect(installed()).toEqual(expect.arrayContaining(['devflow-plan', 'devflow-implement', 'devflow-code-review', 'devflow-go']));
    expect(installed()).not.toContain('devflow-python');
    expect(readManifest().features).toMatchObject({ knowledge: process.platform !== 'win32', security: 'none' });
    expect(userDenyList()).toBeUndefined();
    expect(out).toContain('Language plugins: go.');
    expect(out).toContain('npx devflow-kit init --customize');
  }, TEST_MS);

  it('keeps the saved selection on a second run, and names a language that is not installed', () => {
    initInTerminal('--recommended', '--plugin=implement');
    const saved = installed();
    writeFileSync(path.join(repo, 'tool.py'), '\n');
    const out = initInTerminal('--recommended');

    expect(out).not.toContain(QUESTION);
    expect(installed().sort()).toEqual([...saved].sort());
    expect(out).toContain('devflow init --plugin=python');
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
    expect(out).toContain('The security deny list stays on (user settings), as you had it.');
    expect(out).toContain('devflow security --disable');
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
    expect(out).toContain('The security deny list stays off, as you had it.');
    expect(out).toContain('devflow security --enable');
    expect(userDenyList()).toBeUndefined();
    expect(readManifest().features.security).toBe('none');
  }, TEST_MS);

  it.skipIf(!hasManagedSettings).each(['none', 'managed'] as const)(
    'keeps a managed-only deny list when the saved mode is %s', (savedMode) => {
      initInTerminal('--recommended', '--security', 'user');
      saveDenyListMode(savedMode);
      const managed = JSON.stringify({ permissions: { deny: userDenyList() } });
      writeFileSync(managedSettings, managed);
      writeFileSync(userSettingsPath(), '{}');

      const out = initInTerminal('--recommended');

      expect(userDenyList()).toBeUndefined();
      expect(readFileSync(managedSettings, 'utf-8')).toBe(managed);
      expect(readManifest().features.security).toBe('managed');
      expect(out).toContain('The security deny list stays on (managed settings), as you had it.');
      expect(out).not.toContain(QUESTION);
    }, TEST_MS,
  );

  it('refuses both modes before it asks anything', () => {
    const { status, out } = runInTerminal('--recommended', '--advanced');
    expect(status).toBe(1);
    expect(out).not.toContain(QUESTION);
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
    initWithNoTerminal('--no-knowledge', '--no-hud', '--security', 'none');
    const saved = installed();
    initWithNoTerminal('--recommended');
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
    expect(first).toContain('Language plugins: go.');

    writeFileSync(path.join(repo, 'tool.py'), '\n');
    const second = initWithNoTerminal();

    expect(installed().sort()).toEqual([...saved].sort());
    expect(second).toContain('devflow init --plugin=python');
  }, TEST_MS);
});
