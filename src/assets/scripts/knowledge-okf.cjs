'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');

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
const JOURNAL_BYTES = 256 * 1024;
const JOURNAL_VERSION = 'devflow-knowledge-journal 1';
const ATTRS = ['filter', 'text', 'eol', 'ident', 'working-tree-encoding'];
const TOKEN = '[0-9a-f]{32}';
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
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

// Spend a fixed share of the operation's child-process budget on each call. This
// bounds total child time without a clock. The cap also bounds each argv response.
function runner(deps) {
  let callsLeft = 16;
  const exec = deps.exec ?? execFileSync;
  return (file, args, cwd, env, input) => {
    if (callsLeft-- <= 0) return null;
    try {
      const bytes = exec(file, args, {
        cwd, env, input, stdio: ['pipe', 'pipe', 'pipe'],
        maxBuffer: GIT_BYTES, timeout: 7_500, killSignal: 'SIGKILL',
      });
      return Buffer.isBuffer(bytes) && bytes.length <= GIT_BYTES ? { status: 0, bytes } : null;
    } catch (error) {
      return Number.isInteger(error.status) && !error.signal && !error.code
        ? { status: error.status, stderr: String(error.stderr ?? '') } : null;
    }
  };
}

function gitCall(run, cwd, env, args, input) {
  return run('git', ['-c', 'core.fsmonitor=false', '--literal-pathspecs', ...args], cwd, env, input);
}

function gitLine(result) {
  if (result?.status !== 0) return null;
  const text = result.bytes.toString('utf8');
  const line = text.slice(0, -1);
  return text.endsWith('\n') && !CONTROL.test(line) && !line.includes('\ufffd') ? line : null;
}

