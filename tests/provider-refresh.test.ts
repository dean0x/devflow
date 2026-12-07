import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DOCTOR_MARKER_NAME, parseDoctorJson, runDoctorJson } from '../src/core/doctor-json.js';
import { cleanupProviderState, refreshLocked, refreshProviderState } from '../src/core/provider-refresh.js';
import { PROVIDER_STATE_FILE, readProviderState } from '../src/core/provider-state-file.js';
import { buildProxyState, writeProxyState } from '../src/core/proxy-state.js';
import { peekProxyUpdateLock, withProxyUpdateLock } from '../src/core/proxy-update-lock.js';

const fixture = fileURLToPath(new URL('./fixtures/stub-relay-doctor.cjs', import.meta.url));
const routing = '{"port":60132,"providers":{"kimi":{}}}';
const evidence = parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.13.0', providers: [
  { id: 'codex', state: 'signed_out', expiresAt: null, renewable: false, extra: 'inert marker' },
  { id: 'kimi', state: 'unknown', expiresAt: null, renewable: false },
] })), 0);
let dir: string;
let marker: string;
let config: string;
const deps = {
  resolveBin: vi.fn(async () => ({ ok: true, value: { binPath: fixture, npxWarning: false } } as const)),
  runDoctor: vi.fn<typeof runDoctorJson>(),
  log: vi.fn(async () => {}),
};

async function setEnabled(enabled: boolean) {
  await writeProxyState(dir, buildProxyState({ enabled, port: 60132, configPath: config, binPath: null,
    nodePath: null, cliPath: null, devflowVersion: null }));
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'provider-refresh-'));
  config = join(dir, 'proxy-routing.json');
  marker = join(dir, DOCTOR_MARKER_NAME);
  writeFileSync(config, routing);
  await setEnabled(true);
  vi.clearAllMocks();
  deps.runDoctor.mockResolvedValue(evidence);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('admits one doctor across concurrent throttled calls and rechecks the throttle under the lock', async () => {
  await Promise.all(Array.from({ length: 5 }, () => refreshProviderState(dir, { ifStale: true }, deps)));
  expect(await refreshProviderState(dir, { ifStale: true }, deps)).toBe('fresh');
  expect(deps.runDoctor).toHaveBeenCalledTimes(1);
  expect(await refreshProviderState(dir, {}, deps)).toBe('ok');
  expect(deps.runDoctor).toHaveBeenCalledTimes(2);
});

it('publishes normalized sign-in states from enable without a second doctor or any routing write', async () => {
  if (!evidence.ok) throw new Error('Expected valid fixture');
  expect(await withProxyUpdateLock(dir, { wait: 'none' }, handle =>
    refreshLocked(handle, { doctorResult: evidence.value }, deps))).toEqual({ ok: true, value: 'ok' });
  expect(deps.runDoctor).not.toHaveBeenCalled();
  expect(deps.resolveBin).not.toHaveBeenCalled();
  expect(readFileSync(config, 'utf8')).toBe(routing);
  const snapshot = readProviderState(dir);
  expect(snapshot).toMatchObject({ kind: 'valid', value: { checkStatus: 'ok', providers: expect.arrayContaining([
    { id: 'codex', state: 'signed_out', expiresAt: null, renewable: false, active: true },
    { id: 'kimi', state: 'unknown', expiresAt: null, renewable: false, active: true },
    { id: 'gemini', state: 'unknown', expiresAt: null, renewable: false, active: false },
  ]) } });
  expect(readFileSync(join(dir, PROVIDER_STATE_FILE), 'utf8')).not.toContain('inert marker');
});

it('skips writes when the lock is busy or disable wins before a locked call', async () => {
  await withProxyUpdateLock(dir, { wait: 'none' }, async handle => {
    expect(await refreshProviderState(dir, {}, deps)).toBe('busy');
    await setEnabled(false);
    expect(await refreshLocked(handle, {}, deps)).toBe('disabled');
  });
  expect(await refreshProviderState(dir, {}, deps)).toBe('disabled');
  expect(readProviderState(dir).kind).toBe('absent');
  expect(deps.runDoctor).not.toHaveBeenCalled();
});

