import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runSessionStart, type SessionStartDeps } from '../src/provider-session-start.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import * as identity from '../src/core/relay-identity.js';
import * as proxyState from '../src/core/proxy-state.js';
import { readProviderState, writeProviderState, PROVIDER_STATE_FILE, type ProviderNotice } from '../src/core/provider-state-file.js';
import { proxyCommand } from '../src/cli/commands/proxy.js';
import * as upgrade from '../src/core/relay-upgrade.js';
import { writeFileAtomicExclusive } from '../src/core/fs-atomic.js';

let devflowDir: string;
const unref = vi.fn();
const spawnRefresh = vi.fn(() => Object.assign(new EventEmitter(), { unref }));
const log = vi.fn(async () => {});
const deps = () => ({ devflowDir, spawnRefresh, log });

beforeEach(() => {
  vi.clearAllMocks();
  devflowDir = mkdtempSync(join(tmpdir(), 'provider-session-start-'));
  writeFileSync(join(devflowDir, 'proxy.json'), '{"enabled":true,"port":49123,"binPath":"/fixture"}');
  vi.spyOn(identity, 'verifyRelayIdentity').mockResolvedValue({ ok: false, error: 'absent' });
  vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true,
    value: { binPath: '/fixture', npxWarning: false, version: '0.14.0' } });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(devflowDir, { recursive: true, force: true }); });

function runningRelay(version: string, hasIdentity = true): identity.RelayProbe {
  return { ok: true, value: {
    version, relayClass: identity.classifyRelayVersion(version, hasIdentity),
    ...(hasIdentity ? { pid: 123, nonce: 'a'.repeat(32) } : {}),
  } };
}

it.each([
  ['0.13.0', false, '0.14.0', true],
  ['0.14.0', true, '0.15.0', true],
  ['0.14.0', true, '0.14.0', true],
  ['0.15.0', false, '0.15.0', true],
  ['0.15.0', true, '0.14.0', false],
  ['0.15.0', true, '0.15.0', false],
  ['0.16.0', true, '0.15.0', false],
] as const)('prints at most one restart line before a throttled refresh (%s, has identity: %s, installed: %s)', async (version, hasIdentity, installed, hint) => {
  vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay(version, hasIdentity));
  vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true, value: { binPath: '/fixture', npxWarning: false, version: installed } });
  const print = vi.fn();
  await publish(Date.now(), null);
  const files = readdirSync(devflowDir);
  const before = files.map(file => readFileSync(join(devflowDir, file)));

  expect(await runSessionStart({ ...deps(), print })).toBe(0);

  expect(print.mock.calls.flat().join('').trim()).toBe(hint ?
    'Restart external model routing: devflow proxy --disable, then devflow proxy --enable.' : '');
  expect(identity.verifyRelayIdentity).toHaveBeenCalledOnce();
  expect(spawnRefresh).not.toHaveBeenCalled();
  expect(readdirSync(devflowDir)).toEqual(files);
  expect(files.map(file => readFileSync(join(devflowDir, file)))).toEqual(before);
});

