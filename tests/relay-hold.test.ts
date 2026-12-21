import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { atomicTempPath } from '../src/core/fs-atomic.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { PINNED_RELAY_VERSION } from '../src/core/relay-facts.js';
import { clearRelayHold, readRelayHold, RELAY_HOLD_FILE, writeRelayHold } from '../src/core/relay-hold-file.js';
import { stripAnsi } from '../src/hud/colors.js';
import { render } from '../src/hud/render.js';
import type { GatherContext } from '../src/hud/types.js';

const now = Date.parse('2026-12-20T12:00:00Z');
const hour = 60 * 60_000;
const desired = { pid: 123, running: '0.14.0', count: 2, commands: true } as const;
const record = { schema: 1, at: now, ...desired } as const;
const saved = { ok: true, value: { ok: true, value: undefined } };
let dir: string;
let file: string;
let pidFile: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'relay-hold-'));
  file = join(dir, RELAY_HOLD_FILE);
  pidFile = join(dir, 'proxy.pid');
  writeFileSync(pidFile, `${record.pid}\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function seed(value: unknown = record): void {
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
}

function readStored(): unknown {
  return JSON.parse(readFileSync(file, 'utf8')) as unknown;
}

function save(value = desired, at = now) {
  return withProxyUpdateLock(dir, { wait: 'none' }, handle => writeRelayHold(handle, value, at));
}

it.each([record, { ...record, running: null, commands: false, count: 999, at: now - 6 * hour }])(
  'reads a valid 0600 record with a matching live PID: %j', value => {
    seed(value);
    const isAlive = vi.fn(() => true);
    expect(readRelayHold(dir, now, { isAlive })).toEqual(value);
    expect(isAlive).toHaveBeenCalledExactlyOnceWith(record.pid);
  },
);

it.each([
  ['wrong schema', { ...record, schema: 2 }],
  ['extra key', { ...record, port: 49123 }],
  ['missing key', { ...record, commands: undefined }],
  ['zero count', { ...record, count: 0 }],
  ['high count', { ...record, count: 1000 }],
  ['fractional count', { ...record, count: 1.5 }],
  ['string count', { ...record, count: '2' }],
  ['expired time', { ...record, at: now - 6 * hour - 1 }],
  ['future time', { ...record, at: now + 1 }],
  ['fractional time', { ...record, at: now - 0.5 }],
  ['negative time', { ...record, at: -1 }],
  ['unsafe time', { ...record, at: Number.MAX_SAFE_INTEGER + 1 }],
  ['zero PID', { ...record, pid: 0 }],
  ['high PID', { ...record, pid: 0x8000_0000 }],
  ['fractional PID', { ...record, pid: 123.5 }],
  ['string PID', { ...record, pid: '123' }],
  ['invalid version', { ...record, running: `0.14.0${String.fromCharCode(27)}` }],
  ['version at the pin', { ...record, running: PINNED_RELAY_VERSION }],
  ['version above the pin', { ...record, running: '1.0.0' }],
  ['non-boolean commands flag', { ...record, commands: 'true' }],
])('rejects %s before the liveness check', (_, value) => {
  seed(value);
  const isAlive = vi.fn(() => true);
  expect(readRelayHold(dir, now, { isAlive })).toBeNull();
  expect(isAlive).not.toHaveBeenCalled();
});

it.each(['absent', 'linked', 'wrong mode', 'large', 'invalid UTF-8', 'malformed'])('ignores a %s record', kind => {
  if (kind === 'linked') {
    const target = join(dir, 'target');
    writeFileSync(target, JSON.stringify(record), { mode: 0o600 });
    symlinkSync(target, file);
  } else if (kind !== 'absent') {
    seed();
    if (kind === 'wrong mode') chmodSync(file, 0o644);
    if (kind === 'large') writeFileSync(file, JSON.stringify(record).padEnd(513));
    if (kind === 'invalid UTF-8') writeFileSync(file, Buffer.concat([Buffer.from(JSON.stringify(record)), Buffer.from([0xff])]));
    if (kind === 'malformed') writeFileSync(file, '{');
  }
  const isAlive = vi.fn(() => true);
  expect(readRelayHold(dir, now, { isAlive })).toBeNull();
  expect(isAlive).not.toHaveBeenCalled();
});

it.each(['absent', 'linked', 'invalid', 'different'])('rejects a %s proxy.pid before the liveness check', kind => {
  seed();
  rmSync(pidFile);
  if (kind === 'linked') {
    const target = join(dir, 'target');
    writeFileSync(target, `${record.pid}\n`);
    symlinkSync(target, pidFile);
  }
  if (kind === 'invalid') writeFileSync(pidFile, `${record.pid}x\n`);
  if (kind === 'different') writeFileSync(pidFile, `${record.pid + 1}\n`);
  const isAlive = vi.fn(() => true);
  expect(readRelayHold(dir, now, { isAlive })).toBeNull();
  expect(isAlive).not.toHaveBeenCalled();
});

it.each([() => false, () => { throw new Error('test liveness error'); }])('hides a record when liveness has no proof', check => {
  seed();
  const isAlive = vi.fn(check);
  expect(readRelayHold(dir, now, { isAlive })).toBeNull();
  expect(isAlive).toHaveBeenCalledExactlyOnceWith(record.pid);
});

it('accepts a live PID and rejects it after the test child exits by default', async () => {
  const child = spawn('/bin/sleep', ['15'], { stdio: 'ignore', env: {} });
  const exited = once(child, 'exit');
  try {
    await once(child, 'spawn');
    const value = { ...record, pid: child.pid };
    seed(value);
    writeFileSync(pidFile, `${child.pid}\n`);
    expect(readRelayHold(dir, now)).toEqual(value);
    expect(child.exitCode).toBeNull();
  } finally {
    child.kill();
    await exited;
  }
  expect(readRelayHold(dir, now)).toBeNull();
});

const fullRow = '2 held: 0.14.0; need 0.15.1 or newer. All sessions: devflow proxy --disable, then devflow proxy --enable.';
const compactRow = '2 held: see devflow agents.';
const noCommandsRow = '2 held: older relay; need 0.15.1 or newer.';

it.each([
  { terminalWidth: 120, terminalWidthMeasured: true, hold: record, row: fullRow },
  { terminalWidth: fullRow.length, terminalWidthMeasured: true, hold: record, row: fullRow },
  { terminalWidth: fullRow.length - 1, terminalWidthMeasured: true, hold: record, row: compactRow },
  { terminalWidth: 120, hold: record, row: compactRow },
  { terminalWidth: 120, terminalWidthMeasured: true, hold: { ...record, running: null, commands: false }, row: noCommandsRow },
  { terminalWidth: 60, terminalWidthMeasured: false, hold: { ...record, running: null, commands: false }, row: noCommandsRow },
])('places the hold after the providers group at width $terminalWidth (measured: $terminalWidthMeasured)',
  async ({ hold, row, ...width }) => {
    const ctx: GatherContext = {
      stdin: { model: { display_name: 'Test' } }, git: null, transcript: null, usage: null, codexUsage: null,
      configCounts: null, curationCounts: null, costHistory: null, devflowDir: dir, sessionStartTime: null,
      providerState: { now, snapshot: { schema: 1, checkStatus: 'ok', resultAt: now, pendingSince: null,
        providers: [{ id: 'codex', state: 'signed_out', expiresAt: null, renewable: false, active: true }] } },
      config: { enabled: true, detail: false, forecast: false, components: ['providers', 'model'] },
      relayHold: hold,
      ...width,
    };

    expect(stripAnsi(await render(ctx)).split('\n')).toEqual(['Providers: Codex signed out', row, 'Test']);
  });

it('publishes the exact record with mode 0600 under umask 022', async () => {
  seed();
  chmodSync(file, 0o644);
  const umask = process.umask(0o022);
  try {
    expect(await save()).toEqual(saved);
  } finally {
    process.umask(umask);
  }
  expect(readStored()).toEqual(record);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});

it('keeps an unchanged record until it is older than half its lifetime', async () => {
  seed();
  expect(await save(desired, now + 3 * hour)).toEqual(saved);
  expect(readStored()).toEqual(record);
  expect(await save(desired, now + 3 * hour + 1)).toEqual(saved);
  expect(readStored()).toEqual({ ...record, at: now + 3 * hour + 1 });
});

it.each([{ commands: false }, { count: 3 }, { pid: 124 }, { running: null }])('rewrites when a field changes: %j', async change => {
  seed();
  const next = { ...desired, ...change };
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeRelayHold(handle, next, now + 1));
  expect(result).toEqual(saved);
  expect(readStored()).toEqual({ schema: 1, at: now + 1, ...next });
});

it('does not publish invalid desired data', async () => {
  seed();
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeRelayHold(handle, { ...desired, count: 0 }, now + 1));
  expect(result).toEqual({ ok: true, value: { ok: false, error: 'invalid-state' } });
  expect(readStored()).toEqual(record);
});

it('keeps the old record if the lock is lost before the rename', async () => {
  seed();
  const stillHeld = vi.fn(() => false).mockReturnValueOnce(true);
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, handle =>
    writeRelayHold({ ...handle, stillHeld }, { ...desired, count: 3 }, now));
  expect(result).toEqual({ ok: true, value: { ok: false, error: 'lock-lost' } });
  expect(readStored()).toEqual(record);
  expect(existsSync(atomicTempPath(file))).toBe(false);
});

it('returns an I/O error if the record path is a directory', async () => {
  mkdirSync(file);
  expect(await save()).toEqual({ ok: true, value: { ok: false, error: 'state-io' } });
  expect(statSync(file).isDirectory()).toBe(true);
});

it('clears only a matching record, even after it expires', async () => {
  const expired = { ...record, at: now - 7 * hour };
  seed(expired);
  const clear = (pid: number) => withProxyUpdateLock(dir, { wait: 'none' }, handle => clearRelayHold(handle, pid));
  expect(await clear(record.pid + 1)).toEqual(saved);
  expect(readStored()).toEqual(expired);
  expect(await clear(record.pid)).toEqual(saved);
  expect(existsSync(file)).toBe(false);
  expect(await clear(record.pid)).toEqual(saved);
});

it('does not unlink a matching record if the lock is lost', async () => {
  seed();
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, handle =>
    clearRelayHold({ ...handle, stillHeld: () => false }, record.pid));
  expect(result).toEqual({ ok: true, value: { ok: false, error: 'lock-lost' } });
  expect(readStored()).toEqual(record);
});
