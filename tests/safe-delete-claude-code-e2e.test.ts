/**
 * The safe-delete function in the shell that Claude Code uses (D-SAFE-DELETE-CLAUDE-SHELL).
 *
 * Claude Code runs its commands in zsh or bash, whatever the login shell is. It
 * starts a non-interactive shell and sources ~/.zshrc or ~/.bashrc. These tests
 * run the built CLI with a scratch HOME, then source the startup file the same
 * way and run `rm`. The zsh cases need a zsh on the machine.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from './helpers.js';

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
  const run = spawnSync(process.execPath, managedCliArgs([CLI, ...args]), { cwd: root, env, encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS });
  if (run.error) throw run.error;
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

/** Delete a new file as a Claude Code session does. True if the file went to the trash. */
async function rmGoesToTrash(shell: 'bash' | 'zsh' = 'bash', sources = 1): Promise<boolean> {
  const victim = path.join(root, 'victim.txt');
  await fs.writeFile(victim, 'keep me');
  const script = path.join(root, 'session.sh');
  await fs.writeFile(script, `${`source "$HOME/.${shell}rc" < /dev/null\n`.repeat(sources)}rm -f "$1"\n`);
  const run = spawnSync(`/bin/${shell}`, [script, victim], { cwd: root, env, encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS });
  if (run.error) throw run.error;
  expect(run.stderr, 'the startup file has no error').toBe('');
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

  for (const shell of ['bash', 'zsh'] as const) it.skipIf(!existsSync(`/bin/${shell}`))(`goes to the trash in ${shell} when the file has an rm alias and is read twice`, async () => {
    env = { ...env, CLAUDE_CODE_SHELL: `/bin/${shell}` };
    // Bash expands aliases in a script only with this option. Zsh always does.
    const setup = shell === 'bash' ? 'shopt -s expand_aliases\n' : '';
    await fs.writeFile(path.join(home, `.${shell}rc`), `${setup}alias rm='rm -i'\n`);
    devflow('safe-delete', '--enable');
    expect(await rmGoesToTrash(shell, 2)).toBe(true);
  }, 3 * SUBPROCESS_TIMEOUT_MS);

  it.skipIf(!existsSync('/bin/zsh'))('goes to the trash when ~/.zshrc returns early for a non-interactive shell', async () => {
    env = { ...env, CLAUDE_CODE_SHELL: '/bin/zsh' };
    await fs.writeFile(path.join(home, '.zshrc'), '[[ -o interactive ]] || return\n');
    devflow('safe-delete', '--enable');
    expect(await rmGoesToTrash('zsh')).toBe(true);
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
    expect(out).toContain('Changed outside Claude Code: ~/.bashrc.');
    expect(out).toContain('Safe-delete upgraded in ~/.config/fish/functions/rm.fish.');
    expect(await rmGoesToTrash()).toBe(true);
    expect(devflow(...init, '--verbose')).toContain('Safe-delete already configured in ~/.config/fish/functions/rm.fish and ~/.bashrc');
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
