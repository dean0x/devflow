/**
 * Install, repair and uninstall through the built CLI, in a scratch home, on every system.
 *
 * This file is the install check of the Windows CI job, so it uses nothing that only macOS or Linux
 * has. `install-snapshot.test.ts` pins every installed byte on those two systems; this file asks the
 * questions that a user asks: does init work, does it work again, does it repair a broken install,
 * do the hooks start, and does uninstall remove everything.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { skillFolderName } from '../src/core/plugins.js';
import { managedCliArgs, ROOT, requireBuiltCli, sandboxEnv } from './helpers.js';
import { resolveScratchHome } from './fixtures/managed-settings-home.cjs';

requireBuiltCli();

const RUN_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 480_000;

let base = '';
let home = '';
let repo = '';

interface Run { readonly code: number | null; readonly out: string }

const childEnv = (): NodeJS.ProcessEnv => sandboxEnv(home);

function devflow(...args: string[]): Run {
  const run = spawnSync(process.execPath, managedCliArgs([join(ROOT, 'dist', 'cli.js'), ...args]), {
    cwd: repo, env: sandboxEnv(home), encoding: 'utf-8', input: '', timeout: RUN_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

function devflowOk(...args: string[]): string {
  const run = devflow(...args);
  expect(run.code, run.out).toBe(0);
  return run.out;
}

const list = (...parts: string[]): string[] => {
  const dir = join(home, ...parts);
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

interface Hook { readonly event: string; readonly command: string }

function installedHooks(): Hook[] {
  const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf-8')) as {
    hooks?: Record<string, { hooks: { command: string }[] }[]>;
  };
  return Object.entries(settings.hooks ?? {}).flatMap(([event, groups]) =>
    groups.flatMap(group => group.hooks.map(hook => ({ event, command: hook.command }))));
}

/** Start each hook as Claude Code does. No hook may fail, print an error or say that the project is paused. */
function runHooks(hooks: readonly Hook[]): void {
  for (const { event, command } of hooks) {
    const input = JSON.stringify({
      session_id: 'round-trip', hook_event_name: event, cwd: repo, source: 'startup', prompt: 'hello', transcript_path: join(base, 'none.jsonl'),
    });
    const run = spawnSync('bash', ['-c', command], { cwd: repo, env: childEnv(), encoding: 'utf-8', input, timeout: RUN_TIMEOUT_MS });
    expect(run.status, `${event}: ${command}\n${run.stderr}`).toBe(0);
    expect(run.stderr, `${event}: ${command}`).toBe('');
    expect(run.stdout, event).not.toContain('is paused for this project');
  }
}

/** What devflow owns in the two home folders after an uninstall. Empty folders do not count. */
const leftovers = (): string[] => [
  ...list('.claude', 'skills'), ...list('.claude', 'commands'), ...list('.claude', 'agents'), ...list('.claude', 'rules'),
  ...list('.devflow').filter(name => name === 'scripts' || name === 'manifest.json' || name === 'migrations.json'),
];

