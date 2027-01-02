/**
 * `devflow init` guards that only the real CLI can prove (the green test
 * must exercise the shipped path, not a re-implementation of it).
 *
 *   D-INIT-NOT-HOME — in a git repository rooted at HOME (a dotfiles repo), init
 *   writes no per-repository file: no `~/.devflow/config.json` (the machine
 *   root's), no `~/.claudeignore`, no devflow block in `~/.gitignore`.
 *
 *   D-INIT-DOWNGRADE-WARN — when the manifest was written by a newer devflow
 *   than the running CLI, init warns, naming both versions, and still installs.
 *
 *   D-LOG-DIR-CAP — init trims ~/.devflow/logs to the MAX_HOOK_LOG_DIRS most
 *   recently written hook log folders.
 *
 *   D-INIT-REAL-OUTCOME — a re-init says when safe-delete is already configured.
 *   AC-16 — init never writes `.claudeignore`. An update can give one notice.
 *
 * Every spawn runs under a temp HOME built by `sandboxEnv`, which refuses a real
 * home before anything runs. Requires a build (`requireBuiltCli`).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync, execFileSync } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ROOT, managedCliArgs, makeManifest, requireBuiltCli, sandboxEnv } from './helpers.js';
import { withoutHomeRoots } from '../src/core/same-location.js';
import { formatDowngradeWarning } from '../src/cli/commands/init.js';
import { INIT_FLOW_VERSION } from '../src/cli/commands/install-report.js';
import { detectUpgrade } from '../src/core/manifest.js';
import { MAX_HOOK_LOG_DIRS } from '../src/core/hook-log-dirs.js';

const CLI = requireBuiltCli();

// One budget for the spawn and the test that awaits it (a CLI spawn under load
// runs well past vitest's 5 s default).
const SUBPROCESS_TIMEOUT_MS = 60_000;

/**
 * The minimal non-interactive init: no feature that would add unrelated writes.
 * `--security user` keeps the deny list in the sandboxed ~/.claude/settings.json;
 * `none` would reach the real system managed-settings file (D-TESTS-NO-SYSTEM-MANAGED).
 */
const MINIMAL_INIT = [
  'init', '--recommended', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge',
  '--no-rules', '--no-hud', '--no-proxy', '--no-compliance', '--security', 'user',
];

let home: string;

function runInit(
  cwd: string,
  extra: readonly string[] = [],
  env: NodeJS.ProcessEnv = sandboxEnv(home),
  nodeArgs: readonly string[] = [],
): { status: number | null; stdout: string; out: string } {
  const r = spawnSync(process.execPath, managedCliArgs([...nodeArgs, CLI, ...MINIMAL_INIT, ...extra]), {
    cwd, env, encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'df-init-guards-home-'));
  // init stops with "Claude Code not detected" without a Claude directory.
  await fs.mkdir(path.join(home, '.claude'), { recursive: true });
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

describe('D-INIT-NOT-HOME: init in a repository rooted at HOME', () => {
  it('writes no per-repository file into HOME, and says why', async () => {
    execFileSync('git', ['init', '-q'], { cwd: home, env: sandboxEnv(home) });
    // Non-vacuity: git really does report HOME as this repository's root.
    const toplevel = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: home, env: sandboxEnv(home), encoding: 'utf-8' }).trim();
    expect(await fs.realpath(toplevel)).toBe(await fs.realpath(home));

    expect(existsSync(path.join(home, '.devflow', 'manifest.json')), 'a cold first install').toBe(false);

    const run = runInit(home);
    expect(run.status, run.out).toBe(0);

    expect(existsSync(path.join(home, '.devflow', 'manifest.json')), 'the machine install still happens').toBe(true);
    expect(existsSync(path.join(home, '.devflow', 'config.json'))).toBe(false);
    expect(existsSync(path.join(home, '.claudeignore'))).toBe(false);
    expect(existsSync(path.join(home, '.gitignore'))).toBe(false);

    // The notice reaches piped stdout once, ahead of the migration and spinner
    // sequence a first install runs, so nothing drawn later can overwrite it.
    const notice = 'This git repository is rooted at your home directory, so init writes no per-repository files here.';
    expect(run.stdout.split(notice).length - 1, run.stdout).toBe(1);
    const migrations = run.stdout.search(/Applied \d+ migration\(s\)/);
    const done = run.stdout.indexOf('Installation complete');
    expect(migrations, 'non-vacuity: the first-install migrations ran').toBeGreaterThan(-1);
    expect(done, 'non-vacuity: the install spinner ran').toBeGreaterThan(-1);
    expect(run.stdout.indexOf(notice)).toBeLessThan(Math.min(migrations, done));
  }, SUBPROCESS_TIMEOUT_MS);

  it('still writes the per-repository files in an ordinary repository (the red probe)', async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'df-init-guards-repo-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo, env: sandboxEnv(home) });

      const run = runInit(repo);
      expect(run.status, run.out).toBe(0);

      expect(existsSync(path.join(repo, '.devflow', 'config.json'))).toBe(true);
      expect(existsSync(path.join(repo, '.gitignore'))).toBe(true);
      expect(run.out).not.toContain('rooted at your home directory');
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
    }
  }, SUBPROCESS_TIMEOUT_MS);
});

