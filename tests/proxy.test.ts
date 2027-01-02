/**
 * Tests for the devflow proxy CLI pure functions.
 *
 * Strategy: import exported pure functions from proxy.ts and test them directly —
 * no I/O, no Commander, no network. All tests operate on plain JSON strings or
 * plain Settings objects. runProxyPreflight tests use injected ProxyPreflightDeps
 * so every branch is exercised without real TCP/HTTP/spawn.
 */

import { modelCatalog, modelPayload, modelRow } from './fixtures/model-catalog.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { once } from 'node:events';
import { promises as fsAsync } from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as net from 'net';
import * as http from 'http';
import { spawn as cpSpawn } from 'child_process';
import * as p from '@clack/prompts';
import color from 'picocolors';
import {
  applyProxyEnv,
  stripProxyEnv,
  readProxyEnvState,
  addProxyHooks,
  removeProxyHooks,
  hasProxyHooks,
  applyDisableToSettings,
  applyProxyTeardownToSettings,
  runProxyPreflight,
  runPostSpawnVerification,
  resolvePort,
  formatExternalModelsLine,
  terminateRelay,
  type ProxyPreflightDeps,
  type PostSpawnDoctorDeps,
  type TerminateRelayDeps,
} from '../src/cli/commands/proxy.js';
import {
  revertExternalAgents,
  saveAgentMapping,
  type AgentMappingFile,
} from '../src/core/agent-models.js';
import { modelCacheDir, writeCache } from '../src/core/cache.js';
import * as discovery from '../src/core/model-discovery.js';
import type { RoutingProviderId } from '../src/core/routing-providers.js';
import { isOurRelayBody, realHttpGet, verifyRelayIdentity } from '../src/core/relay-identity.js';
import * as identity from '../src/core/relay-identity.js';
import * as relayOwnership from '../src/core/relay-ownership.js';
import * as updateLock from '../src/core/proxy-update-lock.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import type { Settings } from '../src/targets/claude-code/hooks.js';
import { proxyCommand } from '../src/cli/commands/proxy.js';
import { DOCTOR_MARKER_NAME, PINNED_RELAY_VERSION } from '../src/core/doctor-json.js';
import { refreshProviderState } from '../src/core/provider-refresh.js';
import { writeProviderState } from '../src/core/provider-state-file.js';
import * as upgrade from '../src/core/relay-upgrade.js';
import * as coldSwap from '../src/core/relay-cold-swap.js';
import { PROVIDER_NOTICE_CLAIM_DIR, PROVIDER_STATE_FILE } from '../src/core/provider-state-file.js';
import { OVERRIDE_FILE } from '../src/core/proxy-providers-override.js';
import { ROUTING_OWNED_FILE } from '../src/core/routing-owned.js';
import { assertTempHome, TEMP_HOME_PREFIX } from './setup/home-isolation.js';

it.each([true, false])('disable removes the snapshot and preserves only a live doctor (alive: %s)', async alive => {
  const home = await fsAsync.realpath(await fsAsync.mkdtemp(path.join(os.tmpdir(), TEMP_HOME_PREFIX)));
  assertTempHome(home);
  const dir = path.join(home, '.devflow');
  const claudeDir = path.join(home, '.claude');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', claudeDir);
  const exitCode = process.exitCode;
  try {
    await Promise.all([fsAsync.mkdir(dir), fsAsync.mkdir(claudeDir)]);
    const marker = path.join(dir, DOCTOR_MARKER_NAME);
    const snapshot = path.join(dir, PROVIDER_STATE_FILE);
    const record = JSON.stringify({
      v: 1, token: 'a'.repeat(32), phase: 'running', ownerPid: process.pid,
      childPid: alive ? process.pid : 2_147_483_647, at: Date.now(),
    });
    const override = path.join(dir, OVERRIDE_FILE);
    const owned = path.join(dir, ROUTING_OWNED_FILE);
    const claim = path.join(dir, PROVIDER_NOTICE_CLAIM_DIR, 'abc-0123456789abcdef');
    await Promise.all([
      fsAsync.writeFile(marker, record, { mode: 0o600 }), fsAsync.writeFile(snapshot, '{}'),
      fsAsync.writeFile(override, '{"version":1,"providers":{"kimi":"off"}}', { mode: 0o600 }),
      fsAsync.writeFile(owned, '{"version":1,"authFallbacks":{}}', { mode: 0o600 }),
      fsAsync.mkdir(claim, { recursive: true, mode: 0o700 }),
    ]);
    await proxyCommand.parseAsync(['--disable'], { from: 'user' });
    await expect(fsAsync.access(snapshot)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fsAsync.readFile(override, 'utf8')).toBe('{"version":1,"providers":{"kimi":"off"}}');
    expect(await fsAsync.readFile(owned, 'utf8')).toBe('{"version":1,"authFallbacks":{}}');
    expect((await fsAsync.lstat(claim)).isDirectory()).toBe(true);
    if (alive) expect(await fsAsync.readFile(marker, 'utf8')).toBe(record);
    else await expect(fsAsync.access(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    process.exitCode = exitCode;
    vi.unstubAllEnvs();
    await fsAsync.rm(home, { recursive: true, force: true });
  }
});

it.each(['cold', 'missing'])('proxy disable restores the shipped model and keeps the saved bare pair with a %s catalog', async mode => {
  const home = await fsAsync.realpath(await fsAsync.mkdtemp(path.join(os.tmpdir(), TEMP_HOME_PREFIX)));
  assertTempHome(home);
  const dir = path.join(home, '.devflow');
  const claudeDir = path.join(home, '.claude');
  const agent = path.join(claudeDir, 'agents', 'devflow', 'code.md');
  const mapping = path.join(dir, 'agent-models.json');
  const saved = '{"version":1,"agents":{"code":{"model":"grok","provider":"cursor"}}}\n';
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', claudeDir);
  const exitCode = process.exitCode;
  try {
    await fsAsync.mkdir(dir);
    await fsAsync.mkdir(path.dirname(agent), { recursive: true });
    await fsAsync.writeFile(agent, '---\nname: Code\nmodel: grok\nprovider: cursor\n---\n');
    await fsAsync.writeFile(mapping, saved);
    await fsAsync.writeFile(path.join(dir, 'proxy.json'), '{"enabled":true,"port":49123}');
    if (mode === 'missing') await writeCache(modelCacheDir(dir), `external-models-v2-${PINNED_RELAY_VERSION}`,
      JSON.stringify(modelPayload([modelRow('cursor', 'composer')])), 60_000);
    await proxyCommand.parseAsync(['--disable'], { from: 'user' });
    expect(process.exitCode).toBe(exitCode);
    expect(await fsAsync.readFile(agent, 'utf8')).toBe('---\nname: Code\nmodel: sonnet\neffort: high\n---\n');
    expect(await fsAsync.readFile(mapping, 'utf8')).toBe(saved);
  } finally {
    proxyCommand.setOptionValue('disable', undefined);
    process.exitCode = exitCode;
    vi.unstubAllEnvs();
    await fsAsync.rm(home, { recursive: true, force: true });
  }
});

it('runs handover before a stale-only background refresh, never from a manual refresh', async () => {
  const home = await fsAsync.realpath(await fsAsync.mkdtemp(path.join(os.tmpdir(), TEMP_HOME_PREFIX)));
  assertTempHome(home);
  const dir = path.join(home, '.devflow');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  const exitCode = process.exitCode;
  const handover = vi.spyOn(upgrade, 'runRelayUpgradeLocked').mockResolvedValue('done');
  const info = vi.spyOn(p.log, 'info').mockImplementation(() => {});
  try {
    await fsAsync.mkdir(dir, { mode: 0o700 });
    await fsAsync.writeFile(path.join(dir, 'proxy.json'), '{"enabled":true,"port":49123}');
    await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeProviderState(handle, {
      schema: 1, checkStatus: 'ok', resultAt: Date.now(), pendingSince: null, providers: [],
    }));
    proxyCommand.setOptionValue('disable', undefined);
    await proxyCommand.parseAsync(['--refresh-state', '--if-stale'], { from: 'user' });
    expect(handover).not.toHaveBeenCalled();
    await proxyCommand.parseAsync(['--refresh-state', '--if-stale', '--background-refresh'], { from: 'user' });
    expect(handover).toHaveBeenCalledOnce();
    expect(info).not.toHaveBeenCalled();
  } finally {
    for (const flag of ['refreshState', 'ifStale', 'backgroundRefresh']) proxyCommand.setOptionValue(flag, undefined);
    process.exitCode = exitCode;
    info.mockRestore();
    handover.mockRestore();
    vi.unstubAllEnvs();
    await fsAsync.rm(home, { recursive: true, force: true });
  }
});

describe('refresh with a cold swap', () => {
  let home: string;
  let dir: string;
  const claim = { relay: { pid: 1, nonce: 'a'.repeat(32), version: '0.14.0' }, record: '{}\n', at: 1,
    target: { port: 49123, binPath: '/bin', configPath: '/config', version: '0.15.1' } };
  const exitCode = process.exitCode;
  const resetOptions = () => {
    for (const option of proxyCommand.options) proxyCommand.setOptionValue(option.attributeName(), undefined);
  };
  const spies = () => ({
    wait: vi.spyOn(coldSwap, 'waitForIdleRelay').mockResolvedValue(claim),
    swap: vi.spyOn(coldSwap, 'runColdSwapLocked').mockResolvedValue('done'),
    release: vi.spyOn(coldSwap, 'releaseColdSwapClaim').mockResolvedValue(undefined),
    handover: vi.spyOn(upgrade, 'runRelayUpgradeLocked').mockResolvedValue('none'),
  });

  beforeEach(async () => {
    home = await fsAsync.realpath(await fsAsync.mkdtemp(path.join(os.tmpdir(), TEMP_HOME_PREFIX)));
    assertTempHome(home);
    dir = path.join(home, '.devflow');
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    await fsAsync.mkdir(dir, { mode: 0o700 });
    await fsAsync.writeFile(path.join(dir, 'proxy.json'), '{"enabled":true,"port":49123}');
    resetOptions();
  });

  afterEach(async () => {
    resetOptions();
    process.exitCode = exitCode;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fsAsync.rm(home, { recursive: true, force: true });
  });

  it('waits first, then swaps in the slot of the handover, so the refresh sees the new relay', async () => {
    const { wait, swap, release, handover } = spies();
    await proxyCommand.parseAsync(['--refresh-state', '--background-refresh', '--swap-relay'], { from: 'user' });
    expect(wait).toHaveBeenCalledExactlyOnceWith(dir, expect.anything());
    expect(swap).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ devflowDir: dir }), claim, expect.anything());
    expect(handover).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it('runs the handover when the wait gave no claim', async () => {
    const { wait, swap, release, handover } = spies();
    wait.mockResolvedValue(undefined);
    await proxyCommand.parseAsync(['--refresh-state', '--background-refresh', '--swap-relay'], { from: 'user' });
    expect(handover).toHaveBeenCalledOnce();
    expect(swap).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it('never waits for a launch that did not ask for the swap', async () => {
    const { wait, swap, handover } = spies();
    await proxyCommand.parseAsync(['--refresh-state', '--background-refresh'], { from: 'user' });
    expect(wait).not.toHaveBeenCalled();
    expect(swap).not.toHaveBeenCalled();
    expect(handover).toHaveBeenCalledOnce();
  });

  it.each(['cold swap', 'upgrade'] as const)('resets an agent file that names the removed Cursor route before the %s', async kind => {
    const { wait, swap, handover } = spies();
    const agent = path.join(home, '.claude', 'agents', 'devflow', 'code.md');
    await fsAsync.mkdir(path.dirname(agent), { recursive: true });
    await fsAsync.writeFile(agent, '---\nname: Code\nmodel: cursor:grok-4.5\n---\n');
    const [chosen, other] = kind === 'cold swap' ? [swap, handover] : [handover, swap];
    if (kind === 'upgrade') wait.mockResolvedValue(undefined);
    const atSwap: string[] = [];
    chosen.mockImplementation(async () => { atSwap.push(await fsAsync.readFile(agent, 'utf8')); return 'failed'; });
    await proxyCommand.parseAsync(['--refresh-state', '--background-refresh', '--swap-relay'], { from: 'user' });
    expect(atSwap).toEqual(['---\nname: Code\nmodel: sonnet\neffort: high\n---\n']);
    expect(other).not.toHaveBeenCalled();
  });

  it('gives the claim back and keeps the relay when an agent file cannot be reset', async () => {
    const { swap, release, handover } = spies();
    const folder = path.join(home, '.claude', 'agents', 'devflow');
    await fsAsync.mkdir(folder, { recursive: true });
    await fsAsync.writeFile(path.join(folder, 'no-default.md'), '---\nname: Fixture\nmodel: grok\n---\n');
    await proxyCommand.parseAsync(['--refresh-state', '--background-refresh', '--swap-relay'], { from: 'user' });
    expect(swap).not.toHaveBeenCalled();
    expect(handover).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledExactlyOnceWith(dir, claim, expect.anything());
    expect(await fsAsync.readFile(path.join(dir, 'logs', 'proxy.log'), 'utf8')).toContain('no-default.md names the removed Cursor route.');
  });

  it('reports the path and code and leaves proxy state intact when disable cannot take the lock', async () => {
    const pathToLock = path.join(dir, updateLock.PROXY_UPDATE_LOCK_NAME);
    const failure = { ok: false, error: 'refused', path: pathToLock, code: 'EPERM' } as const;
    vi.spyOn(updateLock, 'withProxyUpdateLock').mockResolvedValueOnce(failure);
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => undefined);
    const before = await fsAsync.readFile(path.join(dir, 'proxy.json'));

    await proxyCommand.parseAsync(['--disable'], { from: 'user' });

    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`"${pathToLock}" (EPERM)`));
    expect(await fsAsync.readFile(path.join(dir, 'proxy.json'))).toEqual(before);
  });

  it('gives the claim back when the refresh cannot take the update lock', async () => {
    const { swap, release } = spies();
    vi.spyOn(updateLock, 'proxySwapWaitOptions').mockReturnValue({ wait: 'extended', waitMs: 100, onBusy: () => undefined });
    const outcome = await withProxyUpdateLock(dir, { wait: 'none' }, () =>
      proxyCommand.parseAsync(['--refresh-state', '--background-refresh', '--swap-relay'], { from: 'user' }));
    expect(outcome.ok).toBe(true);
    expect(swap).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledExactlyOnceWith(dir, claim, expect.anything());
  });

  it('waits for the update lock after a claim, so a short refresh does not take its slot', async () => {
    const { swap, release } = spies();
    const wait = vi.spyOn(updateLock, 'proxySwapWaitOptions');
    const holder = withProxyUpdateLock(dir, { wait: 'none' }, () => new Promise<void>(resolve => setTimeout(resolve, 300)));
    await proxyCommand.parseAsync(['--refresh-state', '--background-refresh', '--swap-relay'], { from: 'user' });
    expect((await holder).ok).toBe(true);
    expect(wait).toHaveBeenCalled();
    expect(swap).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
  });

  it('does not wait for the update lock when the wait gave no claim', async () => {
    const { wait: waitForIdle } = spies();
    waitForIdle.mockResolvedValue(undefined);
    const wait = vi.spyOn(updateLock, 'proxySwapWaitOptions');
    await proxyCommand.parseAsync(['--refresh-state', '--background-refresh', '--swap-relay'], { from: 'user' });
    expect(wait).not.toHaveBeenCalled();
  });

  it.each([
    ['without the background refresh', ['--refresh-state', '--swap-relay']],
    ['without the refresh', ['--swap-relay']],
    ['with a provider', ['--provider', 'kimi', '--swap-relay']],
  ])('refuses the swap flag %s', async (_name, args) => {
    const { wait } = spies();
    const error = vi.spyOn(p.log, 'error').mockImplementation(() => {});
    await proxyCommand.parseAsync(args, { from: 'user' });
    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledOnce();
    expect(wait).not.toHaveBeenCalled();
  });
});

