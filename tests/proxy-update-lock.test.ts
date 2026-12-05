import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  peekProxyUpdateLock,
  PROXY_LOCK_EMPTY_AGE_MS,
  PROXY_LOCK_POLL_MS,
  PROXY_LOCK_WAIT_MS,
  proxyUpdateLockMessage,
  withProxyUpdateLock,
} from '../src/core/proxy-update-lock.js';

let dir: string;
let lock: string;
let holder: string;
const token = '0'.repeat(32);
const noWait = { wait: 'none' } as const;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'proxy-update-lock-'));
  lock = join(dir, '.proxy-update.lock');
  holder = join(lock, 'holder');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function seedHolder(record: string, mode = 0o600): void {
  mkdirSync(lock, { mode: 0o700 });
  writeFileSync(holder, record, { mode });
  chmodSync(holder, mode);
}

function probeFails(code: string): void {
  vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code }); });
}

it('replaces a dead holder and releases only its new record', async () => {
  seedHolder(`42 ${token}`);
  probeFails('ESRCH');
  const held = await withProxyUpdateLock(dir, noWait, (handle) => {
    expect(readFileSync(holder, 'utf8')).toMatch(new RegExp(`^${process.pid} [a-f0-9]{32}$`));
    expect(lstatSync(holder).mode & 0o777).toBe(0o600);
    return handle;
  });
  expect(held.ok).toBe(true);
  if (held.ok) expect(held.value.stillHeld()).toBe(false);
  expect(existsSync(lock)).toBe(false);
});

it.each([undefined, 'EPERM', 'EIO'])('does not break a lock when the process probe gives %s', async (code) => {
  const record = `${process.pid} ${token}`;
  seedHolder(record);
  if (code) probeFails(code);
  const work = vi.fn();
  expect(peekProxyUpdateLock(dir)).toBe('busy');
  expect(await withProxyUpdateLock(dir, noWait, work)).toEqual({ ok: false, error: 'busy' });
  expect(readFileSync(holder, 'utf8')).toBe(record);
  expect(work).not.toHaveBeenCalled();
});

it.each(['fresh', 'old', 'nonempty'])('breaks only a proven empty, old folder (%s)', async (state) => {
  mkdirSync(lock, { mode: 0o700 });
  if (state === 'nonempty') writeFileSync(join(lock, 'other'), 'keep');
  if (state !== 'fresh') {
    const old = new Date(Date.now() - PROXY_LOCK_EMPTY_AGE_MS - 1000);
    utimesSync(lock, old, old);
  }
  const work = vi.fn(() => 'entered');
  expect(peekProxyUpdateLock(dir)).toBe(state === 'old' ? 'free' : 'busy');
  const result = await withProxyUpdateLock(dir, noWait, work);
  expect(result.ok).toBe(state === 'old');
  expect(work).toHaveBeenCalledTimes(state === 'old' ? 1 : 0);
  expect(existsSync(lock)).toBe(state !== 'old');
});

it.each([['broken', 0o600], [`42 ${token}`, 0o644], [`0 ${token}`, 0o600]])(
  'does not break an unverified holder (%#)', async (record, mode) => {
    seedHolder(record, mode);
    const work = vi.fn();
    expect(peekProxyUpdateLock(dir)).toBe('busy');
    expect(await withProxyUpdateLock(dir, noWait, work)).toEqual({ ok: false, error: 'unverified' });
    expect(proxyUpdateLockMessage('unverified')).toBe('Devflow cannot verify the update lock. No change was made.');
    expect(work).not.toHaveBeenCalled();
    expect(readFileSync(holder, 'utf8')).toBe(record);
  },
);

it('does not accept a symlink as the lock folder', async () => {
  const target = join(dir, 'other');
  mkdirSync(target);
  symlinkSync(target, lock);
  expect(await withProxyUpdateLock(dir, noWait, () => 'entered')).toEqual({ ok: false, error: 'unverified' });
  expect(lstatSync(lock).isSymbolicLink()).toBe(true);
});

it('lets only one of two contenders enter after a dead holder', async () => {
  seedHolder(`42 ${token}`);
  const kill = vi.spyOn(process, 'kill').mockImplementation((pid) => {
    if (pid === 42) throw Object.assign(new Error(), { code: 'ESRCH' });
    return true;
  });
  const [first, second] = await Promise.all([
    withProxyUpdateLock(dir, noWait, (handle) => handle.stillHeld()),
    withProxyUpdateLock(dir, noWait, (handle) => handle.stillHeld()),
  ]);
  expect([first, second]).toContainEqual({ ok: true, value: true });
  expect([first, second]).toContainEqual({ ok: false, error: 'busy' });
  expect(kill).toHaveBeenCalledWith(42, 0);
});

it('returns a moved lock when the holder is live on recheck', async () => {
  const record = `42 ${token}`;
  seedHolder(record);
  vi.spyOn(process, 'kill').mockImplementationOnce(() => {
    throw Object.assign(new Error(), { code: 'ESRCH' });
  }).mockReturnValue(true);
  expect(await withProxyUpdateLock(dir, noWait, () => 'entered')).toEqual({ ok: false, error: 'busy' });
  expect(readFileSync(holder, 'utf8')).toBe(record);
});

it('polls a live holder a fixed number of times and then returns busy', async () => {
  seedHolder(`${process.pid} ${token}`);
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
  vi.useFakeTimers();
  const work = vi.fn();
  const result = withProxyUpdateLock(dir, { wait: 'bounded' }, work);
  await vi.advanceTimersByTimeAsync(PROXY_LOCK_WAIT_MS);
  expect(await result).toEqual({ ok: false, error: 'busy' });
  expect(kill).toHaveBeenCalledTimes(PROXY_LOCK_WAIT_MS / PROXY_LOCK_POLL_MS + 1);
  expect(work).not.toHaveBeenCalled();
});

it('does not remove a replacement holder on release', async () => {
  const record = `${process.pid} ${token}`;
  expect(await withProxyUpdateLock(dir, noWait, (handle) => {
    expect(handle.stillHeld()).toBe(true);
    writeFileSync(holder, record);
    return handle.stillHeld();
  })).toEqual({ ok: true, value: false });
  expect(readFileSync(holder, 'utf8')).toBe(record);
});

it('returns a fixed failure and releases the folder when work fails', async () => {
  const result = await withProxyUpdateLock(dir, noWait, () => Promise.reject(new Error('private details')));
  expect(result).toEqual({ ok: false, error: 'work-failed' });
  expect(peekProxyUpdateLock(dir)).toBe('free');
});