describe('withoutHomeRoots', () => {
  it('drops HOME — through a symlink too — and keeps every other root in order', async () => {
    const link = path.join(os.tmpdir(), `df-init-guards-link-${process.pid}`);
    await fs.symlink(home, link);
    try {
      const a = path.join(home, 'a');
      const b = path.join(home, 'b');
      expect(await withoutHomeRoots([a, home, b, link], home)).toEqual([a, b]);
      expect(await withoutHomeRoots([], home)).toEqual([]);
    } finally {
      await fs.unlink(link);
    }
  });
});

describe('D-INIT-DOWNGRADE-WARN', () => {
  it('formatDowngradeWarning names both versions only for a downgrade', () => {
    const warning = formatDowngradeWarning(detectUpgrade('2.5.0', '3.1.0'), '2.5.0');
    expect(warning).toContain('v3.1.0');
    expect(warning).toContain('v2.5.0');
    expect(formatDowngradeWarning(detectUpgrade('3.1.0', '2.5.0'), '3.1.0')).toBeNull();
    expect(formatDowngradeWarning(detectUpgrade('2.5.0', '2.5.0'), '2.5.0')).toBeNull();
    expect(formatDowngradeWarning(detectUpgrade('2.5.0', 'not-a-version'), '2.5.0')).toBeNull();
  });

  it('init over a manifest from a newer devflow warns and still installs', async () => {
    await fs.mkdir(path.join(home, '.devflow'), { recursive: true });
    await fs.writeFile(
      path.join(home, '.devflow', 'manifest.json'),
      JSON.stringify(makeManifest({ version: '99.0.0' }), null, 2),
    );
    const nonGit = await fs.mkdtemp(path.join(os.tmpdir(), 'df-init-guards-cwd-'));
    try {
      const run = runInit(nonGit);
      expect(run.status, run.out).toBe(0);
      expect(run.out).toContain('Downgrading: this machine was installed by devflow v99.0.0');
    } finally {
      await fs.rm(nonGit, { recursive: true, force: true });
    }
  }, SUBPROCESS_TIMEOUT_MS);

  it('a same-version re-init prints no downgrade warning', async () => {
    const version = (JSON.parse(await fs.readFile(path.join(import.meta.dirname, '..', 'package.json'), 'utf-8')) as { version: string }).version;
    await fs.mkdir(path.join(home, '.devflow'), { recursive: true });
    await fs.writeFile(path.join(home, '.devflow', 'manifest.json'), JSON.stringify(makeManifest({ version }), null, 2));
    const nonGit = await fs.mkdtemp(path.join(os.tmpdir(), 'df-init-guards-cwd-'));
    try {
      const run = runInit(nonGit);
      expect(run.status, run.out).toBe(0);
      expect(run.out).not.toContain('Downgrading');
    } finally {
      await fs.rm(nonGit, { recursive: true, force: true });
    }
  }, SUBPROCESS_TIMEOUT_MS);
});

it('keeps a rules choice pending when the rules folder is a file', async () => {
  const folder = path.join(home, '.claude', 'rules');
  const obstacle = path.join(folder, 'devflow');
  await fs.mkdir(folder);
  await fs.writeFile(obstacle, 'My rules');

  const first = runInit(home);
  const repeat = runInit(home);
  expect(first.status, first.out).toBe(0);
  expect(repeat.status, repeat.out).toBe(0);
  expect(await fs.readFile(obstacle, 'utf-8')).toBe('My rules');
  expect(repeat.out).toContain(obstacle);
  const manifest: unknown = JSON.parse(await fs.readFile(path.join(home, '.devflow', 'manifest.json'), 'utf-8'));
  expect(manifest).toHaveProperty('knownSettings');
  expect(manifest).not.toHaveProperty('knownSettings.rules');
  expect(repeat.out).not.toContain('Settings unchanged');
}, 2 * SUBPROCESS_TIMEOUT_MS);

