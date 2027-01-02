import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { join, resolve } from 'node:path';
import { DOCTOR_POLL_DEADLINE_MS } from './doctor-json.js';
import { HAS_NO_FILE_OWNER, readOwnFileSync } from './read-own-file.js';

export const PROXY_UPDATE_LOCK_NAME = '.proxy-update.lock';
export const PROXY_SPAWN_LOCK_NAME = '.proxy-spawn.lock';
export const PROXY_UPDATE_LOCK_STALE_PREFIX = `${PROXY_UPDATE_LOCK_NAME}.stale-`;
export const PROXY_LOCK_EMPTY_AGE_MS = 5_000;
export const PROXY_LOCK_WAIT_MS = 2_000;
export const PROXY_LOCK_POLL_MS = 25;
// Wait for one routing check, plus the normal lock wait for state writes.
const PROXY_REFRESH_LOCK_WAIT_MS = DOCTOR_POLL_DEADLINE_MS + PROXY_LOCK_WAIT_MS;
const HOLDER = 'holder';
const HOLDER_TEMP_PREFIX = `${HOLDER}.tmp-`;
const CLAIM_PREFIX = 'break-';
const MAX_CLAIM_DEPTH = 16;
const MAX_LOCK_ENTRIES = 256;
const HOLDER_POLICY = { maxBytes: 128, mode: 'private' } as const;
const handleBrand = Symbol('proxy update lock');

export interface ProxyUpdateLock {
  readonly [handleBrand]: true;
  readonly devflowDir: string;
  readonly stillHeld: () => boolean;
}

type LockRefusal = { ok: false; error: 'refused'; path: string; code: string };
type LockFailure =
  | { ok: false; error: 'busy' | 'unverified' | 'root-writable' | 'lock-io' | 'work-failed' }
  | LockRefusal;
export type ProxyUpdateLockError = LockFailure['error'];
type LockResult<T> = { ok: true; value: T } | LockFailure;
type Holder = { readonly pid: number; readonly token: string };
type HeldEntry = { readonly token: string; readonly entry: fs.Stats };
type LockState =
  | { readonly kind: 'absent' | 'pending' | 'busy' | 'unverified' }
  | { readonly kind: 'empty'; readonly entry: fs.Stats }
  | { readonly kind: 'dead'; readonly entry: fs.Stats; readonly holder: Holder; readonly claim: string };

/** @D-RELAY-COLD-SWAP A swap that waited for an idle relay waits for the lock as long as one routing check runs, plus a margin. */
const PROXY_SWAP_LOCK_WAIT_MS = DOCTOR_POLL_DEADLINE_MS + 12_000;

export function proxySwapWaitOptions() {
  return { wait: 'extended', waitMs: PROXY_SWAP_LOCK_WAIT_MS, onBusy: () => undefined } as const;
}

export function proxyRefreshWaitOptions(report: (message: string) => void) {
  return {
    wait: 'extended',
    waitMs: PROXY_REFRESH_LOCK_WAIT_MS,
    onBusy: () => report('Waiting for a background check to finish'),
  } as const;
}