function locate(run, cwd, env) {
  const result = gitCall(run, cwd, env, ['rev-parse', '--show-toplevel']);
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

function attributeGate(git, names) {
  const fields = records(git(['check-attr', '-z', ...ATTRS, '--', ...names]));
  if (!fields || fields.length !== names.length * ATTRS.length * 3) return fail('error');
  const blocked = new Set();
  for (let i = 0; i < fields.length; i += 3) {
    const name = names[Math.floor(i / (ATTRS.length * 3))];
    if (fields[i] !== name || fields[i + 1] !== ATTRS[(i / 3) % ATTRS.length]) return fail('error');
    if (fields[i + 2] !== 'unspecified' && fields[i + 2] !== 'unset') blocked.add(name);
  }
  // --all omits absent attributes. It distinguishes absence from a literal
  // value such as filter=unspecified, which can still select a clean driver.
  if (!blocked.size) {
    const all = records(git(['check-attr', '-z', '--all', '--', ...names]));
    if (!all || all.length % 3) return fail('error');
    const selected = new Set(names);
    for (let i = 0; i < all.length; i += 3) {
      if (!selected.has(all[i]) || !all[i + 1]) return fail('error');
      if (ATTRS.includes(all[i + 1])) blocked.add(all[i]);
    }
  }
  const autocrlf = git(['config', '--get', 'core.autocrlf']);
  const value = gitLine(autocrlf)?.toLowerCase();
  if (value === 'true' || value === 'input' || value === 'yes' || value === 'on' || value === '1') {
    return fail('unsupported git transform', names);
  }
  if (autocrlf?.status !== 1 && !['false', 'no', 'off', '0'].includes(value)) return fail('error');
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

function batchBlobs(git, staged) {
  const ids = [...new Set([...staged.values()].map((entry) => entry.blob))];
  if (!ids.length) return { ok: true, blobs: new Map() };
  const result = git(['cat-file', '--batch'], `${ids.join('\n')}\n`);
  if (result?.status !== 0) return fail('error');
  const data = result.bytes;
  const blobs = new Map();
  let i = 0;
  for (const id of ids) {
    const end = data.indexOf(10, i);
    if (end < 0 || end - i > 128) return fail('error');
    const header = data.toString('ascii', i, end).split(' ');
    if (header.length !== 3 || header[0] !== id || header[1] !== 'blob' || !/^(?:0|[1-9][0-9]{0,6})$/.test(header[2])) return fail('error');
    const next = end + 1 + Number(header[2]);
    if (data[next] !== 10) return fail('error');
    blobs.set(id, data.subarray(end + 1, next));
    i = next + 1;
  }
  return i === data.length ? { ok: true, blobs } : fail('error');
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
  // Refuse attributes before status: status can call a clean filter on a stale entry.
  const attrs = attributeGate(git, names);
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
  const data = checkedFile(file, chain, libs.read, 256,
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

function writeOwner(file, chain, identity, token) {
  const bytes = Buffer.from(`${identity.pid} ${token} ${identity.hostname} ${identity.bootId} ${identity.namespace}\n`);
  if (!unchanged(chain) || !fs.constants.O_NOFOLLOW || bytes.length > 256 || !parseOwner(bytes)) return null;
  try {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, PRIVATE);
    try {
      fs.fchmodSync(fd, PRIVATE);
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
      const stat = fs.fstatSync(fd);
      return unchanged(chain) && sameFile(stat, lstat(file)) ? { file, stat } : null;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

function sameArtifact(item) {
  const stat = lstat(item.file);
  // Removing the paired link changes nlink, not the inode or its contents.
  return sameEntry(item.stat, stat) && stat.size === item.stat.size && stat.nlink <= item.stat.nlink;
}

function stillHeld(lock) {
  return unchanged(lock.chain) && sameArtifact(lock.holder);
}

function unlinkOwned(item, chain) {
  if (!sameArtifact(item) || !unchanged(chain)) return false;
  try { fs.unlinkSync(item.file); } catch { return false; }
  return unchanged(chain);
}

function releaseLock(lock) {
  for (const entry of lock.cleanup) {
    if (!stillHeld(lock) || !unlinkOwned(entry, lock.chain)) return false;
  }
  if (!stillHeld(lock) || !unlinkOwned(lock.holder, lock.chain)) return false;
  try {
    fs.rmdirSync(lock.dir);
    return true;
  } catch (error) {
    // A successor can replace the empty folder after we remove our holder.
    return error.code === 'ENOENT' || error.code === 'ENOTEMPTY' || error.code === 'EEXIST';
  }
}

function lockTempPath(meta, token) {
  return path.join(path.dirname(meta.lock), `${LOCK}.new-${token}`);
}

function makeLockTemp(meta, identity, token) {
  const dir = lockTempPath(meta, token);
  if (!unchanged(meta.chain)) return null;
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
    const chain = directories(meta.chain, [path.basename(dir)]);
    if (!chain || !ownDirectory(chain, identity)) return null;
    const holder = writeOwner(path.join(dir, 'holder'), chain, identity, token);
    return holder ? { dir, chain, holder } : null;
  } catch { return null; }
}

function discardLockTemp(temp) {
  if (!unchanged(temp.chain)) return;
  if (lstat(temp.holder.file) !== null && !unlinkOwned(temp.holder, temp.chain)) return;
  try { fs.rmdirSync(temp.dir); } catch { /* Keep a temp we cannot prove empty. */ }
}

function breakDead(meta, seen, libs, identity, probePid, token) {
  const temp = makeLockTemp(meta, identity, token);
  if (!temp) return null;
  const source = temp.holder.file;
  const claim = path.join(meta.lock, `break-${seen.claim.token}`);
  let published;
  let moved = false;
  try {
    if (!stillHeld(temp) || !unchanged(seen.chain) || !sameFile(seen.holder.stat, lstat(seen.holder.file))) return null;
    fs.linkSync(source, claim);
    const stat = lstat(claim);
    if (!sameEntry(temp.holder.stat, stat) || stat.nlink !== 2) return null;
    published = { file: claim, stat };
    const current = readOwner(seen.holder.file, seen.chain, libs, identity);
    if (current.kind !== 'file' || !sameFile(current.stat, seen.holder.stat) || !current.bytes.equals(seen.holder.bytes) ||
        !ownerEnded(current.owner, identity, probePid) || !unchanged(seen.chain) || !unchanged(temp.chain) ||
        !sameFile(stat, lstat(source)) || !sameFile(stat, lstat(claim))) return null;
    fs.renameSync(source, current.file);
    moved = true;
    const lock = { dir: meta.lock, chain: seen.chain, holder: { file: current.file, stat },
      cleanup: [...seen.claim.order, published], token, removed: true };
    return stillHeld(lock) ? lock : null;
  } catch { return null; } finally {
    if (!moved && published) unlinkOwned(published, seen.chain);
    discardLockTemp(temp);
  }
}

function createLock(meta, identity, token) {
  const temp = makeLockTemp(meta, identity, token);
  if (!temp) return null;
  try {
    if (!stillHeld(temp)) return null;
    fs.renameSync(temp.dir, meta.lock);
    const acquired = { dir: meta.lock, chain: [...meta.chain, [meta.lock, temp.chain.at(-1)[1]]],
      holder: { ...temp.holder, file: path.join(meta.lock, 'holder') }, cleanup: [], token, removed: false };
    return stillHeld(acquired) ? acquired : null;
  } catch { return null; } finally { discardLockTemp(temp); }
}

function acquireLock(meta, seen, libs, identity, probePid) {
  const token = randomBytes(16).toString('hex');
  if (seen.kind === 'dead') return breakDead(meta, seen, libs, identity, probePid, token);
  return seen.kind === 'free' ? createLock(meta, identity, token) : null;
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

function shownPaths(paths) {
  const safe = ordered(new Set(paths.filter((name) => !CONTROL.test(name))));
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
  const env = { ...base, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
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

function main(argv, deps = {}) {
  const notices = [];
  try {
    const slug = argv[3];
    if (argv[2] !== 'check' || argv.length !== 4 || typeof slug !== 'string' || !/^[a-z0-9-]{1,50}$(?![\s\S])/.test(slug)) {
      return refused(fail('bad slug'), notices);
    }
    const cwd = fs.realpathSync(deps.cwd ?? process.cwd());
    const run = runner(deps);
    const baseEnv = deps.env ?? process.env;
    // Bootstrap without relative libraries until the installed copy is outside the checkout.
    const bootstrap = Object.fromEntries(Object.entries(baseEnv).filter(([name]) => !name.startsWith('GIT_')));
    const location = locate(run, cwd, gitEnv(bootstrap));
    if (!location.ok) return refused(location, notices);
    if (deps.helper && inside(location.root, fs.realpathSync(deps.helper))) return refused(fail('untrusted helper'), notices);
    const libs = libraries();
    const env = gitEnv(libs.scrub(baseEnv));
    const git = (args, input) => gitCall(run, location.root, env, args, input);
    const requested = kbPath(slug);
    const store = scanInventory(location.root, libs, requested);
    if (!store.ok) return refused(store, notices);
    const problems = inventoryProblems(store);
    if (!problems.ok) return refused(problems, notices);
    if (location.repo) {
      const meta = pathsForMetadata(git, location.root);
      if (!meta.ok) return refused(meta, notices);
      if (!inventoryIntact(store)) return refused(fail('unsafe path'), notices);
      const identity = deps.identity ?? hostIdentity(run, location.root, env);
      const probePid = deps.probePid ?? process.kill;
      const seen = inspectLock(meta, libs, identity, probePid);
      const lockPaths = [path.relative(location.root, meta.lock)];
      if (seen.kind === 'busy') return refused(fail('lock held', lockPaths), notices);
      if (seen.kind === 'dead') {
        const lock = acquireLock(meta, seen, libs, identity, probePid);
        if (!lock) return refused(fail('lock held', lockPaths), notices);
        if (!releaseLock(lock)) return refused(fail('lock held', lockPaths), notices);
        notices.push('KB_LOCK: removed (owner ended)');
        const kept = cleanLockTemps(meta, libs, identity, probePid);
        if (kept) notices.push(`KB_LOCK_TEMPS: kept (${kept})`);
      }
      const journalPaths = [path.relative(location.root, meta.journal)];
      const read = readJournal(meta, libs, identity.uid);
      if (!inventoryIntact(store)) return refused(fail('unsafe path'), notices);
      if (!read.ok) return refused(fail('journal', journalPaths), notices);
      if (read.journal) return fixed('migrate (recovery)', journalPaths, 0, notices);
      let intact = true;
      const verify = () => inventoryIntact(store) && unchanged(meta.chain);
      const checkedGit = (args, input) => {
        if (!intact || !(intact = verify())) return null;
        const result = git(args, input);
        return (intact = verify()) ? result : null;
      };
      const admission = gate(checkedGit, store, libs);
      if (!intact || !verify()) return refused(fail('unsafe path'), notices);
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

if (require.main === module) {
  const result = main(process.argv, { helper: __filename });
  for (const line of result.notices) process.stdout.write(`${line}\n`);
  process.stdout.write(`${result.line}\n`);
  process.exitCode = result.code;
}

module.exports = Object.freeze({ main, inventory });
