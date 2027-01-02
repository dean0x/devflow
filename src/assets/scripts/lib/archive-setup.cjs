'use strict';

const { isUtf8 } = require('node:buffer');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const consent = require('./archive-consent.cjs');
const runtime = require('./archive-runtime.cjs');
const settings = require('./project-config.cjs');

const CONTROL = /[\x00-\x1f\x7f-\x9f]/u;
const PROJECT_BLOB = 'HEAD:.devflow/project.json';
const IF_ABSENT = { throwIfNoEntry: false };
const CALL_FAILED = 'ARCHIVE_CALL_FAILED';
const CODE = /^[A-Z_]{1,40}(?![\s\S])/u;
const VERSION = /^[0-9]{1,4}(?:\.[0-9]{1,4}){1,3}(?![\s\S])/u;
const MIN_CLAUDE_VERSION = [2, 1, 286];
const MAX_ARCHIVE_OUTPUT_MIB = 16;
const ok = value => ({ ok: true, value });
const fail = error => ({ ok: false, error });

function git(project, argv, maxBuffer, input) {
  const { HOME, PATH, XDG_CONFIG_HOME } = process.env;
  return spawnSync('git', argv, {
    cwd: project,
    env: {
      HOME, PATH, ...(XDG_CONFIG_HOME ? { XDG_CONFIG_HOME } : {}),
      LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1',
      GIT_CONFIG_NOSYSTEM: '1', GIT_DISCOVERY_ACROSS_FILESYSTEM: '1',
    },
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer, input,
  });
}

function plainAbsolutePath(value) {
  return path.isAbsolute(value) && path.normalize(value) === value && !CONTROL.test(value);
}

/** The archive identity is the real common .git folder, even without a devflow ledger. */
function resolveArchiveProject(cwd) {
  if (!plainAbsolutePath(cwd)) return fail('NO_PROJECT');
  try {
    const result = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--absolute-git-dir', '--show-toplevel', '--is-inside-work-tree'], 32768);
    if (result.error || result.status === null) return fail('GIT_FAILED');
    if (result.status === 1 || result.status === 128) return fail('NO_PROJECT');
    if (result.status !== 0) return fail('GIT_FAILED');
    const [common, admin, top, inside, ...extra] = result.stdout.toString('utf8').replace(/\n$/u, '').split('\n');
    if (extra.length !== 0 || inside !== 'true' || ![common, admin, top].every(plainAbsolutePath)) return fail('NO_PROJECT');
    if (path.basename(common) !== '.git' || !fs.lstatSync(common, IF_ABSENT)?.isDirectory()) return fail('NO_PROJECT');
    const key = fs.realpathSync.native(common);
    const root = path.dirname(key);
    if (path.basename(key) !== '.git' || !plainAbsolutePath(key)) return fail('NO_PROJECT');
    if (admin === common ? path.join(top, '.git') !== common
      : path.dirname(admin) !== path.join(common, 'worktrees') || !fs.lstatSync(path.join(top, '.git'), IF_ABSENT)?.isFile()) return fail('NO_PROJECT');
    return ok({ key, root });
  } catch {
    return fail('GIT_FAILED');
  }
}

/** Read the main checkout's committed blob. A work file cannot affect this decision. */
function readArchiveProjectPolicy(project) {
  try {
    // As with other committed settings, cat-file reads a revision, not the index.
    // The batch header distinguishes a missing blob from a Git failure.
    const answer = git(project.root, ['cat-file', '--batch'], settings.MAX_CONFIG_BYTES + 128, `${PROJECT_BLOB}\n`);
    if (answer.error?.code === 'ENOBUFS') return fail('PROJECT_CONFIG_INVALID');
    if (answer.error || answer.status !== 0) return fail('GIT_FAILED');
    const end = answer.stdout.indexOf(0x0a);
    if (end === -1) return fail('GIT_FAILED');
    const header = answer.stdout.toString('utf8', 0, end);
    if (header === `${PROJECT_BLOB} missing`) return ok('allowed');
    const blob = /^[0-9a-f]+ blob (\d+)$/u.exec(header);
    if (blob === null) return fail('PROJECT_CONFIG_INVALID');
    const size = Number(blob[1]);
    if (size > settings.MAX_CONFIG_BYTES) return fail('PROJECT_CONFIG_INVALID');
    if (answer.stdout.length !== end + size + 2) return fail('GIT_FAILED');
    const parsed = settings.parseProjectBytes(answer.stdout.subarray(end + 1, end + 1 + size));
    if (parsed.kind === 'invalid') return fail('PROJECT_CONFIG_INVALID');
    if (parsed.kind !== 'parsed' || parsed.features.kind !== 'valid') return ok('allowed');
    const { curation, learning: legacyCuration } = parsed.features.value;
    return ok([curation, legacyCuration].some(field => field.kind === 'valid' && field.value === false) ? 'forbidden' : 'allowed');
  } catch {
    return fail('GIT_FAILED');
  }
}