vi.mock('child_process', async importOriginal => {
  const real = await importOriginal<typeof import('child_process')>();
  return { ...real, spawn: vi.fn(real.spawn) };
});

describe('proxy status fallback rules', () => {
  let home: string;
  let payload: object;
  const healthGet = vi.fn<ProxyPreflightDeps['httpGet']>();
  const verify = verifyRelayIdentity;
  const source = 'devflow-sonnet-fixture';
  const claudeModel = 'claude-sonnet-4-6';
  const managed = { primary: 'anthropic', claudeModel, fallbacks: [{ target: 'codex:sol' }] };
  const routing = (rules: object) => fsAsync.writeFile(path.join(home, '.devflow/proxy-routing.json'), JSON.stringify(rules), { mode: 0o600 });
  const lines = () => [p.log.info, p.log.warn, p.log.error].flatMap(fn => vi.mocked(fn).mock.calls.flat());
  const resetOptions = () => {
    for (const option of proxyCommand.options) proxyCommand.setOptionValue(option.attributeName(), undefined);
  };

  beforeEach(async () => {
    home = await fsAsync.mkdtemp(path.join(os.tmpdir(), TEMP_HOME_PREFIX));
    assertTempHome(home);
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, '.claude'));
    for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(p.log, level).mockImplementation(() => {});
    vi.mocked(cpSpawn).mockClear().mockImplementation(() => { throw new Error('Status must not start a child process'); });
    payload = { name: 'subswitch', version: PINNED_RELAY_VERSION, pid: 1, nonce: 'a'.repeat(32) };
    healthGet.mockReset().mockImplementation(async () => ({ ok: true, value: JSON.stringify(payload) }));
    vi.spyOn(identity, 'verifyRelayIdentity').mockImplementation(port => verify(port, { probeTcp: async () => 'connected', httpGet: healthGet }));
    await fsAsync.mkdir(path.join(home, '.devflow'));
    await fsAsync.writeFile(path.join(home, '.devflow/proxy.json'), JSON.stringify({ enabled: true, port: 49_201 }), { mode: 0o600 });
    // The record names the PID of the health reply, so status has nothing to say about the owner of the port.
    await fsAsync.writeFile(path.join(home, '.devflow/proxy.pid'), '1\n', { mode: 0o600 });
    vi.spyOn(relayOwnership, 'realResolveListeningPid').mockResolvedValue(null);
    resetOptions();
  });

  afterEach(async () => {
    resetOptions();
    vi.mocked(cpSpawn).mockReset();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fsAsync.rm(home, { recursive: true, force: true });
  });

  it.each([
    ['live', { modelRedirects: [{ source, kind: 'primary', enabled: true, claudeModel, fallbacks: 1 }] }],
    ['awaiting reload', {}],
    ['awaiting reload', { modelRedirects: [{ source, kind: 'primary', enabled: true, claudeModel: 'claude-opus-4-6', fallbacks: 1 }] }],
    ['awaiting reload', { modelRedirects: [{ source, kind: 'primary', enabled: true, claudeModel, fallbacks: 1 },
      { source: 'devflow-removed', kind: 'primary', enabled: true, claudeModel, fallbacks: 1 }] }],
    ['not confirmed', { modelRedirects: {} }],
    ['not confirmed', { version: '0.14.0' }],
    ['not confirmed', { version: '0.12.0' }],
    ['not confirmed', { name: 'other' }],
  ] as const)('reports %s from the existing listener check (%j)', async (state, health) => {
    payload = { ...payload, ...health };
    const dir = path.join(home, '.devflow');
    await fsAsync.writeFile(path.join(dir, 'agent-models.json'), JSON.stringify({ version: 1, agents: {
      explore: { fallback: ['sol'] }, plan: { fallback: ['k-test'] }, code: { model: 'sol' }, debug: { model: 'k-test' },
      review: { model: 'cursor:grok', provider: 'codex', fallback: ['sol'] },
      design: { model: 'unlisted', provider: 'codex', fallback: ['sol'] },
    } }), { mode: 0o600 });
    await fsAsync.writeFile(path.join(dir, PROVIDER_STATE_FILE), JSON.stringify({
      schema: 1, relayCapable: true, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
      providers: ['codex', 'kimi'].map(id => ({ id, state: id === 'codex' ? 'signed_in' : 'signed_out', active: true, expiresAt: null, renewable: false })),
    }), { mode: 0o600 });
    vi.spyOn(discovery, 'getExternalModelsCached').mockReturnValue(modelCatalog([modelRow('codex', 'sol'), modelRow('kimi', 'k-test')]));
    await routing({ providers: { kimi: {} }, modelRedirects: { [source]: managed,
      'devflow-retired': { ...managed, enabled: false },
      opus: { target: 'codex:sol' }, 'user-plan': managed, 'user-kimi': { ...managed, fallbacks: [{ target: 'kimi:k-test' }] } } });
    const files = await fsAsync.readdir(dir);
    const before = await Promise.all(files.map(file => fsAsync.readFile(path.join(dir, file))));
    await proxyCommand.parseAsync(['--status'], { from: 'user' });
    expect(lines()).toContain(`External-mapped agents: ${color.cyan('1')}`);
    expect(lines()).toContainEqual(expect.stringContaining('Kimi: routing off, mode auto (default), provisioned yes, authorized no, signed out'));
    expect(lines()).toContainEqual(expect.stringContaining('Codex: routing on, mode auto (default), provisioned not required, authorized yes, signed in'));
    expect(lines()).toContain('Fallbacks: 1 agent, 1 Devflow rule, 2 user rules.');
    expect(lines()).toContain('Main-session routing rules: opus.');
    expect(lines()).toContain(`Devflow fallback rules: ${state}.`);
    // The path of the relay log holds the folder name of the relay. The words around it do not name the relay package.
    const relayLog = path.join(home, '.cache', 'subswitch', 'relay', '49201', 'relay.log');
    expect(lines().join('\n')).toContain(relayLog);
    expect(lines().join('\n').replace(relayLog, '')).not.toMatch(/subswitch|restart|paid|workspace/i);
    expect(identity.verifyRelayIdentity).toHaveBeenCalledOnce();
    expect(healthGet).toHaveBeenCalledOnce();
    expect(cpSpawn).not.toHaveBeenCalled();
    expect(await fsAsync.readdir(dir)).toEqual(files);
    expect(await Promise.all(files.map(file => fsAsync.readFile(path.join(dir, file))))).toEqual(before);
  });

  describe('the relay update line', () => {
    const waits = 'The relay update waits for an idle moment.';
    const restart = 'Restart external model routing: devflow proxy --disable, then devflow proxy --enable.';
    const saveRecord = (state: string, reason?: string, running = '0.14.0') => fsAsync.writeFile(
      path.join(home, '.devflow/proxy-relay-upgrade.json'),
      JSON.stringify({ pair: { running, installed: PINNED_RELAY_VERSION }, state, at: Date.now() - 1_000, ...(reason === undefined ? {} : { reason }) }),
      { mode: 0o600 });
    const status = async () => {
      payload = { ...payload, version: '0.14.0' };
      await proxyCommand.parseAsync(['--status'], { from: 'user' });
      expect(cpSpawn).not.toHaveBeenCalled();
      return lines();
    };

    it.each(['waiting', 'busy'])('shows that the update waits while the record says %s', async state => {
      await saveRecord(state);
      const shown = await status();
      expect(shown).toContain(waits);
      expect(shown).not.toContain(restart);
    });

    it('shows the reason of a failed update and the manual restart line', async () => {
      await saveRecord('failed', 'stop-failed');
      const shown = await status();
      expect(shown).toContain('The relay update failed: the old relay did not stop.');
      expect(shown).toContain(restart);
      expect(shown).not.toContain(waits);
    });

    it.each([
      ['no record', async () => {}],
      ['a failed record without a reason', () => saveRecord('failed')],
      ['a waiting record for another running version', () => saveRecord('waiting', undefined, '0.13.0')],
    ])('shows no update line for %s', async (_name, seed) => {
      await seed();
      const shown = await status();
      expect(shown.filter(line => line.startsWith('The relay update'))).toEqual([]);
    });
  });

  it('names a bad user rule and keeps its bytes', async () => {
    await routing({ modelRedirects: { 'user-first': { target: 'together:sample', metered: true }, opus: { target: 'kimi:k2' } } });
    const file = path.join(home, '.devflow/proxy-routing.json');
    const before = await fsAsync.readFile(file);
    await proxyCommand.parseAsync(['--status'], { from: 'user' });
    expect(lines()).toContain('Your routing rule user-first needs a main-session name.');
    expect(lines()).toContain('Your routing rule opus needs the Kimi routing block.');
    expect(await fsAsync.readFile(file)).toEqual(before);
  });

  it('escapes an invalid user rule name in the status warning and keeps the config bytes', async () => {
    await routing({ modelRedirects: { ['user\n\u009b"é']: { target: 'kimi:k2' } } });
    const file = path.join(home, '.devflow/proxy-routing.json');
    const before = await fsAsync.readFile(file);
    await proxyCommand.parseAsync(['--status'], { from: 'user' });
    expect(vi.mocked(p.log.warn).mock.calls.filter(([line]) => line.startsWith('Your routing rule '))).toEqual([
      ['Your routing rule "user\\n\\u009b\\"\\u00e9" has an invalid name.'],
    ]);
    expect(await fsAsync.readFile(file)).toEqual(before);
  });

  it('reports a rejected repair without another doctor or a change to user rules', async () => {
    const dir = path.join(home, '.devflow');
    const file = path.join(dir, 'proxy-routing.json');
    await routing({ modelRedirects: { [source]: managed, opus: { primary: 'anthropic', triggers: ['unknown'] } } });
    const before = await fsAsync.readFile(file);
    const runDoctor = vi.fn(async () => ({ ok: false, error: 'config-error' } as const));
    const outcome = await refreshProviderState(dir, {}, { runDoctor,
      resolveBin: async () => ({ ok: true, value: { binPath: 'unused', npxWarning: false } }),
      log: async () => {},
    });
    expect(outcome).toBe('pending');
    await proxyCommand.parseAsync(['--status'], { from: 'user' });
    expect(lines()).toContain('The last check rejected the config with Devflow rules retired. Check your routing settings.');
    expect(runDoctor).toHaveBeenCalledTimes(2);
    expect(await fsAsync.readFile(file)).toEqual(before);
    expect(cpSpawn).not.toHaveBeenCalled();
  });

  it('shows one warning after a partial refresh and no warning after recovery', async () => {
    const stateFile = path.join(home, '.devflow', PROVIDER_STATE_FILE);
    const state = { schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null, providers: [] };
    const warning = 'Warning: Devflow skipped fallback rules. Affected agents stay on Claude.';
    await routing({ providers: { kimi: {} } });
    await fsAsync.writeFile(stateFile, JSON.stringify({ ...state, ruleChangesSkipped: true }), { mode: 0o600 });
    await proxyCommand.parseAsync(['--status'], { from: 'user' });
    expect(lines().filter(line => line.includes('skipped fallback'))).toEqual([warning]);

    vi.clearAllMocks();
    await fsAsync.writeFile(stateFile, JSON.stringify(state));
    await proxyCommand.parseAsync(['--status'], { from: 'user' });
    expect(lines().filter(line => line.includes('skipped fallback'))).toEqual([]);
  });

  it('adds no lines or probes for an empty rule set', async () => {
    await routing({});
    await proxyCommand.parseAsync(['--status'], { from: 'user' });
    const withoutRules = lines();
    expect(withoutRules.join('\n')).not.toMatch(/Fallbacks:|fallback rules:|Main-session routing rules:/i);
    vi.clearAllMocks();
    await routing({ modelRedirects: {} });
    await proxyCommand.parseAsync(['--status'], { from: 'user' });
    expect(lines()).toEqual(withoutRules);
    expect(healthGet).toHaveBeenCalledOnce();
    expect(cpSpawn).not.toHaveBeenCalled();
  });
});

