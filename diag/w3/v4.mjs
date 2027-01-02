// Cases on version 4, with main as the control (W3_REF is v4 or main).
import fs from 'node:fs';
import { all, devflow, filesBelow, gitRepo, hook, linesOf, note, run, say, settingsOf, show, userEnv } from './lib.mjs';

const ref = process.env.W3_REF, W = `C:\\w3\\${ref}`, home = `${W}\\home`, env = userEnv(home), repo = `${W}\\repo`;
gitRepo(repo, env);
const cli = (...a) => devflow(a, { cwd: repo, env });
await all({
  async E1() {
    const r = cli('init', '--recommended'); show('E1', ref, r.all.slice(-2200));
    const dir = `${home}\\.claude\\skills`, names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    const lines = fs.existsSync(`${home}\\.claude\\settings.json`) ? linesOf(settingsOf(home)) : [];
    const res = lines.map(([e, l]) => `${e}:${hook(l, e, repo, env).code}`);
    say('E1', r.code !== 0 || names.some(n => !n.startsWith('devflow.')) ? 'true' : 'false', `${ref}: init exit ${r.code}; ${names.length} skill folders, first: ${names.slice(0, 3).join(' ') || 'none'}; error: ${/(Error|ENOENT|EINVAL)[^\n]{0,200}/.exec(r.all)?.[0] ?? 'none'}; hooks: ${res.join(' ') || 'none'}; agents ${filesBelow(`${home}\\.claude\\agents`).length}, files in .devflow ${filesBelow(`${home}\\.devflow`).length}`);
    const again = cli('init', '--recommended'); const u = cli('uninstall', '--yes');
    note('E1', `${ref}: second init exit ${again.code}; uninstall exit ${u.code} ${u.all.slice(-250)}`);
  },
  async E4() {
    const dir = `${process.env.W3_PRODUCT}\\src\\assets\\scripts`;
    const r = run(process.execPath, [`${dir}\\resolve-root.cjs`, '.'], { cwd: repo, env });
    say('E4', r.code === 4 ? 'true' : 'false', `${ref}: resolve-root exit ${r.code} ${r.all.slice(0, 250)}`);
  },
  async E7() {
    const c = cli('curation'), m = cli('memory'), a = cli('archive', '--enable'), s = cli('archive', '--status');
    say('E7', /archive --enable/.test(c.all) && a.code === 1 ? 'true' : 'false', `${ref}: curation exit ${c.code} ${c.all.slice(0, 260)}; memory exit ${m.code} ${m.all.slice(0, 200)}; archive --enable exit ${a.code} ${a.all.slice(0, 200)}; archive --status exit ${s.code} ${s.all.slice(0, 160)}`);
  },
  async D7() {
    const h2 = `${W}\\home-proxy`, e2 = userEnv(h2); const r = devflow(['proxy', '--enable'], { cwd: repo, env: e2, timeout: 90000 });
    const st = devflow(['proxy', '--status'], { cwd: repo, env: e2, timeout: 60000 });
    const env2 = fs.existsSync(`${h2}\\.claude\\settings.json`) ? JSON.stringify(settingsOf(h2).env ?? {}).slice(0, 160) : 'no settings.json';
    say('D7', /detach is not available/i.test(r.all) ? 'true' : 'false', `${ref}: proxy --enable exit ${r.code} ${r.all.slice(-420)}; status: ${st.all.slice(0, 200)}; files in .devflow: ${filesBelow(`${h2}\\.devflow`).slice(0, 8).join(' ') || 'none'}; env in settings.json: ${env2}`);
  },
  async E8() {
    const h3 = `${W}\\home-bom`, e3 = userEnv(h3), f = `${h3}\\.claude\\settings.json`; fs.writeFileSync(f, '\uFEFF{"model":"opus"}'); const b = fs.readFileSync(f);
    const r = devflow(['init', '--recommended'], { cwd: repo, env: e3 });
    say('E8', r.code === 1 && b.equals(fs.readFileSync(f)) && /byte-order/i.test(r.all) ? 'true' : 'false', `${ref}: init exit ${r.code}; same bytes: ${b.equals(fs.readFileSync(f))}; files in .devflow: ${filesBelow(`${h3}\\.devflow`).length}; text: ${/[^\n]*byte-order[^\n]*/i.exec(r.all)?.[0] ?? r.all.slice(-240)}`);
  },
  async 'two-roots'() {
    const short = `${process.env.TEMP}\\w3-roots`; fs.mkdirSync(short, { recursive: true }); const long = fs.realpathSync.native(short);
    gitRepo(`${short}\\r`, env);
    const ask = d => run('git', ['rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'], { cwd: d, env }).out.trim().split(/\r?\n/);
    const a = ask(`${short}\\r`), b = ask(`${long}\\r`); const one = l => new Set(l.map(x => /~/.test(x))).size === 1;
    say('two-roots', one(a) && one(b) && a[0] === b[0] ? 'true' : 'false', `one spelling for all lines; short folder name (${/~/.test(short)}): ${a.join(' , ')}; long: ${b.join(' , ')}`);
  },
});