it('keeps the last sign-in evidence but reads active blocks again when the check fails', async () => {
  await refreshProviderState(dir, {}, deps);
  writeFileSync(config, '{"port":60132}');
  deps.runDoctor.mockResolvedValue({ ok: false, error: 'overflow' });
  expect(await refreshProviderState(dir, {}, deps)).toBe('pending');
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { checkStatus: 'pending',
    providers: expect.arrayContaining([{ id: 'kimi', state: 'unknown', expiresAt: null, renewable: false, active: false }]) } });
});

it('starts no doctor with a live marker, and uninstall preserves the snapshot and the marker', async () => {
  const record = JSON.stringify({ v: 1, token: 'a'.repeat(32), ownerPid: process.pid, at: Date.now(), phase: 'running', childPid: process.pid });
  writeFileSync(marker, record, { mode: 0o600 });
  const realDeps = { ...deps, runDoctor: runDoctorJson };
  expect(await refreshProviderState(dir, {}, realDeps)).toBe('pending');
  expect(readProviderState(dir)).toMatchObject({ kind: 'valid', value: { checkStatus: 'pending', resultAt: null, providers: [] } });
  await withProxyUpdateLock(dir, { wait: 'none' }, handle => {
    expect(cleanupProviderState(handle, dir, 'uninstall')).toBe('busy');
    expect(readProviderState(dir).kind).toBe('valid');
    expect(cleanupProviderState(handle, dir, 'disable')).toBe('busy');
  });
  expect(readProviderState(dir).kind).toBe('absent');
  expect(readFileSync(marker, 'utf8')).toBe(record);
});

it('reports an unknown check without replacing the snapshot or clearing the reservation', async () => {
  await refreshProviderState(dir, {}, deps);
  const snapshot = readFileSync(join(dir, PROVIDER_STATE_FILE), 'utf8');
  const record = JSON.stringify({ v: 1, token: 'a'.repeat(32), ownerPid: 987654321, at: 0, phase: 'reserved', childPid: null });
  writeFileSync(marker, record, { mode: 0o600 });

  expect(await refreshProviderState(dir, {}, { ...deps, runDoctor: runDoctorJson })).toBe('unknown');
  expect(await withProxyUpdateLock(dir, { wait: 'none' }, handle => cleanupProviderState(handle, dir, 'uninstall')))
    .toEqual({ ok: true, value: 'unknown' });
  expect(readFileSync(join(dir, PROVIDER_STATE_FILE), 'utf8')).toBe(snapshot);
  expect(readFileSync(marker, 'utf8')).toBe(record);
});

it('does not clear an uncertain handoff during reset', async () => {
  writeFileSync(marker, '{"v":1}', { mode: 0o600 });
  await withProxyUpdateLock(dir, { wait: 'none' }, handle => {
    expect(cleanupProviderState(handle, dir, 'reset')).toBe('busy');
  });
  expect(readFileSync(marker, 'utf8')).toBe('{"v":1}');
});

it('leaves a deadline child alive and publishes pending before the update lock is released', async () => {
  let child: ReturnType<typeof spawn> | undefined;
  const launch: typeof spawn = (...args: Parameters<typeof spawn>) => (child = spawn(...args));
  try {
    const result = await refreshProviderState(dir, {}, { ...deps, runDoctor: (handle, input) => runDoctorJson(handle, input, {
      spawn: launch, now: vi.fn().mockReturnValueOnce(0).mockReturnValue(30_000),
    }) });
    expect(result).toBe('pending');
    expect(child?.pid).toBeGreaterThan(0);
    expect(child?.exitCode).toBeNull();
    expect(child?.killed).toBe(false);
    expect(existsSync(marker)).toBe(true);
    expect(peekProxyUpdateLock(dir)).toBe('free');
  } finally {
    if (child?.pid !== undefined && child.exitCode === null) {
      const exited = new Promise<void>(resolve => child?.once('exit', () => resolve()));
      child.kill();
      await exited;
    }
  }
  expect(await withProxyUpdateLock(dir, { wait: 'none' }, handle => cleanupProviderState(handle, dir, 'uninstall')))
    .toEqual({ ok: true, value: 'done' });
  expect(existsSync(marker)).toBe(false);
});
