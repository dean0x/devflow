import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { join, resolve } from 'node:path';
import { readOwnFileSync } from './read-own-file.js';

export const PROXY_UPDATE_LOCK_NAME = '.proxy-update.lock';
export const PROXY_UPDATE_LOCK_STALE_PREFIX = `${PROXY_UPDATE_LOCK_NAME}.stale-`;
export const PROXY_LOCK_EMPTY_AGE_MS = 5_000;
export const PROXY_LOCK_WAIT_MS = 2_000;
export const PROXY_LOCK_POLL_MS = 25;
const HOLDER = 'holder';
const HOLDER_POLICY = { maxBytes: 128, mode: 'private' } as const;
const handleBrand = Symbol('proxy update lock');

export interface ProxyUpdateLock {
  readonly [handleBrand]: true;
  readonly devflowDir: string;
  readonly stillHeld: () => boolean;
}

export type ProxyUpdateLockError = 'busy' | 'unverified' | 'lock-io' | 'work-failed';
type LockResult<T> = { ok: true; value: T } | { ok: false; error: ProxyUpdateLockError };
type LockState = 'absent' | 'stale' | 'busy' | 'unverified';

export function proxyUpdateLockMessage(error: ProxyUpdateLockError): string {
  switch (error) {
    case 'busy': return 'another devflow proxy update is running';
    case 'unverified': return 'Devflow cannot verify the update lock. No change was made.';
    case 'lock-io': return 'Devflow cannot use the update lock. No change was made.';
    case 'work-failed': return 'The Devflow proxy update failed.';
  }
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

function isOwnDirectory(stat: fs.Stats): boolean {
  return stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o022) === 0;
}

function sameEntry(a: fs.Stats, b: fs.Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function parseHolder(bytes: Buffer): { pid: number; token: string } | null {
  const [record, pidText, token] = /^([1-9][0-9]{0,9}) ([a-f0-9]{32})$/.exec(bytes.toString('utf8')) ?? [];
  const pid = Number(pidText);
  if (record?.length !== bytes.length || token === undefined || pid > 0x7fff_ffff) return null;
  return { pid, token };
}

function inspect(dir: string): LockState {
  try {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(dir);
    } catch (err) {
      return errorCode(err) === 'ENOENT' ? 'absent' : 'unverified';
    }
    if (!isOwnDirectory(stat)) return 'unverified';
    const file = readOwnFileSync(join(dir, HOLDER), HOLDER_POLICY);
    if (file.kind === 'rejected') return 'unverified';
    if (file.kind === 'absent') {
      // Read at most one entry: empty means empty, not just a missing holder.
      const contents = fs.opendirSync(dir);
      try {
        if (contents.readSync() !== null) return 'unverified';
      } finally {
        contents.closeSync();
      }
      return Date.now() - stat.mtimeMs > PROXY_LOCK_EMPTY_AGE_MS ? 'stale' : 'busy';
    }
    const holder = parseHolder(file.bytes);
    if (holder === null) return 'unverified';
    try {
      process.kill(holder.pid, 0);
      return 'busy';
    } catch (err) {
      return errorCode(err) === 'ESRCH' ? 'stale' : 'busy';
    }
  } catch {
    return 'unverified';
  }
}

/** @D-UPDATE-LOCK Read-only admission hint. The caller must still acquire the lock. */
export function peekProxyUpdateLock(devflowDir: string): 'free' | 'busy' {
  const state = inspect(join(devflowDir, PROXY_UPDATE_LOCK_NAME));
  return state === 'absent' || state === 'stale' ? 'free' : 'busy';
}

/** @D-UPDATE-LOCK A stale-break directory can still contain a live or unverifiable holder. */
export function canRemoveMovedProxyLock(handle: ProxyUpdateLock, name: string): boolean {
  return name.startsWith(PROXY_UPDATE_LOCK_STALE_PREFIX) && !name.includes('/') &&
    !name.includes('\\') && handle.stillHeld() && inspect(join(handle.devflowDir, name)) === 'stale';
}