export function proxyUpdateLockMessage(
  failure: ProxyUpdateLockError | LockFailure, context: 'update' | 'init' | 'diagnostic' = 'update',
): string {
  const unchanged = context === 'update' ? ' No change was made.' : '';
  const error = typeof failure === 'string' ? failure : failure.error;
  switch (error) {
    case 'busy': return 'another devflow proxy update is running';
    case 'unverified': return `Devflow cannot verify the update lock.${unchanged}`;
    case 'root-writable': return 'The Devflow folder allows group or other write access. Run `chmod go-w ~/.devflow`.' +
      (context === 'update' ? ' Run the command again.' : '');
    case 'lock-io': return `Devflow cannot use the update lock.${unchanged}`;
    case 'refused': {
      const location = typeof failure !== 'string' && failure.error === 'refused' ? ` at "${failure.path}" (${failure.code})` : '';
      return `Windows refused the Devflow update lock${location}.${unchanged}`;
    }
    case 'work-failed': return 'The Devflow proxy update failed.';
    default: return error satisfies never;
  }
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

function isDirectoryOwnedByUser(stat: fs.Stats): boolean {
  return stat.isDirectory() && (HAS_NO_FILE_OWNER || stat.uid === process.getuid?.());
}

function isOwnDirectory(stat: fs.Stats): boolean {
  return isDirectoryOwnedByUser(stat) && (HAS_NO_FILE_OWNER || (stat.mode & 0o022) === 0);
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

function readClaim(path: string): Holder | 'absent' | null {
  const file = readOwnFileSync(path, HOLDER_POLICY);
  if (file.kind === 'absent') return 'absent';
  return file.kind === 'ok' ? parseHolder(file.bytes) : null;
}

function vacantClaim(dir: string, holder: Holder): string | null {
  let token = holder.token;
  for (let depth = 0; depth < MAX_CLAIM_DEPTH; depth++) {
    const path = join(dir, `${CLAIM_PREFIX}${token}`);
    const owner = readClaim(path);
    if (owner === 'absent') return path;
    if (owner === null || !isDead(owner.pid)) return null;
    token = owner.token;
  }
  return null;
}

function abandonedArtifact(dir: string, entry: fs.Dirent): boolean {
  if (!isLockArtifact(entry)) return false;
  if (!entry.name.startsWith(CLAIM_PREFIX)) return true;
  const owner = readClaim(join(dir, entry.name));
  return owner !== 'absent' && owner !== null && isDead(owner.pid);
}

function inspect(dir: string, isEmptyEntry = abandonedArtifact): LockState {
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
      if (!scanLockDir(dir, (item) => isEmptyEntry(dir, item))) return { kind: 'unverified' };
      return Date.now() - entry.mtimeMs > PROXY_LOCK_EMPTY_AGE_MS ? { kind: 'empty', entry } : { kind: 'pending' };
    }
    const holder = parseHolder(file.bytes);
    if (holder === null) return { kind: 'unverified' };
    const claim = isDead(holder.pid) ? vacantClaim(dir, holder) : null;
    return claim === null ? { kind: 'busy' } : { kind: 'dead', entry, holder, claim };
  } catch {
    return { kind: 'unverified' };
  }
}

/** @D-UPDATE-LOCK Read-only admission hint. The caller must still acquire the lock. */
export function peekProxyUpdateLock(devflowDir: string): 'free' | 'busy' {
  const { kind } = inspect(join(devflowDir, PROXY_UPDATE_LOCK_NAME));
  return kind === 'absent' || kind === 'empty' || kind === 'dead' ? 'free' : 'busy';
}

/** Check admission without a lock attempt. The real run must still acquire the lock. */
export function inspectProxyUpdateAdmission(devflowDir: string): 'free' | 'busy' | 'unverified' | 'root-writable' | 'lock-io' {
  try {
    const root = fs.lstatSync(devflowDir);
    if (!isOwnDirectory(root)) return isDirectoryOwnedByUser(root) ? 'root-writable' : 'unverified';
    const { kind } = inspect(join(devflowDir, PROXY_UPDATE_LOCK_NAME));
    if (kind === 'unverified') return kind;
    return kind === 'busy' || kind === 'pending' ? 'busy' : 'free';
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? 'free' : 'lock-io';
  }
}

/** @D-UPDATE-LOCK A stale-break directory can still contain a live or unverifiable holder. */
export function isRemovableMovedProxyLock(devflowDir: string, name: string): boolean {
  if (!name.startsWith(PROXY_UPDATE_LOCK_STALE_PREFIX) || name.includes('/') || name.includes('\\')) return false;
  const { kind } = inspect(join(devflowDir, name), () => false);
  return kind === 'empty' || kind === 'dead';
}