it.each(['free', '0.14 without handover', 'update-lock', 'spawn-lock', 'failed', 'unsafe', 'no reservation access', 'reserved', 'new-version'] as const)(
  'checks handover before the snapshot throttle (%s)', async condition => {
    const installed = condition === 'new-version' ? '0.17.0' : '0.16.0';
    const legacy = condition === '0.14 without handover';
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay(legacy ? '0.14.9' : '0.15.0'));
    vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true,
      value: { binPath: '/fixture', npxWarning: false, version: installed } });
    await publish(Date.now(), null);
    if (condition === 'spawn-lock') mkdirSync(join(devflowDir, '.proxy-spawn.lock'));
    if (['failed', 'unsafe', 'reserved', 'new-version'].includes(condition)) {
      writeFileSync(join(devflowDir, 'proxy-relay-upgrade.json'), JSON.stringify({
        pair: { running: '0.15.0', installed: '0.16.0' }, state: condition === 'reserved' ? 'reserved' : 'failed', at: Date.now(),
      }), { mode: condition === 'unsafe' ? 0o644 : 0o600 });
    }
    const print = vi.fn();
    const run = () => runSessionStart({ ...deps(), print });
    if (condition === 'no reservation access') chmodSync(devflowDir, 0o500);
    try {
      if (condition === 'update-lock') {
        const result = await withProxyUpdateLock(devflowDir, { wait: 'none' }, run);
        expect(result.ok).toBe(true);
      } else await run();
    } finally {
      if (condition === 'no reservation access') chmodSync(devflowDir, 0o700);
    }

    if (condition === 'free' || condition === 'new-version') {
      expect(spawnRefresh).toHaveBeenCalledOnce();
      expect(print).not.toHaveBeenCalled();
    } else {
      expect(spawnRefresh).not.toHaveBeenCalled();
      if (condition === 'reserved') expect(print).not.toHaveBeenCalled();
      else expect(print).toHaveBeenCalledExactlyOnceWith('Restart external model routing: devflow proxy --disable, then devflow proxy --enable.');
    }
  });

it('gives the session-start probe one 2 s budget and shows a hint if health does not reply', async () => {
  vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: false, error: 'unreadable' });
  await publish(Date.now(), null);
  const print = vi.fn();

  expect(await runSessionStart({ ...deps(), print })).toBe(0);

  expect(identity.verifyRelayIdentity).toHaveBeenCalledExactlyOnceWith(49123, undefined, 2_000);
  expect(print).toHaveBeenCalledExactlyOnceWith('Restart external model routing: devflow proxy --disable, then devflow proxy --enable.');
  expect(spawnRefresh).not.toHaveBeenCalled();
});

it('prints no restart line on a cold start, but one for an unproved listener or another path', async () => {
  await publish(Date.now(), null);
  const results: string[][] = [];
  for (const [error, binPath] of [['absent', '/fixture'], ['foreign', '/fixture'], ['absent', '/other']] as const) {
    writeFileSync(join(devflowDir, 'proxy.json'), JSON.stringify({ enabled: true, port: 49123, binPath }));
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: false, error });
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    results.push(print.mock.calls.flat());
  }
  const restartLine = 'Restart external model routing: devflow proxy --disable, then devflow proxy --enable.';
  expect(results).toEqual([[], [restartLine], [restartLine]]);
});

it('shows the restart line when a busy update lock prevents refresh', async () => {
  vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.15.0'));
  vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true, value: { binPath: '/fixture', npxWarning: false, version: '0.16.0' } });
  const print = vi.fn();
  await withProxyUpdateLock(devflowDir, { wait: 'none' }, () => runSessionStart({ ...deps(), print }));
  expect(print.mock.calls.flat().join('').trim()).toBe('Restart external model routing: devflow proxy --disable, then devflow proxy --enable.');
  expect(spawnRefresh).not.toHaveBeenCalled();
});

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

it('suppresses launch and keeps the snapshot byte-identical when a lock or doctor owns the state', async () => {
  await publish(Date.now() - 120_000, null);
  const file = join(devflowDir, 'proxy-provider-state.json');
  const before = readFileSync(file);
  const locked = await withProxyUpdateLock(devflowDir, { wait: 'none' }, () => runSessionStart(deps()));
  expect(locked).toEqual({ ok: true, value: 0 });
  expect(readFileSync(file)).toEqual(before);
  const lock = join(devflowDir, '.proxy-update.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'holder'), 'invalid');
  expect(await runSessionStart(deps())).toBe(0);
  expect(readFileSync(file)).toEqual(before);
  rmSync(lock, { recursive: true });
  writeFileSync(join(devflowDir, '.proxy-doctor.json'), JSON.stringify({ v: 1, token: 'b'.repeat(32), phase: 'running',
    ownerPid: process.pid, childPid: process.pid, at: Date.now() }), { mode: 0o600 });
  expect(await runSessionStart(deps())).toBe(0);
  expect(readFileSync(file)).toEqual(before);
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
  expect(spawnRefresh).toHaveBeenCalledWith(process.execPath, [expect.stringMatching(/\/cli\.js$/), 'proxy', '--refresh-state', '--background-refresh', '--if-stale',
    '--claude-config-dir', claudeDir], expect.objectContaining({ detached: true, stdio: 'ignore', cwd: devflowDir }));
  expect(unref).toHaveBeenCalledOnce();
});

it('exits zero and logs a fixed diagnostic on launch failure', async () => {
  spawnRefresh.mockImplementationOnce(() => { throw new Error('inert test detail'); });
  expect(await runSessionStart(deps())).toBe(0);
  expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, '[provider session start] Cannot launch provider refresh.');
});

