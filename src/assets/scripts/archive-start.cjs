'use strict';

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { homedir } = require('node:os');
const path = require('node:path');
const consent = require('./lib/archive-consent.cjs');
const runtime = require('./lib/archive-runtime.cjs');
const setup = require('./lib/archive-setup.cjs');

const CODE = /^[A-Z_]{1,40}(?![\s\S])/u;
const IF_ABSENT = { throwIfNoEntry: false };
const CALL_FAILED = 'ARCHIVE_CALL_FAILED';

function diagnose(devflowDir, project) {
  const { run, archiveSetup: archive, curator, lessonsOff } = setup.diagnoseArchiveProject(devflowDir, project);
  // One failed module gives exit 1, but the report of the other one still stands.
  if (run.status !== 0 || run.code === 'GIT_FAILED') return { archive, code: run.code ?? CALL_FAILED };
  if (archive === undefined || curator === undefined) return { code: 'NO_ANSWER' };
  return { archive, code: archive === 'ok' && !lessonsOff ? curator : archive };
}

/** Publish a private record in the common Git directory. Never use a linked target. */
function recordCode(key, code) {
  if (code === 'LOCK_BUSY') return;
  const target = path.join(key, 'devflow-archive-code');
  let temp, ownTemp;
  try {
    if (!fs.lstatSync(key).isDirectory() || fs.realpathSync.native(key) !== key) return;
    const before = fs.lstatSync(target, IF_ABSENT);
    if (before !== undefined && !before.isFile()) return;
    if (code === 'ok') {
      if (before !== undefined) runtime.whileBusy(() => fs.unlinkSync(target), key, target);
      return;
    }
    if (!CODE.test(code)) return;
    const next = `${target}.${randomUUID()}.tmp`;
    const fd = fs.openSync(next, 'wx', 0o600);
    temp = next;
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, `${code}\n`);
    } finally {
      fs.closeSync(fd);
      ownTemp = runtime.watchPaths(key, next);
    }
    runtime.whileBusy(() => { if (ownTemp()) fs.renameSync(next, target); }, target);
    temp = undefined;
  } catch {
    // A blocked marker does not change consent or the module setup.
  } finally {
    if (temp !== undefined) {
      try { if (ownTemp?.() ?? !runtime.isWindows()) fs.unlinkSync(temp); }
      catch { /* The temp file is gone or blocked. */ }
    }
  }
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
    // Off can race with init. Only the installed entry can remove its hooks.
    setup.uninstallArchiveProject(devflowDir, project);
    recordCode(project.key, 'ok');
  }
}

function setupAndRecord(devflowDir, project) {
  const result = setup.setupArchiveProject(devflowDir, project);
  if (result.kind === 'busy') return;
  if (result.kind === 'turned-off') { recordCode(project.key, 'ok'); return; }
  if (result.kind === 'ready') {
    const code = stillConsented(devflowDir, project.key) ? diagnose(devflowDir, project).code : 'ok';
    finish(devflowDir, project, code);
    return;
  }
  finish(devflowDir, project, result.kind === 'failed' ? result.code : 'ok');
}

function start(devflowDir, cwd, key) {
  // A version 3 background worker sets DEVFLOW_BG_UPDATER.
  // It can still run during the update. Remove this flag check in a later release.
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
    recordCode(key, 'ok');
    return;
  }

  const bundle = runtime.checkInstalledArchive(devflowDir, selected.bundle);
  if (!bundle.ok) {
    if (typeof bundle.error === 'string') recordCode(key, bundle.error);
    return;
  }
  const policy = setup.checkArchiveProjectPolicy(devflowDir, project);
  if (policy.kind === 'busy') return;
  if (policy.kind === 'forbidden') { finish(devflowDir, project, 'ok'); return; }
  if (policy.kind === 'failed') { recordCode(key, policy.code); return; }

  const initial = diagnose(devflowDir, project);
  if (initial.code === 'LOCK_BUSY') return;
  if (initial.code === 'GIT_FAILED') {
    // A transient failure is not a reason to give a new project consent.
    if (entry === undefined) recordCode(key, initial.code);
    else finish(devflowDir, project, initial.code);
    return;
  }
  if (entry === undefined) {
    const change = consent.automaticYes(devflowDir, key);
    if (!change.ok) { recordCode(key, change.error); return; }
    if (!stillConsented(devflowDir, key)) { finish(devflowDir, project, 'ok'); return; }
  }

  if (initial.archive === 'ok') finish(devflowDir, project, initial.code);
  else setupAndRecord(devflowDir, project);
}

function directoryPath(dir) {
  if (!runtime.isWindows()) return path.resolve(dir);
  try { return path.isAbsolute(dir) && fs.lstatSync(dir).isDirectory() ? fs.realpathSync.native(dir) : undefined; }
  catch { return undefined; }
}

// Anchor the machine directory to the same physical HOME as the installed entry.
const [devflowDir, cwd, key] = process.argv.slice(2, 5).map(value => runtime.gitPathToNative(value));
if (devflowDir !== undefined && cwd !== undefined && key !== undefined) {
  let home;
  try { home = fs.realpathSync.native(homedir()); } catch { /* HOME is not usable. */ }
  const dir = directoryPath(devflowDir);
  if (home !== undefined && dir !== undefined && dir === directoryPath(path.join(homedir(), '.devflow'))) {
    start(path.join(home, '.devflow'), cwd, runtime.isWindows() ? directoryPath(key) : key);
  }
}