function failedArchiveRun(reason) {
  return { status: 1, stdout: '', stderr: `${reason}\n`, code: CALL_FAILED };
}

/** Run the installed entry so the archive records the hook path it will actually use. */
function runArchiveEntry(devflowDir, cwd, argv) {
  try {
    const entry = path.join(devflowDir, 'scripts', 'archive.mjs');
    const result = spawnSync(process.execPath, [entry, ...argv], {
      cwd, encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'], maxBuffer: MAX_ARCHIVE_OUTPUT_MIB * 1024 * 1024,
    });
    if (result.error?.code === 'ENOBUFS') return failedArchiveRun(`The archive command exceeded the ${MAX_ARCHIVE_OUTPUT_MIB} MiB output limit.`);
    if (result.signal) return failedArchiveRun('The archive command stopped before it completed.');
    if (result.error || result.status === null) return failedArchiveRun('The archive command could not start.');
    const stdout = result.stdout ?? '';
    const stderr = result.stderr ?? '';
    const code = /^(?:(?:archive|curation): )?([A-Z_]{1,40}):/mu.exec(stderr)?.[1];
    return { status: result.status, stdout, stderr, code };
  } catch {
    return failedArchiveRun('The archive command could not start.');
  }
}

function doctorSection(stdout, section) {
  const block = new RegExp(`^${section}: (\\{(?:[^\\n]*\\}|[\\s\\S]*?^\\}))$`, 'mu').exec(stdout)?.[1];
  if (block === undefined) return undefined;
  try {
    const value = JSON.parse(block);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const MAX_STORE_RECORD_BYTES = 64 * 1024;
const MAX_SESSION_ENTRIES = 100_000;
const AGENT_SUFFIX = '.agent.json';
const STAND_ALONE = Object.freeze({ kind: 'stand-alone', code: 'ARCHIVE_NEEDS_UPDATE' });
const STORE_UNAVAILABLE = Object.freeze({ kind: 'store-unavailable', code: 'ARCHIVE_NEEDS_UPDATE' });
const OTHER_SESSIONS = Object.freeze({ kind: 'other-sessions', code: 'ARCHIVE_OTHER_SESSIONS' });
const NO_STORE_RECORD = Object.freeze({ kind: 'absent' });
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

function sameDirectory(dir, before) {
  const after = fs.lstatSync(dir, IF_ABSENT);
  return after?.isDirectory() && sameFile(before, after) && fs.realpathSync.native(dir) === dir;
}

function inspectArchiveStore(dir, legacy) {
  try {
    const before = fs.lstatSync(dir, IF_ABSENT);
    if (before === undefined) return NO_STORE_RECORD;
    if (fs.realpathSync.native(dir) !== dir) return STORE_UNAVAILABLE;
    if (legacy && before.isFile()) {
      const current = fs.lstatSync(dir, IF_ABSENT);
      return current?.isFile() && sameFile(before, current) ? NO_STORE_RECORD : STORE_UNAVAILABLE;
    }
    if (!before.isDirectory()) return STORE_UNAVAILABLE;
    const file = path.join(dir, 'project.json');
    const identity = fs.lstatSync(file, IF_ABSENT);
    const read = settings.readBoundedRegularFile(file, MAX_STORE_RECORD_BYTES, false,
      stat => identity !== undefined && sameFile(identity, stat));
    if (!sameDirectory(dir, before)) return STORE_UNAVAILABLE;
    if (read.kind === 'absent' && identity === undefined && legacy) return NO_STORE_RECORD;
    const current = fs.lstatSync(file, IF_ABSENT);
    if (!current?.isFile() || identity === undefined || !sameFile(identity, current)) return STORE_UNAVAILABLE;
    if (read.kind !== 'ok' || !isUtf8(read.bytes)) return STORE_UNAVAILABLE;
    const record = JSON.parse(read.bytes.toString('utf8'));
    if (legacy && (!isRecord(record) || !Object.hasOwn(record, 'project_id'))) return NO_STORE_RECORD;
    if (!isRecord(record) || record.schema !== 1 || typeof record.project_id !== 'string' || record.project_id === '') {
      return STORE_UNAVAILABLE;
    }
    return record.managed === true ? { kind: 'managed', dir, before, identity, id: record.project_id, legacy } : STAND_ALONE;
  } catch {
    return STORE_UNAVAILABLE;
  }
}

/** Count each entry once across all months in the active store. */
function sessionEntryReader(limit) {
  let remaining = limit;
  return function entries(dir, before) {
    if (!before.isDirectory() || fs.realpathSync.native(dir) !== dir) return undefined;
    const open = fs.opendirSync(dir);
    try {
      if (!sameDirectory(dir, before)) return undefined;
      const list = [];
      for (let index = 0; index <= MAX_SESSION_ENTRIES; index++) {
        const entry = open.readSync();
        if (entry === null) return sameDirectory(dir, before) ? list : undefined;
        if (remaining === 0 || entry.isSymbolicLink()) return undefined;
        remaining--;
        list.push(entry);
      }
      return undefined;
    } finally {
      open.closeSync();
    }
  };
}

function hasOtherSession(files) {
  const sessions = new Set();
  for (const file of files) {
    if (file.isFile() && file.name.endsWith(AGENT_SUFFIX) && file.name.length > AGENT_SUFFIX.length) {
      sessions.add(`${file.name.slice(0, -AGENT_SUFFIX.length)}.jsonl`);
    }
  }
  return sessions.size > 0 && files.some(file => file.isFile() && sessions.has(file.name));
}

function scanSessionFolders(store, entries, confirmOtherSession) {
  const archive = path.join(store.dir, 'archive');
  const before = fs.lstatSync(archive, IF_ABSENT);
  if (before === undefined) return true;
  if (!before.isDirectory() || fs.realpathSync.native(archive) !== archive) return false;
  const sessions = path.join(archive, 'sessions');
  const sessionDir = fs.lstatSync(sessions, IF_ABSENT);
  if (sessionDir === undefined) return sameDirectory(archive, before);
  const years = entries(sessions, sessionDir);
  if (years === undefined) return false;
  for (const year of years) {
    if (!/^[0-9]{4}$/u.test(year.name)) continue;
    const yearPath = path.join(sessions, year.name);
    const yearStat = fs.lstatSync(yearPath);
    const months = entries(yearPath, yearStat);
    if (months === undefined) return false;
    for (const month of months) {
      if (!/^(?:0[1-9]|1[0-2])$/u.test(month.name)) continue;
      const monthPath = path.join(yearPath, month.name);
      const files = entries(monthPath, fs.lstatSync(monthPath));
      if (files === undefined) return false;
      if (hasOtherSession(files)) confirmOtherSession();
    }
    if (!sameDirectory(yearPath, yearStat)) return false;
  }
  return sameDirectory(sessions, sessionDir) && sameDirectory(archive, before);
}

function scanArchiveSessions(store, limit, onManaged) {
  let found = false;
  let complete = false;
  try {
    complete = scanSessionFolders(store, sessionEntryReader(limit), () => { found = true; });
  } catch { /* A folder can become unavailable during the check. */ }
  const current = inspectArchiveStore(store.dir, store.legacy);
  if (current === STAND_ALONE) return STAND_ALONE;
  if (!complete || current.kind !== 'managed' || current.id !== store.id ||
      !sameFile(current.before, store.before) || !sameFile(current.identity, store.identity)) {
    return found ? OTHER_SESSIONS : STORE_UNAVAILABLE;
  }
  if (!found && onManaged === undefined) return { kind: 'ready' };
  const { dev, ino } = store.before;
  const storeId = createHash('sha256').update(JSON.stringify([store.dir, dev, ino, store.id])).digest('hex');
  onManaged?.(storeId);
  return found ? { ...OTHER_SESSIONS, storeId } : { kind: 'ready' };
}

/** Leave stand-alone stores as they are. Check sessions only in the active store. */
function checkArchiveStore(project, maxSessionEntries = MAX_SESSION_ENTRIES, onManaged) {
  const gitStore = inspectArchiveStore(path.join(project.key, 'archive-store'), false);
  const olderStore = inspectArchiveStore(path.join(project.root, '.archive'), true);
  if (gitStore === STAND_ALONE || olderStore === STAND_ALONE) return STAND_ALONE;
  if (gitStore === STORE_UNAVAILABLE || olderStore === STORE_UNAVAILABLE) return STORE_UNAVAILABLE;
  if (!Number.isSafeInteger(maxSessionEntries) || maxSessionEntries < 0 || maxSessionEntries > MAX_SESSION_ENTRIES) return STORE_UNAVAILABLE;
  try {
    if (gitStore.kind === 'managed') return scanArchiveSessions(gitStore, maxSessionEntries, onManaged);
    if (olderStore.kind === 'managed') {
      const anchor = settings.readBoundedRegularFile(path.join(project.key, 'archive-anchor'), 64, false,
        stat => stat.uid === process.getuid?.() && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600);
      if (anchor.kind === 'refused') return STORE_UNAVAILABLE;
      if (anchor.kind === 'ok' && anchor.bytes.toString('utf8').replace(/\n$/u, '') === olderStore.id) {
        return scanArchiveSessions(olderStore, maxSessionEntries, onManaged);
      }
    }
    return { kind: 'ready' };
  } catch {
    return STORE_UNAVAILABLE;
  }
}

const errorCode = value => typeof value === 'string' && CODE.test(value) ? value : undefined;
const doctorCode = value => value === 'ok' ? value : errorCode(value);

function executableIssue(value) {
  if (!isRecord(value)) return undefined;
  const { check, versionCheck, version } = value;
  if (check !== 'ok') {
    const code = errorCode(check);
    return code !== undefined && versionCheck === 'skipped' && version === null ? { kind: 'check', code } : undefined;
  }
  if (versionCheck !== 'ok') {
    const code = errorCode(versionCheck);
    return code !== undefined && version === null ? { kind: 'version-check', code } : undefined;
  }
  if (typeof version !== 'string' || !VERSION.test(version)) return undefined;
  const parts = version.split('.', 4).map(Number);
  // The doctor can report a different setup error first. Use the executable's version here.
  const difference = MIN_CLAUDE_VERSION.map((min, i) => (parts[i] ?? 0) - min).find(delta => delta !== 0);
  if (difference !== undefined && difference < 0) return { kind: 'old', minimum: MIN_CLAUDE_VERSION.join('.') };
  return undefined;
}

/** Read both named doctor reports once. Keep the original output for status. */
function diagnoseArchiveProject(devflowDir, project) {
  const run = runArchiveEntry(devflowDir, project.root, ['doctor']);
  const archive = doctorSection(run.stdout, 'archive');
  const curation = doctorSection(run.stdout, 'curation');
  return {
    run,
    archiveSetup: doctorCode(archive?.setup),
    curator: doctorCode(curation?.curator),
    executableIssue: executableIssue(curation?.executable),
  };
}

function lifecycle(devflowDir, project, argv, answers) {
  const run = runArchiveEntry(devflowDir, project.root, argv);
  if (run.status !== 0) return { ...run, code: run.code ?? CALL_FAILED };
  if (run.code === 'GIT_FAILED') return { ...run, status: 1 };
  if (!answers.some(answer => run.stdout.split('\n').includes(answer))) return { ...run, status: 1, code: 'NO_ANSWER' };
  return run;
}

/** Record a committed refusal before either caller can proceed to setup. */
function checkArchiveProjectPolicy(devflowDir, project) {
  const policy = readArchiveProjectPolicy(project);
  if (!policy.ok) return { kind: 'failed', code: policy.error };
  if (policy.value === 'allowed') return { kind: 'allowed' };
  const change = consent.projectForbidden(devflowDir, project.key);
  if (!change.ok) return change.error === 'LOCK_BUSY' ? { kind: 'busy' } : { kind: 'failed', code: change.error };
  return { kind: 'forbidden' };
}

const SETUP_MARKER = /^setup\.([1-9][0-9]{0,9})\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\s\S])/u;
const markersUnavailable = fail('SETUP_MARKERS_UNAVAILABLE');