const claimDir = () => join(devflowDir, '.proxy-notice-seen');
const occurrence = (at: number, suffix = 'a') => `${at.toString(36)}-${suffix.repeat(16)}`;
const fallBack = (id: string): ProviderNotice => ({ occurrence: id, items: [{ kind: 'fell-back', provider: 'kimi', agents: 2 }] });

async function publish(resultAt: number, notice: ProviderNotice | null, dir = devflowDir) {
  const wrote = await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeProviderState(handle, {
    schema: 1, checkStatus: 'ok', resultAt, pendingSince: null, providers: [], notice,
  }));
  expect(wrote).toEqual({ ok: true, value: { ok: true, value: undefined } });
}

it('prints one notice for two parallel starts and creates private claims', async () => {
  const now = Date.now();
  const id = occurrence(now);
  const print = vi.fn();
  await publish(now, { occurrence: id, items: [
    { kind: 'turned-on', provider: 'cursor', agents: 0 },
    { kind: 'written-back', provider: 'gemini', agents: 1 },
    { kind: 'fell-back', provider: 'kimi', agents: 2 },
  ] });

  await Promise.all([runSessionStart({ ...deps(), print }), runSessionStart({ ...deps(), print })]);
  await runSessionStart({ ...deps(), print });

  expect(print).toHaveBeenCalledExactlyOnceWith([
    'Cursor is on. To turn it off, run devflow proxy --provider cursor --off.',
    'Gemini: The saved model is active for 1 agent. To turn it off, run devflow proxy --provider gemini --off.',
    'Kimi: 2 agents use their default model. Kimi is turned off.',
  ].join('\n'));
  expect(statSync(claimDir()).mode & 0o777).toBe(0o700);
  expect(statSync(join(claimDir(), id)).mode & 0o777).toBe(0o700);
  expect(spawnRefresh).not.toHaveBeenCalled();
});