export function canRemoveMovedProxyLock(handle: ProxyUpdateLock, name: string): boolean {
  return handle.stillHeld() && isRemovableMovedProxyLock(handle.devflowDir, name);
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

function removeLock(dir: string, removeHolder = true): LockRefusal | null {
  if (removeHolder) {
    try {
      scanLockDir(dir, (entry) => {
        if (isLockArtifact(entry)) removeFile(join(dir, entry.name));
        return true;
      });
    } catch { /* Still release the holder if the scan failed. */ }
    const path = join(dir, HOLDER);
    try { fs.unlinkSync(path); } catch (err) {
      const code = errorCode(err) ?? 'UNKNOWN';
      if (code !== 'ENOENT') return { ok: false, error: 'refused', path, code };
    }
  }
  try { fs.rmdirSync(dir); } catch (err) {
    const code = errorCode(err) ?? 'UNKNOWN';
    if (code !== 'ENOENT') return { ok: false, error: 'refused', path: dir, code };
  }
  return null;
}

function createError(err: unknown, path: string): LockFailure {
  const code = errorCode(err);
  if (HAS_NO_FILE_OWNER && (code === 'EPERM' || code === 'EBUSY')) return { ok: false, error: 'refused', path, code };
  return { ok: false, error: code === 'EEXIST' || code === 'ENOENT' ? 'busy' : 'lock-io' };
}

function writeNewHolder(dir: string, entry: fs.Stats, target: 'holder' | 'temp'): LockResult<HeldEntry> {
  let path = join(dir, HOLDER);
  let created = false;
  try {
    const token = randomBytes(16).toString('hex');
    if (target === 'temp') path = join(dir, `${HOLDER_TEMP_PREFIX}${token}`);
    const fd = fs.openSync(path, 'wx', 0o600);
    created = true;
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, `${process.pid} ${token}`);
    } finally {
      fs.closeSync(fd);
    }
    return { ok: true, value: { token, entry } };
  } catch (err) {
    const failure = createError(err, path);
    if (!created) return failure;
    if (matchesDirectory(dir, entry)) removeFile(path);
    return failure.error === 'refused' ? failure : { ok: false, error: 'lock-io' };
  }
}

function breakDead(dir: string, seen: Extract<LockState, { kind: 'dead' }>): LockResult<HeldEntry> {
  if (!matchesDirectory(dir, seen.entry)) return { ok: false, error: 'busy' };
  const next = writeNewHolder(dir, seen.entry, 'temp');
  if (!next.ok) return next;
  const source = join(dir, `${HOLDER_TEMP_PREFIX}${next.value.token}`);
  const path = join(dir, HOLDER);
  let refusedPath = seen.claim;
  try {
    // Publish a complete claim exclusively. Keep it until release: only its owner's death permits a successor.
    fs.linkSync(source, seen.claim);
    refusedPath = path;
    const file = readOwnFileSync(path, HOLDER_POLICY);
    const current = file.kind === 'ok' ? parseHolder(file.bytes) : null;
    if (current?.token !== seen.holder.token || current.pid !== seen.holder.pid ||
        !isDead(current.pid) || !matchesDirectory(dir, seen.entry)) return { ok: false, error: 'busy' };
    fs.renameSync(source, path);
    return next;
  } catch (err) {
    const failure = createError(err, refusedPath);
    if (failure.error === 'refused' && refusedPath === path && matchesDirectory(dir, seen.entry)) {
      const owner = readClaim(seen.claim);
      if (owner && owner !== 'absent' && owner.pid === process.pid && owner.token === next.value.token) removeFile(seen.claim);
    }
    return failure;
  } finally {
    if (matchesDirectory(dir, seen.entry)) removeFile(source);
  }
}

function createLock(dir: string): LockResult<HeldEntry> {
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    return createError(err, dir);
  }
  try {
    const entry = fs.lstatSync(dir);
    if (!isOwnDirectory(entry)) return { ok: false, error: 'unverified' };
    const result = writeNewHolder(dir, entry, 'holder');
    if (!result.ok && (result.error === 'lock-io' || result.error === 'refused') && matchesDirectory(dir, entry)) removeEmptyLock(dir);
    return result;
  } catch {
    return { ok: false, error: 'lock-io' };
  }
}

function acquire(dir: string, allowEmptyBreak: boolean): LockResult<HeldEntry> {
  const first = createLock(dir);
  if (first.ok) return first;
  // Inspect after a refused mkdir, not after a refused holder write.
  if (first.error !== 'busy' && (first.error !== 'refused' || first.path !== dir)) return first;
  const seen = inspect(dir);
  switch (seen.kind) {
    case 'absent': return first.error === 'refused' ? first : createLock(dir);
    case 'dead': return breakDead(dir, seen);
    case 'empty': return allowEmptyBreak && matchesDirectory(dir, seen.entry)
      ? writeNewHolder(dir, seen.entry, 'holder') : first;
    case 'pending': return first;
    case 'busy': return { ok: false, error: 'busy' };
    case 'unverified': return first.error === 'refused' ? first : { ok: false, error: 'unverified' };
    default: return seen satisfies never;
  }
}

/**
 * @D-UPDATE-LOCK Use one outer lock per operation. Check the handle before each write.
 * Keep the folder in place during a stale break. Claim the dead token before an atomic holder file replacement.
 * Return Result types for lock and callback failures. Never throw.
 */