/** Return absolute paths for uninstall to check or remove after it records off. */
function listArchiveSetupMarkers(devflowDir) {
  const root = path.join(devflowDir, 'archive');
  const live = [], stale = [], now = Date.now();
  if (!runtime.inspectBundlePath(devflowDir).ok) return markersUnavailable;
  try {
    const dir = fs.opendirSync(root);
    try {
      for (let i = 0; i < 100_000; i++) {
        const entry = dir.readSync();
        if (entry === null) return ok({ live, stale });
        const pid = Number(SETUP_MARKER.exec(entry.name)?.[1]);
        if (!Number.isInteger(pid) || pid > 0x7fffffff) continue;
        const file = path.join(root, entry.name), stat = fs.lstatSync(file, IF_ABSENT);
        if (!stat?.isFile()) continue;
        if (now - stat.mtimeMs >= 10 * 60_000) { stale.push(file); continue; }
        try { process.kill(pid, 0); live.push(file); }
        catch (error) { (error.code === 'ESRCH' ? stale : live).push(file); }
      }
    } finally { dir.closeSync(); }
  } catch (error) { if (error.code === 'ENOENT' && error.path === root) return ok({ live: [], stale: [] }); }
  return markersUnavailable;
}

/** Publish before the consent read. Uninstall records off before it scans for markers. */
function setupArchiveProject(devflowDir, project) {
  const dir = path.join(devflowDir, 'archive');
  const marker = path.join(dir, `setup.${process.pid}.${randomUUID()}`);
  try {
    if (!runtime.inspectBundlePath(devflowDir).ok) return { kind: 'busy' };
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o700) return { kind: 'busy' };
    fs.writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
  } catch { return { kind: 'busy' }; }
  try { return setupWithConsent(devflowDir, project); }
  finally {
    try { if (runtime.inspectBundlePath(devflowDir).ok) fs.unlinkSync(marker); }
    catch { /* A marker that stays becomes stale. */ }
  }
}