const DEVFLOW_DIR = '/home/test/.devflow';
const DEFAULT_PORT = 4141;
const OUR_URL = `http://127.0.0.1:${DEFAULT_PORT}`;

// ─── applyProxyEnv ───────────────────────────────────────────────────────────

describe('applyProxyEnv', () => {
  it('sets ANTHROPIC_BASE_URL to relay URL', () => {
    const result = JSON.parse(applyProxyEnv(JSON.stringify({}), DEFAULT_PORT));
    expect((result.env as Record<string, string>).ANTHROPIC_BASE_URL).toBe(OUR_URL);
  });

  it('creates env object when settings has none', () => {
    const result = JSON.parse(applyProxyEnv(JSON.stringify({ hooks: {} }), DEFAULT_PORT));
    expect((result.env as Record<string, string>).ANTHROPIC_BASE_URL).toBe(OUR_URL);
  });

  it('preserves other env vars', () => {
    const input = JSON.stringify({ env: { SOME_OTHER_VAR: 'keep' } });
    const result = JSON.parse(applyProxyEnv(input, DEFAULT_PORT));
    const env = result.env as Record<string, string>;
    expect(env.ANTHROPIC_BASE_URL).toBe(OUR_URL);
    expect(env.SOME_OTHER_VAR).toBe('keep');
  });

  it('uses the correct port in URL', () => {
    const result = JSON.parse(applyProxyEnv(JSON.stringify({}), 9999));
    expect((result.env as Record<string, string>).ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:9999');
  });

  it('is idempotent — double apply produces same result', () => {
    const once = applyProxyEnv(JSON.stringify({}), DEFAULT_PORT);
    const twice = applyProxyEnv(once, DEFAULT_PORT);
    expect(JSON.parse(twice).env.ANTHROPIC_BASE_URL).toBe(OUR_URL);
  });

  it('does not mutate input — returns new serialized string', () => {
    const input = JSON.stringify({});
    applyProxyEnv(input, DEFAULT_PORT);
    expect(JSON.parse(input).env).toBeUndefined();
  });

  it('throws on malformed JSON', () => {
    expect(() => applyProxyEnv('not json', DEFAULT_PORT)).toThrow(SyntaxError);
  });
});

// ─── stripProxyEnv ───────────────────────────────────────────────────────────
//
// REG-1 regression: the old implementation used OUR_BASE_URL_PATTERN which matched
// ANY localhost port.  A user with LiteLLM on 127.0.0.1:4000 had ANTHROPIC_BASE_URL
// silently deleted on every `devflow init`.  The fix scopes the strip to the exact
// managed port Devflow owns (proxy.json.port or DEFAULT_PROXY_PORT).

describe('stripProxyEnv', () => {
  it('removes ANTHROPIC_BASE_URL when it matches our relay on the managed port', () => {
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: OUR_URL, OTHER: 'keep' } });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    expect((result.env as Record<string, string>).ANTHROPIC_BASE_URL).toBeUndefined();
    expect((result.env as Record<string, string>).OTHER).toBe('keep');
  });

  it('removes env object entirely when relay URL was the only key', () => {
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: OUR_URL } });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    expect(result.env).toBeUndefined();
  });

  it('does NOT remove ANTHROPIC_BASE_URL when it points to a foreign HTTPS gateway', () => {
    const foreignUrl = 'https://my-custom-gateway.example.com';
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: foreignUrl } });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    expect((result.env as Record<string, string>).ANTHROPIC_BASE_URL).toBe(foreignUrl);
  });

  it('does NOT remove ANTHROPIC_BASE_URL when it uses HTTPS (not our relay)', () => {
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://127.0.0.1:4141' } });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    expect((result.env as Record<string, string>).ANTHROPIC_BASE_URL).toBe('https://127.0.0.1:4141');
  });

  // REG-1 regression: foreign localhost URL must survive init-path strip
  it('REG-1: does NOT strip a localhost URL on a port Devflow does not manage', () => {
    // User has their own LiteLLM gateway on 4000; Devflow manages 4141.
    const litellmUrl = 'http://127.0.0.1:4000';
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: litellmUrl } });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT /* 4141 */));
    // 4000 ≠ 4141 → must NOT be stripped
    expect((result.env as Record<string, string>).ANTHROPIC_BASE_URL).toBe(litellmUrl);
  });

  // REG-1 regression: our port IS stripped when managed port matches
  it('REG-1: strips relay URL on a non-default managed port when port matches', () => {
    const customPortUrl = 'http://127.0.0.1:9999';
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: customPortUrl } });
    const result = JSON.parse(stripProxyEnv(input, 9999 /* managedPort */));
    expect(result.env).toBeUndefined();
  });

  // REG-1 regression: ours-other-port (not managed) is left alone
  it('REG-1: does NOT strip ours-other-port URL when managed port is different', () => {
    // URL=5000 (old enable), managed port now 4141 → 5000 is not our current port
    const oldUrl = 'http://127.0.0.1:5000';
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: oldUrl } });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT /* 4141 */));
    expect((result.env as Record<string, string>).ANTHROPIC_BASE_URL).toBe(oldUrl);
  });

  it('is a no-op when ANTHROPIC_BASE_URL not set', () => {
    const input = JSON.stringify({ env: { SOME_VAR: 'value' } });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    expect((result.env as Record<string, string>).SOME_VAR).toBe('value');
  });

  it('is a no-op when env block absent', () => {
    const input = JSON.stringify({ hooks: {} });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    expect(result.env).toBeUndefined();
  });

  it('is idempotent — double strip is the same as single strip', () => {
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: OUR_URL } });
    const once = stripProxyEnv(input, DEFAULT_PORT);
    const twice = stripProxyEnv(once, DEFAULT_PORT);
    expect(JSON.parse(twice).env).toBeUndefined();
  });

  it('does not mutate input', () => {
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: OUR_URL } });
    stripProxyEnv(input, DEFAULT_PORT);
    expect(JSON.parse(input).env.ANTHROPIC_BASE_URL).toBe(OUR_URL);
  });
});

// ─── readProxyEnvState ───────────────────────────────────────────────────────

describe('readProxyEnvState', () => {
  it('returns "ours" when ANTHROPIC_BASE_URL matches relay on given port', () => {
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: OUR_URL } });
    expect(readProxyEnvState(input, DEFAULT_PORT)).toBe('ours');
  });

  it('returns "ours-other-port" when relay URL but different port', () => {
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999' } });
    expect(readProxyEnvState(input, DEFAULT_PORT)).toBe('ours-other-port');
  });

  it('returns "foreign" when ANTHROPIC_BASE_URL points to a different gateway', () => {
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://custom.gateway.io' } });
    expect(readProxyEnvState(input, DEFAULT_PORT)).toBe('foreign');
  });

  it('returns "absent" when ANTHROPIC_BASE_URL not set', () => {
    const input = JSON.stringify({ env: { OTHER_VAR: 'value' } });
    expect(readProxyEnvState(input, DEFAULT_PORT)).toBe('absent');
  });

  it('returns "absent" when env block absent', () => {
    const input = JSON.stringify({});
    expect(readProxyEnvState(input, DEFAULT_PORT)).toBe('absent');
  });

  it('returns "foreign" for HTTPS relay-looking URL (we only use http)', () => {
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://127.0.0.1:4141' } });
    expect(readProxyEnvState(input, DEFAULT_PORT)).toBe('foreign');
  });
});

// ─── addProxyHooks / removeProxyHooks / hasProxyHooks ────────────────────────

describe('addProxyHooks', () => {
  it('adds ensure-proxy to both SessionStart and UserPromptSubmit', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    expect(hasProxyHooks(settings)).toBe(true);
    const sessionHooks = settings.hooks?.['SessionStart'];
    const promptHooks = settings.hooks?.['UserPromptSubmit'];
    expect(sessionHooks?.some(m => m.hooks.some(h => h.command.includes('ensure-proxy')))).toBe(true);
    expect(promptHooks?.some(m => m.hooks.some(h => h.command.includes('ensure-proxy')))).toBe(true);
  });

  it('sets timeout 15 on added hooks', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    const sessionEntry = settings.hooks?.['SessionStart']?.[0].hooks[0];
    expect(sessionEntry?.timeout).toBe(15);
    const promptEntry = settings.hooks?.['UserPromptSubmit']?.[0].hooks[0];
    expect(promptEntry?.timeout).toBe(15);
  });

  it('includes run-hook ensure-proxy in command string', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    const cmd = settings.hooks?.['SessionStart']?.[0].hooks[0].command ?? '';
    expect(cmd).toContain('run-hook');
    expect(cmd).toContain('ensure-proxy');
  });

  it('uses devflowDir to build hook command path', () => {
    const settings: Settings = {};
    addProxyHooks(settings, '/custom/devflow');
    const cmd = settings.hooks?.['SessionStart']?.[0].hooks[0].command ?? '';
    expect(cmd).toContain('/custom/devflow');
  });

  it('is idempotent — adding twice does not duplicate hooks', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    addProxyHooks(settings, DEVFLOW_DIR);
    const sessionHooks = settings.hooks?.['SessionStart'] ?? [];
    const proxyCount = sessionHooks.filter(m => m.hooks.some(h => h.command.includes('ensure-proxy'))).length;
    expect(proxyCount).toBe(1);
  });

  it('repairs partial state — adds missing event when other is present', () => {
    // Only SessionStart exists
    const settings: Settings = {
      hooks: {
        'SessionStart': [{ hooks: [{ type: 'command', command: `${DEVFLOW_DIR}/scripts/hooks/run-hook ensure-proxy`, timeout: 15 }] }],
      },
    };
    const changed = addProxyHooks(settings, DEVFLOW_DIR);
    expect(changed).toBe(true);
    // UserPromptSubmit now also has it
    expect(settings.hooks?.['UserPromptSubmit']?.some(m => m.hooks.some(h => h.command.includes('ensure-proxy')))).toBe(true);
  });

  it('preserves other hooks on the same events', () => {
    const settings: Settings = {
      hooks: {
        'SessionStart': [{ hooks: [{ type: 'command', command: 'other-hook', timeout: 5 }] }],
      },
    };
    addProxyHooks(settings, DEVFLOW_DIR);
    const sessionHooks = settings.hooks?.['SessionStart'] ?? [];
    // Both hooks should be present
    expect(sessionHooks.some(m => m.hooks.some(h => h.command === 'other-hook'))).toBe(true);
    expect(sessionHooks.some(m => m.hooks.some(h => h.command.includes('ensure-proxy')))).toBe(true);
  });

  it('returns true when hooks were added', () => {
    const settings: Settings = {};
    expect(addProxyHooks(settings, DEVFLOW_DIR)).toBe(true);
  });

  it('returns false when hooks already present (no-op)', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    expect(addProxyHooks(settings, DEVFLOW_DIR)).toBe(false);
  });
});

