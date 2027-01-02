'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { homedir } = require('node:os');
const path = require('node:path');
const consent = require('./lib/archive-consent.cjs');
const runtime = require('./lib/archive-runtime.cjs');
const setup = require('./lib/archive-setup.cjs');
const { readBoundedRegularFile } = require('./lib/project-config.cjs');

const NOTICE_FILE = 'devflow-archive-code';
const CLEANUP_FILE = 'devflow-archive-cleanup';
const CLEANUP_PENDING = 'ARCHIVE_CLEANUP_PENDING';
const CODE = /^[A-Z_]{1,40}(?![\s\S])/u;
const IF_ABSENT = { throwIfNoEntry: false };
const CALL_FAILED = 'ARCHIVE_CALL_FAILED';

function diagnose(devflowDir, project) {
  const { run, archiveSetup: archive, curator } = setup.diagnoseArchiveProject(devflowDir, project);
  // One failed module gives exit 1, but the report of the other one still stands.
  if (run.status !== 0 || run.code === 'GIT_FAILED') return { archive, code: run.code ?? CALL_FAILED };
  if (archive === undefined || curator === undefined) return { code: 'NO_ANSWER' };
  return { archive, code: archive === 'ok' ? curator : archive };
}

/** Publish a private record in the common Git directory. */
function writeMarker(key, name, value) {
  const target = path.join(key, name);
  let temp;
  try {
    if (!fs.lstatSync(key).isDirectory() || fs.realpathSync.native(key) !== key) return;
    const before = fs.lstatSync(target, IF_ABSENT);
    if (before !== undefined && !before.isFile()) return;
    if (value === undefined) {
      if (before !== undefined) fs.unlinkSync(target);
      return;
    }
    const next = `${target}.${randomUUID()}.tmp`;
    const fd = fs.openSync(next, 'wx', 0o600);
    temp = next;
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, value);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
    temp = undefined;
  } catch {
    // A blocked marker does not change consent or the module setup.
  } finally {
    if (temp !== undefined) {
      try { fs.unlinkSync(temp); } catch { /* The temp file is gone or blocked. */ }
    }
  }
}

function recordCode(key, code) {
  if (code === 'LOCK_BUSY') return;
  if (code === 'ok' || CODE.test(code)) writeMarker(key, NOTICE_FILE, code === 'ok' ? undefined : `${code}\n`);
  if (code !== CLEANUP_PENDING) writeMarker(key, CLEANUP_FILE);
}

function readMarker(key, name, maxBytes) {
  const result = readBoundedRegularFile(path.join(key, name), maxBytes, false,
    stat => stat.uid === process.getuid?.() && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600);
  return result.kind === 'ok' ? result.bytes.toString('utf8') : undefined;
}

function readSelected(devflowDir) {
  const selected = consent.readConsent(devflowDir);
  return selected.ok && selected.value.kind === 'valid' ? selected.value.consent : undefined;
}

/** Read the consent file again: an off can come at any time during a setup. */
function stillConsented(devflowDir, key) {
  const latest = readSelected(devflowDir);
  return latest !== undefined && consent.projectHasConsent(latest, key);
}

function finish(devflowDir, project, code) {
  if (code === 'LOCK_BUSY') return;
  if (stillConsented(devflowDir, project.key)) {
    recordCode(project.key, code);
  } else {
    const store = setup.checkArchiveStore(project);
    if (store.kind === 'stand-alone') { recordCode(project.key, store.code); return; }
    // Off can race with init. Only the installed entry can remove its hooks.
    setup.uninstallArchiveProject(devflowDir, project);
    recordCode(project.key, 'ok');
  }
}

function cleanupHooks(devflowDir, project, intent) {
  const entry = readSelected(devflowDir)?.projects[project.key];
  if (entry?.state !== 'no' || !intent.startsWith(`${entry.id}\n`)) return;
  const run = setup.uninstallArchiveProject(devflowDir, project);
  if (run.status === 0) {
    recordCode(project.key, 'ARCHIVE_OTHER_SESSIONS');
  } else {
    writeMarker(project.key, CLEANUP_FILE, intent);
    recordCode(project.key, CLEANUP_PENDING);
  }
}

function retryCleanup(devflowDir, project, entry) {
  const { key } = project;
  const intent = readMarker(key, CLEANUP_FILE, 194);
  if (intent === undefined || !intent.startsWith(`${entry.id}\n`)) { recordCode(key, 'ok'); return; }
  let storeId;
  const current = setup.checkArchiveStore(project, undefined, id => { storeId = id; });
  if (current.kind === 'stand-alone') { recordCode(key, current.code); return; }
  if (current.kind === 'store-unavailable' || (current.kind === 'other-sessions' && storeId === undefined)) return;
  if (storeId === undefined || intent !== `${entry.id}\n${storeId}\n`) { recordCode(key, 'ok'); return; }
  cleanupHooks(devflowDir, project, intent);
}

