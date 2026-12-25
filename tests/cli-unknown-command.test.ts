/**
 * CLI process-level guard: unknown subcommands must exit non-zero.
 *
 * Spawns dist/cli.js as a real child process so we can observe the actual exit
 * code and stderr output. This covers the regression where Commander's root
 * `.action()` swallowed unknown subcommands (e.g. the removed `devflow list`)
 * and exited 0 instead of emitting an error.
 *
 * Requires a build: `npm run build` first (dist/cli.js is spawned as a subprocess).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { requireBuiltCli, sandboxEnv } from './helpers.js';
import { createSandbox, runCli as runSandboxCli, removeSandbox, readSandbox, diffTree } from './install-snapshot-helpers.js';

const CLI = requireBuiltCli();

function runCli(...args: string[]) {
  return spawnSync('node', [CLI, ...args], {
    encoding: 'utf-8',
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
  });
}

describe('CLI: bare invocation exits 0 with help', () => {
  it('devflow (no args) exits 0 and prints usage', () => {
    const result = runCli();
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toContain('Usage: devflow');
  });

  it('devflow --help names the selected plugins and hides retired commands and flags', () => {
    const sb = createSandbox();
    try {
      const { status, output } = runSandboxCli(sb, ['--help']);
      expect(status).toBe(0);
      expect(output).toContain('Usage: devflow');
      expect(output).toMatch(/^  \$ devflow init +Install selected Devflow plugins$/m);
      expect(output).not.toMatch(/^\s+(?:ambient|memory)\b/m);
      expect(output).not.toMatch(/--(?:ambient|memory)\b/);
    } finally {
      removeSandbox(sb);
    }
  });
});

describe('CLI: unknown subcommand exits 1 with error message', () => {
  it('devflow list (removed command) exits 1', () => {
    const result = runCli('list');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('unknown command');
  });

  it('devflow no-such-cmd exits 1', () => {
    const result = runCli('no-such-cmd');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('unknown command');
  });

  it('error message names the bad subcommand', () => {
    const result = runCli('list');
    expect(result.stderr).toContain("'list'");
  });
});

it('devflow memory on a fresh machine prints only its retirement line and writes nothing', () => {
  const sb = createSandbox();
  try {
    const before = readSandbox(sb);
    const { status, output } = runSandboxCli(sb, ['memory', '--enable']);
    expect(status).toBe(1);
    expect(output.trim()).toBe('devflow memory was removed in 4.0.0. Your files stay in .devflow/memory/. To learn from sessions, run: devflow archive --enable. Then check this project: devflow archive --status');
    expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });
  } finally {
    removeSandbox(sb);
  }
});

describe('CLI: a word that a subcommand does not take exits 1', () => {
  it.each([
    ['hud', '--status'],
    ['knowledge', 'list'],
    ['uninstall', '--dry-run'],
  ])('devflow %s %s with an extra word does not run the command', (...args) => {
    const result = runCli(...args, 'extra-word');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('too many arguments');
    expect(result.stdout).toBe('');
  });
});

describe('CLI: real subcommands are unaffected', () => {
  it('devflow init --help exits 0', () => {
    const result = runCli('init', '--help');
    expect(result.status).toBe(0);
  });

  it('devflow flags --help exits 0', () => {
    const result = runCli('flags', '--help');
    expect(result.status).toBe(0);
  });

  it('devflow rules --help exits 0', () => {
    const result = runCli('rules', '--help');
    expect(result.status).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// #529 (TP-20, TP-21): `devflow learning` became `devflow curation`. There is no alias
// and no pointer command for the old name: the old command and both old init flags
// fail with the argument parser's own unknown error, and say nothing more.
// ---------------------------------------------------------------------------

describe('CLI: the retired devflow learning command and flags fail with the parser\'s unknown error (#529)', () => {
  it('devflow learning exits 1 with an unknown command error naming it', () => {
    const result = runCli('learning');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unknown command 'learning'");
  });

  it.each(['--status', '--list', '--enable', '--disable', '--clear', '--reset', '--configure'])(
    'devflow learning %s exits 1 and runs nothing',
    (flag) => {
      const result = runCli('learning', flag);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/unknown (command|option)/);
      expect(result.stdout).toBe('');
    },
  );

  it('devflow learning prints no pointer to the new name (no alias, no pointer command)', () => {
    const result = runCli('learning');
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/curation/i);
  });

  it.each(['--learning', '--no-learning'])('devflow init %s exits 1 with an unknown option error', (flag) => {
    const result = runCli('init', flag);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`unknown option '${flag}'`);
  });

  it('the root help lists curation and not devflow learning', () => {
    const result = runCli('--help');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^\s+curation\b/m);
    expect(result.stdout).not.toMatch(/^\s+learning\b/m);
  });
});

describe('CLI: the curation forms exit 0 (#529)', () => {
  let home: string;
  let cwd: string;

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'df-curation-cli-home-')));
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'df-curation-cli-cwd-')));
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  function runIn(...args: string[]) {
    return spawnSync('node', [CLI, ...args], { encoding: 'utf-8', cwd, env: sandboxEnv(home), timeout: 60_000 });
  }

  it('devflow curation --help exits 0', () => {
    expect(runIn('curation', '--help').status).toBe(0);
  });

  it('devflow curation --status exits 0 and names the new feature word', () => {
    const result = runIn('curation', '--status');
    expect(result.status).toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain('Curation: enabled');
  });

  it('devflow init --help lists --curation and --no-curation, and not the old pair', () => {
    const result = runIn('init', '--help');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('--curation');
    expect(result.stdout).toContain('--no-curation');
    expect(result.stdout).not.toMatch(/--(no-)?learning/);
  });
});

it('devflow ambient on a fresh machine prints only its retirement line and writes nothing', () => {
  const sb = createSandbox();
  try {
    const before = readSandbox(sb);
    const { status, output } = runSandboxCli(sb, ['ambient', '--disable']);
    expect(status).toBe(1);
    expect(output.trim()).toBe('devflow ambient was removed in 4.0.0. Start a workflow with its command, for example /devflow:plan');
    expect(diffTree(before, readSandbox(sb))).toEqual({ added: [], modified: [], removed: [] });
  } finally {
    removeSandbox(sb);
  }
});
