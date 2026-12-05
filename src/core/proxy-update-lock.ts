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
const HOLDER_TEMP_PREFIX = `${HOLDER}.tmp-`;
const CLAIM_PREFIX = 'break-';
const MAX_LOCK_ENTRIES = 256;
const HOLDER_POLICY = { maxBytes: 128, mode: 'private' } as const;
const handleBrand = Symbol('proxy update lock');

export interface ProxyUpdateLock {
  readonly [handleBrand]: true;
  readonly devflowDir: string;
  readonly stillHeld: () => boolean;
}

export type ProxyUpdateLockError = 'busy' | 'unverified' | 'lock-io' | 'work-failed';
type LockResult<T> = { ok: true; value: T } | { ok: false; error: ProxyUpdateLockError };
type Holder = { readonly pid: number; readonly token: string };
type HeldEntry = { readonly token: string; readonly entry: fs.Stats };
type LockState =
  | { readonly kind: 'absent' | 'busy' | 'unverified' }
  | { readonly kind: 'empty'; readonly entry: fs.Stats }
  | { readonly kind: 'dead'; readonly entry: fs.Stats; readonly holder: Holder };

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

function parseHolder(bytes: Buffer): Holder | null {
  const [record, pidText, token] = /^([1-9][0-9]{0,9}) ([a-f0-9]{32})$/.exec(bytes.toString('utf8')) ?? [];
  const pid = Number(pidText);
  if (record?.length !== bytes.length || token === undefined || pid > 0x7fff_ffff) return null;
  return { pid, token };
}

function isDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return errorCode(err) === 'ESRCH';
  }
}

function isLockArtifact(entry: fs.Dirent): boolean {
  return entry.isFile() && /^(?:break-|holder\.tmp-)[a-f0-9]{32}$/.test(entry.name);
}

function scanLockDir(dir: string, visit: (entry: fs.Dirent) => boolean): boolean {
  const contents = fs.opendirSync(dir);
  try {
    for (let i = 0; i < MAX_LOCK_ENTRIES; i++) {
      const entry = contents.readSync();
      if (entry === null) return true;
      if (!visit(entry)) return false;
    }
    return contents.readSync() === null;
  } finally {
    contents.closeSync();
  }
}

function inspect(dir: string, isEmptyEntry = isLockArtifact): LockState {
  try {
    let entry: fs.Stats;
    try {
      entry = fs.lstatSync(dir);
    } catch (err) {
      return { kind: errorCode(err) === 'ENOENT' ? 'absent' : 'unverified' };
    }
    if (!isOwnDirectory(entry)) return { kind: 'unverified' };
    const file = readOwnFileSync(join(dir, HOLDER), HOLDER_POLICY);
    if (file.kind === 'rejected') return { kind: 'unverified' };
    if (file.kind === 'absent') {
      if (!scanLockDir(dir, isEmptyEntry)) return { kind: 'unverified' };
      return Date.now() - entry.mtimeMs > PROXY_LOCK_EMPTY_AGE_MS ? { kind: 'empty', entry } : { kind: 'busy' };
    }
    const holder = parseHolder(file.bytes);
    if (holder === null) return { kind: 'unverified' };
    return isDead(holder.pid) ? { kind: 'dead', entry, holder } : { kind: 'busy' };
  } catch {
    return { kind: 'unverified' };
  }
}

/** @D-UPDATE-LOCK Read-only admission hint. The caller must still acquire the lock. */
export function peekProxyUpdateLock(devflowDir: string): 'free' | 'busy' {
  const { kind } = inspect(join(devflowDir, PROXY_UPDATE_LOCK_NAME));
  return kind === 'absent' || kind === 'empty' || kind === 'dead' ? 'free' : 'busy';
}

/** @D-UPDATE-LOCK A stale-break directory can still contain a live or unverifiable holder. */
export function canRemoveMovedProxyLock(handle: ProxyUpdateLock, name: string): boolean {
  if (!name.startsWith(PROXY_UPDATE_LOCK_STALE_PREFIX) || name.includes('/') ||
      name.includes('\\') || !handle.stillHeld()) return false;
  const { kind } = inspect(join(handle.devflowDir, name), () => false);
  return kind === 'empty' || kind === 'dead';
}

function matchesDirectory(dir: string, expected: fs.Stats): boolean {
  try {
    const current = fs.lstatSync(dir);
    return isOwnDirectory(current) && sameEntry(expected, current);
  } catch {
    return false;
  }
}

