// Cases on files, locks, processes and the curation store. Plain Node, no product code but the curation scripts.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { all, devflow, filesBelow, gitRepo, hold, note, pathKey, run, say, sleep, userEnv } from './lib.mjs';

const W = 'C:\\w3\\data'; fs.mkdirSync(W, { recursive: true });
const me = process.argv[1];
const attempt = f => { try { const v = f(); return `ok${v === undefined ? '' : ` ${v}`}`; } catch (e) { return e.code ?? e.message; } };
// --- small child programs of the cases
const child = process.env.W3_CHILD;
if (child === 'rename') {
  const [db, mode] = [process.argv[3], process.argv[2]];
  const dir = path.dirname(db);
  console.log(JSON.stringify({ rename: attempt(() => fs.renameSync(db, `${db}.moved`)), unlink: attempt(() => fs.unlinkSync(db)), folder: attempt(() => fs.renameSync(dir, `${dir}-moved`)), mode }));
  process.exit(0);
}
if (child === 'late') { setTimeout(() => { fs.writeFileSync(process.argv[2], 'late'); process.exit(0); }, 5000); await sleep(20000); }
if (child === 'parent') {
  const c = spawn(process.execPath, [me, process.argv[2]], { env: { ...process.env, W3_CHILD: 'late' }, detached: process.argv[3] === 'yes', stdio: 'ignore', windowsHide: true });
  c.unref(); process.exit(0);
}
if (child === 'lock') {
  const { createRequire } = await import('node:module');
  const { acquireMkdirLock, releaseLock } = createRequire(import.meta.url)(process.argv[2]);
  const errors = {}; let got = 0;
  for (let i = 0; i < 5000; i++) { try { if (acquireMkdirLock(process.argv[3], 30000)) { got++; releaseLock(process.argv[3]); } else errors.timeout = (errors.timeout ?? 0) + 1; } catch (e) { errors[`${e.code} ${e.syscall}`] = (errors[`${e.code} ${e.syscall}`] ?? 0) + 1; } }
  console.log(JSON.stringify({ got, errors })); process.exit(0);
}
if (child === 'put') {
  const [helper, n] = process.argv.slice(2); const bad = [];
  for (let i = 0; i < 100; i++) {
    const r = spawnSync(process.execPath, [helper, 'put-observation', '--create'], { input: obs(`obs_w3_${n}_${i}`, i), encoding: 'utf8', env: { ...process.env, W3_CHILD: '' } });
    if (r.status !== 0) bad.push(r.stderr.slice(0, 200));
  }
  console.log(JSON.stringify({ bad: bad.length, first: bad[0] })); process.exit(0);
}
function obs(id, i) { return JSON.stringify({ id, type: 'decision', title: `Measure number ${id}`, rule: `Keep the value of case ${id} as it is`, why: 'The measuring script needs a row', scope: ['area:measure'], provenance: 'measuring script' }); }
const kid = (kind, args, o = {}) => new Promise(r => { const c = spawn(process.execPath, [me, ...args], { ...o, env: { ...(o.env ?? process.env), W3_CHILD: kind }, stdio: ['ignore', 'pipe', 'pipe'] }); let t = ''; c.stdout.on('data', d => { t += d; }); c.stderr.on('data', d => { t += d; }); c.on('exit', () => r(t.trim())); });

let installed;
function curationRepo(name, dir = `${W}\\${name}`) {
  const home = `${W}\\cur-home`, env = userEnv(home);
  gitRepo(dir, env);
  if (!installed) { installed = devflow(['init', '--recommended', '--curation'], { cwd: dir, env }); note('curation', `init exit ${installed.code}`); }
  fs.mkdirSync(path.join(dir, '.devflow', 'curation'), { recursive: true });
  return { env, dir, helper: `${home}\\.devflow\\scripts\\hooks\\json-helper.cjs`, lock: `${home}\\.devflow\\scripts\\hooks\\lib\\mkdir-lock.cjs`, cur: path.join(dir, '.devflow', 'curation') };
}
const op = (c, args, input) => run(process.execPath, [c.helper, ...args], { cwd: c.dir, env: c.env, input });

