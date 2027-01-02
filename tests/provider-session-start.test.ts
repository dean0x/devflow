import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { launchRefreshAfterInit, runSessionStart, type SessionStartDeps } from '../src/provider-session-start.js';
import { modelCacheDir, writeCache } from '../src/core/cache.js';
import { modelPayload, modelRow } from './fixtures/model-catalog.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import * as locks from '../src/core/proxy-update-lock.js';
import { PINNED_RELAY_VERSION } from '../src/core/relay-facts.js';
import * as holdFile from '../src/core/relay-hold-file.js';
import * as identity from '../src/core/relay-identity.js';
import * as proxyState from '../src/core/proxy-state.js';
import * as privateFolder from '../src/core/private-folder.js';
import { readProviderState, writeProviderState, PROVIDER_STATE_FILE, type ProviderNotice } from '../src/core/provider-state-file.js';
import * as upgrade from '../src/core/relay-upgrade.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from './helpers.js';

const { agentModels, readAgentMapping, readHeldCount } = vi.hoisted(() => ({
  agentModels: { loaded: false },
  readAgentMapping: vi.fn<typeof import('../src/core/agent-models.js').readAgentMapping>(),
  readHeldCount: vi.fn<typeof import('../src/core/agent-models.js').readHeldCount>(),
}));
vi.mock(import('../src/core/agent-models.js'), async importOriginal => {
  agentModels.loaded = true;
  const actual = await importOriginal();
  return { ...actual, readAgentMapping: readAgentMapping.mockImplementation(actual.readAgentMapping),
    readHeldCount: readHeldCount.mockImplementation(actual.readHeldCount) };
});

const loadedAtImport = agentModels.loaded;
let devflowDir: string;
let refreshChild: ChildProcess | undefined;
let relayStub: Server | undefined;
const unref = vi.fn();
const spawnRefresh = vi.fn<NonNullable<SessionStartDeps['spawnRefresh']>>(() => Object.assign(new EventEmitter(), { unref }));
const log = vi.fn(async () => {});
const deps = () => ({ devflowDir, spawnRefresh, log, print: vi.fn() });

// A local detached run took 330 ms. Allow for cold Node starts and the listener PID probe.
const REFRESH_EXIT_POLLS = 150;
const REFRESH_TEST_TIMEOUT_MS = 20_000;

beforeEach(() => {
  vi.clearAllMocks();
  devflowDir = mkdtempSync(join(tmpdir(), 'provider-session-start-'));
  writeFileSync(join(devflowDir, 'proxy.json'), JSON.stringify({
    enabled: true, port: 49123, binPath: '/fixture', configPath: join(devflowDir, 'proxy-routing.json'),
  }));
  vi.spyOn(identity, 'verifyRelayIdentity').mockResolvedValue({ ok: false, error: 'absent' });
  vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true,
    value: { binPath: '/fixture', npxWarning: false, version: '0.14.0' } });
});

async function waitForExit(child: ChildProcess, polls: number): Promise<boolean> {
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  for (let poll = 0; poll < polls && !exited(); poll++) await delay(100);
  return exited();
}

afterEach(async () => {
  try {
    if (refreshChild?.pid !== undefined && refreshChild.exitCode === null && refreshChild.signalCode === null) {
      // Only this test's detached process group can contain its restart stub and PID probe.
      try {
        process.kill(-refreshChild.pid, 'SIGKILL');
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
      }
      expect(await waitForExit(refreshChild, 30)).toBe(true);
    }
  } finally {
    refreshChild = undefined;
    if (relayStub !== undefined) {
      const listener = relayStub;
      relayStub = undefined;
      await new Promise<void>(resolve => {
        listener.close(() => resolve());
        listener.closeAllConnections();
      });
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(devflowDir, { recursive: true, force: true });
  }
});

function runningRelay(version: string, hasIdentity = true): identity.RelayProbe {
  return { ok: true, value: {
    version, relayClass: identity.classifyRelayVersion(version, hasIdentity, '0.15.0'),
    ...(hasIdentity ? { pid: 123, nonce: 'a'.repeat(32) } : {}),
  } };
}

function setHeldMapping(count: number, gemini = false): void {
  const agents = Object.fromEntries(Array.from({ length: count }, (_, i) => [`agent-${i}`, { model: 'kimi:k2' }]));
  if (gemini) agents.gemini = { model: 'gemini:fixture' };
  writeFileSync(join(devflowDir, 'agent-models.json'), JSON.stringify({ version: 1, agents }), { mode: 0o600 });
}

function holdProbe(version = '0.14.0', pid = 123): identity.RelayProbe {
  return { ok: true, value: { pid, version, nonce: 'a'.repeat(32), relayClass: identity.classifyRelayVersion(version, true) } };
}

const pictureNotice = 'External model routing now sends pictures, also from earlier turns, to OpenAI when a request uses a Codex model or fallback. To stop this for Devflow agents and fallbacks, run devflow proxy --provider codex --off, then start a new session. Your own agents and rules do not change.';
const geminiNotice = 'External model routing no longer offers Gemini. Agents set to Gemini use their default model. To choose another model, run devflow agents, then start a new session.';
const fixedClaims = ['codex-pictures-v1', 'gemini-removed-v1', 'cursor-removed-v1'];

function seedRoutingClaims(dir = devflowDir): void {
  for (const name of fixedClaims) mkdirSync(join(dir, '.proxy-notice-seen', name), { recursive: true, mode: 0o700 });
}

it.each(['up', 'down'] as const)('prints the picture notice once before refresh decisions with the port %s', async port => {
  const print = vi.fn();
  const atProbe = vi.fn(() => print.mock.calls.flat());
  vi.mocked(identity.verifyRelayIdentity).mockImplementation(async () => {
    atProbe();
    return port === 'up' ? holdProbe(PINNED_RELAY_VERSION) : { ok: false, error: 'absent' };
  });
  if (port === 'down') await publish(Date.now(), null);

  expect(await runSessionStart({ ...deps(), print })).toBe(0);
  expect(await runSessionStart({ ...deps(), print })).toBe(0);
  expect(atProbe).toHaveNthReturnedWith(1, [pictureNotice]);
  expect(print).toHaveBeenCalledExactlyOnceWith(pictureNotice);
  expect(spawnRefresh).toHaveBeenCalledTimes(port === 'up' ? 2 : 0);
  if (port === 'up') expect(print).toHaveBeenCalledBefore(spawnRefresh);
});

it('still launches refresh when a picture notice cannot be claimed', async () => {
  writeFileSync(claimDir(), 'not a folder');
  const print = vi.fn();
  expect(await runSessionStart({ ...deps(), print })).toBe(0);
  expect(await runSessionStart({ ...deps(), print })).toBe(0);
  expect(print.mock.calls).toEqual([[pictureNotice], [pictureNotice]]);
  expect(spawnRefresh).toHaveBeenCalledTimes(2);
});

it('probes once and loads no mapping or hold lock for a capable relay without a record', async () => {
  seedRoutingClaims();
  const takeLock = vi.spyOn(locks, 'withProxyUpdateLock');
  vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(holdProbe(PINNED_RELAY_VERSION));
  const wasLoaded = agentModels.loaded;
  const print = vi.fn();
  await runSessionStart({ ...deps(), print });
  expect(identity.verifyRelayIdentity).toHaveBeenCalledExactlyOnceWith(49123, undefined, 2_000);
  expect(loadedAtImport).toBe(false);
  expect(agentModels.loaded).toBe(wasLoaded);
  expect(readAgentMapping).not.toHaveBeenCalled();
  expect(readHeldCount).not.toHaveBeenCalled();
  expect(takeLock).not.toHaveBeenCalled();
  expect(print).not.toHaveBeenCalled();
  expect(spawnRefresh).toHaveBeenCalledOnce();
});

it.each([
  ['0.13.0', false, '0.14.0', true],
  ['0.14.0', false, '0.15.0', true],
  ['0.14.0', true, '0.14.0', true],
  ['0.15.0', false, '0.15.0', true],
  ['0.15.0', true, '0.14.0', false],
  ['0.15.0', true, '0.15.0', false],
  ['0.16.0', true, '0.15.0', false],
] as const)('prints at most one restart line before a throttled refresh (%s, has identity: %s, installed: %s)', async (version, hasIdentity, installed, hint) => {
  seedRoutingClaims();
  vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay(version, hasIdentity));
  vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true, value: { binPath: '/fixture', npxWarning: false, version: installed } });
  const print = vi.fn();
  await publish(Date.now(), null);
  const files = regularStateFiles();
  const before = files.map(file => readFileSync(join(devflowDir, file)));

  expect(await runSessionStart({ ...deps(), print })).toBe(0);

  expect(print.mock.calls.flat().join('').trim()).toBe(hint ?
    'Restart external model routing: devflow proxy --disable, then devflow proxy --enable.' : '');
  expect(identity.verifyRelayIdentity).toHaveBeenCalledOnce();
  expect(spawnRefresh).not.toHaveBeenCalled();
  expect(regularStateFiles()).toEqual(files);
  expect(files.map(file => readFileSync(join(devflowDir, file)))).toEqual(before);
});

