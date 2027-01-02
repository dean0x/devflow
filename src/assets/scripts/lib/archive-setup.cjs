'use strict';

const { isUtf8 } = require('node:buffer');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { homedir } = require('node:os');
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
    const dotGit = path.join(top, '.git');
    if (admin === common) {
      if (dotGit !== common) return fail('NO_PROJECT');
    } else {
      if (path.dirname(admin) !== path.join(common, 'worktrees') || !fs.lstatSync(dotGit, IF_ABSENT)?.isFile()) return fail('NO_PROJECT');
      const listing = settings.readBoundedRegularFile(path.join(admin, 'gitdir'), 64 * 1024, false);
      if (listing.kind !== 'ok') return fail('NO_PROJECT');
      const listed = listing.bytes.toString('utf8').replace(/\r?\n$/u, '');
      if (listed === '' || CONTROL.test(listed)) return fail('NO_PROJECT');
      try {
        if (fs.realpathSync.native(path.resolve(admin, listed)) !== path.join(fs.realpathSync.native(top), '.git')) return fail('NO_PROJECT');
      } catch {
        return fail('NO_PROJECT');
      }
    }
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

const CLEANUP_VERSION_FLAG = '--devflow-cleanup-version';
const CLEANUP_CAPABILITY = `\nconst CLEANUP_VERSION_FLAG = '${CLEANUP_VERSION_FLAG}';\n`;

const archiveEntryPath = dir => path.join(dir, 'scripts', 'archive.mjs');

function checkArchiveCleanupLauncher(devflowDir, oneTime) {
  try {
    const entry = archiveEntryPath(devflowDir);
    const expected = archiveEntryPath(path.join(fs.realpathSync.native(homedir()), '.devflow'));
    const before = fs.lstatSync(entry, IF_ABSENT);
    if (!before?.isFile() || fs.realpathSync.native(entry) !== expected) return false;
    if (!oneTime) return true;
    const unchanged = stat => stat?.isFile() && sameFile(before, stat) &&
      before.size === stat.size && before.mtimeMs === stat.mtimeMs && before.ctimeMs === stat.ctimeMs;
    const read = settings.readBoundedRegularFile(entry, 16 * 1024, false, unchanged);
    return read.kind === 'ok' && read.bytes.includes(CLEANUP_CAPABILITY) &&
      unchanged(fs.lstatSync(entry, IF_ABSENT)) && fs.realpathSync.native(entry) === expected;
  } catch {
    return false;
  }
}

/** Run the installed entry so the archive records the hook path it will actually use. */
function runArchiveEntry(devflowDir, cwd, argv, cleanupVersion) {
  try {
    const entry = archiveEntryPath(devflowDir);
    if (cleanupVersion !== undefined && !checkArchiveCleanupLauncher(devflowDir, true)) {
      return failedArchiveRun('The installed archive launcher cannot use a one-time cleanup version.');
    }
    const args = cleanupVersion === undefined ? argv : [`${CLEANUP_VERSION_FLAG}=${cleanupVersion}`, ...argv];
    const result = spawnSync(process.execPath, [entry, ...args], {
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
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\s\S])/u;
const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/u;
const isPrivateArchiveFile = stat => stat.uid === process.getuid?.() && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600;
const STAND_ALONE = Object.freeze({ kind: 'stand-alone', code: 'ARCHIVE_NEEDS_UPDATE' });
const STORE_UNAVAILABLE = Object.freeze({ kind: 'store-unavailable', code: 'ARCHIVE_NEEDS_UPDATE' });
const FORMAT_UNAVAILABLE = Object.freeze({ ...STORE_UNAVAILABLE, format: true });
const SQLITE_HEADER = Buffer.from('SQLite format 3\0');
const SQLITE_HEADER_BYTES = 100;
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

function otherSessionIds(files) {
  const names = new Set(files.filter(file => file.isFile()).map(file => file.name));
  const ids = [];
  for (const name of names) {
    if (!name.endsWith(AGENT_SUFFIX) || name.length === AGENT_SUFFIX.length) continue;
    const id = name.slice(0, -AGENT_SUFFIX.length);
    if (names.has(`${id}.jsonl`)) ids.push(id);
  }
  return ids;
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
      for (const id of otherSessionIds(files)) confirmOtherSession(id);
    }
    if (!sameDirectory(yearPath, yearStat)) return false;
  }
  return sameDirectory(sessions, sessionDir) && sameDirectory(archive, before);
}

