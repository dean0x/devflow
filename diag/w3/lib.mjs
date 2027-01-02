// Shared parts of the Windows measuring scripts. A stand-in server on 127.0.0.1 takes the place of the model.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export const GIT = 'C:\\Program Files\\Git';
export const BASH = `${GIT}\\bin\\bash.exe`;
const mask = s => String(s).replaceAll('\r', '').replace(/\n+/g, ' | ').replace(/\s+/g, ' ').trim();
export const say = (id, state, fact) => console.log(`CASE ${id} ${state} ${mask(fact).slice(0, 700)}`);
export const note = (id, fact) => console.log(`CASE ${id} info ${mask(fact).slice(0, 900)}`);
export const show = (id, title, text) => console.log(`--- ${id} ${title}\n${String(text).slice(0, 2500)}\n---`);

/** The environment of a new user: no variable of the build machine, no HOME. */
export function userEnv(home, more = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(CI$|GITHUB_|RUNNER_|ACTIONS_|CLAUDE|ANTHROPIC|GH_|DEVFLOW|HOME$|TMPDIR$|MSYS|BASH)/i.test(k)) env[k] = v;
  const temp = path.join(home, 'AppData', 'Local', 'Temp');
  for (const d of [temp, path.join(home, '.claude')]) fs.mkdirSync(d, { recursive: true });
  Object.assign(env, { USERPROFILE: home, HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2), APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), TEMP: temp, TMP: temp, ...more });
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  return env;
}
export const pathKey = env => Object.keys(env).find(k => k.toUpperCase() === 'PATH');

export function run(file, args, { cwd, env, input = '', timeout = 120000, shell = false } = {}) {
  const r = spawnSync(file, args, { cwd, env, input, timeout, shell, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
  return { code: r.status, err: r.error?.code ?? '', out: r.stdout ?? '', errText: r.stderr ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
export const devflow = (args, o) => run(process.execPath, [path.resolve(process.env.W3_CLI ?? 'dist/cli.js'), ...args], o);

export function gitRepo(dir, env, git = 'git') {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a) => run(git, a, { cwd: dir, env });
  g('config', '--global', 'user.name', 'd'); g('config', '--global', 'user.email', 'd@example.invalid'); g('config', '--global', 'init.defaultBranch', 'main');
  const r = g('init', '-q', '.');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g('add', 'a.txt'); g('commit', '-q', '-m', 'a');
  return r;
}

const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => x.text ?? '').join('\n') : '';
/** One run of Claude Code. `calls` is the list of tool calls that the stand-in asks for, one after the other. */
export async function ask({ claude = process.env.W3_CLAUDE, cwd, env, calls = [], args = [], prompt = 'x', limit = 180000 }) {
  const results = new Map();
  let tools = null, n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":1}'); return; }
      const b = JSON.parse(body);
      n++;
      let next = null;
      if ((b.tools ?? []).length > 0) {
        tools ??= b.tools.map(t => t.name);
        for (const m of b.messages) if (Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_result') results.set(c.tool_use_id, { text: textOf(c.content), err: !!c.is_error });
        const i = calls.findIndex((_, j) => !results.has(`toolu_w3_${j}`));
        if (i >= 0) next = { id: `toolu_w3_${i}`, name: calls[i][0], input: calls[i][1] };
      }
      const ev = [], e = (type, d) => ev.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
      e('message_start', { message: { id: `msg_${n}`, type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      if (next) {
        e('content_block_start', { index: 0, content_block: { type: 'tool_use', id: next.id, name: next.name, input: {} } });
        e('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(next.input) } });
      } else {
        e('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        e('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'done' } });
      }
      e('content_block_stop', { index: 0 });
      e('message_delta', { delta: { stop_reason: next ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
      e('message_stop', {});
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(ev.join(''));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const full = { ...env, ANTHROPIC_API_KEY: 'fake-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' };
  const c = spawn(claude, ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--include-hook-events', ...args], { cwd, env: full, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '', err = '';
  c.stdout.setEncoding('utf8').on('data', d => { out += d; });
  c.stderr.setEncoding('utf8').on('data', d => { err += d; });
  const code = await new Promise(r => {
    const t = setTimeout(() => { spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F']); r('time limit'); }, limit);
    c.on('exit', x => { clearTimeout(t); setTimeout(() => r(x), 300); });
    c.on('error', x => { clearTimeout(t); r(x.code); });
  });
  server.close(); server.closeAllConnections();
  const events = out.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return { type: 'text', text: l }; } });
  return { code, requests: n, tools: tools ?? [], results: calls.map((_, j) => results.get(`toolu_w3_${j}`) ?? { text: '(no result)', err: true }), events, hooks: events.filter(e => /^hook_/.test(e.subtype ?? '')), out, err };
}
export const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Runs each case by its name; a fault in one does not stop the others. */
export async function all(cases) {
  const only = process.argv.slice(2);
  for (const [name, f] of Object.entries(cases)) {
    if (only.length > 0 && !only.includes(name)) continue;
    try { await f(); } catch (e) { say(name, 'unclear', `the script stopped: ${e.stack}`); }
  }
}
export const settingsOf = (home, dir = path.join(home, '.claude')) => JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
/** Every hook line and the status line of one settings object. */
export const linesOf = s => [...Object.entries(s.hooks ?? {}).flatMap(([ev, gs]) => gs.flatMap(g => g.hooks.map(h => [ev, h.command]))), ...(s.statusLine?.command ? [['StatusLine', s.statusLine.command]] : [])];
export const hookInput = (event, cwd, more = {}) => JSON.stringify({ session_id: 'w3-1', transcript_path: path.join(cwd, 't.jsonl'), cwd, hook_event_name: event, source: 'startup', prompt: 'hello there', stop_hook_active: false, tool_name: 'Read', tool_input: {}, model: { id: 'x', display_name: 'X' }, workspace: { current_dir: cwd }, ...more });
export const hook = (line, event, cwd, env, more) => run(BASH, ['-c', line], { cwd, env, input: hookInput(event, cwd, more), timeout: 60000 });
/** Another process holds the file open. `share` is Read, ReadWrite or None. Ends after `ms`. */
export async function hold(file, share, ms) {
  const c = spawn('pwsh', ['-NoProfile', '-File', path.join(import.meta.dirname, 'hold.ps1'), file, share, String(ms)], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  await new Promise((ok, no) => { c.stdout.on('data', d => { if (String(d).includes('held')) ok(); }); c.on('exit', x => no(new Error(`hold ended ${x}`))); });
  c.removeAllListeners('exit');
  return { end: () => new Promise(r => { if (c.exitCode !== null) { r(); return; } c.on('exit', r); c.kill(); }) };
}
export function filesBelow(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? filesBelow(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).replaceAll('\\', '/')]);
}
export const count = (text, re) => (text.match(re) ?? []).length;
