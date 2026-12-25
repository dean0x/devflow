import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFileAtomicExclusive } from '../src/core/fs-atomic.js';
import { buildProxyState, readProxyState, readRoutingBase } from '../src/core/proxy-state.js';
import {
  peekProxyUpdateLock, withProxySpawnLock, withProxyUpdateLock,
} from '../src/core/proxy-update-lock.js';
import { readOwnFileSync } from '../src/core/read-own-file.js';
import {
  releaseColdSwapClaim, runColdSwapLocked, waitForIdleRelay, type ColdSwapClaim, type ColdSwapDeps, type ColdSwapOutcome,
} from '../src/core/relay-cold-swap.js';
import { parseRelayConnections, realCountRelayConnections } from '../src/core/relay-ownership.js';
import {
  describeRelayUpgrade, RELAY_COLD_RETRY_MS, RELAY_COLD_WAIT_MAX_MS, RELAY_COLD_WAITING_AGE_MS, RELAY_UPGRADE_FILE, relayUpgradeRecordText,
  type RelayUpgradeState,
} from '../src/core/relay-upgrade.js';

const old = { pid: 123, version: '0.14.0', nonce: 'a'.repeat(32) };
const next = { pid: 456, version: '0.17.0', nonce: 'b'.repeat(32) };
const binPath = '/package/dist/cli.js';
const port = 49124;
const start = 1_800_000_000_000;
const pair = { running: old.version, installed: next.version };
const probe = (relay: typeof old) => ({ ok: true, value: { ...relay, relayClass: 'identity' } }) as const;
const runtime = (version: string) => ({ ok: true, value: { binPath, npxWarning: false, version } }) as const;
const idle = { ok: true, value: 0 } as const;