function readStoreAnchor(project) {
  return settings.readBoundedRegularFile(path.join(project.key, 'archive-anchor'), 64, false, isPrivateArchiveFile);
}

function anchorMatches(anchor, id) {
  return PROJECT_ID.test(id) && anchor.kind === 'ok' && anchor.bytes.toString('utf8').replace(/\n$/u, '') === id;
}

function canUseManagedStore(project, store) {
  if (store.before.uid !== process.getuid?.() || (store.before.mode & 0o7777) !== 0o700 ||
      !isPrivateArchiveFile(store.identity)) return false;
  if (!store.legacy) return true;
  const tracked = git(project.root, ['-c', 'core.fsmonitor=false', '--literal-pathspecs', 'ls-files', '-z', '--', '.archive'], 32768);
  const ignored = git(project.root, ['-c', 'core.fsmonitor=false', 'check-ignore', '-q', '--', '.archive/archive'], 32768);
  return !tracked.error && tracked.status === 0 && tracked.stdout.length === 0 &&
    !ignored.error && ignored.status === 0 && ignored.stdout.length === 0 && ignored.stderr.length === 0;
}

function readStoreFormat(store) {
  const dir = path.join(store.dir, 'curation');
  const parent = fs.lstatSync(dir, IF_ABSENT);
  if (!parent) return fs.lstatSync(dir, IF_ABSENT) === undefined && sameDirectory(store.dir, store.before) ? 'none' : 'unavailable';
  if (!sameDirectory(dir, parent)) return 'unavailable';
  const file = path.join(dir, 'curation.db');
  const before = fs.lstatSync(file, IF_ABSENT);
  if (!before) return fs.lstatSync(file, IF_ABSENT) === undefined && sameDirectory(dir, parent) ? 'none' : 'unavailable';
  if (!before.isFile() || !fs.constants.O_NOFOLLOW) return 'unavailable';
  const unchanged = stat => stat?.isFile() && sameFile(before, stat) &&
    before.size === stat.size && before.mtimeMs === stat.mtimeMs && before.ctimeMs === stat.ctimeMs;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (!unchanged(fs.fstatSync(fd)) || !sameDirectory(dir, parent)) return 'unavailable';
    const header = Buffer.alloc(SQLITE_HEADER_BYTES);
    let offset = 0;
    for (let index = 0; index < header.length && offset < header.length; index++) {
      const read = fs.readSync(fd, header, offset, header.length - offset, offset);
      if (read === 0) return 'unavailable';
      offset += read;
    }
    if (offset !== header.length || !header.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER) ||
        !unchanged(fs.fstatSync(fd)) || !unchanged(fs.lstatSync(file, IF_ABSENT)) || !sameDirectory(dir, parent)) return 'unavailable';
    const version = header.readUInt32BE(60);
    if (version <= 1) return 'legacy';
    return version === 2 ? 'newer' : 'unavailable';
  } finally {
    fs.closeSync(fd);
  }
}

function scanArchiveSessions(project, store, olderTerms, limit, onManaged) {
  let found = false;
  let allIds = true;
  let firstId;
  let complete = false;
  let compatible = true;
  try {
    complete = !olderTerms || scanSessionFolders(store, sessionEntryReader(limit), id => {
      found = true;
      if (!SESSION_ID.test(id)) allIds = false;
      else firstId ??= id;
    });
  } catch { /* A folder can become unavailable during the check. */ }
  if (complete && olderTerms && !found) {
    try {
      const format = readStoreFormat(store);
      compatible = format === 'none' || format === 'legacy';
    } catch { compatible = false; }
  }
  const current = inspectArchiveStore(store.dir, store.legacy);
  if (current === STAND_ALONE) return STAND_ALONE;
  if (!complete || !sameManagedStore(store, current)) {
    return found ? OTHER_SESSIONS : STORE_UNAVAILABLE;
  }
  if (!compatible) return FORMAT_UNAVAILABLE;
  if (!found && onManaged === undefined) return { kind: 'ready' };
  const storeId = managedStoreId(store);
  onManaged?.(storeId);
  if (!found) return { kind: 'ready' };
  const block = { ...OTHER_SESSIONS, storeId };
  try {
    if (!anchorMatches(readStoreAnchor(project), current.id)) return { ...block, forgetProblem: 'anchor' };
    if (!canUseManagedStore(project, current)) return block;
    return allIds ? { ...block, forgetId: firstId } : { ...block, forgetProblem: 'session-id' };
  } catch {
    return block;
  }
}

