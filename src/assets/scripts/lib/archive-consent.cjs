'use strict';

const fs = require('node:fs');
const { isUtf8 } = require('node:buffer');
const { isAbsolute, join, normalize } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { compareArchiveTerms } = require('./archive-runtime.cjs');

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

function privateDirectory(stat) {
  return stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o7777) === 0o700;
}

function privateFile(stat) {
  return stat.isFile() && stat.uid === process.getuid?.() && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600;
}

function readConsent(devflowDir, includeRevision = false) {
  try {
    if (fs.lstatSync(devflowDir, { throwIfNoEntry: false })?.isSymbolicLink()) return invalid;
    const parent = fs.lstatSync(join(devflowDir, 'archive'), { throwIfNoEntry: false });
    if (parent === undefined) return missing;
    if (!privateDirectory(parent)) return invalid;
    const path = consentPath(devflowDir);
    const before = fs.lstatSync(path, { throwIfNoEntry: false });
    if (before === undefined) return missing;
    if (!privateFile(before) || before.size > MAX_BYTES) return invalid;
    const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!privateFile(stat) || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > MAX_BYTES) return invalid;
      const bytes = Buffer.alloc(stat.size + 1);
      if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== stat.size) return invalid;
      const parsed = parseBytes(bytes.subarray(0, stat.size));
      if (!includeRevision || !parsed.ok) return parsed;
      return { ok: true, value: { ...parsed.value, revision: `${stat.dev}:${stat.ino}:${stat.ctimeMs}` } };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return invalid;
  }
}

function readConsentSnapshot(devflowDir) {
  return readConsent(devflowDir, true);
}

function projectHasConsent(consent, key, now = new Date()) {
  const entry = Object.hasOwn(consent.projects, key) ? consent.projects[key] : undefined;
  return entry?.state === 'on' && Date.parse(entry.at) <= now.getTime();
}

function archiveConsentIsOn(consent) {
  return consent.all || Object.values(consent.projects).some(({ state }) => state === 'on');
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

const CONSENT_LOCK_STALE_MS = 60_000;
const consentLockPath = dir => join(dir, 'consent.lock');
const canLock = (root, dir) => fs.lstatSync(root).isDirectory() && privateDirectory(fs.lstatSync(dir));

/** Check whether an immediate attempt can take the lock. Do not wait or change it. */
function consentLockBlocker(devflowDir) {
  const dir = join(devflowDir, 'archive');
  const lock = consentLockPath(dir);
  try {
    if (!canLock(devflowDir, dir)) return 'INVALID_CONSENT';
    const stat = fs.lstatSync(lock, { throwIfNoEntry: false });
    if (stat === undefined) return undefined;
    if (!stat.isDirectory() || Date.now() - stat.mtimeMs <= CONSENT_LOCK_STALE_MS) return 'LOCK_BUSY';
    const entries = fs.opendirSync(lock, { bufferSize: 1 });
    try { return entries.readSync() === null ? undefined : 'LOCK_BUSY'; }
    finally { entries.closeSync(); }
  } catch {
    return 'WRITE_FAILED';
  }
}

/** A stale lock can pass to another writer. Keep its inode open so its number cannot be reused. */
function acquireConsentLock(devflowDir) {
  const dir = join(devflowDir, 'archive');
  const lock = consentLockPath(dir);
  try {
    if (!canLock(devflowDir, dir)) return invalid;
    const { acquireMkdirLock, releaseLock } = require('../hooks/lib/mkdir-lock.cjs');
    if (!acquireMkdirLock(lock, 2000, CONSENT_LOCK_STALE_MS)) return { ok: false, error: 'LOCK_BUSY' };
    const fd = fs.openSync(lock, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    function stillHeld() {
      try {
        const held = fs.fstatSync(fd);
        const current = fs.lstatSync(lock);
        return current.dev === held.dev && current.ino === held.ino;
      } catch {
        return false;
      }
    }
    function release() {
      if (stillHeld()) releaseLock(lock);
      fs.closeSync(fd);
    }
    return { ok: true, value: { stillHeld, release } };
  } catch {
    return { ok: false, error: 'WRITE_FAILED' };
  }
}

function publish(devflowDir, consent, stillHeld, previous, maxBytes, includeRevision) {
  if (!validConsent(consent)) return { ok: false, error: 'INVALID_CHANGE' };
  const text = `${JSON.stringify(consent)}\n`;
  if (Buffer.byteLength(text) > maxBytes) return { ok: false, error: 'INVALID_CHANGE' };
  const path = consentPath(devflowDir);
  const temp = `${path}.${defaults.randomId()}.tmp`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, text);
    } finally {
      fs.closeSync(fd);
    }
    // A manual edit or removal does not take our lock.
    const same = isDeepStrictEqual(readConsent(devflowDir, includeRevision), previous);
    if (!same || !stillHeld()) {
      fs.unlinkSync(temp);
      return { ok: false, error: same ? 'LOCK_BUSY' : 'CONSENT_CHANGED' };
    }
    fs.renameSync(temp, path);
  } catch {
    try { fs.unlinkSync(temp); } catch { /* The consent file was not replaced. */ }
    return { ok: false, error: 'WRITE_FAILED' };
  }
  return null;
}

