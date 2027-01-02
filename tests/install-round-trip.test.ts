/**
 * Install, repair and uninstall through the built CLI, in a scratch home, on every system.
 *
 * This file is the install check of the Windows CI job, so it uses nothing that only macOS or Linux
 * has. `install-snapshot.test.ts` pins every installed byte on those two systems; this file asks the
 * questions that a user asks: does init work, does it work again, does it repair a broken install,
 * do the hooks start, and does uninstall leave the user's files in place.
 */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, relative, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { skillFolderName } from '../src/core/plugins.js';
import { charterInventory, CHARTER_RELPATH, renderCharter } from '../src/targets/claude-code/charter-render.js';
import { installedPromptText } from '../src/targets/claude-code/prompt-text.js';
import { managedCliArgs, ROOT, requireBuiltCli, sandboxEnv } from './helpers.js';
import { resolveScratchHome } from './fixtures/managed-settings-home.cjs';

requireBuiltCli();

const RUN_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 120_000;

let base = '';
let home = '';
let repo = '';

interface Run { readonly code: number | null; readonly out: string }

const childEnv = (): NodeJS.ProcessEnv => sandboxEnv(home);

function runDevflow(args: string[], preload?: string, options?: {
  readonly claudeDir?: string;
  readonly gitSearch?: { readonly path: string; readonly bash?: string };
  readonly temp?: { readonly folder: string; readonly tmpdir: string };
}): Run {
  const beforeCli = preload === undefined ? [] : ['--require', preload];
  const run = spawnSync(process.execPath, managedCliArgs([...beforeCli, join(ROOT, 'dist', 'cli.js'), ...args]), {
    cwd: repo, encoding: 'utf-8', input: '', timeout: RUN_TIMEOUT_MS,
    env: sandboxEnv(home, {
      ...(options?.claudeDir === undefined ? {} : { CLAUDE_CONFIG_DIR: options.claudeDir }),
      ...(options?.gitSearch === undefined ? {} : {
        PATH: options.gitSearch.path, PROGRAMFILES: base, 'PROGRAMFILES(X86)': base, PROGRAMW6432: base,
        CLAUDE_CODE_GIT_BASH_PATH: options.gitSearch.bash ?? '',
      }),
      ...(options?.temp === undefined ? {} : {
        TEMP: options.temp.folder, TMP: options.temp.folder, TMPDIR: options.temp.tmpdir,
      }),
    }),
  });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

const devflow = (...args: string[]): Run => runDevflow(args);

function devflowOk(...args: string[]): string {
  const run = devflow(...args);
  expect(run.code, run.out).toBe(0);
  return run.out;
}

const list = (...parts: string[]): string[] => {
  const dir = join(home, ...parts);
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

function tree(root: string): Map<string, string> {
  return new Map(readdirSync(root, { recursive: true, withFileTypes: true }).map(entry => {
    const file = join(entry.parentPath, entry.name);
    const kind = entry.isDirectory() ? 'dir' : entry.isSymbolicLink() ? `link:${readlinkSync(file)}`
      : `file:${readFileSync(file).toString('base64')}`;
    return [file, kind];
  }));
}

interface Hook { readonly event: string; readonly command: string }

function installedHooks(): Hook[] {
  const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf-8')) as {
    hooks?: Record<string, { hooks: { command: string }[] }[]>;
  };
  return Object.entries(settings.hooks ?? {}).flatMap(([event, groups]) =>
    groups.flatMap(group => group.hooks.map(hook => ({ event, command: hook.command }))));
}

function runBash(command: string, cwd: string, input = '') {
  const script = join(base, 'round-trip.sh');
  writeFileSync(script, `${command}\n`);
  return spawnSync('bash', [script], {
    cwd, env: { ...childEnv(), HOME: home.replaceAll(sep, '/') }, encoding: 'utf-8', input,
    timeout: RUN_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
}

/** Start a hook as Claude Code does. */
function runHook({ event, command }: Hook, cwd = repo): string {
  const input = JSON.stringify({
    session_id: 'round-trip', hook_event_name: event, cwd, source: 'startup', prompt: 'hello', transcript_path: join(base, 'none.jsonl'),
  });
  const run = runBash(command, cwd, input);
  expect(run.status, `${event}: ${command}\n${run.stderr}`).toBe(0);
  expect(run.stderr, `${event}: ${command}`).toBe('');
  expect(run.stdout, event).not.toContain('is paused for this project');
  return run.stdout;
}

function runHooks(hooks: readonly Hook[]): void {
  for (const hook of hooks) runHook(hook);
}

/** What devflow owns in the two home folders after an uninstall. Empty folders do not count. */
const leftovers = (): string[] => [
  ...list('.claude', 'skills'), ...list('.claude', 'commands'), ...list('.claude', 'agents'), ...list('.claude', 'rules'),
  ...list('.devflow').filter(name => name === 'scripts' || name === 'manifest.json' || name === 'migrations.json'),
];

beforeEach(() => {
  // On macOS and Linux the installed hook commands do not quote the home path.
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'devflow-round-trip-')));
  home = join(base, process.platform === 'win32' ? 'First Last José' : 'home');
  repo = join(base, 'repo');
  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(repo);
  console.log(`Round-trip HOME: ${childEnv().HOME}`);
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

describe('settings that cannot be read or parsed', () => {
  const commands: readonly string[][] = [
    ['init', '--recommended'], ['init', '--hud-only'],
    ['uninstall', '--yes', '--scope', 'user'], ['uninstall', '--scope', 'user', '--plugin', 'devflow-implement'],
    ['uninstall', '--yes', '--scope', 'local'],
    ['hud', '--enable'], ['hud', '--disable'], ['ambient', '--enable'], ['ambient', '--disable'],
    ['debug', '--enable'], ['debug', '--disable'], ['memory', '--enable'], ['memory', '--disable'],
    ['flags', '--enable', 'code-mode'], ['proxy', '--disable'],
    // Windows stops at the platform limit before it reads settings for proxy enable.
    ...(process.platform === 'win32' ? [] : [['proxy', '--enable']]),
    ['security', '--enable', '--user'], ['security', '--disable'],
  ];

  it.each(commands.flatMap(args => [true, false].map(unreadable => ({ label: args.join(' '), args, unreadable }))))(
    '$label leaves the files alone (unreadable: $unreadable)', ({ args, unreadable }) => {
      const claude = join(args.includes('local') ? repo : home, '.claude');
      mkdirSync(claude, { recursive: true });
      const settings = join(claude, 'settings.json');
      writeFileSync(settings, unreadable ? '{"userValue":true}' : '{"userValue":');
      let preload: string | undefined;
      const nativeMode = unreadable && process.platform !== 'win32' && process.getuid?.() !== 0;
      if (unreadable && !nativeMode) {
        preload = join(base, 'settings-read.cjs');
        writeFileSync(preload, `const { promises: fs } = require('node:fs');
for (const name of ['open', 'readFile']) {
  const prior = fs[name];
  fs[name] = async (file, ...args) => {
    if (file === ${JSON.stringify(settings)}) throw Object.assign(new Error('Cannot read file'), { code: 'EACCES' });
    return prior(file, ...args);
  };
}`);
      }
      const before = tree(base);
      if (nativeMode) chmodSync(settings, 0);
      let run: Run;
      try {
        run = runDevflow(args, preload);
      } finally {
        if (nativeMode) chmodSync(settings, 0o600);
      }
      expect(run.code, run.out).toBe(1);
      expect(tree(base)).toEqual(before);
      expect(run.out).toContain(unreadable ? `Cannot read ${settings}: EACCES` : `${settings} is not valid JSON.`);
      expect(run.out).toContain(unreadable
        ? 'Make sure the file can be read, then run the command again.'
        : 'Correct the file, then run the command again.');
      expect(run.out).toContain('No change was made.');
      expect(run.out).not.toContain('userValue');
    }, TEST_TIMEOUT_MS,
  );

  const uninstallModes = [
    { mode: 'full', args: ['--yes'], readsSettings: true },
    { mode: 'ambient plugin', args: ['--plugin', 'ambient'], readsSettings: true },
    { mode: 'implement plugin', args: ['--plugin', 'implement'], readsSettings: false },
    { mode: 'full preview', args: ['--dry-run'], readsSettings: true },
    { mode: 'ambient preview', args: ['--dry-run', '--plugin', 'ambient'], readsSettings: true },
    { mode: 'implement preview', args: ['--dry-run', '--plugin', 'implement'], readsSettings: false },
  ];

  it.each(uninstallModes.flatMap(mode => [
    { ...mode, form: 'empty', content: '' }, { ...mode, form: 'white space', content: ' \t\r\n' },
  ]))('$mode uninstall leaves $form settings intact without a new backup', ({ args, readsSettings, content }) => {
    devflowOk('init', '--recommended', '--ambient', '--security', 'none');
    const settings = join(home, '.claude', 'settings.json');
    writeFileSync(settings, content);
    const preview = args.includes('--dry-run');
    const refuses = readsSettings || (!preview && content !== '');
    if (refuses) writeFileSync(join(home, '.claude', 'commands', 'devflow', 'implement.md'), 'Edited command\n');

    const run = devflow('uninstall', ...args);

    expect.soft(run.code, run.out).toBe(refuses ? 1 : 0);
    expect.soft(readFileSync(settings, 'utf8')).toBe(content);
    expect.soft(list('.devflow', 'install-backups')).toEqual([]);
    expect.soft(list('.devflow')).not.toContain('uninstall-copy');
    if (refuses) {
      const message = preview ? 'settings.json (user)' : `${settings} is not valid JSON. Correct the file, then run the command again. No change was made.`;
      expect.soft(run.out).toContain(message);
    }
  }, TEST_TIMEOUT_MS);

  it('reports invalid settings that arrive during proxy disable', () => {
    const settings = join(home, '.claude', 'settings.json');
    const holder = join(home, '.devflow', '.proxy-update.lock', 'holder');
    const preload = join(base, 'settings-change.cjs');
    const cut = '{"userValue":';
    writeFileSync(settings, '{}');
    writeFileSync(preload, `const fs = require('node:fs');
const open = fs.openSync;
fs.openSync = (file, flags, ...args) => {
  const fd = open(file, flags, ...args);
  if (file === ${JSON.stringify(holder)} && flags === 'wx') fs.writeFileSync(${JSON.stringify(settings)}, ${JSON.stringify(cut)});
  return fd;
};
require('node:module').syncBuiltinESMExports();`);

    const disable = runDevflow(['proxy', '--disable'], preload);
    expect(disable.code, disable.out).toBe(1);
    expect(disable.out).toContain(`${settings} is not valid JSON. Correct the file, then run the command again.`);
    expect(disable.out).not.toContain('No change was made.');
    expect(disable.out).not.toContain('userValue');
    expect(readFileSync(settings, 'utf8')).toBe(cut);
  }, TEST_TIMEOUT_MS);
});

describe('install, second install and uninstall', () => {
  it('claims the project queue through the installed hook under a folder with spaces and accents', () => {
    devflowOk('init', '--recommended', '--curation');
    const root = join(home, 'Project José');
    const cwd = join(root, 'sub');
    const queue = join(root, '.devflow', 'curation');
    mkdirSync(cwd, { recursive: true });
    const git = spawnSync('git', ['init', '-q'], { cwd: root, env: childEnv(), encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    expect(git.status, git.stderr).toBe(0);
    mkdirSync(queue, { recursive: true });
    const turn = '{"role":"user","content":"Use the same format","ts":1}\n';
    writeFileSync(join(queue, '.pending-turns.jsonl'), turn);

    const hook = installedHooks().find(({ event, command }) => event === 'SessionStart' && command.endsWith(' session-start-context'));
    if (!hook) throw new Error('The installed session-start hook is missing');
    const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, env: childEnv(), encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
    expect(top.status, top.stderr).toBe(0);
    const out = runHook(hook, `${top.stdout.trimEnd()}/sub`);
    const context: unknown = JSON.parse(out).hookSpecificOutput?.additionalContext;
    if (typeof context !== 'string') throw new Error('The installed hook returned no context');
    expect(context).toContain('--- CURATION MAINTENANCE ---');
    const command = /Project root: ([^\r\n"]+)/.exec(context)?.[1];
    expect(command).toBe('$(node ~/.devflow/scripts/resolve-root.cjs --ledger || echo /dev/null)');

    const claim = runBash(`cd "${command}" && node "$HOME/.devflow/scripts/hooks/json-helper.cjs" claim-queue`, cwd);
    expect(claim.status, claim.stderr).toBe(0);
    expect(claim.stdout).toMatch(/^claimed [0-9a-f]{16}\r?\n$/);
    expect(readFileSync(join(queue, '.pending-turns.processing'), 'utf8')).toBe(turn);
    expect(readFileSync(join(home, '.claude', 'agents', 'devflow', 'curate.md'), 'utf8'))
      .toContain('If the prompt gives the root as a command, follow its root instruction over any path instruction here.');
  }, TEST_TIMEOUT_MS);

  it('keeps a user file nine levels below the hooks folder', () => {
    const folder = join(home, '.devflow', 'scripts', 'hooks', ...Array<string>(9).fill('user'));
    mkdirSync(folder, { recursive: true });
    const file = join(folder, 'notes.txt');
    writeFileSync(file, 'Keep this file.');

    expect(devflowOk('init', '--recommended')).toContain('Ready!');
    expect(readFileSync(file, 'utf-8')).toBe('Keep this file.');
  }, TEST_TIMEOUT_MS);

  it('installs, starts its hooks, and saves only generated files on uninstall', () => {
    devflowOk('init', '--recommended');

    const skills = list('.claude', 'skills');
    const gitFolder = process.platform === 'win32' ? 'devflow.git' : 'devflow:git';
    expect(skills).toContain(gitFolder);
    const skill = readFileSync(join(home, '.claude', 'skills', gitFolder, 'SKILL.md'), 'utf-8');
    expect(skill).toMatch(process.platform === 'win32' ? /^---\r?\nname: devflow:git\r?\n/ : /^name: (devflow:)?git\r?$/m);
    expect(list('.claude', 'commands', 'devflow')).toContain('implement.md');
    expect(list('.claude', 'agents', 'devflow')).toContain('git.md');

    const hooks = installedHooks();
    expect(hooks.length).toBeGreaterThan(0);
    runHooks(hooks);

    const settings = readFileSync(join(home, '.claude', 'settings.json'), 'utf-8');
    const { statusLine } = JSON.parse(settings) as { statusLine: { command: string } };
    const status = spawnSync('bash', ['-c', statusLine.command], {
      cwd: repo, env: childEnv(), encoding: 'utf8', input: JSON.stringify({ cwd: repo }), timeout: RUN_TIMEOUT_MS,
    });
    expect(status.status, status.stderr).toBe(0);
    const installed = tree(join(home, '.claude'));
    devflowOk('init', '--recommended');
    expect(tree(join(home, '.claude'))).toEqual(installed);

    const nativeWindows = process.platform === 'win32';
    const installedGit = join(home, '.claude', 'skills', gitFolder);
    const windowsGit = join(home, '.claude', 'skills', 'devflow.git');
    if (!nativeWindows) renameSync(installedGit, windowsGit);
    try {
      const shadow = runDevflow(['skills', 'shadow', 'git'], nativeWindows ? undefined : windowsPreload());
      expect(shadow.code, shadow.out).toBe(0);
      expect(shadow.out).toContain('Shadowed git');
      expect(shadow.out).not.toMatch(/inactive|not (active|installed)/i);
      devflowOk('skills', 'unshadow', 'git');
    } finally {
      if (!nativeWindows) renameSync(windowsGit, installedGit);
    }

    const generated = [
      join('agents', 'devflow', 'setup.md'),
      join('agents', 'devflow', 'track.md'),
      join('skills', skillFolderName('compliance'), 'SKILL.md'),
    ];
    const before = tree(join(home, '.claude'));
    devflowOk('uninstall', '--yes');
    expect(leftovers()).toEqual([]);
    expect(installedHooks()).toEqual([]);
    const [run, ...otherRuns] = list('.devflow', 'install-backups');
    expect(otherRuns).toEqual([]);
    const backup = join(home, '.devflow', 'install-backups', run);
    const copies = [...tree(backup)].filter(([, kind]) => kind.startsWith('file:'));
    expect(copies.map(([file, bytes]) => [relative(backup, file), bytes]).sort()).toEqual(generated.map(file =>
      [join('copies', file), before.get(join(home, '.claude', file))]).sort());
  }, TEST_TIMEOUT_MS);
});

function windowsPreload(source = ''): string {
  const preload = join(base, 'windows.cjs');
  writeFileSync(preload, `Object.defineProperty(process, 'platform', { value: 'win32' });\n${source}`);
  return preload;
}

function replaceUpdateHolderAfterSettings(settings: string) {
  const holder = join(home, '.devflow', '.proxy-update.lock', 'holder');
  const replacement = `${process.pid} ${'1'.repeat(32)}`;
  const preload = windowsPreload(`const fs = require('node:fs');
const rename = fs.promises.rename;
let replaced = false;
fs.promises.rename = async (from, to) => {
  await rename(from, to);
  if (!replaced && to === ${JSON.stringify(settings)} && fs.existsSync(${JSON.stringify(holder)})) {
    replaced = true;
    fs.writeFileSync(${JSON.stringify(holder)}, ${JSON.stringify(replacement)});
  }
};`);
  return { holder, replacement, preload };
}

function windowsLockFault(code: 'EPERM' | 'EBUSY', afterSettings = false): string {
  return windowsPreload(`const fs = require('node:fs');
const { join } = require('node:path');
const holder = join(process.env.HOME, '.devflow', '.proxy-update.lock', 'holder');
const settings = join(process.env.HOME, '.claude', 'settings.json');
const open = fs.openSync;
fs.openSync = (file, flags, ...args) => {
  if (file === holder && flags === 'wx' && (!${afterSettings} || fs.existsSync(settings))) {
    throw Object.assign(new Error('Could not open the holder'), { code: '${code}' });
  }
  return open(file, flags, ...args);
};
require('node:module').syncBuiltinESMExports();
`);
}

it.each([
  { mode: 'standard', args: ['--recommended'], code: 'EPERM' },
  { mode: 'HUD only', args: ['--hud-only'], code: 'EBUSY' },
] as const)('$mode init leaves a new install unchanged when Windows refuses the update lock', ({ args, code }) => {
  const preload = windowsLockFault(code);
  const before = tree(home);
  const run = runDevflow(['init', ...args], preload);
  expect(run.code, run.out).toBe(1);
  expect(run.out).toContain(`at "${join(home, '.devflow', '.proxy-update.lock', 'holder')}" (${code})`);
  expect(run.out).not.toContain('Waiting for a background check');
  expect(tree(home)).toEqual(before);
}, TEST_TIMEOUT_MS);

it.each(['EPERM', 'EBUSY'].flatMap(code => ['init', 'uninstall'].map(command => ({ code, command }))))(
  '$command stops before changes when Windows refuses to replace a lock holder ($code)', ({ code, command }) => {
    if (command === 'uninstall') devflowOk('init', '--recommended');
    const holder = join(home, '.devflow', '.proxy-update.lock', 'holder');
    mkdirSync(dirname(holder), { recursive: true, mode: 0o700 });
    writeFileSync(holder, `42 ${'0'.repeat(32)}`, { mode: 0o600 });
    const preload = windowsPreload(`const fs = require('node:fs');
const rename = fs.renameSync;
const kill = process.kill;
process.kill = (pid, ...args) => {
  if (pid === 42 && args[0] === 0) throw Object.assign(new Error('Process not found'), { code: 'ESRCH' });
  return kill(pid, ...args);
};
fs.renameSync = (from, to) => {
  if (to === ${JSON.stringify(holder)}) throw Object.assign(new Error('Cannot replace file'), { code: '${code}' });
  return rename(from, to);
};
require('node:module').syncBuiltinESMExports();`);
    const before = tree(base);

    const run = runDevflow(command === 'init' ? ['init', '--recommended'] : ['uninstall', '--yes', '--scope', 'user'], preload);

    expect(run.code, run.out).toBe(1);
    expect(run.out).toContain(`at "${holder}" (${code})`);
    expect(tree(base)).toEqual(before);
  }, TEST_TIMEOUT_MS,
);

it.each(['EPERM', 'EBUSY'])('init stops when Windows refuses to release its test lock (%s)', code => {
  const holder = join(home, '.devflow', '.proxy-update.lock', 'holder');
  const preload = windowsPreload(`const fs = require('node:fs');
const unlink = fs.unlinkSync;
fs.unlinkSync = file => {
  if (file === ${JSON.stringify(holder)}) throw Object.assign(new Error('Cannot remove file'), { code: '${code}' });
  return unlink(file);
};
require('node:module').syncBuiltinESMExports();`);

  const run = runDevflow(['init', '--hud-only'], preload);

  expect(run.code, run.out).toBe(1);
  expect(run.out).toContain(`at "${holder}" (${code})`);
  expect(list('.claude')).toEqual([]);
  expect(list('.devflow')).toEqual(['.proxy-update.lock']);
}, TEST_TIMEOUT_MS);

it('installs the HUD when Windows cannot verify the update lock', () => {
  const lock = join(home, '.devflow', '.proxy-update.lock');
  mkdirSync(dirname(lock));
  writeFileSync(lock, 'Not a lock directory\n');

  const run = runDevflow(['init', '--hud-only'], windowsPreload());

  expect(run.code, run.out).toBe(0);
  expect(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).toContain('statusLine');
  expect(readFileSync(lock, 'utf8')).toBe('Not a lock directory\n');
}, TEST_TIMEOUT_MS);

it('reports a partial install if Windows refuses the update lock after files change', () => {
  const run = runDevflow(['init', '--recommended'], windowsLockFault('EPERM', true));
  expect(run.code, run.out).toBe(1);
  expect(run.out).toContain(`at "${join(home, '.devflow', '.proxy-update.lock', 'holder')}" (EPERM)`);
  expect(run.out).toContain('Devflow installed files. Run `devflow init` again to finish.');
  expect(run.out).not.toContain('No change was made');
  devflowOk('init', '--recommended');
  expect(list('.devflow')).toContain('manifest.json');
}, TEST_TIMEOUT_MS);

it('repairs an init that loses the update lock after the settings change', () => {
  const settings = join(home, '.claude', 'settings.json');
  const { holder, replacement, preload } = replaceUpdateHolderAfterSettings(settings);
  const args = ['init', '--recommended', '--ambient', '--security', 'none'];
  const failed = runDevflow(args, preload);
  expect(failed.code, failed.out).toBe(1);
  expect(failed.out).toContain('in part');
  expect(failed.out).not.toContain('Ready!');
  expect(readFileSync(holder, 'utf8')).toBe(replacement);
  expect(readFileSync(settings, 'utf8')).toContain(' preamble');
  expect(list('.devflow')).not.toContain('manifest.json');

  rmSync(dirname(holder), { recursive: true });
  const repaired = runDevflow(args, windowsPreload());
  expect(repaired.code, repaired.out).toBe(0);
  expect(list('.devflow')).toContain('manifest.json');
}, TEST_TIMEOUT_MS);

describe('uninstall preview and removal', () => {
  it.runIf(process.platform === 'win32')('completes when the archive folder is empty', () => {
    devflowOk('init', '--recommended');
    mkdirSync(join(home, '.devflow', 'archive'), { recursive: true });

    devflowOk('uninstall', '--yes');

    expect(leftovers()).toEqual([]);
  }, TEST_TIMEOUT_MS);

  const edited = join('commands', 'devflow', 'implement.md');
  const ownSkill = join('skills', 'go', 'SKILL.md');
  const bareOld = join('skills', 'mine.old', 'SKILL.md');
  const prefixed = join('skills', skillFolderName('mine.old'), 'SKILL.md');
  const ownCommand = join('commands', 'devflow', 'mine.md');
  const own = [ownSkill, bareOld, prefixed, join('agents', 'devflow', 'mine.md'), ownCommand,
    join('rules', 'devflow', 'mine.md'), join('commands', 'devflow', 'notes.txt')];
  const old = [join('skills', 'python'), join('skills', 'devflow')];
  const installRecord = (version: string, ...plugins: string[]) => ({ version, plugins,
    features: { ambient: false, memory: true }, installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  });
  const put = (root: string, file: string, bytes: string | Buffer): void => {
    const dest = join(root, file);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, bytes);
  };

  it.each([
    { mode: 'full', args: [], code: 'EBUSY' },
    { mode: 'plugin', args: ['--plugin', 'implement'], code: 'EPERM' },
    { mode: 'local', args: ['--scope', 'local'], code: 'EBUSY' },
  ] as const)('$mode uninstall makes no copies or removals when Windows refuses the update lock', ({ args, code }) => {
    if (args.length === 0 || args[0] === '--plugin') devflowOk('init', '--recommended');
    put(repo, join('.devflow', 'manifest.json'), JSON.stringify(installRecord('2.0.0', 'devflow-implement')));
    put(repo, join('.devflow', 'scripts', 'hooks', 'run-hook'), '#!/bin/bash\n');
    put(repo, join('.claude', edited), 'Edited local command\n');
    const preload = windowsLockFault(code);
    const before = tree(base);
    const preview = runDevflow(['uninstall', '--dry-run', ...args], preload);
    expect(preview.code, preview.out).toBe(0);
    expect(tree(base)).toEqual(before);
    const run = runDevflow(['uninstall', '--yes', ...args], preload);
    expect(run.code, run.out).toBe(1);
    expect(run.out).toContain(`at "${join(home, '.devflow', '.proxy-update.lock', 'holder')}" (${code})`);
    expect(tree(base)).toEqual(before);
  }, TEST_TIMEOUT_MS);

  it.each([
    { mode: 'full', args: ['--scope', 'user'] },
    { mode: 'plugin', args: ['--scope', 'user', '--plugin', 'ambient'] },
    { mode: 'local', args: ['--scope', 'local'] },
  ])('$mode uninstall stops after a settings change if another run holds the update lock', ({ mode, args }) => {
    devflowOk('init', '--recommended', '--ambient', '--security', 'none');
    const root = mode === 'local' ? repo : home;
    const settings = join(root, '.claude', 'settings.json');
    if (mode === 'local') {
      put(repo, join('.devflow', 'manifest.json'), JSON.stringify(installRecord('3.39.0', 'devflow-ambient', 'devflow-implement')));
      put(repo, join('.claude', edited), readFileSync(join(home, '.claude', edited)));
      put(repo, join('.claude', 'settings.json'), readFileSync(join(home, '.claude', 'settings.json')));
    }
    const manifest = join(root, '.devflow', 'manifest.json');
    const before = readFileSync(manifest);
    const assets = tree(join(root, '.claude', 'commands'));
    expect(readFileSync(settings, 'utf8')).toContain(' preamble');
    const { holder, replacement, preload } = replaceUpdateHolderAfterSettings(settings);

    const failed = runDevflow(['uninstall', '--yes', ...args], preload);
    expect(failed.code, failed.out).toBe(1);
    expect(failed.out).toContain('in part');
    expect(failed.out).not.toContain('No change was made.');
    expect(readFileSync(holder, 'utf8')).toBe(replacement);
    expect(readFileSync(settings, 'utf8')).not.toContain(' preamble');
    expect(readFileSync(manifest)).toEqual(before);
    expect(tree(join(root, '.claude', 'commands'))).toEqual(assets);

    rmSync(dirname(holder), { recursive: true });
    const retried = runDevflow(['uninstall', '--yes', ...args], windowsPreload());
    expect(retried.code, retried.out).toBe(0);
    if (mode === 'plugin') expect(JSON.parse(readFileSync(manifest, 'utf8')).plugins).not.toContain('devflow-ambient');
    else expect(existsSync(manifest)).toBe(false);
  }, TEST_TIMEOUT_MS);

  it.each(['scripts', 'manifest.json', 'logs'])('reports a partial uninstall when Windows keeps %s', file => {
    devflowOk('init', '--recommended');
    put(home, join('.devflow', 'logs', 'sample.log'), 'example');
    const kept = join(home, '.devflow', file);
    const preload = windowsPreload(`const fs = require('node:fs/promises');
const rm = fs.rm;
fs.rm = async (path, options) => {
  if (path === ${JSON.stringify(kept)}) throw Object.assign(new Error('Busy'), { code: 'EBUSY' });
  return rm(path, options);
};`);
    const args = ['uninstall', '--yes', '--scope', 'user'];
    const run = runDevflow(args, preload);
    expect(run.code, run.out).toBe(1);
    expect(run.out).toContain(kept);
    expect(run.out).toContain('Devflow uninstall did not complete.');
    expect(run.out).not.toContain('No change was made');
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(join(home, '.claude', edited))).toBe(false);
    const retry = run.out.match(/To finish, run: npx devflow-kit (uninstall --scope user)/)?.[1];
    expect(retry).toBeDefined();
    devflowOk(...(retry ?? '').split(' '), '--yes');
    expect(existsSync(kept)).toBe(false);
  }, TEST_TIMEOUT_MS);

  it('removes a plugin when Windows cannot verify the update lock', () => {
    devflowOk('init', '--plugin', 'implement', '--recommended');
    const lock = join(home, '.devflow', '.proxy-update.lock');
    writeFileSync(lock, 'Not a lock directory\n');

    const run = runDevflow(['uninstall', '--yes', '--plugin', 'implement'], windowsPreload());

    expect(run.code, run.out).toBe(0);
    expect(existsSync(join(home, '.claude', edited))).toBe(false);
    expect(readFileSync(lock, 'utf8')).toBe('Not a lock directory\n');
  }, TEST_TIMEOUT_MS);

  it.runIf(process.platform === 'win32')('defers for a live update and finishes when the holder has exited', () => {
    devflowOk('init', '--recommended');
    const holder = join(home, '.devflow', '.proxy-update.lock', 'holder');
    const token = '0'.repeat(32);
    put(home, relative(home, holder), `${process.pid} ${token}`);
    const busy = devflow('uninstall', '--scope', 'user', '--yes');
    expect(busy.code, busy.out).toBe(1);
    expect(busy.out).toContain('A routing check is still running');
    expect(readFileSync(holder, 'utf-8')).toBe(`${process.pid} ${token}`);

    const child = spawnSync(process.execPath, ['--version'], { cwd: repo, env: childEnv(), timeout: RUN_TIMEOUT_MS });
    expect(child.status).toBe(0);
    writeFileSync(holder, `${child.pid} ${token}`);
    devflowOk('uninstall', '--scope', 'user', '--yes');
    expect(existsSync(holder)).toBe(false);
  }, TEST_TIMEOUT_MS);

  it.each([
    { mode: 'full', args: [], removeHome: true, removeRepo: true },
    { mode: 'plugin', args: ['--scope', 'user', '--plugin', 'implement'], removeHome: true, removeRepo: false },
    { mode: 'local', args: ['--scope', 'local'], removeHome: false, removeRepo: true },
  ])('$mode preview changes no bytes and names the assets the removal acts on', ({ mode, args, removeHome, removeRepo }) => {
    devflowOk('init', '--recommended');
    put(home, join('.claude', 'settings.json'), '{}\n');
    put(repo, join('.devflow', 'manifest.json'), JSON.stringify(installRecord('2.0.0', 'devflow-implement')));
    put(repo, join('.devflow', 'scripts', 'hooks', 'run-hook'), '#!/bin/bash\n');
    const qa = join('skills', skillFolderName('qa'), 'SKILL.md');
    const note = join(dirname(qa), 'note.txt');
    const noteBytes = Buffer.from('My QA note\r\n');
    put(join(repo, '.claude'), qa, readFileSync(join(home, '.claude', qa)));
    const released = readFileSync(join(ROOT, 'tests', 'fixtures', 'released-legacy-skills', 'python.SKILL.md'));
    for (const root of [home, repo]) {
      const claude = join(root, '.claude');
      for (const file of own) put(claude, file, `Own file in ${root}: ${file}\n`);
      if (mode !== 'plugin') put(claude, note, noteBytes);
      put(claude, edited, `Edited command in ${root}\n`);
      put(claude, join(old[0], 'SKILL.md'), released);
      for (const folder of old) put(claude, join(folder, 'nested', 'note.txt'), `Old note in ${root}: ${folder}\n`);
    }
    const before = tree(base);
    const preview = devflowOk('uninstall', '--dry-run', ...args);
    const previewRows = preview.split(/\r?\n/).map(line => line.trimEnd());
    expect(tree(base)).toEqual(before);

    const removed = devflowOk('uninstall', '--yes', '--keep-docs', ...args);
    const expected = new Map(before);
    const willRemove = (file: string) => previewRows.some(line => line.endsWith(file) || line.includes(`${file} (a copy goes to `));
    const runs = removed.split(/\r?\n/).flatMap(line => /Files saved in (.+):\s*$/.exec(line)?.[1] ?? []);
    const add = (file: string, bytes: string) => {
      expected.set(file, bytes);
      const parts = relative(base, file).split(sep);
      for (let n = 1; n < parts.length; n++) expected.set(join(base, ...parts.slice(0, n)), 'dir');
    };
    const under = (file: string, dir: string) => file === dir || file.startsWith(dir + sep);
    let nextRun = 0;
    for (const [root, selected] of [[home, removeHome], [repo, removeRepo]] as const) {
      if (!selected) continue;
      const claude = join(root, '.claude');
      if (mode !== 'plugin') expect([existsSync(join(claude, qa)), existsSync(join(claude, note)) && readFileSync(join(claude, note))])
        .toEqual([false, noteBytes]);
      const run = runs[nextRun++] ?? '';
      expect(dirname(run)).toBe(join(home, '.devflow', 'install-backups'));
      for (const file of own) {
        if (mode === 'plugin' && (file === ownSkill || file === bareOld)) continue;
        const original = join(claude, file);
        const named = file.endsWith('SKILL.md') ? dirname(original) : original;
        for (const out of [preview, removed]) expect(out).toContain(`${named} (kept:`);
      }
      expect(removed).toContain(join(claude, edited));
      expect(preview).toContain(`${join(claude, edited)} (a copy goes to `);
      const moves = mode === 'plugin' ? [] : old.map(folder => join(claude, folder));
      for (const file of moves) {
        expect(preview).toContain(`${file} (moves to `);
        expect(removed).toContain(file);
      }
      const drops = [...before.keys()].filter(file => (under(file, claude) || under(file, join(root, '.devflow'))) && willRemove(file));
      for (const [file, bytes] of before) {
        if ([...moves, ...drops].some(dir => under(file, dir))) expected.delete(file);
        if (moves.some(dir => under(file, dir))) add(join(run, relative(claude, file)), bytes);
        if (previewRows.some(line => line.includes(`${file} (a copy goes to `)) && under(file, claude)) {
          add(join(run, 'copies', relative(claude, file)), bytes);
        }
      }
    }
    const manifest = join(home, '.devflow', 'manifest.json');
    const settings = join(home, '.claude', 'settings.json');
    if (mode === 'full') {
      for (const file of [manifest, settings]) add(join(home, '.devflow', 'uninstall-copy', relative(dirname(file), file)), before.get(file) ?? 'missing');
    } else if (mode === 'plugin') {
      const previous = JSON.parse(Buffer.from((before.get(manifest) ?? '').slice(5), 'base64').toString('utf8')) as { plugins: string[]; updatedAt: string };
      const { updatedAt } = JSON.parse(readFileSync(manifest, 'utf8')) as { updatedAt: string };
      expect(new Date(updatedAt).toISOString()).toBe(updatedAt);
      const plugins = previous.plugins.filter(name => name !== 'devflow-implement');
      const text = JSON.stringify({ ...previous, plugins, updatedAt }, null, 2) + '\n';
      expected.set(manifest, `file:${Buffer.from(text).toString('base64')}`);
      const { commands, agents } = charterInventory(plugins);
      const rendered = renderCharter(readFileSync(join(ROOT, 'src', 'assets', 'scripts', CHARTER_RELPATH), 'utf8'), commands, agents);
      if (!rendered.ok) throw new Error('Cannot render the expected charter');
      const charter = join(home, '.devflow', 'scripts', CHARTER_RELPATH);
      expected.set(charter, `file:${Buffer.from(installedPromptText(charter, rendered.content)).toString('base64')}`);
    }
    const actual = tree(base);
    expect([...new Set([...expected.keys(), ...actual.keys()])].filter(file => actual.get(file) !== expected.get(file))).toEqual([]);
  }, TEST_TIMEOUT_MS);

  it.each(['user', 'local'] as const)('does not detect the %s scope after uninstall keeps personal files', scope => {
    const root = scope === 'local' ? repo : home;
    const claude = join(root, '.claude');
    const flags = ['--yes', '--keep-docs'];
    put(claude, edited, 'a Devflow command');
    for (const file of [ownCommand, prefixed]) put(claude, file, 'personal');
    devflowOk('uninstall', ...flags);
    expect(existsSync(join(claude, edited))).toBe(false);
    for (const file of [ownCommand, prefixed]) expect(readFileSync(join(claude, file), 'utf8')).toBe('personal');
    if (scope === 'local') {
      put(repo, join('.devflow', 'scripts', 'personal'), 'my tool');
      put(claude, 'settings.json', '{"viewMode":"verbose"}\n');
    }
    const before = tree(base);
    const again = devflow('uninstall', ...flags);
    expect(again.code, again.out).toBe(1);
    expect(again.out).toContain('No Devflow installation found');
    expect(tree(base)).toEqual(before);
    if (scope === 'local') {
      const project = tree(repo);
      put(join(home, '.claude'), edited, 'a machine-wide Devflow command');
      devflowOk('uninstall', ...flags);
      expect(existsSync(join(home, '.claude', edited))).toBe(false);
      expect(tree(repo)).toEqual(project);
    }
  }, TEST_TIMEOUT_MS);

  it.each([
    { scope: 'user', mode: 'plugin', onlyRecord: false },
    { scope: 'local', mode: 'full', onlyRecord: false },
    { scope: 'user', mode: 'full', onlyRecord: true },
    { scope: 'local', mode: 'full', onlyRecord: true },
    ...(process.platform === 'win32' ? [] : [{ scope: 'user', mode: 'full', onlyRecord: true, linked: true }]),
  ].map(row => ({ linked: false, ...row })))('finishes a stopped $scope $mode uninstall (only record: $onlyRecord; link: $linked)', ({ scope, mode, onlyRecord, linked }) => {
    const root = scope === 'local' ? repo : home;
    const claude = join(root, '.claude');
    const file = join('commands', 'devflow', 'bug-analysis.md');
    const files = onlyRecord ? [file] : [file, join('agents', 'devflow', 'synthesize.md')];
    const manifest = join('.devflow', 'manifest.json');
    const record = installRecord('3.39.0', 'devflow-bug-analysis');
    const targetRecord = linked ? join('.devflow', 'saved.json') : manifest;
    put(root, targetRecord, JSON.stringify(record));
    if (linked) symlinkSync(join(root, targetRecord), join(root, manifest), 'file');
    put(claude, ownCommand, 'my file');
    for (const file of files) put(claude, file, `edit: ${file}`);

    const preload = join(base, 'stop-after-removal.cjs');
    const target = join(claude, file);
    writeFileSync(preload, `const fs = require('node:fs').promises;
const remove = fs.unlink;
fs.unlink = async file => {
  await remove(file);
  if (file === ${JSON.stringify(target)}) process.exit(42);
};
`);
    const flags = ['--yes', '--keep-docs'];
    const args = ['uninstall', '--scope', scope];
    if (mode === 'plugin') args.push('--plugin', 'bug-analysis');
    const first = runDevflow([...args, ...flags], preload);
    expect(first.code, first.out).toBe(42);
    expect(existsSync(join(claude, file))).toBe(false);
    for (const pending of files.slice(1)) expect(readFileSync(join(claude, pending), 'utf8')).toBe(`edit: ${pending}`);
    expect(readFileSync(join(root, manifest), 'utf8')).toBe(JSON.stringify(record));
    const backup = join(home, '.devflow', 'install-backups');
    const [run, ...others] = readdirSync(backup);
    expect(others).toEqual([]);

    if (onlyRecord) {
      const auto = devflow('uninstall', ...flags);
      expect(auto.code, auto.out).toBe(1);
      const command = /npx devflow-kit (uninstall --scope (?:user|local))/.exec(auto.out)?.[1];
      expect(command, auto.out).toBe(args.join(' '));
      expect(devflowOk(...(command ?? '').split(' '), ...flags)).toContain(join(claude, ownCommand));
    } else devflowOk(...args, ...flags);
    expect(readFileSync(join(claude, ownCommand), 'utf8')).toBe('my file');
    for (const file of files) {
      expect(existsSync(join(claude, file))).toBe(false);
      expect(readFileSync(join(backup, run, 'copies', file), 'utf8')).toBe(`edit: ${file}`);
    }
    if (mode === 'full') expect(existsSync(join(root, manifest))).toBe(false);
    else expect(JSON.parse(readFileSync(join(root, manifest), 'utf8'))).toMatchObject({ plugins: [] });
    if (linked) expect(readFileSync(join(root, targetRecord), 'utf8')).toBe(JSON.stringify(record));
  }, TEST_TIMEOUT_MS);

  it.each([{ mode: 'uninstall', args: [], kept: false }, { mode: 'preview', args: ['--dry-run'], kept: false },
    { mode: 'uninstall', args: [], kept: true }, { mode: 'Windows uninstall', args: [], kept: true },
  ])('$mode checks the backup location (folder stays: $kept)', ({ mode, args, kept }) => {
    const folder = kept ? join(repo, '.claude', 'commands', 'devflow', 'personal') : join(repo, '.devflow', 'logs');
    mkdirSync(folder, { recursive: true });
    symlinkSync(folder, join(home, '.devflow'), 'junction');
    put(join(repo, '.claude'), edited, 'my edit');
    const before = tree(base);

    const run = runDevflow(['uninstall', '--scope', 'local', '--yes', '--keep-docs', ...args],
      mode === 'Windows uninstall' ? windowsPreload() : undefined);

    expect(run.code, run.out).toBe(kept ? 0 : 1);
    if (kept) {
      const backup = join(folder, 'install-backups');
      expect(readFileSync(join(backup, readdirSync(backup)[0], 'copies', edited), 'utf8')).toBe('my edit');
      expect(existsSync(join(repo, '.claude', edited))).toBe(false);
      return;
    }
    expect(run.out).toContain('overlaps a folder uninstall can remove');
    expect(tree(base)).toEqual(before);
  }, TEST_TIMEOUT_MS);

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('names a blocked file and finishes on retry', () => {
    devflowOk('init', '--recommended');
    const blocked = join(home, '.claude', edited);
    const keep = join(home, '.claude', ownCommand);
    writeFileSync(keep, 'Mine.\n');
    chmodSync(dirname(blocked), 0o555);
    try {
      const first = devflow('uninstall', '--yes');
      expect(first.out).toContain(blocked);
      expect(existsSync(blocked)).toBe(true);
      expect(existsSync(join(home, '.claude', 'agents', 'devflow', 'git.md'))).toBe(false);
      expect(readFileSync(keep, 'utf8')).toBe('Mine.\n');
    } finally {
      chmodSync(dirname(blocked), 0o755);
    }
    devflowOk('uninstall', '--yes');
    expect(existsSync(blocked)).toBe(false);
    expect(readFileSync(keep, 'utf8')).toBe('Mine.\n');
  }, TEST_TIMEOUT_MS);
});

it.runIf(process.platform === 'win32')('keeps foreign quoted commands in settings', () => {
  const settings = join(home, '.claude', 'settings.json');
  const command = (root: string, file: string) => `bash "${join(root, 'scripts', file).replaceAll('\\', '/')}"`;
  const hook = (root: string) => ({ type: 'command', command: `${command(root, 'hooks/run-hook')} preamble` });
  const statusLine = { type: 'command', command: command(repo, 'hud.sh') };
  const hooks = [hook(join(home, '.devflow')), hook(join(repo, '.devflow')), hook(repo)];
  mkdirSync(dirname(settings), { recursive: true });
  writeFileSync(settings, JSON.stringify({ statusLine, hooks: { UserPromptSubmit: [{ hooks }] } }));
  devflowOk('uninstall', '--scope', 'user', '--yes');
  expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual({ statusLine, hooks: { UserPromptSubmit: [{ hooks: [hook(repo)] }] } });
}, TEST_TIMEOUT_MS);

it.runIf(process.platform === 'win32')('replaces paths after a home move and keeps the user hook', () => {
  const settings = join(home, '.claude', 'settings.json');
  const read = () => readFileSync(settings, 'utf8');
  const root = `/${basename(home)}/.devflow/`;
  const oldRoot = `/${basename(home)}-old/.devflow/`;
  const command = `bash "${join(repo, 'scripts', 'hooks', 'run-hook').replaceAll('\\', '/')}" preamble`;
  const own = { Notification: [{ hooks: [{ type: 'command', command }] }] };
  devflowOk('init', '--recommended', '--hud');
  const initial = JSON.parse(read()) as { hooks: Record<string, unknown>; statusLine: { command: string } };
  expect(initial.statusLine.command).toContain(root);
  expect(installedHooks().some(hook => hook.command.includes(root))).toBe(true);
  const moved = JSON.parse(JSON.stringify(initial).replaceAll(root, oldRoot)) as typeof initial;
  writeFileSync(settings, JSON.stringify({ ...moved, hooks: { ...moved.hooks, ...own } }));
  devflowOk('init', '--recommended', '--hud');
  expect(read()).not.toContain(oldRoot);
  expect(JSON.parse(read())).toEqual(expect.objectContaining({ statusLine: initial.statusLine, hooks: { ...initial.hooks, ...own } }));
  devflowOk('uninstall', '--scope', 'user', '--yes');
  expect(JSON.parse(read())).not.toHaveProperty('statusLine');
  expect(JSON.parse(read())).toHaveProperty('hooks', own);
}, TEST_TIMEOUT_MS);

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
    const skill = join(home, '.claude', 'skills', skillFolderName('git'), 'SKILL.md');
    const skillText = readFileSync(skill, 'utf8');
    writeFileSync(skill, skillText.replace(/^name: .*$/m, 'name: changed-name'));

    const out = devflowOk('init', '--recommended');

    expect(readFileSync(original, 'utf-8')).toBe(shipped);
    expect(readFileSync(skill, 'utf8')).toBe(skillText);
    expect(list('.devflow', 'install-backups')).toEqual([]);
    expect(out).not.toContain('Backup folder:');
  }, TEST_TIMEOUT_MS);
});

