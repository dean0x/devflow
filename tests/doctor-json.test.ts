import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { scrubChildEnv } from '../src/core/proxy-log.js';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';

import * as doctor from '../src/core/doctor-json.js';
const binPath = fileURLToPath(new URL('./fixtures/stub-relay-doctor.cjs', import.meta.url));
const good = { schema: 1, version: '0.14.0', checkedAt: '2026-12-05T10:00:00.000Z', providers: [] };
const signedIn = { id: 'codex', state: 'signed_in', expiresAt: null, renewable: true };
const badRow = { state: 'unknown', expiresAt: null, renewable: false, valid: false };

function parse(input: unknown, exit: number | null = 0) {
  return doctor.parseDoctorJson(Buffer.from(JSON.stringify(input)), exit);
}

describe('relay version comparison', () => {
  it.each([
    ['0.14.9', '0.15.0', -1],
    ['0.100.0', '0.15.9', 1],
    ['1.0.0', '0.9999.9999', 1],
    ['0.14.0', '0.14.0', 0],
  ] as const)('orders %s and %s by numeric component', (left, right, expected) => {
    const order = doctor.compareRelayVersions(left, right);
    expect(order === null ? null : Math.sign(order)).toBe(expected);
  });

  it.each(['0.14.0-rc.1', '0.014.0', '0.14.0\n', '10000.0.0', null])('refuses %s on either side', invalid => {
    expect(doctor.compareRelayVersions(invalid, '0.14.0')).toBeNull();
    expect(doctor.compareRelayVersions('0.14.0', invalid)).toBeNull();
  });
});

describe('doctor response', () => {
  it.each([
    [{ ...good, schema: '1' }, 0], [{ ...good, schema: 2 }, 0], [[], 0],
    [{ ...good, providers: Array(17).fill(null) }, 0], [{ ...good, providers: {} }, 0],
    [good, 1], [good, null], [{ ...good, text: 'x'.repeat(16 * 1024) }, 0],
  ])('refuses an invalid envelope or exit %#', (input, exit) => {
    expect(parse(input, exit)?.ok).toBe(false);
  });

  it('refuses more than one JSON object', () => {
    expect(doctor.parseDoctorJson(Buffer.from('{} {}'), 0)).toEqual({ ok: false, error: 'invalid-json' });
  });

  it.each([undefined, 14, '0.12.99', '0.13.0', '0.13.1', '0.14.0-rc.1', '01.14.0', '0.14.0\n', '10000.0.0'])('keeps %s as an unproved version', version => {
    expect(parse({ ...good, version })).toMatchObject({ ok: true, value: { versionOk: false } });
  });

  it.each(['0.14.0', '0.14.1', '1.0.0', '9999.0.0'])('accepts version %s', version => {
    expect(parse({ ...good, version })).toMatchObject({ ok: true, value: { versionOk: true } });
  });

  it.each([
    [], [{ ...signedIn, id: 'toString' }], [signedIn, signedIn],
    [{ ...signedIn, state: 'invalid' }], [{ ...signedIn, renewable: 'true' }],
    [{ ...signedIn, expiresAt: '2026-02-30T10:00:00.000Z' }],
    [{ ...signedIn, expiresAt: '2026-12-05T10:00:00Z' }],
  ].map(providers => ({ providers })))('retains the bad-row mark: $providers', ({ providers }) => {
    expect(parse({ ...good, providers })).toMatchObject({ ok: true, value: { providers: { codex: badRow } } });
  });

  it('keeps valid unknown evidence and drops the raw fields', () => {
    expect(parse({ ...good, providers: [{ ...signedIn, state: 'unknown', enabled: false, extra: 'never copy' }] }))
      .toMatchObject({ ok: true, value: { providers: { codex: { ...badRow, valid: true, renewable: true } } } });
    expect(parse({ ...good, providers: [signedIn] })).toMatchObject({ ok: true, value: { providers: { codex: {
      valid: true, state: 'signed_in', expiresAt: null, renewable: true,
    } } } });
  });
});

