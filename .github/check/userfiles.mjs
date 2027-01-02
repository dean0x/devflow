// The user's own files beside devflow's: each must stay as it is, and both versions must do the same.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { PKG, SIDES, WORK, add, clean, envFor, has, lineDiff, main, run, systemHash, tree, treeDiff } from './lib.mjs';
import { project } from './project.mjs';
if (has('old-old')) PKG.new = PKG.old;
const before = systemHash(), node = process.execPath, allowed = new Set(), w = s => s.split(' ');
const lost = {}; // planted name -> side -> the first step after which it was not the same

const legacy = (await import(pathToFileURL(path.join(PKG.old, 'dist/targets/claude-code/legacy.js')).href)).LEGACY_SKILL_NAMES;
const SKILLS = ['devflow.x', 'devflow.compliance', 'devflow.git', 'devflow.security', 'devflow.compliance.tmp', 'devflow.software-design', 'devflow', 'devflow-x', 'my-skill', 'security', 'git', 'Devflow:x', ...legacy.filter(n => !n.startsWith('devflow:'))];
const NAMESPACE = ['devflow:x', 'devflow:security-mine', 'devflow:a b'];
const hashOf = p => { let st; try { st = fs.lstatSync(p); } catch { return 'absent'; } if (st.isSymbolicLink()) return `link ${fs.readlinkSync(p).split('/').slice(-2).join('/')}`;
  if (st.isDirectory()) return `dir ${(st.mode & 0o777).toString(8)} {${fs.readdirSync(p).sort().map(n => `${n}=${hashOf(path.join(p, n))}`).join()}}`; return `file ${(st.mode & 0o777).toString(8)} ${createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 10)}`; };