describe('skill shadows', () => {
  it('warns and keeps the bytes of a Windows skill shadow that is not UTF-8', () => {
    const shadow = join(home, '.devflow', 'skills', 'git');
    const bytes = Buffer.from([0xff, 0x0a]);
    mkdirSync(shadow, { recursive: true });
    writeFileSync(join(shadow, 'SKILL.md'), bytes);

    const run = runDevflow(['init', '--recommended'], process.platform === 'win32' ? undefined : windowsPreload());

    expect(run.code, run.out).toBe(0);
    expect(run.out).toContain('not UTF-8');
    expect(readFileSync(join(home, '.claude', 'skills', 'devflow.git', 'SKILL.md'))).toEqual(bytes);
  }, RUN_TIMEOUT_MS);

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
  it('repairs the hooks after Windows refuses the later settings write', () => {
    const settings = join(home, '.claude', 'settings.json');
    const before = join(base, 'settings-before-update.json');
    const preload = windowsPreload(`const fs = require('node:fs');
const rename = fs.promises.rename;
fs.promises.rename = async (from, to) => {
  if (to === ${JSON.stringify(settings)} && fs.readFileSync(from, 'utf8').includes(' preamble')) {
    fs.copyFileSync(to, ${JSON.stringify(before)});
    throw Object.assign(new Error('Could not replace settings'), { code: 'EPERM' });
  }
  return rename(from, to);
};`);
    const args = ['init', '--recommended', '--ambient', '--no-hud', '--security', 'none'];
    const options = { temp: { folder: base, tmpdir: '' } };
    const failed = runDevflow(args, preload, options);
    expect(failed.code, failed.out).toBe(1);
    expect(failed.out).toContain('(EPERM)');
    expect(failed.out).not.toContain('Ready!');
    expect(failed.out).not.toContain('No change was made.');
    expect(existsSync(before)).toBe(true);
    expect(readFileSync(settings)).toEqual(readFileSync(before));
    expect(readFileSync(settings, 'utf8')).not.toContain(' preamble');

    const repaired = runDevflow(args, windowsPreload(), options);
    expect(repaired.code, repaired.out).toBe(0);
    expect(installedHooks()).toContainEqual(expect.objectContaining({ command: expect.stringContaining(' preamble') }));
    if (process.platform === 'win32') expect(JSON.parse(readFileSync(settings, 'utf8')).env?.TMPDIR).toBeDefined();
  }, TEST_TIMEOUT_MS);

  it.each(['EPERM', 'JSON'])('on Windows, reports the result of a settings update without its contents (%s)', code => {
    const settings = join(home, '.claude', 'settings.json');
    const preload = windowsPreload(`const fs = require('node:fs');
const rename = fs.promises.rename;
let refused = false;
fs.promises.rename = async (from, to) => {
  if (!refused && to === ${JSON.stringify(settings)} && JSON.parse(fs.readFileSync(from, 'utf8')).permissions?.deny?.length) {
    refused = true;
    if ('${code}' === 'JSON') throw new SyntaxError('example file contents');
    throw Object.assign(new Error('example file contents'), { code: 'EPERM' });
  }
  return rename(from, to);
};
`);
    const run = runDevflow(['init', '--recommended', '--security', 'user'], preload);
    expect(run.code, run.out).toBe(1);
    expect(run.out).toContain(settings);
    expect(run.out).toContain(code === 'JSON' ? 'is not valid JSON' : '(EPERM)');
    expect(run.out).not.toContain('example file contents');
    expect(run.out).toContain('npx devflow-kit init');
    expect(run.out).not.toContain('Ready!');
  }, TEST_TIMEOUT_MS);

  it.each(['user', 'managed'].flatMap(mode => ['unreadable', 'empty'].map(template => ({ mode, template }))))(
    'stops Windows init for $mode settings when the template is $template', ({ mode, template }) => {
      const file = join(ROOT, 'src', 'targets', 'claude-code', 'templates', 'managed-settings.json');
      const preload = windowsPreload(`const { promises: fs } = require('node:fs');
const read = fs.readFile;
fs.readFile = async (file, ...args) => {
  if (file !== ${JSON.stringify(file)}) return read(file, ...args);
  if ('${template}' === 'empty') return '';
  throw Object.assign(new Error('Cannot read template'), { code: 'EACCES' });
};`);

      const run = runDevflow(['init', '--recommended', '--security', mode], preload);

      expect(run.code, run.out).toBe(1);
      expect(run.out).toContain('settings template');
      expect(run.out).toContain('npx devflow-kit init');
      expect(run.out).not.toMatch(/Installation complete|Ready!/);
      expect(list('.devflow')).not.toContain('manifest.json');
    }, TEST_TIMEOUT_MS,
  );

  it.each(['--recommended', '--hud-only'])('reports an incomplete Windows install if it cannot save the record (%s)', option => {
    const manifest = join(home, '.devflow', 'manifest.json');
    const preload = windowsPreload(`const { promises: fs } = require('node:fs');
const rename = fs.rename;
fs.rename = async (from, to) => {
  if (to === ${JSON.stringify(manifest)}) throw Object.assign(new Error('Cannot save the install record'), { code: 'EPERM' });
  return rename(from, to);
};`);

    const run = runDevflow(['init', option], preload);

    expect(run.code, run.out).toBe(1);
    expect(run.out).toContain('npx devflow-kit init');
    expect(run.out).not.toMatch(/Installation complete|HUD-only install complete|Ready!/);
  }, TEST_TIMEOUT_MS);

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

  const closeFile = 'Close the program that holds the file and run the same command again.';
  const correctCause = 'Correct the cause, then run the same command again.';

  function expectScriptInstallRefusal(failed: Run, file: string): void {
    expect(failed.code, failed.out).toBe(1);
    expect(failed.out).toContain(file);
    expect(failed.out).not.toContain('Ready!');
  }

  it.each([
    { platform: 'darwin', code: 'EACCES', reason: 'EACCES: permission denied', next: correctCause },
    { platform: 'win32', code: 'EBUSY', reason: 'EBUSY: resource busy or locked', next: closeFile },
    { platform: 'win32', code: 'EPERM', reason: 'EPERM: operation not permitted', next: closeFile },
    { platform: 'win32', code: 'ENOSPC', reason: 'ENOSPC: no space left on device', next: correctCause },
    { platform: 'darwin', code: 'EPERM', reason: 'EPERM: operation not permitted', next: correctCause },
    { platform: 'win32', code: undefined, reason: 'Copy failed\u001b', next: correctCause },
  ])('reports the script copy reason on $platform ($code)', ({ platform, code, reason, next }) => {
    const file = join(home, '.devflow', 'scripts', 'hud', 'index.js');
    const message = code === undefined ? reason : `${reason}, copyfile '${file}'`;
    const preload = join(base, 'script-copy.cjs');
    writeFileSync(preload, `const fs = require('node:fs').promises;
const copy = fs.copyFile;
fs.copyFile = async (from, to, ...args) => {
  if (to !== ${JSON.stringify(file)}) return copy(from, to, ...args);
  Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
  throw Object.assign(new Error(${JSON.stringify(message)}), ${JSON.stringify({ code, dest: file })});
};`);

    const failed = runDevflow(['init', '--recommended'], preload);

    expectScriptInstallRefusal(failed, file);
    const detail = code === undefined ? `Copy failed\\x1b. Script file: ${file}` : message;
    expect(failed.out).toContain(`${detail}. ${next}`);
    expect(failed.out.split(file)).toHaveLength(2);
    if (next === correctCause) expect(failed.out).not.toContain(closeFile);
  }, TEST_TIMEOUT_MS);

  it.each(['hooks/run-hook', 'hud/index.js', 'package.json'])('stops if it cannot install %s', relativeFile => {
    const file = join(home, '.devflow', 'scripts', relativeFile);
    mkdirSync(file, { recursive: true });
    const failed = devflow('init', '--recommended');
    expectScriptInstallRefusal(failed, file);
    expect(failed.out).toMatch(/\bE[A-Z]+:/);
  }, TEST_TIMEOUT_MS);

  it.runIf(process.platform === 'win32')('stops if another program holds an installed script', async () => {
    const file = join(home, '.devflow', 'scripts', 'hooks', 'run-hook');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'existing script');
    const lock = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; $file = [IO.File]::Open($env:DEVFLOW_TEST_LOCK_FILE, "Open", "Read", "None"); ' +
      'try { [Console]::WriteLine("ready"); Start-Sleep -Seconds 180 } finally { $file.Dispose() }'], {
      cwd: repo, env: { ...childEnv(), DEVFLOW_TEST_LOCK_FILE: file }, stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      const signal = AbortSignal.timeout(30_000);
      await once(lock, 'spawn', { signal });
      const [ready] = await once(lock.stdout, 'data', { signal });
      expect(String(ready)).toContain('ready');
      const failed = devflow('init', '--recommended');
      expectScriptInstallRefusal(failed, file);
      expect(failed.out).toMatch(/\bE[A-Z]+:/);
    } finally {
      if (lock.exitCode === null && lock.signalCode === null && lock.pid !== undefined) {
        const closed = once(lock, 'close', { signal: AbortSignal.timeout(10_000) });
        lock.kill();
        await closed;
      }
    }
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
    const shipped = join(ROOT, 'dist', 'compliance-off', 'agents', 'git.md');
    expect(readFileSync(join(home, '.claude', 'agents', 'devflow', 'git.md'), 'utf8'))
      .toBe(installedPromptText(shipped, readFileSync(shipped, 'utf8')));
  }, TEST_TIMEOUT_MS);
});

