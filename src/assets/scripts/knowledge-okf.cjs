'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { setImmediate: yieldTurn } = require('node:timers/promises');

const FEATURES = '.devflow/features';
const INDEX = `${FEATURES}/index.md`;
const LOCK = 'devflow-knowledge.lock';
const JOURNAL = 'devflow-knowledge.journal';
const MAX_ENTRIES = 1000;
const MAX_SLUGS = 500;
const MAX_TARGETS = MAX_SLUGS + 1;
const MAX_INVENTORY_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT = 20;
const GIT_BYTES = 1024 * 1024;
// Each full blob batch holds at least half a Git buffer. Reserve one final partial batch.
const MAX_BLOB_BATCHES = Math.ceil(MAX_INVENTORY_BYTES / (GIT_BYTES / 2)) + 1;
// Keeps each update-index input below 64 KB, also with SHA-256 IDs and the longest slugs.
const INDEX_BATCH = 256;
const JOURNAL_BYTES = 256 * 1024;
const JOURNAL_VERSION = 'devflow-knowledge-journal 1';
const ATTRS = ['filter', 'text', 'eol', 'ident', 'working-tree-encoding'];
const LINE_END_ATTRS = ['text', 'eol'];
const CR = 13;
const TOKEN = '[0-9a-f]{32}';
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const OWNER_BYTES = 256;
const OWNER = new RegExp(`^([1-9][0-9]{0,9}) (${TOKEN}) ([A-Za-z0-9_.-]+) (${UUID}|unknown) (pid:\\[[0-9]+\\]|none)\\n(?![\\s\\S])`);
const CLAIM = new RegExp(`^break-${TOKEN}$(?![\\s\\S])`);
const LOCK_TEMP = new RegExp(`^devflow-knowledge\\.lock\\.new-(${TOKEN})$(?![\\s\\S])`);
const MAX_CLAIMS = 16;
const MAX_LOCK_TEMPS = 20;
const MAX_DEPTH = 128;
const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const PRIVATE = 0o600;
const PERMISSIONS = 0o7777;
const missing = { kind: 'absent' };
const unsafe = { kind: 'unsafe' };
const fail = (reason, paths = []) => ({ ok: false, reason, paths });
const kbPath = (slug) => `${FEATURES}/${slug}/KNOWLEDGE.md`;
const ordered = (names) => [...names].sort((a, b) => Number(a === INDEX) - Number(b === INDEX) || (a < b ? -1 : Number(a !== b)));

function isSlug(slug, format) {
  return typeof slug === 'string' && !CONTROL.test(slug) && format.SLUG_PATTERN.test(slug);
}

function isTarget(name, format) {
  if (name === INDEX) return true;
  const parts = name.split('/');
  return parts.length === 4 && `${parts[0]}/${parts[1]}` === FEATURES &&
    parts[3] === 'KNOWLEDGE.md' && isSlug(parts[2], format);
}

function lstat(file) {
  try { return fs.lstatSync(file); } catch (error) {
    if (error.code === 'ENOENT') return null;
    return undefined;
  }
}

function sameEntry(a, b) {
  return a !== undefined && b !== undefined && (a === null || b === null ? a === b :
    a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.uid === b.uid);
}

function sameFile(a, b) {
  return sameEntry(a, b) && (!a || (a.size === b.size && a.nlink === b.nlink));
}

// Walk from an already proved prefix. Do not probe below a missing component.
function directories(parent, names) {
  let base = parent.at(-1)?.[0] ?? path.parse(names[0]).root;
  const chain = [...parent];
  for (const name of names) {
    base = path.resolve(base, name);
    if (chain.at(-1)?.[1] === null) break;
    const stat = lstat(base);
    if (stat === undefined || (stat && !stat.isDirectory())) return null;
    chain.push([base, stat]);
  }
  return unchanged(chain) ? chain : null;
}

function absoluteDirs(dir) {
  const volume = path.parse(dir).root;
  const parts = dir.slice(volume.length).split(path.sep).filter(Boolean);
  return parts.length <= MAX_DEPTH ? directories([], [volume, ...parts]) : null;
}

function unchanged(chain) {
  return chain.every(([file, stat]) => sameEntry(stat, lstat(file)));
}

function present(chain) {
  return chain.at(-1)?.[1] != null;
}

function checkedFile(file, chain, read, cap, policy) {
  if (!fs.constants.O_NOFOLLOW || !fs.constants.O_NONBLOCK || !unchanged(chain)) return unsafe;
  if (!present(chain)) return missing;
  const stat = lstat(file);
  if (stat === null) return unchanged(chain) && lstat(file) === null ? missing : unsafe;
  if (!stat?.isFile() || !policy(stat)) return unsafe;
  if (stat.size > cap) return { kind: 'limit', stat };
  const verify = (fd) => sameFile(stat, fd) && sameFile(stat, lstat(file)) && unchanged(chain);
  const data = read(file, cap, false, verify);
  if (data.kind !== 'ok' || data.bytes.length !== stat.size || !verify(stat)) return unsafe;
  return { kind: 'file', bytes: data.bytes, stat };
}

function scan(dir, cap) {
  try {
    const handle = fs.opendirSync(dir);
    try {
      const names = [];
      for (let i = 0; i <= cap; i++) {
        const entry = handle.readSync();
        if (entry === null) return { ok: true, names };
        if (i === cap) return fail('limit');
        names.push(entry.name);
      }
    } finally { handle.closeSync(); }
  } catch { return fail('unsafe path'); }
  return fail('limit');
}

function libraries() {
  return {
    format: require('./lib/knowledge-format.cjs'),
    read: require('./lib/project-config.cjs').readBoundedRegularFile,
    scrub: require('./hooks/lib/tracked-areas.cjs').gitEnvWithoutRedirects,
  };
}

function inventory(root) {
  try {
    const canonical = fs.realpathSync(root);
    return root === canonical ? scanInventory(root, libraries()) : fail('root mismatch');
  } catch { return fail('error'); }
}

function collectFile(store, name, libs) {
  const dir = name === INDEX ? store.features :
    directories(store.features, [name.slice(FEATURES.length + 1, -'/KNOWLEDGE.md'.length)]);
  if (dir === null) return unsafe;
  const full = path.join(store.root, name);
  const cap = name === INDEX ? libs.format.BOUNDS.indexBytes : libs.format.BOUNDS.kbBytes;
  const file = checkedFile(full, dir, libs.read, cap, (stat) => stat.nlink === 1);
  return { ...file, dir, full };
}

function scanInventory(root, libs, requested) {
  const features = absoluteDirs(path.join(root, FEATURES));
  if (!features) return fail('unsafe path', requested ? [requested, INDEX] : []);
  const found = present(features) ? scan(path.join(root, FEATURES), MAX_ENTRIES) : { ok: true, names: [] };
  if (!found.ok) return found;
  const skipped = {};
  const names = new Set([INDEX]);
  for (const name of found.names) {
    if (name.startsWith('.') || name === 'index.md') continue;
    if (!isSlug(name, libs.format)) skipped.slug = (skipped.slug ?? 0) + 1;
    else names.add(kbPath(name));
  }
  const store = { ok: true, root, features, files: new Map(), skipped, bytes: 0 };
  if (requested && !names.has(requested)) {
    const selected = collectFile(store, requested, libs);
    if (selected.kind === 'absent') store.selection = { name: requested, file: selected };
    else names.add(requested);
  }
  const added = extendInventory(store, names, libs);
  if (!added.ok) return added;
  return inventoryIntact(store) ? store : fail('unsafe path');
}

function extendInventory(store, names, libs) {
  const union = new Set([...store.files.keys(), ...names]);
  if (union.size > MAX_TARGETS) return fail('limit');
  for (const name of ordered(union)) {
    if (store.files.has(name)) continue;
    const file = store.selection?.name === name ? store.selection.file : collectFile(store, name, libs);
    if (file.kind === 'file') {
      store.bytes += file.bytes.length;
      if (store.bytes > MAX_INVENTORY_BYTES) return fail('limit', [name]);
    }
    store.files.set(name, file);
  }
  return { ok: true };
}

function fileIntact(file) {
  return !file.dir || (unchanged(file.dir) && (file.kind === 'unsafe' ||
    (!present(file.dir) ? file.kind === 'absent' : sameFile(file.stat ?? null, lstat(file.full)))));
}

function inventoryIntact(store) {
  return unchanged(store.features) && (!store.selection || fileIntact(store.selection.file)) &&
    [...store.files.values()].every(fileIntact);
}

function inventoryProblems(store) {
  for (const [kind, reason] of [['unsafe', 'unsafe path'], ['limit', 'limit']]) {
    const paths = [...store.files].filter(([, file]) => file.kind === kind).map(([name]) => name);
    if (paths.length) return fail(reason, paths);
  }
  return { ok: true };
}

const COMMIT_MESSAGE = 'docs(knowledge): store feature knowledge in the Open Knowledge Format';

function childBytes(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length <= GIT_BYTES ? { status: 0, bytes } : null;
}

function childFailure(status, signal, stderr) {
  return Number.isInteger(status) && status > 0 && !signal && Buffer.byteLength(stderr ?? '') <= GIT_BYTES
    ? { status, stderr: String(stderr ?? '') } : null;
}

function childOptions(cwd, env, timeout) {
  return { cwd, env, timeout, killSignal: 'SIGKILL' };
}

// Give each read the same 30 s child allowance. Migration yields between paths
// and checks its operation deadline at each cut.
const CHILD_MS = 30_000;

function gitFailure(command, error) {
  // Take only the fixed command token and bounded child metadata, never its error text.
  if (!command || !/^[a-z][a-z-]{0,31}$/.test(command)) return null;
  // Node sets ETIMEDOUT when the execFileSync timeout stops the child.
  const timedOut = error.code === 'ETIMEDOUT';
  const exit = Number.isInteger(error.status) && error.status >= 0 && error.status <= 255 ? error.status : null;
  const signal = typeof error.signal === 'string' && Object.hasOwn(os.constants.signals, error.signal) ? error.signal : null;
  return { command, timedOut, exit, signal };
}

function expectedMiss(command, args, result) {
  return result?.status === 1 && (command === 'symbolic-ref' || command === 'show-ref' ||
    (command === 'rev-parse' && args.includes('--quiet')) || (command === 'config' && args[4] === '--get'));
}