export function withProxyUpdateLock<T>(
  devflowDir: string, options: LockOptions, work: (lock: ProxyUpdateLock) => T | Promise<T>,
): Promise<LockResult<T>> {
  return withProxyLock(devflowDir, PROXY_UPDATE_LOCK_NAME, options, work);
}

export type LockOptions = { readonly wait: 'none' | 'bounded'; readonly requireRelease?: true }
  | { readonly wait: 'extended'; readonly waitMs: number; readonly onBusy: () => void };

/** @D-RELAY-SKEW-RESTART The holder file prevents the hook from removing a live handover lock. */
export function withProxySpawnLock<T>(outer: ProxyUpdateLock, work: (stillHeld: () => boolean) => T | Promise<T>): Promise<LockResult<T>> {
  if (!outer.stillHeld()) return Promise.resolve({ ok: false, error: 'unverified' });
  return withProxyLock(outer.devflowDir, PROXY_SPAWN_LOCK_NAME, { wait: 'none' }, inner =>
    work(() => outer.stillHeld() && inner.stillHeld()));
}

export function peekProxySpawnLock(devflowDir: string): 'free' | 'busy' | 'abandoned' {
  const { kind } = inspect(join(devflowDir, PROXY_SPAWN_LOCK_NAME));
  if (kind === 'absent') return 'free';
  return kind === 'dead' ? 'abandoned' : 'busy';
}

async function withProxyLock<T>(
  devflowDir: string, name: typeof PROXY_UPDATE_LOCK_NAME | typeof PROXY_SPAWN_LOCK_NAME,
  options: LockOptions, work: (lock: ProxyUpdateLock) => T | Promise<T>,
): Promise<LockResult<T>> {
  try {
    const root = resolve(devflowDir);
    const rootEntry = fs.lstatSync(root);
    if (!isOwnDirectory(rootEntry)) {
      return { ok: false, error: isDirectoryOwnedByUser(rootEntry) ? 'root-writable' : 'unverified' };
    }
    const dir = join(root, name);
    const waitMs = options.wait === 'extended' ? options.waitMs : PROXY_LOCK_WAIT_MS;
    if (!Number.isSafeInteger(waitMs) || waitMs < 0) return { ok: false, error: 'lock-io' };
    const retries = options.wait === 'none' ? 0 : Math.ceil(waitMs / PROXY_LOCK_POLL_MS);
    const normalRetries = PROXY_LOCK_WAIT_MS / PROXY_LOCK_POLL_MS;
    let announced = false;
    let failure: LockFailure = { ok: false, error: 'busy' };
    for (let attempt = 0; attempt <= retries; attempt++) {
      const result = acquire(dir, name === PROXY_UPDATE_LOCK_NAME);
      if (!result.ok) {
        if (failure.error !== 'refused' || result.error !== 'busy') failure = result;
        const { error } = failure;
        if (error === 'lock-io' || attempt === retries) break;
        // Give temporary failures time to clear. Extend the wait only on busy.
        if (error !== 'busy' && attempt >= normalRetries) break;
        if (error === 'busy' && options.wait === 'extended' && !announced) {
          options.onBusy();
          announced = true;
        }
        const delay = Math.min(waitMs - attempt * PROXY_LOCK_POLL_MS, PROXY_LOCK_POLL_MS);
        await new Promise<void>((resolve) => setTimeout(resolve, delay));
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
      let answer: LockResult<T>;
      try {
        answer = { ok: true, value: await work(handle) };
      } catch {
        answer = { ok: false, error: 'work-failed' };
      }
      active = false;
      if (!stillHeld()) return answer;
      let release = removeLock(dir);
      if (options.wait === 'extended' || !options.requireRelease) return answer;
      const releaseRetries = options.wait === 'bounded' ? normalRetries : 0;
      for (let attempt = 0; release !== null && attempt < releaseRetries; attempt++) {
        await new Promise<void>(resolve => setTimeout(resolve, PROXY_LOCK_POLL_MS));
        const needsHolder = release.path !== dir;
        if (needsHolder ? !stillHeld() : !matchesDirectory(dir, entry)) break;
        release = removeLock(dir, needsHolder);
      }
      return release ?? answer;
    }
    return failure;
  } catch {
    return { ok: false, error: 'lock-io' };
  }
}