it.each(['flag', 'manifest', 'saved choices'])('uses user settings for a managed choice from the %s on Windows', source => {
  const args = ['init', '--recommended'];
  const manifest = join(home, '.devflow', 'manifest.json');
  if (source === 'flag') {
    args.push('--security', 'managed');
  } else {
    devflowOk('init', '--recommended', '--security', 'none');
    const record = JSON.parse(readFileSync(manifest, 'utf-8'));
    record.features.security = 'managed';
    if (source === 'saved choices') {
      const saved = join(dirname(manifest), 'uninstall-copy');
      mkdirSync(saved);
      writeFileSync(join(saved, 'manifest.json'), JSON.stringify(record));
      rmSync(manifest);
    } else {
      writeFileSync(manifest, JSON.stringify(record));
    }
  }

  const run = runDevflow(args, process.platform === 'win32' ? undefined : windowsPreload());
  expect(run.code, run.out).toBe(0);
  expect(run.out).toContain('Devflow managed settings do not work on Windows. Use user settings instead.');
  expect(JSON.parse(readFileSync(manifest, 'utf-8')).features.security).toBe('user');
  expect(JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf-8')).permissions.deny).not.toHaveLength(0);
  expect(existsSync(join(home, 'managed-settings.json'))).toBe(false);
}, TEST_TIMEOUT_MS);

describe('settings with a byte-order mark', () => {
  const mark = '\uFEFF';
  const settingsPath = () => join(home, '.claude', 'settings.json');
  const onWindows = (...args: string[]) => runDevflow(args, process.platform === 'win32' ? undefined : windowsPreload());
  const okOnWindows = (...args: string[]) => {
    const result = onWindows(...args);
    expect(result.code, result.out).toBe(0);
  };
  const readMarkedSettings = () => {
    const bytes = readFileSync(settingsPath());
    expect(bytes.subarray(0, 3)).toEqual(Buffer.from(mark));
    return JSON.parse(bytes.subarray(3).toString('utf8'));
  };

  it('keeps one mark and user keys through init and HUD on Windows', () => {
    writeFileSync(settingsPath(), `${mark}{"language":"Spanish"}\n`);
    okOnWindows('init', '--recommended', '--no-hud');
    const original = readMarkedSettings();
    expect(original.language).toBe('Spanish');
    expect(original.hooks).toBeDefined();

    const bytes = readFileSync(settingsPath());
    okOnWindows('init', '--recommended', '--no-hud');
    expect(readFileSync(settingsPath())).toEqual(bytes);

    okOnWindows('hud', '--enable');
    expect(readMarkedSettings()).toMatchObject({ language: 'Spanish', statusLine: { type: 'command' } });
    okOnWindows('hud', '--disable');
    expect(readMarkedSettings()).toEqual(original);
  }, TEST_TIMEOUT_MS);

  it('previews and removes one plugin hook from marked settings on Windows', () => {
    okOnWindows('init', '--recommended', '--ambient');
    const installed = installedHooks().find(hook => hook.event === 'UserPromptSubmit' && /\bpreamble\b/.test(hook.command));
    expect(installed).toBeDefined();
    const userHook = { type: 'command', command: 'echo my prompt' };
    const ownGroup = { matcher: '', hooks: [userHook] };
    const original = { language: 'Spanish', hooks: { UserPromptSubmit: [{
      ...ownGroup, hooks: [{ type: 'command', command: installed?.command }, userHook],
    }] } };
    const bytes = Buffer.from(`${mark}${JSON.stringify(original)}\n`);
    writeFileSync(settingsPath(), bytes);

    const preview = onWindows('uninstall', '--plugin', 'devflow-ambient', '--dry-run');
    expect(preview.code, preview.out).toBe(0);
    expect(preview.out).toContain('settings.json (user)');
    expect(readFileSync(settingsPath())).toEqual(bytes);
    okOnWindows('uninstall', '--plugin', 'devflow-ambient', '--yes');
    const updated = readMarkedSettings();
    expect(updated.language).toBe('Spanish');
    expect(updated.hooks).toEqual({ UserPromptSubmit: [ownGroup] });
  }, TEST_TIMEOUT_MS);

  it('keeps saved choices in a marked manifest on Windows', () => {
    writeFileSync(settingsPath(), '{"language":"Spanish"}');
    okOnWindows('init', '--recommended', '--plugin', 'bug-analysis', '--security', 'none', '--no-ambient', '--no-curation', '--no-hud');
    const manifest = join(home, '.devflow', 'manifest.json');
    const original = JSON.parse(readFileSync(manifest, 'utf8'));
    expect(original.plugins).toContain('devflow-bug-analysis');
    expect(original.plugins).not.toContain('devflow-implement');
    expect(original.features).toMatchObject({ security: 'none', ambient: false, curation: false, hud: false });
    const files = tree(join(home, '.claude', 'commands', 'devflow'));
    expect(list('.claude', 'commands', 'devflow')).toContain('bug-analysis.md');
    expect(list('.claude', 'commands', 'devflow')).not.toContain('implement.md');
    const settings = readFileSync(settingsPath());
    expect(JSON.parse(settings.toString('utf8'))).not.toHaveProperty('statusLine');
    writeFileSync(manifest, `${mark}${readFileSync(manifest, 'utf8')}`);

    okOnWindows('init');

    const updated = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
    expect(updated.plugins).toEqual(original.plugins);
    expect(updated.features).toEqual(original.features);
    expect(tree(join(home, '.claude', 'commands', 'devflow'))).toEqual(files);
    expect(readFileSync(settingsPath())).toEqual(settings);
  }, TEST_TIMEOUT_MS);

  it.each(['{', `${mark}${mark}{}`])('does not report success on Windows for invalid settings: %j', (text) => {
    okOnWindows('init', '--recommended', '--hud');
    writeFileSync(settingsPath(), text);

    const init = onWindows('init', '--recommended');
    expect(init.code, init.out).toBe(1);
    expect(init.out).not.toContain('Ready!');
    expect(readFileSync(settingsPath())).toEqual(Buffer.from(text));
  }, TEST_TIMEOUT_MS);

  it('does not report that HUD is disabled when settings have two marks on Windows', () => {
    okOnWindows('init', '--recommended', '--hud');
    const text = `${mark}${mark}{}`;
    writeFileSync(settingsPath(), text);

    const hud = onWindows('hud', '--disable');

    expect(hud.code, hud.out).toBe(1);
    expect(hud.out).not.toMatch(/HUD (already )?disabled/);
    expect(readFileSync(settingsPath())).toEqual(Buffer.from(text));
  }, TEST_TIMEOUT_MS);

  it.skipIf(process.platform === 'win32')('keeps marked settings unchanged on macOS and Linux', () => {
    const text = `${mark}{"language":"Spanish"}\n`;
    writeFileSync(settingsPath(), text);

    for (const args of [['init', '--recommended'], ['hud', '--disable']]) {
      const run = devflow(...args);
      expect(run.code, run.out).toBe(1);
      expect(run.out).toContain(`${settingsPath()} starts with a byte-order mark.`);
      expect(run.out).toContain('Save the file as UTF-8 without a byte-order mark, then run the command again.');
      expect(run.out).toContain('No change was made.');
    }
    expect(readFileSync(settingsPath())).toEqual(Buffer.from(text));
  }, TEST_TIMEOUT_MS);
});

describe('waiting memory prompts', () => {
  function seedQueue() {
    const dir = join(repo, '.devflow', 'memory');
    mkdirSync(dir, { recursive: true });
    const row = '{"role":"user","content":"test prompt"}\n';
    const files = [
      { path: join(dir, '.pending-turns.jsonl'), bytes: row.repeat(2), count: 2 },
      { path: join(dir, '.pending-turns.processing'), bytes: row, count: 1 },
    ];
    for (const file of files) writeFileSync(file.path, file.bytes);
    return files;
  }

  const windows = () => process.platform === 'win32' ? undefined : windowsPreload();

  it.each([{ flags: [] }, { flags: ['--memory'] }])('keeps and reports both Windows queues with $flags', ({ flags }) => {
    const files = seedQueue();
    const run = runDevflow(['init', '--recommended', ...flags], windows());
    expect(run.code, run.out).toBe(0);
    for (const file of files) {
      expect(existsSync(file.path), run.out).toBe(true);
      expect(readFileSync(file.path, 'utf-8')).toBe(file.bytes);
      expect(run.out).toContain(`${file.count} waiting ${file.count === 1 ? 'prompt' : 'prompts'} in ${file.path}`);
    }
    expect(run.out).toContain('devflow memory --clear');
    expect(run.out).toContain('all projects');
  }, TEST_TIMEOUT_MS);

  it.each([
    { platform: 'Windows', args: ['init', '--recommended', '--no-memory'], simulated: true },
    { platform: 'native', args: ['init', '--recommended', '--no-memory'], simulated: false },
    { platform: 'Windows', args: ['memory', '--clear'], simulated: true },
    { platform: 'native', args: ['memory', '--clear'], simulated: false },
    { platform: 'Windows', args: ['memory', '--disable'], simulated: true },
  ])('$platform removes waiting prompts with $args', ({ args, simulated }) => {
    if (args.includes('--disable')) devflowOk('init', '--recommended');
    const files = seedQueue();
    const run = runDevflow(args, simulated ? windows() : undefined);
    expect(run.code, run.out).toBe(0);
    expect(files.map(file => existsSync(file.path))).toEqual([false, false]);
  }, TEST_TIMEOUT_MS);
});

describe.runIf(process.platform === 'win32')('limits on Windows', () => {
  const homeConfig = () => ({ claudeDir: join(home, '.claude') });

  it('stops before any write when HOME and USERPROFILE differ', () => {
    const profile = join(base, 'profile');
    const preload = join(base, 'profile.cjs');
    mkdirSync(profile);
    // Change the profile after the preload has checked the normal scratch home.
    writeFileSync(preload, `process.env.USERPROFILE = ${JSON.stringify(sandboxEnv(profile).USERPROFILE)};`);
    const before = tree(base);
    const run = runDevflow(['init', '--recommended'], preload, homeConfig());
    expect(run.code, run.out).toBe(1);
    expect(run.out).toContain(home);
    expect(run.out).toContain(profile);
    expect(tree(base)).toEqual(before);
  }, TEST_TIMEOUT_MS);

  it('stops before any write when Git Bash cannot use a home with an apostrophe', () => {
    home = join(base, "O'Brien");
    mkdirSync(home);
    const before = tree(base);
    const run = devflow('init', '--recommended');
    expect(run.code, run.out).toBe(1);
    expect(run.out).toContain('Git Bash cannot use');
    expect(tree(base)).toEqual(before);
  }, TEST_TIMEOUT_MS);

  it('stops before any write when Git Bash is not installed', () => {
    const before = tree(base);
    const run = runDevflow(['init', '--recommended'], undefined, { gitSearch: { path: dirname(process.execPath) } });
    expect(run.code, run.out).toBe(1);
    expect(run.out).toContain('Git for Windows');
    expect(run.out).toContain('CLAUDE_CODE_GIT_BASH_PATH');
    expect(tree(base)).toEqual(before);
  }, TEST_TIMEOUT_MS);

  it('installs with Git Bash from the configured location', () => {
    const gitBash = spawnSync('bash', ['-c', 'cygpath -w /bin/bash.exe'], {
      env: childEnv(), cwd: repo, encoding: 'utf8', timeout: RUN_TIMEOUT_MS,
    });
    expect(gitBash.status, gitBash.stderr).toBe(0);
    const gitSearch = { path: [dirname(process.execPath), process.env.SYSTEMROOT].join(delimiter), bash: gitBash.stdout.trim() };
    const run = runDevflow(['init', '--recommended'], undefined, { gitSearch });
    expect(run.code, run.out).toBe(0);
    expect(list('.devflow')).toContain('manifest.json');
  }, TEST_TIMEOUT_MS);

  const settingsPath = () => join(home, '.claude', 'settings.json');
  const settingsEnv = (): Record<string, string> => JSON.parse(readFileSync(settingsPath(), 'utf8')).env ?? {};
  const bashPath = (folder: string) => realpathSync.native(folder).replaceAll('\\', '/')
    .replace(/^([A-Z]):/i, (_, drive: string) => `/${drive.toLowerCase()}`);
  const installTemp = (folder: string, tmpdir = ''): Run => runDevflow(['init', '--recommended'], undefined, { temp: { folder, tmpdir } });

  it('sets a temporary folder that Git Bash can use and replaces it when Windows uses another folder', () => {
    const install = (folder: string) => {
      const run = installTemp(folder);
      expect(run.code, run.out).toBe(0);
    };
    const temp = join(base, 'Temporary folder with spaces');
    home = join(temp, 'home dir');
    mkdirSync(join(home, '.claude'), { recursive: true });
    install(temp);
    const first = settingsEnv().TMPDIR;
    expect(first).toBe(bashPath(temp));
    const bytes = readFileSync(settingsPath(), 'utf8');
    install(temp);
    expect(readFileSync(settingsPath(), 'utf8')).toBe(bytes);

    const script = join(base, 'temp-file.sh');
    const reader = join(base, 'read-bytes.cjs');
    writeFileSync(reader, `process.stdout.write(require('node:fs').readFileSync(process.argv[2]).toString('base64'));`);
    writeFileSync(script, String.raw`set -eu
file=$(mktemp)
printf '%s\n' "$file"
printf 'first\r\nsecond\n\000' > "$file"
node "$1" "$file"
`);
    const file = spawnSync('bash', ['--noprofile', '--norc', bashPath(script), bashPath(reader)], {
      env: sandboxEnv(home, { TEMP: temp, TMP: temp, TMPDIR: first }), cwd: repo, encoding: 'utf8', timeout: RUN_TIMEOUT_MS,
    });
    expect(file.status, file.stderr).toBe(0);
    const [created, encoded] = file.stdout.split(/\r?\n/);
    expect(created.startsWith(`${first}/`)).toBe(true);
    const nativeFile = created.replace(/^\/([a-z])\//, '$1:/');
    expect(existsSync(nativeFile)).toBe(true);
    expect(Buffer.from(encoded, 'base64')).toEqual(Buffer.from('first\r\nsecond\n\0'));
    rmSync(nativeFile);

    install(dirname(base));
    expect(settingsEnv().TMPDIR).toBe(bashPath(dirname(base)));
    const uninstall = devflow('uninstall', '--yes');
    expect(uninstall.code, uninstall.out).toBe(0);
    expect(settingsEnv()).not.toHaveProperty('TMPDIR');
  }, TEST_TIMEOUT_MS);

  it.each([undefined, 'D:/My Temp'])('keeps the correct temporary folder through repair and uninstall (%s)', userValue => {
    if (userValue !== undefined) writeFileSync(settingsPath(), JSON.stringify({ env: { TMPDIR: userValue } }));
    const manifest = join(home, '.devflow', 'manifest.json');
    const preload = windowsPreload(`const fs = require('node:fs');
const rename = fs.promises.rename;
fs.promises.rename = async (from, to) => {
  if (to === ${JSON.stringify(manifest)}) throw Object.assign(new Error('Could not save the install record'), { code: 'EPERM' });
  return rename(from, to);
};
`);
    const failed = runDevflow(['init', '--recommended'], preload, { temp: { folder: base, tmpdir: '' } });
    expect(failed.code, failed.out).toBe(1);
    expect(existsSync(manifest)).toBe(false);
    expect(settingsEnv().TMPDIR).toBe(userValue ?? bashPath(base));
    const repaired = installTemp(base);
    expect(repaired.code, repaired.out).toBe(0);
    expect(settingsEnv().TMPDIR).toBe(userValue ?? bashPath(base));
    expect(JSON.parse(readFileSync(manifest, 'utf8')).windowsTmpdir).toBe(userValue === undefined ? bashPath(base) : undefined);
    devflowOk('uninstall', '--yes');
    expect(settingsEnv().TMPDIR).toBe(userValue);
  }, TEST_TIMEOUT_MS);

  it.each(['settings', 'environment', 'edit after install'] as const)('keeps a user TMPDIR from %s', (source) => {
    const ownedByUser = 'D:/My Temp';
    if (source === 'settings') writeFileSync(settingsPath(), JSON.stringify({ env: { TMPDIR: ownedByUser } }));
    const run = installTemp(base, source === 'environment' ? ownedByUser : '');
    expect(run.code, run.out).toBe(0);
    if (source === 'environment') {
      expect(run.out).toContain('environment');
      expect(settingsEnv()).not.toHaveProperty('TMPDIR');
    } else if (source === 'settings') {
      expect(run.out).toContain('kept TMPDIR');
      expect(settingsEnv().TMPDIR).toBe(ownedByUser);
    } else {
      const settings = JSON.parse(readFileSync(settingsPath(), 'utf8'));
      writeFileSync(settingsPath(), JSON.stringify({ ...settings, env: { ...settings.env, TMPDIR: ownedByUser } }));
    }
    devflowOk('uninstall', '--yes');
    expect(settingsEnv().TMPDIR).toBe(source === 'environment' ? undefined : ownedByUser);
  }, TEST_TIMEOUT_MS);

  it('leaves settings unchanged when the security command asks for managed settings', () => {
    const before = tree(home);
    const run = devflow('security', '--enable', '--managed');
    expect(run.code, run.out).toBe(1);
    expect(run.out).toContain('Devflow managed settings do not work on Windows. Use user settings instead.');
    expect(tree(home)).toEqual(before);
  }, TEST_TIMEOUT_MS);

  it('init leaves each part off that does not work there, also when a flag asks for it', () => {
    const out = devflowOk('init', '--recommended', '--memory', '--knowledge', '--proxy', '--archive');
    expect(out).toContain('External model routing does not work on Windows.');
    expect(out).toContain('Working memory does not work on Windows.');
    expect(out).toContain('The archive needs macOS or Linux.');
    expect(out).not.toContain('Safe-delete installed');
    expect(existsSync(join(home, 'Documents'))).toBe(false);
    const { features } = JSON.parse(readFileSync(join(home, '.devflow', 'manifest.json'), 'utf-8')) as { features: Record<string, unknown> };
    expect(features).toMatchObject({ memory: false, knowledge: false, proxy: false });
    expect(existsSync(join(home, '.devflow', 'archive', 'consent.json'))).toBe(false);

    const queueDir = join(repo, '.devflow', 'memory');
    mkdirSync(queueDir, { recursive: true });
    writeFileSync(join(queueDir, '.pending-turns.jsonl'), '{"role":"user","content":"waiting"}\n');
    const saved = tree(home);
    const queued = tree(queueDir);
    for (const [args, line] of [
      [['proxy', '--enable'], 'External model routing does not work on Windows.'],
      [['memory', '--enable'], 'Working memory does not work on Windows.'],
      [['knowledge', '--enable'], 'The update of feature knowledge does not work on Windows.'],
      [['archive', '--enable'], 'The archive needs macOS or Linux.'],
      [['security', '--enable', '--managed'], 'Devflow managed settings do not work on Windows.'],
    ] as const) {
      const run = devflow(...args);
      expect(run.code, run.out).toBe(1);
      expect(run.out).toContain(line);
      expect(tree(home), args.join(' ')).toEqual(saved);
      expect(tree(queueDir), args.join(' ')).toEqual(queued);
    }
    expect(devflow('safe-delete', '--status').out).toContain('On Windows, safe-delete works only in your own PowerShell 7 terminal.');
    expect(devflow('archive', '--status').out).toContain('The archive needs macOS or Linux.');
    expect(devflow('knowledge', '--status').out).toContain('The update of feature knowledge does not work on Windows.');
  }, TEST_TIMEOUT_MS);
});