await all({
  async W1() {
    const d = `${W}\\w1`; fs.mkdirSync(d, { mode: 0o700 }); const f = `${d}\\f`; fs.writeFileSync(f, 'x', { mode: 0o600 });
    const look = p => { const fd = fs.openSync(p, 'r'); const a = fs.lstatSync(p, { bigint: true }), b = fs.fstatSync(fd, { bigint: true }); fs.closeSync(fd); return { same: a.dev === b.dev && a.ino === b.ino && a.nlink === b.nlink, dev: `${a.dev}/${b.dev}`, mode: (Number(a.mode) & 0o777).toString(8), uid: Number(a.uid), nlink: Number(a.nlink) }; };
    const a = look(f); let b; try { b = look(d); } catch (e) { b = e.code; }
    const num = fs.lstatSync(f).dev === (() => { const fd = fs.openSync(f, 'r'); const v = fs.fstatSync(fd).dev; fs.closeSync(fd); return v; })();
    const k = fs.constants;
    say('W1', a.same && a.uid === 0 && a.mode === '666' ? 'true' : 'false', `node ${process.version}: file ${JSON.stringify(a)}, folder ${JSON.stringify(b)}; dev as a number is equal: ${num}`);
    say('C-P5', [k.O_NOFOLLOW, k.O_NONBLOCK, k.O_DIRECTORY, process.getuid].every(x => x === undefined) ? 'true' : 'false', `O_NOFOLLOW ${k.O_NOFOLLOW}, O_NONBLOCK ${k.O_NONBLOCK}, O_DIRECTORY ${k.O_DIRECTORY}, getuid ${typeof process.getuid}`);
  },
  async D3d() {
    const d = `${W}\\d3d`; fs.mkdirSync(d); let fd;
    const o = attempt(() => { fd = fs.openSync(d, 'r'); return 'opened'; });
    const s = fd === undefined ? 'not tried' : attempt(() => fs.fsyncSync(fd));
    fs.writeFileSync(`${d}\\f`, 'x'); const ff = fs.openSync(`${d}\\f`, 'r+'); const c = attempt(() => fs.fsyncSync(ff)); fs.closeSync(ff);
    const fr = fs.openSync(`${d}\\f`, 'r'); const c2 = attempt(() => fs.fsyncSync(fr)); fs.closeSync(fr);
    say('D3d', o.startsWith('ok') && s.startsWith('ok') ? 'false' : 'true', `folder: open ${o}, fsync ${s}; control, a file open for writing: fsync ${c}; a file open for reading: ${c2}`);
  },
  async W2() {
    const { DatabaseSync } = await import('node:sqlite');
    const make = n => { const d = `${W}\\${n}`; fs.mkdirSync(d); const db = new DatabaseSync(`${d}\\a.db`); db.exec('CREATE TABLE t(a); BEGIN EXCLUSIVE'); return [d, db]; };
    const [d, db] = make('w2');
    const held = JSON.parse(await kid('rename', ['held', `${d}\\a.db`])); db.close();
    const [d2, db2] = make('w2-free'); db2.close();
    const free = JSON.parse(await kid('rename', ['free', `${d2}\\a.db`]));
    say('W2', [held.rename, held.unlink, held.folder].every(x => /EBUSY|EPERM|EACCES/.test(x)) ? 'true' : 'false', `another process while the database is open: ${JSON.stringify(held)}; control, closed: ${JSON.stringify(free)}`);
    const [d3, db3] = make('w3');
    const own = attempt(() => fs.renameSync(d3, `${d3}-moved`)); db3.close();
    const after = attempt(() => fs.renameSync(fs.existsSync(d3) ? d3 : `${d3}-moved`, `${d3}-end`));
    say('W3', own.startsWith('ok') ? 'false' : 'true', `the process that holds the database renames its folder: ${own}; control, after the close: ${after}`);
  },
  async W4() {
    const c = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' }); await sleep(500);
    const live = attempt(() => process.kill(c.pid, 0)); const end = new Promise(r => c.on('exit', r)); c.kill(); await end; await sleep(300);
    const dead = attempt(() => process.kill(c.pid, 0));
    say('W4', live.startsWith('ok') && dead === 'ESRCH' ? 'true' : 'false', `live child: ${live}; ended child: ${dead}`);
  },
  async W5() {
    const t = {};
    for (const how of ['yes', 'no']) { spawnSync(process.execPath, [me, `${W}\\late-${how}`, how], { env: { ...process.env, W3_CHILD: 'parent' }, windowsHide: true }); }
    await sleep(9000);
    for (const how of ['yes', 'no']) t[how] = fs.existsSync(`${W}\\late-${how}`);
    say('W5', t.yes ? 'true' : 'false', `the parent ended, the child wrote its file 5 s later: detached ${t.yes}, not detached ${t.no}`);
  },
  async W6() {
    const r = spawnSync(process.execPath, ['-p', 'Object.keys(process.env).sort().join(" ")'], { env: {}, encoding: 'utf8' });
    const keys = r.stdout.trim().split(' ');
    say('W6', ['SYSTEMROOT', 'USERPROFILE', 'TEMP'].every(k => keys.some(x => x.toUpperCase() === k)) && !keys.some(x => x.toUpperCase() === 'APPDATA') ? 'true' : 'false', `env {} gives the child: ${keys.join(' ')}`);
  },
  async W7() {
    const repo = `${W}\\w7`; gitRepo(repo, userEnv(`${W}\\w7-home`)); const t = [];
    for (let i = 0; i < 20; i++) { const s = performance.now(); execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo }); t.push(performance.now() - s); }
    t.sort((a, b) => a - b); say('W7', t.at(-1) < 1000 ? 'true' : 'false', `20 times git: middle ${Math.round(t[10])} ms, longest ${Math.round(t.at(-1))} ms`);
  },
  async W8() {
    const acl = p => run('icacls', [p]).out.split('\n').slice(0, 9).map(l => l.trim()).filter(l => l && !/Successfully/.test(l)).join(' ; ').replaceAll(p, '').slice(0, 420);
    const list = [`${process.env.USERPROFILE}\\w3-acl`, 'C:\\w3-acl', 'D:\\w3-acl'];
    const open = [];
    for (const p of list) { fs.mkdirSync(p); const a = acl(p); open.push(/BUILTIN\\Users|Everyone|Authenticated Users/i.test(a)); note('W8', `${p.slice(0, 9)}: ${a}`); }
    const u = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
    run('icacls', [list[1], '/inheritance:r', '/grant:r', `${u}:(OI)(CI)F`]); note('W8', `C: after the change: ${acl(list[1])}`);
    say('W8', !open[0] && open[1] ? 'true' : 'false', `other users have a right by default: below the profile ${open[0]}, below C:\\ ${open[1]}, on D: ${open[2]}`);
  },
  async W9() {
    const a = `${W}\\w9-cmd`, b = `${W}\\w9-exe`; fs.mkdirSync(a); fs.mkdirSync(b);
    fs.writeFileSync(`${a}\\claude.cmd`, '@echo from-cmd\r\n'); fs.copyFileSync(process.execPath, `${b}\\claude.exe`);
    const go = (d, file, o = {}) => { const env = { ...process.env }; env[pathKey(env)] = `${d};C:\\Windows\\System32`; const r = spawnSync(file, ['--version'], { env, encoding: 'utf8', cwd: W, ...o }); return r.error?.code ?? `exit ${r.status} ${r.stdout.trim()}`; };
    const c = go(a, 'claude'), c2 = go(a, `${a}\\claude.cmd`), c3 = go(a, 'claude', { shell: true }), e = go(b, 'claude');
    say('W9', /ENOENT|EINVAL/.test(c) && e.startsWith('exit 0') ? 'true' : 'false', `.cmd by name: ${c}; .cmd by full path: ${c2}; .cmd with a shell: ${c3}; .exe by name: ${e}`);
  },
  async B15() {
    const c = curationRepo('b15'); const lock = path.join(c.cur, '.w3.lock');
    const r = await Promise.all([0, 1].map(() => kid('lock', [c.lock, lock], { env: c.env })));
    const one = await kid('lock', [c.lock, `${lock}-alone`], { env: c.env });
    say('B15', /EPERM|EACCES|EBUSY/.test(r.join()) ? 'true' : 'false', `two processes, 5,000 times each: ${r.join(' ')}; control, one process: ${one}`);
  },
  async D13() {
    const c = curationRepo('d13');
    const first = op(c, ['put-observation', '--create'], obs('obs_w3_first', 0)); note('D13', `control, one create: exit ${first.code} ${first.all.slice(0, 300)}; files ${filesBelow(c.cur).join(' ')}`);
    if (first.code !== 0) { say('D13', 'unclear', 'the control did not write'); return; }
    const t = Date.now(), r = await Promise.all([...Array(8).keys()].map(n => kid('put', [c.helper, String(n)], { cwd: c.dir, env: c.env })));
    const rows = fs.readFileSync(path.join(c.cur, 'decisions-log.jsonl'), 'utf8').trim().split('\n').length;
    const bad = r.map(x => JSON.parse(x)).reduce((s, x) => s + x.bad, 0);
    say('D13', bad > 0 ? 'true' : 'false', `8 processes, 100 creates each: ${bad} ended with an error, ${rows - 1} of 800 rows are in the log, ${Math.round((Date.now() - t) / 1000)} s; first error: ${r.map(x => JSON.parse(x).first).find(Boolean) ?? 'none'}; files: ${filesBelow(c.cur).join(' ')}`);
  },
  async D14() {
    const c = curationRepo('d14');
    op(c, ['put-observation', '--create'], obs('obs_w3_one', 0)); const a = op(c, ['assign-anchor', 'decision', 'obs_w3_one']);
    note('D14', `control: assign-anchor exit ${a.code} ${a.all.slice(0, 200)}; files ${filesBelow(c.cur).join(' ')}`);
    {
      op(c, ['put-observation', '--create'], obs('obs_w3_half', 9)); const ix = path.join(c.cur, 'index.md'), k = await hold(ix, 'Read', 60000);
      const r = op(c, ['assign-anchor', 'decision', 'obs_w3_half']); await k.end();
      const id = /ADR-\d+/.exec(op(c, ['show', 'obs_w3_half']).out)?.[0] ?? 'none', has = f => id !== 'none' && fs.readFileSync(path.join(c.cur, f), 'utf8').includes(id);
      const before = `ledger ${has('decisions-ledger.jsonl')}, decisions.md ${has('decisions.md')}, index.md ${has('index.md')}`;
      op(c, ['put-observation', '--create'], obs('obs_w3_later', 10)); const mid = has('index.md'); op(c, ['assign-anchor', 'decision', 'obs_w3_later']);
      say('D14-half', r.code !== 0 && id !== 'none' ? 'true' : 'false', `index.md held, assign-anchor exit ${r.code}, but the entry has the number ${id}: ${before}; index.md after the next create: ${mid}; after the next assign-anchor: ${has('index.md')}`);
    }
    for (const f of ['decisions-log.jsonl', 'decisions-ledger.jsonl', 'index.md']) {
      const full = path.join(c.cur, f); if (!fs.existsSync(full)) { note('D14', `${f} is not there`); continue; }
      const old = fs.readFileSync(full, 'utf8'), id = `obs_w3_${f.replace(/\W/g, '_')}`.toLowerCase();
      op(c, ['put-observation', '--create'], obs(id, 1));
      const prior = fs.readFileSync(full, 'utf8');
      const k = await hold(full, 'Read', 60000);
      const r = f === 'decisions-log.jsonl' ? op(c, ['put-observation', '--create'], obs(`${id}_b`, 2)) : op(c, ['assign-anchor', 'decision', id]);
      await k.end();
      const same = fs.readFileSync(full, 'utf8') === prior, tmp = filesBelow(c.cur).filter(x => /tmp/.test(x));
      const again = f === 'decisions-log.jsonl' ? op(c, ['put-observation', '--create'], obs(`${id}_b`, 2)) : op(c, ['assign-anchor', 'decision', id]);
      say(`D14-${f}`, r.code !== 0 && same ? 'true' : 'false', `held by another program: exit ${r.code} ${r.all.slice(0, 220)}; the file is whole: ${same}; left: ${tmp.join(' ') || 'nothing'}; after the release: exit ${again.code} ${again.all.slice(0, 120)}; was ${old.length} characters`);
    }
  },
  async D12() {
    const row = '{"role":"user","content":"hello","ts":1,"session_id":"w3"}\n';
    const control = curationRepo('d12-ntfs'); fs.writeFileSync(path.join(control.cur, '.pending-turns.jsonl'), row);
    const ok = op(control, ['claim-queue']);
    fs.writeFileSync(`${W}\\mk.txt`, `create vdisk file="${W}\\x.vhdx" maximum=300 type=expandable\r\nattach vdisk\r\nconvert mbr\r\ncreate partition primary\r\nformat fs=exfat quick label=w3\r\nassign letter=X\r\n`);
    const dp = run('diskpart', ['/s', `${W}\\mk.txt`]); await sleep(3000);
    if (!fs.existsSync('X:\\')) { say('D12', 'unclear', `no exFAT disk: ${dp.all.slice(-300)}`); return; }
    const env = userEnv(`${W}\\cur-home`); run('git', ['init', '-q', 'X:\\probe'], { env, cwd: W }); const st = run('git', ['status'], { cwd: 'X:\\probe', env });
    note('D12', `git status on exFAT: exit ${st.code} ${st.all.slice(0, 200)}`);
    run('git', ['config', '--global', '--add', 'safe.directory', '*'], { env, cwd: W });
    const c = curationRepo('', 'X:\\repo'); const q = path.join(c.cur, '.pending-turns.jsonl'); fs.writeFileSync(q, row);
    const link = attempt(() => fs.linkSync(q, `${q}.w3`));
    const r = op(c, ['claim-queue']);
    say('D12', ok.code !== 0 ? 'unclear' : r.code !== 0 || !/claimed/.test(r.out) ? 'true' : 'false', `a hard link on exFAT gives ${link}; claim-queue exit ${r.code} ${r.all.slice(0, 250)}; files: ${filesBelow(c.cur).join(' ')}; control on NTFS: exit ${ok.code} ${ok.out}`);
  },
});