it('shows a recurring problem after an unseen clear and refuses a delayed old reader', async () => {
  const now = Date.now();
  const oldId = occurrence(now - 2);
  const currentId = occurrence(now);
  const print = vi.fn();
  await publish(now - 2, fallBack(oldId));
  await runSessionStart({ ...deps(), print });
  let markObserved = () => {};
  let resume = () => {};
  const observed = new Promise<void>(resolve => { markObserved = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  const delayed = runSessionStart({ ...deps(), print, readSnapshot: async dir => {
    const older = readProviderState(dir);
    markObserved();
    await paused;
    return older;
  } });

  try {
    await Promise.race([observed, delayed]);
    expect(existsSync(join(claimDir(), oldId))).toBe(true);
    await publish(now - 1, null);
    await publish(now, fallBack(currentId));
    await runSessionStart({ ...deps(), print });
    expect(readdirSync(claimDir())).toEqual([currentId]);
  } finally {
    resume();
    await delayed;
  }
  expect(print).toHaveBeenCalledTimes(2);
  expect(readdirSync(claimDir())).toEqual([currentId]);
});

it('claims the notice and preserves installed state byte for byte at refresh launch', async () => {
  const at = Date.now() - 61_000;
  const id = occurrence(at);
  await publish(at, fallBack(id));
  vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.15.0'));
  vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true,
    value: { binPath: '/fixture', npxWarning: false, version: '0.17.0' } });
  const claudeDir = join(devflowDir, 'client');
  const agents = join(claudeDir, 'agents', 'devflow');
  mkdirSync(agents, { recursive: true, mode: 0o700 });
  const agentFiles = ['code', 'review'].map(name => join(agents, `${name}.md`));
  for (const file of agentFiles) writeFileSync(file, '---\nmodel: sonnet\n---\n');
  writeFileSync(join(devflowDir, 'proxy.pid'), '123\n', { mode: 0o600 });
  writeFileSync(join(devflowDir, 'proxy-routing.json'), '{"port":49123}\n', { mode: 0o600 });
  const recordPath = join(devflowDir, upgrade.RELAY_UPGRADE_FILE);
  const prior = { pair: { running: '0.15.0', installed: '0.16.0' }, state: 'failed', at };
  expect(await writeFileAtomicExclusive(recordPath, JSON.stringify(prior), { exactMode: 0o600 }, () => true)).toBe(true);
  expect(upgrade.readRelayUpgradeAttempt(devflowDir, runningRelay('0.15.0'), { binPath: '/fixture', version: '0.16.0' })).toBe('failed');
  const files = ['proxy.json', 'proxy.pid', 'proxy-routing.json', PROVIDER_STATE_FILE, upgrade.RELAY_UPGRADE_FILE]
    .map(name => join(devflowDir, name)).concat(agentFiles);
  const snapshot = () => files.map(file => readFileSync(file));
  const before = snapshot();
  const print = vi.fn();
  const atLaunch = vi.fn(() => ({ files: snapshot(), notices: print.mock.calls.length, claims: readdirSync(claimDir()) }));
  spawnRefresh.mockImplementationOnce(() => { atLaunch(); return Object.assign(new EventEmitter(), { unref }); });

  expect(await runSessionStart({ ...deps(), claudeDir, print })).toBe(0);

  expect(spawnRefresh).toHaveBeenCalledOnce();
  expect(atLaunch).toHaveReturnedWith({ files: before, notices: 1, claims: [id] });
  expect(snapshot()).toEqual(before);
  expect(log).not.toHaveBeenCalled();
});

it('prints one restart line after the detached refresh writes a failed handover', async () => {
  vi.stubEnv('HOME', devflowDir);
  const dir = join(devflowDir, '.devflow');
  mkdirSync(dir, { mode: 0o700 });
  const port = 49123;
  const configPath = join(dir, 'proxy-routing.json');
  const installed = { binPath: '/fixture', version: '0.16.0', npxWarning: false };
  const bound = { version: '0.15.0', pid: 123, nonce: 'a'.repeat(32) };
  const probe = runningRelay(bound.version);
  const identify = vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(probe);
  const resolveBin = vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true, value: installed });
  const runRestart = vi.fn(async () => ({ code: 1, stdout: '' }));
  const runUpgrade = upgrade.runRelayUpgradeLocked;
  vi.spyOn(upgrade, 'runRelayUpgradeLocked').mockImplementation(handle => runUpgrade(handle, {
    ...upgrade.realDeps, identify, resolveBin, runRestart,
    validConfig: async () => true, proveOwner: async () => ({ ok: true, value: { kind: 'bound', ...bound } }),
  }));
  const claudeDir = join(dir, 'client');
  writeFileSync(join(dir, 'proxy.json'), JSON.stringify(proxyState.buildProxyState({ enabled: true, port, configPath, binPath: installed.binPath })), { mode: 0o600 });
  writeFileSync(configPath, JSON.stringify({ port }), { mode: 0o600 });
  writeFileSync(join(dir, 'proxy.pid'), `${bound.pid}\n`, { mode: 0o600 });
  await publish(Date.now(), null, dir);
  const attempt = () => upgrade.readRelayUpgradeAttempt(dir, probe, installed);
  const print = vi.fn();
  const jobs: Promise<unknown>[] = [];
  const launch = vi.fn<NonNullable<SessionStartDeps['spawnRefresh']>>((_file, [, command, ...args]) => {
    if (command === 'proxy') jobs.push(proxyCommand.parseAsync([...args], { from: 'user' }));
    return Object.assign(new EventEmitter(), { unref });
  });
  const run = () => runSessionStart({ ...deps(), devflowDir: dir, claudeDir, print, spawnRefresh: launch });

  expect(attempt()).toBe('none');
  await run();
  await Promise.all(jobs);
  expect(launch).toHaveBeenCalledOnce();
  expect(unref).toHaveBeenCalledOnce();
  expect(runRestart).toHaveBeenCalledOnce();
  expect(attempt()).toBe('failed');
  expect(print).not.toHaveBeenCalled();

  await run();
  expect(print).toHaveBeenCalledExactlyOnceWith('Restart external model routing: devflow proxy --disable, then devflow proxy --enable.');
  expect(launch).toHaveBeenCalledOnce();
});