function runner(deps, migration = false, onGitFailure) {
  let callsLeft = migration ? 128 + 24 * MAX_TARGETS : 16 + MAX_BLOB_BATCHES;
  const exec = deps.exec ?? execFileSync;
  return (file, args, cwd, env, input) => {
    if (callsLeft-- <= 0) return null;
    const command = onGitFailure && file === 'git' ? args[3] : null;
    try {
      return childBytes(exec(file, args, { ...childOptions(cwd, env, CHILD_MS), maxBuffer: GIT_BYTES, input, stdio: ['pipe', 'pipe', 'pipe'] }));
    } catch (error) {
      const result = error.code ? null : childFailure(error.status, error.signal, error.stderr);
      if (command && !expectedMiss(command, args, result)) {
        const failure = gitFailure(command, error);
        if (failure) onGitFailure(failure);
      }
      return result;
    }
  };
}

function proofFailure(ctx, site) {
  return { ...fail('git proof'), site, child: ctx.lastGitFailure() };
}

function failureReason(error) {
  if (!error.site) return error.reason;
  const site = `${error.reason}; site=${error.site}`;
  if (!error.child) return site;
  const { command, timedOut, exit, signal } = error.child;
  return `${site}; git=${command}; timeout=${timedOut ? 'yes' : 'no'}; exit=${exit ?? 'none'}; signal=${signal ?? 'none'}`;
}

function git(run, cwd, env, args, input) {
  const argv = ['--literal-pathspecs', ...args];
  return run('git', ['-c', 'core.fsmonitor=false', ...argv], cwd, env, input);
}

async function scopedCommit(ctx, names) {
  const args = ['-c', 'core.fsmonitor=false', '--literal-pathspecs', 'commit', '--only', '-m', COMMIT_MESSAGE, '--', ...names];
  // Only the exit status matters. Hook output must not stop the commit.
  const options = { ...childOptions(ctx.root, ctx.env, 300_000), stdio: 'ignore' };
  const exitStatus = (status, signal) => Number.isInteger(status) && status >= 0 && !signal ? { status } : null;
  if (ctx.deps.exec) {
    try {
      ctx.deps.exec('git', args, options);
      return { status: 0 };
    } catch (error) { return error.code ? null : exitStatus(error.status, error.signal); }
  }
  return new Promise((resolve) => {
    const child = spawn('git', args, options);
    child.once('error', () => resolve(null));
    child.once('close', (status, signal) => resolve(exitStatus(status, signal)));
  });
}

function gitLine(result) {
  if (result?.status !== 0) return null;
  const text = result.bytes.toString('utf8');
  const line = text.slice(0, -1);
  return text.endsWith('\n') && !CONTROL.test(line) && !line.includes('\ufffd') ? line : null;
}

function locate(run, cwd, env) {
  const result = git(run, cwd, env, ['rev-parse', '--show-toplevel']);
  if (result?.status === 128 && result.stderr === 'fatal: not a git repository (or any of the parent directories): .git\n' &&
      lstat(path.join(cwd, '.git')) === null) return { ok: true, root: cwd, repo: false };
  const root = gitLine(result);
  if (!root || !path.isAbsolute(root)) return fail('error');
  return root === cwd ? { ok: true, root, repo: true } : fail('root mismatch');
}

function pathsForMetadata(git, root) {
  const lock = gitLine(git(['rev-parse', '--git-path', LOCK]));
  const journal = gitLine(git(['rev-parse', '--git-path', JOURNAL]));
  if (!lock || !journal) return fail('error');
  const lockFile = path.resolve(root, lock);
  const journalFile = path.resolve(root, journal);
  const dir = path.dirname(lockFile);
  if (dir !== path.dirname(journalFile) || path.basename(lockFile) !== LOCK || path.basename(journalFile) !== JOURNAL) return fail('error');
  const chain = absoluteDirs(dir);
  if (!chain || !present(chain)) return fail('unsafe path');
  return { ok: true, chain, lock: lockFile, journal: journalFile };
}

function records(result) {
  if (result?.status !== 0) return null;
  if (result.bytes.length === 0) return [];
  if (result.bytes.at(-1) !== 0) return null;
  return result.bytes.toString('utf8').slice(0, -1).split('\0');
}

function oidPattern(objectFormat) {
  if (objectFormat === 'sha1') return /^[0-9a-f]{40}$/;
  if (objectFormat === 'sha256') return /^[0-9a-f]{64}$/;
  return null;
}

