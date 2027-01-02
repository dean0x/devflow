// The hooks and the helper scripts of two versions with the same inputs.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { PKG, SIDES, WORK, BIN_NOJQ, add, clean, envFor, has, lineDiff, main, run, systemHash, tree, treeDiff } from './lib.mjs';
if (has('old-old')) PKG.new = PKG.old;
const node = process.execPath, before = systemHash(), allowed = new Set();

// One installed home for each version, with every feature on. Each case gets a copy.
await Promise.all(SIDES.map(async side => {
  const home = path.join(WORK, side, 'template'); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const r = await run(node, [path.join(PKG[side], 'dist/cli.js'), ...'init --recommended --ambient --memory --hud --knowledge --curation --rules --behavior --compliance gdpr --tracker jira'.split(' ')], { cwd: home, env: envFor(home) });
  if (r.code !== 0) throw new Error(`template ${side}: ${r.out}${r.err}`);
}));

const git = (env, cwd, ...a) => run('git', ['-c', 'user.name=A', '-c', 'user.email=a@example.com', ...a], { cwd, env });
async function repo(dir, env) {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true }); fs.writeFileSync(path.join(dir, 'src/a.ts'), 'export const a = 1;\n'); fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Rules\nUse tabs.\n');
  await git(env, dir, 'init', '-q', '-b', 'main'); await git(env, dir, 'add', '.'); await git(env, dir, 'commit', '-qm', 'one'); await git(env, dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
}
/** Where the session runs. Each returns the cwd that the input names. */
const PLACES = {
  normal: (h, e) => repo(`${h}/proj`, e), space: (h, e) => repo(`${h}/my proj`, e), colon: (h, e) => repo(`${h}/a:b/pr:oj`, e), drive: (h, e) => repo(`${h}/C:/c:x`, e),
  odd: (h, e) => repo(`${h}/p$(id)\`x\`"q'é`, e), plus: (h, e) => repo(`${h}/wt+x_1.y-z`, e),
  sub: async (h, e) => `${await repo(`${h}/proj`, e)}/src`,
  link: async (h, e) => { await repo(`${h}/proj`, e); fs.symlinkSync(`${h}/proj`, `${h}/ln`); return `${h}/ln`; },
  worktree: async (h, e) => { const p = await repo(`${h}/proj`, e); fs.mkdirSync(`${p}/.devflow/curation`, { recursive: true }); await git(e, p, 'worktree', 'add', '-q', '-b', 'w', `${h}/wt`); return `${h}/wt`; },
  drivetree: async (h, e) => { const p = await repo(`${h}/C:/proj`, e); fs.mkdirSync(`${p}/.devflow/curation`, { recursive: true }); await git(e, p, 'worktree', 'add', '-q', '-b', 'w', `${h}/wt`); return `${h}/wt`; },
  nogit: async h => { fs.mkdirSync(`${h}/plain`); return `${h}/plain`; }, missing: async h => `${h}/not-there`, relative: async (h, e) => { await repo(`${h}/C:/p`, e); return 'C:/p'; }, back: async () => 'C:\\work\\p',
};
const long = 'x'.repeat(1_200_000);
const texts = { plain: 'Add a login page', odd: 'a\r\nb "q" \'s\' $(id) `id` \\n é 😀 \u0001 <tag>\tend', long };
const question = (t) => ({ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: `Which ${t.slice(0, 80)}?`, header: 'h', options: [{ label: 'a', description: 'd' }], multiSelect: false }, { question: 'Two', header: 'h', options: [], multiSelect: true }, { question: 'No answer', header: 'h', options: [] }] },
  tool_response: { questions: [], answers: { [`Which ${t.slice(0, 80)}?`]: t, Two: ['a\tb', 'c\nd'] }, annotations: {} } });