function removeLock(dir: string): void {
  try {
    try { fs.unlinkSync(join(dir, HOLDER)); } catch (err) {
      if (errorCode(err) !== 'ENOENT') return;
    }
    fs.rmdirSync(dir);
  } catch {
    // Never remove unexpected directory contents.
  }
}

function breakStale(dir: string): LockState {
  const moved = join(resolve(dir, '..'), `${PROXY_UPDATE_LOCK_STALE_PREFIX}${process.pid}-${randomBytes(8).toString('hex')}`);
  try {
    fs.renameSync(dir, moved);
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? 'absent' : 'unverified';
  }
  const state = inspect(moved);
  if (state === 'stale') {
    removeLock(moved);
    return 'absent';
  }

  // Another contender can install a fresh lock after the first inspection.
  // Return the moved entry without removing any new holder at the original path.
  try {
    fs.lstatSync(dir);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') {
      try { fs.renameSync(moved, dir); } catch { /* The original path may be occupied. */ }
    }
  }
  return state === 'unverified' ? 'unverified' : 'busy';
}

function createLock(dir: string): LockResult<{ token: string; entry: fs.Stats }> {
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    return { ok: false, error: errorCode(err) === 'EEXIST' ? 'busy' : 'lock-io' };
  }
  const entry = fs.lstatSync(dir);
  if (!isOwnDirectory(entry)) return { ok: false, error: 'unverified' };
  const token = randomBytes(16).toString('hex');
  const path = join(dir, HOLDER);
  const fd = fs.openSync(path, 'wx', 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, `${process.pid} ${token}`);
  } finally {
    fs.closeSync(fd);
  }
  return { ok: true, value: { token, entry } };
}

function acquire(dir: string): ReturnType<typeof createLock> {
  const first = createLock(dir);
  if (first.ok || first.error !== 'busy') return first;
  const seen = inspect(dir);
  const current = seen === 'stale' ? breakStale(dir) : seen;
  if (current === 'absent') return createLock(dir);
  return { ok: false, error: current === 'unverified' ? 'unverified' : 'busy' };
}

/** @D-UPDATE-LOCK One outer lock per operation. Check the handle again before each write. */
export async function withProxyUpdateLock<T>(
  devflowDir: string,
  options: { readonly wait: 'none' | 'bounded' },
  work: (lock: ProxyUpdateLock) => T | Promise<T>,
): Promise<LockResult<T>> {
  try {
    const root = resolve(devflowDir);
    if (!isOwnDirectory(fs.lstatSync(root))) return { ok: false, error: 'unverified' };
    const dir = join(root, PROXY_UPDATE_LOCK_NAME);
    const tries = options.wait === 'none' ? 1 : PROXY_LOCK_WAIT_MS / PROXY_LOCK_POLL_MS + 1;
    let error: ProxyUpdateLockError = 'busy';
    for (let attempt = 0; attempt < tries; attempt++) {
      const result = acquire(dir);
      if (!result.ok) {
        error = result.error;
        if (error === 'lock-io') break;
        if (attempt + 1 < tries) await new Promise<void>((resolve) => setTimeout(resolve, PROXY_LOCK_POLL_MS));
        continue;
      }
      const { token, entry } = result.value;
      const stillHeld = (): boolean => {
        try {
          const current = fs.lstatSync(dir);
          if (!isOwnDirectory(fs.lstatSync(root)) || !isOwnDirectory(current) || !sameEntry(entry, current)) return false;
          const file = readOwnFileSync(join(dir, HOLDER), HOLDER_POLICY);
          return file.kind === 'ok' && file.bytes.equals(record);
        } catch {
          return false;
        }
      };
      const record = Buffer.from(`${process.pid} ${token}`);
      if (!stillHeld()) return { ok: false, error: 'unverified' };
      let active = true;
      const handle: ProxyUpdateLock = Object.freeze({
        [handleBrand]: true as const, devflowDir: root, stillHeld: () => active && stillHeld(),
      });
      try {
        return { ok: true, value: await work(handle) };
      } catch {
        return { ok: false, error: 'work-failed' };
      } finally {
        active = false;
        if (stillHeld()) removeLock(dir);
      }
    }
    return { ok: false, error };
  } catch {
    return { ok: false, error: 'lock-io' };
  }
}
