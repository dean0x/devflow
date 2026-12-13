import { describe, expect, it, vi } from 'vitest';
import { runRelayUpgradeLocked, type RelayUpgradeDeps } from '../src/core/relay-upgrade.js';
import { buildProxyState } from '../src/core/proxy-state.js';
import type { ProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import type { OwnFileRead } from '../src/core/read-own-file.js';

const old = { pid: 123, version: '0.15.0', nonce: 'a'.repeat(32) };
const next = { pid: 456, version: '0.16.0', nonce: 'b'.repeat(32) };
const root = '/devflow-test';
const binPath = '/package/dist/cli.js';
const configPath = `${root}/proxy-routing.json`;
const pidPath = `${root}/proxy.pid`;
const file = (bytes: string): OwnFileRead => ({ kind: 'ok', bytes: Buffer.from(bytes), identity: { dev: 1, ino: 1, size: bytes.length, mtimeMs: 0 } });
const proof = (relay: typeof old) => ({ ok: true, value: { ...relay, relayClass: 'capable' } } as const);
const state = buildProxyState({ enabled: true, port: 49123, binPath, configPath });
const installed = (version: string) => ({ ok: true, value: { binPath, npxWarning: false, version } } as const);
const response = (relay = next, result = 'done') => ({ code: 0, stdout: JSON.stringify({ result, pid: relay.pid,
  version: relay.version, previousPid: old.pid, previousVersion: result === 'done' ? old.version : relay.version }) + '\n' });
const locked = { devflowDir: root, stillHeld: () => true } as ProxyUpdateLock;

function fixture() {
  let now = 10_000;
  const files = new Map<string, OwnFileRead>([[pidPath, file(String(old.pid))]]);
  const deps = {
    readState: vi.fn<RelayUpgradeDeps['readState']>().mockResolvedValue({ ok: true, value: state }),
    resolveBin: vi.fn<RelayUpgradeDeps['resolveBin']>().mockResolvedValue(installed(next.version)),
    identify: vi.fn<RelayUpgradeDeps['identify']>().mockResolvedValueOnce(proof(old)).mockResolvedValue(proof(next)),
    proveOwner: vi.fn<RelayUpgradeDeps['proveOwner']>().mockResolvedValue({ ok: true, value: { kind: 'bound', ...old } }),
    listeningPid: vi.fn<RelayUpgradeDeps['listeningPid']>().mockResolvedValue(next.pid),
    takeSpawnLock: vi.fn<RelayUpgradeDeps['takeSpawnLock']>().mockImplementation(async (_, work) => ({ ok: true, value: await work(() => true) })),
    doctorFree: vi.fn(() => true),
    abandonedSpawnLock: vi.fn(() => false),
    readFile: vi.fn<RelayUpgradeDeps['readFile']>(path => files.get(path) ?? { kind: 'absent' }),
    readConfig: vi.fn<RelayUpgradeDeps['readConfig']>(() => file('{}')),
    validConfig: vi.fn<RelayUpgradeDeps['validConfig']>().mockResolvedValue(true),
    removeRecord: vi.fn<RelayUpgradeDeps['removeRecord']>().mockImplementation(async path => { files.delete(path); return true; }),
    writeFile: vi.fn<RelayUpgradeDeps['writeFile']>().mockImplementation(async (path, text) => { files.set(path, file(text)); return true; }),
    runRestart: vi.fn<RelayUpgradeDeps['runRestart']>().mockResolvedValue(response()),
    now: () => now,
    sleep: async (ms: number) => { now += ms; },
    log: vi.fn<RelayUpgradeDeps['log']>().mockResolvedValue(undefined),
  } satisfies RelayUpgradeDeps;
  const record = () => {
    const entry = files.get(`${root}/proxy-relay-upgrade.json`);
    return entry?.kind === 'ok' ? JSON.parse(entry.bytes.toString()) : undefined;
  };
  return { deps, files, record, run: () => runRelayUpgradeLocked(locked, deps) };
}

describe('relay handover', () => {
  it('reserves before restart, then saves the verified new PID and records success', async () => {
    const { deps, record, files, run } = fixture();
    deps.runRestart.mockImplementationOnce(async () => {
      expect(record()).toMatchObject({ pair: { running: old.version, installed: next.version }, state: 'reserved' });
      return response();
    });
    expect(await run()).toBe('done');
    expect(files.get(pidPath)).toMatchObject({ bytes: Buffer.from(`${next.pid}\n${JSON.stringify(configPath)}\n`) });
    expect(record()).toMatchObject({ state: 'done' });
  });

  it('records already_current without a PID file write', async () => {
    const { deps, record, run } = fixture();
    const current = { ...old, version: next.version };
    deps.identify.mockResolvedValue(proof(current));
    deps.listeningPid.mockResolvedValue(old.pid);
    deps.runRestart.mockResolvedValue(response(current, 'already_current'));
    expect(await run()).toBe('already_current');
    expect(record()).toMatchObject({ state: 'done' });
    expect(deps.writeFile.mock.calls.some(([path]) => path === pidPath)).toBe(false);
  });

  it.each([1, 3, 4, 0])('records failure for exit %s with unusable output', async code => {
    const { deps, record, files, run } = fixture();
    deps.runRestart.mockResolvedValue({ code, stdout: 'not JSON' });
    expect(await run()).toBe('failed');
    expect(record()).toMatchObject({ state: 'failed' });
    expect(files.get(pidPath)).toEqual(file(String(old.pid)));
  });

  it('does not run the child if it cannot reserve the pair', async () => {
    const { deps, run } = fixture();
    deps.writeFile.mockResolvedValue(false);
    expect(await run()).toBe('failed');
    expect(deps.runRestart).not.toHaveBeenCalled();
  });

  it('does not write any record when the spawn lock is busy', async () => {
    const { deps, run } = fixture();
    deps.takeSpawnLock.mockResolvedValue({ ok: false, error: 'busy' });
    expect(await run()).toBe('hint');
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(deps.runRestart).not.toHaveBeenCalled();
  });

  it.each(['disabled', 'port', 'bin', 'config', 'installed', 'pid', 'nonce', 'version'] as const)(
    'stops before restart when the locked check finds a different %s', async change => {
      const { deps, run } = fixture();
      if (change === 'disabled') deps.readState.mockResolvedValueOnce({ ok: true, value: state }).mockResolvedValue({ ok: true, value: { ...state, enabled: false } });
      if (change === 'port') deps.readState.mockResolvedValueOnce({ ok: true, value: state }).mockResolvedValue({ ok: true, value: { ...state, port: 4141 } });
      if (change === 'bin') deps.readState.mockResolvedValueOnce({ ok: true, value: state }).mockResolvedValue({ ok: true, value: { ...state, binPath: '/other' } });
      if (change === 'config') deps.validConfig.mockResolvedValue(false);
      if (change === 'installed') deps.resolveBin.mockResolvedValueOnce(installed(next.version)).mockResolvedValue(installed('0.17.0'));
      if (change === 'pid' || change === 'nonce' || change === 'version') {
        deps.proveOwner.mockResolvedValue({ ok: true, value: { kind: 'bound', ...old, [change]: next[change] } });
      }
      expect(await run()).toBe('hint');
      expect(deps.runRestart).not.toHaveBeenCalled();
      expect(deps.writeFile).not.toHaveBeenCalled();
    });

  it('fails at the read-only verification deadline if the port PID does not agree', async () => {
    const { deps, record, files, run } = fixture();
    deps.listeningPid.mockResolvedValue(old.pid);
    expect(await run()).toBe('failed');
    expect(record()).toMatchObject({ state: 'failed' });
    expect(files.get(pidPath)).toEqual(file(String(old.pid)));
  });

  it('records failure if the new PID cannot be saved', async () => {
    const { deps, files, record, run } = fixture();
    deps.writeFile.mockImplementation(async (path, text) => {
      if (path === pidPath) return false;
      files.set(path, file(text));
      return true;
    });
    expect(await run()).toBe('failed');
    expect(deps.writeFile).toHaveBeenCalledWith(pidPath, expect.any(String), { exactMode: 0o600 }, expect.any(Function));
    expect(record()).toMatchObject({ state: 'failed' });
  });

  it('blocks a second attempt and clears the record when a new version is installed', async () => {
    const { deps, record, run } = fixture();
    deps.identify.mockResolvedValue(proof(old));
    deps.runRestart.mockResolvedValue({ code: 3, stdout: '' });
    expect(await run()).toBe('failed');
    expect(await run()).toBe('hint');
    expect(deps.runRestart).toHaveBeenCalledOnce();
    deps.resolveBin.mockResolvedValue(installed('0.17.0'));
    deps.identify.mockResolvedValue(proof({ ...old, version: '0.17.0' }));
    expect(await run()).toBe('none');
    expect(record()).toBeUndefined();
  });
});