describe('removeProxyHooks', () => {
  it('removes ensure-proxy from both events', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    removeProxyHooks(settings);
    expect(hasProxyHooks(settings)).toBe(false);
  });

  it('preserves other hooks on the same events', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    settings.hooks!['SessionStart']!.push({ hooks: [{ type: 'command', command: 'other-hook', timeout: 5 }] });
    removeProxyHooks(settings);
    const sessionHooks = settings.hooks?.['SessionStart'] ?? [];
    expect(sessionHooks.some(m => m.hooks.some(h => h.command === 'other-hook'))).toBe(true);
    expect(sessionHooks.some(m => m.hooks.some(h => h.command.includes('ensure-proxy')))).toBe(false);
  });

  it('cleans up empty hooks event array', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    // remove leaves hooks.SessionStart/UserPromptSubmit empty — should delete keys
    removeProxyHooks(settings);
    expect(settings.hooks?.['SessionStart']).toBeUndefined();
    expect(settings.hooks?.['UserPromptSubmit']).toBeUndefined();
  });

  it('cleans up empty hooks object', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    removeProxyHooks(settings);
    expect(settings.hooks).toBeUndefined();
  });

  it('is a no-op when hooks are not present', () => {
    const settings: Settings = {};
    expect(() => removeProxyHooks(settings)).not.toThrow();
  });

  it('returns true when hooks were removed', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    expect(removeProxyHooks(settings)).toBe(true);
  });

  it('returns false when nothing to remove', () => {
    const settings: Settings = {};
    expect(removeProxyHooks(settings)).toBe(false);
  });

  it('is idempotent — removing twice does not throw', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    removeProxyHooks(settings);
    expect(() => removeProxyHooks(settings)).not.toThrow();
    expect(removeProxyHooks(settings)).toBe(false);
  });
});

describe('hasProxyHooks', () => {
  it('returns false for empty settings', () => {
    expect(hasProxyHooks({})).toBe(false);
  });

  it('returns true after addProxyHooks', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    expect(hasProxyHooks(settings)).toBe(true);
  });

  it('returns false after removeProxyHooks', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    removeProxyHooks(settings);
    expect(hasProxyHooks(settings)).toBe(false);
  });

  it('accepts a JSON string (object or string)', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    expect(hasProxyHooks(JSON.stringify(settings))).toBe(true);
  });

  it('returns true when only one event is present (partial state)', () => {
    const settings: Settings = {
      hooks: {
        'SessionStart': [{ hooks: [{ type: 'command', command: `${DEVFLOW_DIR}/scripts/hooks/run-hook ensure-proxy`, timeout: 15 }] }],
      },
    };
    expect(hasProxyHooks(settings)).toBe(true);
  });

  it('returns false when hooks exist but none are ensure-proxy', () => {
    const settings: Settings = {
      hooks: {
        'SessionStart': [{ hooks: [{ type: 'command', command: 'other-hook', timeout: 5 }] }],
      },
    };
    expect(hasProxyHooks(settings)).toBe(false);
  });
});

// ─── D-EXACT-HOOK-OWNER: ensure-proxy is matched exactly (#391) ─────────────

describe('ensure-proxy hook ownership is exact (#391)', () => {
  const RUN = `${DEVFLOW_DIR}/scripts/hooks/run-hook ensure-proxy`;
  /** User groups whose every hook mentions ensure-proxy; none is devflow's. */
  const USER_SESSION = { matcher: 'startup', hooks: [
    { type: 'command', command: '~/bin/ensure-proxy.sh', timeout: 3 },
    { type: 'command', command: '/opt/tools/run-hook ensure-proxy' },
  ] };
  const USER_PROMPT = { hooks: [{ type: 'command', command: 'echo ensure-proxy >> /tmp/log' }] };
  const userSettings = (): Settings => ({ hooks: { SessionStart: [USER_SESSION], UserPromptSubmit: [USER_PROMPT] } });

  it('user hooks that contain the word ensure-proxy are not the proxy hook', () => {
    expect(hasProxyHooks(userSettings())).toBe(false);
  });

  it('disable on settings holding only user groups changes nothing', () => {
    const settings = userSettings();
    expect(removeProxyHooks(settings)).toBe(false);
    expect(settings).toEqual(userSettings());
  });

  it('enable registers devflow\'s hook on both events after the untouched user groups; disable restores them', () => {
    const settings = userSettings();

    expect(addProxyHooks(settings, DEVFLOW_DIR)).toBe(true);
    expect(settings.hooks?.SessionStart).toEqual([USER_SESSION, { hooks: [{ type: 'command', command: RUN, timeout: 15 }] }]);
    expect(settings.hooks?.UserPromptSubmit).toEqual([USER_PROMPT, { hooks: [{ type: 'command', command: RUN, timeout: 15 }] }]);

    expect(removeProxyHooks(settings)).toBe(true);
    expect(settings).toEqual(userSettings());
  });

  it('removes only devflow\'s hook from a shared group and keeps the siblings in order', () => {
    const settings: Settings = { hooks: { SessionStart: [{ hooks: [
      { type: 'command', command: 'say hello' },
      { type: 'command', command: RUN, timeout: 15 },
      { type: 'command', command: 'say ready' },
    ] }] } };

    expect(removeProxyHooks(settings)).toBe(true);
    expect(settings.hooks?.SessionStart).toEqual([{ hooks: [
      { type: 'command', command: 'say hello' },
      { type: 'command', command: 'say ready' },
    ] }]);
  });

  it.each([
    ['another directory', '/srv/old/.devflow/scripts/hooks/run-hook ensure-proxy'],
    ['a Windows path', 'C:\\Users\\u\\.devflow\\scripts\\hooks\\run-hook ensure-proxy'],
  ])('still recognises and removes devflow\'s hook registered under %s', (_label, command) => {
    const settings: Settings = { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command }] }] } };
    expect(hasProxyHooks(settings)).toBe(true);
    expect(removeProxyHooks(settings)).toBe(true);
    expect(settings.hooks).toBeUndefined();
  });
});

// ─── applyDisableToSettings ──────────────────────────────────────────────────
//
// Regression for the || short-circuit bug: when hooks were present, the old
// code `removeProxyHooks(s) || _stripProxyEnv(s)` short-circuited and never
// stripped ANTHROPIC_BASE_URL, leaving sessions pointed at a disabled relay.
//
// REG-1: the second argument is the managed port.  Tests use DEFAULT_PORT (4141)
// which matches OUR_URL — callers in production read proxy.json.port.

describe('applyDisableToSettings', () => {
  it('removes BOTH proxy hooks AND ANTHROPIC_BASE_URL when both are present (regression)', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);
    (settings as Record<string, unknown>).env = { ANTHROPIC_BASE_URL: OUR_URL };

    const changed = applyDisableToSettings(settings, DEFAULT_PORT);

    expect(changed).toBe(true);
    expect(hasProxyHooks(settings)).toBe(false);
    expect((settings as Record<string, unknown>).env).toBeUndefined();
  });

  it('removes only hooks when env var absent', () => {
    const settings: Settings = {};
    addProxyHooks(settings, DEVFLOW_DIR);

    const changed = applyDisableToSettings(settings, DEFAULT_PORT);

    expect(changed).toBe(true);
    expect(hasProxyHooks(settings)).toBe(false);
  });

  it('removes only ANTHROPIC_BASE_URL when hooks absent', () => {
    const settings = { env: { ANTHROPIC_BASE_URL: OUR_URL } } as unknown as Settings;

    const changed = applyDisableToSettings(settings, DEFAULT_PORT);

    expect(changed).toBe(true);
    expect((settings as Record<string, unknown>).env).toBeUndefined();
  });

  it('returns false when settings already clean (no-op)', () => {
    const settings: Settings = {};
    expect(applyDisableToSettings(settings, DEFAULT_PORT)).toBe(false);
  });

  it('does NOT strip ANTHROPIC_BASE_URL when it points to a foreign HTTPS gateway', () => {
    const settings = {
      env: { ANTHROPIC_BASE_URL: 'https://my-custom-gateway.example.com' },
    } as unknown as Settings;

    const changed = applyDisableToSettings(settings, DEFAULT_PORT);

    expect(changed).toBe(false);
    expect(
      (settings as Record<string, unknown> & { env: Record<string, string> }).env.ANTHROPIC_BASE_URL,
    ).toBe('https://my-custom-gateway.example.com');
  });

  // REG-1: disable strips OUR port but not a foreign localhost port
  it('REG-1: strips relay URL on the managed port', () => {
    const settings = { env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:5000' } } as unknown as Settings;
    const changed = applyDisableToSettings(settings, 5000 /* managedPort = our port */);
    expect(changed).toBe(true);
    expect((settings as Record<string, unknown>).env).toBeUndefined();
  });

  it('REG-1: does NOT strip a foreign localhost URL on a different port from managedPort', () => {
    // User's own LiteLLM on 4000; we manage 4141 → leave 4000 alone
    const settings = { env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000' } } as unknown as Settings;
    const changed = applyDisableToSettings(settings, DEFAULT_PORT /* 4141 */);
    expect(changed).toBe(false);
    expect(
      (settings as Record<string, unknown> & { env: Record<string, string> }).env.ANTHROPIC_BASE_URL,
    ).toBe('http://127.0.0.1:4000');
  });
});

// ─── runProxyPreflight ────────────────────────────────────────────────────────

/** Build a complete passing set of preflight deps for customization. */
function makeDeps(overrides: Partial<ProxyPreflightDeps> = {}): ProxyPreflightDeps {
  return {
    resolveProxyBin: vi.fn().mockResolvedValue({ ok: true, value: { binPath: '/path/to/relay.js', npxWarning: false } }),
    probeTcp: vi.fn().mockResolvedValue('absent'), // port free by default
    httpGet: vi.fn().mockResolvedValue({ ok: true, value: '{"name":"subswitch","version":"0.2.0","providers":[{"id":"anthropic","configured":true,"modelCount":0}]}' }),
    readSettingsJson: vi.fn().mockResolvedValue('{}'),
    onWarn: vi.fn(),
    ...overrides,
  };
}