function plant(home) {
  const list = []; const C = `${home}/.claude`; const file = (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
  for (const n of [...SKILLS, ...NAMESPACE]) { file(`${C}/skills/${n}/SKILL.md`, `---\nname: ${n}\n---\nmine ${n}\n`); file(`${C}/skills/${n}/references/deep.md`, `deep ${n}\n`); list.push(`.claude/skills/${n}`); }
  file(`${C}/skills/devflow.note`, 'a note'); file(`${home}/outside/SKILL.md`, 'outside'); fs.symlinkSync(`${home}/outside`, `${C}/skills/devflow.link`); fs.symlinkSync(`${home}/outside`, `${C}/skills/devflow.design-review`);
  list.push('.claude/skills/devflow.note', '.claude/skills/devflow.link', '.claude/skills/devflow.design-review', 'outside');
  for (const k of ['agents', 'commands', 'rules']) { for (const n of ['mine.md', 'devflow.md', 'devflow.code.md', 'code.md', 'sub/own.md']) { file(`${C}/${k}/${n}`, `mine ${k} ${n}\n`); list.push(`.claude/${k}/${n}`); } file(`${C}/${k}/devflow/zz-mine.md`, `inside ${k}\n`); list.push(`.claude/${k}/devflow/zz-mine.md`); }
  file(`${C}/CLAUDE.md`, '# mine\n'); file(`${C}/keybindings.json`, '{}'); file(`${home}/.devflow/tracker/jira.md`, 'my notes\n'); list.push('.claude/CLAUDE.md', '.claude/keybindings.json', '.devflow/tracker/jira.md');
  return list;
}
const SETTINGS = { model: 'opus', permissions: { allow: ['Bash(ls:*)'] }, statusLine: { type: 'command', command: '~/.claude/statusline.sh' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } };

function scenario(name, steps, { shadows = false } = {}) {
  add(name, async () => {
    const seen = {};
    await Promise.all(SIDES.map(async side => {
      const home = path.join(WORK, side, name.replace(/[^A-Za-z0-9.-]/g, '_'), 'home'); fs.mkdirSync(`${home}/.claude`, { recursive: true }); const env = envFor(home); const proj = await project(home, env);
      const list = plant(home); fs.writeFileSync(`${home}/.claude/settings.json`, JSON.stringify(SETTINGS, null, 2)); const start = Object.fromEntries(list.map(k => [k, hashOf(path.join(home, k))])); seen[side] = [];
      for (const step of steps) {
        if (typeof step === 'function') { step(home); continue; }
        const { pkg = side, argv } = Array.isArray(step) ? { argv: step } : step; const r = await run(node, [path.join(PKG[pkg], 'dist/cli.js'), ...argv], { cwd: proj, env });
        const now = Object.fromEntries(list.map(k => [k, hashOf(path.join(home, k))])); const gone = list.filter(k => now[k] !== start[k]);
        for (const k of gone) { lost[k] ??= {}; lost[k][side] ??= `${name}: ${argv.join(' ')} (${now[k].slice(0, 30)})`; }
        const notes = [];
        if (argv.includes('--dry-run')) for (const k of list) if (r.out.split('\n').some(l => l.trim().replace(/^[│●\-• ]+/, '').endsWith(k))) notes.push(`dry run names ${k}`);
        if (shadows) { const S = `${home}/.claude`; const text = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
          notes.push(`shadow kept: ${['skills/security/SKILL.md', 'skills/compliance/SKILL.md', 'rules/security.md'].map(f => text(`${home}/.devflow/${f}`).includes('MY TEXT'))}; installed: ${[text(`${S}/skills/devflow:security/SKILL.md`), text(`${S}/skills/devflow:compliance/SKILL.md`), text(`${S}/rules/devflow/security.md`)].map(t => t.includes('MY TEXT'))}`); }
        const s = JSON.parse(fs.readFileSync(`${home}/.claude/settings.json`, 'utf8')); notes.push(`own settings: ${s.model === 'opus' && s.permissions?.allow?.includes('Bash(ls:*)') && JSON.stringify(s.hooks?.Stop ?? '').includes('echo mine')}, status line: ${s.statusLine?.command === '~/.claude/statusline.sh'}`);
        seen[side].push({ label: argv.join(' '), code: r.code, out: clean(r.out, side, home, pkg), err: clean(r.err, side, home, pkg), t: tree(home, side, undefined, pkg), gone, notes });
      }
    }));
    const diffs = []; const info = [];
    seen.old.forEach((a, i) => { const b = seen.new[i]; if (a.code !== b.code) diffs.push(`${a.label}: exit ${a.code} | ${b.code}`); for (const k of ['out', 'err']) if (a[k] !== b[k]) diffs.push(`${a.label}: std${k}`, ...lineDiff(a[k], b[k]));
      for (const k of ['gone', 'notes']) if (a[k].join() !== b[k].join()) diffs.push(`${a.label}: ${k} ${a[k]} | ${b[k]}`); const d = treeDiff(a.t, b.t, allowed); if (d.length) diffs.push(`${a.label}: files`, ...d); info.push(`${b.code}/${b.gone.length}`); });
    return { diffs, proof: `exit/changed-user-files=${info.join(' ')} planted=${Object.keys(seen.old[0].t.res).length || seen.old[0].t.res.size} last: ${seen.new.at(-1).notes.join('; ').slice(0, 300)}` };
  });
}
const R = w('init --recommended'), ALL = w('init --recommended --behavior --compliance gdpr,hipaa --tracker jira'), END = [w('uninstall --dry-run'), w('uninstall --yes')];
scenario('init uninstall', [R, R, ...END]); scenario('init all uninstall', [ALL, ALL, ...END]); scenario('plugins', [w('init --plugin=implement'), w('init --plugin=code-review,typescript'), R, w('uninstall --plugin implement'), ...END]);
scenario('switches', [R, ...['compliance', 'curation', 'tdd', 'design', 'rules', 'behavior', 'hud', 'memory'].flatMap(c => [[c, '--disable'], [c, '--enable'], [c, '--disable']]), R, ...END]);
scenario('uninstall only', END); scenario('keep docs', [R, w('uninstall --keep-docs --yes'), R, w('init --recommended --reset'), ...END]);
for (const from of ['v38', 'old']) scenario(`update ${from}`, [{ pkg: from, argv: ALL }, R, ALL, ...END]);
const edit = home => { for (const f of ['skills/security/SKILL.md', 'skills/compliance/SKILL.md', 'rules/security.md']) { const p = `${home}/.devflow/${f}`; if (fs.existsSync(p)) fs.appendFileSync(p, '\nMY TEXT\n'); } };
scenario('shadows', [ALL, w('skills shadow security'), w('skills shadow compliance'), w('rules shadow security'), edit, ALL, w('skills list'), w('rules --list'), w('compliance --disable'), w('compliance --enable'), R, ...END], { shadows: true });
scenario('shadows update', [{ pkg: 'v38', argv: ALL }, { pkg: 'v38', argv: w('skills shadow security') }, { pkg: 'v38', argv: w('skills shadow compliance') }, edit, ALL, ...END], { shadows: true });

// The functions with a part for Windows: on this system each answer is the one of the old version.
fs.writeFileSync(path.join(WORK, 'units.mjs'), `
import * as fs from 'node:fs'; import { pathToFileURL } from 'node:url';
const [pkg, dir] = process.argv.slice(2); const load = f => import(pathToFileURL(pkg + '/dist/' + f).href); const out = []; const say = (k, v) => out.push(k + ' ' + JSON.stringify(v));
const P = await load('core/plugins.js'), H = await load('targets/claude-code/hooks.js'), I = await load('targets/claude-code/post-install.js'), O = await load('core/read-own-file.js'), L = await load('core/proxy-update-lock.js');
const names = ['', 'x', 'devflow:', 'devflow:x', 'devflow:devflow:x', 'devflow.x', 'devflow.', 'a:b', 'DEVFLOW:x', 'devflow:a b', 'é', 'devflow', 'devflow-x'];
for (const n of names) { say('folder ' + n, (P.skillFolderName ?? P.prefixSkillName)(n)); say('name ' + n, P.skillNameOfFolder ? P.skillNameOfFolder(n) : n.startsWith('devflow:') ? P.unprefixSkillName(n) : null); }
for (const d of ['/h/.devflow', '/h a/.devflow', '/h"$x/.devflow', 'C:/h/.devflow', 'C:\\\\h\\\\.devflow']) { say('hook ' + d, H.runHookCommand(d, 'capture-turn')); say('template ' + d, I.substituteSettingsTemplate('{"a":"\${DEVFLOW_DIR}/scripts/hooks/run-hook capture-turn","b":"\${DEVFLOW_DIR}/scripts/hud.sh"}', d)); }
const is = H.endsWithAny([H.runHookSuffix('capture-turn')]);
for (const c of ['/h/scripts/hooks/run-hook capture-turn', ' /h/scripts/hooks/run-hook capture-turn \\n', 'bash "/h/scripts/hooks/run-hook" capture-turn', 'bash "/h/scripts/hooks/run-hook capture-turn"', 'C:\\\\h\\\\scripts\\\\hooks\\\\run-hook capture-turn', '/h/scripts/hooks/run-hook capture-turn x', '', 7, null, undefined]) say('is ' + c, is({ command: c }));
const file = (n, mode, text = 'x') => { fs.writeFileSync(dir + '/' + n, text); fs.chmodSync(dir + '/' + n, mode); return dir + '/' + n; };
const files = [file('a', 0o600), file('b', 0o644), file('c', 0o620), file('d', 0o400), file('e', 0o600, 'x'.repeat(200)), file('f', 0o000), '/etc/hosts', dir, dir + '/absent', dir + '/fifo', '/dev/null']; fs.symlinkSync(dir + '/a', dir + '/ln'); fs.symlinkSync(dir + '/none', dir + '/dangling'); files.push(dir + '/ln', dir + '/dangling');
for (const f of files) for (const mode of ['exact-0600', 'private', 'any', undefined]) for (const maxBytes of [100, 0, -1, 1.5]) { const r = O.readOwnFileSync(f, { mode, maxBytes }); say('read ' + f.replace(dir, '') + ' ' + mode + ' ' + maxBytes, { kind: r.kind, reason: r.reason, size: (r.text ?? r.bytes ?? r.value ?? '').length }); }
const lock = async (label, root) => { const r = await L.withProxyUpdateLock(root, async h => 'did', { wait: 'none' }).catch(e => 'threw ' + e.message); let left; try { left = fs.readdirSync(root).sort(); } catch (e) { left = e.code; } say('lock ' + label, [r, left.map?.(n => n.replace(/-[0-9a-f]{6,}.*/, '-ID')) ?? left]); };
const mk = (n, mode) => { fs.mkdirSync(dir + '/' + n); fs.chmodSync(dir + '/' + n, mode); return dir + '/' + n; }; const N = L.PROXY_UPDATE_LOCK_NAME;
await lock('free', mk('l1', 0o755)); await lock('open root', mk('l2', 0o777)); await lock('group root', mk('l3', 0o775)); await lock('no root', dir + '/l4/none'); { const r = mk('l5', 0o755); fs.symlinkSync(dir, r + '/' + N); await lock('link', r); } { const r = mk('l6', 0o755); fs.mkdirSync(r + '/' + N); await lock('empty holder', r); } { const r = mk('l7', 0o755); fs.writeFileSync(r + '/' + N, ''); await lock('file', r); }
{ const r = mk('l8', 0o755); fs.mkdirSync(r + '/' + N, { mode: 0o777 }); fs.chmodSync(r + '/' + N, 0o777); await lock('open lock', r); } { const r = mk('l9', 0o755); fs.symlinkSync(r, dir + '/l9ln'); await lock('root link', dir + '/l9ln'); } { const r = mk('l10', 0o555); await lock('read only', r); }
{ const r = mk('l11', 0o755); let inner; await L.withProxyUpdateLock(r, async () => { inner = await L.withProxyUpdateLock(r, async () => 1, { wait: 'none' }); }, { wait: 'none' }); say('lock held', inner); { const q = r + '/' + N; fs.mkdirSync(q); const old = new Date(Date.now() - 60000); fs.utimesSync(q, old, old); await lock('old empty', r); } }
console.log(out.join('\\n'));
`);
add('functions', async () => {
  const res = {}; for (const side of SIDES) { const dir = path.join(WORK, side, 'units'); fs.mkdirSync(dir, { recursive: true }); spawnSync('mkfifo', [`${dir}/fifo`]); const env = envFor(dir); fs.rmdirSync(`${dir}/.t`);
    env.TMPDIR = WORK; const r = await run(node, [path.join(WORK, 'units.mjs'), PKG[side], dir], { cwd: dir, env }); res[side] = { ...r, out: clean(r.out, side, dir), err: clean(r.err, side, dir) }; }
  if (has('dump')) fs.writeFileSync(path.join(WORK, 'units.txt'), res.new.out);
  const diffs = []; for (const k of ['code', 'out', 'err']) if (res.old[k] !== res.new[k]) diffs.push(k, ...lineDiff(String(res.old[k]), String(res.new[k]), 20)); if (res.old.code !== 0) diffs.push(`exit ${res.old.code}`, res.old.err.slice(0, 800));
  const kinds = {}; for (const m of res.new.out.matchAll(/^read .*"kind":"(\w+)"(?:,"reason":"([\w-]+)")?/gm)) { const k = `${m[1]}${m[2] ? `:${m[2]}` : ''}`; kinds[k] = (kinds[k] ?? 0) + 1; }
  return { diffs, proof: `answers=${res.old.out.split('\n').length} reads=${JSON.stringify(kinds)}` };
});
await main(() => ['', `planted names for each home: ${SKILLS.length + NAMESPACE.length} skill folders and 23 other entries`, 'User entries that were changed or removed, with the first step for each version:',
  ...Object.entries(lost).map(([k, v]) => `  ${k}\n      old: ${v.old ?? 'kept'}\n      new: ${v.new ?? 'kept'}`), `system settings file unchanged: ${before === systemHash()}`]);