it('prunes at most 64 entries and leaves same-time and newer claims in place', async () => {
  const now = Date.now();
  const id = occurrence(now - 1);
  const keep = [occurrence(now), occurrence(now - 1, 'b'), 'not-an-occurrence'];
  mkdirSync(claimDir(), { mode: 0o700 });
  for (const name of keep) mkdirSync(join(claimDir(), name), { mode: 0o700 });
  for (let index = 2; index <= 67; index++) mkdirSync(join(claimDir(), occurrence(now - index)), { mode: 0o700 });
  await publish(now, fallBack(id));

  const print = vi.fn();
  await runSessionStart({ ...deps(), print });

  expect(print).toHaveBeenCalledOnce();
  const remaining = readdirSync(claimDir());
  expect(remaining).toEqual(expect.arrayContaining([id, ...keep]));
  expect(remaining.length).toBeGreaterThanOrEqual(keep.length + 1 + 66 - 64);
  expect(remaining.length).toBeLessThan(keep.length + 1 + 66);
});

it.each(['free text', 'unknown kind'])('rejects a notice with %s and logs once', async kind => {
  const now = Date.now();
  const notice = fallBack(occurrence(now));
  const items = kind === 'free text' ? [{ ...notice.items[0], text: 'inert text' }] : [{ ...notice.items[0], kind: 'bogus' }];
  writeFileSync(join(devflowDir, 'proxy-provider-state.json'), JSON.stringify({
    schema: 1, resultAt: now, checkStatus: 'ok', pendingSince: null, providers: [], notice: { ...notice, items },
  }), { mode: 0o600 });

  const print = vi.fn();
  expect(await runSessionStart({ ...deps(), print })).toBe(0);
  expect(print).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, '[provider session start] Invalid provider state.');
  expect(existsSync(claimDir())).toBe(false);
});

it.each([
  { kind: 'linked', mode: null },
  { kind: 'group-writable', mode: 0o770 },
  { kind: 'sticky', mode: 0o1700 },
])('does not claim through a $kind claim folder', async ({ mode }) => {
  const now = Date.now();
  const outside = join(devflowDir, 'other');
  mkdirSync(outside, { mode: 0o700 });
  if (mode === null) symlinkSync(outside, claimDir());
  else {
    mkdirSync(claimDir(), { mode: 0o700 });
    chmodSync(claimDir(), mode);
  }
  await publish(now, fallBack(occurrence(now)));

  const print = vi.fn();
  expect(await runSessionStart({ ...deps(), print })).toBe(0);
  expect(print).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledOnce();
  expect(readdirSync(claimDir())).toEqual([]);
});

it('does not import CLI modules or Commander', () => {
  const text = readFileSync(new URL('../src/provider-session-start.ts', import.meta.url), 'utf8');
  expect(text).not.toMatch(/from ['"](?:\.\/cli|commander)/);
});
