'use strict';

const fs = require('node:fs');
const { isUtf8 } = require('node:buffer');
const { isAbsolute, join, normalize } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { isWindows, isPrivateDirectory: privateDirectory, isPrivateFile: privateFile, sameFile, watchPaths, whileBusy } = require('./archive-runtime.cjs');

const MAX_BYTES = 256 * 1024;
const MAX_GRANT_BYTES = MAX_BYTES - 16 * 1024; // Keep room for an off: each project can add one byte.
const CONTROL = /[\x00-\x1f\x7f-\x9f]/u;
const ID = /^[A-Za-z0-9_-]{16,128}(?![\s\S])/u;
const invalid = { ok: false, error: 'INVALID_CONSENT' };
const missing = { ok: true, value: { kind: 'missing' } };
const unchanged = { ok: true, value: { changed: false, resetInvalid: false } };

function consentPath(devflowDir) {
  return join(devflowDir, 'archive', 'consent.json');
}

function exactKeys(value, keys) {
  return record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function record(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function projectKey(value) {
  return typeof value === 'string' && isAbsolute(value) && normalize(value) === value && !CONTROL.test(value);
}

function bundleText(value) {
  return typeof value === 'string' && value.length > 0 && !CONTROL.test(value);
}

function utcTime(value) {
  if (typeof value !== 'string' || value.length !== 24) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : undefined;
}

function validEntry(entry) {
  return exactKeys(entry, ['state', 'id', 'at']) &&
    (entry.state === 'on' || entry.state === 'off' || entry.state === 'no') &&
    typeof entry.id === 'string' && ID.test(entry.id) && utcTime(entry.at) !== undefined;
}

function validConsent(value) {
  return exactKeys(value, ['v', 'all', 'bundle', 'projects']) && value.v === 1 &&
    typeof value.all === 'boolean' && bundleText(value.bundle) && record(value.projects) &&
    Object.entries(value.projects).every(([key, entry]) => projectKey(key) && validEntry(entry));
}

function parseBytes(bytes) {
  if (!isUtf8(bytes)) return invalid;
  const text = bytes.toString('utf8');
  const consent = JSON.parse(text);
  if (!validConsent(consent)) return invalid;
  // The shape is exact. Count the original key tokens to reject duplicates that JSON.parse hid.
  let remaining = 4 + 4 * Object.keys(consent.projects).length;
  for (const token of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"\s*(:)?/gu)) {
    if (token[1] !== undefined && --remaining < 0) return invalid;
  }
  return remaining === 0 ? { ok: true, value: { kind: 'valid', consent } } : invalid;
}

const ifPresent = () => ({ throwIfNoEntry: false, bigint: isWindows() });
function sameArchiveDirectory(devflowDir, parent) {
  const folder = fs.lstatSync(join(devflowDir, 'archive'), { bigint: true });
  return folder.isDirectory() && sameFile(parent, folder) && fs.lstatSync(devflowDir).isDirectory();
}

function readConsent(devflowDir) {
  try {
    if (fs.lstatSync(devflowDir, { throwIfNoEntry: false })?.isSymbolicLink()) return invalid;
    const parent = fs.lstatSync(join(devflowDir, 'archive'), ifPresent());
    if (parent === undefined) return missing;
    if (!privateDirectory(parent)) return invalid;
    const path = consentPath(devflowDir);
    const before = fs.lstatSync(path, ifPresent());
    if (before === undefined) return missing;
    if (!privateFile(before) || before.size > MAX_BYTES) return invalid;
    const windows = isWindows();
    const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = windows ? fs.fstatSync(fd, { bigint: true }) : fs.fstatSync(fd);
      if (!privateFile(stat) || !sameFile(stat, before) || stat.size > MAX_BYTES) return invalid;
      const current = windows ? fs.lstatSync(path, { bigint: true }) : before;
      if (windows && (!privateFile(current) || !sameFile(stat, current) || current.size !== stat.size ||
          !sameArchiveDirectory(devflowDir, parent))) return invalid;
      const size = Number(stat.size);
      const bytes = Buffer.alloc(size + 1);
      if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== size) return invalid;
      return parseBytes(bytes.subarray(0, size));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return invalid;
  }
}

function projectHasConsent(consent, key, now = new Date()) {
  const entry = Object.hasOwn(consent.projects, key) ? consent.projects[key] : undefined;
  return entry?.state === 'on' && Date.parse(entry.at) <= now.getTime();
}

function listProjects(devflowDir) {
  const result = readConsent(devflowDir);
  if (!result.ok) return result;
  return { ok: true, value: result.value.kind === 'valid' ? Object.entries(result.value.consent.projects) : [] };
}

const defaults = {
  now: () => new Date(),
  randomId: () => require('node:crypto').randomUUID(),
};

function newEntry(state, { now = defaults.now, randomId = defaults.randomId }) {
  return { state, id: randomId(), at: now().toISOString() };
}

/** A stale lock can pass to another writer. Keep its inode open so its number cannot be reused. */
function acquireConsentLock(devflowDir) {
  const dir = join(devflowDir, 'archive');
  const lock = join(dir, 'consent.lock');
  try {
    const windowsStats = isWindows() ? { bigint: true } : undefined;
    if (!fs.lstatSync(devflowDir).isDirectory()) return invalid;
    const parent = fs.lstatSync(dir, windowsStats);
    if (!privateDirectory(parent)) return invalid;
    const { acquireMkdirLock, releaseLock } = require('../hooks/lib/mkdir-lock.cjs');
    if (!acquireMkdirLock(lock, 2000)) return { ok: false, error: 'LOCK_BUSY' };
    const fd = fs.openSync(lock, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    function stillHeld() {
      try {
        const held = fs.fstatSync(fd, windowsStats);
        const current = fs.lstatSync(lock, windowsStats);
        return sameFile(current, held) && (!windowsStats ||
          (held.isDirectory() && current.isDirectory() && sameArchiveDirectory(devflowDir, parent)));
      } catch {
        return false;
      }
    }
    function release() {
      if (windowsStats) {
        let ours;
        try { ours = watchPaths(devflowDir, dir, lock); if (!stillHeld()) return; }
        catch { return; } finally { fs.closeSync(fd); }
        try { whileBusy(() => { if (ours()) fs.rmdirSync(lock); }, lock); }
        catch { /* Leave the lock in place. */ }
        return;
      }
      if (stillHeld()) releaseLock(lock);
      fs.closeSync(fd);
    }
    return { ok: true, value: { stillHeld, release } };
  } catch {
    return { ok: false, error: 'WRITE_FAILED' };
  }
}

function publish(devflowDir, consent, stillHeld, previous, maxBytes) {
  if (!validConsent(consent)) return { ok: false, error: 'INVALID_CHANGE' };
  const text = `${JSON.stringify(consent)}\n`;
  if (Buffer.byteLength(text) > maxBytes) return { ok: false, error: 'INVALID_CHANGE' };
  const path = consentPath(devflowDir);
  const temp = `${path}.${defaults.randomId()}.tmp`;
  const windows = isWindows();
  const fd = fs.openSync(temp, 'wx', 0o600);
  let ownTemp, clearing = false;
  const clear = () => whileBusy(() => { if (!windows || ownTemp?.()) fs.unlinkSync(temp); });
  try {
    try {
      if (!windows) fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, text);
    } finally {
      let opened;
      try {
        if (windows) opened = fs.fstatSync(fd, { bigint: true });
        if (opened && !sameFile(opened, fs.lstatSync(temp, { bigint: true }))) opened = undefined;
      } finally { fs.closeSync(fd); }
      // File times can change when the write handle closes.
      const guard = watchPaths(devflowDir, join(devflowDir, 'archive'), temp);
      if (!windows || (opened && sameFile(opened, fs.lstatSync(temp, { bigint: true })))) ownTemp = guard;
    }
    const unchanged = watchPaths(path);
    const result = whileBusy(() => {
      // A manual edit or removal does not take our lock.
      const same = isDeepStrictEqual(readConsent(devflowDir), previous);
      const current = windows ? fs.lstatSync(path, ifPresent()) : undefined;
      if (!same || !unchanged() || !ownTemp?.()) return { ok: false, error: 'CONSENT_CHANGED' };
      if (!stillHeld()) return { ok: false, error: 'LOCK_BUSY' };
      if (current !== undefined && !privateFile(current)) return invalid;
      fs.renameSync(temp, path);
      return null;
    });
    if (result !== null) { clearing = true; clear(); }
    return result;
  } catch {
    try { if (!windows || !clearing) clear(); } catch { /* The consent file was not replaced. */ }
    return { ok: false, error: 'WRITE_FAILED' };
  }
}

function change(devflowDir, createWith, transform, maxBytes = MAX_BYTES) {
  // Only explicit yes can create or replace a file. All mutations re-read under the lock.
  try {
    const dir = join(devflowDir, 'archive');
    if (createWith !== undefined) {
      if (!fs.lstatSync(devflowDir).isDirectory()) return invalid;
      try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') return { ok: false, error: 'WRITE_FAILED' }; }
    }
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })) return unchanged;
    const lock = acquireConsentLock(devflowDir);
    if (!lock.ok) return lock;
    try {
      const read = readConsent(devflowDir);
      if (!read.ok && createWith === undefined) return read;
      const old = read.ok && read.value.kind === 'valid' ? read.value.consent : undefined;
      if (old === undefined && createWith === undefined) return unchanged;
      const base = old ?? { v: 1, all: false, bundle: createWith, projects: {} };
      const result = transform(base);
      if (!result.ok) return result;
      if (result.value === old) return unchanged;
      return publish(devflowDir, result.value, lock.value.stillHeld, read, maxBytes) ??
        { ok: true, value: { changed: true, resetInvalid: !read.ok } };
    } finally {
      lock.value.release();
    }
  } catch {
    return { ok: false, error: 'WRITE_FAILED' };
  }
}

