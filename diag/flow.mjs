// Runs one workflow command in real Claude Code with a scripted stand-in for the model on 127.0.0.1.
// usage: node diag/flow.mjs <scenario.mjs> <scratch root> <cli.js of devflow> <claude program> [repo dir]
// It proves the installed text, scripts, skills and paths. It is no proof of what a real model does.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const WIN = process.platform === 'win32';
const [scenarioFile, rootArg, cliArg, claude, repoArg] = process.argv.slice(2);
const cli = path.resolve(cliArg);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(rootArg);
const home = path.join(root, 'home'), repo = repoArg ? path.resolve(repoArg) : path.join(root, 'repo'), out = path.join(root, 'out'), bin = path.join(root, 'bin');
for (const d of [path.join(home, '.claude'), repo, out, bin]) fs.mkdirSync(d, { recursive: true });
const sc = (await import(pathToFileURL(path.resolve(scenarioFile)))).default;
const BASH = WIN ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/bash';

// --- a clean environment of a user
const env = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(CI|GITHUB_|RUNNER_|ACTIONS_|CLAUDE|ANTHROPIC|GH_|DEVFLOW|HOME$)/.test(k) && k !== 'TMPDIR') env[k] = v;
if (WIN) Object.assign(env, { USERPROFILE: home, HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2), APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') });
else env.HOME = home;
if (WIN && !process.env.FLOW_RUNNER_TEMP) { env.TEMP = env.TMP = path.join(home, 'AppData', 'Local', 'Temp'); fs.mkdirSync(env.TEMP, { recursive: true }); }
Object.assign(env, { FAKE_GH_JS: path.join(here, 'fake-gh.mjs'), FAKE_GH_TABLE: path.join(root, 'gh.json'), FAKE_GH_LOG: path.join(out, 'gh.log'), FAKE_GH_NODE: process.execPath });
fs.writeFileSync(env.FAKE_GH_TABLE, JSON.stringify(sc.gh ?? []));
fs.writeFileSync(env.FAKE_GH_LOG, '');
if (WIN) {
  const r = spawnSync('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', ['/nologo', `/out:${path.join(bin, 'gh.exe')}`, path.join(here, 'gh.cs')], { encoding: 'utf8' });
  if (r.status !== 0) { console.log('csc failed', r.stdout, r.stderr); process.exit(3); }
} else { fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/bash\nexec "$FAKE_GH_NODE" "$FAKE_GH_JS" "$FAKE_GH_TABLE" "$FAKE_GH_LOG" "$@"\n', { mode: 0o755 }); }
const PK = Object.keys(env).find(k => k.toUpperCase() === 'PATH');
env[PK] = `${bin}${path.delimiter}${env[PK]}`;
const sh = (line, cwd = repo) => spawnSync(BASH, ['-c', line], { cwd, env, encoding: 'utf8', input: '', timeout: 120000 });

// --- install devflow and make the repository
const base = sh(`git config --global user.name d && git config --global user.email d@example.invalid && git config --global init.defaultBranch main && git config --global core.autocrlf ${sc.autocrlf ?? 'true'} && git init -q . && git rev-parse --show-toplevel`);
if (base.status !== 0) { console.log('repo setup failed', base.stderr); process.exit(3); }
const top = base.stdout.trim();
// FLOW_INIT_BASH: the user types the init command in Git Bash, not in PowerShell.
const inst = process.env.FLOW_INIT_BASH ? sh(`node '${cli.replaceAll('\\', '/')}' init --recommended ${(sc.init ?? []).join(' ')}`)
  : spawnSync(process.execPath, [cli, 'init', '--recommended', ...(sc.init ?? [])], { cwd: repo, env, encoding: 'utf8', input: '' });
if (inst.status !== 0) { console.log('init failed', inst.stdout.slice(-1500), inst.stderr); process.exit(3); }
// The line that init wrote is the only source of TMPDIR. FLOW_NO_LINE takes it away again, to compare.
const settingsFile = path.join(home, '.claude', 'settings.json');
const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
let lineOfInit = settings.env?.TMPDIR;
console.log(`# init ${process.env.FLOW_INIT_BASH ? 'in Git Bash' : 'without Git Bash'} wrote TMPDIR=${lineOfInit ?? '(nothing)'}; process TMPDIR=${env.TMPDIR ?? '(not set)'} TEMP=${env.TEMP}`);
// FLOW_MODE user: the user makes the folder claude-tmp and puts it in the line, by hand. absent: the same line, but the folder is not there.
const mode = process.env.FLOW_MODE ?? 'init', userTmp = `${home.replaceAll('\\', '/')}/claude-tmp`;
const linesNow = () => fs.readFileSync(settingsFile, 'utf8').split('\n').filter(l => l.includes('"TMPDIR"'));
if (mode !== 'init') {
  const text = fs.readFileSync(settingsFile, 'utf8');
  console.log(`# env in settings.json before the edit: ${JSON.stringify(settings.env)}`);
  if (linesNow().length !== 1) throw new Error('the line of init is not there once');
  if (mode === 'user') fs.mkdirSync(userTmp);
  fs.writeFileSync(settingsFile, text.replace(/"TMPDIR": "[^"]*"/, () => `"TMPDIR": "${userTmp}"`));
  lineOfInit = userTmp.replace(/^([A-Z]):/, (a, l) => `/${l.toLowerCase()}`);
  console.log(`# the user wrote: ${linesNow().join('')}; folder is there: ${fs.existsSync(userTmp)}`);
}
if (process.env.FLOW_NO_LINE) { delete settings.env?.TMPDIR; fs.writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`); console.log('# the TMPDIR line is taken away for this run'); }
const same = (a, b) => fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase();
if (WIN) sc.main = [{
  tool: 'Bash', why: 'temporary folder: /tmp is %TEMP% and TMPDIR is the line in settings.json', show: true,
  input: { command: 'echo "TMPDIR=[$(env | sed -n "s/^TMPDIR=//p")]"; echo "TMP_IS=[$(cygpath -w /tmp)]"; F="$(mktemp)"; echo "MKTEMP=[$F]"; rm -- "$F"', description: 'temporary folder' },
  want: t => same(/TMP_IS=\[(.*)\]/.exec(t)[1], env.TEMP) && /TMPDIR=\[(.*)\]/.exec(t)[1] === (process.env.FLOW_NO_LINE ? '' : lineOfInit ?? 'no line'),
}, ...sc.main];
const made = sh(`set -e\n${sc.setup ?? ':'}`);
if (made.status !== 0) { console.log('scenario setup failed', made.stdout, made.stderr); process.exit(3); }
const V0 = { root: top, home: home.replaceAll('\\', '/'), claude: `${home.replaceAll('\\', '/')}/.claude`, sk: n => `${home.replaceAll('\\', '/')}/.claude/skills/devflow${WIN ? '.' : ':'}${n}`, win: WIN, sh: l => sh(l).stdout.trim(), prompt: f => prompt(f), REVIEW_DIR_: () => sh('ls -d "$(git rev-parse --show-toplevel)"/.devflow/docs/reviews/*/* | tail -1').stdout.trim() };
Object.assign(V0, Object.fromEntries((made.stdout.match(/^SET \w+=.*$/gm) ?? []).map(l => [l.slice(4, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()])));

// --- replay: the next call follows from the results that the conversation already holds
const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => x.text ?? '').join('\n') : '';
const scriptOf = role => role === 'main' ? sc.main : sc.agents?.[role] ?? [];
const prompt = f => fs.readFileSync(path.join(home, '.claude', f.replace(/^skills\/devflow:/, `skills/devflow${WIN ? '.' : ':'}`)), 'utf8');
function inputOf(step, v) {
  let i = typeof step.input === 'function' ? step.input(v) : step.input;
  if (step.from) {
    const [file, re] = step.from;
    const m = new RegExp(re.source, re.flags.replace('g', '')).exec(prompt(file));
    if (!m) throw new Error(`prompt text not found: ${file} ${re}`);
    const map = { ...v, ...(typeof step.map === 'function' ? step.map(v) : step.map) };
    i = { command: (m[1] ?? m[0]).replace(/\{([\w -]+)\}/g, (a, k) => (k in map ? map[k] : a)), description: step.why ?? 'x' };
    if (step.edit) i.command = step.edit(i.command, v);
  }
  return i;
}
const results = {}; // role -> id -> {text, err}
const seen = {};    // role -> first request body
const problems = [];
function plan(role, messages) {
  const got = (results[role] ??= {});
  for (const m of messages) if (Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_result') got[c.tool_use_id] = { text: textOf(c.content), err: !!c.is_error };
  const v = { ...V0 };
  const script = scriptOf(role);
  for (let i = 0; i < script.length; i++) {
    const group = Array.isArray(script[i]) ? script[i] : [script[i]];
    const ids = group.map((_, j) => `toolu_${role.replace(/\W/g, '_')}_${i}_${j}`);
    if (ids.every(id => id in got)) { group.forEach((s, j) => { try { s.set?.(got[ids[j]].text, v); } catch (e) { problems.push(`${role} step ${i}: set failed ${e.message}`); } }); continue; }
    return group.map((s, j) => { try { return { id: ids[j], name: s.tool, input: inputOf(s, v) }; } catch (e) { problems.push(`${role} step ${i}: ${e.message}`); return { id: ids[j], name: 'Bash', input: { command: `echo "NO PROMPT TEXT"`, description: 'x' } }; } });
  }
  const last = role === 'main' ? sc.done : sc.replies?.[role];
  return typeof last === 'function' ? last(v) : last ?? 'done';
}
let n = 0;
const server = http.createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', d => { body += d; });
  req.on('end', () => {
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":1}'); return; }
    const b = JSON.parse(body);
    const first = textOf(b.messages[0]?.content);
    let next = 'done';
    if ((b.tools ?? []).length > 0) {
      const role = /ROLE=([\w-]+)/.exec(first)?.[1] ?? 'main';
      seen[role] ??= b;
      next = plan(role, b.messages);
      fs.writeFileSync(path.join(out, `last-${role}.json`), JSON.stringify(b, null, 1));
    }
    const ev = [], e = (type, d) => ev.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
    e('message_start', { message: { id: `msg_${++n}`, type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    const blocks = typeof next === 'string' ? [next] : next;
    blocks.forEach((x, index) => {
      if (typeof x === 'string') { e('content_block_start', { index, content_block: { type: 'text', text: '' } }); e('content_block_delta', { index, delta: { type: 'text_delta', text: x } }); }
      else { e('content_block_start', { index, content_block: { type: 'tool_use', id: x.id, name: x.name, input: {} } }); e('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(x.input) } }); }
      e('content_block_stop', { index });
    });
    e('message_delta', { delta: { stop_reason: typeof next === 'string' ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } });
    e('message_stop', {});
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(ev.join(''));
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));

// --- run
const stream = fs.openSync(path.join(out, 'stream.jsonl'), 'w'), errors = fs.openSync(path.join(out, 'err.txt'), 'w');
const cenv = { ...env, ANTHROPIC_API_KEY: 'fake-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', ...sc.env };
// FLOW_PERMS: permission mode "default" and no allow rule for Read, Write and Edit. A question of Claude Code is then a refusal in the log.
const cargs = ['-p', sc.command, '--output-format', 'stream-json', '--verbose', ...(process.env.FLOW_PERMS ? ['--permission-mode', 'default', '--allowedTools', 'Bash Skill Agent Glob Grep TodoWrite']
  : ['--allowedTools', `Bash Read Write Edit Skill Agent Glob Grep TodoWrite ${sc.allow ?? ''}`.trim(), '--add-dir', home, root]), ...(sc.args?.({ root, repo, home, out, here }) ?? [])];
const c = spawn(claude, cargs, { cwd: repo, env: cenv, stdio: ['ignore', stream, errors], windowsHide: true });
const code = await new Promise(r => { const t = setTimeout(() => { if (WIN) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F']); else c.kill('SIGKILL'); r('time limit'); }, (sc.limitMin ?? 10) * 60000); c.on('exit', x => { clearTimeout(t); r(x); }); c.on('error', x => { clearTimeout(t); r(x.message); }); });
server.close(); server.closeAllConnections();

// --- judge
let bad = 0, good = 0;
const say = (ok, role, text, more = '') => { ok ? good++ : bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} [${role}] ${text}${ok ? '' : `\n       ${more.replaceAll('\n', '\n       ').slice(0, 900)}`}`); };
console.log(`# ${sc.command} on ${process.platform}, root ${top}, claude exit ${code}, ${n} requests`);
if (code !== 0) say(false, 'main', 'claude ends with exit 0', fs.readFileSync(path.join(out, 'err.txt'), 'utf8'));
for (const role of ['main', ...Object.keys(sc.agents ?? {})]) {
  const b = seen[role];
  if (!b) { say(false, role, 'the conversation started', 'no request with this role'); continue; }
  const all = JSON.stringify(b.system ?? '') + JSON.stringify(b.messages);
  if (role !== 'main') {
    const type = sc.types?.[role] ?? role.split('-')[0];
    const file = `agents/devflow/${type.toLowerCase()}.md`;
    const md = prompt(file);
    const body = md.replace(/^---[\s\S]*?\n---\r?\n/, '').trim().split(/\r?\n/).find(l => l.length > 30);
    say(all.includes(JSON.stringify(body).slice(1, -1)), role, `agent text of ${type} is loaded`, body);
    for (const s of /^skills:\s*\n((?:\s+- .+\n)+)/m.exec(md)?.[1].match(/devflow:[\w-]+/g) ?? []) {
      const line = prompt(`skills/${s}/SKILL.md`).replace(/^---[\s\S]*?\n---\r?\n/, '').trim().split(/\r?\n/).find(l => l.length > 25);
      say(all.includes(JSON.stringify(line).slice(1, -1)), role, `preload of ${s}`, line);
    }
  } else {
    const body = prompt(`commands/devflow/${sc.command.replace(/^\/devflow:([\w-]+).*/s, '$1')}.md`).replace(/^---[\s\S]*?\n---\r?\n/, '').trim().split(/\r?\n/).filter(l => l.length > 30);
    say([body[0], body.at(-1)].every(l => all.includes(JSON.stringify(l).slice(1, -1).replaceAll('$ARGUMENTS', '').slice(0, 60))), role, 'the command text is loaded, first and last line');
  }
  const v = { ...V0 }, got = results[role] ?? {};
  scriptOf(role).forEach((g, i) => (Array.isArray(g) ? g : [g]).forEach((s, j) => {
    const r = got[`toolu_${role.replace(/\W/g, '_')}_${i}_${j}`];
    let input; try { input = inputOf(s, v); } catch (e) { say(false, role, `${s.why ?? s.tool}: prompt text`, e.message); return; }
    if (!r) { say(false, role, `${s.why ?? s.tool}: has a result`, JSON.stringify(input)); return; }
    const t = r.text.replaceAll('\r\n', '\n');
    if (s.tool === 'Skill') {
      const body = prompt(`skills/${s.input.skill}/SKILL.md`).replace(/^---[\s\S]*?\n---\r?\n/, '').trim().split(/\r?\n/).find(l => l.length > 25);
      say(!r.err && fs.readFileSync(path.join(out, `last-${role}.json`), 'utf8').includes(JSON.stringify(body).slice(1, -1)), role, s.why, r.text); return;
    }
    let fine = false, why = '';
    try { const w = typeof s.want === 'function' && !(s.want instanceof RegExp) ? s.want(t, v) : s.want; fine = w === undefined ? !r.err : w instanceof RegExp ? w.test(t) : typeof w === 'string' ? t.includes(w) : !!w; if (!fine) why = `want ${w}`; } catch (e) { why = e.message; }
    say(fine, role, `${s.why ?? s.tool}`, `${why}\ncall ${JSON.stringify(input).slice(0, 420)}\ngot  ${r.err ? '(error) ' : ''}${r.text.slice(0, 420)}`);
    if (s.show) console.log(`       ${r.text.slice(0, s.show === true ? 1200 : s.show).replaceAll('\n', '\n       ')}`);
    if (r.text.includes('\r\n') && s.tool === 'Bash') console.log(`       note: CR LF in the answer`);
    try { s.set?.(r.text, v); } catch { /* reported above */ }
  }));
}
for (const p of new Set(problems)) say(false, 'script', p);
// Which calls did Claude Code refuse, and do they name the temporary folder?
const temp = WIN ? fs.realpathSync.native(env.TEMP).replaceAll('\\', '/').toLowerCase() : '/tmp';
for (const [role, got] of Object.entries(results)) for (const [id, r] of Object.entries(got)) if (r.err && /permission|was blocked|requires approval|haven't granted/i.test(r.text)) {
  const text = r.text.replaceAll('\\', '/'), low = text.toLowerCase().replace(/(^|[^a-z0-9:])\/([a-z])\//g, '$1$2:/');
  console.log(`# REFUSED ${low.includes(temp) || /\/tmp\/tmp\./.test(low) ? 'temp' : 'other'} [${role}] ${id} ${text.slice(0, 230).replaceAll('\n', ' ')}`);
}
// A program that does not know the form /c/... would put its files here.
if (WIN) for (const d of ['C:\\c', 'D:\\c', 'C:\\d', 'D:\\d', 'C:\\tmp', 'D:\\tmp']) if (fs.existsSync(d)) console.log(`# FOLDER ${d} is there: ${fs.readdirSync(d, { recursive: true }).slice(0, 8).join(' ; ')}`);
const gh = fs.readFileSync(env.FAKE_GH_LOG, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
for (const g of gh) console.log(`gh   ${g.answered === null || Object.values(g.files).some(x => x.startsWith('UNREADABLE')) ? 'FAIL ' : ''}${JSON.stringify(g.argv).slice(0, 260)}${Object.keys(g.files).length ? ` files=${JSON.stringify(g.files).slice(0, 200)}` : ''}`);
for (const [what, f] of Object.entries(sc.after ?? {})) { const r = sh(f.run); const t = r.stdout.replaceAll('\r\n', '\n'); say(f.want.test(t), 'after', what, `want ${f.want}\n${t.slice(0, 500)}${r.stderr.slice(0, 300)}`); }
// Which folders hold the files of mktemp?
const folders = {}, seenNames = new Set();
for (const got of Object.values(results)) for (const r of Object.values(got)) for (const m of r.text.matchAll(/([^\\/\s]+)[\\/]+tmp\.([A-Za-z0-9]{10})(?![A-Za-z0-9])/g)) if (!seenNames.has(m[2])) { seenNames.add(m[2]); folders[m[1]] = (folders[m[1]] ?? 0) + 1; }
console.log(`# mktemp names in the answers, by folder: ${JSON.stringify(folders)}`);
if (mode === 'user') {
  // The user updates devflow, then removes it. The line must stay.
  const before = linesNow(), value = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8')).env?.TMPDIR;
  for (const args of [['init', '--recommended'], ['uninstall', '--yes']]) {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: repo, env, encoding: 'utf8', input: '' }), now = linesNow();
    say(r.status === 0 && value() === userTmp && (args[0] === 'uninstall' || JSON.stringify(now) === JSON.stringify(before)), 'after', `${args[0]} keeps the line of the user`, `exit ${r.status}\n${r.stdout.slice(-400)}${r.stderr.slice(-300)}`);
    console.log(`       before ${JSON.stringify(before)}\n       after  ${JSON.stringify(now)}\n       env after: ${JSON.stringify(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).env)}; folder is there: ${fs.existsSync(userTmp)}`);
    for (const l of `${r.stdout}${r.stderr}`.split('\n').filter(l => l.includes('TMPDIR'))) console.log(`       ${args[0]} prints: ${l.trim()}`);
  }
}
console.log(`# ${good} ok, ${bad} failed`);
fs.writeFileSync(path.join(out, 'verdict.txt'), `${sc.command} ${good} ok ${bad} failed\n`);
process.exit(bad ? 1 : 0);