beforeEach(() => {
  // A home folder on Windows often has a space. On macOS and Linux the hook commands do not quote their path.
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'devflow-round-trip-')));
  home = join(base, process.platform === 'win32' ? 'home dir' : 'home');
  repo = join(base, 'repo');
  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(repo);
  for (const args of [['init', '-q', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']]) {
    const run = spawnSync('git', args, { cwd: repo, env: childEnv(), encoding: 'utf-8' });
    expect(run.status, run.stderr).toBe(0);
  }
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

it('accepts a scratch home after Windows path expansion', () => {
  const accountHome = String.raw`C:\Users\Runner Name`;
  const temp = String.raw`C:\Users\RUNNER~1\AppData\Local\Temp`;
  const expanded = String.raw`c:\users\runner name\appdata\local\temp`;
  const home = `${accountHome}\\AppData\\Local\\Temp\\scratch`;
  const shortHome = `${temp}\\scratch`;
  const aliases = new Map([[temp, expanded], [shortHome, home]]);
  const resolve = (value: string) => aliases.get(value) ?? value;
  const options = { home, userProfile: shortHome, systemHome: shortHome, temp, accountHome, platform: 'win32' };

  expect(resolveScratchHome(options, resolve)).toEqual({ home });
  expect(resolveScratchHome({ ...options, systemHome: temp }, resolve)).toEqual({ error: 'requires HOME to match the system home' });
  const outside = `${expanded}-other\\scratch`;
  expect(resolveScratchHome({ ...options, home: outside, systemHome: outside, userProfile: outside }, resolve))
    .toEqual({ error: 'requires HOME below the temp folder' });
});

describe('install, second install and uninstall', () => {
  it('installs, starts its hooks, installs again with no change, and removes everything', () => {
    devflowOk('init', '--recommended');

    const skills = list('.claude', 'skills');
    expect(skills).toContain(skillFolderName('git'));
    expect(readFileSync(join(home, '.claude', 'skills', skillFolderName('git'), 'SKILL.md'), 'utf-8')).toMatch(/^name: (devflow:)?git\r?$/m);
    expect(list('.claude', 'commands', 'devflow')).toContain('implement.md');
    expect(list('.claude', 'agents', 'devflow')).toContain('git.md');

    const hooks = installedHooks();
    expect(hooks.length).toBeGreaterThan(0);
    runHooks(hooks);

    const settings = readFileSync(join(home, '.claude', 'settings.json'), 'utf-8');
    devflowOk('init', '--recommended');
    expect(list('.claude', 'skills')).toEqual(skills);
    expect(readFileSync(join(home, '.claude', 'settings.json'), 'utf-8')).toBe(settings);

    devflowOk('uninstall', '--yes');
    expect(leftovers()).toEqual([]);
    expect(installedHooks()).toEqual([]);
  }, TEST_TIMEOUT_MS);
});

describe('files with a shipped name', () => {
  it('copies an own skill file when there is no install record', () => {
    const parts = ['skills', skillFolderName('git'), 'SKILL.md'];
    const folder = join(home, '.claude', ...parts.slice(0, -1));
    const original = join(home, '.claude', ...parts);
    const own = 'My notes under a Devflow file name.\n';
    mkdirSync(folder, { recursive: true });
    writeFileSync(original, own);

    const out = devflowOk('init', '--recommended');

    const runs = list('.devflow', 'install-backups');
    expect(runs).toHaveLength(1);
    const run = join(home, '.devflow', 'install-backups', runs[0]);
    const copy = join(run, 'copies', ...parts);
    expect(out).toContain('Devflow copied 1 file with content that differs from this version.');
    expect(out).toContain(`Copy of ${original}: ${copy}`);
    expect(out).toContain(`Backup folder: ${run}`);
    expect(readFileSync(copy, 'utf-8')).toBe(own);
    expect(readFileSync(original, 'utf-8')).not.toBe(own);
  }, TEST_TIMEOUT_MS);

  it('replaces an edited file without a copy when there is an install record', () => {
    devflowOk('init', '--recommended');
    const original = join(home, '.claude', 'commands', 'devflow', 'implement.md');
    const shipped = readFileSync(original, 'utf-8');
    writeFileSync(original, 'My edit.\n');

    const out = devflowOk('init', '--recommended');

    expect(readFileSync(original, 'utf-8')).toBe(shipped);
    expect(list('.devflow', 'install-backups')).toEqual([]);
    expect(out).not.toContain('Backup folder:');
  }, TEST_TIMEOUT_MS);
});

describe('skill shadows', () => {
  it.each(['Rust', 'rust.'])('unshadow refuses %j and removes only the exact name', name => {
    const shadows = join(home, '.devflow', 'skills');
    for (const skill of ['rust', 'testing']) {
      mkdirSync(join(shadows, skill), { recursive: true });
      writeFileSync(join(shadows, skill, 'SKILL.md'), skill);
    }

    const run = devflow('skills', 'unshadow', name);

    expect(run.code, run.out).toBe(1);
    expect(run.out).toContain(`No skill shadow named "${name}".`);
    expect(readFileSync(join(shadows, 'rust', 'SKILL.md'), 'utf-8')).toBe('rust');
    expect(readFileSync(join(shadows, 'testing', 'SKILL.md'), 'utf-8')).toBe('testing');

    devflowOk('skills', 'unshadow', 'rust');

    expect(readdirSync(shadows)).toEqual(['testing']);
    expect(readFileSync(join(shadows, 'testing', 'SKILL.md'), 'utf-8')).toBe('testing');
  }, TEST_TIMEOUT_MS);
});

describe('curation after an install', () => {
  it('stores a prompt, and installs its agent with the folder names of this system', () => {
    devflowOk('init', '--recommended');
    const git = ['.claude', 'agents', 'devflow', 'git.md'];
    const before = readFileSync(join(home, ...git), 'utf-8');
    devflowOk('curation', '--enable');
    for (const agent of list('.claude', 'agents', 'devflow')) {
      const text = readFileSync(join(home, '.claude', 'agents', 'devflow', agent), 'utf-8');
      if (process.platform === 'win32') expect(text, agent).not.toContain('skills/devflow:');
    }

    runHooks(installedHooks().filter(hook => hook.event !== 'SessionStart'));
    const rows = readFileSync(join(repo, '.devflow', 'curation', '.pending-turns.jsonl'), 'utf-8').trimEnd().split('\n');
    expect(rows.map(row => (JSON.parse(row) as { content: string }).content)).toContain('hello');
    runHooks(installedHooks());

    // A repository can turn the feature off for itself.
    const queue = join(repo, '.devflow', 'curation', '.pending-turns.jsonl');
    rmSync(queue, { force: true });
    writeFileSync(join(repo, '.devflow', 'config.json'), '{"features":{"curation":false}}\n');
    runHooks(installedHooks());
    expect(existsSync(queue)).toBe(false);

    devflowOk('curation', '--disable');
    expect(readFileSync(join(home, ...git), 'utf-8')).toBe(before);
  }, TEST_TIMEOUT_MS);
});

describe('an install that stopped in the middle', () => {
  /** The three paths that the init of 3.38.0 and 3.39.0 left on Windows before it stopped. */
  function leaveBrokenInstall(): void {
    for (const kind of ['commands', 'agents']) {
      mkdirSync(join(home, '.claude', kind, 'devflow'), { recursive: true });
      writeFileSync(join(home, '.claude', kind, 'devflow', kind === 'commands' ? 'plan.md' : 'git.md'), '---\ndescription: x\n---\n');
    }
    mkdirSync(join(home, '.devflow'), { recursive: true });
    writeFileSync(join(home, '.devflow', 'migrations.json'), '{"applied":[]}\n');
  }

  it('is removed by uninstall', () => {
    leaveBrokenInstall();
    devflowOk('uninstall', '--yes');
    expect(leftovers()).toEqual([]);
  }, TEST_TIMEOUT_MS);

  it('says what to do next, and a second init repairs it', () => {
    leaveBrokenInstall();
    const blocker = join(home, '.devflow', 'scripts');
    writeFileSync(blocker, 'a file where the scripts folder must be');

    const failed = devflow('init', '--recommended');
    expect(failed.code, failed.out).toBe(1);
    expect(failed.out).toContain('The install is not complete.');
    expect(failed.out).toContain('npx devflow-kit init');
    expect(failed.out).toContain('npx devflow-kit uninstall');

    rmSync(blocker);
    devflowOk('init', '--recommended');
    expect(list('.claude', 'skills')).toContain(skillFolderName('git'));
    expect(list('.devflow')).toContain('manifest.json');
  }, TEST_TIMEOUT_MS);
});

describe.runIf(process.platform === 'win32')('limits on Windows', () => {
  it('init leaves each part off that does not work there, also when a flag asks for it', () => {
    const out = devflowOk('init', '--recommended', '--memory', '--knowledge', '--proxy', '--archive');
    expect(out).toContain('External model routing does not work on Windows.');
    expect(out).toContain('Working memory does not work on Windows.');
    expect(out).toContain('Unified long-term memory: off. It needs macOS or Linux.');
    expect(out).not.toContain('Safe-delete installed');
    expect(existsSync(join(home, 'Documents'))).toBe(false);
    const { features } = JSON.parse(readFileSync(join(home, '.devflow', 'manifest.json'), 'utf-8')) as { features: Record<string, unknown> };
    expect(features).toMatchObject({ memory: false, knowledge: false, proxy: false });
    expect(existsSync(join(home, '.devflow', 'archive', 'consent.json'))).toBe(false);

    for (const [args, line] of [
      [['proxy', '--enable'], 'External model routing does not work on Windows.'],
      [['memory', '--enable'], 'Working memory does not work on Windows.'],
      [['knowledge', '--enable'], 'The update of feature knowledge does not work on Windows.'],
      [['archive', '--enable'], 'Unified long-term memory needs macOS or Linux.'],
    ] as const) {
      const run = devflow(...args);
      expect(run.code, run.out).toBe(1);
      expect(run.out).toContain(line);
    }
    expect(devflow('safe-delete', '--status').out).toContain('On Windows, safe-delete works only in your own PowerShell 7 terminal.');
    expect(devflow('archive', '--status').out).toContain('Unified long-term memory needs macOS or Linux.');
    expect(devflow('knowledge', '--status').out).toContain('The update of feature knowledge does not work on Windows.');
  }, TEST_TIMEOUT_MS);
});