function machineYes(devflowDir, version, deps = defaults) {
  if (!bundleText(version)) return { ok: false, error: 'INVALID_CHANGE' };
  return change(devflowDir, version, base => {
    const off = Object.entries(base.projects).filter(([, entry]) => entry.state === 'off');
    if (base.all && base.bundle === version && off.length === 0) return { ok: true, value: base };
    const revived = Object.fromEntries(off.map(([key]) => [key, newEntry('on', deps)]));
    return { ok: true, value: { ...base, all: true, bundle: version, projects: { ...base.projects, ...revived } } };
  }, MAX_GRANT_BYTES);
}

function machineOff(devflowDir) {
  return change(devflowDir, undefined, base => {
    const on = Object.entries(base.projects).filter(([, entry]) => entry.state === 'on');
    if (!base.all && on.length === 0) return { ok: true, value: base };
    const stopped = Object.fromEntries(on.map(([key, entry]) => [key, { ...entry, state: 'off' }]));
    return { ok: true, value: { ...base, all: false, projects: { ...base.projects, ...stopped } } };
  });
}

function projectChange(devflowDir, key, state, version, deps, automatic = false) {
  if (!projectKey(key)) return { ok: false, error: 'INVALID_CHANGE' };
  return change(devflowDir, version, base => {
    const prior = Object.hasOwn(base.projects, key) ? base.projects[key] : undefined;
    if (automatic && (!base.all || prior !== undefined)) return { ok: true, value: base };
    const bundle = version ?? base.bundle;
    if (prior?.state === state && bundle === base.bundle) return { ok: true, value: base };
    const entry = prior && (state === 'no' || prior.state === state)
      ? { ...prior, state }
      : newEntry(state, deps);
    return { ok: true, value: { ...base, bundle, projects: { ...base.projects, [key]: entry } } };
  }, state === 'on' ? MAX_GRANT_BYTES : MAX_BYTES);
}