it.each(['free', '0.14 cold swap', 'update-lock', 'spawn-lock', 'failed', 'unsafe', 'no reservation access', 'reserved', 'new-version'] as const)(
  'checks handover before the snapshot throttle (%s)', async condition => {
    seedRoutingClaims();
    const installed = condition === 'new-version' ? '0.17.0' : '0.16.0';
    const legacy = condition === '0.14 cold swap';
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

    if (condition === 'free' || condition === 'new-version' || legacy) {
      expect(spawnRefresh).toHaveBeenCalledOnce();
      expect(print).not.toHaveBeenCalled();
    } else {
      expect(spawnRefresh).not.toHaveBeenCalled();
      if (condition === 'reserved') expect(print).not.toHaveBeenCalled();
      else expect(print).toHaveBeenCalledExactlyOnceWith('Restart external model routing: devflow proxy --disable, then devflow proxy --enable.');
    }
  });

it('gives the session-start probe one 2 s budget and shows a hint if health does not reply', async () => {
  seedRoutingClaims();
  vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: false, error: 'unreadable' });
  await publish(Date.now(), null);
  const print = vi.fn();

  expect(await runSessionStart({ ...deps(), print })).toBe(0);

  expect(identity.verifyRelayIdentity).toHaveBeenCalledExactlyOnceWith(49123, undefined, 2_000);
  expect(print).toHaveBeenCalledExactlyOnceWith('Restart external model routing: devflow proxy --disable, then devflow proxy --enable.');
  expect(spawnRefresh).not.toHaveBeenCalled();
});

it('prints no restart line on a cold start, but one for an unproved listener or another path', async () => {
  seedRoutingClaims();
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
  seedRoutingClaims();
  vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.15.0'));
  vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true, value: { binPath: '/fixture', npxWarning: false, version: '0.16.0' } });
  const print = vi.fn();
  await withProxyUpdateLock(devflowDir, { wait: 'none' }, () => runSessionStart({ ...deps(), print }));
  expect(print.mock.calls.flat().join('').trim()).toBe('Restart external model routing: devflow proxy --disable, then devflow proxy --enable.');
  expect(spawnRefresh).not.toHaveBeenCalled();
});

