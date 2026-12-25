import { strict as assert } from 'node:assert';
import * as childProcess from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as proxy from '../src/cli/commands/proxy.js';
import { relayRestartDecision } from '../src/core/relay-identity.js';
import {
  RELAY_UPGRADE_DEADLINE_MS, RELAY_UPGRADE_FILE, RELAY_UPGRADE_RESERVATION_AGE_MS,
  describeRelayUpgrade, readRelayUpgradeAttempt, realDeps, recordedRelayUpgrade, retireRelayUpgradeAfterEnableLocked,
  runRelayUpgradeLocked, type RelayUpgradeDeps,
} from '../src/core/relay-upgrade.js';
import { buildProxyState, readProxyState, readRoutingBase } from '../src/core/proxy-state.js';
import { PROXY_SPAWN_LOCK_NAME, peekProxySpawnLock, withProxySpawnLock, withProxyUpdateLock, type ProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { writeFileAtomicExclusive } from '../src/core/fs-atomic.js';
import * as ownFile from '../src/core/read-own-file.js';
import { readOwnFileSync } from '../src/core/read-own-file.js';

vi.mock('node:child_process', { spy: true });

const old = { pid: 123, version: '0.15.0', nonce: 'a'.repeat(32) };
const next = { pid: 456, version: '0.16.0', nonce: 'b'.repeat(32) };
const binPath = '/package/dist/cli.js';
const port = 49123;
const proof = (relay: typeof old) => ({ ok: true, value: { ...relay, relayClass: 'capable' } } as const);
const installed = (version: string) => ({ ok: true, value: { binPath, npxWarning: false, version } } as const);
const reply = (relay = next, result = 'done') => ({ result, pid: relay.pid, version: relay.version,
  previousPid: old.pid, previousVersion: result === 'done' ? old.version : relay.version });
const response = (relay = next, result = 'done') => ({ code: 0, stdout: JSON.stringify(reply(relay, result)) + '\n' });
const recordText = (state: 'reserved' | 'failed' | 'unknown', at = Date.now(), installedVersion = next.version) => JSON.stringify({
  pair: { running: old.version, installed: installedVersion }, state, at,
});

function fakeRestart({ code, stdout }: ReturnType<typeof response>) {
  const child = Object.assign(new childProcess.ChildProcess(), { stdout: new PassThrough() });
  const signal = vi.spyOn(child, 'kill');
  const close = () => { child.stdout.end(stdout); child.emit('close', code); };
  return { child, signal, close };
}

describe('relay handover', () => {
  let root: string;
  beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-upgrade-'))); });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(childProcess.spawn).mockReset();
    rmSync(root, { recursive: true, force: true });
  });

  function fixture(targetPort = port, relayBin = binPath) {
    let now = 10_000;
    const configPath = join(root, 'proxy-routing.json');
    const pidPath = join(root, 'proxy.pid');
    const statePath = join(root, 'proxy.json');
    const recordPath = join(root, RELAY_UPGRADE_FILE);
    const state = buildProxyState({ enabled: true, port: targetPort, binPath: relayBin, configPath });
    writeFileSync(statePath, JSON.stringify(state));
    writeFileSync(configPath, JSON.stringify({ port: targetPort }), { mode: 0o600 });
    writeFileSync(pidPath, String(old.pid), { mode: 0o600 });
    const deps = {
      readState: vi.fn(readProxyState),
      resolveBin: vi.fn<RelayUpgradeDeps['resolveBin']>().mockResolvedValue({ ok: true,
        value: { ...installed(next.version).value, binPath: relayBin } }),
      identify: vi.fn<RelayUpgradeDeps['identify']>().mockResolvedValueOnce(proof(old)).mockResolvedValue(proof(next)),
      proveOwner: vi.fn<RelayUpgradeDeps['proveOwner']>().mockResolvedValue({ ok: true, value: { kind: 'bound', ...old } }),
      listeningPid: vi.fn<RelayUpgradeDeps['listeningPid']>().mockResolvedValue(next.pid),
      takeSpawnLock: vi.fn<RelayUpgradeDeps['takeSpawnLock']>(withProxySpawnLock),
      doctorFree: vi.fn(() => true),
      abandonedSpawnLock: vi.fn(() => false),
      readFile: readOwnFileSync,
      readConfig: vi.fn(readRoutingBase),
      validConfig: vi.fn<RelayUpgradeDeps['validConfig']>().mockResolvedValue(true),
      removeRecord: vi.fn<RelayUpgradeDeps['removeRecord']>().mockImplementation(async (path, guard) => {
        if (!guard()) return false;
        unlinkSync(path);
        return true;
      }),
      writeFile: vi.fn<RelayUpgradeDeps['writeFile']>((path, text, mode, guard) => writeFileAtomicExclusive(path, text, mode, guard)),
      now: () => now,
      sleep: async (ms: number) => { now += ms; },
      log: vi.fn<RelayUpgradeDeps['log']>().mockResolvedValue(undefined),
    } satisfies RelayUpgradeDeps;
    const child = fakeRestart(response());
    vi.mocked(childProcess.spawn).mockImplementation(() => { queueMicrotask(child.close); return child.child; });
    const record = (): unknown => existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, 'utf8')) : undefined;
    const runLocked = (handle: ProxyUpdateLock, runRestart?: RelayUpgradeDeps['runRestart']) =>
      runRelayUpgradeLocked(handle, { ...deps, runRestart });
    const run = async (runRestart?: RelayUpgradeDeps['runRestart']) => {
      const result = await withProxyUpdateLock(root, { wait: 'none' }, handle => runLocked(handle, runRestart));
      return result.ok ? result.value : result.error;
    };
    return { deps, record, run, runLocked, state, statePath, configPath, pidPath, recordPath };
  }

  it.each([
    'done', 'already_current', 'exit 1', 'exit 3', 'exit 4', 'bad JSON', 'verify fail',
  ] as const)('uses only the documented restart for %s', async outcome => {
    const { deps, record, run, configPath, pidPath, recordPath, statePath } = fixture();
    const current = { ...old, version: next.version };
    if (outcome === 'already_current') {
      deps.identify.mockResolvedValue(proof(current));
      deps.listeningPid.mockResolvedValue(old.pid);
    }
    if (outcome === 'verify fail') deps.listeningPid.mockResolvedValue(old.pid);
    const output = outcome.startsWith('exit') ? { code: Number(outcome.at(-1)), stdout: response().stdout }
      : outcome === 'bad JSON' ? { code: 0, stdout: 'not JSON' }
        : outcome === 'already_current' ? response(current, outcome) : response();
    const restart = fakeRestart(output);
    const saved = readFileSync(statePath);
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const terminate = vi.spyOn(proxy, 'terminateRelay');
    const verify = vi.spyOn(proxy, 'runPostSpawnVerification');
    const start = vi.spyOn(proxy, 'spawnRelayAndWaitForPort');
    const spawn = vi.mocked(childProcess.spawn).mockImplementation(() => {
      expect(record()).toMatchObject({ pair: { running: old.version, installed: next.version }, state: 'reserved' });
      queueMicrotask(restart.close);
      return restart.child;
    });
    const success = outcome === 'done' || outcome === 'already_current';
    expect(await run()).toBe(success ? outcome : 'failed');
    expect(record()).toMatchObject({ state: success ? 'done' : 'failed' });
    expect(spawn).toHaveBeenCalledExactlyOnceWith(process.execPath, [binPath, 'restart', '--port', String(port), '--by', 'devflow'],
      expect.objectContaining({ cwd: root, env: expect.objectContaining({ SUBSWITCH_CONFIG: configPath }) }));
    const options = spawn.mock.calls[0]?.[2];
    expect(options).not.toHaveProperty('timeout');
    expect(options).not.toHaveProperty('killSignal');
    expect(restart.signal).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    expect(terminate).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    // No detach launch or disabled-state write reaches its I/O boundary.
    expect(new Set(deps.writeFile.mock.calls.map(([path]) => path))).toEqual(new Set(outcome === 'done' ? [recordPath, pidPath] : [recordPath]));
    expect(readFileSync(statePath)).toEqual(saved);
    if (outcome !== 'done') expect(readFileSync(pidPath, 'utf8')).toBe(String(old.pid));
    if (!success) {
      const runtime = installed(next.version).value;
      expect(relayRestartDecision(proof(old), binPath, runtime, readRelayUpgradeAttempt(root, proof(old), runtime))).toBe('hint');
    }
  });

  const doneLine = response().stdout;
  it.each([
    ['wrong previous PID', JSON.stringify({ ...reply(), previousPid: old.pid + 1 }), next.pid],
    ['wrong version', JSON.stringify({ ...reply(), version: old.version }), next.pid],
    ['wrong previous version', JSON.stringify({ ...reply(), previousVersion: next.version }), next.pid],
    ['done with old PID', JSON.stringify(reply({ ...next, pid: old.pid })), old.pid],
    ['already current with new PID', JSON.stringify(reply(next, 'already_current')), next.pid],
    ['two JSON lines', doneLine + doneLine, next.pid],
    ['one JSON object across multiple lines', JSON.stringify(reply(), null, 2), next.pid],
    ['1025 bytes', doneLine.trimEnd().padEnd(1024) + '\n', next.pid],
    ['PID zero', JSON.stringify(reply({ ...next, pid: 0 })), 0],
  ] as const)('rejects a restart reply with %s', async (_case, stdout, reportedPid) => {
    const { deps, record, run, pidPath } = fixture();
    // Match the reported PID if verification runs. Later checks must not hide parser failures.
    deps.identify.mockResolvedValue(proof({ ...next, pid: reportedPid, nonce: reportedPid === old.pid ? old.nonce : next.nonce }));
    deps.listeningPid.mockResolvedValue(reportedPid);
    const runRestart = vi.fn(async () => ({ code: 0, stdout }));

    expect(await run(runRestart)).toBe('failed');
    expect(runRestart).toHaveBeenCalledOnce();
    expect(record()).toMatchObject({ state: 'failed' });
    expect(readFileSync(pidPath, 'utf8')).toBe(String(old.pid));
    expect(deps.listeningPid).not.toHaveBeenCalled();
  });

  it('accepts the done reply from the pinned relay package', async () => {
    const { run, record, pidPath, configPath } = fixture();
    const restartModule = 'subswitch/dist/relay-restart.js';
    const recordModule = 'subswitch/dist/relay-record.js';
    const restart: unknown = await import(restartModule);
    const records: unknown = await import(recordModule);
    assert(restart && typeof restart === 'object' && 'restartRelay' in restart && typeof restart.restartRelay === 'function');
    assert(records && typeof records === 'object' && 'publishRelayRecord' in records && typeof records.publishRelayRecord === 'function');
    const { restartRelay } = restart;
    const { publishRelayRecord } = records;
    const publish = async (relay: typeof old) => {
      const saved: unknown = await publishRelayRecord(port, root, { ...relay, managedBy: 'none', startedAt: new Date().toISOString() });
      expect(saved).toMatchObject({ ok: true });
    };
    await publish(old);
    let live = old;
    const out = vi.fn<(line: string) => void>();
    const errOut = vi.fn<(line: string) => void>();
    const code: unknown = await restartRelay({
      home: root, port: String(port), label: 'devflow', pid: 789, version: next.version,
      execPath: process.execPath, entry: process.argv[1], out, errOut,
      clock: { now: Date.now, monotonic: () => 0 }, kill: () => true,
      loadConfig: () => assert.fail('Expected an explicit port'),
      sleep: async () => { await publish(next); live = next; },
      requestHealth: async () => new Response(JSON.stringify({ name: 'subswitch', ...live, handover: 1 })),
    });
    expect(errOut).not.toHaveBeenCalled();
    assert.equal(code, 0);
    expect(out).toHaveBeenCalledOnce();
    const line = out.mock.calls[0]?.[0];
    assert(line !== undefined, 'Expected a restart reply');
    expect(await run(async () => ({ code, stdout: line + '\n' }))).toBe('done');
    expect(record()).toMatchObject({ state: 'done' });
    expect(readFileSync(pidPath, 'utf8')).toBe(`${next.pid}\n${JSON.stringify(configPath)}\n`);
  });

  it('does not run the child if it cannot reserve the pair', async () => {
    const { deps, run } = fixture();
    deps.writeFile.mockResolvedValue(false);
    expect(await run()).toBe('failed');
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it('leaves a relay below the handover floor to the cold swap: no restart child, no record', async () => {
    const { deps, run, record, pidPath } = fixture();
    deps.identify.mockReset().mockResolvedValue(proof({ ...old, version: '0.14.0' }));
    expect(await run()).toBe('none');
    expect(record()).toBeUndefined();
    expect(childProcess.spawn).not.toHaveBeenCalled();
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(readFileSync(pidPath, 'utf8')).toBe(String(old.pid));
  });

  it('keeps the plain hint for a relay below the handover floor that proves no PID', async () => {
    const { deps, run } = fixture();
    deps.identify.mockReset().mockResolvedValue({ ok: true, value: { version: '0.14.0', relayClass: 'identity' } });
    expect(await run()).toBe('hint');
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it.each(['expired reservation', 'current reservation'] as const)('classifies an %s without a child or write', async kind => {
    const { deps, run, recordPath } = fixture();
    const age = kind === 'expired reservation' ? RELAY_UPGRADE_RESERVATION_AGE_MS + 1 : 0;
    writeFileSync(recordPath, recordText('reserved', Date.now() - age), { mode: 0o600 });
    expect(readRelayUpgradeAttempt(root, proof(old), installed(next.version).value)).toBe(kind === 'current reservation' ? 'reserved' : 'failed');
    expect(await run()).toBe(kind === 'current reservation' ? 'none' : 'hint');
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it.each([
    ['a future timestamp', () => recordText('reserved', Date.now() + 60_000)],
    ['malformed JSON', () => '{'],
    ['an unknown state', () => recordText('unknown')],
  ] as const)('gives the restart hint for a record with %s', (_case, text) => {
    const { recordPath } = fixture();
    writeFileSync(recordPath, text(), { mode: 0o600 });
    const runtime = installed(next.version).value;
    const attempt = readRelayUpgradeAttempt(root, proof(old), runtime);
    expect(attempt).toBe('failed');
    expect(relayRestartDecision(proof(old), binPath, runtime, attempt)).toBe('hint');
  });

  it('classifies a valid reservation as failed when its file mode blocks the read', async () => {
    const { recordPath } = fixture();
    const runtime = installed(next.version).value;
    const readAttempt = () => readRelayUpgradeAttempt(root, proof(old), runtime);
    expect(await writeFileAtomicExclusive(recordPath, recordText('reserved'), { exactMode: 0o600 }, () => true)).toBe(true);
    expect(readAttempt()).toBe('reserved');

    chmodSync(recordPath, 0o644);

    expect(readAttempt()).toBe('failed');
    expect(relayRestartDecision(proof(old), binPath, runtime, readAttempt())).toBe('hint');
  });

  it('keeps the reservation active through CLI startup, identify checks, wait and verification', () => {
    const { recordPath } = fixture();
    // Allow 7 s for Node startup and 2 s for relay health checks, in addition to the 39 s budget.
    writeFileSync(recordPath, recordText('reserved', Date.now() - 48_000), { mode: 0o600 });
    expect(readRelayUpgradeAttempt(root, proof(old), installed(next.version).value)).toBe('reserved');
  });

  it.each(['bad mode', 'bad JSON'] as const)('retires a record with %s so a later upgrade can start', async kind => {
    const { deps, run, record, recordPath } = fixture();
    const later = { ...next, version: '0.17.0' };
    deps.resolveBin.mockResolvedValue(installed(later.version));
    deps.identify.mockResolvedValue(proof(later));
    const restart = fakeRestart(response(later));
    vi.mocked(childProcess.spawn).mockImplementation(() => { queueMicrotask(restart.close); return restart.child; });
    writeFileSync(recordPath, kind === 'bad JSON' ? 'invalid' : recordText('failed'), { mode: kind === 'bad mode' ? 0o644 : 0o600 });
    expect(await run()).toBe('done');
    expect(record()).toMatchObject({ state: 'done', pair: { installed: later.version } });
  });

  it('does not retire a different rejected file at the same path', async () => {
    const { deps, run, recordPath } = fixture();
    const replacement = join(root, 'replacement');
    writeFileSync(recordPath, 'original', { mode: 0o644 });
    writeFileSync(replacement, 'replacement', { mode: 0o644 });
    deps.takeSpawnLock.mockImplementation((handle, work) => {
      renameSync(replacement, recordPath);
      return withProxySpawnLock(handle, work);
    });
    expect(await run()).toBe('hint');
    expect(readFileSync(recordPath, 'utf8')).toBe('replacement');
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it.each(['verified', 'wrong nonce', 'wrong PID record', 'PID record changes'] as const)(
    'clears a failed notice only after owned recovery (%s)', async recovery => {
      const { deps, run, record, recordPath, pidPath } = fixture();
      deps.identify.mockReset().mockResolvedValue(proof(next));
      deps.proveOwner.mockResolvedValue({ ok: true, value: { kind: 'bound', ...next,
        nonce: recovery === 'wrong nonce' ? old.nonce : next.nonce } });
      writeFileSync(pidPath, String(recovery === 'wrong PID record' ? old.pid : next.pid));
      writeFileSync(recordPath, recordText('failed'), { mode: 0o600 });
      if (recovery === 'PID record changes') {
        deps.proveOwner.mockImplementation(async () => {
          writeFileSync(pidPath, String(old.pid));
          return { ok: true, value: { kind: 'bound', ...next } };
        });
      }
      const runtime = installed(next.version).value;
      const notice = () => relayRestartDecision(proof(next), binPath, runtime, readRelayUpgradeAttempt(root, proof(next), runtime));
      expect(notice()).toBe('hint');
      expect(await run()).toBe(recovery === 'verified' ? 'none' : 'hint');
      expect(notice()).toBe(recovery === 'verified' ? 'none' : 'hint');
      expect(record()).toEqual(recovery === 'verified' ? undefined : expect.objectContaining({ state: 'failed' }));
      expect(childProcess.spawn).not.toHaveBeenCalled();
    },
  );

  it('retires the failed record after enable proves the PID of its own launch', async () => {
    const { deps, record, recordPath, pidPath } = fixture();
    writeFileSync(pidPath, String(next.pid));
    writeFileSync(recordPath, recordText('failed'), { mode: 0o600 });
    deps.proveOwner.mockResolvedValue({ ok: true, value: { kind: 'bound', ...next } });
    const result = await withProxyUpdateLock(root, { wait: 'none' }, handle =>
      retireRelayUpgradeAfterEnableLocked(handle, port, next.version, next.pid, deps));
    expect(result.ok).toBe(true);
    expect(record()).toBeUndefined();
  });

  it.each(['update', 'spawn'] as const)('does not reserve when the %s lock is busy', async lock => {
    const { deps, run, runLocked } = fixture();
    const result = await withProxyUpdateLock(root, { wait: 'none' }, handle => lock === 'update'
      ? run() : withProxySpawnLock(handle, () => runLocked(handle)));
    expect(result).toEqual({ ok: true, value: lock === 'update' ? 'busy' : { ok: true, value: 'hint' } });
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it.each(['enabled state', 'port', 'binPath', 'configPath', 'installed version', 'installed path', 'pid', 'nonce', 'running version', 'capability'] as const)(
    'stops before restart when the locked check finds a different %s', async change => {
      const { deps, run, state } = fixture();
      const changes = {
        'enabled state': { enabled: false }, port: { port: port + 1 }, binPath: { binPath: '/other' }, configPath: { configPath: '/other' },
      } as const;
      if (change === 'enabled state' || change === 'port' || change === 'binPath' || change === 'configPath') {
        deps.readState.mockResolvedValueOnce({ ok: true, value: state }).mockResolvedValue({ ok: true, value: { ...state, ...changes[change] } });
      }
      if (change === 'installed version') deps.resolveBin.mockResolvedValueOnce(installed(next.version)).mockResolvedValue(installed('0.17.0'));
      if (change === 'installed path') deps.resolveBin.mockResolvedValueOnce(installed(next.version)).mockResolvedValue({
        ok: true, value: { ...installed(next.version).value, binPath: '/other' },
      });
      const owner = { kind: 'bound', ...old } as const;
      if (change === 'pid') deps.proveOwner.mockResolvedValue({ ok: true, value: { ...owner, pid: next.pid } });
      if (change === 'nonce') deps.proveOwner.mockResolvedValue({ ok: true, value: { ...owner, nonce: next.nonce } });
      if (change === 'running version') deps.proveOwner.mockResolvedValue({ ok: true, value: { ...owner, version: next.version } });
      if (change === 'capability') deps.proveOwner.mockResolvedValue({ ok: true, value: { kind: 'port-owner', pid: old.pid } });
      expect(await run()).toBe('hint');
      expect(deps.takeSpawnLock).toHaveBeenCalledOnce();
      expect(childProcess.spawn).not.toHaveBeenCalled();
      expect(deps.writeFile).not.toHaveBeenCalled();
    });

  /** A private relay package. Its real modules decide the config check. */
  function relayPackage(): { dist: string; bin: string } {
    const dist = join(root, 'node_modules', 'subswitch', 'dist');
    mkdirSync(dist, { recursive: true, mode: 0o700 });
    writeFileSync(join(dist, '..', 'package.json'), '{"type":"module"}');
    const bin = join(dist, 'cli.js');
    writeFileSync(bin, '');
    // Check the private fixture files even if the system temp folder is shared.
    const checkTrustedPath = ownFile.checkTrustedPath;
    vi.spyOn(ownFile, 'checkTrustedPath').mockImplementation((path, dirs, options) => {
      const local = path.startsWith(root + sep) && dirs !== null ? [...dirs].filter(dir => dir === root || dir.startsWith(root + sep)) : dirs;
      return checkTrustedPath(path, local, options);
    });
    return { dist, bin };
  }

  it.each(['permitted', 'refused', 'no source module', 'no loader'] as const)(
    'uses the installed loader to decide a handover: %s', async scenario => {
      const { dist, bin } = relayPackage();
      const { deps, run, state, configPath, pidPath, record } = fixture(port, bin);
      const sourceModule = scenario === 'permitted' || scenario === 'refused';
      writeFileSync(configPath, JSON.stringify({ port, ...(sourceModule ? { providers: { devin: {} } } : {}) }));
      if (scenario !== 'no loader') {
        writeFileSync(join(dist, 'config.js'), `export function loadConfig(options) {
          const config = JSON.parse(options.readFile(options.configPath));
          if (config.providers?.devin && options.checkDevinSource?.(options.configPath) !== true) {
            return { ok: false, error: { reason: 'schema', message: 'private refusal detail' } };
          }
          if (!config.providers && Object.hasOwn(options, 'checkDevinSource')) throw new Error('Unexpected option');
          return { ok: true, value: { config } };
        }`);
      }
      if (sourceModule) {
        const allowedPath = scenario === 'permitted' ? configPath : join(root, 'user', 'proxy-routing.json');
        writeFileSync(join(dist, 'devin-config-source.js'),
          `export const checkDevinConfigSource = source => source === ${JSON.stringify(allowedPath)};`);
      }
      deps.validConfig.mockImplementation(realDeps.validConfig);

      const canStart = scenario === 'permitted' || scenario === 'no source module';
      expect(await run()).toBe(canStart ? 'done' : 'hint');
      expect(childProcess.spawn).toHaveBeenCalledTimes(canStart ? 1 : 0);
      const runtime = { binPath: bin, version: next.version };
      const status = recordedRelayUpgrade(root, proof(old));
      const notice = describeRelayUpgrade(root, proof(old), state, runtime);
      if (scenario === 'refused') {
        expect(record()).toMatchObject({ state: 'failed', reason: 'config-invalid' });
        expect(status).toEqual({ kind: 'failed', reason: 'config-invalid' });
        expect(notice.notice).toBe('The relay update failed: the relay config is not valid. Run devflow proxy --status.');
        expect(readFileSync(pidPath, 'utf8')).toBe(String(old.pid));
      } else if (scenario === 'no loader') {
        expect(record()).toMatchObject({ state: 'failed', reason: 'config-unchecked' });
        expect(status).toEqual({ kind: 'failed', reason: 'config-unchecked' });
        expect(notice.notice).toBe('The relay update failed: Devflow cannot check the relay config. Run devflow proxy --status.');
        expect(readFileSync(pidPath, 'utf8')).toBe(String(old.pid));
      }
    },
  );

  /** The loader accepts each config. Only the start check of the relay can refuse one. */
  function startCheckFixture(server: string | undefined) {
    const { dist, bin } = relayPackage();
    writeFileSync(join(dist, 'config.js'),
      'export const loadConfig = options => ({ ok: true, value: { config: JSON.parse(options.readFile()) } });');
    writeFileSync(join(dist, 'logger.js'), 'export const noopLogger = { log: () => undefined };');
    if (server !== undefined) writeFileSync(join(dist, 'server.js'), server);
    const base = fixture(port, bin);
    base.deps.validConfig.mockImplementation(realDeps.validConfig);
    return { ...base, bin, dist };
  }
  const startCheck = `export function vetConfig(config, logger) {
    logger.log('error', 'private refusal detail');
    return config.bad ? { ok: false, error: 'private refusal detail', reason: 'schema' } : { ok: true, value: {} };
  }`;

  it('saves a refusal of the relay start check, then hands over after the config is corrected', async () => {
    const { deps, run, state, configPath, pidPath, recordPath, record, bin } = startCheckFixture(startCheck);
    deps.identify.mockResolvedValueOnce(proof(old));
    writeFileSync(configPath, JSON.stringify({ port, bad: true }));
    expect(await run()).toBe('hint');
    expect(record()).toMatchObject({ state: 'failed', reason: 'config-invalid' });
    expect(readFileSync(recordPath, 'utf8')).not.toContain('private refusal detail');
    expect(recordedRelayUpgrade(root, proof(old))).toEqual({ kind: 'failed', reason: 'config-invalid' });
    expect(describeRelayUpgrade(root, proof(old), state, { binPath: bin, version: next.version }).notice)
      .toBe('The relay update failed: the relay config is not valid. Run devflow proxy --status.');
    expect(childProcess.spawn).not.toHaveBeenCalled();
    expect(readFileSync(pidPath, 'utf8')).toBe(String(old.pid));

    writeFileSync(configPath, JSON.stringify({ port }));
    expect(await run()).toBe('done');
    expect(childProcess.spawn).toHaveBeenCalledOnce();
    expect(record()).toMatchObject({ state: 'done' });
  });

  it.each([
    ['has no start check module', undefined, true],
    ['exports no start check', 'export const other = 1;', true],
    ['throws in its start check', "export function vetConfig() { throw new Error('private'); }", 'unavailable'],
    ['gives an unknown reply', 'export const vetConfig = () => undefined;', 'unavailable'],
  ] as const)('gives the loader result or no result when the relay %s', async (_name, server, expected) => {
    const { bin, configPath } = startCheckFixture(server);
    expect(await realDeps.validConfig({ port, binPath: bin, configPath, version: next.version }, readFileSync(configPath))).toBe(expected);
  });

  it.each(['config.js', 'devin-config-source.js', 'server.js', 'logger.js'])('does not load %s if another user can write it', async file => {
    const { bin, configPath, dist } = startCheckFixture(startCheck);
    writeFileSync(join(dist, 'devin-config-source.js'), 'export const checkDevinConfigSource = () => true;');
    const check = () => realDeps.validConfig({ port, binPath: bin, configPath, version: next.version }, readFileSync(configPath));
    chmodSync(join(dist, file), 0o664);
    expect(await check()).toBe('unavailable');
    chmodSync(join(dist, file), 0o600);
    expect(await check()).toBe(true);
  });

  it('tries the handover again after the routing config is corrected', async () => {
    const { deps, run, configPath, record } = fixture();
    deps.validConfig.mockImplementation(async (_target, bytes) => bytes.toString() !== '{');
    deps.identify.mockResolvedValueOnce(proof(old));
    writeFileSync(configPath, '{');
    expect(await run()).toBe('hint');
    expect(record()).toMatchObject({ state: 'failed', reason: 'config-invalid' });
    expect(childProcess.spawn).not.toHaveBeenCalled();
    writeFileSync(configPath, JSON.stringify({ port }));
    expect(await run()).toBe('done');
    expect(deps.validConfig).toHaveBeenCalledTimes(2);
    expect(childProcess.spawn).toHaveBeenCalledOnce();
    expect(record()).toMatchObject({ state: 'done' });
    expect(record()).not.toHaveProperty('reason');
  });

  it('checks a refused config one time for each refresh and keeps the first record', async () => {
    const { deps, run, recordPath } = fixture();
    deps.identify.mockReset().mockResolvedValue(proof(old));
    deps.validConfig.mockResolvedValue(false);
    expect(await run()).toBe('hint');
    const first = readFileSync(recordPath);
    expect(await run()).toBe('hint');
    expect(deps.validConfig).toHaveBeenCalledTimes(2);
    expect(deps.writeFile).toHaveBeenCalledOnce();
    expect(readFileSync(recordPath)).toEqual(first);
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it.each(['unavailable check', 'missing file', 'linked file'] as const)(
    'records an unchecked config and retries the same pair after a valid check: %s', async scenario => {
      const { deps, run, configPath, record, recordPath } = fixture();
      deps.identify.mockResolvedValueOnce(proof(old)).mockResolvedValueOnce(proof(old));
      if (scenario === 'unavailable check') deps.validConfig.mockResolvedValue('unavailable');
      else {
        unlinkSync(configPath);
        if (scenario === 'linked file') symlinkSync(join(root, 'absent'), configPath);
      }
      expect(await run()).toBe('hint');
      expect(record()).toMatchObject({ state: 'failed', reason: 'config-unchecked' });
      const first = readFileSync(recordPath);
      expect(await run()).toBe('hint');
      expect(readFileSync(recordPath)).toEqual(first);
      expect(childProcess.spawn).not.toHaveBeenCalled();

      if (scenario === 'linked file') unlinkSync(configPath);
      writeFileSync(configPath, JSON.stringify({ port }), { mode: 0o600 });
      deps.validConfig.mockResolvedValue(true);
      expect(await run()).toBe('done');
      expect(record()).toMatchObject({ state: 'done' });
    },
  );

  it('records an unavailable handover check in place of a prior refusal', async () => {
    const { deps, run, record } = fixture();
    deps.identify.mockResolvedValueOnce(proof(old));
    deps.validConfig.mockResolvedValueOnce(false).mockResolvedValue('unavailable');
    expect(await run()).toBe('hint');
    expect(record()).toMatchObject({ state: 'failed', reason: 'config-invalid' });
    expect(await run()).toBe('hint');
    expect(record()).toMatchObject({ state: 'failed', reason: 'config-unchecked' });
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it.each([false, 'unavailable'] as const)('does not record a stale config check with result %s', async answer => {
    const { deps, run, configPath, record, recordPath } = fixture();
    const other = recordText('reserved');
    deps.validConfig.mockImplementation(async () => {
      writeFileSync(configPath, JSON.stringify({ port, logLevel: 'debug' }));
      return answer;
    });
    expect(await run()).toBe('hint');
    expect(record()).toBeUndefined();

    deps.identify.mockResolvedValueOnce(proof(old));
    deps.validConfig.mockImplementation(async () => {
      writeFileSync(recordPath, other, { mode: 0o600 });
      return answer;
    });
    expect(await run()).toBe('hint');
    expect(readFileSync(recordPath, 'utf8')).toBe(other);
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it('does not record an unavailable check if the config changes before the record write', async () => {
    const { deps, run, configPath, record } = fixture();
    deps.validConfig.mockResolvedValue('unavailable');
    deps.writeFile.mockImplementationOnce((path, text, mode, guard) => {
      writeFileSync(configPath, JSON.stringify({ port, logLevel: 'debug' }));
      return writeFileAtomicExclusive(path, text, mode, guard);
    });
    expect(await run()).toBe('hint');
    expect(record()).toBeUndefined();
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it('does not reserve or restart while a routing check holds its marker', async () => {
    const { deps, run, record } = fixture();
    deps.doctorFree.mockReturnValue(false);
    expect(await run()).toBe('hint');
    expect(record()).toBeUndefined();
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it('leaves a record that appears before the locked recheck alone', async () => {
    const { deps, run, recordPath } = fixture();
    const replacement = recordText('failed', Date.now(), '0.17.0');
    deps.takeSpawnLock.mockImplementation((handle, work) => {
      writeFileSync(recordPath, replacement, { mode: 0o600 });
      return withProxySpawnLock(handle, work);
    });
    expect(await run()).toBe('hint');
    expect(readFileSync(recordPath, 'utf8')).toBe(replacement);
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it('clears an abandoned spawn lock when no restart is due', async () => {
    const { deps, run, record } = fixture();
    const lock = join(root, PROXY_SPAWN_LOCK_NAME);
    mkdirSync(lock, { mode: 0o700 });
    writeFileSync(join(lock, 'holder'), `${old.pid} ${old.nonce}`, { mode: 0o600 });
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      assert(pid === old.pid && signal === 0, 'Expected a liveness check only');
      throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    });
    deps.abandonedSpawnLock.mockImplementation(dir => peekProxySpawnLock(dir) === 'abandoned');
    deps.identify.mockReset().mockResolvedValue(proof(next));

    expect(await run()).toBe('none');
    expect(existsSync(lock)).toBe(false);
    expect(record()).toBeUndefined();
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it('does not reserve a handover if the PID record changes during proof', async () => {
    const { deps, run, record, pidPath } = fixture();
    deps.proveOwner.mockImplementation(async () => {
      writeFileSync(pidPath, String(next.pid));
      return { ok: true, value: { kind: 'bound', ...old } };
    });
    expect(await run()).toBe('hint');
    expect(record()).toBeUndefined();
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it('fails without a restart if the PID record changes after reservation', async () => {
    const { deps, run, record, pidPath } = fixture();
    deps.writeFile.mockImplementationOnce(async (path, text, mode, guard) => {
      const saved = await writeFileAtomicExclusive(path, text, mode, guard);
      writeFileSync(pidPath, String(next.pid));
      return saved;
    });
    expect(await run()).toBe('failed');
    expect(record()).toMatchObject({ state: 'failed' });
    expect(readFileSync(pidPath, 'utf8')).toBe(String(next.pid));
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it('fails without a restart if it reads back a different reservation', async () => {
    const { deps, run, recordPath } = fixture();
    const replacement = recordText('reserved', 0);
    deps.writeFile.mockImplementationOnce((path, _text, mode, guard) =>
      writeFileAtomicExclusive(path, replacement, mode, guard));
    expect(await run()).toBe('failed');
    expect(readFileSync(recordPath, 'utf8')).toBe(replacement);
    expect(childProcess.spawn).not.toHaveBeenCalled();
  });

  it.each(['before locked recheck', 'during ownership proof'] as const)('stops before restart if the routing file changes %s', async when => {
    const { deps, run, configPath } = fixture();
    const change = () => writeFileSync(configPath, JSON.stringify({ port, logLevel: 'debug' }));
    if (when === 'before locked recheck') {
      deps.takeSpawnLock.mockImplementation((handle, work) => { change(); return withProxySpawnLock(handle, work); });
    } else {
      deps.proveOwner.mockImplementation(async () => { change(); return { ok: true, value: { kind: 'bound', ...old } }; });
    }
    expect(await run()).toBe('hint');
    expect(childProcess.spawn).not.toHaveBeenCalled();
    expect(deps.writeFile).not.toHaveBeenCalled();
  });

  it('proves PID and nonce under both locks before it reserves and restarts', async () => {
    const { deps, run, pidPath } = fixture();
    const held = () => ['.proxy-update.lock', '.proxy-spawn.lock'].every(name => existsSync(join(root, name, 'holder')));
    let proofHeld = false;
    deps.proveOwner.mockImplementation(async () => {
      proofHeld = held();
      return { ok: true, value: { kind: 'bound', ...old } };
    });
    expect(await run()).toBe('done');
    expect(deps.proveOwner).toHaveBeenCalledExactlyOnceWith(pidPath, port);
    expect(proofHeld).toBe(true);
    expect(deps.proveOwner).toHaveBeenCalledBefore(deps.writeFile);
    expect(deps.writeFile).toHaveBeenCalledBefore(childProcess.spawn);
  });

  it('waits for a slow restart without a signal, then bounds verification', async () => {
    const { deps, record, run, statePath } = fixture();
    const saved = readFileSync(statePath);
    const restart = fakeRestart(response());
    const started = Promise.withResolvers<void>();
    const spawn = vi.mocked(childProcess.spawn).mockImplementation(() => { started.resolve(); return restart.child; });
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    deps.identify.mockImplementation(async (_port, remaining) => {
      if (remaining !== undefined) await deps.sleep(remaining);
      return proof(old);
    });
    const result = run();
    await Promise.race([started.promise, result]);
    await deps.sleep(60_000);
    expect(record()).toMatchObject({ state: 'reserved' });
    expect(deps.identify).toHaveBeenCalledExactlyOnceWith(port);
    restart.close();
    expect(await result).toBe('failed');
    expect(deps.identify).toHaveBeenLastCalledWith(port, RELAY_UPGRADE_DEADLINE_MS);
    expect(record()).toMatchObject({ state: 'failed' });
    expect(kill).not.toHaveBeenCalled();
    expect(restart.signal).not.toHaveBeenCalled();
    expect(spawn.mock.calls[0]?.[2]).not.toHaveProperty('timeout');
    expect(spawn.mock.calls[0]?.[2]).not.toHaveProperty('killSignal');
    expect(readFileSync(statePath)).toEqual(saved);
    expect(await readProxyState(root)).toMatchObject({ ok: true, value: { enabled: true } });
  });

  it.each(['old version', 'old pid'] as const)('fails a replacement with the %s until a new version is installed', async mismatch => {
    const { deps, record, run, statePath } = fixture();
    const saved = readFileSync(statePath);
    deps.identify.mockResolvedValue(proof(mismatch === 'old version' ? { ...next, version: old.version } : { ...next, pid: old.pid }));
    expect(await run()).toBe('failed');
    expect(record()).toMatchObject({ state: 'failed' });
    expect(readFileSync(statePath)).toEqual(saved);
    expect(await readProxyState(root)).toMatchObject({ ok: true, value: { enabled: true } });
    deps.identify.mockResolvedValue(proof(old));
    expect(await run()).toBe('hint');
    expect(childProcess.spawn).toHaveBeenCalledOnce();
    deps.resolveBin.mockResolvedValue(installed('0.17.0'));
    deps.identify.mockResolvedValue(proof({ ...old, version: '0.17.0' }));
    expect(await run()).toBe('none');
    expect(record()).toBeUndefined();
    expect(childProcess.spawn).toHaveBeenCalledOnce();
  });

  it.each(['write refused', 'record names old pid'] as const)('fails and gives the hint if PID publication fails (%s)', async cause => {
    const { deps, record, run, pidPath } = fixture();
    const write = deps.writeFile.getMockImplementation();
    if (write === undefined) throw new Error('No fixture writer');
    deps.writeFile.mockImplementation((path, text, mode, guard) => {
      if (path !== pidPath) return write(path, text, mode, guard);
      return cause === 'write refused' ? Promise.resolve(false) : write(path, String(old.pid), mode, guard);
    });
    expect(await run()).toBe('failed');
    expect(record()).toMatchObject({ state: 'failed' });
    const runtime = installed(next.version).value;
    expect(relayRestartDecision(proof(next), binPath, runtime, readRelayUpgradeAttempt(root, proof(next), runtime))).toBe('hint');
  });

  it('publishes the replacement PID so disable proves it against the listener', async () => {
    const server = createServer((_req, res) => res.end(JSON.stringify({ name: 'subswitch', ...next })));
    try {
      await once(server.listen(0, '127.0.0.1'), 'listening');
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('No stub listener port');
      const { run, pidPath, configPath } = fixture(address.port);
      expect(await run()).toBe('done');
      expect(readFileSync(pidPath, 'utf8')).toBe(`${next.pid}\n${JSON.stringify(configPath)}\n`);
      let stopped = false;
      const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
        if (pid !== next.pid) throw new Error('Unexpected PID');
        if (signal === 'SIGTERM') stopped = true;
        else if (stopped) throw new Error('Relay exited');
        return true;
      });
      const listenerPid = vi.fn(async () => next.pid);
      expect(await proxy.terminateRelay(pidPath, join(root, '.proxy-spawn.lock'), address.port, {
        resolveListeningPid: listenerPid,
      })).toBe('killed');
      expect(listenerPid).toHaveBeenCalledExactlyOnceWith(address.port);
      expect(kill.mock.calls).toEqual([[next.pid, 0], [next.pid, 'SIGTERM'], [next.pid, 0]]);
      expect(existsSync(pidPath)).toBe(false);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
