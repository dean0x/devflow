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
import { getManagedSettingsPath } from '../src/targets/claude-code/claude-paths.js';
import type { ManifestData } from '../src/core/manifest.js';
import { requireBuiltCli, sandboxEnv } from './helpers.js';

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
let managedPreload: string;

function isolateManagedSettings(): void {
  managedSettings = path.join(home, 'managed-settings.json');
  managedPreload = path.join(home, 'managed-settings.cjs');
  const systemPath = hasManagedSettings ? getManagedSettingsPath() : null;
  writeFileSync(managedPreload, [
    'const fs = require("node:fs");',
    'const child = require("node:child_process");',
    'const path = require("node:path");',
    `const systemPath = ${JSON.stringify(systemPath)};`,
    `const scratchPath = ${JSON.stringify(managedSettings)};`,
    'const redirect = (method, from = systemPath, to = scratchPath) =>',
    '  (file, ...args) => method(file === from ? to : file, ...args);',
    'fs.promises.readFile = redirect(fs.promises.readFile);',
    'fs.promises.writeFile = redirect(fs.promises.writeFile);',
    'if (systemPath) fs.promises.mkdir = redirect(fs.promises.mkdir, path.dirname(systemPath), path.dirname(scratchPath));',
    'fs.writeFileSync = redirect(fs.writeFileSync);',
    'fs.unlinkSync = redirect(fs.unlinkSync);',
    'const execFileSync = child.execFileSync;',
    'child.execFileSync = (file, ...args) => {',
    '  if (file === "sudo") throw new Error("This test does not run sudo");',
    '  return execFileSync(file, ...args);',
    '};',
    'require("node:module").syncBuiltinESMExports();',
  ].join('\n'));
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'devflow-recommended-')));
  repo = path.join(home, 'repo');
  mkdirSync(path.join(home, '.claude'), { recursive: true });
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo], { env: sandboxEnv(home), timeout: SPAWN_MS, killSignal: 'SIGKILL' });
  isolateManagedSettings();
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
  const result = spawnSync(process.execPath, ['-r', managedPreload, ...args], {
    cwd: repo, env: sandboxEnv(home), encoding: 'utf-8', timeout: SPAWN_MS, killSignal: 'SIGKILL',
  });
  return { status: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

const runInTerminal = (...args: string[]): Run => runNode(['-r', terminal, CLI, 'init', ...args]);

/** The child gets a pipe as its stdin, and no mode flag. */
function initWithNoTerminal(): string {
  const { status, out } = runNode([CLI, 'init']);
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

  it.each([{ flags: [] }, { flags: ['--no-memory', '--no-ambient'] }])(
    'asks nothing and installs defaults for the project languages with flags $flags', ({ flags }) => {
      writeFileSync(path.join(repo, 'main.go'), 'package main\n');
      const out = initInTerminal('--recommended', ...flags);

      expect(out).not.toContain(QUESTION);
      expect(installed()).toEqual(expect.arrayContaining(['devflow-plan', 'devflow-implement', 'devflow-code-review', 'devflow-go']));
      expect(installed()).not.toContain('devflow-python');
      expect(out).toContain('Language plugins: go.');
      expect(out).toContain('devflow init --advanced');
      for (const flag of flags) {
        expect(out).toContain(`${flag} was removed in 4.0.0 and has no effect. init goes on.`);
      }
    }, TEST_MS,
  );

  it('keeps the saved selection on a second run, and names a language that is not installed', () => {
    initInTerminal('--recommended', '--plugin=implement');
    const saved = installed();
    writeFileSync(path.join(repo, 'tool.py'), '\n');
    const out = initInTerminal('--recommended');

    expect(out).not.toContain(QUESTION);
    expect(installed().sort()).toEqual([...saved].sort());
    expect(out).toContain('devflow init --plugin=python');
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
