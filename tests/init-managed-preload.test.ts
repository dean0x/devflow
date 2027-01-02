import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from './helpers.js';

const preload = join(import.meta.dirname, 'fixtures', 'managed-settings-preload.cjs');
const SUBPROCESS_TIMEOUT_MS = 10_000;

it('stops before it loads the entry point when scratch HOME is missing', () => {
  const home = mkdtempSync(join(tmpdir(), 'devflow-preload-'));
  try {
    const entry = join(home, 'inert.cjs');
    writeFileSync(entry, 'console.error("Entry point loaded"); process.exit(2);');
    const result = spawnSync(process.execPath, ['--require', preload, entry], {
      env: { ...sandboxEnv(home), HOME: '' }, encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe('Init test preload requires an absolute HOME that matches the system home');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, SUBPROCESS_TIMEOUT_MS);

it.each([
  ['fs', 'routes every exported filesystem path to the scratch folder'],
  ['child', 'refuses sudo and managed paths before a child can start'],
  ['non-enumerable', 'routes non-enumerable filesystem methods'],
  ['relative-glob', 'routes glob patterns relative to their cwd'],
  ['native-resolution', 'uses the native resolver for the temp folder'],
  ['sudo-arg', 'refuses sudo in the argument array'],
  ['sudo-shell', 'refuses sudo after a shell separator'],
  ['missing-method', 'refuses a missing filesystem method', 'cannot replace fs.promises.writeFile'],
  ['account-home', 'refuses the account home even under TMPDIR', 'rejects the account home or its parent'],
  ['parent-of-account-home', 'refuses a parent of the account home', 'rejects the account home or its parent'],
] as const)('%s: %s', (probe, _label, error?: string) => {
  const home = mkdtempSync(join(tmpdir(), 'devflow-preload-'));
  try {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, 'fixtures', 'managed-settings-probe.cjs'), probe], {
      cwd: home, env: sandboxEnv(home, { DEVFLOW_TEST_MANAGED_PROBE: '1' }), encoding: 'utf8',
      timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    expect(result.status, result.stderr).toBe(error ? 1 : 0);
    if (error) expect(result.stderr.trim()).toBe(`Init test preload ${error}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, SUBPROCESS_TIMEOUT_MS);

it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('stops init before entry when it cannot set up the redirect', () => {
  const home = mkdtempSync(join(tmpdir(), 'devflow-preload-'));
  try {
    symlinkSync(join(home, 'missing'), join(home, 'managed-settings.json'));
    const tripwire = join(home, 'stop-before-entry.cjs');
    writeFileSync(tripwire, 'console.error("Redirect did not stop the child"); process.exit(2);');
    const result = spawnSync(process.execPath, managedCliArgs(['--require', tripwire, requireBuiltCli(), 'init', '--recommended']), {
      cwd: home, env: sandboxEnv(home), encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe('Init test preload requires a plain scratch managed settings file');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, SUBPROCESS_TIMEOUT_MS);

it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('updates the scratch managed file and keeps its marker when disabled', () => {
  const home = mkdtempSync(join(tmpdir(), 'devflow-preload-'));
  try {
    mkdirSync(join(home, '.claude'));
    const scratch = join(home, 'managed-settings.json');
    writeFileSync(scratch, JSON.stringify({ marker: 'scratch', permissions: { deny: ['Bash(sudo *)'] } }));
    const run = (...args: string[]) => spawnSync(process.execPath, managedCliArgs([requireBuiltCli(), ...args]), {
      cwd: home, env: sandboxEnv(home), encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    const init = run('init', '--recommended');
    expect(init.status, init.stderr).toBe(0);
    expect(JSON.parse(readFileSync(scratch, 'utf8'))).toHaveProperty('permissions.deny');
    const disable = run('security', '--disable');
    expect(disable.status, disable.stderr).toBe(0);
    expect(JSON.parse(readFileSync(scratch, 'utf8'))).toEqual({ marker: 'scratch' });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, SUBPROCESS_TIMEOUT_MS);