describe('runProxyPreflight', () => {
  const port = DEFAULT_PORT;

  // ① Routing runtime bin
  it('returns Err when resolveProxyBin fails', async () => {
    const deps = makeDeps({
      resolveProxyBin: vi.fn().mockResolvedValue({ ok: false, error: 'routing runtime missing — reinstall devflow-kit' }),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('routing runtime missing');
    }
  });

  // ③ Port probe — free
  it('returns Ok when all checks pass with port free', async () => {
    const deps = makeDeps();
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.adopted).toBe(false);
      expect(result.value.binPath).toBe('/path/to/relay.js');
    }
  });

  // ③ Port probe — already ours (adopt)
  it('returns Ok with adopted:true when port is up and health matches our relay', async () => {
    const deps = makeDeps({
      probeTcp: vi.fn().mockResolvedValue('connected'), // port up
      httpGet: vi.fn().mockResolvedValue({ ok: true, value: '{"name":"subswitch","version":"0.2.0","providers":[{"id":"anthropic","configured":true,"modelCount":0}]}' }),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.adopted).toBe(true);
    }
  });

  // ③ Port probe — squatted by another app
  it('returns Err when port is up but health does not match our relay', async () => {
    const deps = makeDeps({
      probeTcp: vi.fn().mockResolvedValue('connected'),
      httpGet: vi.fn().mockResolvedValue({ ok: true, value: '{"name":"some-other-app"}' }),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('in use by another application');
    }
  });

  // ③ Port probe — squatted, health fails too
  it('returns Err when port is up but health request fails (not our relay)', async () => {
    const deps = makeDeps({
      probeTcp: vi.fn().mockResolvedValue('connected'),
      httpGet: vi.fn().mockResolvedValue({ ok: false, error: 'connection refused' }),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('Cannot verify the listener');
    }
  });

  // ④ Settings check — foreign ANTHROPIC_BASE_URL
  it('returns Err when ANTHROPIC_BASE_URL is set to a foreign gateway', async () => {
    const deps = makeDeps({
      readSettingsJson: vi.fn().mockResolvedValue(JSON.stringify({
        env: { ANTHROPIC_BASE_URL: 'https://custom.gateway.example.com' },
      })),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('ANTHROPIC_BASE_URL');
    }
  });

  // ④ Settings check — ANTHROPIC_API_KEY warning (non-fatal)
  it('calls onWarn when ANTHROPIC_API_KEY is present in settings', async () => {
    const onWarn = vi.fn();
    const deps = makeDeps({
      readSettingsJson: vi.fn().mockResolvedValue(JSON.stringify({
        env: { ANTHROPIC_API_KEY: 'sk-test-key' },
      })),
      onWarn,
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(true); // warning is non-fatal
    expect(onWarn).toHaveBeenCalledWith(expect.stringContaining('ANTHROPIC_API_KEY'));
  });

  // ④ Settings check — our own relay URL (not foreign)
  it('does not fail when ANTHROPIC_BASE_URL is already our relay URL', async () => {
    const deps = makeDeps({
      readSettingsJson: vi.fn().mockResolvedValue(JSON.stringify({
        env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` },
      })),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(true);
  });

  // ④ Settings check — settings.json unreadable
  it('returns Err when readSettingsJson throws', async () => {
    const deps = makeDeps({
      readSettingsJson: vi.fn().mockRejectedValue(new Error('ENOENT')),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('settings.json');
    }
  });

  // npxWarning propagated (from check ①)
  it('propagates npxWarning from resolveProxyBin', async () => {
    const deps = makeDeps({
      resolveProxyBin: vi.fn().mockResolvedValue({ ok: true, value: { binPath: '/path/.../relay.js', npxWarning: true } }),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.npxWarning).toBe(true);
    }
  });

  it('refuses when the health probe does not finish', async () => {
    const deps = makeDeps({
      probeTcp: vi.fn().mockResolvedValue('connected'),
      httpGet: vi.fn().mockResolvedValue({ ok: false, error: 'timeout' }),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('Cannot verify the listener');
    }
  });

  it('does not probe the listener when the runtime is missing', async () => {
    const probeTcp = vi.fn();
    await runProxyPreflight(port, makeDeps({
      resolveProxyBin: vi.fn().mockResolvedValue({ ok: false, error: 'runtime missing' }), probeTcp,
    }));
    expect(probeTcp).not.toHaveBeenCalled();
  });

});

describe('verifyRelayIdentity', () => {
  const port = 49_202;
  const nonce = '0a'.repeat(16);
  const health = { name: 'subswitch', version: '0.15.0', pid: 1, nonce };

  it.each(['absent', 'unreadable'] as const)('keeps the %s listener class without an HTTP request', async (status) => {
    const httpGet = vi.fn();
    expect(await verifyRelayIdentity(port, { probeTcp: async () => status, httpGet }))
      .toEqual({ ok: false, error: status });
    expect(httpGet).not.toHaveBeenCalled();
  });

  it.each([
    [null, 'old'], ['0.12.1', 'old'], ['0.13.0', 'old'], ['0.14.0-rc', 'old'],
    ['0.14.0', 'identity'], ['0.15.0', 'identity'], ['0.15.1', 'identity'], ['0.17.0', 'identity'], ['0.18.0', 'identity'], ['0.19.0', 'capable'],
  ] as const)(
    'classifies health version %s as %s without an explicit budget', async (version, relayClass) => {
      const payload = { ...health, version };
      expect(await verifyRelayIdentity(port, {
        probeTcp: async () => 'connected', httpGet: async () => ({ ok: true, value: JSON.stringify(payload) }),
      })).toStrictEqual({ ok: true, value: { version, relayClass, pid: health.pid, nonce, health: payload } });
    },
  );

  describe('with a health budget', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it.each([
      ['absent', {}],
      ['short', { nonce: '1'.repeat(31) }],
      ['uppercase', { nonce: 'A'.repeat(32) }],
      ['numeric', { nonce: 1 }],
    ] as const)('omits the top-level nonce when the health nonce is %s', async (_, nonceField) => {
      const payload = { name: health.name, version: health.version, ...nonceField };
      expect(await verifyRelayIdentity(port, {
        probeTcp: async () => 'connected', httpGet: async () => ({ ok: true, value: JSON.stringify(payload) }),
      }, 10)).toStrictEqual({ ok: true, value: { version: health.version, relayClass: 'unreadable', health: payload } });
    });

    it('exposes a valid nonce when the probe leaves time for the health request', async () => {
      const httpGet = vi.fn(async () => ({ ok: true, value: JSON.stringify(health) } as const));
      const result = await verifyRelayIdentity(port, {
        probeTcp: async () => { vi.advanceTimersByTime(3); return 'connected'; },
        httpGet,
      }, 10);
      expect(result).toStrictEqual({ ok: true, value: { version: health.version, relayClass: 'identity', pid: health.pid, health, nonce } });
      expect(httpGet).toHaveBeenCalledExactlyOnceWith(expect.any(String), 7);
    });

    it('skips the health request when the probe spends the entire budget', async () => {
      const httpGet = vi.fn(async () => ({ ok: true, value: JSON.stringify(health) } as const));
      const result = await verifyRelayIdentity(port, {
        probeTcp: async () => { vi.advanceTimersByTime(10); return 'connected'; },
        httpGet,
      }, 10);
      expect(result).toStrictEqual({ ok: false, error: 'unreadable' });
      expect(httpGet).not.toHaveBeenCalled();
    });
  });
});

describe('runPostSpawnVerification', () => {
  async function verify(spawnedPid: number | undefined, overrides: Partial<PostSpawnDoctorDeps>) {
    const devflowDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'proxy-verify-'));
    const deps = {
      verifyIdentity: vi.fn().mockResolvedValue({ ok: true, value: { version: null, relayClass: 'old' } }),
      runDoctor: vi.fn().mockResolvedValue({ ok: true, value: { versionOk: true } }),
      killProcess: vi.fn(), writeDisabledProxyState: vi.fn().mockResolvedValue({ ok: true, value: undefined }),
      ...overrides,
    };
    try {
      const result = await withProxyUpdateLock(devflowDir, { wait: 'none' }, handle => runPostSpawnVerification(handle, {
        port: DEFAULT_PORT, binPath: '/path/runtime.js', configPath: path.join(devflowDir, 'proxy-routing.json'),
        logPath: '/test/proxy.log', spawnedPid,
      }, deps));
      return { result, deps };
    } finally { await fsAsync.rm(devflowDir, { recursive: true, force: true }); }
  }

  it('returns the doctor evidence for the next pass', async () => {
    const { result, deps } = await verify(undefined, {});
    expect(result).toEqual({ ok: true, value: { ok: true, value: { versionOk: true } } });
    expect(deps.writeDisabledProxyState).not.toHaveBeenCalled();
    expect(deps.killProcess).not.toHaveBeenCalled();
  });

  it('does not run the doctor without a listener and stops only the relay from this run', async () => {
    const { result, deps } = await verify(1234, { verifyIdentity: vi.fn().mockResolvedValue({ ok: false, error: 'absent' }) });
    expect(result).toMatchObject({ ok: true, value: { ok: false } });
    expect(deps.runDoctor).not.toHaveBeenCalled();
    expect(deps.writeDisabledProxyState).toHaveBeenCalledOnce();
    expect(deps.killProcess).toHaveBeenCalledExactlyOnceWith(1234);
  });

  it.each([
    [{ ok: false, error: 'deadline' }, 'The routing check did not finish. See /test/proxy.log.'],
    [{ ok: true, value: { versionOk: false } }, 'Routing verification failed. See /test/proxy.log.'],
  ])('rolls back a failed doctor proof without a signal when the listener was adopted', async (doctor, message) => {
    const { result, deps } = await verify(undefined, { runDoctor: vi.fn().mockResolvedValue(doctor) });
    expect(result).toEqual({ ok: true, value: { ok: false, error: message } });
    expect(deps.writeDisabledProxyState).toHaveBeenCalledOnce();
    expect(deps.killProcess).not.toHaveBeenCalled();
  });

  it('appends the rollback error to the routing verification error', async () => {
    const writeDisabledProxyState = vi.fn().mockResolvedValue({ ok: false, error: 'state write failed' });
    const { result } = await verify(undefined, {
      runDoctor: vi.fn().mockResolvedValue({ ok: true, value: { versionOk: false } }),
      writeDisabledProxyState,
    });

    expect(writeDisabledProxyState).toHaveBeenCalledOnce();
    expect(result).toEqual({
      ok: true,
      value: { ok: false, error: 'Routing verification failed. See /test/proxy.log.\nstate write failed' },
    });
  });
});

// ─── isOurRelayBody ──────────────────────────────────────────────────────────
//
// CPLX-9: extracted helper used by both runProxyPreflight and resolveProcessState
// to identify the relay without duplicating the parse/check logic.

describe('isOurRelayBody', () => {
  it('returns true for a valid relay health body with name=subswitch (0.2.0 shape with providers)', () => {
    expect(isOurRelayBody('{"name":"subswitch","version":"0.2.0","providers":[{"id":"anthropic","configured":true,"modelCount":0}]}')).toBe(true);
  });

  it('returns false for a body with a different name field', () => {
    expect(isOurRelayBody('{"name":"some-other-app"}')).toBe(false);
  });

  it('returns false for invalid JSON', () => {
    expect(isOurRelayBody('not json')).toBe(false);
  });

  it('returns false for an empty string', () => {
    expect(isOurRelayBody('')).toBe(false);
  });

  it('returns false for valid JSON without a name field', () => {
    expect(isOurRelayBody('{"status":"ok","version":"0.1.0"}')).toBe(false);
  });

  it('returns false for a body where name is not exactly "subswitch"', () => {
    expect(isOurRelayBody('{"name":"Subswitch"}')).toBe(false);
    expect(isOurRelayBody('{"name":"subswitch2"}')).toBe(false);
  });
});

// ─── resolvePort ─────────────────────────────────────────────────────────────
//
// TS-1 regression: commander had `.option('--port <n>', ..., String(DEFAULT_PROXY_PORT))`
// which made options.port always the string '4141' — never undefined. The remembered-port
// fallback inside runEnable was dead code: a user who enabled on port 5000, disabled, then
// re-enabled without --port would silently revert to 4141 (spawning a second relay, leaking
// the old one on 5000).
//
// Fix: drop the commander default so omission is detectable as undefined; resolvePort treats
// undefined as "use prior port".

describe('resolvePort', () => {
  it('prior port 5000 + no --port → uses remembered port 5000 (TS-1 regression)', () => {
    const result = resolvePort(undefined, 5000);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(5000);
  });

  it('explicit --port 8080 overrides prior port', () => {
    const result = resolvePort('8080', 5000);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(8080);
  });

  it('returns prior port when portOption is undefined regardless of prior value', () => {
    const result = resolvePort(undefined, 4141);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(4141);
  });

  it('returns Err for non-numeric --port (NaN)', () => {
    const result = resolvePort('not-a-port', 4141);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('Invalid port');
  });

  it('returns Err for port 0 (out of range)', () => {
    const result = resolvePort('0', 4141);
    expect(result.ok).toBe(false);
  });

  it('returns Err for port 65536 (out of range)', () => {
    const result = resolvePort('65536', 4141);
    expect(result.ok).toBe(false);
  });

  it('returns Ok for port 1 (min valid)', () => {
    const result = resolvePort('1', 4141);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(1);
  });

  it('returns Ok for port 65535 (max valid)', () => {
    const result = resolvePort('65535', 4141);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBe(65535);
  });
});

// ─── T7 / AC-F8: disable full post-state — whole-end-state assertion ──
//
// Toggle correctness is only proven by asserting the WHOLE end-state from
// a fully-enabled starting state — not by checking individual artifacts per step.
//
// AC-F8: devflow proxy --disable reverts settings (hooks + ANTHROPIC_BASE_URL).
// The reversion is independent of model discovery: applyDisableToSettings is a pure
// Settings function that does not call discoverExternalModels or
// getExternalModelsCached. All three discovery scenarios (cache hit, cache miss, no
// binary) produce IDENTICAL Settings post-state.

describe('T7 / AC-F8: disable full post-state — whole-end-state assertion', () => {
  /** Fully-enabled settings: proxy hooks on both event types + ANTHROPIC_BASE_URL set. */
  function buildFullyEnabledSettings(extraEnv?: Record<string, string>): Settings {
    const s: Settings = {};
    addProxyHooks(s, DEVFLOW_DIR);
    (s as Record<string, unknown>).env = {
      ANTHROPIC_BASE_URL: OUR_URL,
      ...extraEnv,
    };
    return s;
  }

  it('full post-state: hooks removed, relay URL removed, extra env vars preserved', () => {
    const s = buildFullyEnabledSettings({ EXTRA: 'keep' });
    const changed = applyDisableToSettings(s, DEFAULT_PORT);

    // Assert the WHOLE final state, not per-step booleans
    expect(changed).toBe(true);
    expect(hasProxyHooks(s)).toBe(false);
    const env = (s as Record<string, unknown>).env as Record<string, string> | undefined;
    expect(env?.ANTHROPIC_BASE_URL).toBeUndefined();
    // Unrelated env vars are not over-deleted
    expect(env?.EXTRA).toBe('keep');
    // No ensure-proxy hook entries survive on any event
    const hooksBlock = s.hooks ?? {};
    for (const eventMatchers of Object.values(hooksBlock)) {
      for (const matcher of eventMatchers ?? []) {
        for (const h of matcher.hooks ?? []) {
          expect(h.command).not.toContain('ensure-proxy');
        }
      }
    }
  });

  it('env block removed entirely when relay URL was the only env key', () => {
    const s = buildFullyEnabledSettings(); // no extras
    applyDisableToSettings(s, DEFAULT_PORT);

    // Whole post-state: env gone entirely, no hooks
    expect(hasProxyHooks(s)).toBe(false);
    expect((s as Record<string, unknown>).env).toBeUndefined();
  });

  it('unconditional both-operations invariant: all three settings states produce a clean post-state', () => {
    // applyDisableToSettings MUST call removeProxyHooks AND _stripProxyEnvFromObject
    // unconditionally — regardless of each other's return value.
    //
    // The guarded bug: "removeProxyHooks(s) || _stripProxyEnvFromObject(s, port)" short-circuits
    // when hooks are present (removeProxyHooks returns true), leaving ANTHROPIC_BASE_URL set.
    //
    // Three scenarios that differ in REAL settings state (not in a label string).
    // The "both-hooks-and-URL" case is the critical one: it goes RED when || is used
    // because removeProxyHooks(s) returns true → _stripProxyEnvFromObject never runs →
    // ANTHROPIC_BASE_URL survives → expect(env?.ANTHROPIC_BASE_URL).toBeUndefined() fails.
    const scenarios = [
      {
        name: 'only-URL (no hooks)',
        build: (): Settings => {
          const s: Settings = {};
          (s as Record<string, unknown>).env = { ANTHROPIC_BASE_URL: OUR_URL };
          return s;
        },
      },
      {
        name: 'only-hooks (no URL)',
        build: (): Settings => {
          const s: Settings = {};
          addProxyHooks(s, DEVFLOW_DIR);
          return s;
        },
      },
      {
        name: 'both-hooks-and-URL (critical: proves unconditional evaluation)',
        build: (): Settings => {
          const s: Settings = {};
          addProxyHooks(s, DEVFLOW_DIR);
          (s as Record<string, unknown>).env = { ANTHROPIC_BASE_URL: OUR_URL };
          return s;
        },
      },
    ] as const;

    for (const { name, build } of scenarios) {
      const s = build();
      const changed = applyDisableToSettings(s, DEFAULT_PORT);
      const env = (s as Record<string, unknown>).env as Record<string, string> | undefined;

      expect(changed, `[${name}] changed`).toBe(true);
      expect(hasProxyHooks(s), `[${name}] no proxy hooks`).toBe(false);
      expect(env?.ANTHROPIC_BASE_URL, `[${name}] relay URL removed`).toBeUndefined();
    }
  });

  // ── Agent reversion: revertExternalAgents — 3 real cache states produce identical result ──
  //
  // When proxy --disable runs, revertExternalAgents is called to rewrite installed agent
  // files back to their shipped Claude defaults. This must happen regardless of the prior
  // model-discovery cache state (cache-hit, cache-miss, no cache dir). Proves that
  // reversion is independent of discovery.

  let tmpInstallDir: string;
  let tmpDevflowDir: string;

  beforeEach(async () => {
    tmpInstallDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-t7-agents-'));
    tmpDevflowDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-t7-state-'));
  });

  afterEach(async () => {
    await fsAsync.rm(tmpInstallDir, { recursive: true, force: true });
    await fsAsync.rm(tmpDevflowDir, { recursive: true, force: true });
  });

  const cacheStateScenarios: Array<{
    name: string;
    setupCache: (cacheDir: string) => Promise<void>;
  }> = [
    {
      name: 'cache-hit',
      setupCache: async (cacheDir) => {
        await fsAsync.mkdir(cacheDir, { recursive: true, mode: 0o700 });
        const stub = JSON.stringify(modelPayload([modelRow('codex', 'gpt-5.6-sol')]));
        await writeCache(cacheDir, 'external-models-v2-0.2.0', stub, 24 * 60 * 60 * 1_000);
      },
    },
    {
      name: 'cache-miss',
      setupCache: async (cacheDir) => {
        await fsAsync.mkdir(cacheDir, { recursive: true, mode: 0o700 }); // dir exists, empty
      },
    },
    {
      name: 'no-cache-dir',
      setupCache: async (_cacheDir) => {
        // don't create the cache dir — mimics relay never started
      },
    },
  ];

  for (const scenario of cacheStateScenarios) {
    it(`revertExternalAgents reverts GPT models to shipped defaults [${scenario.name}]`, async () => {
      const cacheDir = path.join(tmpDevflowDir, 'cache', 'models');
      await scenario.setupCache(cacheDir);

      // Installed file has GPT model already applied (as if proxy was enabled before)
      await fsAsync.writeFile(
        path.join(tmpInstallDir, 'code.md'),
        '---\nname: Code\nmodel: gpt-5.6-sol\n---\n\nbody\n',
        'utf-8',
      );
      const mapping: AgentMappingFile = { version: 1, agents: { code: { model: 'gpt-5.6-sol' } } };
      await saveAgentMapping(tmpDevflowDir, mapping);

      await revertExternalAgents({ installDir: tmpInstallDir, devflowDir: tmpDevflowDir });

      const content = await fsAsync.readFile(path.join(tmpInstallDir, 'code.md'), 'utf-8');
      // GPT model must be gone, replaced with a Claude model (the shipped default)
      expect(content, `[${scenario.name}] no GPT model in reverted file`).not.toContain('gpt-');
      // The file must still have a valid model: line
      expect(content, `[${scenario.name}] model line exists`).toMatch(/model:\s*\w+/);
    });
  }
});

// ─── AC-F6: formatExternalModelsLine ─────────────────────────────────────────
//
// Pure formatter for the external models status line shown by --status.
// Extracted so it can be tested without clack I/O (AC-F6).

describe('formatExternalModelsLine (AC-F6)', () => {
  const LOG_PATH = '/home/user/.devflow/logs/proxy.log';
  const codexOnly: ReadonlySet<RoutingProviderId> = new Set(['codex']);

  it('unknown catalog → "unavailable" and log path', () => {
    const result = formatExternalModelsLine({ known: false }, LOG_PATH, codexOnly);
    // Strip ANSI — content assertion only
    const stripped = result.replace(/\x1b\[[0-9;]*m/g, '');
    expect(stripped).toContain('unavailable');
    expect(stripped).toContain(LOG_PATH);
  });

  const mixedCatalog = modelCatalog([
    modelRow('codex', 'sol'), modelRow('codex', 'terra'), modelRow('kimi', 'kimi'), modelRow('gemini', 'gemini'),
    modelRow('cursor', 'composer', { resolvedId: 'composer-2.5' }),
  ]);

  it('shows only Codex lines if Codex alone is enabled', () => {
    expect(formatExternalModelsLine(mixedCatalog, LOG_PATH, codexOnly))
      .toBe(`External models: ${color.cyan('sol, terra')}`);
  });

  it('hides Gemini and Cursor even with a saved block, and omits Kimi when off', () => {
    const enabled = new Set<RoutingProviderId>(['codex', 'gemini', 'cursor']);
    expect(formatExternalModelsLine(mixedCatalog, LOG_PATH, enabled))
      .toBe(`External models: ${color.cyan('sol, terra')}`);
  });

  it('lists Kimi names but omits Gemini and Cursor when Cursor is off', () => {
    const enabled = new Set<RoutingProviderId>(['codex', 'kimi']);
    expect(formatExternalModelsLine(mixedCatalog, LOG_PATH, enabled))
      .toBe(`External models: ${color.cyan('sol, terra, kimi')}`);
  });

  it('reports only selectable choices, in provider order, with exact model lines', () => {
    const catalog = modelCatalog([
      modelRow('devin', 'astra', { bareName: null, modelLine: 'devin:astra', resolvedId: 'gpt-astra' }),
      modelRow('codex', 'astra', { resolvedId: 'gpt-astra' }),
      modelRow('codex', 'specific-version', { family: null, picker: false }),
      modelRow('devin', 'swe', { bareName: null, modelLine: 'devin:swe', picker: false }),
    ]);
    expect(formatExternalModelsLine(catalog, LOG_PATH, new Set(['codex', 'devin'])))
      .toBe(`External models: ${color.cyan('astra, devin:astra')}`);
  });

  it('known catalog with no lines for the enabled provider → no names shown, no log path', () => {
    const catalog = modelCatalog([modelRow('gemini', 'gemini')]);
    const result = formatExternalModelsLine(catalog, LOG_PATH, codexOnly);
    const stripped = result.replace(/\x1b\[[0-9;]*m/g, '');
    expect(stripped).toContain('External models:');
    expect(stripped).not.toContain('unavailable');
    expect(stripped).not.toContain(LOG_PATH);
  });

  it('does not mention "subswitch" (branding rule)', () => {
    const result = formatExternalModelsLine({ known: false }, LOG_PATH, codexOnly);
    expect(result.toLowerCase()).not.toContain('subswitch');
  });
});

// ─── C2-REL-1: realHttpGet reliability ────────────────────────────────────────
//
// realHttpGet is the production HTTP implementation used by resolveProcessState
// (health check in --status) and runDisable (identity cross-check, SEC-3).
// The disable path fires precisely when the port is NOT confirmed as our relay,
// so any local service that trickles bytes can pin --disable forever with growing
// memory.  Three bounded-resource invariants must hold:
//   1. Wall-clock total deadline — `end` never fires on SSE / trickle endpoints
//   2. 64KB body cap — rejects oversized responses before accumulating them
//   3. res.on('error') listener — response stream errors must not become unhandled
//
// These tests run real local HTTP servers — no mocking of the function under test.

describe('realHttpGet (C2-REL-1 reliability)', () => {
  it('slow-trickle server: wall-clock deadline fires, returns Err (RED: hangs without it)', async () => {
    // Server sends one byte every 30ms but never closes the response — simulates
    // an SSE endpoint or a log tailer that keeps a connection alive indefinitely.
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      const iv = setInterval(() => { res.write('x'); }, 30);
      res.on('close', () => clearInterval(iv));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as net.AddressInfo;
    const url = `http://127.0.0.1:${addr.port}/`;
    try {
      const result = await realHttpGet(url, 200); // 200ms wall-clock deadline
      expect(result.ok).toBe(false); // must not succeed — 'end' never fires
      if (!result.ok) {
        expect(result.error).toMatch(/deadline|timeout/);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 3000 /* test timeout: 3s, must complete well before this */);

  it('oversized body (>64KB): returns Err before buffering full response (RED: returns Ok without cap)', async () => {
    const BIG = Buffer.alloc(70 * 1024, 0x41); // 70KB of 'A'
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(BIG);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as net.AddressInfo;
    const url = `http://127.0.0.1:${addr.port}/`;
    try {
      const result = await realHttpGet(url, 5000);
      expect(result.ok).toBe(false); // must be rejected before buffering 70KB
      if (!result.ok) {
        expect(result.error).toMatch(/too large|body/i);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('normal response: returns Ok with body under cap', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('{"name":"subswitch"}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as net.AddressInfo;
    const url = `http://127.0.0.1:${addr.port}/`;
    try {
      const result = await realHttpGet(url, 2000);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toContain('subswitch');
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('connection error: returns Err (no unhandled rejection)', async () => {
    // Port 1 is privileged and will refuse the connection immediately
    const result = await realHttpGet('http://127.0.0.1:1/', 2000);
    expect(result.ok).toBe(false);
  });
});

// ─── terminateRelay ──────────────────────────────────────────────────────────
//
// Tests for the relay-termination helper used by `devflow proxy --disable`.
// Strategy: real temp dirs and processes; no mocking of network or signals.

describe('terminateRelay — not-running cases', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-terminate-relay-test-'));
  });

  afterEach(async () => {
    await fsAsync.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns not-running when pid file is absent', async () => {
    const pidPath = path.join(tmpDir, 'proxy.pid');
    const lockPath = path.join(tmpDir, '.proxy-spawn.lock');
    const result = await terminateRelay(pidPath, lockPath, 65000);
    expect(result).toBe('not-running');
  });

  it('returns not-running when pid file contains an implausibly large PID', async () => {
    const pidPath = path.join(tmpDir, 'proxy.pid');
    const lockPath = path.join(tmpDir, '.proxy-spawn.lock');
    // PID 999999999 will not be alive on any real system
    await fsAsync.writeFile(pidPath, '999999999', 'utf-8');
    const result = await terminateRelay(pidPath, lockPath, 65000);
    expect(result).toBe('not-running');
  });

  it('removes the pid file when the recorded process is already dead', async () => {
    const pidPath = path.join(tmpDir, 'proxy.pid');
    const lockPath = path.join(tmpDir, '.proxy-spawn.lock');
    await fsAsync.writeFile(pidPath, '999999999', 'utf-8');
    await terminateRelay(pidPath, lockPath, 65000);
    // Pid file should be cleaned up
    await expect(fsAsync.access(pidPath)).rejects.toThrow();
  });
});

describe('terminateRelay — identity-unconfirmed case', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-terminate-relay-id-test-'));
  });

  afterEach(async () => {
    await fsAsync.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns identity-unconfirmed when process is alive but port is not our relay', async () => {
    // Write our own PID — current process is definitely alive.
    // Use port 1 (privileged, always refused) to ensure TCP probe fails → identity unconfirmed.
    const pidPath = path.join(tmpDir, 'proxy.pid');
    const lockPath = path.join(tmpDir, '.proxy-spawn.lock');
    await fsAsync.writeFile(pidPath, String(process.pid), 'utf-8');
    const result = await terminateRelay(pidPath, lockPath, 1);
    expect(result).toBe('identity-unconfirmed');
    // Pid file must NOT be removed — we did not kill it
    await expect(fsAsync.access(pidPath)).resolves.toBeUndefined();
  });
});

// ─── terminateRelay — PID-port identity gate (D-EFR-5) ───────────────────────
//
// These tests directly exercise the new lsof-based PID-port binding gate added
// by D-EFR-5. They use injected TerminateRelayDeps to avoid requiring a real
// lsof binary and to precisely control what the binding check returns.

describe('terminateRelay — PID-port identity gate (D-EFR-5)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-terminate-relay-id-gate-'));
  });

  afterEach(async () => {
    await fsAsync.rm(tmpDir, { recursive: true, force: true });
  });

  it('keeps a live PID and its file when the port owner matches but health proof fails', async () => {
    const healthRead = vi.fn();
    const server = net.createServer(socket => {
      socket.setTimeout(2_000, () => socket.destroy());
      socket.on('error', () => socket.destroy());
      socket.once('data', () => {
        healthRead();
        socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{"name":"other"}');
      });
    });
    try {
      await once(server.listen(0, '127.0.0.1'), 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No test port');

      const child = cpSpawn(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)'], { stdio: 'ignore' });
      const closed = new Promise<void>(resolve => child.once('close', resolve));
      try {
        await once(child, 'spawn');
        const childPid = child.pid;
        if (childPid === undefined) throw new Error('No test PID');
        const pidPath = path.join(tmpDir, 'proxy.pid');
        await fsAsync.writeFile(pidPath, String(childPid), 'utf-8');

        const result = await terminateRelay(pidPath, path.join(tmpDir, '.proxy-spawn.lock'), address.port, {
          resolveListeningPid: async () => childPid,
        });

        expect(result).toBe('identity-unconfirmed');
        expect(healthRead).toHaveBeenCalledOnce();
        expect(() => process.kill(childPid, 0)).not.toThrow();
        await expect(fsAsync.readFile(pidPath, 'utf-8')).resolves.toBe(String(childPid));
      } finally {
        child.kill();
        await closed;
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 10_000);

  it('returns identity-unconfirmed and does NOT signal when lsof returns a different PID', async () => {
    // Spin up an HTTP server that passes the health check.
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'subswitch', status: 'ok', running: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as net.AddressInfo;
    const port = addr.port;

    // Spawn a separate child process — this is the PID we put in the pid file.
    // Its PID is different from what lsof would return (the HTTP server's process PID).
    const child = cpSpawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      detached: false,
      stdio: 'ignore',
    });
    await new Promise<void>((resolve) => child.on('spawn', resolve));
    const childPid = child.pid!;

    const pidPath = path.join(tmpDir, 'proxy.pid');
    const lockPath = path.join(tmpDir, '.proxy-spawn.lock');
    await fsAsync.writeFile(pidPath, String(childPid), 'utf-8');

    // Inject a deps that returns a different PID than childPid — simulating the
    // lsof result that would be returned by the HTTP server's process.
    const differentPid = childPid + 1;
    const deps: TerminateRelayDeps = {
      resolveListeningPid: async () => differentPid,
    };

    const result = await terminateRelay(pidPath, lockPath, port, deps);
    expect(result).toBe('identity-unconfirmed');

    // The child must NOT have been signalled — this is the critical safety assertion.
    expect(() => process.kill(childPid, 0)).not.toThrow();

    // Clean up
    child.kill();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }, 10_000);

  it('returns identity-unconfirmed and does NOT signal when lsof is unavailable (null)', async () => {
    // Health server is up, but lsof returns null (e.g. absent binary or EPERM).
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'subswitch', status: 'ok', running: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as net.AddressInfo;
    const port = addr.port;

    const child = cpSpawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      detached: false,
      stdio: 'ignore',
    });
    await new Promise<void>((resolve) => child.on('spawn', resolve));
    const childPid = child.pid!;

    const pidPath = path.join(tmpDir, 'proxy.pid');
    const lockPath = path.join(tmpDir, '.proxy-spawn.lock');
    await fsAsync.writeFile(pidPath, String(childPid), 'utf-8');

    // lsof returns null — simulates absent binary or restricted execution.
    const deps: TerminateRelayDeps = {
      resolveListeningPid: async () => null,
    };

    const result = await terminateRelay(pidPath, lockPath, port, deps);
    expect(result).toBe('identity-unconfirmed');

    // Child must NOT have been signalled.
    expect(() => process.kill(childPid, 0)).not.toThrow();

    // Clean up
    child.kill();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }, 10_000);
});

describe('terminateRelay — kill path (integration)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'devflow-terminate-relay-kill-test-'));
  });

  afterEach(async () => {
    await fsAsync.rm(tmpDir, { recursive: true, force: true });
  });

  it('kills the relay process and removes pid file when identity is confirmed', async () => {
    // Spin up a child process that serves the relay health endpoint on its own port.
    // This ensures child PID === lsof-returned listening PID (both are the same process).
    const childScript = [
      "const http = require('http');",
      'const server = http.createServer((_req, res) => {',
      "  res.writeHead(200, { 'Content-Type': 'application/json' });",
      "  res.end(JSON.stringify({ name: 'subswitch', status: 'ok', running: true }));",
      '});',
      "server.listen(0, '127.0.0.1', () => {",
      '  process.stdout.write(JSON.stringify({ port: server.address().port }) + "\\n");',
      '});',
      'setInterval(() => {}, 1000);',
    ].join('\n');

    const child = cpSpawn(process.execPath, ['-e', childScript], {
      detached: false,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    await new Promise<void>((resolve) => child.on('spawn', resolve));
    const childPid = child.pid!;

    // Read the port from the child's stdout
    const port = await new Promise<number>((resolve, reject) => {
      let buf = '';
      child.stdout!.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        const nl = buf.indexOf('\n');
        if (nl !== -1) {
          try {
            const parsed = JSON.parse(buf.slice(0, nl)) as { port: number };
            resolve(parsed.port);
          } catch (e) {
            reject(e);
          }
        }
      });
      child.on('error', reject);
    });

    // Confirm the child is alive before we call terminateRelay
    expect(() => process.kill(childPid, 0)).not.toThrow();

    const pidPath = path.join(tmpDir, 'proxy.pid');
    const lockPath = path.join(tmpDir, '.proxy-spawn.lock');
    await fsAsync.writeFile(pidPath, String(childPid), 'utf-8');

    // Inject a deps that returns the child's own PID — the child owns the port.
    const deps: TerminateRelayDeps = {
      resolveListeningPid: async () => childPid,
    };

    const result = await terminateRelay(pidPath, lockPath, port, deps);
    expect(result).toBe('killed');

    // Process must be gone
    expect(() => process.kill(childPid, 0)).toThrow();

    // Pid file must be removed
    await expect(fsAsync.access(pidPath)).rejects.toThrow();
  }, 15_000 /* 15s: SIGTERM+SIGKILL poll at most ~4s, plus child startup */);

  it('cleans up a stale spawn lock directory when the relay is killed', async () => {
    const childScript = [
      "const http = require('http');",
      'const server = http.createServer((_req, res) => {',
      "  res.writeHead(200, { 'Content-Type': 'application/json' });",
      "  res.end(JSON.stringify({ name: 'subswitch', status: 'ok', running: true }));",
      '});',
      "server.listen(0, '127.0.0.1', () => {",
      '  process.stdout.write(JSON.stringify({ port: server.address().port }) + "\\n");',
      '});',
      'setInterval(() => {}, 1000);',
    ].join('\n');

    const child = cpSpawn(process.execPath, ['-e', childScript], {
      detached: false,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    await new Promise<void>((resolve) => child.on('spawn', resolve));
    const childPid = child.pid!;

    const port = await new Promise<number>((resolve, reject) => {
      let buf = '';
      child.stdout!.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        const nl = buf.indexOf('\n');
        if (nl !== -1) {
          try {
            const parsed = JSON.parse(buf.slice(0, nl)) as { port: number };
            resolve(parsed.port);
          } catch (e) {
            reject(e);
          }
        }
      });
      child.on('error', reject);
    });

    const pidPath = path.join(tmpDir, 'proxy.pid');
    const lockPath = path.join(tmpDir, '.proxy-spawn.lock');
    await fsAsync.mkdir(lockPath); // simulate a stale lock
    await fsAsync.writeFile(pidPath, String(childPid), 'utf-8');

    const deps: TerminateRelayDeps = {
      resolveListeningPid: async () => childPid,
    };

    const result = await terminateRelay(pidPath, lockPath, port, deps);
    expect(result).toBe('killed');
    // Lock directory cleaned up
    await expect(fsAsync.access(lockPath)).rejects.toThrow();
  }, 15_000);
});

// ─── Phase 4: CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT ────────────
//
// Proxy models trigger surprise context-window compaction because Claude Code
// does not recognise them as Claude models and enforces a conservative limit.
// The fix: pair ANTHROPIC_BASE_URL with CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT
// so the enforcement is lifted for the relay session.
//
// Strip gate: ANTHROPIC_BASE_URL ownership (port match) gates the URL delete only.
// UNKNOWN_MODEL_WINDOW_ENV is always removed — Devflow is its only producer so there
// is no foreign value to protect.

const WINDOW_ENV = 'CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT';

describe('Phase 4 / applyProxyEnv: sets UNKNOWN_MODEL_WINDOW_ENV', () => {
  it('sets CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT to "1"', () => {
    const result = JSON.parse(applyProxyEnv(JSON.stringify({}), DEFAULT_PORT));
    expect((result.env as Record<string, string>)[WINDOW_ENV]).toBe('1');
  });

  it('idempotent re-apply: window var stays "1" on second call', () => {
    const once = applyProxyEnv(JSON.stringify({}), DEFAULT_PORT);
    const twice = applyProxyEnv(once, DEFAULT_PORT);
    expect(JSON.parse(twice).env[WINDOW_ENV]).toBe('1');
  });

  it('preserves unrelated env keys alongside both relay vars', () => {
    const input = JSON.stringify({ env: { MY_VAR: 'keep' } });
    const result = JSON.parse(applyProxyEnv(input, DEFAULT_PORT));
    const env = result.env as Record<string, string>;
    expect(env.ANTHROPIC_BASE_URL).toBe(OUR_URL);
    expect(env[WINDOW_ENV]).toBe('1');
    expect(env.MY_VAR).toBe('keep');
  });

  it('port-change re-apply: ANTHROPIC_BASE_URL updates; window var stays "1"', () => {
    const afterFirst = applyProxyEnv(JSON.stringify({}), 4141);
    const afterSecond = applyProxyEnv(afterFirst, 5000);
    const env = JSON.parse(afterSecond).env as Record<string, string>;
    expect(env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:5000');
    expect(env[WINDOW_ENV]).toBe('1');
  });
});

describe('Phase 4 / stripProxyEnv: ownership-gated strip of both relay vars', () => {
  it('ownership match: removes BOTH ANTHROPIC_BASE_URL and the window var', () => {
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: OUR_URL, [WINDOW_ENV]: '1' } });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    // Both proxy vars removed; env cleaned up entirely
    expect(result.env).toBeUndefined();
  });

  it('ownership match with extra env: removes both vars, preserves unrelated', () => {
    const input = JSON.stringify({
      env: { ANTHROPIC_BASE_URL: OUR_URL, [WINDOW_ENV]: '1', EXTRA: 'keep' },
    });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    const env = result.env as Record<string, string>;
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env[WINDOW_ENV]).toBeUndefined();
    expect(env.EXTRA).toBe('keep');
  });

  it('foreign URL: ANTHROPIC_BASE_URL NOT removed; window var IS always removed', () => {
    // URL gate protects a foreign url value — but the window var has no foreign value;
    // Devflow is its only producer so it is always removed.
    const input = JSON.stringify({
      env: { ANTHROPIC_BASE_URL: 'https://foreign.example.com', [WINDOW_ENV]: '1' },
    });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    const env = result.env as Record<string, string>;
    expect(env.ANTHROPIC_BASE_URL).toBe('https://foreign.example.com');
    expect(env[WINDOW_ENV]).toBeUndefined();
  });

  it('absent URL with orphan window var: window var IS removed (Devflow is its only producer)', () => {
    // No ANTHROPIC_BASE_URL → URL gate does not fire, but the window var is always ours to remove.
    // The env block is cleaned up entirely when the window var was the only key.
    const input = JSON.stringify({ env: { [WINDOW_ENV]: '1' } });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    expect(result.env).toBeUndefined();
  });

  it('ours-other-port URL with window var: URL NOT removed (different managed port), window var IS removed', () => {
    const otherPortUrl = 'http://127.0.0.1:5000'; // not managed by DEFAULT_PORT (4141)
    const input = JSON.stringify({ env: { ANTHROPIC_BASE_URL: otherPortUrl, [WINDOW_ENV]: '1' } });
    const result = JSON.parse(stripProxyEnv(input, DEFAULT_PORT));
    const env = result.env as Record<string, string>;
    expect(env.ANTHROPIC_BASE_URL).toBe(otherPortUrl); // URL preserved — not our port
    expect(env[WINDOW_ENV]).toBeUndefined(); // always removed — Devflow is the only producer
  });

  // SEC-M2 regression: port-drift orphan — UNKNOWN_MODEL_WINDOW_ENV must not survive a
  // strip attempt when ANTHROPIC_BASE_URL is present but on a different managed port.
  // Reachable via: port drift between enable/disable, hand-edited URL, or uninstall's
  // DEFAULT_PROXY_PORT fallback.  Both behaviors must be asserted together from a
  // fully-enabled starting state.
  it('SEC-M2: port-mismatch strip — window var removed, mismatched ANTHROPIC_BASE_URL untouched', () => {
    const enabledPort = DEFAULT_PORT; // 4141 — the port that was active at enable time
    const disablePort = 9999; // different port — simulates port drift between enable and disable
    const input = JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${enabledPort}`,
        [WINDOW_ENV]: '1',
      },
    });
    const result = JSON.parse(stripProxyEnv(input, disablePort));
    const env = result.env as Record<string, string>;
    // (a) window var MUST be gone — Devflow is its only producer; no foreign value to protect
    expect(env[WINDOW_ENV]).toBeUndefined();
    // (b) ANTHROPIC_BASE_URL MUST be untouched — port mismatch means it is not ours to remove
    expect(env.ANTHROPIC_BASE_URL).toBe(`http://127.0.0.1:${enabledPort}`);
  });
});

describe('Phase 4 / T7-extended: fully-enabled state includes UNKNOWN_MODEL_WINDOW_ENV', () => {
  /** Fully-enabled settings: hooks + ANTHROPIC_BASE_URL + window-enforcement var. */
  function buildFullyEnabledSettingsP4(extraEnv?: Record<string, string>): Settings {
    const s: Settings = {};
    addProxyHooks(s, DEVFLOW_DIR);
    (s as Record<string, unknown>).env = {
      ANTHROPIC_BASE_URL: OUR_URL,
      [WINDOW_ENV]: '1',
      ...extraEnv,
    };
    return s;
  }

  it('whole-end-state: applyDisableToSettings removes hooks, relay URL, AND window var', () => {
    const s = buildFullyEnabledSettingsP4({ EXTRA: 'keep' });
    const changed = applyDisableToSettings(s, DEFAULT_PORT);

    expect(changed).toBe(true);
    expect(hasProxyHooks(s)).toBe(false);
    const env = (s as Record<string, unknown>).env as Record<string, string> | undefined;
    expect(env?.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env?.[WINDOW_ENV]).toBeUndefined();
    // Unrelated env vars survive
    expect(env?.EXTRA).toBe('keep');
  });

  it('env block removed entirely when both relay vars are the only env keys', () => {
    const s = buildFullyEnabledSettingsP4(); // no extras
    applyDisableToSettings(s, DEFAULT_PORT);

    expect(hasProxyHooks(s)).toBe(false);
    expect((s as Record<string, unknown>).env).toBeUndefined();
  });

  it('applyProxyEnv produces a fully-enabled env containing both relay vars', () => {
    const result = JSON.parse(applyProxyEnv(JSON.stringify({}), DEFAULT_PORT));
    const env = result.env as Record<string, string>;
    expect(env.ANTHROPIC_BASE_URL).toBe(OUR_URL);
    expect(env[WINDOW_ENV]).toBe('1');
  });
});

// ─── FIX 3 (issue #313): runProxyPreflight — D-EFR-5 ordering ───────────────
//
// Foreign-env check (check ④) must evaluate BEFORE the adopted early-return
// (check ③). Previously, a healthy relay on the port caused an early-return that
// silently skipped the foreign-gateway refusal entirely.
//
// Regression tests:
//   REG-EFR-1: foreign URL + healthy relay → Err (refusal), not adopted
//   REG-EFR-2: no foreign URL + healthy relay → Ok(adopted:true) (normal adopt)
//   REG-EFR-3: foreign URL + port free → Err (check ④ on the free-port path, unchanged)

describe('runProxyPreflight — FIX 3 D-EFR-5 foreign-env check ordering (issue #313)', () => {
  const port = DEFAULT_PORT;

  const ourHealthBody = '{"name":"subswitch","version":"0.2.0","providers":[{"id":"anthropic","configured":true,"modelCount":0}]}';

  // REG-EFR-1: healthy relay + foreign URL → must be refused (not adopted silently)
  it('REG-EFR-1: returns Err when relay is healthy but ANTHROPIC_BASE_URL is a foreign gateway', async () => {
    const deps = makeDeps({
      probeTcp: vi.fn().mockResolvedValue('connected'),       // port up
      httpGet: vi.fn().mockResolvedValue({ ok: true, value: ourHealthBody }), // our relay
      readSettingsJson: vi.fn().mockResolvedValue(JSON.stringify({
        env: { ANTHROPIC_BASE_URL: 'https://litellm.mycompany.internal' }, // foreign URL
      })),
    });
    const result = await runProxyPreflight(port, deps);
    // Must be refused — not adopted silently
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('ANTHROPIC_BASE_URL');
    }
  });

  // REG-EFR-2: healthy relay + no foreign URL → normal adopt
  it('REG-EFR-2: returns Ok(adopted:true) when relay is healthy and no foreign URL', async () => {
    const deps = makeDeps({
      probeTcp: vi.fn().mockResolvedValue('connected'),
      httpGet: vi.fn().mockResolvedValue({ ok: true, value: ourHealthBody }),
      readSettingsJson: vi.fn().mockResolvedValue('{}'), // no foreign URL
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.adopted).toBe(true);
    }
  });

  // REG-EFR-3: port free + foreign URL → check ④ on the free-port path (already tested above,
  // reconfirmed here to show both paths refuse a foreign URL)
  it('REG-EFR-3: returns Err when port is free but ANTHROPIC_BASE_URL is a foreign gateway', async () => {
    const deps = makeDeps({
      probeTcp: vi.fn().mockResolvedValue('absent'), // port free
      readSettingsJson: vi.fn().mockResolvedValue(JSON.stringify({
        env: { ANTHROPIC_BASE_URL: 'https://litellm.mycompany.internal' },
      })),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('ANTHROPIC_BASE_URL');
    }
  });

  // REG-EFR-1b: healthy relay + our own relay URL on the port → adopted (not foreign)
  it('REG-EFR-1b: adopted when relay is healthy and ANTHROPIC_BASE_URL is already our relay URL', async () => {
    const deps = makeDeps({
      probeTcp: vi.fn().mockResolvedValue('connected'),
      httpGet: vi.fn().mockResolvedValue({ ok: true, value: ourHealthBody }),
      readSettingsJson: vi.fn().mockResolvedValue(JSON.stringify({
        env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` }, // our URL → not foreign
      })),
    });
    const result = await runProxyPreflight(port, deps);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.adopted).toBe(true);
    }
  });

  // Verify that readSettingsJson is called in the adopt path (D-EFR-5 gate is wired)
  it('calls readSettingsJson in the adopted path to evaluate foreign-env state', async () => {
    const readSettingsJson = vi.fn().mockResolvedValue('{}');
    const deps = makeDeps({
      probeTcp: vi.fn().mockResolvedValue('connected'),
      httpGet: vi.fn().mockResolvedValue({ ok: true, value: ourHealthBody }),
      readSettingsJson,
    });
    await runProxyPreflight(port, deps);
    expect(readSettingsJson).toHaveBeenCalledTimes(1);
  });
});

// ─── FIX 2 (issue #313): applyProxyTeardownToSettings — D-STRIP-1 gate ────────
//
// Every proxy-off path (devflow proxy --disable, devflow uninstall) routes its
// settings teardown through this one function so the two removals cannot drift:
//   - hooks              → always removed (they are Devflow's own artifacts)
//   - ANTHROPIC_BASE_URL + window var → removed only when the caller supplies a
//     managedPort, which it may do only when proxy.json exists (the sole evidence
//     that Devflow ever wrote them).
//
// Falsification: gating the whole call on the evidence (the shape this replaced)
// leaves Devflow's hooks in settings.json after uninstall — REG-TEARDOWN-1 fails.

describe('applyProxyTeardownToSettings — FIX 2 D-STRIP-1 (issue #313)', () => {
  const DEVFLOW_DIR = '/home/test/.devflow';

  /** Settings in the fully-enabled shape: proxy hooks + both env vars. */
  function enabledSettings(port: number): Settings {
    const s = {
      env: {
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
        [WINDOW_ENV]: '1',
        MY_VAR: 'keep',
      },
    } as unknown as Settings;
    addProxyHooks(s, DEVFLOW_DIR);
    return s;
  }

  // REG-TEARDOWN-1: hooks go regardless of evidence — an uninstall that leaves them
  // behind points every later session at a hook script that no longer exists.
  it('REG-TEARDOWN-1: removes proxy hooks even with no managed port (unmanaged)', () => {
    const settings = enabledSettings(DEFAULT_PORT);
    expect(hasProxyHooks(settings)).toBe(true);

    const changed = applyProxyTeardownToSettings(settings, undefined);

    expect(changed).toBe(true);
    expect(hasProxyHooks(settings)).toBe(false);
  });

  it('leaves both env vars untouched when no managed port is supplied', () => {
    const settings = enabledSettings(DEFAULT_PORT);

    applyProxyTeardownToSettings(settings, undefined);

    const env = (settings as unknown as { env: Record<string, string> }).env;
    // Not ours to remove: without proxy.json there is no evidence Devflow wrote these.
    expect(env.ANTHROPIC_BASE_URL).toBe(`http://127.0.0.1:${DEFAULT_PORT}`);
    expect(env[WINDOW_ENV]).toBe('1');
    expect(env.MY_VAR).toBe('keep');
  });

  it('removes hooks AND both env vars when a managed port is supplied', () => {
    const settings = enabledSettings(DEFAULT_PORT);

    const changed = applyProxyTeardownToSettings(settings, DEFAULT_PORT);

    expect(changed).toBe(true);
    expect(hasProxyHooks(settings)).toBe(false);
    const env = (settings as unknown as { env?: Record<string, string> }).env;
    expect(env?.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env?.[WINDOW_ENV]).toBeUndefined();
    expect(env?.MY_VAR).toBe('keep');
  });

  it('keeps the both-operations invariant: env is stripped even when hooks are present', () => {
    // The regression applyDisableToSettings guards against — hooks present must not
    // short-circuit the env strip. Re-pinned through the teardown entry point.
    const settings = enabledSettings(DEFAULT_PORT);

    applyProxyTeardownToSettings(settings, DEFAULT_PORT);

    const env = (settings as unknown as { env?: Record<string, string> }).env;
    expect(env?.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env?.[WINDOW_ENV]).toBeUndefined();
  });

  it('REG-1 preserved: a foreign gateway on another port survives a managed teardown', () => {
    const settings = {
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999' },
    } as unknown as Settings;
    addProxyHooks(settings, DEVFLOW_DIR);

    applyProxyTeardownToSettings(settings, DEFAULT_PORT);

    const env = (settings as unknown as { env: Record<string, string> }).env;
    expect(env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:9999');
    expect(hasProxyHooks(settings)).toBe(false);
  });

  it('returns false when there is nothing to remove (unmanaged, no hooks)', () => {
    const settings = { env: { ANTHROPIC_BASE_URL: 'https://gw.example.com' } } as unknown as Settings;
    expect(applyProxyTeardownToSettings(settings, undefined)).toBe(false);
    const env = (settings as unknown as { env: Record<string, string> }).env;
    expect(env.ANTHROPIC_BASE_URL).toBe('https://gw.example.com');
  });
});