it('reports an install failure once over saved settings without verbose output', async () => {
  const devflow = path.join(home, '.devflow');
  await fs.mkdir(devflow);
  await fs.writeFile(path.join(devflow, 'manifest.json'), JSON.stringify(makeManifest()));
  await fs.rmdir(path.join(home, '.claude'));

  const result = runInit(home);
  expect(result.status, result.out).toBe(1);
  expect(result.out).toContain('Claude Code not detected');
  expect(result.out.match(/Installation failed/g) ?? []).toHaveLength(1);
}, SUBPROCESS_TIMEOUT_MS);

describe('D-INIT-REAL-OUTCOME: a re-init reports what the run did', () => {
  let repo: string;
  let bin: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    repo = await fs.mkdtemp(path.join(os.tmpdir(), 'df-init-guards-repo-'));
    bin = await fs.mkdtemp(path.join(os.tmpdir(), 'df-init-guards-bin-'));
    execFileSync('git', ['init', '-q'], { cwd: repo, env: sandboxEnv(home) });
    // init finds the trash command by bare name (`which`), so the fixture names
    // it: a fake for either platform's name, first on PATH. SHELL is pinned so
    // the profile init writes is the sandbox's ~/.bashrc.
    for (const name of ['trash', 'trash-put']) {
      await fs.writeFile(path.join(bin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    }
    env = sandboxEnv(home, {
      SHELL: '/bin/bash', ZDOTDIR: home, XDG_CONFIG_HOME: path.join(home, '.config'),
      BASH_ENV: path.join(home, 'bash-env'), ENV: path.join(home, 'shell-env'),
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    });
    const trash = process.platform === 'darwin' ? 'trash' : 'trash-put';
    expect(execFileSync('which', [trash], { env, encoding: 'utf-8' }).trim()).toBe(path.join(bin, trash));
  });

  afterEach(async () => {
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(bin, { recursive: true, force: true });
  });

  it('says safe-delete is already configured and does not offer to install it', async () => {
    const profile = path.join(home, '.bashrc');
    const first = runInit(repo, [], env);
    expect(first.status, first.out).toBe(0);
    expect(await fs.readFile(profile, 'utf-8')).toContain('# >>> Devflow safe-delete >>>');
    expect(first.out).toContain(`Safe-delete installed to ${profile}`);

    const again = runInit(repo, ['--verbose'], env);
    expect(again.status, again.out).toBe(0);
    expect(again.out).toContain(`Safe-delete already configured in ${profile}`);
    expect(again.out).not.toContain('Run interactively to auto-install');
  }, 2 * SUBPROCESS_TIMEOUT_MS);

  it('upgrades only the old block and names the enable command once', async () => {
    const profile = path.join(home, '.bashrc');
    const fish = path.join(home, '.config', 'fish', 'functions', 'rm.fish');
    const first = runInit(repo, [], env);
    expect(first.status, first.out).toBe(0);
    const manifestPath = path.join(home, '.devflow', 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8'));
    delete manifest.knownSettings['safe-delete'];
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await fs.writeFile(profile, '# >>> Devflow safe-delete >>>\n# v1\nrm() { :; }\n# <<< Devflow safe-delete <<<\n');
    await fs.mkdir(path.dirname(fish), { recursive: true });
    await fs.writeFile(fish, '# user profile\n');

    const run = runInit(repo, [], { ...env, SHELL: '/usr/bin/fish', CLAUDE_CODE_SHELL: '/bin/bash' });
    expect(run.status, run.out).toBe(0);
    expect(await fs.readFile(fish, 'utf-8')).toBe('# user profile\n');
    expect(await fs.readFile(profile, 'utf-8')).not.toContain('# v1\n');
    expect(run.out).not.toContain('will be upgraded');
    expect(run.out).toContain(`Safe-delete upgraded in ${profile}`);
    expect(run.out.match(/npx devflow-kit safe-delete --enable/g)).toHaveLength(1);
  }, 2 * SUBPROCESS_TIMEOUT_MS);
});

describe('AC-16: init leaves .claudeignore alone', () => {
  const notice = 'Claude Code does not read .claudeignore, and this project has one.';
  const remedy = 'Move your entries to Read deny rules in the Claude Code settings.';
  const contents = Buffer.from('# My entries\r\nprivate/**\r\n');
  let repo: string;
  let ignoreFile: string;
  let nodeArgs: string[];

  beforeEach(async () => {
    repo = path.join(home, 'project');
    ignoreFile = path.join(repo, '.claudeignore');
    await fs.mkdir(repo);
    execFileSync('git', ['init', '-q'], { cwd: repo, env: sandboxEnv(home), timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL' });
    const preload = path.join(home, 'release-version.cjs');
    await fs.writeFile(preload, `
      const fs = require('node:fs');
      const read = fs.promises.readFile;
      fs.promises.readFile = async function (file, ...args) {
        const contents = await read.call(this, file, ...args);
        if (file !== ${JSON.stringify(path.join(ROOT, 'package.json'))}) return contents;
        return JSON.stringify({ ...JSON.parse(contents), version: ${JSON.stringify(INIT_FLOW_VERSION)} });
      };
    `);
    nodeArgs = ['--require', preload];
  });

  it('on a new install, creates no file and prints no notice', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    const run = runInit(repo, [], sandboxEnv(home), nodeArgs);
    expect(run.status, run.out).toBe(0);
    expect(existsSync(ignoreFile)).toBe(false);
    expect(run.out).not.toContain('.claudeignore');
  });

  it('on a new install, preserves an existing file without a notice', { timeout: SUBPROCESS_TIMEOUT_MS }, async () => {
    await fs.writeFile(ignoreFile, contents);

    const run = runInit(repo, [], sandboxEnv(home), nodeArgs);
    expect(run.status, run.out).toBe(0);
    expect(await fs.readFile(ignoreFile)).toEqual(contents);
    expect(run.out).not.toContain('.claudeignore');
  });

  it.each([
    { mode: 'full', args: [] },
    { mode: 'plugin', args: ['--plugin', 'implement'] },
    { mode: 'HUD-only', args: ['--hud-only'] },
  ])('on a $mode update, names the file once and preserves its bytes', { timeout: 3 * SUBPROCESS_TIMEOUT_MS }, async ({ args }) => {
    const manifest = path.join(home, '.devflow', 'manifest.json');
    await fs.mkdir(path.dirname(manifest));
    await fs.writeFile(manifest, JSON.stringify(makeManifest({ version: '3.39.1' })));
    await fs.writeFile(ignoreFile, contents);

    const first = runInit(repo, args, sandboxEnv(home), nodeArgs);
    expect(first.status, first.out).toBe(0);
    expect(first.out.split(notice)).toHaveLength(2);
    expect(first.out.split(remedy)).toHaveLength(2);
    expect(first.out).toMatch(/Unified long-term memory: off\.\s*[^\w\n]*\s*To turn it on: npx devflow-kit archive --enable/);
    expect(await fs.readFile(ignoreFile)).toEqual(contents);

    const again = runInit(repo, args, sandboxEnv(home), nodeArgs);
    expect(again.status, again.out).toBe(0);
    expect(again.out).not.toContain('.claudeignore');
    expect(await fs.readFile(ignoreFile)).toEqual(contents);

    if (args.includes('--hud-only')) {
      const full = runInit(repo, [], sandboxEnv(home), nodeArgs);
      expect(full.status, full.out).toBe(0);
      expect(full.out).not.toContain('.claudeignore');
    }
  });
});

describe('D-LOG-DIR-CAP: init caps the hook log folders', () => {
  it('removes the oldest folders beyond the cap and keeps the newest', async () => {
    const logs = path.join(home, '.devflow', 'logs');
    const extra = 5;
    for (let i = 0; i < MAX_HOOK_LOG_DIRS + extra; i++) {
      const dir = path.join(logs, `var-folders-test-${String(i).padStart(4, '0')}`);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, '.capture-turn.log'), 'x\n');
      // Folder i is i minutes old: the highest indices are the oldest.
      const at = new Date(Date.now() - i * 60_000);
      await fs.utimes(path.join(dir, '.capture-turn.log'), at, at);
      await fs.utimes(dir, at, at);
    }
    await fs.writeFile(path.join(logs, 'proxy.log'), 'proxy\n');
    const nonGit = await fs.mkdtemp(path.join(os.tmpdir(), 'df-init-guards-cwd-'));
    try {
      const run = runInit(nonGit);
      expect(run.status, run.out).toBe(0);
      expect(run.out).toContain(`Removed ${extra} old hook log folders`);
    } finally {
      await fs.rm(nonGit, { recursive: true, force: true });
    }

    const left = (await fs.readdir(logs, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name);
    expect(left).toHaveLength(MAX_HOOK_LOG_DIRS);
    expect(left).toContain('var-folders-test-0000');
    expect(left).not.toContain(`var-folders-test-${String(MAX_HOOK_LOG_DIRS + extra - 1).padStart(4, '0')}`);
    expect(existsSync(path.join(logs, 'proxy.log'))).toBe(true);
  }, SUBPROCESS_TIMEOUT_MS);
});
