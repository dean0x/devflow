'use strict';

const { lstatSync } = require('node:fs');
const { join } = require('node:path');

const IF_ABSENT = { throwIfNoEntry: false };
const VERSION = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?![\s\S])/u;
const NODE_VERSION = /^(\d+)\.(\d+)\.\d+(?![\s\S])/u;

// For each new pin, check what it keeps, sends and costs. Use the next number if any of these change.
const ARCHIVE_TERMS = new Map([
  ['0.2.0', 1], ['0.2.2', 1], ['0.2.3', 1], ['0.2.5', 1],
  ['0.4.0', 2], ['0.5.0', 2],
]);

function archiveTermsNumber(version) {
  return ARCHIVE_TERMS.get(version);
}

function compareArchiveTerms(saved, candidate) {
  if (saved === candidate) return 'same';
  const savedTerms = archiveTermsNumber(saved);
  const candidateTerms = archiveTermsNumber(candidate);
  if (savedTerms === undefined || candidateTerms === undefined) return 'unknown';
  if (savedTerms === candidateTerms) return 'same';
  return candidateTerms > savedTerms ? 'higher' : 'lower';
}

function isArchiveVersion(value) {
  return typeof value === 'string' && value.length <= 128 && VERSION.test(value);
}

function checkArchivePlatform(runtime = { platform: process.platform, nodeVersion: process.versions.node }) {
  if (runtime.platform !== 'darwin' && runtime.platform !== 'linux') return { ok: false, error: 'UNSUPPORTED_PLATFORM' };
  const node = NODE_VERSION.exec(runtime.nodeVersion);
  if (node === null || Number(node[1]) < 22 || (Number(node[1]) === 22 && Number(node[2]) < 22)) {
    return { ok: false, error: 'UNSUPPORTED_NODE' };
  }
  return { ok: true, value: undefined };
}

function checkArchiveRuntime(binPath, runtime) {
  const platform = checkArchivePlatform(runtime);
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

function checkInstalledArchive(devflowDir, version) {
  const found = inspectBundlePath(devflowDir, version);
  return found.ok ? checkArchiveRuntime(found.value) : found;
}

module.exports = {
  archiveTermsNumber, compareArchiveTerms, isArchiveVersion, checkArchivePlatform, checkArchiveRuntime, inspectBundlePath, checkInstalledArchive,
};
