'use strict';

const fs = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');
const consent = require('./lib/archive-consent.cjs');
const runtime = require('./lib/archive-runtime.cjs');
const setup = require('./lib/archive-setup.cjs');
const { isWindowsNetworkPath } = require('./hooks/lib/safe-path.cjs');
const { recordCode, readSelected, retryCleanup, recordStoreBlock } = setup;

const CALL_FAILED = 'ARCHIVE_CALL_FAILED';

function diagnose(devflowDir, project) {
  const { run, archiveSetup: archive, curator } = setup.diagnoseArchiveProject(devflowDir, project);
  // One failed module gives exit 1, but the report of the other one still stands.
  if (run.status !== 0 || run.code === 'GIT_FAILED') return { archive, code: run.code ?? CALL_FAILED };
  if (archive === undefined || curator === undefined) return { code: 'NO_ANSWER' };
  return { archive, code: archive === 'ok' ? curator : archive };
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
      const notice = setup.readArchiveNotice(key);
      if (notice === 'ARCHIVE_CLEANUP_PENDING\n') { retryCleanup(devflowDir, project, entry); return; }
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

if (process.platform === 'win32') {
  try { require('./lib/program-path.cjs').useSystemProgramPath(process.platform, process.env); }
  catch { process.env.NoDefaultCurrentDirectoryInExePath = '1'; }
}

// Anchor the machine directory to the same physical HOME as the installed entry.
const [devflowDir, cwd, key] = process.argv.slice(2);
if (devflowDir !== undefined && cwd !== undefined && key !== undefined
  && !isWindowsNetworkPath(devflowDir) && !isWindowsNetworkPath(cwd)) {
  let home;
  try { home = fs.realpathSync.native(homedir()); } catch { /* HOME is not usable. */ }
  if (home !== undefined && path.resolve(devflowDir) === path.resolve(homedir(), '.devflow')) {
    start(path.join(home, '.devflow'), cwd, key);
  }
}
