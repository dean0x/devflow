import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runSessionStart } from '../src/provider-session-start.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';

let devflowDir: string;
const unref = vi.fn();
const spawnRefresh = vi.fn(() => Object.assign(new EventEmitter(), { unref }));
const log = vi.fn(async () => {});
const deps = () => ({ devflowDir, spawnRefresh, log });

beforeEach(() => {
  vi.clearAllMocks();
  devflowDir = mkdtempSync(join(tmpdir(), 'provider-session-start-'));
  writeFileSync(join(devflowDir, 'proxy.json'), '{"enabled":true}');
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(devflowDir, { recursive: true, force: true }); });

it('throttles from a validated snapshot and ignores the mtime of a malformed snapshot', async () => {
  const file = join(devflowDir, 'proxy-provider-state.json');
  writeFileSync(file, JSON.stringify({ schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null, providers: [] }));
  chmodSync(file, 0o600);
  expect(await runSessionStart(deps())).toBe(0);
  expect(spawnRefresh).not.toHaveBeenCalled();
  writeFileSync(file, '{}');
  expect(await runSessionStart(deps())).toBe(0);
  expect(spawnRefresh).toHaveBeenCalledTimes(1);
});

it('suppresses launch when a lock or doctor may own the machine state', async () => {
  await withProxyUpdateLock(devflowDir, { wait: 'none' }, () => runSessionStart(deps()));
  const lock = join(devflowDir, '.proxy-update.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'holder'), 'invalid');
  await runSessionStart(deps());
  rmSync(lock, { recursive: true });
  writeFileSync(join(devflowDir, '.proxy-doctor.json'), JSON.stringify({ v: 1, token: 'b'.repeat(32), phase: 'running',
    ownerPid: process.pid, childPid: process.pid, at: Date.now() }), { mode: 0o600 });
  await runSessionStart(deps());
  expect(spawnRefresh).not.toHaveBeenCalled();
});

it('detaches the recorded CLI sibling through the current Node and a scrubbed environment', async () => {
  vi.stubEnv('NODE_OPTIONS', '--trace-warnings');
  vi.stubEnv('PATH', '/path-with-fake-node');
  const claudeDir = join(devflowDir, 'Claude folder');
  expect(await runSessionStart({ ...deps(), claudeDir })).toBe(0);
  const [[node, [cli], options]] = spawnRefresh.mock.calls as unknown as [[string, string[], { env: NodeJS.ProcessEnv }]];
  expect(node).toBe(process.execPath);
  expect(isAbsolute(cli)).toBe(true);
  expect(options.env.NODE_OPTIONS).toBeUndefined();
  expect(options.env.CLAUDE_CONFIG_DIR).toBeUndefined();
  expect(spawnRefresh).toHaveBeenCalledWith(process.execPath, [expect.stringMatching(/\/cli\.js$/), 'proxy', '--refresh-state', '--if-stale',
    '--claude-config-dir', claudeDir], expect.objectContaining({ detached: true, stdio: 'ignore', cwd: devflowDir }));
  expect(unref).toHaveBeenCalledOnce();
});

it('exits zero and logs a fixed diagnostic on launch failure', async () => {
  spawnRefresh.mockImplementationOnce(() => { throw new Error('inert test detail'); });
  expect(await runSessionStart(deps())).toBe(0);
  expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, '[provider session start] Cannot launch provider refresh.');
});

it('does not import CLI modules or Commander', () => {
  const text = readFileSync(new URL('../src/provider-session-start.ts', import.meta.url), 'utf8');
  expect(text).not.toMatch(/from ['"](?:\.\/cli|commander)/);
});
