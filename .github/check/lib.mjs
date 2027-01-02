// Shared parts of the comparison of two devflow versions. No dependency.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const args = process.argv.slice(2);
export const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
export const has = name => args.includes(`--${name}`);
export const PKG = { old: path.resolve(opt('old')), new: path.resolve(opt('new')), v38: path.resolve(opt('v338')) };
export const WORK = path.resolve(opt('work'));
if (fs.existsSync(WORK)) throw new Error('the work folder exists: name a new one');
fs.mkdirSync(WORK, { recursive: true });
// The program itself also gets a home and a current folder of its own.
process.env.HOME = process.env.USERPROFILE = path.join(WORK, 'own-home'); fs.mkdirSync(process.env.HOME); process.chdir(process.env.HOME);
const JOBS = Number(opt('jobs', '2'));
const ONLY = new RegExp(opt('only', '.'));
export const SIDES = ['old', 'new'];

// Tools: links to the needed programs only, so no real `claude` or `codex` is found.
export const BIN = path.join(WORK, 'bin');
export const BIN_NOJQ = path.join(WORK, 'bin-nojq');
const which = name => (process.env.PATH ?? '').split(':').map(d => path.join(d, name)).find(f => fs.existsSync(f));
fs.mkdirSync(BIN); fs.mkdirSync(BIN_NOJQ);
fs.symlinkSync(process.execPath, path.join(BIN, 'node')); fs.symlinkSync(process.execPath, path.join(BIN_NOJQ, 'node'));
for (const t of ['git', 'jq', 'bash']) if (which(t)) fs.symlinkSync(fs.realpathSync(which(t)), path.join(BIN, t));
for (const d of ['/bin', '/usr/bin']) for (const t of fs.readdirSync(d)) {
  const to = path.join(BIN_NOJQ, t);
  if (/^(jq|claude|codex|sudo|node|npm|npx)$/.test(t) || fs.existsSync(to)) continue;
  try { fs.symlinkSync(path.join(d, t), to); } catch { /* a name that is there */ }
}
if (!fs.existsSync(path.join(BIN_NOJQ, 'git'))) fs.symlinkSync(fs.realpathSync(which('git')), path.join(BIN_NOJQ, 'git'));

export function envFor(home, extra = {}) {
  fs.mkdirSync(`${home}/.t`, { recursive: true });
  return { HOME: home, USERPROFILE: home, TMPDIR: `${home}/.t`, PATH: `${BIN}:/usr/bin:/bin:/usr/sbin:/sbin`, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0',
    LANG: 'en_US.UTF-8', TERM: 'dumb', SHELL: '/bin/bash', GIT_CONFIG_NOSYSTEM: '1', npm_config_cache: `${WORK}/npm`,
    GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z', COLUMNS: '120', ...extra };
}

/** Run one program. stdin: Buffer or string (a pipe), 'ignore' (/dev/null), or a file descriptor. */
export function run(file, argv, { cwd, env, stdin = 'ignore', limit = 60_000, feed }) {
  return new Promise(resolve => {
    const pipe = typeof stdin === 'string' && stdin !== 'ignore' || Buffer.isBuffer(stdin) || feed;
    const child = spawn(file, argv, { cwd, env, stdio: [pipe ? 'pipe' : stdin, 'pipe', 'pipe'] });
    const out = [], err = [];
    let killed = false;
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, limit);
    child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => err.push(d));
    child.on('error', e => { clearTimeout(timer); resolve({ code: `spawn ${e.code}`, out: '', err: '' }); });
    child.on('exit', () => setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, 3000).unref());
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code: killed ? 'TIME LIMIT' : code ?? signal, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }); });
    if (pipe) { child.stdin.on('error', () => {}); if (feed) feed(child.stdin); else child.stdin.end(stdin); }
  });
}