function activeArchiveStore(project, cleanup = false) {
  const gitStore = inspectArchiveStore(path.join(project.key, 'archive-store'), false);
  const olderStore = inspectArchiveStore(path.join(project.root, '.archive'), true);
  // An older stand-alone store does not stop cleanup of the managed Git store.
  if (cleanup && gitStore.kind === 'managed' && olderStore === STAND_ALONE) return gitStore;
  if (gitStore === STAND_ALONE || olderStore === STAND_ALONE) return STAND_ALONE;
  if (gitStore === STORE_UNAVAILABLE || olderStore === STORE_UNAVAILABLE) return STORE_UNAVAILABLE;
  if (gitStore.kind === 'managed') return gitStore;
  if (olderStore.kind === 'managed') {
    const anchor = readStoreAnchor(project);
    if (anchor.kind === 'refused') return STORE_UNAVAILABLE;
    if (anchor.kind === 'ok' && anchor.bytes.toString('utf8').replace(/\n$/u, '') === olderStore.id) return olderStore;
  }
  return NO_STORE_RECORD;
}

function managedStoreId(store) {
  const { dev, ino } = store.before;
  return createHash('sha256').update(JSON.stringify([store.dir, dev, ino, store.id])).digest('hex');
}

/** Capture the store and record identities before a purge confirmation. */
function archivePurgeTarget(project, dir) {
  try {
    const store = dir === path.join(project.key, 'archive-store')
      ? inspectArchiveStore(dir, false) : activeArchiveStore(project, true);
    if (store.kind !== 'managed' || store.dir !== dir) return undefined;
    return { path: dir, storeId: managedStoreId(store), recordDev: store.identity.dev, recordIno: store.identity.ino };
  } catch { return undefined; }
}

function sameManagedStore(store, current) {
  return current.kind === 'managed' && current.dir === store.dir && current.id === store.id &&
    sameFile(current.before, store.before) && sameFile(current.identity, store.identity);
}

