/**
 * The safe-delete function in the shell that Claude Code uses (D-SAFE-DELETE-CLAUDE-SHELL).
 *
 * Claude Code runs its commands in zsh or bash, whatever the login shell is. It
 * starts a non-interactive shell and sources ~/.zshrc or ~/.bashrc. These tests
 * run the built CLI with a scratch HOME, then source the startup file the same
 * way and run `rm`. Bash stands in for both shells, because CI has no zsh.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { requireBuiltCli, sandboxEnv } from './helpers.js';

const CLI = requireBuiltCli();
const SUBPROCESS_TIMEOUT_MS = 60_000;
const START_MARKER = '# >>> Devflow safe-delete >>>';

/** The first lines of the ~/.bashrc that Debian and Ubuntu give to a new user. */
const INTERACTIVE_ONLY = 'case $- in\n    *i*) ;;\n      *) return;;\nesac\n';

let root: string;
let home: string;
let trashed: string;
let env: NodeJS.ProcessEnv;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'df-safe-delete-e2e-'));
  home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  trashed = path.join(root, 'trashed');
  await fs.mkdir(path.join(home, '.claude'), { recursive: true });
  await fs.mkdir(bin);
  await fs.mkdir(trashed);
  for (const name of ['trash', 'trash-put']) {
    await fs.writeFile(path.join(bin, name), `#!/bin/sh\nexec mv "$@" "${trashed}/"\n`, { mode: 0o755 });
  }
  env = sandboxEnv(home, {
    SHELL: '/usr/bin/fish',
    CLAUDE_CODE_SHELL: '/bin/bash',
    PSModulePath: '',
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
  });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function devflow(...args: readonly string[]): string {
  const { status, out } = runDevflow(...args);
  expect(status, out).toBe(0);
  return out;
}

function runDevflow(...args: readonly string[]): { status: number | null; out: string } {
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd: root, env, encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS });
  if (run.error) throw run.error;
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

/** Delete a new file as a Claude Code session does. True if the file went to the trash. */
async function rmGoesToTrash(): Promise<boolean> {
  const victim = path.join(root, 'victim.txt');
  await fs.writeFile(victim, 'keep me');
  const script = path.join(root, 'session.sh');
  await fs.writeFile(script, 'source "$HOME/.bashrc" < /dev/null\nrm -f "$1"\n');
  const run = spawnSync('/bin/bash', [script, victim], { cwd: root, env, encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS });
  if (run.error) throw run.error;
  expect(existsSync(victim), 'rm ran').toBe(false);
  const kept = path.join(trashed, 'victim.txt');
  const found = existsSync(kept);
  await fs.rm(kept, { force: true });
  return found;
}

describe('D-SAFE-DELETE-CLAUDE-SHELL: rm in a Claude Code session', () => {
  const fishFile = (): string => path.join(home, '.config', 'fish', 'functions', 'rm.fish');
  const bashrc = (): string => path.join(home, '.bashrc');

  it('goes to the trash for a fish user, until --disable removes both parts', async () => {
    await fs.writeFile(bashrc(), '# mine\n');
    expect(await rmGoesToTrash(), 'non-vacuity: rm deletes before the setup').toBe(false);

    devflow('safe-delete', '--enable');
    expect(await fs.readFile(fishFile(), 'utf-8')).toContain(START_MARKER);
    expect(await rmGoesToTrash()).toBe(true);
    expect(devflow('safe-delete', '--status')).toMatch(/Claude Code sessions \(bash\): installed/);

    devflow('safe-delete', '--disable');
    expect(existsSync(fishFile())).toBe(false);
    expect(await fs.readFile(bashrc(), 'utf-8')).toBe('# mine\n');
    expect(await rmGoesToTrash()).toBe(false);
  }, 5 * SUBPROCESS_TIMEOUT_MS);

  it('goes to the trash when ~/.bashrc returns early for a non-interactive shell', async () => {
    await fs.writeFile(bashrc(), `${INTERACTIVE_ONLY}export A=1\n`);
    devflow('safe-delete', '--enable');
    expect(await rmGoesToTrash()).toBe(true);
    expect(await fs.readFile(bashrc(), 'utf-8')).toContain(`${INTERACTIVE_ONLY}export A=1\n`);
  }, 3 * SUBPROCESS_TIMEOUT_MS);

  it.each([
    ['a login shell that devflow does not know', '/usr/bin/nu'],
    ['no login shell', ''],
  ])('goes to the trash with %s', async (_label, shell) => {
    env = { ...env, SHELL: shell };
    devflow('safe-delete', '--enable');
    expect(await rmGoesToTrash()).toBe(true);
  }, 3 * SUBPROCESS_TIMEOUT_MS);

  it('goes to the trash after a new init, for a person who has only the fish function', async () => {
    await fs.mkdir(path.dirname(fishFile()), { recursive: true });
    await fs.writeFile(fishFile(), `${START_MARKER}\n# v2\nfunction rm\nend\n# <<< Devflow safe-delete <<<\n`);
    expect(devflow('safe-delete', '--status')).toMatch(/Safe-delete: partly installed/);

    const init = ['init', '--recommended', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge',
      '--no-rules', '--no-hud', '--no-proxy', '--no-compliance', '--security', 'user'];
    const out = devflow(...init);
    expect(out).toContain(`Safe-delete installed to ${bashrc()}`);
    expect(out).toContain(`Safe-delete upgraded in ${fishFile()}`);
    expect(await rmGoesToTrash()).toBe(true);
    expect(devflow(...init)).toContain(`Safe-delete already configured in ${fishFile()} and ${bashrc()}`);
  }, 5 * SUBPROCESS_TIMEOUT_MS);

  it.skipIf(process.getuid?.() === 0)('reports a file it cannot write, changes no byte of it, and still sets up the other', async () => {
    await fs.writeFile(bashrc(), '# mine\n', { mode: 0o444 });
    const { status, out } = runDevflow('safe-delete', '--enable');
    expect(status, out).toBe(1);
    expect(out).toContain(`Could not change ${bashrc()}`);
    expect(await fs.readFile(bashrc(), 'utf-8')).toBe('# mine\n');
    expect(await fs.readFile(fishFile(), 'utf-8')).toContain(START_MARKER);
    expect(devflow('safe-delete', '--status')).toMatch(/Claude Code sessions \(bash\): absent/);
  }, 3 * SUBPROCESS_TIMEOUT_MS);
});