describe('program proof', () => {
  const report = (...rows: readonly Record<string, unknown>[]) => {
    const parsed = parse({ ...good, providers: rows });
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.value.providers;
  };
  const relayRow = (id: string, state: string, program?: unknown) =>
    ({ id, state, expiresAt: null, renewable: false, ...(program === undefined ? {} : { program }) });

  it.each([
    ['agy', 'not_checked', 'found', 'installed'],
    ['agy', 'signed_in', 'found', 'installed'],
    ['agy', 'not_checked', 'not_found', 'not_checked'],
    ['agy', 'signed_in', 'unknown', 'not_checked'],
    ['agy', 'signed_out', null, 'not_checked'],
    ['devin', 'signed_in', 'found', 'signed_in'],
    ['devin', 'signed_in', 'not_found', 'not_checked'],
    ['devin', 'signed_in', 'unknown', 'not_checked'],
    ['devin', 'signed_in', null, 'not_checked'],
    ['devin', 'signed_out', 'found', 'signed_out'],
    ['devin', 'not_checked', 'found', 'not_checked'],
    ['zai', 'signed_in', undefined, 'signed_in'],
    ['zai', 'signed_out', undefined, 'signed_out'],
  ] as const)('reads %s with state %s and program %s as %s', (id, state, program, expected) => {
    expect(report(relayRow(id, state, program))[id]).toMatchObject({ valid: true, state: expected });
  });

  it.each([undefined, null, 'unknown', 'FOUND', 'found\n', true, 1, ['found'], { found: true }])(
    'proves neither Antigravity nor Devin with program %j and keeps the other rows', program => {
      const providers = report(relayRow('agy', 'not_checked', program), relayRow('devin', 'signed_in', program), signedIn);
      expect(providers.agy).toMatchObject({ valid: true, state: 'not_checked' });
      expect(providers.devin).toMatchObject({ valid: true, state: 'not_checked' });
      expect(providers.codex).toMatchObject({ valid: true, state: 'signed_in' });
    });

  it.each(['codex', 'agy', 'devin', 'zai'] as const)('refuses a %s row that claims the installed state', id => {
    expect(report(relayRow(id, 'installed', 'found'))[id]).toEqual(badRow);
  });
});