function inputs(cwd, home) {
  const base = { session_id: '11111111-2222-3333-4444-555555555555', transcript_path: `${home}/t.jsonl`, cwd, permission_mode: 'default' };
  const list = [];
  const put = (hook, label, o) => list.push([hook, label, typeof o === 'string' ? o : `${JSON.stringify({ ...base, ...o })}\n`]);
  for (const [k, t] of Object.entries(texts)) {
    put('capture-prompt', k, { hook_event_name: 'UserPromptSubmit', prompt: t }); put('capture-question', k, { hook_event_name: 'PostToolUse', ...question(t.slice(0, 120_000)) });
    put('capture-turn', k, { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: t, assistant_message: t });
  }
  put('capture-question', 'error', { ...question('a'), tool_response: 'InputValidationError: [x]' }); put('capture-question', 'other-tool', { ...question('a'), tool_name: 'Bash' });
  put('preamble', 'plain', { hook_event_name: 'UserPromptSubmit', prompt: 'x' }); put('pre-compact-memory', 'auto', { hook_event_name: 'PreCompact', trigger: 'auto' });
  for (const s of ['startup', 'resume', 'clear', 'compact']) for (const h of ['session-start-context', 'session-start-memory', 'session-start-orchestrator', 'ensure-proxy']) put(h, s, { hook_event_name: 'SessionStart', source: s });
  for (const h of ['capture-prompt', 'capture-question', 'capture-turn', 'session-start-context', 'session-start-memory', 'session-start-orchestrator', 'pre-compact-memory', 'preamble', 'ensure-proxy', 'nope'])
    for (const [l, t] of [['empty', ''], ['broken', '{"cwd": "'], ['array', '[]'], ['nulls', '{"cwd":null,"session_id":null,"tool_name":"AskUserQuestion","prompt":null}']]) put(h, l, t);
  return list;
}
const compare = (seen) => {
  const diffs = []; let text = 0, files = 0, said = 0; const codes = {};
  seen.old.forEach((a, i) => { const b = seen.new[i]; text += a.out.length + a.err.length; if (a.out) said++; codes[a.code] = (codes[a.code] ?? 0) + 1;
    if (a.code !== b.code) diffs.push(`${a.label}: exit ${a.code} | ${b.code}`);
    for (const k of ['out', 'err']) if (a[k] !== b[k]) diffs.push(`${a.label}: std${k}`, ...lineDiff(a[k], b[k], 4));
    if (a.t) { files = Math.max(files, a.t.res.size); const d = treeDiff(a.t, b.t, allowed); if (d.length) diffs.push(`${a.label}: files`, ...d); } });
  return { diffs, proof: `runs=${seen.old.length} with-output=${said} exits=${JSON.stringify(codes)} text=${text} files=${files}` };
};
const both = fn => async name => { const seen = {}; await Promise.all(SIDES.map(async side => {
  const home = path.join(WORK, side, name.replace(/[^A-Za-z0-9.-]/g, '_'), 'home'); fs.cpSync(path.join(WORK, side, 'template'), home, { recursive: true, verbatimSymlinks: true });
  for (const f of fs.readdirSync(home, { recursive: true, withFileTypes: true })) if (f.isFile()) { const p = path.join(f.parentPath ?? f.path, f.name); const a = path.join(WORK, side, 'template'); const t = fs.readFileSync(p, 'latin1'); if (t.includes(a)) fs.writeFileSync(p, t.replaceAll(a, home), 'latin1'); }
  fs.writeFileSync(`${home}/t.jsonl`, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } })}\n${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done é' }] } })}\n`);
  const rec = (label, r, t) => ({ label, code: r.code, out: clean(r.out, side, home), err: clean(r.err, side, home), t });
  seen[side] = await fn(home, side, rec); })); if (has('dump')) for (const r of seen.new) fs.appendFileSync(`${WORK}/dump.txt`, `## ${name} | ${r.label} | exit ${r.code}\n${r.out.slice(0, 1500)}\n${r.err.slice(0, 300)}\n`); return compare(seen); };
const noTemp = /(^|\/)(\.git|\.t|proxy\.log)(\/|$)/;