describe('reset of files that name the removed Cursor route at session start', () => {
  const old = '---\nname: Code\nmodel: grok\n---\n';
  const shipped = '---\nname: Code\nmodel: sonnet\neffort: high\n---\n';
  const install = (claudeDir: string, name = 'code') => {
    const folder = join(claudeDir, 'agents', 'devflow');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${name}.md`), old);
    return join(folder, `${name}.md`);
  };
  let claudeDir: string;
  beforeEach(() => {
    seedRoutingClaims();
    claudeDir = join(devflowDir, 'client');
  });

  it('resets an old file before the refresh launch while no relay runs', async () => {
    const file = install(claudeDir);
    const atLaunch: string[] = [];
    spawnRefresh.mockImplementationOnce(() => {
      atLaunch.push(readFileSync(file, 'utf8'));
      return Object.assign(new EventEmitter(), { unref });
    });
    expect(await runSessionStart({ ...deps(), claudeDir })).toBe(0);
    expect(atLaunch).toEqual([shipped]);
    expect(log).not.toHaveBeenCalled();
  });

  it('resets an old file while the refresh is throttled', async () => {
    const file = install(claudeDir);
    await publish(Date.now(), null);
    await runSessionStart({ ...deps(), claudeDir });
    expect(spawnRefresh).not.toHaveBeenCalled();
    expect(readFileSync(file, 'utf8')).toBe(shipped);
  });

  it.each([['', false], ['relative/client', false], [undefined, false], ['', true]])(
    'uses the default folder with the argument %j (CLAUDE_CONFIG_DIR set: %s)', async (argument, configured) => {
      const home = join(devflowDir, 'home');
      vi.stubEnv('HOME', home);
      vi.stubEnv('USERPROFILE', home);
      vi.stubEnv('CLAUDE_CONFIG_DIR', configured ? claudeDir : '');
      const file = install(configured ? claudeDir : join(home, '.claude'));
      await runSessionStart({ ...deps(), claudeDir: argument });
      expect(readFileSync(file, 'utf8')).toBe(shipped);
    });

  it.each([['a running relay', () => holdProbe(PINNED_RELAY_VERSION)], ['another program', () => ({ ok: false, error: 'foreign' } as const)]])(
    'takes no lock and changes no file with %s on the port', async (_name, probe) => {
      const file = install(claudeDir);
      vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(probe());
      const takeLock = vi.spyOn(locks, 'withProxyUpdateLock');
      await runSessionStart({ ...deps(), claudeDir });
      expect(takeLock).not.toHaveBeenCalled();
      expect(readFileSync(file, 'utf8')).toBe(old);
    });

  it('goes on without a wait or a line when the update lock is busy', async () => {
    const file = install(claudeDir);
    const held = await withProxyUpdateLock(devflowDir, { wait: 'none' }, () => runSessionStart({ ...deps(), claudeDir }));
    expect(held).toEqual({ ok: true, value: 0 });
    expect(readFileSync(file, 'utf8')).toBe(old);
    expect(log).not.toHaveBeenCalled();
  });

  it('logs the lock path and code when Windows refuses the reset lock', async () => {
    const file = install(claudeDir);
    const path = join(devflowDir, locks.PROXY_UPDATE_LOCK_NAME);
    const failure = { ok: false, error: 'refused', path, code: 'EPERM' } as const;
    vi.spyOn(locks, 'withProxyUpdateLock').mockResolvedValueOnce(failure);

    await runSessionStart({ ...deps(), claudeDir });

    expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, expect.stringContaining(`"${path}" (EPERM)`));
    expect(readFileSync(file, 'utf8')).toBe(old);
    expect(spawnRefresh).toHaveBeenCalledOnce();
  });

  it('writes one line and still launches the refresh when the reset fails', async () => {
    install(claudeDir, 'no-default');
    await runSessionStart({ ...deps(), claudeDir });
    expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, expect.stringContaining('no-default.md names the removed Cursor route.'));
    expect(spawnRefresh).toHaveBeenCalledOnce();
  });

  it.each(['the lock fails', 'the lock throws'])('writes one line and still launches the refresh when %s', async fault => {
    install(claudeDir);
    const takeLock = vi.spyOn(locks, 'withProxyUpdateLock');
    if (fault === 'the lock fails') takeLock.mockResolvedValueOnce({ ok: false, error: 'lock-io' });
    else takeLock.mockRejectedValueOnce(new Error('lock'));
    await runSessionStart({ ...deps(), claudeDir });
    expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, expect.stringContaining('Cannot reset the agent files'));
    expect(spawnRefresh).toHaveBeenCalledOnce();
  });
});

describe('cold swap at session start', () => {
  const waits = 'The relay update waits for an idle moment.';
  const installedRelay = (version = '0.19.0') => vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true,
    value: { binPath: '/fixture', npxWarning: false, version } });
  const saveAttempt = (state: string, at: number, reason?: string) => writeFileSync(join(devflowDir, upgrade.RELAY_UPGRADE_FILE),
    JSON.stringify({ pair: { running: '0.14.0', installed: '0.19.0' }, state, at, ...(reason === undefined ? {} : { reason }) }), { mode: 0o600 });
  beforeEach(() => {
    seedRoutingClaims();
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.14.0'));
    installedRelay();
  });

  it('starts the refresh at once for an old relay, without the 60 s throttle and without a line', async () => {
    await publish(Date.now(), null);
    const print = vi.fn();
    expect(await runSessionStart({ ...deps(), print })).toBe(0);
    expect(spawnRefresh).toHaveBeenCalledOnce();
    // The launch asks for the swap. Only this launch waits for an idle relay.
    expect(spawnRefresh).toHaveBeenCalledWith(process.execPath,
      [expect.stringMatching(/\/cli\.js$/), 'proxy', '--refresh-state', '--background-refresh', '--swap-relay'], expect.anything());
    expect(print).not.toHaveBeenCalled();
  });

  it('does not ask for the swap when no cold swap is due', async () => {
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.15.0'));
    installedRelay('0.16.0');
    await publish(Date.now(), null);
    await runSessionStart({ ...deps(), print: vi.fn() });
    expect(spawnRefresh).toHaveBeenCalledOnce();
    expect(spawnRefresh.mock.calls[0]?.[1]).not.toContain('--swap-relay');
  });

  it.each([
    ['a fresh claim', () => saveAttempt('waiting', Date.now() - 1_000)],
    ['a busy record younger than one hour', () => saveAttempt('busy', Date.now() - 59 * 60_000)],
  ])('shows the waiting line and starts no swap for %s', async (_name, seed) => {
    await publish(Date.now(), null);
    seed();
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith(waits);
    expect(spawnRefresh).not.toHaveBeenCalled();
  });

  it('starts a new attempt when the busy record is one hour old', async () => {
    await publish(Date.now(), null);
    saveAttempt('busy', Date.now() - 61 * 60_000);
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(spawnRefresh).toHaveBeenCalledOnce();
    expect(print).not.toHaveBeenCalled();
  });

  it('shows the failed line with its reason and starts no second attempt', async () => {
    await publish(Date.now(), null);
    saveAttempt('failed', Date.now() - 1_000, 'stop-failed');
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith('The relay update failed: the old relay did not stop. Run devflow proxy --status.');
    expect(spawnRefresh).not.toHaveBeenCalled();
  });

  it.each([
    ['config-invalid', 'the relay config is not valid'],
    ['config-unchecked', 'Devflow cannot check the relay config'],
  ] as const)('shows %s and asks a due background refresh for the swap', async (reason, message) => {
    saveAttempt('failed', Date.now() - 1_000, reason);
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith(`The relay update failed: ${message}. Run devflow proxy --status.`);
    expect(spawnRefresh).toHaveBeenCalledOnce();
    expect(spawnRefresh.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(['--if-stale', '--swap-relay']));
  });

  it('asks a due background refresh for no swap after another failure', async () => {
    saveAttempt('failed', Date.now() - 1_000, 'stop-failed');
    await runSessionStart({ ...deps(), print: vi.fn() });
    expect(spawnRefresh).toHaveBeenCalledOnce();
    expect(spawnRefresh.mock.calls[0]?.[1]).not.toContain('--swap-relay');
  });

  it('shows a config refusal and still starts a due background refresh', async () => {
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.15.0'));
    vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true,
      value: { binPath: '/fixture', npxWarning: false, version: '0.16.0' } });
    writeFileSync(join(devflowDir, upgrade.RELAY_UPGRADE_FILE), upgrade.relayUpgradeRecordText(
      { running: '0.15.0', installed: '0.16.0' }, 'failed', Date.now(), 'config-invalid'), { mode: 0o600 });
    const print = vi.fn();
    expect(await runSessionStart({ ...deps(), print })).toBe(0);
    expect(print).toHaveBeenCalledExactlyOnceWith('The relay update failed: the relay config is not valid. Run devflow proxy --status.');
    expect(spawnRefresh).toHaveBeenCalledOnce();
  });

  it('shows the waiting line when the spawn lock stops the launch', async () => {
    await publish(Date.now(), null);
    mkdirSync(join(devflowDir, '.proxy-spawn.lock'));
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith(waits);
    expect(spawnRefresh).not.toHaveBeenCalled();
  });

  it('keeps the manual restart line and the 60 s throttle for an old relay that uses another routing config', async () => {
    writeFileSync(join(devflowDir, 'proxy.json'), JSON.stringify({
      enabled: true, port: 49123, binPath: '/fixture', configPath: '/elsewhere/proxy-routing.json',
    }));
    await publish(Date.now(), null);
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith('Restart external model routing: devflow proxy --disable, then devflow proxy --enable.');
    expect(spawnRefresh).not.toHaveBeenCalled();
  });

  it('keeps the manual restart line for an old relay that proves no PID', async () => {
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.14.0', false));
    await publish(Date.now(), null);
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith('Restart external model routing: devflow proxy --disable, then devflow proxy --enable.');
    expect(spawnRefresh).not.toHaveBeenCalled();
  });
});

describe('held-agent state at session start', () => {
  const holdPath = () => join(devflowDir, holdFile.RELAY_HOLD_FILE);
  const readHold = () => holdFile.readRelayHold(devflowDir, Date.now(), { isAlive: () => true });
  const seedHold = (pid = 123) => writeFileSync(holdPath(), JSON.stringify({
    schema: 1, at: Date.now(), pid, running: '0.14.0', count: 1, commands: true,
  }), { mode: 0o600 });
  const notice = (count = '2', live = 'relay 0.14.0') => [
    `External agents held: ${count} (${live}; need ${PINNED_RELAY_VERSION} or newer).`,
    'This step affects all Claude Code sessions on this computer.',
    'Replies in progress stop.',
    'New requests fail until the second command succeeds.',
    'If devflow did not start the relay, stop it first.',
    'Restart external model routing: devflow proxy --disable, then devflow proxy --enable.',
  ].join(' ');
  const installed = (version?: string) => vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({
    ok: true, value: { binPath: '/fixture', npxWarning: false, version },
  });
  const attempt = (state: 'waiting' | 'reserved' | 'failed', running = '0.14.0', reason?: upgrade.ColdSwapReason) =>
    writeFileSync(join(devflowDir, upgrade.RELAY_UPGRADE_FILE), upgrade.relayUpgradeRecordText(
      { running, installed: PINNED_RELAY_VERSION }, state, Date.now(), reason,
    ), { mode: 0o600 });
  const probe = () => vi.mocked(identity.verifyRelayIdentity);

  beforeEach(() => {
    setHeldMapping(2);
    writeFileSync(join(devflowDir, 'proxy.pid'), '123\n');
    probe().mockResolvedValue(holdProbe());
    installed(PINNED_RELAY_VERSION);
  });

  it.each(['hint', 'wait', 'throttle', 'refusal'] as const)('reports a %s and saves the held record before return', async branch => {
    seedRoutingClaims();
    if (branch === 'hint') attempt('failed');
    if (branch === 'wait') attempt('waiting');
    if (branch === 'throttle' || branch === 'refusal') mkdirSync(join(devflowDir, '.proxy-spawn.lock'));
    if (branch !== 'refusal') await publish(Date.now(), null);
    const print = vi.fn();
    let countAtSnapshot: number | undefined;
    const readSnapshot = () => {
      countAtSnapshot = readHold()?.count;
      return readProviderState(devflowDir);
    };
    await runSessionStart({ ...deps(), print, readSnapshot });
    expect(countAtSnapshot).toBe(branch === 'hint' || branch === 'wait' ? 2 : undefined);
    expect(print).toHaveBeenCalledExactlyOnceWith(notice());
    expect(readHold()).toMatchObject({ count: 2, pid: 123, running: '0.14.0', commands: true });
    expect(probe()).toHaveBeenCalledTimes(2);
    expect(readHeldCount.mock.calls).toEqual([[devflowDir], [devflowDir]]);
    expect(proxyState.resolveProxyBin).toHaveBeenCalledOnce();
    expect(spawnRefresh).toHaveBeenCalledTimes(branch === 'refusal' ? 1 : 0);
    if (branch === 'refusal') expect(spawnRefresh).toHaveBeenCalledWith(process.execPath,
      expect.arrayContaining(['--if-stale', '--swap-relay']), expect.anything());
  });

  it.each(['absent', 'invalid', 'below the pin'] as const)('omits commands when the installed relay is %s', async kind => {
    seedRoutingClaims();
    if (kind === 'absent') vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: false, error: 'missing' });
    else installed(kind === 'invalid' ? 'invalid' : '0.14.0');
    setHeldMapping(1000);
    await publish(Date.now(), null);
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith(`External agents held: 999 or more (relay 0.14.0; need ${PINNED_RELAY_VERSION} or newer).`);
    expect(readHold()).toMatchObject({ count: 999, commands: false });
  });

  it('keeps the swap launch when the display count fails', async () => {
    seedRoutingClaims();
    readHeldCount.mockRejectedValueOnce(new Error('test count failure'));
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, '[provider session start] Cannot count held agents.');
    expect(spawnRefresh).toHaveBeenCalledExactlyOnceWith(process.execPath,
      expect.arrayContaining(['--swap-relay']), expect.anything());
    expect(spawnRefresh.mock.calls[0]?.[1]).not.toContain('--if-stale');
    expect(print).not.toHaveBeenCalled();
    expect(existsSync(holdPath())).toBe(false);
  });

  it('updates the display count without a change to installed agents, routes or the refresh decision', async () => {
    seedRoutingClaims();
    const at = Date.now() - 61_000;
    await publish(at, null);
    const { claudeDir, snapshot } = seedInstalledFiles(at);
    attempt('waiting');
    seedHold();
    const code = { model: 'sol', provider: 'codex' };
    const mapping = join(devflowDir, 'agent-models.json');
    const saved = JSON.stringify({ version: 1, agents: { code, review: code } });
    writeFileSync(mapping, saved);
    await writeCache(modelCacheDir(devflowDir), `external-models-v2-${PINNED_RELAY_VERSION}`,
      JSON.stringify(modelPayload([modelRow('codex', 'sol')])), 60_000);
    const before = snapshot();
    expect(readHold()?.count).toBe(1);
    const print = vi.fn();

    await runSessionStart({ ...deps(), claudeDir, print });

    expect(print).toHaveBeenCalledExactlyOnceWith(notice());
    expect(readHold()?.count).toBe(2);
    expect(snapshot()).toEqual(before);
    expect(readFileSync(mapping, 'utf8')).toBe(saved);
    expect(spawnRefresh).toHaveBeenCalledExactlyOnceWith(process.execPath, [expect.stringMatching(/\/cli\.js$/),
      'proxy', '--refresh-state', '--background-refresh', '--if-stale', '--claude-config-dir', claudeDir], expect.anything());
  });

  it('keeps hostile probe versions out of the text and the state file', async () => {
    seedRoutingClaims();
    probe().mockResolvedValue(holdProbe(`0.14.0${String.fromCharCode(27)}`));
    await publish(Date.now(), null);
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith(notice('2', 'older relay'));
    expect(readHold()).toMatchObject({ count: 2, running: null, commands: true });
  });

  it.each(['0.14.0', '0.15.0'])('clears the record before dispatch without a notice from relay %s', async version => {
    seedRoutingClaims();
    probe().mockResolvedValue(holdProbe(version));
    seedHold();
    const print = vi.fn();
    const holdAtLaunch = vi.fn(() => existsSync(holdPath()));
    spawnRefresh.mockImplementationOnce(() => {
      holdAtLaunch();
      return Object.assign(new EventEmitter(), { unref });
    });
    await runSessionStart({ ...deps(), print });
    expect(spawnRefresh).toHaveBeenCalledOnce();
    expect(holdAtLaunch).toHaveReturnedWith(false);
    expect(print).not.toHaveBeenCalled();
    const args = spawnRefresh.mock.calls[0]?.[1];
    expect(args?.includes('--swap-relay')).toBe(version === '0.14.0');
    expect(args).not.toContain('--if-stale');
  });

  it('clears a matching record without a notice when a swap has a reservation', async () => {
    seedRoutingClaims();
    attempt('reserved');
    seedHold();
    await publish(Date.now(), null);
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(existsSync(holdPath())).toBe(false);
    expect(print).not.toHaveBeenCalled();
    expect(spawnRefresh).not.toHaveBeenCalled();
  });

  it('keeps the held notice and refresh throttle across two starts with another routing config', async () => {
    seedRoutingClaims();
    writeFileSync(join(devflowDir, 'proxy.json'), JSON.stringify({
      enabled: true, port: 49123, binPath: '/fixture', configPath: join(devflowDir, 'other-routing.json'),
    }));
    probe().mockResolvedValue(holdProbe('0.15.0'));
    seedHold();
    await publish(Date.now(), null);
    const print = vi.fn();

    await runSessionStart({ ...deps(), print });
    await runSessionStart({ ...deps(), print });

    const expected = notice('2', 'relay 0.15.0');
    expect.soft(print.mock.calls).toEqual([[expected], [expected]]);
    expect.soft(readHold()).toMatchObject({ count: 2, pid: 123, running: '0.15.0' });
    expect(spawnRefresh).not.toHaveBeenCalled();
  });

  it('does not lock or probe again across two starts with a prior PID’s hold', async () => {
    seedRoutingClaims();
    seedHold();
    const prior = readFileSync(holdPath());
    writeFileSync(join(devflowDir, 'proxy.pid'), '456\n');
    probe().mockResolvedValue(holdProbe(PINNED_RELAY_VERSION, 456));
    const takeLock = vi.spyOn(locks, 'withProxyUpdateLock');
    const print = vi.fn();

    await runSessionStart({ ...deps(), print });
    await runSessionStart({ ...deps(), print });

    expect.soft(probe().mock.calls).toEqual([[49123, undefined, 2_000], [49123, undefined, 2_000]]);
    expect.soft(takeLock).not.toHaveBeenCalled();
    expect(print).not.toHaveBeenCalled();
    expect(readFileSync(holdPath())).toEqual(prior);
  });

  it('prints and saves a hold when handover admission changes before dispatch', async () => {
    seedRoutingClaims();
    probe().mockResolvedValue(holdProbe('0.15.0'));
    const print = vi.fn();
    const readSnapshot = () => {
      mkdirSync(join(devflowDir, '.proxy-spawn.lock'));
      return readProviderState(devflowDir);
    };
    await runSessionStart({ ...deps(), print, readSnapshot });
    expect(print).toHaveBeenCalledExactlyOnceWith(notice('2', 'relay 0.15.0'));
    expect(readHold()).toMatchObject({ count: 2, running: '0.15.0' });
    expect(spawnRefresh).not.toHaveBeenCalled();
  });

  it.each(['throw', 'error'] as const)('prints and saves the hold when launch reports %s', async failure => {
    seedRoutingClaims();
    const print = vi.fn();
    const child = Object.assign(new EventEmitter(), { unref });
    const logged = new Promise<void>(resolve => log.mockImplementationOnce(async () => { resolve(); }));
    spawnRefresh.mockImplementationOnce(() => {
      if (failure === 'throw') throw new Error('test launch failure');
      return child;
    });
    await runSessionStart({ ...deps(), print });
    if (failure === 'error') {
      expect(print).not.toHaveBeenCalled();
      child.emit('error');
    }
    await logged;
    expect(print).toHaveBeenCalledExactlyOnceWith(notice());
    expect(readHold()).toMatchObject({ count: 2 });
    expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, '[provider session start] Cannot launch provider refresh.');
  });

  it('does not change the newer record when the locked probe does not match proxy.pid', async () => {
    seedRoutingClaims();
    attempt('waiting');
    seedHold(456);
    writeFileSync(join(devflowDir, 'proxy.pid'), '456\n');
    const prior = readFileSync(holdPath());
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith(notice());
    expect(probe()).toHaveBeenCalledTimes(2);
    expect(readHeldCount).toHaveBeenCalledExactlyOnceWith(devflowDir);
    expect(readFileSync(holdPath())).toEqual(prior);
  });

  it.each(['off', 'failed probe', 'no PID'] as const)('leaves the record as is when the locked check finds %s', async condition => {
    seedRoutingClaims();
    attempt('waiting');
    seedHold();
    const prior = readFileSync(holdPath());
    const readState = vi.spyOn(proxyState, 'readProxyState');
    probe().mockImplementationOnce(async () => {
      if (condition === 'off') writeFileSync(join(devflowDir, 'proxy.json'), '{"enabled":false}');
      return holdProbe();
    }).mockResolvedValueOnce(condition === 'failed probe' ? { ok: false, error: 'unreadable' } : runningRelay('0.14.0', false));
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith(notice());
    expect(readState.mock.calls).toEqual([[devflowDir], [devflowDir, true]]);
    expect(probe()).toHaveBeenCalledTimes(condition === 'off' ? 1 : 2);
    expect(readHeldCount).toHaveBeenCalledExactlyOnceWith(devflowDir);
    expect(readFileSync(holdPath())).toEqual(prior);
  });

  it('leaves a replacement record in place when the dispatch target PID changes', async () => {
    seedRoutingClaims();
    seedHold(456);
    writeFileSync(join(devflowDir, 'proxy.pid'), '456\n');
    probe().mockResolvedValueOnce(holdProbe()).mockResolvedValueOnce(holdProbe('0.14.0', 456));
    const prior = readFileSync(holdPath());
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(spawnRefresh).toHaveBeenCalledOnce();
    expect(print).not.toHaveBeenCalled();
    expect(probe()).toHaveBeenCalledTimes(2);
    expect(readFileSync(holdPath())).toEqual(prior);
  });

  it('uses the new port, decision and count for a relay replacement under the lock', async () => {
    seedRoutingClaims();
    seedHold(456);
    installed('0.14.0');
    probe().mockImplementationOnce(async () => {
      writeFileSync(join(devflowDir, 'proxy.json'), JSON.stringify({ enabled: true, port: 49124, binPath: '/fixture' }));
      writeFileSync(join(devflowDir, 'proxy.pid'), '456\n');
      setHeldMapping(3);
      return holdProbe(PINNED_RELAY_VERSION);
    }).mockResolvedValueOnce(holdProbe('0.14.0', 456));
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).not.toHaveBeenCalled();
    expect(probe().mock.calls).toEqual([[49123, undefined, 2_000], [49124, undefined, 2_000]]);
    expect(readHeldCount).toHaveBeenCalledExactlyOnceWith(devflowDir);
    expect(readHold()).toMatchObject({ count: 3, pid: 456, commands: false });
  });

  it('prints the outer count but saves a fresh count for the same PID', async () => {
    seedRoutingClaims();
    attempt('waiting');
    seedHold();
    probe().mockResolvedValueOnce(holdProbe()).mockImplementationOnce(async () => {
      setHeldMapping(3);
      return holdProbe();
    });
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith(notice());
    expect(readHold()).toMatchObject({ count: 3, pid: 123 });
  });

  it('clears a matching record without a count read on a capable second probe', async () => {
    seedRoutingClaims();
    seedHold();
    attempt('waiting');
    probe().mockResolvedValueOnce(holdProbe()).mockResolvedValueOnce(holdProbe(PINNED_RELAY_VERSION));
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    expect(print).toHaveBeenCalledExactlyOnceWith(notice());
    expect(probe()).toHaveBeenCalledTimes(2);
    expect(readHeldCount).toHaveBeenCalledExactlyOnceWith(devflowDir);
    expect(existsSync(holdPath())).toBe(false);
  });

  it('keeps the record when a wait changes to a reservation before the launch error', async () => {
    seedRoutingClaims();
    attempt('waiting');
    const child = Object.assign(new EventEmitter(), { unref });
    const print = vi.fn();
    const logged = new Promise<void>(resolve => log.mockImplementationOnce(async () => { resolve(); }));
    spawnRefresh.mockReturnValueOnce(child);
    await runSessionStart({ ...deps(), print });
    expect(readHold()).toMatchObject({ count: 2 });
    const prior = readFileSync(holdPath());
    attempt('reserved');
    child.emit('error');
    await logged;
    expect(probe()).toHaveBeenCalledTimes(3);
    expect(print).toHaveBeenCalledExactlyOnceWith(notice());
    expect(readFileSync(holdPath())).toEqual(prior);
  });

  it('prints the outer notice but does not write or probe under a busy update lock', async () => {
    seedRoutingClaims();
    const print = vi.fn();
    const result = await withProxyUpdateLock(devflowDir, { wait: 'none' }, () => runSessionStart({ ...deps(), print }));
    expect(result).toEqual({ ok: true, value: 0 });
    expect(print).toHaveBeenCalledExactlyOnceWith(notice());
    expect(probe()).toHaveBeenCalledOnce();
    expect(readHeldCount).toHaveBeenCalledExactlyOnceWith(devflowDir);
    expect(existsSync(holdPath())).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  it('logs the lock path and code if Windows refuses the hold-state lock', async () => {
    seedRoutingClaims();
    const path = join(devflowDir, locks.PROXY_UPDATE_LOCK_NAME);
    const failure = { ok: false, error: 'refused', path, code: 'EBUSY' } as const;
    vi.spyOn(locks, 'withProxyUpdateLock').mockResolvedValueOnce(failure);

    await runSessionStart(deps());

    expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, expect.stringContaining(`"${path}" (EBUSY)`));
    expect(spawnRefresh).toHaveBeenCalledOnce();
  });

  it.each(['write', 'clear', 'lock', 'throw'] as const)('logs a held-state %s failure without stopping the launch', async kind => {
    seedRoutingClaims();
    if (kind === 'write') {
      attempt('waiting');
      mkdirSync(holdPath());
    }
    if (kind === 'clear') vi.spyOn(holdFile, 'clearRelayHold').mockReturnValueOnce({ ok: false, error: 'state-io' });
    if (kind === 'lock') vi.spyOn(locks, 'withProxyUpdateLock').mockResolvedValueOnce({ ok: false, error: 'lock-io' });
    if (kind === 'throw') probe().mockResolvedValueOnce(holdProbe()).mockRejectedValueOnce(new Error('test probe failure'));
    await runSessionStart({ ...deps(), print: vi.fn() });
    expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, '[provider session start] Cannot save relay hold state.');
    expect(spawnRefresh).toHaveBeenCalledOnce();
  });

  it.each(['hint', 'refusal'] as const)('fits the hook message with the hold at %s', async kind => {
    const at = Date.now();
    setHeldMapping(1000, true);
    if (kind === 'hint') attempt('failed', '0.14.0', 'lsof-unavailable');
    else mkdirSync(join(devflowDir, '.proxy-spawn.lock'));
    await publish(kind === 'hint' ? at : at - 61_000, { occurrence: occurrence(at - 61_000), items: Array.from({ length: 8 },
      () => ({ kind: 'written-back', provider: 'kimi', agents: 999 })) });
    const print = vi.fn();
    await runSessionStart({ ...deps(), print });
    const held = kind === 'hint'
      ? `\nThe relay update failed: Devflow cannot count the open requests. ${notice('999 or more')}`
      : `\n${notice('999 or more')}`;
    const providerLine = 'Kimi: The saved model is active for 999 agents. To turn it off, run devflow proxy --provider kimi --off.';
    const providerNotice = `\n${Array.from({ length: 8 }, () => providerLine).join('\n')}`;
    const lines = print.mock.calls.flat();
    expect(lines).toEqual([pictureNotice, `\n${geminiNotice}`, ...(kind === 'hint' ? [held, providerNotice] : [providerNotice, held])]);
    expect(Buffer.byteLength(held)).toBeLessThanOrEqual(512);
    expect(Buffer.byteLength(lines.join(''))).toBeLessThan(2048);
  });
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

it.each(['busy update lock', 'invalid lock holder', 'busy doctor marker'] as const)(
  'skips refresh and preserves all installed state (%s)', async condition => {
    const at = Date.now() - 120_000;
    await publish(at, null);
    const { claudeDir, snapshot } = seedInstalledFiles(at);
    const before = snapshot();
    const run = () => runSessionStart({ ...deps(), claudeDir });
    if (condition === 'invalid lock holder') {
      const lock = join(devflowDir, '.proxy-update.lock');
      mkdirSync(lock);
      writeFileSync(join(lock, 'holder'), 'invalid');
    }
    if (condition === 'busy doctor marker') {
      writeFileSync(join(devflowDir, '.proxy-doctor.json'), JSON.stringify({ v: 1, token: 'b'.repeat(32), phase: 'running',
        ownerPid: process.pid, childPid: process.pid, at: Date.now() }), { mode: 0o600 });
    }

    const result = condition === 'busy update lock' ? await withProxyUpdateLock(devflowDir, { wait: 'none' }, run) : await run();

    expect(result).toEqual(condition === 'busy update lock' ? { ok: true, value: 0 } : 0);
    expect(snapshot()).toEqual(before);
    expect(spawnRefresh).not.toHaveBeenCalled();
  },
);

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
const regularStateFiles = () => readdirSync(devflowDir, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name);
const occurrenceClaims = () => readdirSync(claimDir()).filter(name => !fixedClaims.includes(name));
const occurrence = (at: number, suffix = 'a') => `${at.toString(36)}-${suffix.repeat(16)}`;
const fallBack = (id: string): ProviderNotice => ({ occurrence: id, items: [{ kind: 'fell-back', provider: 'kimi', agents: 2 }] });

async function publish(resultAt: number, notice: ProviderNotice | null, dir = devflowDir) {
  const wrote = await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeProviderState(handle, {
    schema: 1, checkStatus: 'ok', resultAt, pendingSince: null, providers: [], notice,
  }));
  expect(wrote).toEqual({ ok: true, value: { ok: true, value: undefined } });
}

it('logs the lock path and code when Windows refuses a notice claim', async () => {
  seedRoutingClaims();
  const seeded = new Set([claimDir(), ...fixedClaims.map(name => join(claimDir(), name))]);
  const prepare = privateFolder.preparePrivateFolder;
  // The fixture marks these notices as seen, even on systems without POSIX modes.
  vi.spyOn(privateFolder, 'preparePrivateFolder').mockImplementation((folder, options) =>
    seeded.has(folder) ? { ok: true, value: statSync(folder) } : prepare(folder, options));
  vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(holdProbe(PINNED_RELAY_VERSION));
  const now = Date.now();
  await publish(now, fallBack(occurrence(now)));
  const path = join(devflowDir, locks.PROXY_UPDATE_LOCK_NAME);
  const failure = { ok: false, error: 'refused', path, code: 'EPERM' } as const;
  vi.spyOn(locks, 'withProxyUpdateLock').mockResolvedValueOnce(failure);
  const print = vi.fn();

  await runSessionStart({ ...deps(), print });

  expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, expect.stringContaining(`"${path}" (EPERM)`));
  expect(print).not.toHaveBeenCalled();
});

it('prints one notice for two parallel starts and creates private claims', async () => {
  seedRoutingClaims();
  const now = Date.now();
  const id = occurrence(now);
  const print = vi.fn();
  await publish(now, { occurrence: id, items: [
    { kind: 'turned-on', provider: 'kimi', agents: 0 },
    { kind: 'written-back', provider: 'codex', agents: 1 },
    { kind: 'fell-back', provider: 'kimi', agents: 2 },
  ] });

  await Promise.all([runSessionStart({ ...deps(), print }), runSessionStart({ ...deps(), print })]);
  await runSessionStart({ ...deps(), print });

  expect(print).toHaveBeenCalledExactlyOnceWith([
    'Kimi is on. To turn it off, run devflow proxy --provider kimi --off.',
    'Codex: The saved model is active for 1 agent. To turn it off, run devflow proxy --provider codex --off.',
    'Kimi: 2 agents use their default model. Kimi is turned off.',
  ].join('\n'));
  expect(statSync(claimDir()).mode & 0o777).toBe(0o700);
  expect(statSync(join(claimDir(), id)).mode & 0o777).toBe(0o700);
  expect(spawnRefresh).not.toHaveBeenCalled();
});

it('shows a recurring problem after an unseen clear and refuses a delayed old reader', async () => {
  seedRoutingClaims();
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
    expect(occurrenceClaims()).toEqual([currentId]);
  } finally {
    resume();
    await delayed;
  }
  expect(print).toHaveBeenCalledTimes(2);
  expect(occurrenceClaims()).toEqual([currentId]);
});

function seedInstalledFiles(at: number) {
  const claudeDir = join(devflowDir, 'client');
  const agents = join(claudeDir, 'agents', 'devflow');
  mkdirSync(agents, { recursive: true, mode: 0o700 });
  const agentFiles = ['code', 'review'].map(name => join(agents, `${name}.md`));
  for (const file of agentFiles) writeFileSync(file, '---\nmodel: sonnet\n---\n');
  writeFileSync(join(devflowDir, 'proxy.pid'), '123\n', { mode: 0o600 });
  writeFileSync(join(devflowDir, 'proxy-routing.json'), '{"port":49123}\n', { mode: 0o600 });
  const prior = { pair: { running: '0.15.0', installed: '0.16.0' }, state: 'failed', at };
  writeFileSync(join(devflowDir, upgrade.RELAY_UPGRADE_FILE), JSON.stringify(prior), { mode: 0o600 });
  expect(upgrade.readRelayUpgradeAttempt(devflowDir, runningRelay('0.15.0'), { binPath: '/fixture', version: '0.16.0' })).toBe('failed');
  const files = ['proxy.json', 'proxy.pid', 'proxy-routing.json', PROVIDER_STATE_FILE, upgrade.RELAY_UPGRADE_FILE]
    .map(name => join(devflowDir, name)).concat(agentFiles);
  return { claudeDir, snapshot: () => Object.fromEntries(files.map(file => [file, readFileSync(file)])) };
}

it('claims the notice and preserves installed state byte for byte at refresh launch', async () => {
  seedRoutingClaims();
  const at = Date.now() - 61_000;
  const id = occurrence(at);
  await publish(at, fallBack(id));
  vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.15.0'));
  vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true,
    value: { binPath: '/fixture', npxWarning: false, version: '0.19.0' } });
  const { claudeDir, snapshot } = seedInstalledFiles(at);
  const before = snapshot();
  const print = vi.fn();
  const atLaunch = vi.fn(() => ({ files: snapshot(), notices: print.mock.calls.length, claims: occurrenceClaims() }));
  spawnRefresh.mockImplementationOnce(() => { atLaunch(); return Object.assign(new EventEmitter(), { unref }); });

  expect(await runSessionStart({ ...deps(), claudeDir, print })).toBe(0);

  expect(spawnRefresh).toHaveBeenCalledOnce();
  expect(atLaunch).toHaveReturnedWith({ files: before, notices: 1, claims: [id] });
  expect(snapshot()).toEqual(before);
  expect(log).not.toHaveBeenCalled();
});

function seedRestartStub(home: string, binPath: string, version: string) {
  const stub = join(home, 'relay.cjs');
  const preload = join(home, 'relay-preload.cjs');
  const restartCall = join(home, 'restart-call.json');
  // Supply a newer version and a restart stub. Keep the real config and ownership checks.
  writeFileSync(preload, `
    const fs = require('node:fs').promises;
    const child = require('node:child_process');
    const readFile = fs.readFile;
    fs.readFile = async (file, ...options) => {
      const contents = await readFile(file, ...options);
      return typeof file === 'string' && file.endsWith('/subswitch/package.json')
        ? JSON.stringify({ ...JSON.parse(contents), version: ${JSON.stringify(version)} })
        : contents;
    };
    const spawn = child.spawn;
    child.spawn = (node, args, options) => spawn(node,
      node === process.execPath && Array.isArray(args) && args[0] === ${JSON.stringify(binPath)} && args[1] === 'restart'
        ? [${JSON.stringify(stub)}, ...args.slice(1)] : args, options);
    require('node:module').syncBuiltinESMExports();
  `, { mode: 0o600 });
  writeFileSync(stub, `
    const { writeFileSync } = require('node:fs');
    if (process.argv[2] !== 'restart') process.exit(1);
    writeFileSync(${JSON.stringify(restartCall)}, JSON.stringify(process.argv.slice(2)), { mode: 0o600 });
    process.exitCode = 3;
  `, { mode: 0o600 });
  return { preload, restartCall };
}

it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'prints one restart line per read after a real detached refresh records failed handover', async () => {
    const home = realpathSync(devflowDir);
    const cli = requireBuiltCli();
    vi.mocked(proxyState.resolveProxyBin).mockRestore();
    const runtime = await proxyState.resolveProxyBin();
    if (!runtime.ok) throw new Error(runtime.error);
    const installed = { ...runtime.value, version: '0.16.0' };
    const { preload, restartCall } = seedRestartStub(home, installed.binPath, installed.version);
    const dir = join(home, '.devflow');
    mkdirSync(dir, { mode: 0o700 });
    const bound = { name: 'subswitch', version: '0.15.0', pid: process.pid, nonce: 'a'.repeat(32) };
    relayStub = createServer((request, response) => {
      if (request.url !== '/__subswitch/health') response.writeHead(404).end();
      else response.end(JSON.stringify(bound));
    });
    await once(relayStub.listen(0, '127.0.0.1'), 'listening');
    const address = relayStub.address();
    if (address === null || typeof address === 'string') throw new Error('No loopback port');
    const { port } = address;
    const configPath = join(dir, 'proxy-routing.json');
    const record = join(dir, upgrade.RELAY_UPGRADE_FILE);
    writeFileSync(join(dir, 'proxy.json'), JSON.stringify(proxyState.buildProxyState({
      enabled: true, port, configPath, binPath: installed.binPath,
    })), { mode: 0o600 });
    writeFileSync(configPath, JSON.stringify({ port }), { mode: 0o600 });
    writeFileSync(join(dir, 'proxy.pid'), `${bound.pid}\n`, { mode: 0o600 });
    seedRoutingClaims(dir);
    await publish(Date.now(), null, dir);
    vi.mocked(identity.verifyRelayIdentity).mockRestore();
    vi.spyOn(proxyState, 'resolveProxyBin').mockResolvedValue({ ok: true, value: installed });
    const print = vi.fn();
    const run = (launch: SessionStartDeps['spawnRefresh'] = spawnRefresh) => runSessionStart({
      ...deps(), devflowDir: dir, claudeDir: join(home, 'client'), print, spawnRefresh: launch,
    });

    expect(existsSync(record)).toBe(false);
    await run((node, [, ...args], options) => {
      refreshChild = spawn(node, managedCliArgs(['--require', preload, cli, ...args]), { ...options, env: sandboxEnv(home) });
      return refreshChild;
    });
    const child = refreshChild;
    if (child === undefined) throw new Error('The foreground reader did not launch a refresh');
    expect(await waitForExit(child, REFRESH_EXIT_POLLS), 'The detached refresh did not exit').toBe(true);
    expect(child.exitCode).toBe(0);
    expect(print).not.toHaveBeenCalled();
    const logFile = join(dir, 'logs', 'proxy.log');
    expect(existsSync(restartCall), existsSync(logFile) ? readFileSync(logFile, 'utf8') : 'No child log').toBe(true);
    expect(JSON.parse(readFileSync(restartCall, 'utf8'))).toEqual(['restart', '--port', String(port), '--by', 'devflow']);
    expect(JSON.parse(readFileSync(record, 'utf8'))).toMatchObject({
      pair: { running: bound.version, installed: installed.version }, state: 'failed',
    });

    for (let read = 0; read < 2; read++) {
      print.mockClear();
      await run();
      expect(print).toHaveBeenCalledExactlyOnceWith('Restart external model routing: devflow proxy --disable, then devflow proxy --enable.');
    }
    expect(spawnRefresh).not.toHaveBeenCalled();
  }, REFRESH_TEST_TIMEOUT_MS,
);

it('prunes at most 64 entries and leaves same-time and newer claims in place', async () => {
  seedRoutingClaims();
  const now = Date.now();
  const id = occurrence(now - 1);
  const keep = [occurrence(now), occurrence(now - 1, 'b'), 'not-an-occurrence'];
  for (const name of keep) mkdirSync(join(claimDir(), name), { mode: 0o700 });
  for (let index = 2; index <= 67; index++) mkdirSync(join(claimDir(), occurrence(now - index)), { mode: 0o700 });
  await publish(now, fallBack(id));

  const print = vi.fn();
  await runSessionStart({ ...deps(), print });

  expect(print).toHaveBeenCalledOnce();
  expect(readdirSync(claimDir())).toEqual(expect.arrayContaining(fixedClaims));
  const remaining = occurrenceClaims();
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
  expect(print).toHaveBeenCalledExactlyOnceWith(pictureNotice);
  expect(log).toHaveBeenCalledExactlyOnceWith(devflowDir, '[provider session start] Invalid provider state.');
  expect(readdirSync(claimDir())).toEqual(['codex-pictures-v1']);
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
  expect(print).toHaveBeenCalledExactlyOnceWith(pictureNotice);
  expect(log).toHaveBeenCalledOnce();
  expect(readdirSync(claimDir())).toEqual([]);
});

it('has no static import of the CLI, Commander or agent mappings', () => {
  const text = readFileSync(new URL('../src/provider-session-start.ts', import.meta.url), 'utf8');
  expect(text).not.toMatch(/(?:from|import)\s+['"](?:\.\/cli|commander|\.\/core\/agent-models)/);
});

describe('refresh after init', () => {
  const trusted = () => ({ nodePath: process.execPath, cliPath: '/trusted/dist/cli.js' });
  const swapArgs = ['/trusted/dist/cli.js', 'proxy', '--refresh-state', '--background-refresh', '--swap-relay', '--claude-config-dir', '/client'];
  const handoverArgs = swapArgs.filter(arg => arg !== '--swap-relay');
  const due = async () => 'cold' as const;
  const print = vi.fn();

  it('starts the refresh, with the swap and without the stale check, when an old relay is due', async () => {
    expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, trusted, due)).toBe('launched');
    expect(spawnRefresh).toHaveBeenCalledExactlyOnceWith(process.execPath, swapArgs,
      expect.objectContaining({ cwd: devflowDir, detached: true, stdio: 'ignore' }));
    expect(unref).toHaveBeenCalledOnce();
    expect(print).toHaveBeenCalledExactlyOnceWith(pictureNotice);
    expect(print).toHaveBeenCalledBefore(spawnRefresh);
  });

  it('starts the refresh without a swap request when a handover is due', async () => {
    expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, trusted, async () => 'restart')).toBe('launched');
    expect(spawnRefresh).toHaveBeenCalledExactlyOnceWith(process.execPath, handoverArgs, expect.anything());
  });

  it.each(['none', 'hint', 'wait'] as const)('starts nothing when the decision is %s', async decision => {
    expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, trusted, async () => decision)).toBe('skipped');
    expect(spawnRefresh).not.toHaveBeenCalled();
    expect(print).not.toHaveBeenCalled();
    expect(existsSync(claimDir())).toBe(false);
  });

  it('starts a plain refresh when an agent waits for its saved model and no relay update is due', async () => {
    expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, trusted, async () => 'none', true)).toBe('launched');
    expect(spawnRefresh).toHaveBeenCalledExactlyOnceWith(process.execPath, handoverArgs, expect.anything());
    expect(print).not.toHaveBeenCalled();
  });

  it('shows the notice but starts nothing when another swap holds the spawn lock', async () => {
    mkdirSync(join(devflowDir, '.proxy-spawn.lock'));
    expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, trusted, due)).toBe('skipped');
    expect(print).toHaveBeenCalledExactlyOnceWith(pictureNotice);
    expect(spawnRefresh).not.toHaveBeenCalled();
  });

  it('starts nothing when routing is off', async () => {
    expect(await launchRefreshAfterInit(false, devflowDir, '/client', print, spawnRefresh, trusted, due, true)).toBe('skipped');
    expect(spawnRefresh).not.toHaveBeenCalled();
    expect(print).not.toHaveBeenCalled();
    expect(existsSync(claimDir())).toBe(false);
  });

  it('shows the notice for a due update without a trusted CLI and starts nothing', async () => {
    const noEntry = () => ({ nodePath: null, cliPath: null });
    expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, noEntry, due)).toBe('skipped');
    expect(print).toHaveBeenCalledExactlyOnceWith(pictureNotice);
    expect(existsSync(join(claimDir(), 'codex-pictures-v1'))).toBe(true);
    expect(spawnRefresh).not.toHaveBeenCalled();
  });

  it('reports a failed launch and does not throw', async () => {
    spawnRefresh.mockImplementationOnce(() => { throw new Error('spawn failed'); });
    expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, trusted, due)).toBe('failed');
  });

  describe('with the decision read from the saved state', () => {
    it('starts nothing when no relay runs', async () => {
      expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, trusted)).toBe('skipped');
      expect(spawnRefresh).not.toHaveBeenCalled();
    });

    it('starts the swap for a matching old relay without a count read', async () => {
      vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(holdProbe());
      vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true, value: { binPath: '/fixture', npxWarning: false, version: PINNED_RELAY_VERSION } });
      setHeldMapping(2);
      expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, trusted)).toBe('launched');
      expect(spawnRefresh).toHaveBeenCalledExactlyOnceWith(process.execPath, swapArgs, expect.anything());
      expect(readHeldCount).not.toHaveBeenCalled();
    });

    it('starts nothing for an old relay that the record already covers', async () => {
      vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.14.0'));
      vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true, value: { binPath: '/fixture', npxWarning: false, version: '0.19.0' } });
      writeFileSync(join(devflowDir, upgrade.RELAY_UPGRADE_FILE), JSON.stringify({
        pair: { running: '0.14.0', installed: '0.19.0' }, state: 'failed', at: Date.now(), reason: 'stop-failed',
      }), { mode: 0o600 });
      expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, trusted)).toBe('skipped');
      expect(spawnRefresh).not.toHaveBeenCalled();
    });

    it('starts nothing for an old relay that uses another routing config', async () => {
      writeFileSync(join(devflowDir, 'proxy.json'), JSON.stringify({
        enabled: true, port: 49123, binPath: '/fixture', configPath: '/elsewhere/proxy-routing.json',
      }));
      vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(runningRelay('0.14.0'));
      vi.mocked(proxyState.resolveProxyBin).mockResolvedValue({ ok: true, value: { binPath: '/fixture', npxWarning: false, version: '0.19.0' } });
      expect(await launchRefreshAfterInit(true, devflowDir, '/client', print, spawnRefresh, trusted)).toBe('skipped');
      expect(spawnRefresh).not.toHaveBeenCalled();
    });
  });
});