function change(devflowDir, transform, { createWith, version, replaceInvalid = false, maxBytes = MAX_BYTES, guard, grantKey } = {}) {
  // All mutations re-read under the lock. Only an explicit yes can replace an invalid file.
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
      const includeRevision = guard !== undefined;
      const read = readConsent(devflowDir, includeRevision);
      if (guard) {
        if (!read.ok) return read;
        if (!guard(read.value)) return { ok: false, error: 'CONSENT_CHANGED' };
      }
      if (!read.ok && !replaceInvalid) return read;
      const old = read.ok && read.value.kind === 'valid' ? read.value.consent : undefined;
      if (old === undefined && createWith === undefined) return unchanged;
      const base = old ?? { v: 1, all: false, bundle: createWith, projects: {} };
      const bundle = version ?? base.bundle;
      const comparison = compareArchiveTerms(base.bundle, bundle);
      if (comparison === 'lower' || comparison === 'unknown') return { ok: false, error: 'TERMS_CHANGED' };
      const result = transform(base, bundle);
      if (!result.ok) return result;
      if (result.value === old) return unchanged;
      const grant = grantKey === undefined ? undefined : result.value.projects[grantKey];
      const grantId = grant?.state === 'on' && base.projects[grantKey]?.id !== grant.id ? grant.id : undefined;
      return publish(devflowDir, result.value, lock.value.stillHeld, read, maxBytes, includeRevision) ?? {
        ok: true, value: { changed: true, resetInvalid: !read.ok, ...(grantId === undefined ? {} : { grantId }) },
      };
    } finally {
      lock.value.release();
    }
  } catch {
    return { ok: false, error: 'WRITE_FAILED' };
  }
}

function machineYes(devflowDir, version, deps = defaults) {
  if (!bundleText(version)) return { ok: false, error: 'INVALID_CHANGE' };
  return change(devflowDir, (base, bundle) => {
    const project = deps.projectGrant;
    if (project !== undefined && !projectKey(project.key)) return { ok: false, error: 'INVALID_CHANGE' };
    const blocked = project !== undefined && !project.check(bundle);
    const off = Object.entries(base.projects).filter(([key, entry]) => entry.state === 'off' && (!blocked || key !== project.key));
    const projects = Object.fromEntries(off.map(([key]) => [key, newEntry('on', deps)]));
    if (blocked && deps.keepProjectOff?.()) {
      const prior = base.projects[project.key];
      if (prior === undefined) projects[project.key] = newEntry('no', deps);
      else if (prior.state !== 'no') projects[project.key] = { ...prior, state: 'no' };
    }
    if (base.all && base.bundle === bundle && Object.keys(projects).length === 0) return { ok: true, value: base };
    return { ok: true, value: { ...base, all: true, bundle, projects: { ...base.projects, ...projects } } };
  }, { createWith: version, version, replaceInvalid: true, maxBytes: MAX_GRANT_BYTES, grantKey: deps.projectGrant?.key });
}

function recommendedYes(devflowDir, version, expected) {
  if (!bundleText(version)) return { ok: false, error: 'INVALID_CHANGE' };
  return change(devflowDir, (base, bundle) => ({ ok: true, value: { ...base, all: true, bundle } }), {
    createWith: version, version, maxBytes: MAX_GRANT_BYTES,
    guard: current => isDeepStrictEqual(current, expected) &&
      (current.kind === 'missing' || Object.keys(current.consent.projects).length === 0),
  });
}

function machineOff(devflowDir, refreshRevision = false) {
  return change(devflowDir, base => {
    const on = Object.entries(base.projects).filter(([, entry]) => entry.state === 'on');
    if (!refreshRevision && !base.all && on.length === 0) return { ok: true, value: base };
    const stopped = Object.fromEntries(on.map(([key, entry]) => [key, { ...entry, state: 'off' }]));
    return { ok: true, value: { ...base, all: false, projects: { ...base.projects, ...stopped } } };
  });
}

function projectChange(devflowDir, key, state, version, deps, automatic = false) {
  if (!projectKey(key)) return { ok: false, error: 'INVALID_CHANGE' };
  const explicitYes = state === 'on' && !automatic;
  return change(devflowDir, (base, bundle) => {
    const prior = Object.hasOwn(base.projects, key) ? base.projects[key] : undefined;
    if (automatic && (!base.all || prior !== undefined)) return { ok: true, value: base };
    if (state === 'no' && deps.expectedGrantId !== undefined && (prior?.state !== 'on' || prior.id !== deps.expectedGrantId)) {
      return { ok: true, value: base };
    }
    if (state === 'on' && deps.check !== undefined && !deps.check(bundle)) {
      return { ok: false, error: 'GRANT_BLOCKED' };
    }
    if (prior?.state === state && bundle === base.bundle) return { ok: true, value: base };
    const entry = prior && (state === 'no' || prior.state === state)
      ? { ...prior, state }
      : newEntry(state, deps);
    return { ok: true, value: { ...base, bundle, projects: { ...base.projects, [key]: entry } } };
  }, {
    createWith: version, version: explicitYes ? version : undefined, replaceInvalid: explicitYes,
    maxBytes: state === 'on' ? MAX_GRANT_BYTES : MAX_BYTES,
    grantKey: state === 'on' && deps.check !== undefined ? key : undefined,
  });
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
  return change(devflowDir, (base, bundle) => {
    if (!archiveConsentIsOn(base)) return { ok: true, value: base };
    if (expectedVersion !== undefined && base.bundle !== expectedVersion) return { ok: false, error: 'CONSENT_CHANGED' };
    return { ok: true, value: base.bundle === bundle ? base : { ...base, bundle } };
  }, { version });
}

module.exports = {
  consentPath, readConsent, readConsentSnapshot, acquireConsentLock, consentLockBlocker,
  archiveConsentIsOn, projectHasConsent, listProjects,
  machineYes, recommendedYes, machineOff, projectYes,
  projectOff, projectForbidden, automaticYes, setBundleVersion,
};