for (const place of Object.keys(PLACES)) for (const jq of ['jq', 'nojq']) add(`hooks ${place} ${jq}`, both(async (home, side, rec) => {
  const env = envFor(home, jq === 'nojq' ? { PATH: BIN_NOJQ } : {}); const cwd = await PLACES[place](home, env); const out = [];
  for (const [hook, label, text] of inputs(cwd, home)) {
    if (label === 'long' && place !== 'normal') continue;
    const r = await run('/bin/bash', [`${home}/.devflow/scripts/hooks/run-hook`, hook], { cwd: fs.existsSync(cwd) && path.isAbsolute(cwd) ? cwd : home, env, stdin: Buffer.from(text) });
    out.push(rec(`${hook} ${label}`, r, label === 'plain' || label === 'startup' || label === 'nulls' ? tree(home, side, noTemp) : undefined));
  }
  return out;
}));
// The environment of the hook.
const ENVS = { 'cfg-abs': h => ({ CLAUDE_CONFIG_DIR: `${h}/.claude` }), 'cfg-other': h => ({ CLAUDE_CONFIG_DIR: `${h}/else` }), 'cfg-rel': () => ({ CLAUDE_CONFIG_DIR: 'rel' }), 'cfg-drive': () => ({ CLAUDE_CONFIG_DIR: 'C:/x' }), 'cfg-drive-back': () => ({ CLAUDE_CONFIG_DIR: 'c:\\x' }),
  'locale-c': () => ({ LC_ALL: 'C' }), 'ostype-msys': () => ({ OSTYPE: 'msys' }), 'ostype-cygwin': () => ({ OSTYPE: 'cygwin' }) };
