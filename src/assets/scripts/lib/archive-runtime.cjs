'use strict';

const { createHash } = require('node:crypto');
const { lstatSync } = require('node:fs');
const { join, win32 } = require('node:path');

const IF_ABSENT = { throwIfNoEntry: false };
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*))?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?![\s\S])/u;
const NODE_VERSION = /^(\d+)\.(\d+)\.\d+(?![\s\S])/u;

function isArchiveVersion(value) {
  return typeof value === 'string' && value.length <= 128 && VERSION.test(value);
}

const MIN_WINDOWS_VERSION = '0.6.0-beta.1';
const [, minMajor, minMinor, minPatch, minPre] = VERSION.exec(MIN_WINDOWS_VERSION);
const [minTag, minRevision] = minPre.split('.');
function supportsWindows(version) {
  if (!isArchiveVersion(version)) return false;
  const [, major, minor, patch, pre] = VERSION.exec(version);
  const parts = pre?.split('.') ?? [];
  if ([major, minor, patch, ...parts].some(part => /^0\d+$/u.test(part))) return false;
  const diff = Number(major) - Number(minMajor) || Number(minor) - Number(minMinor) || Number(patch) - Number(minPatch);
  if (diff !== 0 || pre === undefined) return diff >= 0;
  const [tag, revision] = parts;
  if (tag !== minTag) return !/^\d+$/u.test(tag) && tag > minTag;
  return revision !== undefined && (!/^\d+$/u.test(revision) || Number(revision) >= Number(minRevision));
}

const isWindows = (platform = process.platform) => platform === 'win32';
function checkArchivePlatform(version, runtime = { platform: process.platform, nodeVersion: process.versions.node }) {
  const windows = isWindows(runtime.platform);
  if (!windows && runtime.platform !== 'darwin' && runtime.platform !== 'linux') return { ok: false, error: 'UNSUPPORTED_PLATFORM' };
  const node = NODE_VERSION.exec(runtime.nodeVersion);
  if (node === null || Number(node[1]) < 22 || (Number(node[1]) === 22 && Number(node[2]) < 22)) {
    return { ok: false, error: 'UNSUPPORTED_NODE' };
  }
  if (windows && !supportsWindows(version)) return { ok: false, error: 'UNSUPPORTED_PLATFORM' };
  return { ok: true, value: undefined };
}

function checkArchiveRuntime(binPath, runtime, version) {
  const platform = checkArchivePlatform(version, runtime);
  if (!platform.ok) return platform;
  try {
    if (binPath !== undefined && lstatSync(binPath, IF_ABSENT)?.isFile()) return { ok: true, value: binPath };
  } catch {
    // An unreadable path is not a usable bin.
  }
  return { ok: false, error: 'MISSING_BIN' };
}

/** Check each component below HOME before Node resolves the module path. */
function inspectBundlePath(devflowDir, version) {
  const archiveDir = join(devflowDir, 'archive');
  const versionDir = isArchiveVersion(version) ? join(archiveDir, version) : undefined;
  const dirs = versionDir === undefined ? [devflowDir, archiveDir] : [devflowDir, archiveDir, versionDir];
  try {
    for (const dir of dirs) {
      const stat = lstatSync(dir, IF_ABSENT);
      if (stat?.isSymbolicLink()) return { ok: false, error: { code: 'SYMBOLIC_LINK', path: dir } };
      if (!stat?.isDirectory()) return { ok: true, value: undefined };
    }
    const bin = versionDir !== undefined && lstatSync(join(versionDir, 'package.json'), IF_ABSENT)?.isFile()
      ? join(versionDir, 'bin.js') : undefined;
    return { ok: true, value: bin };
  } catch {
    return { ok: true, value: undefined };
  }
}

function checkInstalledArchive(devflowDir, version, runtime) {
  const found = inspectBundlePath(devflowDir, version);
  return found.ok ? checkArchiveRuntime(found.value, runtime, version) : found;
}

const hasOwner = stat => stat.uid === process.getuid?.();
const isPrivateDirectory = stat => stat.isDirectory() && (isWindows() || (hasOwner(stat) && (stat.mode & 0o7777) === 0o700));
const isPrivateFile = stat => stat.isFile() && (isWindows() ? stat.nlink === 1n : hasOwner(stat) && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600);
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
function stamp(path) {
  const stat = lstatSync(path, { ...IF_ABSENT, bigint: true });
  return stat && (stat.isDirectory() ? `${stat.dev}:${stat.ino}` : `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}`);
}
function watchPaths(...paths) {
  const before = isWindows() && paths.map(stamp);
  return () => !before || paths.every((path, i) => before[i] === stamp(path));
}
function whileBusy(run, ...paths) {
  if (!isWindows()) return run();
  const unchanged = watchPaths(...paths);
  let remaining = 500;
  for (let delay = 5; remaining > 0; delay = Math.min(2 * delay, 50)) {
    try { return run(); } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) throw error;
      const pause = Math.min(delay, remaining);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause);
      remaining -= pause;
      if (!unchanged()) throw error;
    }
  }
  return run();
}
const gitPathToNative = (path, platform) => isWindows(platform) ? win32.normalize(path.replace(/^\/([a-z])(?:\/|$)/iu, '$1:/')) : path;
function windowsArchiveKeyFolder(key, home) {
  const name = createHash('sha256').update(key.toLowerCase(), 'utf8').digest('hex').slice(0, 32);
  return win32.join(home, 'AppData', 'Local', 'dean0x-archive', name);
}
module.exports = { isArchiveVersion, checkArchivePlatform, checkArchiveRuntime, inspectBundlePath, checkInstalledArchive,
  isWindows, isPrivateDirectory, isPrivateFile, sameFile, watchPaths, whileBusy, gitPathToNative, windowsArchiveKeyFolder };
