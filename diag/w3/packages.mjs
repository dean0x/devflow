// Cases on the published packages in C:\w3pkg. Scratch home, 127.0.0.1 only.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { all, count, devflow, filesBelow, gitRepo, hook, note, run, say, show, sleep, userEnv } from './lib.mjs';

const P = 'C:\\w3pkg', W = 'C:\\w3\\pkg';
const bin = name => { const d = path.join(P, 'node_modules', ...name.split('/')); const j = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')); return path.join(d, typeof j.bin === 'string' ? j.bin : Object.values(j.bin)[0]); };
const node = (name, args, o) => run(process.execPath, [bin(name), ...args], o);
const listen = port => run('netstat', ['-ano', '-p', 'tcp']).out.split('\n').filter(l => l.includes(`:${port} `) && /LISTENING/.test(l)).map(l => l.trim().split(/\s+/).at(-1));
const health = async port => { try { const r = await fetch(`http://127.0.0.1:${port}/__subswitch/health`, { signal: AbortSignal.timeout(3000) }); return `${r.status} ${(await r.text()).slice(0, 200)}`; } catch (e) { return e.cause?.code ?? e.message; } };
function start(args, env) { const c = spawn(process.execPath, [bin('subswitch'), ...args], { cwd: W, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); const s = { c, text: '', code: undefined }; c.stdout.on('data', d => { s.text += d; }); c.stderr.on('data', d => { s.text += d; }); c.on('exit', x => { s.code = x; }); return s; }
fs.mkdirSync(W, { recursive: true });

await all({
  async 'D3a'() {
    const env = userEnv(`${W}\\a-home`), repo = `${W}\\a-repo`; gitRepo(repo, env);
    const before = filesBelow(`${repo}\\.git`).length;
    const r = node('@dean0x/archive', ['init'], { cwd: repo, env });
    say('D3a', r.code !== 0 && /does not identify a supported project/.test(r.all) ? 'true' : 'false', `archive init in a Git project: exit ${r.code} ${r.all.slice(0, 350)}; new files in .git: ${filesBelow(`${repo}\\.git`).length - before}`);
    const plain = `${W}\\a-plain`; fs.mkdirSync(plain);
    const s = node('@dean0x/archive', ['init'], { cwd: plain, env });
    say('D3b', s.code !== 0 ? 'true' : 'false', `archive init with no Git: exit ${s.code} ${s.all.slice(0, 350)}; files in the home: ${filesBelow(`${W}\\a-home`).filter(f => !/^AppData\/Local\/Temp/.test(f)).slice(0, 6).join(' ') || 'none'}`);
    const v = node('@dean0x/archive', ['--version'], { cwd: plain, env }); note('D3a', `control, archive --version: exit ${v.code} ${v.all.slice(0, 80)}`);
    say('D4', /windows|macOS|Linux|platform/i.test(r.all + s.all) ? 'false' : 'true', 'the texts of archive init name no system');
  },
  async 'D6'() {
    const env = userEnv(`${W}\\s-home`); const s = start(['serve', '--port', '4998'], env); await sleep(6000);
    const h = await health(4998), pid = listen(4998);
    const stop = node('subswitch', ['stop', '--port', '4998'], { cwd: W, env }), re = node('subswitch', ['restart', '--port', '4998'], { cwd: W, env }); await sleep(1500);
    const still = listen(4998).length > 0, det = node('subswitch', ['serve', '--detach', '--port', '4997'], { cwd: W, env, timeout: 30000 });
    say('C-P6', /relay record unavailable/.test(s.text) && /^200/.test(h) ? 'true' : 'false', `serve prints: ${s.text.slice(0, 260)}; health ${h}; the port belongs to the process that we started: ${pid[0] === String(s.c.pid)}; health names it: ${h.includes(String(s.c.pid))}`);
    say('D6', stop.code !== 0 && still ? 'true' : 'false', `stop exit ${stop.code} ${stop.all.slice(0, 160)}; restart exit ${re.code} ${re.all.slice(0, 160)}; the relay still runs: ${still}; serve --detach exit ${det.code} ${det.all.slice(0, 160)}`);
    s.c.kill();
  },
  async 'D5'() {
    const got = {};
    for (const v of ['none', 2]) {
      const env = userEnv(`${W}\\v${v}-home`); env.SUBSWITCH_CONFIG = `${W}\\v${v}.json`; fs.writeFileSync(env.SUBSWITCH_CONFIG, JSON.stringify(v === 2 ? { configVersion: 2 } : {}));
      const s = start(['serve', '--port', v === 2 ? '4992' : '4991'], env); await sleep(6000);
      got[v] = { up: listen(v === 2 ? 4992 : 4991).length > 0, code: s.code, text: s.text.slice(0, 260) }; s.c.kill();
    }
    say('D5', got[2].up ? 'false' : got.none.up ? 'true' : 'unclear', `config version 2: ${JSON.stringify(got[2])}; control, no version: ${JSON.stringify(got.none)}`);
  },
  async 'D8'() {
    const env = userEnv(`${W}\\i-home`), dir = `${W}\\i`; fs.mkdirSync(dir);
    const h = node('subswitch', ['init', '--help'], { cwd: dir, env }); show('D8', 'help', h.all.slice(0, 1800));
    const r = node('subswitch', ['init', '--yes'], { cwd: dir, env, timeout: 30000 }), r2 = node('subswitch', ['init'], { cwd: dir, env, timeout: 30000 });
    say('D8', r.code !== 0 && /stage|write|private/i.test(r.all) ? 'true' : 'unclear', `init --yes exit ${r.code} ${r.all.slice(-260)}; init with no answer exit ${r2.code} ${r2.all.slice(-200)}; files: ${[...filesBelow(dir), ...filesBelow(`${W}\\i-home`)].filter(f => /subswitch|config/i.test(f)).join(' ') || 'none'}`);
  },
  async 'D10'() {
    const env = userEnv(`${W}\\t-home`); env.TOKENMETER_DATA_DIR = `${W}/tm`.replaceAll('\\', '/');
    const a = node('@dean0x/tokenmeter', ['record'], { cwd: W, env, input: '{"rate_limits":{"seven_day":{"used_percentage":40,"resets_at":4102444800}}}' });
    const b = node('@dean0x/tokenmeter', ['doctor'], { cwd: W, env });
    say('D10', /\b40\b/.test(b.all) ? 'false' : 'true', `record exit ${a.code} ${a.all.slice(0, 200)}; files: ${filesBelow(`${W}\\tm`).join(' ') || 'none'}; doctor exit ${b.code} ${b.all.slice(0, 420)}`);
  },
  async 'D15'() {
    const env = userEnv(`${W}\\c-home`); devflow(['init', '--recommended'], { cwd: W, env });
    const esc = e => { const f = fs.openSync(`${W}\\out.txt`, 'w'); const c = run(process.execPath, [path.resolve(process.env.W3_CLI), 'flags', '--status'], { cwd: W, env: e }); fs.closeSync(f); return [count(c.out, /\x1b/g), c.out.length]; };
    const a = esc(env), b = esc({ ...env, NO_COLOR: '1' });
    say('D15', a[0] > 0 && b[0] === 0 ? 'true' : a[0] === 0 ? 'false' : 'unclear', `flags --status into a pipe: ${a[0]} escape codes in ${a[1]} characters; control with NO_COLOR: ${b[0]}`);
  },
  async 'D18'() {
    const env = { ...userEnv(`${W}\\k-home`), SKIM_CACHE_DIR: `${W}\\skim` }; const k = (...a) => node('rskim', a, { cwd: W, env, timeout: 60000 });
    const v = k('--version'), g = k('git', '--version'), n = k('npm', '--version'), x = k('npx', '--version'), i = k('init');
    say('D18', n.code !== 0 && /not found/i.test(n.all) ? 'true' : 'false', `skim ${v.out.trim()} exit ${v.code}; skim npm --version: exit ${n.code} ${n.all.slice(0, 160)}; npx: exit ${x.code} ${x.all.slice(0, 120)}; control, skim git --version: exit ${g.code} ${g.all.slice(0, 80)}`);
    say('D9', i.code === 1 ? 'true' : 'false', `skim init: exit ${i.code} ${i.all.slice(0, 200)}`);
  },
  async 'C-P10'() {
    const ref = process.env.W3_REF, home = `${W}\\mac-${ref}`, env = userEnv(home), repo = `${W}\\mac-repo-${ref}`; gitRepo(repo, env);
    devflow(['init', '--recommended'], { cwd: repo, env });
    const s = filesBelow(`${home}\\.devflow\\scripts\\hooks`).includes('ensure-proxy'); const slash = p => p.replaceAll('\\', '/');
    for (const [name, b] of [['mac', '/Users/x/.devflow/node_modules/subswitch/dist/cli.js'], ['here', slash(bin('subswitch'))]]) {
      const cfg = `${home}\\.devflow\\relay.json`; fs.writeFileSync(cfg, '{"port":4977}');
      fs.writeFileSync(`${home}\\.devflow\\proxy.json`, JSON.stringify({ enabled: true, port: 4977, binPath: b, configPath: slash(cfg), nodePath: slash(process.execPath), cliPath: slash(path.resolve(process.env.W3_CLI)) }));
      const t0 = Date.now(); const r = hook(`bash "${slash(home)}/.devflow/scripts/hooks/run-hook" ensure-proxy`, 'SessionStart', repo, { ...env }, { prompt: undefined }); await sleep(1500);
      const pid = listen(4977);
      const log = `${home}\\.devflow\\logs\\proxy.log`;
      say(`C-P10-${ref}-${name}`, pid.length > 0 ? 'true' : 'false', `a proxy.json with ${name === 'mac' ? 'paths of a Mac' : 'paths that are right here'}: a relay listens: ${pid.length > 0}; hook installed: ${s}; the hook took ${Math.round((Date.now() - t0) / 1000)} s; exit ${r.code} ${r.all.slice(0, 260)}; log: ${fs.existsSync(log) ? fs.readFileSync(log, 'utf8').slice(-260) : 'none'}`);
      for (const p of pid) process.kill(Number(p));
    }
  },
});