describe('doctor admission and child collection', () => {
  let devflowDir: string;
  let marker: string;
  let configPath: string;
  let release: string;
  const writeLog = vi.fn();
  const launch = vi.fn(spawn);
  const now = vi.fn(() => 0);
  const pollDelay = 10;
  let child: ReturnType<typeof spawn> | undefined;

  beforeEach(() => {
    devflowDir = fs.mkdtempSync(join(tmpdir(), 'doctor-json-'));
    vi.stubEnv('HOME', devflowDir);
    marker = join(devflowDir, '.proxy-doctor.json');
    configPath = join(devflowDir, 'config.json');
    release = join(devflowDir, 'release');
    fs.writeFileSync(configPath, '{}');
    writeLog.mockClear();
    launch.mockClear();
    now.mockReset().mockReturnValue(0);
  });

  afterEach(() => {
    child?.kill();
    child = undefined;
    fs.rmSync(devflowDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  function run(deps: Parameters<typeof doctor['runDoctorJson']>[2] = {}) {
    return withProxyUpdateLock(devflowDir, { wait: 'none' }, handle =>
      doctor.runDoctorJson(handle, { binPath, configPath, devflowDir }, { spawn: launch, writeLog, ...deps }));
  }

  function mark(phase: 'reserved' | 'running', pid: number, at = 0) {
    fs.writeFileSync(marker, JSON.stringify({ v: 1, token: 'a'.repeat(32), phase, ownerPid: pid,
      childPid: phase === 'running' ? pid : null, at }), { mode: 0o600 });
  }

  it('starts in the devflow folder with the exact argv and environment, without a cache folder', async () => {
    vi.stubEnv('NODE_OPTIONS', '--invalid-test-option');
    vi.stubEnv('DEVFLOW_DOCTOR_TEST', 'inert');
    fs.writeFileSync(configPath, JSON.stringify({ mode: 'inspect' }));
    const result = await run();
    expect(result).toMatchObject({ ok: true, value: { ok: true, value: { versionOk: true } } });
    expect(launch.mock.calls[0]?.slice(0, 2)).toEqual([process.execPath, [binPath, 'doctor', '--json']]);
    const env = launch.mock.calls[0]?.[2]?.env;
    const expected = { ...scrubChildEnv(), SUBSWITCH_CONFIG: configPath };
    const digest = (value: NodeJS.ProcessEnv) => createHash('sha256').update(JSON.stringify(Object.entries(value).sort())).digest('hex');
    expect(digest(env ?? {})).toBe(digest(expected));
    expect(JSON.parse(String(writeLog.mock.calls[0]?.[0]))).toEqual({
      argv: ['doctor', '--json'], envHash: digest(expected), cwd: fs.realpathSync(devflowDir),
    });
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.existsSync(join(devflowDir, 'cache'))).toBe(false);
  });

  it('collects a view-only result without a marker or a log', async () => {
    fs.writeFileSync(configPath, JSON.stringify({ mode: 'inspect' }));
    const markerPath = join(devflowDir, doctor.DOCTOR_MARKER_NAME);

    const pending = doctor.readDoctorView({ binPath, configPath, devflowDir });
    const during = fs.existsSync(markerPath);
    const result = await pending;

    expect(result).toMatchObject({ ok: true, value: { versionOk: true } });
    expect({ during, after: fs.existsSync(markerPath), log: fs.existsSync(join(devflowDir, 'logs', 'proxy.log')) })
      .toEqual({ during: false, after: false, log: false });
  });

  it('drains beyond the stdout cap and only logs capped plain stderr', async () => {
    fs.writeFileSync(configPath, JSON.stringify({ mode: 'overflow' }));
    expect(await run()).toEqual({ ok: true, value: { ok: false, error: 'overflow' } });
    expect(writeLog).toHaveBeenCalledOnce();
    const logged = String(writeLog.mock.calls[0]?.[0]);
    expect(logged.startsWith('first[31m')).toBe(true);
    expect(logged).not.toContain('\u001b');
    expect(logged).not.toContain('last');
    expect(Buffer.byteLength(logged)).toBeLessThanOrEqual(2048);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it.each(['live', 'EPERM', 'malformed', 'link'])('admits no doctor for a %s marker', async kind => {
    if (kind === 'malformed') fs.writeFileSync(marker, '{', { mode: 0o600 });
    else if (kind === 'link') fs.symlinkSync(configPath, marker);
    else mark('running', process.pid);
    const probePid = () => { throw Object.assign(new Error(), { code: 'EPERM' }); };
    expect(await run(kind === 'EPERM' ? { probePid } : {})).toEqual({ ok: true, value: { ok: false, error: 'busy' } });
    expect(doctor.peekDoctorMarker(devflowDir)).toBe('busy');
    expect(launch).not.toHaveBeenCalled();
  });

  it('keeps a live reservation busy', async () => {
    mark('reserved', process.pid);
    expect(doctor.peekDoctorMarker(devflowDir)).toBe('busy');
    expect(await run()).toEqual({ ok: true, value: { ok: false, error: 'busy' } });
    expect(launch).not.toHaveBeenCalled();
  });

  it('publishes the child PID before the event loop resumes after spawn', async () => {
    const seen = Promise.withResolvers<string>();
    const result = run({ spawn: (...args) => {
      const launched = launch(...args);
      void Promise.resolve().then(() => fs.readFileSync(marker, 'utf8')).then(seen.resolve, seen.reject);
      return launched;
    } });
    const [runResult, record] = await Promise.all([result, seen.promise]);
    expect(runResult).toMatchObject({ ok: true, value: { ok: true } });
    expect(JSON.parse(record)).toMatchObject({ phase: 'running', childPid: launch.mock.results[0]?.value.pid });
  });

  it('holds an uncertain handoff even after ten minutes and after the child exits', async () => {
    execFileSync('mkfifo', [release]);
    fs.writeFileSync(configPath, JSON.stringify({ mode: 'wait', release }));
    child = spawn(process.execPath, [binPath, 'doctor', '--json'], {
      env: { SUBSWITCH_CONFIG: configPath }, stdio: 'ignore', cwd: devflowDir,
    });
    const closed = new Promise(resolve => child?.once('close', resolve));
    mark('reserved', 987654321, Date.now() - 11 * 60_000);
    const record = fs.readFileSync(marker, 'utf8');
    const stateWhileLive = doctor.peekDoctorMarker(devflowDir);
    const resultWhileLive = await run();
    const childWasLive = child.exitCode === null;
    await fs.promises.writeFile(release, 'done');
    await closed;

    expect(stateWhileLive).toBe('unknown');
    expect(resultWhileLive).toEqual({ ok: true, value: { ok: false, error: 'unknown' } });
    expect(childWasLive).toBe(true);
    expect(doctor.peekDoctorMarker(devflowDir)).toBe('unknown');
    expect(await run()).toEqual({ ok: true, value: { ok: false, error: 'unknown' } });
    expect(launch).not.toHaveBeenCalled();
    expect(fs.readFileSync(marker, 'utf8')).toBe(record);
  });

  it('admits exactly one concurrent caller after proof that the old child is dead', async () => {
    mark('running', 987654321);
    expect(doctor.peekDoctorMarker(devflowDir)).toBe('free');
    const first = run();
    const second = run();
    expect(await second).toEqual({ ok: false, error: 'busy' });
    expect(await first).toMatchObject({ ok: true, value: { ok: true } });
    expect(launch).toHaveBeenCalledOnce();
  });

  it('retains the child marker at the poll deadline and does not remove a later record at close', async () => {
    execFileSync('mkfifo', [release]);
    fs.writeFileSync(configPath, JSON.stringify({ mode: 'wait', release }));
    let closed: Promise<unknown> | undefined;
    const result = await run({ now, spawn: (...args) => {
      child = launch(...args);
      closed = new Promise(resolve => child?.once('close', resolve));
      return child;
    }, pollInterval: (_delay, wake) => {
      const timer = setTimeout(() => {
        now.mockReturnValue(30_000);
        wake();
      }, pollDelay);
      return () => clearTimeout(timer);
    } });
    expect(result).toEqual({ ok: true, value: { ok: false, error: 'deadline' } });
    expect(doctor.peekDoctorMarker(devflowDir)).toBe('busy');
    expect(child?.exitCode).toBeNull();
    expect(JSON.parse(fs.readFileSync(marker, 'utf8'))).toMatchObject({ phase: 'running', childPid: child?.pid });
    expect(fs.statSync(marker).mode & 0o777).toBe(0o600);
    mark('reserved', process.pid, 123);
    await fs.promises.writeFile(release, 'done');
    await closed;
    expect(JSON.parse(fs.readFileSync(marker, 'utf8'))).toMatchObject({ phase: 'reserved', at: 123 });
  });

  it('bounds poll checks even if monotonic time does not advance', async () => {
    execFileSync('mkfifo', [release]);
    fs.writeFileSync(configPath, JSON.stringify({ mode: 'wait', release }));
    const pollInterval = vi.fn((_delay: number, wake: () => void) => { wake(); return () => {}; });
    const result = await run({ now, pollInterval, spawn: (...args) => (child = launch(...args)) });
    expect(result).toEqual({ ok: true, value: { ok: false, error: 'deadline' } });
    expect(pollInterval).toHaveBeenCalledTimes(300);
    const closed = new Promise(resolve => child?.once('close', resolve));
    await fs.promises.writeFile(release, 'done');
    await closed;
    expect(fs.existsSync(marker)).toBe(true);
  });

  it('returns at close before the poll interval elapses', async () => {
    const cancel = vi.fn();
    const pollInterval = vi.fn(() => cancel);
    expect(await run({ pollInterval })).toMatchObject({ ok: true, value: { ok: true } });
    expect(pollInterval).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });
});