function checkArchiveCleanupStore(project) {
  try {
    const store = activeArchiveStore(project, true);
    if (store === STAND_ALONE) return 'stand-alone';
    if (store === STORE_UNAVAILABLE) return 'unavailable';
    if (store.kind === 'absent') return 'none';
    const format = readStoreFormat(store);
    return sameManagedStore(store, activeArchiveStore(project, true)) ? format : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** Leave stand-alone stores as they are. Check compatibility only in the active store. */
function checkArchiveStore(project, version, maxSessionEntries = MAX_SESSION_ENTRIES, onManaged) {
  try {
    const store = activeArchiveStore(project);
    if (store === STAND_ALONE || store === STORE_UNAVAILABLE) return store;
    if (!Number.isSafeInteger(maxSessionEntries) || maxSessionEntries < 0 || maxSessionEntries > MAX_SESSION_ENTRIES) return STORE_UNAVAILABLE;
    if (store.kind === 'absent') return { kind: 'ready' };
    const olderTerms = (runtime.archiveTermsNumber(version) ?? 0) < 2;
    return scanArchiveSessions(project, store, olderTerms, maxSessionEntries, onManaged);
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

function lifecycle(devflowDir, project, argv, answers, cleanupVersion) {
  const run = runArchiveEntry(devflowDir, project.root, argv, cleanupVersion);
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
  const version = selected.value.consent.bundle;
  const bin = runtime.checkInstalledArchive(devflowDir, version);
  if (!bin.ok) return { kind: 'failed', code: typeof bin.error === 'string' ? bin.error : bin.error.code };
  const store = checkArchiveStore(project, version);
  if (store.kind !== 'ready') return store;
  const run = lifecycle(devflowDir, project, ['init', '--curator-model', 'claude-haiku-5-5'], ['initialized', 'already initialized']);
  const latest = consent.readConsent(devflowDir);
  if (!latest.ok || latest.value.kind !== 'valid' || !consent.projectHasConsent(latest.value.consent, project.key)) {
    const latestVersion = latest.ok && latest.value.kind === 'valid' ? latest.value.consent.bundle : undefined;
    const currentStore = checkArchiveStore(project, latestVersion);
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
function uninstallArchiveProject(devflowDir, project, purge = false, cleanupVersion) {
  // Compatibility must not prevent an off. Check ownership before package cleanup.
  let store;
  try { store = activeArchiveStore(project, true); }
  catch { store = STORE_UNAVAILABLE; }
  if (store === STAND_ALONE) return { status: 0, stdout: '', stderr: '', code: undefined };
  if (store === STORE_UNAVAILABLE) return { status: 1, stdout: '', stderr: '', code: store.code };
  const args = purge ? ['uninstall', '--purge'] : ['uninstall'];
  return lifecycle(devflowDir, project, args, purge ? PURGED : UNINSTALLED, cleanupVersion);
}

const NOTICE_FILE = 'devflow-archive-code';
const CLEANUP_FILE = 'devflow-archive-cleanup';
const CLEANUP_PENDING = 'ARCHIVE_CLEANUP_PENDING';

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
  if (code === 'LOCK_BUSY') return code;
  if (code === 'ok' || CODE.test(code)) writeMarker(key, NOTICE_FILE, code === 'ok' ? undefined : `${code}\n`);
  if (code !== CLEANUP_PENDING) writeMarker(key, CLEANUP_FILE);
  return code;
}

function readMarker(key, name, maxBytes) {
  const result = settings.readBoundedRegularFile(path.join(key, name), maxBytes, false, isPrivateArchiveFile);
  return result.kind === 'ok' ? result.bytes.toString('utf8') : undefined;
}

function readArchiveNotice(key) {
  return readMarker(key, NOTICE_FILE, 41);
}

function readSelected(devflowDir) {
  const selected = consent.readConsent(devflowDir);
  return selected.ok && selected.value.kind === 'valid' ? selected.value.consent : undefined;
}

function cleanupHooks(devflowDir, project, intent) {
  const entry = readSelected(devflowDir)?.projects[project.key];
  if (entry?.state !== 'no' || !intent.startsWith(`${entry.id}\n`)) return;
  const run = uninstallArchiveProject(devflowDir, project);
  if (run.status === 0) return recordCode(project.key, 'ARCHIVE_OTHER_SESSIONS');
  writeMarker(project.key, CLEANUP_FILE, intent);
  return recordCode(project.key, CLEANUP_PENDING);
}

function retryCleanup(devflowDir, project, entry, version) {
  const { key } = project;
  const intent = readMarker(key, CLEANUP_FILE, 194);
  if (intent === undefined || !intent.startsWith(`${entry.id}\n`)) { recordCode(key, 'ok'); return; }
  let storeId;
  const current = checkArchiveStore(project, version, undefined, id => { storeId = id; });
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
      if (!change.ok) return recordCode(key, change.error);
    }
    return recordCode(key, store.code);
  }
  const previous = readSelected(devflowDir)?.projects[key];
  if (grantId === undefined || previous?.state !== 'no' || previous.id !== grantId) {
    const change = consent.projectOff(devflowDir, key, { expectedGrantId: grantId });
    if (!change.ok) return recordCode(key, change.error);
    if (grantId !== undefined && !change.value.changed) return;
  }
  if (store.storeId === undefined) return recordCode(key, store.code);
  const selected = readSelected(devflowDir);
  const entry = selected?.projects[key];
  let storeId;
  const current = checkArchiveStore(project, selected?.bundle, undefined, id => { storeId = id; });
  if (current.kind === 'stand-alone' || current.kind === 'store-unavailable') return recordCode(key, current.code);
  if (entry?.state === 'no' && (grantId === undefined || entry.id === grantId) && storeId === store.storeId) {
    return cleanupHooks(devflowDir, project, `${entry.id}\n${storeId}\n`);
  }
  return recordCode(key, store.code);
}

module.exports = {
  resolveArchiveProject, readArchiveProjectPolicy, checkArchiveProjectPolicy, checkArchiveStore, runArchiveEntry, diagnoseArchiveProject,
  setupArchiveProject, uninstallArchiveProject, archivePurgeTarget, checkArchiveCleanupStore, checkArchiveCleanupLauncher, listArchiveSetupMarkers,
  recordCode, readArchiveNotice, readSelected, retryCleanup, recordStoreBlock,
};
