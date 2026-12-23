'use strict';

const { lstatSync } = require('node:fs');
const { join } = require('node:path');

const IF_ABSENT = { throwIfNoEntry: false };
const VERSION = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?![\s\S])/u;
const NODE_VERSION = /^(\d+)\.(\d+)\.\d+(?![\s\S])/u;

function isArchiveVersion(value) {
  return typeof value === 'string' && value.length <= 128 && VERSION.test(value);
}

function checkArchiveRuntime(binPath, runtime = { platform: process.platform, nodeVersion: process.versions.node }) {
  if (runtime.platform !== 'darwin' && runtime.platform !== 'linux') return { ok: false, error: 'UNSUPPORTED_PLATFORM' };
  const node = NODE_VERSION.exec(runtime.nodeVersion);
  if (node === null || Number(node[1]) < 22 || (Number(node[1]) === 22 && Number(node[2]) < 22)) {
    return { ok: false, error: 'UNSUPPORTED_NODE' };
  }
  try {
    if (binPath !== undefined && lstatSync(binPath, IF_ABSENT)?.isFile()) return { ok: true, value: binPath };
  } catch {
    // An unreadable path is not a usable bin.
  }
  return { ok: false, error: 'MISSING_BIN' };
}

function archiveBundleBin(devflowDir, version) {
  if (!isArchiveVersion(version)) return undefined;
  const archiveDir = join(devflowDir, 'archive');
  const versionDir = join(archiveDir, version);
  try {
    // Check each component below HOME before Node resolves the module path.
    if (![devflowDir, archiveDir, versionDir].every(dir => lstatSync(dir, IF_ABSENT)?.isDirectory())) return undefined;
    if (!lstatSync(join(versionDir, 'package.json'), IF_ABSENT)?.isFile()) return undefined;
    return join(versionDir, 'bin.js');
  } catch {
    return undefined;
  }
}

module.exports = { isArchiveVersion, checkArchiveRuntime, archiveBundleBin };
