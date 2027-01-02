// Cases on init and uninstall. W3_REF names the code: main, 1008 or 1009.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { BASH, all, count, devflow, filesBelow, gitRepo, hold, hook, linesOf, note, run, say, settingsOf, show, userEnv } from './lib.mjs';

const ref = process.env.W3_REF ?? 'main';
const W = `C:\\w3\\init-${ref}`;
const repo = `${W}\\repo`;
gitRepo(repo, userEnv(`${W}\\setup`));
const product = path.resolve(path.dirname(process.env.W3_CLI ?? 'dist/cli.js'), '..');
const places = (lines, a, b) => ({ a: lines.filter(([, l]) => l.includes(a)).length, b: lines.filter(([, l]) => l.includes(b)).length, all: lines.length });
const tree = dir => new Map(filesBelow(dir).map(f => [f, createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex')]));
const init = (env, ...more) => devflow(['init', '--recommended', ...more], { cwd: repo, env });

await all({
  async 'A-P1'() {
    const h1 = `${W}\\p1-h1`, h2 = `${W}\\p1-h2`;
    const a = init(userEnv(h1));
    const first = linesOf(settingsOf(h1)).length;
    const e2 = userEnv(h2);
    fs.copyFileSync(`${h1}\\.claude\\settings.json`, `${h2}\\.claude\\settings.json`);
    const b = init(e2);
    const n = places(linesOf(settingsOf(h2)), 'p1-h1', 'p1-h2');
    fs.renameSync(h1, `${h1}-away`);
    const old = linesOf(settingsOf(h2)).find(([, l]) => l.includes('p1-h1'));
    const r = old ? hook(old[1], old[0], repo, e2) : null;
    const u = devflow(['uninstall', '--yes'], { cwd: repo, env: e2 });
    const left = places(linesOf(settingsOf(h2)), 'p1-h1', 'p1-h2');
    say('A-P1', n.a > 0 ? 'true' : 'false', `${ref}: init exits ${a.code}, ${b.code}; lines after a first init: ${first}; after the move: old folder ${n.a}, new folder ${n.b}; an old line with its folder gone: ${r ? `exit ${r.code} ${r.errText.slice(0, 120)}` : 'none'}; status line: ${settingsOf(h2).statusLine?.command ?? 'none'}; after uninstall (exit ${u.code}): old ${left.a}, new ${left.b}`);
    note('A-P1', `${ref}: last lines of init: ${b.all.slice(-500)}`);
  },
  async 'A-P2'() {
    const c = `${W}\\p2-claude`; fs.mkdirSync(c, { recursive: true });
    const a = init(userEnv(`${W}\\p2-h1`, { HOME: `${W}\\p2-h1`, CLAUDE_CONFIG_DIR: c }));
    const b = init(userEnv(`${W}\\p2-h2`, { CLAUDE_CONFIG_DIR: c }));
    const lines = linesOf(settingsOf('', c)), n = places(lines, 'p2-h1', 'p2-h2');
    say('A-P2', n.a > 0 && n.b > 0 ? 'true' : 'false', `${ref}: HOME=h1, then no HOME and USERPROFILE=h2, one CLAUDE_CONFIG_DIR: exits ${a.code}, ${b.code}; lines with h1: ${n.a}, with h2: ${n.b}; lines for UserPromptSubmit: ${lines.filter(([e]) => e === 'UserPromptSubmit').length}`);
  },
  async 'A-P4'() {
    const home = `${W}\\p4`, env = userEnv(home);
    const a = devflow(['init'], { cwd: repo, env });
    const files = filesBelow(`${home}\\.devflow`).length;
    const said = /No terminal[^\n]*/i.exec(a.all)?.[0];
    const flag = ref === '1009' ? '--customize' : '--advanced';
    const b = devflow(['init', flag], { cwd: repo, env: userEnv(`${home}-b`) });
    say('A-P4', a.code === 0 && files > 0 && b.code === 1 ? 'true' : 'false', `${ref}: init with no terminal exit ${a.code}, ${files} files in .devflow, line: ${said ?? 'none'}; ${flag} exit ${b.code}: ${b.all.slice(-300)}`);
  },
  async 'A-P5'() {
    const home = `${W}\\p5`, env = userEnv(home), f = `${home}\\.claude\\settings.json`;
    fs.writeFileSync(f, '\uFEFF{"model":"opus"}');
    const a = init(env);
    const now = fs.readFileSync(f);
    const mark = now[0] === 0xef, hooks = linesOf(settingsOf(home)).length;
    const h = devflow(['hud', '--enable'], { cwd: repo, env });
    show('A-P5', ref, a.all.slice(-1800));
    const c = userEnv(`${home}-c`); fs.writeFileSync(`${home}-c\\.claude\\settings.json`, '{"model":"opus"}');
    const ok = init(c), okLines = linesOf(settingsOf(`${home}-c`)).length, okHud = devflow(['hud', '--enable'], { cwd: repo, env: c });
    say('A-P5', hooks === 0 && h.code === 1 ? 'true' : 'false', `${ref}: with the mark: init exit ${a.code}, says Ready: ${/Ready!/.test(a.all)}, error text: ${/[^\n]*(Could not|Cannot|not valid|invalid|byte-order)[^\n]*/i.exec(a.all)?.[0] ?? 'none'}, names settings.json: ${/settings\.json/.test(a.all)}, lines in the file: ${hooks}, mark still there: ${mark}, model kept: ${settingsOf(home).model}; hud --enable exit ${h.code}: ${h.all.slice(-200)}; control without the mark: init ${ok.code}, lines ${okLines}, hud ${okHud.code}`);
  },
  async 'A-P9'() {
    const home = `${W}\\p9`, env = userEnv(home);
    const a = init(env);
    const before = filesBelow(home).length, f = `${home}\\.claude\\commands\\devflow\\implement.md`;
    const k = await hold(f, 'None', 120000);
    const u = devflow(['uninstall', '--yes'], { cwd: repo, env });
    const mid = filesBelow(home).length, lines = linesOf(settingsOf(home)).length;
    await k.end();
    const v = devflow(['uninstall', '--yes'], { cwd: repo, env });
    const end = filesBelow(home), cmds = filesBelow(`${home}\\.claude\\commands`).length + filesBelow(`${home}\\.claude\\skills`).length + filesBelow(`${home}\\.claude\\agents`).length;
    say('A-P9', u.code !== 0 && mid === before && v.code === 0 ? 'true' : 'false', `${ref}: init ${a.code}; files ${before}; uninstall with one command file held: exit ${u.code}, files ${mid}, hook lines left ${lines}, text: ${u.all.slice(-350)}; after release: exit ${v.code}, files ${end.length}, prompts left ${cmds}`);
  },
  async 'A-P10'() {
    const env = userEnv(`${W}\\p10`);
    const r = run('npx', ['vitest', 'run', 'tests/uninstall-logic.test.ts', '-t', '"no such name"'], { cwd: product, env, shell: true });
    const c = run('npx', ['vitest', 'run', 'tests/no-such-file.test.ts'], { cwd: product, env, shell: true });
    say('A-P10', r.code === 0 ? 'true' : 'false', `${ref}: a name that no test has: exit ${r.code}, ${/Tests[^\n]*/.exec(r.all)?.[0]}; control, a file that is not there: exit ${c.code}`);
  },
  async 'A-P11'() {
    if (ref !== '1008') return;
    const { runFullPhaseForScope } = await import(`file:///${product.replaceAll('\\', '/')}/dist/cli/commands/uninstall.js`);
    for (const change of [false, true]) {
      const home = `${W}\\p11-${change}`, env = userEnv(home);
      init(env);
      const shadow = `${home}\\.devflow\\skills\\security`; fs.mkdirSync(shadow, { recursive: true }); fs.writeFileSync(`${shadow}\\SKILL.md`, '---\nname: security\n---\nmine\n');
      const keep = { ...process.env };
      Object.assign(process.env, { HOME: home, USERPROFILE: home });
      const asked = [];
      let out;
      try {
        out = await runFullPhaseForScope({ scope: 'user', claudeDir: `${home}\\.claude`, devflowDir: `${home}\\.devflow`, devflowScriptsDir: `${home}\\.devflow\\scripts`, verbose: false, keepDocs: false, isTTY: true, confirm: async q => { asked.push(q.message); if (change) fs.appendFileSync(`${shadow}\\SKILL.md`, 'changed\n'); return true; } });
      } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
      const there = fs.existsSync(`${home}\\.devflow`), mine = fs.existsSync(`${shadow}\\SKILL.md`);
      say(`A-P11-${change ? 'changed' : 'same'}`, asked.length === 0 ? 'unclear' : there === change ? 'true' : 'false', `questions: ${asked.length} (${String(asked.at(-1)).slice(0, 120)}); outcome ${JSON.stringify(out)}; .devflow there: ${there}; the file of the user there: ${mine}`);
    }
  },
  async 'B-P7'() {
    if (ref !== 'main') return;
    const home = `${W}\\onedrive`, env = userEnv(home);
    const KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';
    const ps = c => run('pwsh', ['-NoProfile', '-Command', c], { cwd: repo, env });
    const before = ps(`(Get-Item '${KEY}').GetValue('Personal', $null, 'DoNotExpandEnvironmentNames')`).out.trim();
    const got = {};
    for (const [name, dir] of [['control', `${home}\\Documents`], ['moved', `${home}\\OneDrive\\Documents`]]) {
      fs.mkdirSync(dir, { recursive: true });
      ps(`Set-ItemProperty '${KEY}' Personal '${dir}'`);
      const prof = ps('$PROFILE').out.trim();
      const e = ps(`node '${path.resolve(process.env.W3_CLI ?? 'dist/cli.js')}' safe-delete --enable`);
      const s = ps(`node '${path.resolve(process.env.W3_CLI ?? 'dist/cli.js')}' safe-delete --status`);
      const t = ps('Test-Path $PROFILE').out.trim();
      const f = ps('$PROFILE | Out-Null; (Get-Command rm -ErrorAction SilentlyContinue).CommandType').out.trim();
      const loaded = run('pwsh', ['-Command', '(Get-Command rm -ErrorAction SilentlyContinue).CommandType'], { cwd: repo, env }).out.trim();
      got[name] = t;
      note('B-P7', `${name}: $PROFILE=${prof}; enable exit ${e.code}: ${e.all.slice(0, 260)}; status: ${s.all.slice(0, 240)}; Test-Path $PROFILE: ${t}; rm without profile: ${f}, with profile: ${loaded}`);
    }
    ps(`Set-ItemProperty '${KEY}' Personal '${before || '%USERPROFILE%\\Documents'}'`);
    say('B-P7', got.control !== 'True' ? 'unclear' : got.moved === 'False' ? 'true' : 'false', `control: the profile is there: ${got.control}; Documents moved: ${got.moved}`);
  },
  async 'B-P11'() {
    if (ref !== 'main') return;
    const home = `${W}\\held`, env = userEnv(home), S = `${home}\\.devflow\\scripts`;
    init(env);
    const good = tree(S);
    const stale = () => { for (const f of good.keys()) fs.writeFileSync(path.join(S, f), 'old version\n'); };
    const differs = () => { const now = tree(S); return [...good].filter(([f, h]) => f !== 'package.json' && now.get(f) !== h).map(([f]) => f); };
    const files = { hook: `${S}\\hooks\\run-hook`, lib: `${S}\\resolve-settings.cjs`, skill: `${home}\\.claude\\skills\\devflow.git\\SKILL.md`, settings: `${home}\\.claude\\settings.json` };
    stale();
    const c = init(env);
    note('B-P11', `control, old scripts and no hold: init exit ${c.code}, Ready ${/Ready!/.test(c.all)}, old files left ${differs().length} of ${good.size}`);
    for (const [name, f] of Object.entries(files)) for (const ms of [120000]) for (const share of ['Read', 'None']) {
      init(env); stale();
      const k = await hold(f, share, ms);
      const r = init(env);
      await k.end();
      const bad = differs();
      const good2 = r.code === 0 && /Ready!/.test(r.all);
      say(`B-P11-${name}-${ms}-${share}`, name === 'hook' || name === 'lib' ? (good2 && bad.length > 0 ? 'true' : 'false') : r.code !== 0 ? 'true' : 'false', `init exit ${r.code}, says Ready: ${/Ready!/.test(r.all)}, lines in settings.json: ${linesOf(settingsOf(home)).length}, old scripts left: ${bad.length} of ${good.size}${bad.length ? ` (${bad.slice(0, 3).join(', ')})` : ''}; names the held file: ${r.all.includes(path.basename(f))}; text: ${/(EPERM|EBUSY|EACCES|could not|failed)[^\n]{0,160}/i.exec(r.all)?.[0] ?? 'no error text'}`);
      const again = init(env);
      if (again.code !== 0) note(`B-P11-${name}`, `the next init after release: exit ${again.code} ${again.all.slice(-300)}`);
    }
    // A hook that runs while init replaces the scripts.
    stale(); init(env);
    const { spawn } = await import('node:child_process');
    const p = spawn(BASH, ['-c', linesOf(settingsOf(home)).find(([, l]) => l.includes('capture-prompt'))[1]], { cwd: repo, env, stdio: ['pipe', 'ignore', 'ignore'] });
    await new Promise(r => setTimeout(r, 2000));
    const r = init(env);
    p.stdin.end('{}'); p.kill();
    say('B-P11-running-hook', r.code === 0 && differs().length === 0 ? 'false' : 'true', `a hook waits for its input while init runs: init exit ${r.code}, scripts that are not new: ${differs().length}`);
  },
  async 'C-P11'() {
    const r = init(userEnv(`${W}\\limits`));
    show('C-P11', ref, r.all.slice(-2400));
    say('C-P11', count(r.all, /does not work on Windows/g) === 1 ? 'true' : 'false', `${ref}: "does not work on Windows" ${count(r.all, /does not work on Windows/g)} times; lines: ${r.all.split('\n').filter(l => /Windows|routing|Knowledge|archive|memory/i.test(l)).map(l => l.trim()).join(' / ').slice(0, 480)}`);
  },
});