function removeFile(path: string): void {
  try { fs.unlinkSync(path); } catch { /* Best effort. */ }
}

function removeEmptyLock(dir: string): void {
  try { fs.rmdirSync(dir); } catch { /* Leave all remaining entries in place. */ }
}

function removeLock(dir: string): void {
  try {
    scanLockDir(dir, (entry) => {
      if (isLockArtifact(entry)) removeFile(join(dir, entry.name));
      return true;
    });
  } catch { /* Still release the holder if the scan failed. */ }
  removeFile(join(dir, HOLDER));
  removeEmptyLock(dir);
}

function createError(err: unknown): { ok: false; error: 'busy' | 'lock-io' } {
  const code = errorCode(err);
  return { ok: false, error: code === 'EEXIST' || code === 'ENOENT' ? 'busy' : 'lock-io' };
}

function writeNewHolder(dir: string, entry: fs.Stats, target: 'holder' | 'temp'): LockResult<HeldEntry> {
  let createdPath: string | undefined;
  try {
    const token = randomBytes(16).toString('hex');
    const path = join(dir, target === 'holder' ? HOLDER : `${HOLDER_TEMP_PREFIX}${token}`);
    const fd = fs.openSync(path, 'wx', 0o600);
    createdPath = path;
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, `${process.pid} ${token}`);
    } finally {
      fs.closeSync(fd);
    }
    return { ok: true, value: { token, entry } };
  } catch (err) {
    if (createdPath === undefined) return createError(err);
    if (matchesDirectory(dir, entry)) removeFile(createdPath);
    return { ok: false, error: 'lock-io' };
  }
}

function breakDead(dir: string, entry: fs.Stats, dead: Holder): LockResult<HeldEntry> {
  if (!matchesDirectory(dir, entry)) return { ok: false, error: 'busy' };
  const claim = join(dir, `${CLAIM_PREFIX}${dead.token}`);
  try {
    fs.closeSync(fs.openSync(claim, 'wx', 0o600));
  } catch (err) {
    return createError(err);
  }
  const path = join(dir, HOLDER);
  const file = readOwnFileSync(path, HOLDER_POLICY);
  const current = file.kind === 'ok' ? parseHolder(file.bytes) : null;
  if (current?.token !== dead.token || current.pid !== dead.pid) {
    if (current !== null && current.token !== dead.token && matchesDirectory(dir, entry)) removeFile(claim);
    return { ok: false, error: 'busy' };
  }
  if (!isDead(current.pid) || !matchesDirectory(dir, entry)) return { ok: false, error: 'busy' };

  // Only this claim owner can replace this dead holder. Publish without a gap.
  const next = writeNewHolder(dir, entry, 'temp');
  if (!next.ok) return next;
  const source = join(dir, `${HOLDER_TEMP_PREFIX}${next.value.token}`);
  try {
    fs.renameSync(source, path);
    return next;
  } catch (err) {
    if (matchesDirectory(dir, entry)) removeFile(source);
    return createError(err);
  }
}

function createLock(dir: string): LockResult<HeldEntry> {
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    return createError(err);
  }
  try {
    const entry = fs.lstatSync(dir);
    if (!isOwnDirectory(entry)) return { ok: false, error: 'unverified' };
    const result = writeNewHolder(dir, entry, 'holder');
    if (!result.ok && result.error === 'lock-io' && matchesDirectory(dir, entry)) removeEmptyLock(dir);
    return result;
  } catch {
    return { ok: false, error: 'lock-io' };
  }
}

function acquire(dir: string): LockResult<HeldEntry> {
  const first = createLock(dir);
  if (first.ok || first.error !== 'busy') return first;
  const seen = inspect(dir);
  switch (seen.kind) {
    case 'absent': return createLock(dir);
    case 'dead': return breakDead(dir, seen.entry, seen.holder);
    case 'empty': return matchesDirectory(dir, seen.entry)
      ? writeNewHolder(dir, seen.entry, 'holder') : { ok: false, error: 'busy' };
    case 'busy':
    case 'unverified': return { ok: false, error: seen.kind };
  }
}

/**
 * @D-UPDATE-LOCK Use one outer lock per operation. Check the handle before each write.
 * Keep the folder in place during a stale break. Claim the dead token before an atomic holder file replacement.
 * Return Result types for lock and callback failures. Never throw.
 */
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