for (const [k, f] of Object.entries(ENVS)) add(`env ${k}`, both(async (home, side, rec) => {
  const env = envFor(home, f(home)); const cwd = await PLACES.normal(home, env); fs.mkdirSync(`${cwd}/.claude`); fs.writeFileSync(`${cwd}/.claude/settings.json`, '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"/x/.devflow/scripts/hooks/run-hook capture-turn"}]}]}}'); const out = [];
  if (k === 'cfg-drive') { fs.mkdirSync(`${cwd}/C:/x/agents/devflow`, { recursive: true }); fs.writeFileSync(`${cwd}/C:/x/agents/devflow/setup.md`, 'mine'); fs.writeFileSync(`${cwd}/C:/x/CLAUDE.md`, '# x\n'); }
  for (const [hook, label, text] of inputs(cwd, home)) if (label !== 'long') out.push(rec(`${hook} ${label}`, await run('/bin/bash', [`${home}/.devflow/scripts/hooks/run-hook`, hook], { cwd, env, stdin: Buffer.from(text) }), tree(home, side, noTemp)));
  return out;
}));
// The forms of stdin for the question hook.
for (const jq of ['jq', 'nojq']) add(`stdin question ${jq}`, both(async (home, side, rec) => {
  const env = envFor(home, jq === 'nojq' ? { PATH: BIN_NOJQ } : {}); const cwd = await PLACES.normal(home, env); const out = []; const file = `${home}/in.json`;
  const go = async (label, opts) => out.push(rec(label, await run('/bin/bash', [`${home}/.devflow/scripts/hooks/run-hook`, 'capture-question'], { cwd, env, ...opts }), tree(home, side, noTemp)));
  for (const size of [10, 5_000, 33_000, 70_000]) {
    const text = JSON.stringify({ session_id: 's', cwd, ...question('é'.repeat(size)) }); fs.writeFileSync(file, text);
    await go(`pipe ${size}`, { stdin: Buffer.from(text) }); const fd = fs.openSync(file, 'r'); await go(`file ${size}`, { stdin: fd }); fs.closeSync(fd);
    await go(`slow ${size}`, { feed: async s => { const b = Buffer.from(text); for (let i = 0; i < 5; i++) { s.write(b.subarray(Math.floor(b.length * i / 5), Math.floor(b.length * (i + 1) / 5))); await new Promise(r => setTimeout(r, 60)); } s.end(); } });
  }
  await go('null', { stdin: 'ignore' });
  return out;
}));
// The shell functions with each form of a root.
const driver = path.join(WORK, 'driver.sh');
fs.writeFileSync(driver, `#!/bin/bash
H="$1"; shift
dbg() { :; }
source "$H/json-parse"; source "$H/resolve-project-root"; source "$H/queue-append"
for r in "$@"; do
  _QTA_ANSWER=""; _qta_probe "$r" curation git; echo "probe [$r] $? [$_QTA_ANSWER]"
  _QTA_ANSWER=""; _qta_probe "$r" memory; echo "probe-m [$r] $? [$_QTA_ANSWER]"
  DF_ROOT=""; DF_LEDGER_ROOT=""; df_resolve_root "$r"; echo "root [$r] $? [$DF_ROOT]"
  DF_ROOT=""; DF_LEDGER_ROOT=""; df_resolve_roots "$r"; echo "roots [$r] $? [$DF_ROOT] [$DF_LEDGER_ROOT]"
done
`);
add('shell functions', both(async (home, side, rec) => {
  const env = envFor(home); const p = await PLACES.normal(home, env); await repo(`${home}/C:/abs`, env); await repo(`${home}/c:`, env); await PLACES.colon(home, env);
  const r = await run('/bin/bash', [driver, `${home}/.devflow/scripts/hooks`, p, `${p}/src`, `${home}/a:b/pr:oj`, `${home}/C:/abs`, 'C:/abs', 'C:\\abs', 'c:', 'c:/', 'proj', './proj', '', '/', '/nope', `${home}/nope`], { cwd: home, env });
  return [rec('functions', r)];
}));
// The helper scripts.
const badPaths = root => ['', '/', 'a', 'C:/x', 'c:/x/y', 'C:\\x', `C:${root}`, `${root}/`, `${root}//x`, `${root}/../x`, `${root}/./x`, `${root}\\x`, `${root}/a\nb`, `${root}/a\u0001`, `${root}/it's`, `${root}/a.`, `${root}/a `, `${root}/a:b`, '//host/share/x', '~/x', `${root}/${'n'.repeat(5000)}`];
for (const place of ['normal', 'space', 'colon', 'drive', 'link', 'worktree', 'drivetree', 'sub', 'nogit', 'odd']) add(`scripts ${place}`, both(async (home, side, rec) => {
  const env = envFor(home); const cwd = await PLACES[place](home, env); const S = `${home}/.devflow/scripts`; const out = [];
  const go = async (script, ...argv) => { const r = await run(node, [`${S}/${script}`, ...argv], { cwd, env }); const c = rec(clean(`${script} ${argv.join(' ')}`, side, home).slice(0, 160), r, undefined); out.push(c); return r.out.trim(); };
  const value = t => t.replace(/^[A-Z_]+=/, '');
  await go('resolve-root.cjs'); await go('resolve-root.cjs', cwd); await go('resolve-settings.cjs'); await go('resolve-settings.cjs', cwd); await go('resolve-base.cjs'); await go('resolve-evidence-policy.cjs'); await go('review-verdict.cjs');
  const dir = value(await go('plan-files.cjs', 'claim')); const rev = value(await go('plan-files.cjs', 'claim', 'reviews', 'main')); await go('plan-files.cjs', 'claim', 'research', 'x-y'); const des = value(await go('plan-files.cjs', 'claim', 'design')); await go('plan-files.cjs', 'claim', 'bug-analysis', 'b');
  await go('plan-files.cjs', 'store'); await go('plan-files.cjs', 'locate', 'HEAD', 'src/a.ts:1', 'src/none.ts:4');
  if (path.isAbsolute(dir) && fs.existsSync(dir)) { fs.writeFileSync(`${dir}/plan.md`, '# P\n\n## 1. Overview\n\ntext\n\n## Implementation Plan\n\nSize forecast: files 1-3, added 10-20, removed 0-5, commits 1-2\n'); fs.copyFileSync(`${dir}/plan.md`, `${dir}/requirements-1.md`); for (const k of ['check', 'hash', 'forecast']) { await go('plan-files.cjs', k, dir); await go('plan-files.cjs', k, `${dir}/plan.md`); await go('plan-files.cjs', k, `${dir}/requirements-1.md`); }
    const ev = `${dir.slice(0, dir.lastIndexOf('/plan/'))}/evidence-main.md`; await go('verify-evidence.cjs', 'seed', '--evidence', ev, '--plan', `${dir}/plan.md`); await go('verify-evidence.cjs', 'claim', '--evidence', ev, '--head', 'b'.repeat(40), 'gate'); fs.writeFileSync(`${dir}/x.md`, '## Exceptions\n- `ticket-link` self-attested by @a at 2026-01-01T00:00:00Z: none\n'); await go('verify-evidence.cjs', 'seed', '--evidence', ev, '--no-plan', '--exceptions', `${dir}/x.md`);
    await go('verify-evidence.cjs', 'seed', '--evidence', `${dir}/evidence.md`, '--plan', `${dir}/plan.md`); await go('verify-evidence.cjs', 'seed', '--evidence', `${dir}/e2.md`, '--no-plan'); await go('verify-evidence.cjs', 'seed', '--evidence', `${dir}/e3.md`, '--tp-file', `${dir}/plan.md`, '--exceptions', `${dir}/none.md`);
    await go('verify-evidence.cjs', 'claim', '--evidence', `${dir}/evidence.md`, '--head', 'a'.repeat(40), 'gate'); await go('verify-evidence.cjs', 'check', 'tp', `${dir}/plan.md`, '--section'); await go('verify-evidence.cjs', 'render', '--plan', `${dir}/plan.md`); }
  if (path.isAbsolute(rev) && fs.existsSync(rev)) { for (const n of ['security', 'testing']) fs.writeFileSync(`${rev}/${n}.md`, '# Report\n\n## Issues\n\nNone\n'); await go('plan-files.cjs', 'collect', rev, `security=${rev}/security.md`); await go('plan-files.cjs', 'collect', rev, 'security=ok', 'testing=ok'); }
  if (path.isAbsolute(des)) { fs.writeFileSync(`${des}/a.2026-01-01_1200.md`, '# D\n'); await go('plan-files.cjs', 'check', `${des}/a.2026-01-01_1200.md`); await go('plan-files.cjs', 'check', `${des}/a.md`); await go('plan-files.cjs', 'check', `${des}/b.2026-01-01_1200.md`); await go('plan-files.cjs', 'check', `${dir}/requirements-2.md`); }
  await go('plan-files.cjs', 'list', 'reviews', 'open'); await go('plan-files.cjs', 'list', 'reviews', 'resolved'); await go('plan-files.cjs', 'list', 'reviews', 'open', '--stamp', '2026-01-01_1200');
  if (place === 'normal' || place === 'drive') for (const b of badPaths(cwd)) { for (const k of ['check', 'hash', 'forecast']) await go('plan-files.cjs', k, b); await go('resolve-root.cjs', b); await go('verify-evidence.cjs', 'seed', '--evidence', b, '--no-plan'); await go('plan-files.cjs', 'collect', b, 'a=b'); }
  out.at(-1).t = tree(home, side, noTemp); return out;
}));
// Many made paths, in one process.
add('fuzz paths', both(async (home, side, rec) => {
  const env = envFor(home); const root = await PLACES.normal(home, env); const req = createRequire(import.meta.url); const dir = `${home}/.devflow/scripts`;
  const plan = req(`${dir}/plan-files.cjs`), ver = req(`${dir}/verify-evidence.cjs`), rr = req(`${dir}/resolve-root.cjs`); const parts = ['C:', 'c:', 'x:y', '..', '.', '', 'a', 'b c', 'a.', 'a ', '.devflow', 'docs', 'plan', 'design', 'reviews', '2026-01-01_1200', 'n.2026-01-01_1200.md', 'a\\b', "q'", 'é', 'l\nn', '\t', 'src', 'a.ts'];
  let seed = 42; const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const counts = {}; const h = createHash('sha256'); const lines = [];
  for (let i = 0; i < 6000; i++) { let p = ['', `${root}/`, `${root}/.devflow/docs/plan/`, '/', 'C:/', 'C:\\', '//'][rnd(7)] + Array.from({ length: rnd(7) }, () => parts[rnd(parts.length)]).join('/');
    const which = rnd(4); const real = p; let said = ''; const write = process.stderr.write; process.stderr.write = s => { said += s; return true; }; const r = which === 0 ? plan.main(['n', 'x', 'check', p]) : which === 1 ? plan.main(['n', 'x', 'hash', p]) : which === 2 ? plan.main(['n', 'x', 'forecast', p]) : rr.main(['n', 'x', p]);
    process.stderr.write = write; const line = clean(`${which} ${JSON.stringify(real)} ${JSON.stringify(r)} ${said}`, side, home); h.update(line); lines.push(line); const c = `${which}:${r.code ?? r.exitCode ?? r.status}`; counts[c] = (counts[c] ?? 0) + 1;
    if (i % 20 === 0) { said = ''; process.stderr.write = s => { said += s; return true; }; const q = ver.main(['n', 'x', 'seed', '--evidence', p, '--no-plan']); process.stderr.write = write; lines.push(clean(`seed ${JSON.stringify(q)} ${said}`, side, home)); } }
  return [rec(`fuzz ${JSON.stringify(counts)}`, { code: 0, out: lines.join('\n'), err: '' })];
}));
await main(() => [`script paths that differ between the versions: ${[...allowed].join(' ')}`, `system settings file unchanged: ${before === systemHash()}`]);