/** A setup never grants consent. The caller records an explicit or automatic yes first. */
function setupWithConsent(devflowDir, project) {
  const policy = checkArchiveProjectPolicy(devflowDir, project);
  if (policy.kind !== 'allowed') return policy;
  const selected = consent.readConsent(devflowDir);
  if (!selected.ok) return { kind: 'failed', code: selected.error };
  if (selected.value.kind !== 'valid' || !consent.projectHasConsent(selected.value.consent, project.key)) return { kind: 'no-consent' };
  const bin = runtime.checkInstalledArchive(devflowDir, selected.value.consent.bundle);
  if (!bin.ok) return { kind: 'failed', code: typeof bin.error === 'string' ? bin.error : bin.error.code };
  const store = checkArchiveStore(project);
  if (store.kind !== 'ready') return store;
  const run = lifecycle(devflowDir, project, ['init', '--curator-model', 'claude-haiku-5-5'], ['initialized', 'already initialized']);
  const latest = consent.readConsent(devflowDir);
  if (!latest.ok || latest.value.kind !== 'valid' || !consent.projectHasConsent(latest.value.consent, project.key)) {
    const currentStore = checkArchiveStore(project);
    if (currentStore.kind === 'stand-alone') return currentStore;
    return { kind: 'turned-off', run: uninstallArchiveProject(devflowDir, project) };
  }
  if (run.code === 'LOCK_BUSY') return { kind: 'busy' };
  return run.status === 0 ? { kind: 'ready', run } : { kind: 'failed', code: run.code ?? CALL_FAILED, run };
}

const NO_STORE = [
  'No store was found. The hook entries are removed.',
  'No store was found. No owned hook entries were found.',
];
const UNINSTALLED = ['uninstalled', ...NO_STORE];
const PURGED = [
  'uninstalled and purged', 'purge finished', ...NO_STORE,
  'Uninstalled and removed the active store. The older store in .archive/ stays on disk.',
];

/** The caller records off or no first. The entry can run with either state. */
function uninstallArchiveProject(devflowDir, project, purge = false) {
  return purge ? lifecycle(devflowDir, project, ['uninstall', '--purge'], PURGED)
    : lifecycle(devflowDir, project, ['uninstall'], UNINSTALLED);
}

module.exports = {
  resolveArchiveProject, readArchiveProjectPolicy, checkArchiveProjectPolicy, checkArchiveStore, runArchiveEntry, diagnoseArchiveProject,
  setupArchiveProject, uninstallArchiveProject, listArchiveSetupMarkers,
};