describe('cold swap of an old relay', () => {
  let root: string;
  beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-cold-swap-'))); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  function fixture() {
    let wall = start;
    let elapsed = 0;
    let swapped = false;
    let alive = true;
    let termSent = false;
    const knobs = { termExits: true, killExits: true, listenerGoneAfterTerm: false };
    const configPath = join(root, 'proxy-routing.json');
    const pidPath = join(root, 'proxy.pid');
    const recordPath = join(root, RELAY_UPGRADE_FILE);
    writeFileSync(join(root, 'proxy.json'), JSON.stringify(buildProxyState({ enabled: true, port, binPath, configPath })));
    writeFileSync(configPath, JSON.stringify({ port }), { mode: 0o600 });
    writeFileSync(pidPath, `${old.pid}\n`, { mode: 0o600 });
    const events: string[] = [];
    const record = (): { state: RelayUpgradeState; at: number; reason?: string } | undefined =>
      existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, 'utf8')) : undefined;
    const lockStates: string[] = [];
    const deps = {
      readState: vi.fn(readProxyState),
      resolveBin: vi.fn<ColdSwapDeps['resolveBin']>().mockResolvedValue(runtime(next.version)),
      identify: vi.fn<ColdSwapDeps['identify']>(async () => probe(swapped ? next : old)),
      proveOwner: vi.fn<ColdSwapDeps['proveOwner']>().mockResolvedValue({ ok: true, value: { kind: 'bound', ...old } }),
      listeningPid: vi.fn<ColdSwapDeps['listeningPid']>(async () => swapped ? next.pid : termSent && knobs.listenerGoneAfterTerm ? null : old.pid),
      doctorFree: vi.fn(() => true),
      readFile: readOwnFileSync,
      readConfig: vi.fn(readRoutingBase),
      validConfig: vi.fn<ColdSwapDeps['validConfig']>().mockResolvedValue(true),
      removeRecord: vi.fn<ColdSwapDeps['removeRecord']>(async (path, guard) => {
        if (!guard()) return false;
        unlinkSync(path);
        return true;
      }),
      writeFile: vi.fn<ColdSwapDeps['writeFile']>((path, text, mode, guard) => writeFileAtomicExclusive(path, text, mode, guard).catch(() => false)),
      now: () => elapsed,
      sleep: async (ms: number) => { elapsed += ms; wall += ms; },
      log: vi.fn<ColdSwapDeps['log']>().mockResolvedValue(undefined),
      takeUpdateLock: withProxyUpdateLock,
      takeSpawnLock: vi.fn<ColdSwapDeps['takeSpawnLock']>(withProxySpawnLock),
      wallNow: () => wall,
      countConnections: vi.fn<ColdSwapDeps['countConnections']>(async () => {
        lockStates.push(peekProxyUpdateLock(root));
        return idle;
      }),
      signal: vi.fn<ColdSwapDeps['signal']>((pid, signal) => {
        events.push(`${signal}:${pid}:${record()?.state}`);
        if (signal === 'SIGTERM') termSent = true;
        if (signal === 'SIGTERM' ? knobs.termExits : knobs.killExits) alive = false;
      }),
      isAlive: vi.fn(() => alive),
      startRelay: vi.fn<ColdSwapDeps['startRelay']>(async () => {
        events.push('start');
        swapped = true;
        return { ok: true, pid: next.pid };
      }),
    } satisfies ColdSwapDeps;
    const phaseA = () => waitForIdleRelay(root, deps);
    const phaseB = async (claim: ColdSwapClaim): Promise<ColdSwapOutcome | string> => {
      const result = await withProxyUpdateLock(root, { wait: 'none' }, handle => runColdSwapLocked(handle, claim, deps));
      return result.ok ? result.value : result.error;
    };
    const swap = async () => {
      const claim = await phaseA();
      return claim === undefined ? undefined : phaseB(claim);
    };
    return {
      deps, events, knobs, lockStates, record, phaseA, phaseB, swap, pidPath, configPath, recordPath,
      wall: () => wall, elapsed: () => elapsed, advance: (ms: number) => { wall += ms; },
    };
  }

  const notice = (wall: number, version = next.version, relay = old) =>
    describeRelayUpgrade(root, probe(relay), { binPath, configPath: join(root, 'proxy-routing.json') }, { binPath, version }, wall);

  it('stops an idle relay after a reservation, starts the installed one and saves its PID', async () => {
    const { deps, swap, record, events, pidPath, configPath, lockStates } = fixture();
    expect(await swap()).toBe('done');
    // Three idle polls in the wait, then one more immediately before the stop.
    expect(deps.countConnections).toHaveBeenCalledTimes(4);
    expect(deps.countConnections).toHaveBeenCalledWith(old.pid, port);
    expect(lockStates.slice(0, 3)).toEqual(['free', 'free', 'free']);
    expect(events).toEqual([`SIGTERM:${old.pid}:reserved`, 'start']);
    expect(record()).toMatchObject({ state: 'done', pair });
    expect(readFileSync(pidPath, 'utf8')).toBe(`${next.pid}\n${JSON.stringify(configPath)}\n`);
    expect(deps.log).toHaveBeenCalledWith(root, expect.stringMatching(/^\[relay upgrade\] /));
  });

  it('holds no lock while it waits, and keeps a waiting claim for the whole wait', async () => {
    const { deps, phaseA, record, lockStates } = fixture();
    let seen: string | undefined;
    deps.countConnections.mockImplementation(async () => {
      lockStates.push(peekProxyUpdateLock(root));
      seen = record()?.state;
      return lockStates.length < 5 ? { ok: true, value: 1 } : idle;
    });
    expect(await phaseA()).toBeDefined();
    expect(seen).toBe('waiting');
    expect(new Set(lockStates)).toEqual(new Set(['free']));
  });

  it('gives one claim to two launches that start together', async () => {
    const { phaseA, record } = fixture();
    const claims = await Promise.all([phaseA(), phaseA()]);
    expect(claims.filter(claim => claim !== undefined)).toHaveLength(1);
    expect(record()).toMatchObject({ state: 'waiting' });
  });

  describe('the idle wait', () => {
    it('ends after 10 minutes, records busy and sends no signal', async () => {
      const { deps, swap, record, events, elapsed, pidPath } = fixture();
      deps.countConnections.mockResolvedValue({ ok: true, value: 2 });
      expect(await swap()).toBeUndefined();
      expect(elapsed()).toBeGreaterThanOrEqual(RELAY_COLD_WAIT_MAX_MS);
      expect(elapsed()).toBeLessThanOrEqual(RELAY_COLD_WAIT_MAX_MS + 5_000);
      expect(deps.countConnections.mock.calls.length).toBeLessThanOrEqual(RELAY_COLD_WAIT_MAX_MS / 5_000 + 4);
      expect(record()).toMatchObject({ state: 'busy', pair });
      expect(events).toEqual([]);
      expect(deps.startRelay).not.toHaveBeenCalled();
      expect(readFileSync(pidPath, 'utf8')).toBe(`${old.pid}\n`);
    });

    it('needs three idle polls in a row: one busy poll starts the count again', async () => {
      const { deps, swap } = fixture();
      const answers = [0, 0, 3, 0, 0, 0, 0];
      deps.countConnections.mockImplementation(async () => ({ ok: true, value: answers.shift() ?? 0 }));
      expect(await swap()).toBe('done');
      // 6 polls to reach three idle in a row, plus the last poll before the stop.
      expect(deps.countConnections).toHaveBeenCalledTimes(7);
    });

    it('lets a machine that is never idle try again only after one hour', async () => {
      const { deps, swap, advance, wall } = fixture();
      deps.countConnections.mockResolvedValue({ ok: true, value: 1 });
      expect(await swap()).toBeUndefined();
      const calls = deps.countConnections.mock.calls.length;

      advance(RELAY_COLD_RETRY_MS - 1_000);
      expect(notice(wall()).decision).toBe('wait');
      expect(await swap()).toBeUndefined();
      expect(deps.countConnections).toHaveBeenCalledTimes(calls);

      advance(2_000);
      expect(notice(wall()).decision).toBe('cold');
      expect(await swap()).toBeUndefined();
      expect(deps.countConnections.mock.calls.length).toBeGreaterThan(calls);
    });

    it('does not start while another launch holds a fresh claim', async () => {
      const { deps, phaseA, recordPath, wall } = fixture();
      writeFileSync(recordPath, relayUpgradeRecordText(pair, 'waiting', wall() - 1_000), { mode: 0o600 });
      expect(await phaseA()).toBeUndefined();
      expect(deps.countConnections).not.toHaveBeenCalled();
    });

    it.each(['failed', 'done'] as const)('gives one attempt to a version pair that is %s', async state => {
      const { deps, phaseA, recordPath, wall } = fixture();
      writeFileSync(recordPath, relayUpgradeRecordText(pair, state, wall() - 5 * RELAY_COLD_RETRY_MS), { mode: 0o600 });
      deps.writeFile.mockClear();
      expect(await phaseA()).toBeUndefined();
      expect(deps.countConnections).not.toHaveBeenCalled();
      expect(deps.writeFile).not.toHaveBeenCalled();
    });

    it('allows an attempt for a new installed version after a failed pair', async () => {
      const { deps, phaseA, recordPath, wall } = fixture();
      writeFileSync(recordPath, relayUpgradeRecordText({ running: old.version, installed: '0.14.5' }, 'failed', wall() - 1_000, 'stop-failed'), { mode: 0o600 });
      expect(await phaseA()).toBeDefined();
      expect(deps.countConnections).toHaveBeenCalled();
    });

    it.each([
      ['no PID', () => ({ ok: true, value: { version: old.version, nonce: old.nonce, relayClass: 'identity' } }) as const],
      ['a relay that supports handover', () => probe({ ...old, version: '0.15.0' })],
      ['an absent relay', () => ({ ok: false, error: 'absent' }) as const],
    ])('leaves %s alone', async (_name, identify) => {
      const { deps, phaseA, record } = fixture();
      deps.identify.mockResolvedValue(identify());
      expect(await phaseA()).toBeUndefined();
      expect(record()).toBeUndefined();
      expect(deps.countConnections).not.toHaveBeenCalled();
    });
  });

  describe('when lsof cannot give a count', () => {
    it('does not swap, records the reason and shows the message', async () => {
      const { deps, swap, record, events, wall } = fixture();
      deps.countConnections.mockResolvedValue({ ok: false, error: 'lsof-unavailable' });
      expect(await swap()).toBeUndefined();
      expect(record()).toMatchObject({ state: 'failed', reason: 'lsof-unavailable', pair });
      expect(events).toEqual([]);
      expect(deps.startRelay).not.toHaveBeenCalled();
      expect(notice(wall())).toEqual({
        decision: 'hint', reason: 'lsof-unavailable',
        notice: 'The relay update failed: Devflow cannot count the open requests. Run devflow proxy --status.',
      });
    });

    it('records owner-changed when the relay lives but shows no LISTEN entry for its port', async () => {
      const { deps, swap, record, events } = fixture();
      deps.countConnections.mockResolvedValue({ ok: false, error: 'no-listener' });
      expect(await swap()).toBeUndefined();
      expect(record()).toMatchObject({ state: 'failed', reason: 'owner-changed', pair });
      expect(events).toEqual([]);
    });

    it('gives the claim back and records nothing when the relay stops during the wait', async () => {
      const { deps, swap, record, events, wall } = fixture();
      deps.countConnections.mockResolvedValueOnce(idle).mockImplementation(async () => {
        deps.isAlive.mockReturnValue(false);
        return { ok: false, error: 'lsof-unavailable' };
      });
      expect(await swap()).toBeUndefined();
      expect(record()).toBeUndefined();
      expect(events).toEqual([]);
      expect(deps.log).toHaveBeenCalledWith(root, '[relay upgrade] The relay changed during the wait.');
      expect(notice(wall()).decision).toBe('cold');
    });

    it('gives the claim back and records nothing when another process takes the port during the wait', async () => {
      const { deps, swap, record, events } = fixture();
      deps.countConnections.mockResolvedValueOnce(idle).mockImplementation(async () => {
        deps.listeningPid.mockResolvedValue(999);
        return { ok: false, error: 'no-listener' };
      });
      expect(await swap()).toBeUndefined();
      expect(record()).toBeUndefined();
      expect(events).toEqual([]);
    });

    it('does not let a relay that stopped block the pair for the next relay', async () => {
      const { deps, swap, record } = fixture();
      deps.isAlive.mockReturnValue(false);
      deps.countConnections.mockResolvedValue({ ok: false, error: 'lsof-unavailable' });
      expect(await swap()).toBeUndefined();
      expect(record()).toBeUndefined();
      deps.countConnections.mockResolvedValue(idle);
      expect(await swap()).toBe('done');
    });

    it('does not stop at the last poll before the stop either', async () => {
      const { deps, swap, record, events } = fixture();
      deps.countConnections.mockResolvedValueOnce(idle).mockResolvedValueOnce(idle).mockResolvedValueOnce(idle)
        .mockResolvedValue({ ok: false, error: 'lsof-unavailable' });
      expect(await swap()).toBe('failed');
      expect(record()).toMatchObject({ state: 'failed', reason: 'lsof-unavailable' });
      expect(events).toEqual([]);
    });
  });

  describe('when the relay changes before the stop', () => {
    it('gives the claim back and stops nothing when the relay dies after the wait', async () => {
      const { deps, phaseA, phaseB, record, events } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      deps.countConnections.mockImplementation(async () => {
        deps.isAlive.mockReturnValue(false);
        return { ok: false, error: 'lsof-unavailable' };
      });
      expect(await phaseB(claim)).toBe('skipped');
      expect(record()).toBeUndefined();
      expect(events).toEqual([]);
    });

    it.each([['lives', true], ['exits', false]] as const)(
      'gives the claim back without a signal when another relay takes the port and the old relay %s', async (_state, alive) => {
        const { deps, phaseA, phaseB, record, events } = fixture();
        const claim = await phaseA();
        if (claim === undefined) throw new Error('Expected a claim');
        deps.countConnections.mockImplementation(async () => {
          deps.isAlive.mockReturnValue(alive);
          deps.listeningPid.mockResolvedValue(next.pid);
          return { ok: false, error: 'no-listener' };
        });
        expect(await phaseB(claim)).toBe('skipped');
        expect(record()).toBeUndefined();
        expect(events).toEqual([]);
      },
    );

    it('records lsof-unavailable at the last count while the relay still holds the port', async () => {
      const { deps, phaseA, phaseB, record, events } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      deps.countConnections.mockResolvedValue({ ok: false, error: 'lsof-unavailable' });
      expect(await phaseB(claim)).toBe('failed');
      expect(record()).toMatchObject({ state: 'failed', reason: 'lsof-unavailable' });
      expect(events).toEqual([]);
    });
  });

  describe('the recheck under the locks', () => {
    it.each([
      ['another nonce', (d: ReturnType<typeof fixture>['deps']) => d.proveOwner.mockResolvedValue({ ok: true, value: { kind: 'bound', ...old, nonce: next.nonce } })],
      ['another PID', (d: ReturnType<typeof fixture>['deps']) => d.proveOwner.mockResolvedValue({ ok: true, value: { kind: 'bound', ...old, pid: 999 } })],
      ['a different version', (d: ReturnType<typeof fixture>['deps']) => d.proveOwner.mockResolvedValue({ ok: true, value: { kind: 'bound', ...old, version: '0.14.1' } })],
      ['an owner that is not bound', (d: ReturnType<typeof fixture>['deps']) => d.proveOwner.mockResolvedValue({ ok: true, value: { kind: 'port-owner', pid: old.pid } })],
      ['no proof', (d: ReturnType<typeof fixture>['deps']) => d.proveOwner.mockResolvedValue({ ok: false, error: 'identity-unconfirmed' })],
      ['another listener PID', (d: ReturnType<typeof fixture>['deps']) => d.listeningPid.mockResolvedValue(999)],
    ])('does not stop after an owner change (%s)', async (_name, change) => {
      const { deps, phaseA, phaseB, record, events, pidPath } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      change(deps);
      expect(await phaseB(claim)).toBe('failed');
      expect(record()).toMatchObject({ state: 'failed', reason: 'owner-changed' });
      expect(events).toEqual([]);
      expect(deps.startRelay).not.toHaveBeenCalled();
      expect(readFileSync(pidPath, 'utf8')).toBe(`${old.pid}\n`);
    });

    it('does not stop when the PID record names another process', async () => {
      const { deps, phaseA, phaseB, record, events, pidPath } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      writeFileSync(pidPath, `${old.pid + 1}\n`, { mode: 0o600 });
      expect(await phaseB(claim)).toBe('failed');
      expect(record()).toMatchObject({ state: 'failed', reason: 'owner-changed' });
      expect(events).toEqual([]);
      expect(deps.startRelay).not.toHaveBeenCalled();
    });

    it('does not stop when the installed relay rejects the config', async () => {
      const { deps, phaseA, phaseB, record, events } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      deps.validConfig.mockResolvedValue(false);
      expect(await phaseB(claim)).toBe('failed');
      expect(record()).toMatchObject({ state: 'failed', reason: 'config-invalid' });
      expect(events).toEqual([]);
    });

    describe('after a refused config', () => {
      const refused = () => {
        const base = fixture();
        base.deps.validConfig.mockImplementation(async (_target, bytes) => bytes.toString() !== '{');
        writeFileSync(base.configPath, '{');
        writeFileSync(base.recordPath, relayUpgradeRecordText(pair, 'failed', base.wall() - 1_000, 'config-invalid'), { mode: 0o600 });
        return { ...base, saved: readFileSync(base.recordPath) };
      };

      it('swaps at the next refresh once the config is corrected, with one config check', async () => {
        const { deps, swap, record, events, configPath } = refused();
        writeFileSync(configPath, JSON.stringify({ port }));
        expect(await swap()).toBe('done');
        expect(deps.validConfig).toHaveBeenCalledOnce();
        expect(events).toEqual([`SIGTERM:${old.pid}:reserved`, 'start']);
        expect(record()).toMatchObject({ state: 'done', pair });
        expect(record()).not.toHaveProperty('reason');
      });

      it('keeps the record and does not wait when the relay still refuses the config', async () => {
        const { deps, swap, events, recordPath, saved, wall, elapsed } = refused();
        expect(await swap()).toBeUndefined();
        expect(deps.validConfig).toHaveBeenCalledOnce();
        expect(deps.countConnections).not.toHaveBeenCalled();
        expect(elapsed()).toBe(0);
        expect(deps.writeFile).not.toHaveBeenCalled();
        expect(readFileSync(recordPath)).toEqual(saved);
        expect(notice(wall())).toMatchObject({ decision: 'hint', reason: 'config-invalid' });
        expect(events).toEqual([]);
      });

      it('records an unavailable check in place of a prior refusal without a new wait', async () => {
        const { deps, swap, record, events } = refused();
        deps.validConfig.mockResolvedValue('unavailable');
        expect(await swap()).toBeUndefined();
        expect(record()).toMatchObject({ state: 'failed', reason: 'config-unchecked', pair });
        expect(deps.countConnections).not.toHaveBeenCalled();
        expect(events).toEqual([]);
      });

      it('does not wait if the checked config changes before the claim write', async () => {
        const { deps, swap, recordPath, configPath, saved } = refused();
        writeFileSync(configPath, JSON.stringify({ port }));
        deps.writeFile.mockImplementationOnce((path, text, mode, guard) => {
          writeFileSync(configPath, '{');
          return writeFileAtomicExclusive(path, text, mode, guard);
        });
        expect(await swap()).toBeUndefined();
        expect(deps.countConnections).not.toHaveBeenCalled();
        expect(readFileSync(recordPath)).toEqual(saved);
      });

      it('stops nothing and checks no second time when the config changes during the wait', async () => {
        const { deps, phaseA, phaseB, record, events, configPath } = refused();
        writeFileSync(configPath, JSON.stringify({ port }));
        const claim = await phaseA();
        if (claim === undefined) throw new Error('Expected a claim');
        writeFileSync(configPath, '{');
        expect(await phaseB(claim)).toBe('skipped');
        expect(deps.validConfig).toHaveBeenCalledOnce();
        expect(record()).toBeUndefined();
        expect(events).toEqual([]);
      });

      it.each(['lsof-unavailable', 'stop-failed', 'start-failed', 'owner-changed', 'pid-unsaved'] as const)(
        'does not try again after %s', async reason => {
          const { deps, swap, recordPath, wall } = fixture();
          writeFileSync(recordPath, relayUpgradeRecordText(pair, 'failed', wall() - 1_000, reason), { mode: 0o600 });
          expect(await swap()).toBeUndefined();
          expect(deps.validConfig).not.toHaveBeenCalled();
          expect(deps.countConnections).not.toHaveBeenCalled();
        });
    });

    it.each(['no loader', 'missing file', 'linked file'] as const)(
      'saves an unchecked config and waits again only after a valid check: %s', async scenario => {
        const { deps, phaseA, phaseB, swap, record, events, configPath, wall } = fixture();
        const claim = await phaseA();
        if (claim === undefined) throw new Error('Expected a claim');
        if (scenario === 'no loader') deps.validConfig.mockResolvedValue('unavailable');
        else {
          unlinkSync(configPath);
          if (scenario === 'linked file') symlinkSync(join(root, 'absent'), configPath);
        }
        expect(await phaseB(claim)).toBe('failed');
        expect(record()).toMatchObject({ state: 'failed', reason: 'config-unchecked', pair });
        expect(notice(wall()).notice).toBe('The relay update failed: Devflow cannot check the relay config. Run devflow proxy --status.');
        expect(events).toEqual([]);
        deps.countConnections.mockClear();
        expect(await swap()).toBeUndefined();
        expect(deps.countConnections).not.toHaveBeenCalled();

        if (scenario === 'linked file') unlinkSync(configPath);
        writeFileSync(configPath, JSON.stringify({ port }), { mode: 0o600 });
        deps.validConfig.mockResolvedValue(true);
        expect(await swap()).toBe('done');
      },
    );

    it.each(['bytes change', 'identity changes', 'file disappears'] as const)(
      'gives back the claim if the config %s during the check', async change => {
        const { deps, phaseA, phaseB, record, events, configPath } = fixture();
        const claim = await phaseA();
        if (claim === undefined) throw new Error('Expected a claim');
        deps.validConfig.mockImplementation(async (_target, bytes) => {
          if (change === 'bytes change') writeFileSync(configPath, JSON.stringify({ port, logLevel: 'debug' }));
          if (change === 'identity changes') {
            const replacement = join(root, 'replacement.json');
            writeFileSync(replacement, bytes, { mode: 0o600 });
            renameSync(replacement, configPath);
          }
          if (change === 'file disappears') unlinkSync(configPath);
          return change === 'bytes change' ? false : 'unavailable';
        });
        expect(await phaseB(claim)).toBe('skipped');
        expect(record()).toBeUndefined();
        expect(events).toEqual([]);
      },
    );

    it('gives back the claim if an unavailable check goes stale before the record write', async () => {
      const { deps, phaseA, phaseB, record, events, configPath } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      deps.validConfig.mockResolvedValue('unavailable');
      deps.writeFile.mockImplementationOnce((path, text, mode, guard) => {
        writeFileSync(configPath, JSON.stringify({ port, logLevel: 'debug' }));
        return writeFileAtomicExclusive(path, text, mode, guard);
      });
      expect(await phaseB(claim)).toBe('skipped');
      expect(record()).toBeUndefined();
      expect(events).toEqual([]);
    });

    it('does not stop when the relay became busy since the wait, and records busy', async () => {
      const { deps, phaseA, phaseB, record, events } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      deps.countConnections.mockResolvedValue({ ok: true, value: 1 });
      expect(await phaseB(claim)).toBe('busy');
      expect(record()).toMatchObject({ state: 'busy' });
      expect(events).toEqual([]);
    });

    it('gives the claim back and stops nothing when the installed relay changed', async () => {
      const { deps, phaseA, phaseB, record, events } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      deps.resolveBin.mockResolvedValue(runtime('0.18.0'));
      expect(await phaseB(claim)).toBe('skipped');
      expect(record()).toBeUndefined();
      expect(events).toEqual([]);
    });

    it('stops nothing when the record no longer holds its own claim', async () => {
      const { phaseA, phaseB, record, events, recordPath, wall } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      writeFileSync(recordPath, relayUpgradeRecordText(pair, 'waiting', wall()), { mode: 0o600 });
      const other = readFileSync(recordPath, 'utf8');
      expect(other).not.toBe(claim.record);
      expect(await phaseB(claim)).toBe('skipped');
      expect(readFileSync(recordPath, 'utf8')).toBe(other);
      expect(record()).toMatchObject({ state: 'waiting' });
      expect(events).toEqual([]);
    });

    it('gives the claim back and stops nothing when the spawn lock is busy', async () => {
      const { deps, phaseA, phaseB, record, events } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      deps.takeSpawnLock.mockResolvedValue({ ok: false, error: 'busy' });
      expect(await phaseB(claim)).toBe('skipped');
      expect(record()).toBeUndefined();
      expect(events).toEqual([]);
    });

    it('releases a claim only while the record still holds it', async () => {
      const { deps, phaseA, record, recordPath, wall } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      writeFileSync(recordPath, relayUpgradeRecordText(pair, 'busy', wall()), { mode: 0o600 });
      await releaseColdSwapClaim(root, claim, deps);
      expect(record()).toMatchObject({ state: 'busy' });
      writeFileSync(recordPath, claim.record, { mode: 0o600 });
      await releaseColdSwapClaim(root, claim, deps);
      expect(record()).toBeUndefined();
    });
  });

  describe('the stop', () => {
    it('keeps the PID record and records stop-failed when the relay does not exit', async () => {
      const { deps, swap, record, events, pidPath, wall } = fixture();
      deps.isAlive.mockReturnValue(true);
      expect(await swap()).toBe('failed');
      expect(events).toEqual([`SIGTERM:${old.pid}:reserved`, `SIGKILL:${old.pid}:reserved`]);
      expect(record()).toMatchObject({ state: 'failed', reason: 'stop-failed' });
      expect(readFileSync(pidPath, 'utf8')).toBe(`${old.pid}\n`);
      expect(deps.startRelay).not.toHaveBeenCalled();
      expect(notice(wall()).notice).toBe('The relay update failed: the old relay did not stop. Run devflow proxy --status.');
    });

    it('sends SIGKILL to a relay that ignores SIGTERM, then goes on', async () => {
      const { knobs, swap, events, record } = fixture();
      knobs.termExits = false;
      expect(await swap()).toBe('done');
      expect(events).toEqual([`SIGTERM:${old.pid}:reserved`, `SIGKILL:${old.pid}:reserved`, 'start']);
      expect(record()).toMatchObject({ state: 'done' });
    });

    it('sends no SIGKILL when another process holds the port after SIGTERM', async () => {
      const { deps, knobs, swap, events, record } = fixture();
      knobs.termExits = false;
      deps.listeningPid.mockImplementation(async () => events.length > 0 ? 999 : old.pid);
      expect(await swap()).toBe('failed');
      expect(events).toEqual([`SIGTERM:${old.pid}:reserved`]);
      expect(record()).toMatchObject({ state: 'failed', reason: 'stop-failed' });
    });

    it('goes on to the start, with no more signal, when the relay closed its port but did not exit', async () => {
      const { knobs, swap, events, record } = fixture();
      knobs.termExits = false;
      knobs.listenerGoneAfterTerm = true;
      expect(await swap()).toBe('done');
      expect(events).toEqual([`SIGTERM:${old.pid}:reserved`, 'start']);
      expect(record()).toMatchObject({ state: 'done' });
    });

    it('goes on to the start when the port is free after SIGKILL although the process still counts as alive', async () => {
      const { deps, knobs, swap, events, record } = fixture();
      knobs.termExits = false;
      knobs.killExits = false;
      deps.isAlive.mockReturnValue(true);
      let started = false;
      deps.startRelay.mockImplementation(async () => { started = true; events.push('start'); return { ok: true, pid: next.pid }; });
      deps.identify.mockImplementation(async () => probe(started ? next : old));
      deps.listeningPid.mockImplementation(async () => started ? next.pid : events.some(event => event.startsWith('SIGKILL')) ? null : old.pid);
      expect(await swap()).toBe('done');
      expect(events).toEqual([`SIGTERM:${old.pid}:reserved`, `SIGKILL:${old.pid}:reserved`, 'start']);
      expect(record()).toMatchObject({ state: 'done' });
    });

    it('sends no SIGKILL when the relay answers with another nonce after SIGTERM', async () => {
      const { deps, knobs, swap, events, record } = fixture();
      knobs.termExits = false;
      deps.identify.mockImplementation(async () => probe(events.length > 0 ? { ...old, nonce: next.nonce } : old));
      expect(await swap()).toBe('failed');
      expect(events).toEqual([`SIGTERM:${old.pid}:reserved`]);
      expect(record()).toMatchObject({ state: 'failed', reason: 'stop-failed' });
    });

    it('sends no SIGKILL when the relay answers with another PID after SIGTERM', async () => {
      const { deps, knobs, swap, events } = fixture();
      knobs.termExits = false;
      deps.identify.mockImplementation(async () => probe(events.length > 0 ? { ...old, pid: 999 } : old));
      expect(await swap()).toBe('failed');
      expect(events).toEqual([`SIGTERM:${old.pid}:reserved`]);
    });

    it('sends no signal when the lock is lost before SIGTERM', async () => {
      const { deps, phaseA, phaseB, record, events } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      // The lock counts as lost from the moment the record says reserved.
      deps.takeSpawnLock.mockImplementation((outer, work) => withProxySpawnLock(outer, stillHeld =>
        work(() => record()?.state !== 'reserved' && stillHeld())));
      expect(await phaseB(claim)).toBe('failed');
      expect(events).toEqual([]);
      expect(deps.startRelay).not.toHaveBeenCalled();
    });

    it('sends no SIGKILL when the lock is lost after SIGTERM', async () => {
      const { deps, knobs, phaseA, phaseB, events } = fixture();
      knobs.termExits = false;
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      deps.takeSpawnLock.mockImplementation((outer, work) => withProxySpawnLock(outer, stillHeld =>
        work(() => events.length === 0 && stillHeld())));
      expect(await phaseB(claim)).toBe('failed');
      expect(events).toEqual([`SIGTERM:${old.pid}:reserved`]);
    });

    it('sends no signal when the claim is older than the longest wait plus its margin', async () => {
      const { deps, phaseA, phaseB, advance, events, record } = fixture();
      const claim = await phaseA();
      if (claim === undefined) throw new Error('Expected a claim');
      advance(RELAY_COLD_WAITING_AGE_MS + 1);
      expect(await phaseB(claim)).toBe('skipped');
      expect(events).toEqual([]);
      expect(deps.startRelay).not.toHaveBeenCalled();
      expect(record()).toMatchObject({ state: 'waiting' });
    });

    it('waits for the exit a bounded time', async () => {
      const { deps, swap, elapsed } = fixture();
      deps.isAlive.mockReturnValue(true);
      await swap();
      const waited = elapsed() - 3 * 5_000;
      expect(waited).toBeLessThanOrEqual(11_000);
    });
  });

  describe('the start', () => {
    it('retries once and then records start-failed, with the message once a relay answers', async () => {
      const { deps, swap, record, events, pidPath, wall } = fixture();
      deps.startRelay.mockImplementation(async () => { events.push('start'); return { ok: false }; });
      expect(await swap()).toBe('failed');
      expect(deps.startRelay).toHaveBeenCalledTimes(2);
      expect(record()).toMatchObject({ state: 'failed', reason: 'start-failed' });
      expect(readFileSync(pidPath, 'utf8')).toBe(`${old.pid}\n`);
      // The session-start relay hook starts the relay later. Then the failed record gives the message.
      expect(notice(wall(), next.version, { ...next }).notice)
        .toBe('The relay update failed: the new relay did not start. Run devflow proxy --status.');
    });

    it('counts a start that cannot be verified as failed, and retries once', async () => {
      const { deps, swap, record } = fixture();
      deps.startRelay.mockResolvedValue({ ok: true, pid: next.pid });
      expect(await swap()).toBe('failed');
      expect(deps.startRelay).toHaveBeenCalledTimes(2);
      expect(record()).toMatchObject({ state: 'failed', reason: 'start-failed' });
    });

    it('records a relay that comes up after both starts reported failure', async () => {
      const { deps, swap, record, events, pidPath, configPath } = fixture();
      let late = false;
      deps.startRelay.mockImplementation(async () => {
        events.push('start');
        if (events.filter(event => event === 'start').length === 2) late = true;
        return { ok: false };
      });
      deps.identify.mockImplementation(async () => probe(late ? next : old));
      deps.listeningPid.mockImplementation(async () => late ? next.pid : old.pid);
      expect(await swap()).toBe('done');
      expect(record()).toMatchObject({ state: 'done' });
      expect(readFileSync(pidPath, 'utf8')).toBe(`${next.pid}\n${JSON.stringify(configPath)}\n`);
    });

    it('does not record a late relay that carries the old nonce', async () => {
      const { deps, swap, record, pidPath } = fixture();
      let late = false;
      deps.startRelay.mockImplementation(async () => { late = true; return { ok: false }; });
      deps.identify.mockImplementation(async () => probe(late ? { ...next, nonce: old.nonce } : old));
      deps.listeningPid.mockImplementation(async () => late ? next.pid : old.pid);
      expect(await swap()).toBe('failed');
      expect(record()).toMatchObject({ state: 'failed', reason: 'start-failed' });
      expect(readFileSync(pidPath, 'utf8')).toBe(`${old.pid}\n`);
    });

    it('accepts the second start and renews the reservation before it', async () => {
      const { deps, swap, record, recordPath } = fixture();
      let swapped = false;
      deps.identify.mockImplementation(async () => probe(swapped ? next : old));
      deps.listeningPid.mockImplementation(async () => swapped ? next.pid : old.pid);
      const reservedAt: number[] = [];
      deps.startRelay.mockImplementation(async () => {
        const saved = JSON.parse(readFileSync(recordPath, 'utf8')) as { state: string; at: number };
        if (saved.state === 'reserved') reservedAt.push(saved.at);
        if (reservedAt.length < 2) return { ok: false };
        swapped = true;
        return { ok: true, pid: next.pid };
      });
      expect(await swap()).toBe('done');
      expect(reservedAt).toHaveLength(2);
      expect(reservedAt[1]).toBeGreaterThanOrEqual(reservedAt[0] ?? 0);
      expect(record()).toMatchObject({ state: 'done' });
    });

    it.each([
      ['an old nonce', { ...next, nonce: old.nonce }],
      ['an old PID', { ...next, pid: old.pid }],
      ['the old version', { ...next, version: old.version }],
    ])('does not accept a relay with %s as the new one', async (_name, relay) => {
      const { deps, swap, record } = fixture();
      const started = () => deps.startRelay.mock.calls.length > 0;
      deps.identify.mockImplementation(async () => probe(started() ? relay : old));
      deps.listeningPid.mockImplementation(async () => started() ? relay.pid : old.pid);
      expect(await swap()).toBe('failed');
      expect(record()).toMatchObject({ state: 'failed', reason: 'start-failed' });
    });

    it('records pid-unsaved when it cannot write the new PID', async () => {
      const { deps, swap, record, pidPath } = fixture();
      const write = deps.writeFile.getMockImplementation();
      if (write === undefined) throw new Error('No fixture writer');
      deps.writeFile.mockImplementation((path, text, mode, guard) => path === pidPath ? Promise.resolve(false) : write(path, text, mode, guard));
      expect(await swap()).toBe('failed');
      expect(record()).toMatchObject({ state: 'failed', reason: 'pid-unsaved' });
    });
  });
});

