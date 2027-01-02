// src/assets/scripts/hooks/lib/mkdir-lock.cjs
//
// Shared mkdir-based locking helpers for a CJS script that needs exclusive access to a
// shared resource: the consent file of the session archive takes this lock.
//
// DESIGN: mkdir is atomic on POSIX — the kernel guarantees that only one caller
// succeeds on a given path. On EEXIST we check staleness (mtime > staleMs) and
// break the lock if it is stale, then retry with a 50 ms idle sleep between attempts.
// Uses Atomics.wait when available (true CPU-idle blocking) or execSync('sleep 0.05')
// as the idle fallback in restricted worker environments where SharedArrayBuffer is
// unavailable. The fallback is allocated/looked-up once at module load to avoid
// per-iteration overhead.

'use strict';

const fs = require('fs');
const { execSync } = require('child_process');

// D001: Hoist SharedArrayBuffer/Int32Array allocation to module scope so the
// Atomics.wait path never allocates per retry iteration. In environments where
// SharedArrayBuffer is unavailable (restricted worker contexts) we fall back to
// execSync('sleep 0.05') which is truly idle — no busy-wait.
/** @type {Int32Array | null} */
const _atomicsBuf = (() => {
  try { return new Int32Array(new SharedArrayBuffer(4)); } catch { return null; }
})();

/**
 * Sleep for ~50 ms in a truly-idle, CPU-friendly way.
 * Prefers Atomics.wait (zero-overhead blocking) when SharedArrayBuffer is available.
 * Falls back to execSync('sleep 0.05') in restricted contexts (e.g. background hook workers).
 * Never busy-waits.
 *
 * @returns {void}
 */
function _idleSleep50() {
  if (_atomicsBuf !== null) {
    Atomics.wait(_atomicsBuf, 0, 0, 50);
  } else {
    execSync('sleep 0.05');
  }
}

/**
 * Acquire a mkdir-based lock. Returns true on success, false on timeout.
 *
 * Stale-break window: a lock directory older than `staleMs`
 * (default 60 s) is forcibly removed and the caller retries. This protects against
 * crashed holders but creates a narrow TOCTOU window: if a holder is actively
 * working and takes longer than the window, its lock can be stolen, so a holder must
 * finish well inside it.
 *
 * A stale lock that cannot be removed (it holds files, it is not a directory, or its
 * folder refuses the rmdir) is waited on like a live one, so `timeoutMs` bounds the
 * loop: with a timeout of 0 the call answers false at once.
 *
 * @param {string} lockDir - path to lock directory
 * @param {number} [timeoutMs=30000] - max wait in milliseconds
 * @param {number} [staleMs=60000] - age after which lock is considered stale
 * @returns {boolean}
 */
function acquireMkdirLock(lockDir, timeoutMs = 30000, staleMs = 60000) {
  const start = Date.now();
  const windows = process.platform === 'win32';
  // Allow one immediate retry after removal of a stale lock, even with a zero timeout.
  for (let attempt = 0; !windows || attempt < 2 + Math.ceil(timeoutMs / 50); attempt++) {
    try {
      fs.mkdirSync(lockDir, { recursive: false });
      return true;
    } catch (err) {
      if (err.code !== 'EEXIST' && (!windows || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code))) throw err;
      if (err.code === 'EEXIST') try {
        const stat = fs.statSync(lockDir);
        const age = Date.now() - stat.mtimeMs;
        if (age > staleMs && breakStaleLock(lockDir)) continue;
      } catch { /* lock gone between check and stat */ }
      if (Date.now() - start >= timeoutMs || (windows && attempt * 50 >= timeoutMs)) return false;
      _idleSleep50();
    }
  }
  return false;
}

/**
 * Remove a stale lock directory. True when it is gone (removed here, or already
 * removed by another process); false when the rmdir failed for any other reason.
 *
 * @param {string} lockDir
 * @returns {boolean}
 */
function breakStaleLock(lockDir) {
  try {
    fs.rmdirSync(lockDir);
    return true;
  } catch (err) {
    return Boolean(err) && err.code === 'ENOENT';
  }
}

/**
 * Release a mkdir-based lock. No-op if already released.
 *
 * @param {string} lockDir
 */
function releaseLock(lockDir) {
  try { fs.rmdirSync(lockDir); } catch { /* already released */ }
}

module.exports = { acquireMkdirLock, releaseLock };