function recordStoreBlock(devflowDir, project, store, grantId) {
  const { key } = project;
  if (store.kind !== 'other-sessions') {
    if (grantId !== undefined) {
      const change = consent.projectOff(devflowDir, key, { expectedGrantId: grantId });
      if (!change.ok) { recordCode(key, change.error); return; }
    }
    recordCode(key, store.code);
    return;
  }
  const change = consent.projectOff(devflowDir, key, { expectedGrantId: grantId });
  if (!change.ok) { recordCode(key, change.error); return; }
  if (grantId !== undefined && !change.value.changed) return;
  if (store.storeId === undefined) { recordCode(key, store.code); return; }
  const entry = readSelected(devflowDir)?.projects[key];
  let storeId;
  const current = setup.checkArchiveStore(project, undefined, id => { storeId = id; });
  if (current.kind === 'stand-alone' || current.kind === 'store-unavailable') {
    recordCode(key, current.code);
    return;
  }
  if (entry?.state === 'no' && storeId === store.storeId) cleanupHooks(devflowDir, project, `${entry.id}\n${storeId}\n`);
  else recordCode(key, store.code);
}

function setupAndRecord(devflowDir, project, grantId) {
  const result = setup.setupArchiveProject(devflowDir, project);
  if (result.kind === 'busy') return;
  if (result.kind === 'stand-alone' || result.kind === 'store-unavailable' || result.kind === 'other-sessions') {
    recordStoreBlock(devflowDir, project, result, grantId);
    return;
  }
  if (result.kind === 'turned-off') { recordCode(project.key, 'ok'); return; }
  if (result.kind === 'ready') {
    const code = stillConsented(devflowDir, project.key) ? diagnose(devflowDir, project).code : 'ok';
    finish(devflowDir, project, code);
    return;
  }
  finish(devflowDir, project, result.kind === 'failed' ? result.code : 'ok');
}

function start(devflowDir, cwd, key) {
  if (process.env.DEVFLOW_BG_UPDATER === '1' || process.env.ARCHIVE_INTERNAL !== undefined) return;
  const location = runtime.inspectBundlePath(devflowDir);
  if (!location.ok) return;
  const selected = readSelected(devflowDir);
  const resolved = setup.resolveArchiveProject(cwd);
  if (!resolved.ok || resolved.value.key !== key) return;
  const project = resolved.value;
  if (project.root === path.dirname(devflowDir)) return;
  const entry = selected?.projects[key];
  if (selected === undefined || (entry === undefined ? !selected.all : !consent.projectHasConsent(selected, key))) {
    if (entry?.state === 'no') {
      const notice = readMarker(key, NOTICE_FILE, 41);
      if (notice === `${CLEANUP_PENDING}\n`) { retryCleanup(devflowDir, project, entry); return; }
      if (notice === 'ARCHIVE_OTHER_SESSIONS\n') {
        const current = setup.checkArchiveStore(project);
        if (current.kind === 'other-sessions' && current.storeId === undefined) return;
      }
    }
    recordCode(key, 'ok');
    return;
  }

  const store = setup.checkArchiveStore(project);
  // A project off must not depend on the package or on a policy read.
  if (store.kind === 'other-sessions') { recordStoreBlock(devflowDir, project, store); return; }
  const policy = setup.checkArchiveProjectPolicy(devflowDir, project);
  if (policy.kind === 'busy') return;
  if (policy.kind === 'forbidden') { finish(devflowDir, project, 'ok'); return; }
  if (policy.kind === 'failed') { recordCode(key, policy.code); return; }
  if (store.kind !== 'ready') { recordStoreBlock(devflowDir, project, store); return; }

  const bundle = runtime.checkInstalledArchive(devflowDir, selected.bundle);
  if (!bundle.ok) {
    if (typeof bundle.error === 'string') recordCode(key, bundle.error);
    return;
  }

  const initial = diagnose(devflowDir, project);
  if (initial.code === 'LOCK_BUSY') return;
  if (initial.code === 'GIT_FAILED') {
    // A transient failure is not a reason to give a new project consent.
    if (entry === undefined) recordCode(key, initial.code);
    else finish(devflowDir, project, initial.code);
    return;
  }
  let grantId;
  if (entry === undefined) {
    let block;
    const change = consent.automaticYes(devflowDir, key, { check() {
      const current = setup.checkArchiveStore(project);
      if (current.kind === 'ready') return true;
      block = current;
      return false;
    } });
    if (block !== undefined) { recordStoreBlock(devflowDir, project, block); return; }
    if (!change.ok) { recordCode(key, change.error); return; }
    grantId = change.value.grantId;
    if (!stillConsented(devflowDir, key)) { finish(devflowDir, project, 'ok'); return; }
  }

  if (initial.archive === 'ok') finish(devflowDir, project, initial.code);
  else setupAndRecord(devflowDir, project, grantId);
}

// Anchor the machine directory to the same physical HOME as the installed entry.
const [devflowDir, cwd, key] = process.argv.slice(2);
if (devflowDir !== undefined && cwd !== undefined && key !== undefined) {
  let home;
  try { home = fs.realpathSync.native(homedir()); } catch { /* HOME is not usable. */ }
  if (home !== undefined && path.resolve(devflowDir) === path.resolve(homedir(), '.devflow')) {
    start(path.join(home, '.devflow'), cwd, key);
  }
}