describe('the lsof connection count', () => {
  const field = (...entries: Array<[string, string]>) => ['p77', ...entries.flatMap(([name, state], index) =>
    [`f${10 + index}`, `n${name}`, `TST=${state}`, 'TQR=0', 'TQS=0'])].join('\n') + '\n';
  const listen: [string, string] = ['127.0.0.1:4141', 'LISTEN'];

  it('counts established connections whose local side is the relay port', () => {
    const text = field(listen, ['127.0.0.1:4141->127.0.0.1:50001', 'ESTABLISHED'], ['[::1]:4141->[::1]:50002', 'ESTABLISHED']);
    expect(parseRelayConnections(text, 77, 4141)).toEqual({ ok: true, value: 2 });
  });

  it('counts Linux output that has no f lines', () => {
    // Verbatim from lsof on Ubuntu: one listener, the client end and the server end of one stream in the same process.
    const text = 'p165657\nn127.0.0.1:32769\nTST=LISTEN\nTQR=0\nTQS=0\nn127.0.0.1:55940->127.0.0.1:32769\nTST=ESTABLISHED\n' +
      'TQR=0\nTQS=0\nn127.0.0.1:32769->127.0.0.1:55940\nTST=ESTABLISHED\nTQR=0\nTQS=0\n';
    expect(parseRelayConnections(text, 165657, 32769)).toEqual({ ok: true, value: 1 });
  });

  it('does not count outbound connections, other states or other ports', () => {
    const text = field(listen, ['127.0.0.1:52000->203.0.113.7:443', 'ESTABLISHED'],
      ['127.0.0.1:4141->127.0.0.1:50003', 'CLOSE_WAIT'], ['127.0.0.1:4141->127.0.0.1:50004', 'FIN_WAIT_2']);
    expect(parseRelayConnections(text, 77, 4141)).toEqual({ ok: true, value: 0 });
  });

  it.each([
    ['no LISTEN entry for the port', field(['127.0.0.1:52000->203.0.113.7:443', 'ESTABLISHED'])],
    ['a LISTEN entry on another port', field(['127.0.0.1:9999', 'LISTEN'])],
  ])('reports no listener for the PID with %s', (_name, text) => {
    expect(parseRelayConnections(text, 77, 4141)).toEqual({ ok: false, error: 'no-listener' });
  });

  it.each([
    ['empty output', ''],
    ['output for another PID', field(listen).replace('p77', 'p78')],
  ])('fails with %s', (_name, text) => {
    expect(parseRelayConnections(text, 77, 4141)).toEqual({ ok: false, error: 'lsof-unavailable' });
  });

  describe('through the runner', () => {
    const output = field(listen, ['127.0.0.1:4141->127.0.0.1:50001', 'ESTABLISHED']);
    it('counts when lsof exits with 0', async () => {
      expect(await realCountRelayConnections(77, 4141, async () => ({ code: 0, stdout: output, overflow: false }))).toEqual({ ok: true, value: 1 });
    });

    it.each([
      ['a spawn error', undefined],
      ['a non-zero exit', { code: 1, stdout: output, overflow: false }],
      ['a signal exit', { code: null, stdout: output, overflow: false }],
    ])('fails after %s', async (_name, run) => {
      expect(await realCountRelayConnections(77, 4141, async () => run)).toEqual({ ok: false, error: 'lsof-unavailable' });
    });

    it('counts a missed lsof deadline as busy, not as a failure', async () => {
      expect(await realCountRelayConnections(77, 4141, async () => ({ code: null, stdout: '', overflow: false, timedOut: true })))
        .toEqual({ ok: true, value: Number.POSITIVE_INFINITY });
    });

    it('counts output over the byte cap as busy', async () => {
      expect(await realCountRelayConnections(77, 4141, async () => ({ code: null, stdout: '', overflow: true })))
        .toEqual({ ok: true, value: Number.POSITIVE_INFINITY });
    });

    it.each([[0, 4141], [77, 0], [77, 70_000], [1.5, 4141]])('refuses PID %s and port %s without running lsof', async (pid, port) => {
      const run = vi.fn(async () => ({ code: 0, stdout: output, overflow: false }));
      expect(await realCountRelayConnections(pid, port, run)).toEqual({ ok: false, error: 'lsof-unavailable' });
      expect(run).not.toHaveBeenCalled();
    });
  });
});