function projectYes(devflowDir, key, version, deps = defaults) {
  if (!bundleText(version)) return { ok: false, error: 'INVALID_CHANGE' };
  return projectChange(devflowDir, key, 'on', version, deps);
}

function projectOff(devflowDir, key, deps = defaults) {
  return projectChange(devflowDir, key, 'no', undefined, deps);
}

function projectForbidden(devflowDir, key, version, deps = defaults) {
  if (version !== undefined && !bundleText(version)) return { ok: false, error: 'INVALID_CHANGE' };
  return projectChange(devflowDir, key, 'no', version, deps);
}

function automaticYes(devflowDir, key, deps = defaults) {
  return projectChange(devflowDir, key, 'on', undefined, deps, true);
}

function setBundleVersion(devflowDir, version, expectedVersion) {
  if (!bundleText(version)) return { ok: false, error: 'INVALID_CHANGE' };
  return change(devflowDir, undefined, base => {
    if (expectedVersion !== undefined && base.bundle !== expectedVersion) return { ok: false, error: 'CONSENT_CHANGED' };
    return { ok: true, value: base.bundle === version ? base : { ...base, bundle: version } };
  });
}

module.exports = {
  consentPath, readConsent, acquireConsentLock, projectHasConsent, listProjects, machineYes, machineOff, projectYes,
  projectOff, projectForbidden, automaticYes, setBundleVersion,
};