function branchRef(ref) {
  return typeof ref === 'string' && ref.startsWith('refs/heads/') && ref.length <= 1024 &&
    !/[\x00-\x20\x7f-\x9f\u2028\u2029~^:?*\[\\]/.test(ref) && !ref.includes('..') && !ref.includes('@{') &&
    !ref.endsWith('.') && ref.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

function gitBase(git) {
  const objectFormat = gitLine(git(['rev-parse', '--show-object-format']));
  const oid = oidPattern(objectFormat);
  const branchResult = git(['symbolic-ref', '--quiet', 'HEAD']);
  const branch = gitLine(branchResult);
  if (!oid || (!branchRef(branch) && branchResult?.status !== 1)) return fail('error');
  const headResult = git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  const base = gitLine(headResult);
  if (!base && branch && headResult?.status === 1) {
    // A corrupt or non-commit ref is not an unborn branch.
    const ref = git(['show-ref', '--verify', '--quiet', branch]);
    if (ref?.status === 1) return { ok: true, objectFormat, oid, branch, base: null };
  }
  return base && oid.test(base) ? { ok: true, objectFormat, oid, branch, base } : fail('error');
}

function gitLayer(result, tree, oid, format) {
  const entries = records(result);
  if (!entries) return fail('error');
  const paths = new Map();
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    if (tab < 0) return fail('error');
    const name = entry.slice(tab + 1);
    const fields = entry.slice(0, tab).split(' ');
    const [mode, blob, stage] = tree ? [fields[0], fields[2], '0'] : fields;
    if (fields.length !== 3 || !/^[0-7]{6}$/.test(mode) || !oid.test(blob) || !/^[0-3]$/.test(stage)) return fail('error');
    if (!isTarget(name, format)) {
      const parts = name.split('/');
      if (name.startsWith(`${INDEX}/`) || (parts.length >= 3 && isSlug(parts[2], format) &&
          (parts.length === 3 || (parts.length > 4 && parts[3] === 'KNOWLEDGE.md')))) return fail('unsafe path');
      continue;
    }
    if (paths.has(name) && (tree || stage === '0' || paths.get(name).stage === '0')) return fail('error');
    paths.set(name, { mode, blob, stage });
    if (paths.size > MAX_TARGETS) return fail('limit');
  }
  return { ok: true, paths };
}

function stageGate(store, staged, head) {
  const dirty = [];
  for (const [name, file] of store.files) {
    const i = staged.get(name);
    const h = head.get(name);
    if (!i && !h) continue;
    if (!i || !h || i.stage !== '0' || i.mode !== '100644' || h.mode !== '100644' || i.blob !== h.blob ||
        file.kind !== 'file' || (file.stat.mode & 0o111) !== 0) dirty.push(name);
  }
  return dirty;
}

// Line-ending rules change only CRLF pairs when Git stores a file. So Git stores
// a file without CR exactly as it is. An absent file has no bytes to change yet.
function attributeGate(git, names, bytesOf) {
  const fields = records(git(['check-attr', '-z', ...ATTRS, '--', ...names]));
  if (!fields || fields.length !== names.length * ATTRS.length * 3) return fail('error');
  const blocked = new Set();
  const converts = (name) => bytesOf(name)?.includes(CR) ?? false;
  const blocks = (name, attr) => !LINE_END_ATTRS.includes(attr) || converts(name);
  for (let i = 0; i < fields.length; i += 3) {
    const name = names[Math.floor(i / (ATTRS.length * 3))];
    if (fields[i] !== name || fields[i + 1] !== ATTRS[(i / 3) % ATTRS.length]) return fail('error');
    if (fields[i + 2] !== 'unspecified' && fields[i + 2] !== 'unset' && blocks(name, fields[i + 1])) blocked.add(name);
  }
  // --all omits absent attributes. It distinguishes absence from a literal
  // value such as filter=unspecified, which can still select a clean driver.
  if (!blocked.size) {
    const all = records(git(['check-attr', '-z', '--all', '--', ...names]));
    if (!all || all.length % 3) return fail('error');
    const selected = new Set(names);
    for (let i = 0; i < all.length; i += 3) {
      if (!selected.has(all[i]) || !all[i + 1]) return fail('error');
      if (ATTRS.includes(all[i + 1]) && blocks(all[i], all[i + 1])) blocked.add(all[i]);
    }
  }
  const autocrlf = git(['config', '--get', 'core.autocrlf']);
  const value = gitLine(autocrlf)?.toLowerCase();
  if (value === 'true' || value === 'input' || value === 'yes' || value === 'on' || value === '1') {
    for (const name of names) if (converts(name)) blocked.add(name);
  } else if (autocrlf?.status !== 1 && !['false', 'no', 'off', '0'].includes(value)) return fail('error');
  return blocked.size ? fail('unsupported git transform', [...blocked]) : { ok: true };
}

function statusGate(git, store, names, staged) {
  const fields = records(git(['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignored=matching', '--', ...names]));
  if (!fields) return fail('error');
  const dirty = new Set();
  const ignored = new Set();
  for (const field of fields) {
    const state = field.slice(0, 2);
    const name = field.slice(3);
    if (field[2] !== ' ') return fail('error');
    if (state === '!!' && name.endsWith('/')) {
      const covered = names.filter((target) => target.startsWith(name));
      if (!covered.length) return fail('error');
      for (const target of covered) ignored.add(target);
    } else if (!store.files.has(name)) return fail('error');
    else if (state === '!!') ignored.add(name);
    else if (/^(?:\?\?|[ MADRCUT?!]{2})$/.test(state)) dirty.add(name);
    else return fail('error');
  }
  for (const [name, file] of store.files) {
    if (file.kind === 'file' && !staged.has(name) && !ignored.has(name)) dirty.add(name);
  }
  return dirty.size ? fail('dirty', [...dirty]) : { ok: true };
}

// A bundle can exceed one Git buffer. Ask Git for sizes first, not the disk:
// recovery can read a different version of a file from the one on disk.
function blobBatches(git, ids) {
  const result = git(['cat-file', '--batch-check'], `${ids.join('\n')}\n`);
  if (result?.status !== 0) return null;
  const headers = result.bytes.toString('latin1').split('\n');
  if (headers.pop() !== '' || headers.length !== ids.length) return null;
  const batches = [[]];
  let used = 0;
  let total = 0;
  for (const [i, id] of ids.entries()) {
    const header = headers[i];
    const size = Number(header.split(' ')[2]);
    const bytes = header.length + size + 2; // Header LF and payload LF.
    if (!Number.isSafeInteger(size) || size < 0 || header !== `${id} blob ${size}` || bytes > GIT_BYTES / 2) return null;
    total += size;
    if (total > MAX_INVENTORY_BYTES) return null;
    if (used + bytes > GIT_BYTES) {
      if (batches.length >= MAX_BLOB_BATCHES) return null;
      batches.push([]);
      used = 0;
    }
    batches.at(-1).push({ id, size, header: `${header}\n` });
    used += bytes;
  }
  return batches;
}

function batchBlobs(git, staged) {
  const ids = [...new Set([...staged.values()].map((entry) => entry.blob))];
  const blobs = new Map();
  if (!ids.length) return { ok: true, blobs };
  const batches = blobBatches(git, ids);
  if (!batches) return fail('error');
  for (const batch of batches) {
    const result = git(['cat-file', '--batch'], batch.map(({ id }) => `${id}\n`).join(''));
    if (result?.status !== 0) return fail('error');
    const data = result.bytes;
    let cursor = 0;
    for (const { id, size, header } of batch) {
      const start = cursor + header.length;
      const end = start + size;
      if (data.toString('latin1', cursor, start) !== header || data[end] !== 10) return fail('error');
      blobs.set(id, data.subarray(start, end));
      cursor = end + 1;
    }
    if (cursor !== data.length) return fail('error');
  }
  return { ok: true, blobs };
}

function gate(git, store, libs) {
  const info = gitBase(git);
  if (!info.ok) return info;
  const index = gitLayer(git(['ls-files', '-s', '-z', '--', FEATURES]), false, info.oid, libs.format);
  if (!index.ok) return index;
  const tree = info.base ? gitLayer(git(['ls-tree', '-r', '-z', info.base, '--', FEATURES]), true, info.oid, libs.format)
    : { ok: true, paths: new Map() };
  if (!tree.ok) return tree;
  const added = extendInventory(store, [...index.paths.keys(), ...tree.paths.keys()], libs);
  if (!added.ok) return added;
  const problem = inventoryProblems(store);
  if (!problem.ok) return problem;
  const dirty = stageGate(store, index.paths, tree.paths);
  if (dirty.length) return fail('dirty', dirty);
  const names = ordered(store.files.keys());
  // A new KB can match a transform before its slug folder exists.
  if (store.selection && !store.files.has(store.selection.name)) names.push(store.selection.name);
  // Refuse attributes before status: status can call a clean filter on a stale entry.
  const attrs = attributeGate(git, names, (name) => store.files.get(name)?.bytes);
  if (!attrs.ok) return attrs;
  const status = statusGate(git, store, names, index.paths);
  if (!status.ok) return status;
  const originals = batchBlobs(git, index.paths);
  if (!originals.ok) return originals;
  const changed = names.filter((name) => index.paths.has(name) &&
    !store.files.get(name).bytes.equals(originals.blobs.get(index.paths.get(name).blob)));
  if (changed.length) return fail('unsupported git transform', changed);
  return { ok: true, info, tracked: index.paths };
}

function eligible(store, tracked, format) {
  const descriptions = new Map();
  const targets = [];
  const rejected = [];
  for (const name of ordered(tracked.keys())) {
    const bytes = store.files.get(name).bytes;
    const parsed = name === INDEX ? format.parseIndex(bytes, descriptions) : format.parseKb(bytes);
    if (parsed.state === 'eligible') targets.push(name);
    if (parsed.state === 'rejected') rejected.push(name);
    if (name !== INDEX && parsed.view?.description) descriptions.set(name.split('/')[2], parsed.view.description);
  }
  return rejected.length ? fail('unconvertible', rejected) : { ok: true, targets, descriptions };
}

function parseJournal(bytes, format) {
  const text = bytes.toString('utf8');
  if (bytes.length > JOURNAL_BYTES || !text.endsWith('\n') || text.includes('\ufffd')) return null;
  const lines = text.slice(0, -1).split('\n');
  const [version, tokenLine, branchLine, baseLine, formatLine] = lines;
  if (lines.length < 6 || lines.length > 5 + MAX_TARGETS || version !== JOURNAL_VERSION) return null;
  const token = new RegExp(`^token (${TOKEN})$(?![\\s\\S])`).exec(tokenLine)?.[1];
  const branch = branchLine.startsWith('branch ') ? branchLine.slice(7) : null;
  const base = baseLine.startsWith('base ') ? baseLine.slice(5) : '';
  const objectFormat = formatLine.startsWith('object-format ') ? formatLine.slice(14) : '';
  const oid = oidPattern(objectFormat);
  if (!token || !branchRef(branch) || !oid?.test(base) || CONTROL.test(base)) return null;
  const targets = new Map();
  for (const line of lines.slice(5)) {
    const [mode, before, after, name, ...extra] = line.split(' ');
    if (extra.length || mode !== '100644' || !name || before === after || !oid.test(before) || !oid.test(after) ||
        CONTROL.test(line) || !isTarget(name, format) || targets.has(name)) return null;
    targets.set(name, { mode, before, after });
  }
  return { token, branch, base, objectFormat, targets };
}

function readJournal(meta, libs, uid) {
  const file = checkedFile(meta.journal, meta.chain, libs.read, JOURNAL_BYTES,
    (stat) => stat.uid === uid && (stat.mode & PERMISSIONS) === PRIVATE && stat.nlink === 1);
  if (file.kind === 'absent') return { ok: true, journal: null };
  const journal = file.kind === 'file' ? parseJournal(file.bytes, libs.format) : null;
  return journal ? { ok: true, journal, file } : fail('journal');
}

function hostIdentity(run, root, env) {
  let bootId = 'unknown';
  let namespace = 'none';
  if (process.platform === 'linux') {
    try { bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { /* Unknown boot. */ }
    try { namespace = fs.readlinkSync('/proc/self/ns/pid'); } catch { namespace = null; }
  } else if (process.platform === 'darwin') {
    bootId = gitLine(run('sysctl', ['-n', 'kern.bootsessionuuid'], root, env)) ?? 'unknown';
  }
  bootId = bootId.toLowerCase();
  return {
    pid: process.pid, uid: process.getuid?.(), hostname: os.hostname(), namespace,
    bootId: new RegExp(`^${UUID}$`).test(bootId) ? bootId : 'unknown',
  };
}

function lockIdentity(deps, run, root, env) {
  const identity = deps.identity ?? hostIdentity(run, root, env);
  const { pid, uid, hostname, bootId, namespace } = identity;
  const token = randomBytes(16).toString('hex');
  const bytes = Buffer.from(`${pid} ${token} ${hostname} ${bootId} ${namespace}\n`);
  const owner = bytes.length <= OWNER_BYTES ? parseOwner(bytes) : null;
  if (!Number.isInteger(uid) || uid < 0 || !owner || owner.pid !== pid || owner.hostname !== hostname ||
      owner.bootId !== bootId || owner.namespace !== namespace) return null;
  return { ...identity, token, bytes };
}

function parseOwner(bytes) {
  const match = OWNER.exec(bytes.toString('utf8'));
  if (!match || Number(match[1]) > 0x7fff_ffff) return null;
  return { pid: Number(match[1]), token: match[2], hostname: match[3], bootId: match[4], namespace: match[5] };
}

function ownerEnded(owner, identity, probePid) {
  if (!owner || owner.hostname !== identity.hostname || owner.namespace !== identity.namespace) return false;
  if (identity.bootId !== 'unknown' && owner.bootId !== 'unknown' && identity.bootId !== owner.bootId) return true;
  try { probePid(owner.pid, 0); } catch (error) { return error.code === 'ESRCH'; }
  return false;
}

function ownDirectory(chain, identity) {
  const stat = chain.at(-1)?.[1];
  return stat && stat.uid === identity.uid && (stat.mode & 0o022) === 0;
}

function readOwner(file, chain, libs, identity) {
  const data = checkedFile(file, chain, libs.read, OWNER_BYTES,
    (stat) => stat.uid === identity.uid && (stat.mode & PERMISSIONS) === PRIVATE && stat.nlink <= 2);
  return data.kind === 'file' ? { ...data, owner: parseOwner(data.bytes), file } : data;
}

// A published claim is linked to the holder or to a complete sibling temp.
// Never authorize a record with an unexplained link.
function provenLinks(entries, meta, libs, identity) {
  const byInode = new Map();
  for (const [name, item] of entries) {
    const key = `${item.stat.dev}:${item.stat.ino}`;
    const peers = byInode.get(key) ?? [];
    peers.push([name, item]);
    byInode.set(key, peers);
  }
  return [...byInode.values()].every((peers) => {
    const [name, item] = peers[0];
    if (peers.length === 2) return peers.every(([, peer]) => peer.stat.nlink === 2) && peers.some(([key]) => key === 'holder');
    if (item.stat.nlink === 1) return true;
    if (name === 'holder') return false;
    const temp = lockTempPath(meta, item.owner.token);
    const chain = directories(meta.chain, [path.basename(temp)]);
    if (!chain || !ownDirectory(chain, identity)) return false;
    const sibling = readOwner(path.join(temp, 'holder'), chain, libs, identity);
    return sibling.kind === 'file' && sameFile(item.stat, sibling.stat) && item.bytes.equals(sibling.bytes);
  });
}

function claimOrder(entries, holder) {
  const claims = new Map();
  const successors = new Set();
  for (const [name, entry] of entries) {
    if (!name.startsWith('break-')) continue;
    if (successors.has(entry.owner.token)) return null;
    successors.add(entry.owner.token);
    claims.set(name.slice(6), entry);
  }
  if (claims.size >= MAX_CLAIMS) return null;
  const start = claims.size ? [...claims.keys()].find((token) => !successors.has(token)) : holder.owner.token;
  let token = start;
  let sawHolder = false;
  const result = [];
  for (let i = 0; token && i <= MAX_CLAIMS; i++) {
    if (token === holder.owner.token) sawHolder = true;
    const next = claims.get(token);
    if (!next) return sawHolder && result.length === claims.size ? { order: result, token } : null;
    result.push(next);
    token = next.owner.token;
  }
  return null;
}

function inspectLock(meta, libs, identity, probePid) {
  const chain = directories(meta.chain, [LOCK]);
  if (!chain || !unchanged(chain)) return { kind: 'busy' };
  if (!present(chain)) return { kind: 'free' };
  if (!ownDirectory(chain, identity)) return { kind: 'busy' };
  const scanned = scan(meta.lock, 1 + MAX_CLAIMS);
  if (!scanned.ok || !unchanged(chain)) return { kind: 'busy' };
  if (!scanned.names.length) return { kind: 'free' };
  const entries = new Map();
  for (const name of scanned.names) {
    if (name !== 'holder' && !CLAIM.test(name)) return { kind: 'busy' };
    const item = readOwner(path.join(meta.lock, name), chain, libs, identity);
    if (item.kind !== 'file' || !ownerEnded(item.owner, identity, probePid)) return { kind: 'busy' };
    entries.set(name, item);
  }
  const holder = entries.get('holder');
  if (!holder || !provenLinks(entries, meta, libs, identity)) return { kind: 'busy' };
  const claim = claimOrder(entries, holder);
  return claim ? { kind: 'dead', chain, holder, claim } : { kind: 'busy' };
}

function sameArtifact(item) {
  const stat = lstat(item.file);
  // Removing the paired link changes nlink, not the inode or its contents.
  return sameEntry(item.stat, stat) && stat.size === item.stat.size && stat.nlink <= item.stat.nlink;
}

function stillHeld(lock) {
  if (!unchanged(lock.chain) || !sameArtifact(lock.holder)) return false;
  const holder = checkedFile(lock.holder.file, lock.chain, lock.read, OWNER_BYTES,
    (stat) => sameEntry(lock.holder.stat, stat) && stat.nlink <= lock.holder.stat.nlink);
  return holder.kind === 'file' && holder.bytes.equals(lock.holder.bytes);
}

function unlinkOwned(item, chain) {
  if (!sameArtifact(item) || !unchanged(chain)) return false;
  try { fs.unlinkSync(item.file); } catch { return false; }
  return unchanged(chain);
}

function releaseLock(lock, checkpoint) {
  for (const entry of lock.cleanup) {
    if (!stillHeld(lock) || !unlinkOwned(entry, lock.chain)) return false;
  }
  if (!stillHeld(lock) || !unlinkOwned(lock.holder, lock.chain)) return false;
  const finish = () => {
    // A successor can replace the empty folder after we remove our holder.
    if (!unchanged(lock.chain)) return true;
    try { fs.rmdirSync(lock.dir); return true; }
    catch (error) { return ['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code); }
  };
  return checkpoint ? checkpoint('after-lock-holder-removal', false).then(finish) : finish();
}

function lockTempPath(meta, token) {
  return path.join(path.dirname(meta.lock), `${LOCK}.new-${token}`);
}

function makeLockTemp(meta, libs, identity) {
  const { token, bytes } = identity;
  const dir = lockTempPath(meta, token);
  if (!unchanged(meta.chain)) return fail('lock setup');
  let chain;
  let temp;
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
    const created = directories(meta.chain, [path.basename(dir)]);
    if (!created || !ownDirectory(created, identity)) return fail('lock setup');
    chain = created;
    const file = path.join(dir, 'holder');
    const write = writeTemp(file, chain, bytes, PRIVATE);
    if (!write.ok) {
      if (write.item) {
        const { stat } = write.item;
        // A failed write can leave only a prefix of the owner record.
        if (sameContents({ stat, bytes: bytes.subarray(0, stat.size) }, readArtifact(file, chain, libs, OWNER_BYTES))) {
          unlinkTemp(write.item);
        }
      }
      return fail('lock setup');
    }
    temp = { ok: true, dir, chain, holder: { file, stat: write.item.stat, bytes }, read: libs.read };
    return temp;
  } catch { return fail('lock setup'); }
  finally { if (chain && !temp) discardLockTemp({ dir, chain }); }
}

function discardLockTemp(temp) {
  if (!unchanged(temp.chain)) return;
  if (temp.holder && lstat(temp.holder.file) !== null &&
      (!stillHeld(temp) || !unlinkOwned(temp.holder, temp.chain))) return;
  try { fs.rmdirSync(temp.dir); } catch { /* Keep a temp we cannot prove empty. */ }
}

function lockStep(checkpoint, point, finish, discard) {
  if (checkpoint) return checkpoint(point).then((at) => at.ok ? finish() : null).finally(discard);
  try { return finish(); } finally { discard(); }
}

// The old holder can still be dead even if a claim changed since inspection.
// Before takeover, account for every record, including our exclusive claim.
function deadLockIntact(meta, seen, libs, identity, probePid) {
  if (!unchanged(seen.chain)) return false;
  const prior = [seen.holder, ...seen.claim.order];
  const found = scan(meta.lock, prior.length + 1);
  if (!found.ok || found.names.length !== prior.length + 1) return false;
  return prior.every((entry) => {
    const current = readOwner(entry.file, seen.chain, libs, identity);
    return sameContents(entry, current) && ownerEnded(current.owner, identity, probePid);
  });
}

function breakDead(meta, seen, libs, identity, probePid, checkpoint) {
  const { token } = identity;
  const temp = makeLockTemp(meta, libs, identity);
  if (!temp.ok) return temp;
  const source = temp.holder.file;
  const claim = path.join(meta.lock, `break-${seen.claim.token}`);
  let published;
  let moved = false;
  const discard = () => {
    if (!moved && published) unlinkOwned(published, seen.chain);
    discardLockTemp(temp);
  };
  const finish = () => {
    try {
      const { stat } = published;
      if (!deadLockIntact(meta, seen, libs, identity, probePid) || !unchanged(seen.chain) || !unchanged(temp.chain) ||
          !sameFile(stat, lstat(source)) || !sameFile(stat, lstat(claim))) return null;
      fs.renameSync(source, seen.holder.file);
      moved = true;
      const lock = { dir: meta.lock, chain: seen.chain, holder: { file: seen.holder.file, stat, bytes: temp.holder.bytes },
        cleanup: [...seen.claim.order, published], token, removed: true, read: libs.read };
      return stillHeld(lock) ? lock : null;
    } catch { return null; }
  };
  try {
    if (stillHeld(temp) && unchanged(seen.chain) && sameFile(seen.holder.stat, lstat(seen.holder.file))) {
      fs.linkSync(source, claim);
      const stat = lstat(claim);
      if (sameEntry(temp.holder.stat, stat) && stat.nlink === 2) {
        published = { file: claim, stat };
        return lockStep(checkpoint, 'after-lock-claim', finish, discard);
      }
    }
  } catch { /* A concurrent claimant may hold this lock. */ }
  discard();
  return null;
}

function createLock(meta, libs, identity, checkpoint) {
  const { token } = identity;
  const temp = makeLockTemp(meta, libs, identity);
  if (!temp.ok) return temp;
  const finish = () => {
    try {
      if (!stillHeld(temp)) return null;
      fs.renameSync(temp.dir, meta.lock);
      const acquired = { dir: meta.lock, chain: [...meta.chain, [meta.lock, temp.chain.at(-1)[1]]],
        holder: { ...temp.holder, file: path.join(meta.lock, 'holder') }, cleanup: [], token, removed: false, read: libs.read };
      return stillHeld(acquired) ? acquired : null;
    } catch { return null; }
  };
  return lockStep(checkpoint, 'before-lock-publish', finish, () => discardLockTemp(temp));
}

function acquireLock(meta, seen, libs, identity, probePid, checkpoint) {
  if (seen.kind === 'dead') return breakDead(meta, seen, libs, identity, probePid, checkpoint);
  return seen.kind === 'free' ? createLock(meta, libs, identity, checkpoint) : null;
}

function cleanLockTemps(meta, libs, identity, probePid) {
  const found = scan(path.dirname(meta.lock), MAX_ENTRIES);
  if (!found.ok || !unchanged(meta.chain)) return 0;
  let kept = 0;
  let attempts = 0;
  for (const name of found.names) {
    const token = LOCK_TEMP.exec(name)?.[1];
    if (!token) continue;
    if (++attempts > MAX_LOCK_TEMPS) { kept++; continue; }
    const chain = directories(meta.chain, [name]);
    const dir = path.join(path.dirname(meta.lock), name);
    const scanResult = chain && ownDirectory(chain, identity) ? scan(dir, 1) : null;
    if (!scanResult?.ok || scanResult.names[0] !== 'holder') { kept++; continue; }
    const holder = readOwner(path.join(dir, 'holder'), chain, libs, identity);
    if (holder.kind !== 'file' || holder.stat.nlink !== 1 || holder.owner?.token !== token ||
        !ownerEnded(holder.owner, identity, probePid) || !unlinkOwned(holder, chain)) { kept++; continue; }
    try { fs.rmdirSync(dir); } catch { kept++; }
  }
  return kept;
}

function targetCap(name, libs) {
  return name === INDEX ? libs.format.BOUNDS.indexBytes : libs.format.BOUNDS.kbBytes;
}

function tempPath(full, token) {
  return path.join(path.dirname(full), `.${path.basename(full)}.okf-tmp-${token}`);
}

function sameContents(expected, found) {
  return found.kind === 'file' && sameFile(expected.stat, found.stat) && expected.bytes.equals(found.bytes);
}

function privateFile(stat, uid) {
  return stat.uid === uid && (stat.mode & PERMISSIONS) === PRIVATE && stat.nlink === 1;
}

function readArtifact(full, chain, libs, cap) {
  return checkedFile(full, chain, libs.read, cap, (stat) => stat.nlink === 1);
}

// Use the open descriptor to record the temp before any operation can fail.
// A rename can consume it only while the name still refers to those bytes.
function writeTemp(full, chain, bytes, mode) {
  if (!unchanged(chain) || !present(chain) || !fs.constants.O_NOFOLLOW) return fail('unsafe path');
  let fd;
  let item;
  try {
    fd = fs.openSync(full, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, PRIVATE);
    item = { file: full, stat: fs.fstatSync(fd), chain };
    fs.fchmodSync(fd, mode);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    item.stat = fs.fstatSync(fd);
    return unchanged(chain) && sameFile(item.stat, lstat(full)) ? { ok: true, item } : { ...fail('temp changed'), item };
  } catch {
    if (item) {
      try { item.stat = fs.fstatSync(fd); } catch { /* Keep unproved data. */ }
    }
    return { ...fail('file write'), item };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function syncFolder(chain) {
  if (!unchanged(chain) || !fs.constants.O_NOFOLLOW || !fs.constants.O_DIRECTORY) return false;
  const [dir, stat] = chain.at(-1);
  let fd;
  try {
    fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_DIRECTORY);
    if (!sameEntry(stat, fs.fstatSync(fd)) || !unchanged(chain)) return false;
    fs.fsyncSync(fd);
    return unchanged(chain);
  } catch { return false; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function inodeHeld(item) {
  return unchanged(item.chain) && sameFile(item.stat, lstat(item.file));
}

function unlinkTemp(item) {
  if (!inodeHeld(item)) return false;
  try { fs.unlinkSync(item.file); } catch { return false; }
  return unchanged(item.chain);
}

function headAt(ctx, expected) {
  if (!stillHeld(ctx.lock)) return fail('lock changed');
  const branchResult = ctx.git(['symbolic-ref', '--quiet', 'HEAD']);
  const branch = gitLine(branchResult);
  const base = gitLine(ctx.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']));
  if ((!branchRef(branch) && branchResult?.status !== 1) || !base || !expected.oid.test(base)) return fail('head unknown');
  if (!stillHeld(ctx.lock)) return fail('lock changed');
  return { ok: true, branch, base };
}

function indexAt(ctx, info, names) {
  const result = gitLayer(ctx.git(['ls-files', '-s', '-z', '--', ...names]), false, info.oid, ctx.libs.format);
  return result.ok && [...result.paths.keys()].every((name) => names.includes(name)) ? result : fail('git proof');
}

function sameIndex(a, b) {
  return a === b || (!!a && !!b && a.mode === b.mode && a.blob === b.blob && a.stage === b.stage);
}

function cleanIndexEntry(entry, blob) {
  return entry?.mode === '100644' && entry.stage === '0' && entry.blob === blob;
}

function stableHead(ctx, info) {
  const head = headAt(ctx, info);
  if (!head.ok) return head;
  if (ctx.journal && !journalIntact(ctx, ctx.journal.file)) return fail('journal changed');
  return head.branch === info.branch && head.base === info.base ? head : fail('head moved');
}

function indexedPaths(ctx, info, names, entries, site) {
  const index = indexAt(ctx, info, names);
  if (!index.ok) return proofFailure(ctx, site);
  const changed = names.filter((name) => !sameIndex(index.paths.get(name), entries.get(name)));
  return changed.length ? fail('index changed', changed) : { ok: true };
}

function targetNow(ctx, target) {
  return readArtifact(target.full, target.dir, ctx.libs, targetCap(target.name, ctx.libs));
}

function targetProof(ctx, target, expected, proof) {
  const git = proof();
  if (!git.ok) return git;
  if (!unchanged(target.dir)) return fail('unsafe path', [target.name]);
  const file = targetNow(ctx, target);
  if (sameContents(expected, file)) return { ok: true };
  if (file.kind === 'unsafe' && sameFile(expected.stat, lstat(target.full))) return fail('read after write', [target.name]);
  return fail('target changed', [target.name]);
}

function verifyRename(ctx, target, expected, item, written) {
  const temp = readArtifact(item.file, item.chain, ctx.libs, written.bytes.length);
  if (!sameContents(written, temp)) return fail('temp changed', [target.name]);
  if (!stillHeld(ctx.lock) || !inodeHeld(item) || !unchanged(target.dir) || !sameFile(expected.stat, lstat(target.full))) {
    return fail('unsafe path', [target.name]);
  }
  return { ok: true };
}

async function replaceTarget(ctx, target, expected, bytes, token, proof, point, renamed, allowInterrupt) {
  const before = targetProof(ctx, target, expected, proof);
  if (!before.ok) return before;
  const temp = writeTemp(tempPath(target.full, token), target.dir, bytes, expected.stat.mode & PERMISSIONS);
  if (!temp.item) return fail(temp.reason, [target.name]);
  const { item } = temp;
  let moved = false;
  const written = { stat: item.stat, bytes };
  let result = fail(temp.reason ?? 'file write', [target.name]);
  try {
    if (temp.ok) result = await ctx.cut(point, allowInterrupt);
    if (result.ok) result = targetProof(ctx, target, expected, proof);
    if (result.ok) result = verifyRename(ctx, target, expected, item, written);
    if (result.ok) {
      fs.renameSync(item.file, target.full);
      moved = true;
      renamed(written);
      if (ctx.deps.cut) result = await ctx.cut('after-rename', allowInterrupt);
      if (result.ok && (!syncFolder(target.dir) || !sameContents(written, targetNow(ctx, target)))) {
        result = fail('read after write', [target.name]);
      }
    }
  } catch { result = fail(moved ? 'read after write' : 'file write', [target.name]); }
  if (!moved && inodeHeld(item)) {
    const leftover = readArtifact(item.file, item.chain, ctx.libs, bytes.length);
    if (leftover.kind !== 'file' || !sameFile(item.stat, leftover.stat) || !prefixOf(leftover.bytes, bytes)) {
      return fail('temp changed', [target.name]);
    }
    if (!stillHeld(ctx.lock) || !unlinkTemp(item)) return fail('cleanup', [target.name]);
  }
  return result;
}

function journalBytes(token, info, targets) {
  return Buffer.from([
    JOURNAL_VERSION, `token ${token}`, `branch ${info.branch}`, `base ${info.base}`, `object-format ${info.objectFormat}`,
    ...[...targets.values()].map((target) => `100644 ${target.before} ${target.after} ${target.name}`), '',
  ].join('\n'));
}

function journalIntact(ctx, file) {
  const { meta, libs, identity } = ctx;
  const current = checkedFile(meta.journal, meta.chain, libs.read, JOURNAL_BYTES, (stat) => privateFile(stat, identity.uid));
  return sameContents(file, current);
}

function removeJournal(ctx, file) {
  const { meta } = ctx;
  return stillHeld(ctx.lock) && journalIntact(ctx, file) &&
    unlinkTemp({ file: meta.journal, chain: meta.chain, stat: file.stat }) && syncFolder(meta.chain);
}

function publishJournal(ctx, info, targets) {
  const { lock, meta, libs } = ctx;
  const bytes = journalBytes(lock.token, info, targets);
  if (!parseJournal(bytes, libs.format) || !stillHeld(lock) || lstat(meta.journal) !== null) return fail('journal');
  const wrote = writeTemp(`${meta.journal}.new-${lock.token}`, meta.chain, bytes, PRIVATE);
  const item = wrote.item;
  let moved = false;
  try {
    if (wrote.ok && stillHeld(lock) &&
        sameContents({ stat: item.stat, bytes }, readArtifact(item.file, item.chain, libs, JOURNAL_BYTES)) &&
        inodeHeld(item) && lstat(meta.journal) === null) {
      fs.renameSync(item.file, meta.journal);
      moved = true;
      const file = { stat: item.stat, bytes };
      if (syncFolder(meta.chain) && stillHeld(lock)) return { ok: true, file };
      removeJournal(ctx, file);
    }
  } catch { /* Fail closed before any target write. */ }
  finally { if (!moved && item && stillHeld(lock)) unlinkTemp(item); }
  return fail('journal');
}

function convertTarget(libs, name, bytes, descriptions) {
  const format = libs.format;
  const next = name === INDEX ? format.convertIndex(bytes, descriptions) : format.convertKb(bytes);
  if (next.state !== 'complete') return null;
  const output = Buffer.from(next.text);
  return projection(libs, name, bytes, output, descriptions) ? output : null;
}

function projection({ format }, name, before, after, descriptions) {
  return (name === INDEX ? format.checkIndexProjection(before, after, descriptions) :
    format.checkKbProjection(before, after)).ok;
}

// Calculate the ID here. On macOS, `git hash-object --stdin` can stop on an input of more than 64 KB.
// oidPattern admits only the object formats sha1 and sha256, which are also the Node hash names.
function blobId({ objectFormat }, bytes) {
  return createHash(objectFormat).update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function projectedList({ format }, tracked, read, descriptions) {
  const index = format.parseIndex(read(INDEX) ?? '', descriptions);
  const kbs = ordered(tracked.keys()).filter((name) => name !== INDEX)
    .map((name) => ({ slug: name.split('/')[2], kb: format.parseKb(read(name)) }));
  return JSON.stringify(format.listView(index, kbs).entries);
}

async function planTargets(ctx, store, admission, plan) {
  const targets = new Map();
  const before = (name) => admission.tracked.has(name) ? store.files.get(name).bytes : null;
  for (const name of plan.targets) {
    const at = await ctx.cut();
    if (!at.ok) return at;
    const file = store.files.get(name);
    const bytes = convertTarget(ctx.libs, name, file.bytes, plan.descriptions);
    if (!bytes || bytes.equals(file.bytes)) return fail('conversion check', [name]);
    const after = blobId(admission.info, bytes);
    targets.set(name, { name, ...file, before: admission.tracked.get(name).blob, after, output: bytes });
  }
  const after = (name) => targets.get(name)?.output ?? before(name);
  if (projectedList(ctx.libs, admission.tracked, before, plan.descriptions) !==
      projectedList(ctx.libs, admission.tracked, after, plan.descriptions)) return fail('conversion check', plan.targets);
  return { ok: true, targets };
}

function rawDiff(result, info) {
  if (result?.status !== 0) return null;
  if (!result.bytes.length) return new Map();
  if (result.bytes.at(-1) !== 0) return null;
  // Preserve arbitrary bytes in unrelated Git paths for a byte-for-byte proof.
  const fields = result.bytes.toString('latin1').slice(0, -1).split('\0');
  if (fields.length % 2) return null;
  const diff = new Map();
  for (let i = 0; i < fields.length; i += 2) {
    const meta = fields[i];
    const name = fields[i + 1];
    const [a, b, before, after, status, ...extra] = meta.split(' ');
    if (extra.length || !/^:[0-7]{6}$/.test(a) || !/^[0-7]{6}$/.test(b) || !info.oid.test(before) ||
        !info.oid.test(after) || !/^[ADMTUXB]$/.test(status) || !name) return null;
    const values = diff.get(name) ?? [];
    values.push(meta);
    diff.set(name, values);
  }
  return diff;
}

const RAW_DIFF = ['--raw', '-z', '--no-renames', '--no-abbrev'];

function stagedDiff(ctx, info, base) {
  return rawDiff(ctx.git(['diff', '--cached', ...RAW_DIFF, '--no-ext-diff', '--ignore-submodules=none', base, '--']), info);
}

function exactDiff(diff, targets, info, committed) {
  if (!diff || diff.size !== targets.size) return false;
  const zero = '0'.repeat(info.base.length);
  return [...targets].every(([name, { before, after }]) => {
    const fields = diff.get(name);
    return fields?.length === 1 && fields[0] === `:100644 100644 ${before} ${committed ? after : zero} M`;
  });
}

function sameStaged(before, after, targets) {
  return after && before.size === after.size && [...before].every(([name, fields]) =>
    !targets.has(name) && after.get(name)?.join('\0') === fields.join('\0'));
}

function ownCommit(ctx, info, head, targets) {
  const details = ctx.git(['show', '-s', '--no-notes', '--format=format:%P%x00%B', head, '--']);
  if (details?.status !== 0 || !details.bytes.includes(0)) return proofFailure(ctx, 'commit-header');
  if (details.bytes.toString() !== `${info.base}\0${COMMIT_MESSAGE}\n`) return { ok: true, own: false };
  const diff = rawDiff(ctx.git(['diff-tree', '--no-commit-id', '-r', ...RAW_DIFF, info.base, head, '--']), info);
  return diff ? { ok: true, own: exactDiff(diff, targets, info, true) } : proofFailure(ctx, 'commit-diff');
}

function writeProof(ctx, info, name, tracked, site = 'write-ls-files') {
  const head = stableHead(ctx, info);
  return head.ok ? indexedPaths(ctx, info, [name], tracked, site) : head;
}

function writtenPaths(ctx, targets, written, descriptions) {
  return [...targets].filter(([name, target]) => {
    const file = targetNow(ctx, target);
    return !sameContents(written.get(name), file) ||
      !projection(ctx.libs, name, target.bytes, file.bytes, descriptions);
  }).map(([name]) => name);
}

const migrationResult = (status, code, paths, notices, commit) => ({ status, code, paths, notices, commit });
const retryNote = (ctx) => ctx.readTimedOut() ? '; the next write tries again' : '';
// For a result that a person may have to clear, for example a Git lock that stays.
const withoutRetry = (ctx) => ({ ...ctx, readTimedOut: () => false });
const skippedMigration = (error, ctx) => migrationResult(`skipped (${error.reason}${retryNote(ctx)})`, 2, error.paths, ctx.notices);
const failedMigration = (error, ctx) => migrationResult(`failed (${failureReason(error)}${retryNote(ctx)})`, 1, error.paths, ctx.notices);

function migrationLine({ status, code, paths, notices, lockPath }) {
  const suffix = code ? ` — ${code === 1 ? 'kept' : 'paths'}: ${shownPaths(paths, lockPath)}` : '';
  return { code, line: `KB_MIGRATION: ${status}${suffix}`, notices };
}

async function rollbackWrites(ctx, admission, targets, written, publication, cause) {
  const kept = new Set(cause.paths);
  const { info, tracked } = admission;
  const unproved = ['head unknown', 'head moved', 'git proof', 'lock changed', 'journal changed'];
  let uncertain = cause.reason === 'cleanup' || unproved.includes(cause.reason);
  if (!uncertain && written.size) {
    for (const [name, writtenFile] of [...written].reverse()) {
      const target = targets.get(name);
      const restore = await replaceTarget(ctx, target, writtenFile, target.bytes, ctx.lock.token,
        () => writeProof(ctx, info, name, tracked), 'before-restore', () => {}, false);
      if (!restore.ok) {
        kept.add(name);
        if (['unsafe path', 'target changed', 'index changed'].includes(restore.reason)) continue;
        uncertain = true;
        if (unproved.includes(restore.reason)) {
          for (const path of written.keys()) kept.add(path);
          break;
        }
      } else if (cause.reason !== 'target changed' && cause.reason !== 'index changed') kept.delete(name);
    }
  } else if (uncertain) for (const name of targets.keys()) kept.add(name);
  if (!uncertain && publication && !removeJournal(ctx, publication.file)) return failedMigration(fail('cleanup', [...kept]), ctx);
  return failedMigration({ ...cause, paths: [...kept] }, ctx);
}

function commitReadiness(ctx, store, admission, plan, targets, staged, written) {
  const names = [...targets.keys()];
  const { info, tracked } = admission;
  const base = stableHead(ctx, info);
  if (!base.ok) return base;
  const cleanIndex = indexedPaths(ctx, info, [...store.files.keys()], tracked, 'precommit-ls-files');
  if (!cleanIndex.ok) return cleanIndex;
  // A complete KB can change while other KBs convert. Do not mark the
  // bundle complete if a file outside the commit no longer passes its proof.
  const changed = writtenPaths(ctx, targets, written, plan.descriptions);
  for (const [name, file] of store.files) {
    if (targets.has(name)) continue;
    if (!fileIntact(file) || (file.kind === 'file' && !sameContents(file, collectFile(store, name, ctx.libs)))) changed.push(name);
  }
  if (changed.length) return fail('target changed', changed);
  const attrs = attributeGate(ctx.git, ordered(store.files.keys()), (name) => (written.get(name) ?? store.files.get(name)).bytes);
  if (!attrs.ok) return attrs.reason === 'error' ? fail('git proof', names) : attrs;
  const diff = rawDiff(ctx.git(['diff-files', ...RAW_DIFF, '--no-ext-diff', '--', ...names]), info);
  if (!diff) return fail('git proof', names);
  if (!exactDiff(diff, targets, info, false)) return fail('commit mismatch', names);
  const currentStaged = stagedDiff(ctx, info, info.base);
  if (!currentStaged) return fail('git proof', names);
  return sameStaged(staged, currentStaged, targets) ? { ok: true } : fail('staged set changed', names);
}

async function writeAndCommit(ctx, store, admission, plan, targets, staged) {
  const initial = await ctx.cut('before-journal');
  if (!initial.ok) return failedMigration(initial, ctx);
  const headBefore = stableHead(ctx, admission.info);
  if (!headBefore.ok) return skippedMigration(headBefore, ctx);
  const journal = publishJournal(ctx, admission.info, targets);
  if (!journal.ok) return skippedMigration(fail('journal', [path.relative(ctx.root, ctx.meta.journal)]), ctx);
  return applyTargets({ ...ctx, journal }, store, admission, plan, targets, staged);
}

async function applyTargets(ctx, store, admission, plan, targets, staged) {
  const names = [...targets.keys()];
  const { info, tracked } = admission;
  const { journal } = ctx;
  const written = new Map();
  const rollback = (cause) => rollbackWrites(ctx, admission, targets, written, journal, cause);
  const published = await ctx.cut('after-journal');
  if (!published.ok) return rollback(published);
  for (const [name, target] of targets) {
    const write = await replaceTarget(ctx, target, target, target.output, ctx.lock.token,
      () => writeProof(ctx, info, name, tracked), `before-rename:${written.size + 1}`, (file) => written.set(name, file), true);
    if (!write.ok) return rollback(write);
    const cut = await ctx.cut(`after-write:${written.size}`);
    if (!cut.ok) return rollback(cut);
  }
  const cut = await ctx.cut('before-commit');
  if (!cut.ok) return rollback(cut);
  const ready = commitReadiness(ctx, store, admission, plan, targets, staged, written);
  if (!ready.ok) return rollback(ready);
  const proceed = await ctx.cut();
  if (!proceed.ok) return rollback(proceed);
  const finalBase = stableHead(ctx, info);
  if (!finalBase.ok) return rollback(finalBase);
  const result = await scopedCommit(ctx, names);
  // Resolve the branch and HEAD after every child result, even on interrupt.
  const head = headAt(ctx, info);
  if (!result) return failedMigration(fail(head.ok ? 'head unknown' : head.reason, names), withoutRetry(ctx));
  if (!head.ok) return failedMigration(fail(head.reason, names), ctx);
  if (head.branch !== info.branch || (result.status !== 0 && head.base !== info.base)) {
    return failedMigration(fail('head moved', names), ctx);
  }
  const returned = await ctx.cut('after-commit');
  if (result.status !== 0) return rollback(fail(returned.ok ? 'commit or hook' : returned.reason));
  if (!returned.ok) return failedMigration(fail(returned.reason, names), ctx);
  const proof = ownCommit(ctx, info, head.base, targets);
  const index = indexAt(ctx, info, names);
  const otherStaged = stagedDiff(ctx, info, head.base);
  if (!proof.own || !index.ok || !names.every((name) => cleanIndexEntry(index.paths.get(name), targets.get(name).after)) ||
      !sameStaged(staged, otherStaged, targets) || writtenPaths(ctx, targets, written, plan.descriptions).length) {
    return failedMigration(fail('commit mismatch', names), ctx);
  }
  const cleanup = await ctx.cut('before-journal-removal');
  if (!cleanup.ok) return failedMigration(fail(cleanup.reason, names), ctx);
  const finalHead = stableHead(ctx, { ...info, base: head.base });
  if (!finalHead.ok) return failedMigration(fail(finalHead.reason, names), ctx);
  if (!removeJournal(ctx, journal.file)) return migrationResult('failed (cleanup)', 1, names, ctx.notices, head.base);
  return migrationResult(`done (${names.length} files, commit ${head.base.slice(0, 12)})`, 0, names, ctx.notices, head.base);
}

function treeAt(ctx, info, base, names) {
  return gitLayer(ctx.git(['ls-tree', '-r', '-z', base, '--', ...names]), true, info.oid, ctx.libs.format);
}

function recoveryBefore(ctx, info, journal) {
  const base = treeAt(ctx, info, journal.base, [FEATURES]);
  if (!base.ok || ![...journal.targets].every(([name, target]) => cleanIndexEntry(base.paths.get(name), target.before))) {
    return proofFailure(ctx, 'before-tree');
  }
  const originals = batchBlobs(ctx.git, base.paths);
  if (!originals.ok) return proofFailure(ctx, 'before-blobs');
  const descriptions = new Map();
  for (const [name, entry] of base.paths) {
    if (name === INDEX) continue;
    const description = ctx.libs.format.parseKb(originals.blobs.get(entry.blob)).view?.description;
    if (description) descriptions.set(name.split('/')[2], description);
  }
  return { ok: true, blobs: originals.blobs, descriptions };
}

function safeRecoveryFile(ctx, features, name) {
  if (!features) return unsafe;
  const file = collectFile({ root: ctx.root, features }, name, ctx.libs);
  return file.kind === 'file' && (file.stat.mode & 0o7111) !== 0 ? unsafe : file;
}

function prefixOf(candidate, output) {
  return output && candidate.length <= output.length && candidate.equals(output.subarray(0, candidate.length));
}

function countRecoveryTemps(ctx, journal, actions) {
  let kept = 0;
  let attempts = 0;
  for (const { target, before, after } of actions) {
    if (!target.dir || !present(target.dir) || !unchanged(target.dir)) continue;
    const found = scan(path.dirname(target.full), MAX_ENTRIES);
    if (!found.ok) { kept++; continue; }
    const prefix = `.${path.basename(target.full)}.okf-tmp-`;
    for (const name of found.names) {
      if (!name.startsWith(prefix)) continue;
      if (name !== `${prefix}${journal.token}` || ++attempts > MAX_LOCK_TEMPS) { kept++; continue; }
      const full = tempPath(target.full, journal.token);
      const file = checkedFile(full, target.dir, ctx.libs.read, targetCap(target.name, ctx.libs),
        (stat) => stat.uid === ctx.identity.uid && stat.nlink === 1);
      if (file.kind !== 'file' || (!prefixOf(file.bytes, before) && !prefixOf(file.bytes, after)) || !stillHeld(ctx.lock) ||
          !unlinkTemp({ file: full, stat: file.stat, chain: target.dir })) kept++;
    }
  }
  const found = scan(path.dirname(ctx.meta.journal), MAX_ENTRIES);
  if (!found.ok) return kept + 1;
  for (const name of found.names) {
    if (!name.startsWith(`${JOURNAL}.new-`)) continue;
    if (name !== `${JOURNAL}.new-${journal.token}` || ++attempts > MAX_LOCK_TEMPS) { kept++; continue; }
    const full = `${ctx.meta.journal}.new-${journal.token}`;
    const file = checkedFile(full, ctx.meta.chain, ctx.libs.read, JOURNAL_BYTES, (stat) => privateFile(stat, ctx.identity.uid));
    if (file.kind !== 'file' || !stillHeld(ctx.lock) ||
        !unlinkTemp({ file: full, stat: file.stat, chain: ctx.meta.chain })) kept++;
  }
  return kept;
}

async function recoveryActions(ctx, info, journal, tree, index, original, own) {
  const features = absoluteDirs(path.join(ctx.root, FEATURES));
  const actions = [];
  for (const [name, record] of journal.targets) {
    const at = await ctx.cut();
    if (!at.ok) return at;
    // A well-formed journal is not proof of authorship. Rebuild each expected
    // output from its base blob before any undo, index update or temp removal.
    const before = original.blobs.get(record.before);
    const after = convertTarget(ctx.libs, name, before, original.descriptions);
    if (!after || blobId(info, after) !== record.after) return proofFailure(ctx, 'hash-after');
    const target = { ...safeRecoveryFile(ctx, features, name), name };
    const i = index.paths.get(name);
    const h = tree.paths.get(name);
    let action = 'keep';
    if (target.kind === 'file') {
      const d = blobId(info, target.bytes);
      if (cleanIndexEntry(i, d) && cleanIndexEntry(h, d)) action = 'nothing';
      else if (d === record.after && cleanIndexEntry(i, record.before)) {
        if (cleanIndexEntry(h, record.before)) action = 'undo';
        else if (own && cleanIndexEntry(h, record.after)) action = 'finish';
      }
    } else if (target.kind === 'absent' && !i && !h) action = 'nothing';
    actions.push({ target, before, after, action, record });
  }
  return { ok: true, actions };
}

async function finishRecovery(ctx, info, index, actions) {
  const ready = await ctx.cut('before-recovery-finish');
  if (!ready.ok) return ready;
  const head = stableHead(ctx, info);
  if (!head.ok) return head;
  const names = actions.map(({ target }) => target.name);
  const proof = indexedPaths(ctx, info, names, index.paths, 'finish-ls-files');
  if (!proof.ok) return proof;
  if (actions.some(({ target }) => !sameContents(target, targetNow(ctx, target)))) return fail('target changed');
  // --index-info takes literal names, not a pathspec. All names and OIDs came
  // from the journal grammar and the index and HEAD proofs above.
  for (let i = 0; i < actions.length; i += INDEX_BATCH) {
    const input = actions.slice(i, i + INDEX_BATCH)
      .map(({ target, record }) => `100644 ${record.after}\t${target.name}\0`).join('');
    const updated = ctx.git(['update-index', '-z', '--index-info'], input);
    if (updated?.status !== 0 || updated.bytes.length) return proofFailure(ctx, 'finish-update-index');
  }
  const after = indexAt(ctx, info, names);
  if (!after.ok || !actions.every(({ target, record }) => cleanIndexEntry(after.paths.get(target.name), record.after))) {
    return proofFailure(ctx, 'finish-index-proof');
  }
  return ctx.cut('after-recovery-finish');
}

async function recoverJournal(ctx) {
  const publication = ctx.journal;
  const { journal } = publication;
  const info = gitBase(ctx.git);
  if (!info.ok || !info.base || info.objectFormat !== journal.objectFormat) return proofFailure(ctx, 'recovery-base');
  const names = [...journal.targets.keys()];
  const original = recoveryBefore(ctx, info, journal);
  if (!original.ok) return original;
  const index = indexAt(ctx, info, names);
  if (!index.ok) return proofFailure(ctx, 'recovery-index');
  const head = treeAt(ctx, info, info.base, names);
  if (!head.ok) return proofFailure(ctx, 'recovery-head-tree');
  const commit = info.base === journal.base ? { ok: true, own: false } :
    ownCommit(ctx, { ...info, base: journal.base }, info.base, journal.targets);
  if (!commit.ok) return commit;
  const proof = await recoveryActions(ctx, info, journal, head, index, original, commit.own);
  if (!proof.ok) return proof;
  const ready = await ctx.cut('before-recovery-cleanup');
  if (!ready.ok) return ready;
  const intact = stableHead(ctx, info);
  if (!intact.ok) return intact;
  const keptTemps = countRecoveryTemps(ctx, journal, proof.actions);
  const kept = [];
  const finish = [];
  let undone = 0;
  for (const { action, target, before, record } of proof.actions) {
    if (action === 'keep') kept.push(target.name);
    if (action === 'finish') finish.push({ target, record });
    if (action !== 'undo') continue;
    const restored = await replaceTarget(ctx, target, target, before, journal.token,
      () => writeProof(ctx, info, target.name, index.paths, 'undo-ls-files'), 'before-recovery-undo', () => {}, true);
    if (!restored.ok) return restored;
    undone++;
    const afterUndo = await ctx.cut('after-recovery-undo');
    if (!afterUndo.ok) return afterUndo;
  }
  if (finish.length) {
    const result = await finishRecovery(ctx, info, index, finish);
    if (!result.ok) return result;
  }
  const done = await ctx.cut('before-recovery-journal-removal');
  if (!done.ok) return done;
  const current = stableHead(ctx, info);
  if (!current.ok) return current;
  if (!removeJournal(ctx, publication.file)) return fail('cleanup');
  if (keptTemps) ctx.notices.push(`KB_RECOVERY_TEMPS: kept (${keptTemps})`);
  ctx.notices.push(`KB_RECOVERY: done (${undone} undone, ${finish.length} finished) — kept: ${shownPaths(kept)}`);
  return { ok: true };
}

async function underLock(ctx) {
  const journal = readJournal(ctx.meta, ctx.libs, ctx.identity.uid);
  if (!journal.ok) return skippedMigration(fail('journal', [path.relative(ctx.root, ctx.meta.journal)]), ctx);
  if (journal.journal) {
    const recovered = await recoverJournal({ ...ctx, journal });
    if (!recovered.ok) {
      ctx.notices.push(`KB_RECOVERY: failed (${failureReason(recovered)})`);
      return failedMigration(fail('recovery', [...journal.journal.targets.keys()]), ctx);
    }
  }
  const info = gitBase(ctx.git);
  if (!info.ok) return skippedMigration(info, ctx);
  if (!info.branch) return skippedMigration(fail('detached HEAD'), ctx);
  if (!info.base) return skippedMigration(fail('unborn branch'), ctx);
  const store = scanInventory(ctx.root, ctx.libs);
  if (!store.ok) return skippedMigration(store, ctx);
  const problems = inventoryProblems(store);
  if (!problems.ok) return skippedMigration(problems, ctx);
  const verify = () => inventoryIntact(store) && stillHeld(ctx.lock);
  const checkedGit = (args, input) => {
    if (!verify()) return null;
    const result = ctx.git(args, input);
    return verify() ? result : null;
  };
  const admission = gate(checkedGit, store, ctx.libs);
  if (!verify()) return skippedMigration(fail('unsafe path'), ctx);
  if (!admission.ok) return skippedMigration(admission, ctx);
  if (admission.info.branch !== info.branch || admission.info.base !== info.base) return skippedMigration(fail('head moved'), ctx);
  const plan = eligible(store, admission.tracked, ctx.libs.format);
  if (!plan.ok) return skippedMigration(plan, ctx);
  if (!plan.targets.length) return migrationResult('done (nothing to convert)', 0, [], ctx.notices);
  if (plan.targets.length > MAX_SLUGS) return skippedMigration(fail('limit', plan.targets), ctx);
  const staged = stagedDiff(ctx, info, info.base);
  if (!staged) return skippedMigration(fail('error'), ctx);
  const converted = await planTargets(ctx, store, admission, plan);
  if (!converted.ok) return skippedMigration(converted, ctx);
  return writeAndCommit(ctx, store, admission, plan, converted.targets, staged);
}

function shownPaths(paths, lockPath) {
  const safe = ordered(new Set(paths.filter((name) => !CONTROL.test(name))));
  const lockAt = safe.indexOf(lockPath);
  if (lockAt > 0) safe.unshift(...safe.splice(lockAt, 1));
  const shown = safe.slice(0, MAX_OUTPUT);
  if (safe.length > MAX_OUTPUT) shown.push(`+${safe.length - MAX_OUTPUT} more`);
  return shown.join(', ') || 'none';
}

function fixed(status, paths, code, notices = []) {
  return { code, line: `KB_CHECK: ${status} — paths: ${shownPaths(paths)}`, notices };
}

function refused(result, notices) {
  return fixed(`refused (${result.reason})`, result.paths, result.reason === 'error' ? 1 : 2, notices);
}

function gitEnv(base) {
  const env = { ...base, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' };
  for (const name of Object.keys(env)) {
    if (/^GIT_(?:CONFIG(?:_|$)|CEILING_DIRECTORIES$|DISCOVERY_ACROSS_FILESYSTEM$|ATTR_SOURCE$)/.test(name) &&
        name !== 'GIT_CONFIG_NOSYSTEM' && name !== 'GIT_CONFIG_GLOBAL' && name !== 'GIT_CONFIG_SYSTEM') delete env[name];
  }
  return env;
}

function inside(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function bootstrapGitEnv(env) {
  // Find the physical root without any checkout-relative libraries or Git overrides.
  return gitEnv(Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('GIT_'))));
}

function locateInventoryRoot() {
  try { return locate(runner({}), fs.realpathSync(process.cwd()), bootstrapGitEnv(process.env)); }
  catch { return fail('error'); }
}

function openInvocation(deps, onGitFailure) {
  const migration = Boolean(onGitFailure);
  const cwd = fs.realpathSync(deps.cwd ?? process.cwd());
  const run = runner(deps, migration, onGitFailure);
  const baseEnv = deps.env ?? process.env;
  const bootstrap = bootstrapGitEnv(baseEnv);
  const location = locate(run, cwd, bootstrap);
  if (!location.ok) {
    if (migration && location.reason === 'error' &&
        gitLine(git(run, cwd, bootstrap, ['rev-parse', '--is-bare-repository'])) === 'true') return fail('no work tree');
    return location;
  }
  if (deps.helper && inside(location.root, fs.realpathSync(deps.helper))) return fail('untrusted helper');
  if (migration && !location.repo) return fail('no work tree');
  const installed = libraries();
  const libs = deps.read ? { ...installed, read: deps.read } : installed;
  const env = gitEnv(libs.scrub(baseEnv));
  return { ...location, libs, env, git: git.bind(null, run, location.root, env), run };
}

function busyMigration(ctx, lockPaths) {
  const targets = [];
  const store = scanInventory(ctx.root, ctx.libs);
  if (store.ok && inventoryProblems(store).ok) {
    const gated = gate(ctx.git, store, ctx.libs);
    if (gated.reason === 'dirty') targets.push(...gated.paths);
  }
  const gitTemps = scan(path.dirname(ctx.meta.lock), MAX_ENTRIES);
  const count = gitTemps.ok ? gitTemps.names.filter((name) => LOCK_TEMP.test(name) || name.startsWith(`${JOURNAL}.new-`)).length : 0;
  if (count) ctx.notices.push(`KB_LOCK_TEMPS: kept (${count})`);
  return skippedMigration(fail('lock held', [...lockPaths, ...targets]), withoutRetry(ctx));
}

async function migrate(deps) {
  const notices = [];
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let interrupted = false;
  let expired = false;
  let lock;
  let result;
  const interrupt = () => { interrupted = true; };
  const deadline = setTimeout(() => { expired = true; }, 480_000);
  deadline.unref();
  const cut = async (point, allowInterrupt = true) => {
    try { if (point && deps.cut) await deps.cut(point); }
    catch { return fail('cut'); }
    await yieldTurn();
    if (allowInterrupt && interrupted) return fail('interrupted');
    if (allowInterrupt && expired) return fail('limit');
    return { ok: true };
  };
  for (const signal of signals) process.on(signal, interrupt);
  let lastFailure = null;
  let readTimedOut = false;
  const onGitFailure = (failure) => {
    lastFailure = failure;
    // A stopped update-index can leave a Git lock that a person must remove.
    readTimedOut ||= failure.timedOut && failure.command !== 'update-index';
  };
  const ctx = { notices, cut, deps, lastGitFailure: () => lastFailure, readTimedOut: () => readTimedOut };
  try {
    const open = openInvocation(deps, onGitFailure);
    if (!open.ok) return skippedMigration(open, ctx);
    const { root, libs, git, run, env } = open;
    const meta = pathsForMetadata(git, root);
    if (!meta.ok) return skippedMigration(meta, ctx);
    const identity = lockIdentity(deps, run, root, env);
    if (!identity) return skippedMigration(fail('host identity'), ctx);
    const probePid = deps.probePid ?? process.kill;
    Object.assign(ctx, open, { meta, identity, probePid });
    const lockPaths = [path.relative(root, meta.lock)];
    const seen = inspectLock(meta, libs, identity, probePid);
    const acquiredLock = await acquireLock(meta, seen, libs, identity, probePid, deps.cut ? cut : undefined);
    if (!acquiredLock) {
      if (interrupted) return failedMigration(fail('interrupted'), ctx);
      return busyMigration(ctx, lockPaths);
    }
    if (acquiredLock.ok === false) return skippedMigration(acquiredLock, ctx);
    lock = acquiredLock;
    ctx.lock = lock;
    if (lock.removed) notices.push('KB_LOCK: removed (owner ended)');
    const acquired = await cut('after-lock');
    result = acquired.ok ? await underLock(ctx) : failedMigration(acquired, ctx);
  } catch { result = failedMigration(fail('error'), ctx); }
  finally {
    clearTimeout(deadline);
    for (const signal of signals) process.removeListener(signal, interrupt);
    if (lock) {
      if (await releaseLock(lock, deps.cut ? cut : undefined)) {
        const kept = cleanLockTemps(ctx.meta, ctx.libs, ctx.identity, ctx.probePid);
        if (kept) notices.push(`KB_LOCK_TEMPS: kept (${kept})`);
      } else if (!result.status.startsWith('failed (lock changed')) {
        const lockPath = path.relative(ctx.root, ctx.meta.lock);
        const commit = result.commit ? `; commit ${result.commit.slice(0, 12)}` : '';
        result = { ...failedMigration(fail(`cleanup${commit}`, [lockPath, ...result.paths]), ctx), lockPath };
      }
    }
  }
  return result;
}

function pendingCheck(location, meta, store, identity, probePid, notices, allowTakeover) {
  const { root, libs } = location;
  const seen = inspectLock(meta, libs, identity, probePid);
  const lockPaths = [path.relative(root, meta.lock)];
  if (seen.kind === 'busy' || (!allowTakeover && seen.kind === 'dead')) return refused(fail('lock held', lockPaths), notices);
  if (seen.kind === 'dead') {
    const lock = acquireLock(meta, seen, libs, identity, probePid);
    if (lock?.ok === false) return refused(lock, notices);
    if (!lock || !releaseLock(lock)) return refused(fail('lock held', lockPaths), notices);
    notices.push('KB_LOCK: removed (owner ended)');
    const kept = cleanLockTemps(meta, libs, identity, probePid);
    if (kept) notices.push(`KB_LOCK_TEMPS: kept (${kept})`);
  }
  const journalPaths = [path.relative(root, meta.journal)];
  const read = readJournal(meta, libs, identity.uid);
  if (!inventoryIntact(store)) return refused(fail('unsafe path'), notices);
  if (!read.ok) return refused(fail('journal', journalPaths), notices);
  return read.journal ? fixed('migrate (recovery)', journalPaths, 0, notices) : null;
}

function check(slug, deps) {
  const notices = [];
  try {
    const location = openInvocation(deps);
    if (!location.ok) return refused(location, notices);
    const { libs, env, git, run } = location;
    const requested = kbPath(slug);
    const store = scanInventory(location.root, libs, requested);
    if (!store.ok) return refused(store, notices);
    const problems = inventoryProblems(store);
    if (!problems.ok) return refused(problems, notices);
    if (location.repo) {
      const meta = pathsForMetadata(git, location.root);
      if (!meta.ok) return refused(meta, notices);
      if (!inventoryIntact(store)) return refused(fail('unsafe path'), notices);
      const identity = lockIdentity(deps, run, location.root, env);
      if (!identity) return refused(fail('host identity'), notices);
      const probePid = deps.probePid ?? process.kill;
      const pending = pendingCheck(location, meta, store, identity, probePid, notices, true);
      if (pending) return pending;
      let intact = true;
      const verify = () => inventoryIntact(store) && unchanged(meta.chain);
      const checkedGit = (args, input) => {
        if (!intact || !(intact = verify())) return null;
        const result = git(args, input);
        return (intact = verify()) ? result : null;
      };
      const admission = gate(checkedGit, store, libs);
      if (!intact || !verify()) return refused(fail('unsafe path'), notices);
      const concurrent = pendingCheck(location, meta, store, identity, probePid, notices, false);
      if (concurrent) return concurrent;
      if (!admission.ok) return refused(admission, notices);
      const result = eligible(store, admission.tracked, libs.format);
      if (!result.ok) return refused(result, notices);
      if (result.targets.length) {
        if (!admission.info.branch) return refused(fail('cannot convert: detached HEAD', result.targets), notices);
        if (!admission.info.base) return refused(fail('cannot convert: unborn branch', result.targets), notices);
        return fixed(`migrate (${result.targets.length} files)`, result.targets, 0, notices);
      }
    }
    return fixed(`ok (${store.files.get(requested)?.kind === 'file' ? 'existing' : 'new'})`, [requested, INDEX], 0, notices);
  } catch { return refused(fail('error'), notices); }
}

function dispatch(mode, slug, argc, deps) {
  if (mode === 'migrate') {
    return argc === 3 ? migrate(deps).then(migrationLine) : migrationLine(migrationResult('skipped (arguments)', 2, [], []));
  }
  if (mode !== 'check' || argc !== 4 || typeof slug !== 'string' || !/^[a-z0-9-]{1,50}$(?![\s\S])/.test(slug)) {
    return refused(fail('bad slug'), []);
  }
  return check(slug, deps);
}

function main(argv, deps = {}) {
  return dispatch(argv[2], argv[3], argv.length, deps);
}

if (require.main === module) {
  if (process.platform === 'win32') {
    try { require('./lib/program-path.cjs').useSystemProgramPath(process.platform, process.env); }
    catch { process.env.NoDefaultCurrentDirectoryInExePath = '1'; }
  }
  const [, , mode, slug] = process.argv;
  Promise.resolve(dispatch(mode, slug, process.argv.length, { helper: __filename })).then((result) => {
    for (const line of result.notices) process.stdout.write(`${line}\n`);
    process.stdout.write(`${result.line}\n`);
    process.exitCode = result.code;
  });
}

module.exports = Object.freeze({ main, inventory, locateInventoryRoot, blobId });