const versions = new Map();
/** The version in package.json. Only the version of the own side is masked. */
const versionOf = pkg => { if (!versions.has(pkg)) versions.set(pkg, JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).version); return versions.get(pkg); };
/** Noise rules, each narrow: paths of the case and package, times, process ids and random ids in known forms. */
export function clean(text, side, home, pkg = side) {
  let t = text.replaceAll(versionOf(PKG[pkg]), '<VERSION>');
  for (const [from, to] of [[home, '<HOME>'], [fs.realpathSync(home), '<HOME>'], [PKG[side], '<PKG>'], [PKG.v38, '<PKG>'], [PKG.old, '<PKG>'], [PKG.new, '<PKG>'], [path.dirname(PKG.old), '<MODS>'], [path.dirname(PKG.new), '<MODS>'], [path.dirname(PKG.v38), '<MODS>'], [WORK, '<WORK>']]) {
    t = t.replaceAll(from, to); for (const keep of [/[^A-Za-z0-9_.]/g, /[^A-Za-z0-9_]/g, /[^A-Za-z0-9.]/g, /[^A-Za-z0-9]/g]) { const slug = from.replace(keep, '-'); t = t.replaceAll(slug, to).replaceAll(slug.slice(1), to); }
  }
  t = t.replace(/\x1b\[999D|\x1b\[J/g, '').replace(/[◒◐◓◑]  [^\n│◇◆■▲●◒◐◓◑]*/g, '').replace(/\(node:\d+\)/g, '(node:<PID>)').replace(/\b49[78][78]\b/g, '<PORT>').replace(/\bkill \d+/g, 'kill <PID>');
  return t.replace(/\b20\d\d-\d\d-\d\d[T _]\d\d:?\d\d(?::?\d\d)?(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?/g, '<TIME>').replace(/\b20\d\d-\d\d-\d\d\b/g, '<DATE>')
    .replace(/\b20\d{6}T?-?\d{6}(?:Z)?(?:-[0-9a-f]{8})?\b/g, '<STAMP>').replace(/\b1[789]\d{8}(?:\d{3})?(?:\.\d+)?\b/g, '<EPOCH>')
    .replace(/\b(pid|PID|ppid)("?[=: ]+)\d+/g, '$1$2<PID>').replace(/\.tmp\.\d+/g, '.tmp.<PID>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<UUID>');
}

/** Every entry below a folder: type, mode, link target, and the hash of the cleaned text. */
export function tree(home, side, skip = /(^|\/)(\.git|\.t)(\/|$)/, pkg = side) {
  const res = new Map(); const texts = new Map(); const own = new Set();
  const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name); const rel = path.relative(home, full);
    if (skip.test(rel)) continue;
    const st = fs.lstatSync(full); const key = clean(rel, side, home);
    const mode = (st.mode & 0o7777).toString(8);
    if (st.isSymbolicLink()) res.set(key, `link ${clean(fs.readlinkSync(full), side, home)}`);
    else if (st.isDirectory()) { res.set(key, `dir ${mode}`); try { walk(full); } catch (x) { res.set(key, `dir ${mode} ${x.code}`); } }
    else if (st.isFile()) { if (equalsPackage(key, full, side)) own.add(key); let text; try { text = clean(fs.readFileSync(full, 'latin1'), side, home, pkg); } catch (x) { text = x.code; } if (/(^|\/)(relay\.json|relay\.log|boot\.log|proxy\.pid)$/.test(rel)) text = text.replace(/\d+/g, '#').split('\n').map(l => l.length > 400 ? l.slice(0, 400) : l).sort().filter((l, i, all) => l !== all[i - 1]).join('\n').replace(/"nonce":"[0-9a-f#]+"/, '"nonce":"<ID>"');
      res.set(key, `file ${mode} ${createHash('sha256').update(text, 'latin1').digest('hex').slice(0, 16)}`); texts.set(key, text); }
    else res.set(key, 'other');
  } };
  walk(home); return { res, texts, own };
}

/** The lines that only one side has, in order. */
export function lineDiff(a, b, max = 3000) {
  let x = a.split('\n'), y = b.split('\n');
  let i = 0; while (i < x.length && i < y.length && x[i] === y[i]) i++;
  let p = x.length, q = y.length; while (p > i && q > i && x[p - 1] === y[q - 1]) { p--; q--; }
  x = x.slice(i, p); y = y.slice(i, q); const out = [];
  if (x.length * y.length > 4_000_000) out.push(...x.map(l => `- ${l}`), ...y.map(l => `+ ${l}`));
  else {
    const n = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let r = x.length - 1; r >= 0; r--) for (let c = y.length - 1; c >= 0; c--) n[r][c] = x[r] === y[c] ? n[r + 1][c + 1] + 1 : Math.max(n[r + 1][c], n[r][c + 1]);
    let r = 0, c = 0; while (r < x.length || c < y.length) {
      if (r < x.length && c < y.length && x[r] === y[c]) { r++; c++; } else if (c >= y.length || r < x.length && n[r + 1][c] >= n[r][c + 1]) out.push(`- ${x[r++]}`); else out.push(`+ ${y[c++]}`);
    }
  }
  const cut = out.slice(0, max).map(l => l.slice(0, 300)); if (out.length > max) cut.push(`... ${out.length - max} more lines`);
  return cut;
}
/** The file of the package that an installed file comes from. */
const SOURCES = [[/^\.devflow\/scripts\/(.+)$/, ['src/assets/scripts/', 'dist/']], [/^\.claude\/skills\/devflow:(.+)$/, ['src/assets/skills/']]];
function source(key, pkg) {
  for (const [re, tops] of SOURCES) { const m = re.exec(key); if (m) for (const top of tops) { const f = path.join(pkg, top + m[1]); if (fs.existsSync(f) && fs.statSync(f).isFile()) return fs.readFileSync(f); } }
  return undefined;
}
const equalsPackage = (key, file, side) => { const want = source(key, PKG[side]); try { return want !== undefined && want.equals(fs.readFileSync(file)); } catch { return false; } };
/** Files that the old package has too, but only the new version installs. */
const ADDED = new Set(['.devflow/scripts/core/echo-value.js']);
/** A changed file of the package itself: each side has exactly the file of its own package (or none, if the package has none), with the same mode. */
function shipped(k, a, b) {
  const ok = (t, side) => t.res.has(k) ? t.own.has(k) : source(k, PKG[side]) === undefined || side === 'old' && ADDED.has(k);
  const mode = t => t.res.get(k)?.split(' ')[1];
  return (a.own.has(k) || b.own.has(k)) && ok(a, 'old') && ok(b, 'new') && (!a.res.has(k) || !b.res.has(k) || mode(a) === mode(b));
}
export function treeDiff(a, b, allowed = new Set()) {
  const out = [];
  for (const k of new Set([...a.res.keys(), ...b.res.keys()])) {
    if (a.res.get(k) === b.res.get(k)) continue;
    if (shipped(k, a, b)) { allowed.add(k); continue; }
    out.push(`${k}: ${a.res.get(k) ?? 'absent'} | ${b.res.get(k) ?? 'absent'}`);
    if (a.texts.has(k) && b.texts.has(k)) out.push(...lineDiff(a.texts.get(k), b.texts.get(k), 200));
  }
  return out;
}

const cases = [];
export const add = (name, fn) => { if (ONLY.test(name)) cases.push({ name, fn }); };
/** fn returns { diffs: string[], proof: string }. */
export async function main(extra = () => []) {
  const started = Date.now(); const results = []; let next = 0;
  await Promise.all(Array.from({ length: JOBS }, async () => { while (next < cases.length) {
    const c = cases[next++];
    try { const r = await c.fn(c.name); results.push({ ...c, ...r, state: r.diffs.length ? 'DIFF' : 'SAME' }); }
    catch (e) { results.push({ ...c, diffs: [String(e.stack).slice(0, 900)], proof: '', state: 'ERROR' }); }
  } }));
  results.sort((a, b) => a.name < b.name ? -1 : 1);
  for (const r of results) console.log(`${r.state} ${r.name} ${r.proof}`);
  for (const r of results.filter(x => x.state !== 'SAME')) { console.log(`\n### ${r.state} ${r.name}`); for (const d of r.diffs.slice(0, 6000)) console.log(`  ${d}`); if (r.diffs.length > 6000) console.log(`  ... ${r.diffs.length - 6000} more`); }
  for (const l of extra()) console.log(l);
  const n = s => results.filter(r => r.state === s).length;
  console.log(`\nTOTAL ${results.length}: SAME ${n('SAME')}, DIFF ${n('DIFF')}, ERROR ${n('ERROR')}; ${Math.round((Date.now() - started) / 1000)} s; ${process.platform} node ${process.version}`);
  process.exitCode = results.every(r => r.state === 'SAME') ? 0 : 1;
}
export const SYSTEM_FILES = ['/Library/Application Support/ClaudeCode/managed-settings.json', '/etc/claude-code/managed-settings.json'];
export const systemHash = () => SYSTEM_FILES.map(f => { try { return createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch (e) { return e.code; } }).join();
