// The CLI of two versions with the same inputs: files, exit code and printed text after each step.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PKG, SIDES, WORK, add, clean, envFor, has, lineDiff, main, run, systemHash, tree, treeDiff } from './lib.mjs';
import { project } from './project.mjs';

const SYSTEM = has('system-settings'), PROXY = has('with-proxy'), SELF = has('self-check'), SAME_SIDE = has('old-old');
if (SAME_SIDE) PKG.new = PKG.old;
const before = systemHash();
const allowed = new Set(); const shippedBad = []; const intended = new Map(); let shippedOk = 0;

const node = process.execPath;
/** The packaged files that an install may copy, by name, to prove that each installed script is the one of its own package. */
const packaged = {};
for (const side of SIDES) { packaged[side] = new Map(); for (const top of ['src/assets/scripts', 'dist']) for (const e of fs.readdirSync(path.join(PKG[side], top), { recursive: true, withFileTypes: true })) if (e.isFile()) {
  const list = packaged[side].get(e.name) ?? []; list.push(fs.readFileSync(path.join(e.parentPath ?? e.path, e.name))); packaged[side].set(e.name, list); } }

function checkShipped(home, side) {
  const root = path.join(home, '.devflow/scripts'); if (!fs.existsSync(root)) return;
  for (const e of fs.readdirSync(root, { recursive: true, withFileTypes: true })) if (e.isFile()) {
    const file = path.join(e.parentPath ?? e.path, e.name); const bytes = fs.readFileSync(file);
    if ((packaged[side].get(e.name) ?? []).some(b => b.equals(bytes))) shippedOk++; else shippedBad.push(`${side} ${path.relative(home, file)}`);
  }
}

/** steps: an argument list, or {pkg, argv, cwd}, or a function (home, proj, side). */
function scenario(name, steps, { homeName = 'home', setup, env: extra = {}, tolerate = [] } = {}) {
  add(name, async () => {
    const seen = {};
    await Promise.all(SIDES.map(async side => {
      const home = path.join(WORK, side, name.replace(/[^A-Za-z0-9.-]/g, '_'), homeName); fs.mkdirSync(home, { recursive: true });
      const env = envFor(home, typeof extra === 'function' ? extra(home) : extra); const proj = await project(home, env);
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true }); if (setup) await setup(home, proj, side);
      seen[side] = [];
      for (const step of steps) {
        if (typeof step === 'function') { await step(home, proj, side); continue; }
        const { pkg = side, cwd = proj, argv = step.argvOf?.(side) } = Array.isArray(step) ? { argv: step } : step;
        const r = await run(node, [path.join(PKG[pkg], 'dist/cli.js'), ...argv], { cwd, env });
        if (SELF && side === 'new') r.out += 'planted\n';
        const t = tree(home, side, undefined, pkg);
        if (pkg === side) checkShipped(home, side);
        seen[side].push({ label: clean(`${pkg === side ? '' : `[${pkg}] `}${argv.join(' ')}`, side, home), code: r.code, out: clean(r.out, side, home, pkg), err: clean(r.err, side, home, pkg), t });
      }
    }));
    const diffs = []; let files = 0, bytes = 0; const codes = [];
    seen.old.forEach((a, i) => {
      const b = seen.new[i]; files = Math.max(files, a.t.res.size); bytes += a.out.length + a.err.length; codes.push(a.code === b.code ? a.code : `${a.code}/${b.code}`);
      const at = `step ${i + 1} (${a.label})`;
      if (a.code !== b.code) diffs.push(`${at}: exit ${a.code} | ${b.code}`);
      for (const k of ['out', 'err']) if (a[k] !== b[k]) {
        const d = lineDiff(a[k], b[k]); const plus = d.filter(l => l.startsWith('+')).join(' ');
        if (tolerate.some(x => x.test(plus)) && !d.some(l => l.startsWith('-') && l.length > 6)) { intended.set(plus.slice(0, 1200), (intended.get(plus.slice(0, 1200)) ?? 0) + 1); continue; }
        diffs.push(`${at}: std${k}`, ...d);
      }
      const d = treeDiff(a.t, b.t, allowed); if (d.length) diffs.push(`${at}: files`, ...d);
    });
    return { diffs, proof: `exit=${codes.join(',')} files=${files} text=${bytes}` };
  });
}

const R = 'init --recommended'.split(' ');
const w = s => s.split(' ');
const OFF = w('init --recommended --no-ambient --no-memory --no-hud --no-knowledge --no-curation --no-rules --no-behavior --no-compliance --no-archive --no-proxy');
const ON = w('init --recommended --ambient --memory --hud --knowledge --curation --rules --behavior --compliance gdpr,hipaa --archive --security user');
const STATES = { default: R, on: ON, off: OFF, comp: [...R, '--compliance', 'gdpr,hipaa', '--tracker', 'jira'], plugin: w('init --plugin=implement,code-review') };

// 1. fresh installs
const one = ['--ambient', '--no-ambient', '--memory', '--no-memory', '--hud', '--no-hud', '--knowledge', '--no-knowledge', '--curation', '--no-curation', '--rules', '--no-rules',
  '--behavior', '--no-behavior', '--archive', '--no-archive', '--no-proxy', '--no-compliance', '--compliance gdpr,hipaa', '--compliance nope', '--tracker github', '--tracker jira', '--tracker linear', '--tracker nope',
  '--gate-level full', '--gate-level standard', '--gate-level lean', '--gate-level nope', '--security user', '--verbose', '--reset'];
for (const o of one) scenario(`1-fresh ${o}`, [[...R, ...w(o)]]);
if (SYSTEM) { scenario('1-fresh --security none', [[...R, '--security', 'none'], w('security --status')]); scenario('1-fresh sec user-none', [R, [...R, '--security', 'none'], w('security --disable')]); }
scenario('1-fresh default', [R]); scenario('1-fresh all-on', [ON]); scenario('1-fresh all-off', [OFF]); scenario('1-fresh bare', [['init']]);
scenario('1-fresh advanced', [w('init --advanced')]); scenario('1-fresh hud-only', [w('init --hud-only'), w('init --hud-only'), w('uninstall --yes')]);
scenario('1-fresh plugin-one', [w('init --plugin=implement')]); scenario('1-fresh plugin-many', [w('init --plugin=implement,code-review,debug,typescript,react')]);
scenario('1-fresh plugin-unknown', [w('init --plugin=nope')]); scenario('1-fresh bad-option', [w('init --nope'), ['nope'], ['--version'], ['--help'], w('init --help'), w('uninstall --help')]);

// 2. second init and uninstall
for (const [k, s] of Object.entries(STATES)) {
  scenario(`2-again ${k}`, [s, s, w('uninstall --dry-run'), w('uninstall --yes'), w('uninstall --yes')]);
  scenario(`2-keep ${k}`, [s, w('uninstall --keep-docs --yes --verbose'), R]);
}
scenario('2-part', [R, w('uninstall --plugin implement'), w('uninstall --plugin nope'), R]);
scenario('2-noyes', [R, ['uninstall'], w('uninstall --scope local'), w('uninstall --scope user --yes')]);
scenario('2-switch', [ON, OFF, ON, R, [...R, '--reset'], w('uninstall --yes')]);
scenario('2-none', [w('uninstall --yes'), w('uninstall --dry-run')]);

// 3. updates: the start state comes from one version on both sides
for (const from of ['v38', 'old']) for (const [k, s] of Object.entries(STATES))
  scenario(`3-update ${from} ${k}`, [{ pkg: from, argv: s }, R, w('agents --list'), R, w('uninstall --yes')]);

// 4. commands
const toggles = ['ambient', 'memory', 'knowledge', 'curation', 'rules', 'debug', 'safe-delete', 'compliance', 'behavior', 'tdd', 'design', 'hud', 'archive'];
for (const c of toggles) scenario(`4-cmd ${c}`, [R, [c, '--status'], [c, '--disable'], [c, '--status'], [c, '--enable'], [c, '--enable'], [c, '--status'], [c, '--nope'], [c], [c, '--disable'], R, w('uninstall --yes')]);
for (const c of toggles) scenario(`4-noinstall ${c}`, [[c, '--status'], [c, '--enable'], [c, '--disable']]);
scenario('4-cmd more', [R, w('hud --detail'), w('hud --no-detail'), w('hud --no-forecast'), w('hud --forecast'), w('memory --clear'), w('knowledge list'), w('curation --list'), w('curation --clear'),
  w('rules --list'), w('rules list'), w('compliance --set gdpr'), w('compliance --set nope'), w('compliance --set hipaa,pci'), w('compliance --status'), w('archive --status --project'), w('archive status')]);
scenario('4-cmd flags', [R, w('flags --list'), w('flags --status'), w('flags --enable nope'), w('flags --disable tool-search'), w('flags --unset tool-search'), ['flags']]);
scenario('4-cmd security', [R, w('security --status'), w('security --enable --user'), w('security --status'), ['security']]);
scenario('4-cmd agents', [R, w('agents --list'), w('agents --set code --model opus'), w('agents --set review --model sonnet --fallback haiku'), w('agents --set code --model sol --provider codex'), w('agents --set nope --model opus'), w('agents --set code --model BAD!'),
  w('agents --list'), R, w('agents --list'), ['agents'], w('agents --reset --yes'), w('agents --list')]);
scenario('4-cmd tracker', [R, ['tracker'], w('tracker --set jira'), ['tracker'], w('tracker --set nope'), w('tracker --set linear'), w('tracker --set github'), ['tracker']]);
scenario('4-cmd gates', [R, w('gates --status'), w('gates --set lean'), w('gates lean'), ['gates'], w('gates --help')]);
scenario('4-cmd skills', [R, w('skills list'), w('skills shadow security'), w('skills shadow compliance'), w('skills list'), R, w('skills unshadow security'), w('skills shadow nope'), w('skills list'), w('rules shadow security'), w('rules --list'), w('rules unshadow security')]);
scenario('4-cmd proxy-read', [R, w('proxy --status'), w('proxy --provider codex'), w('proxy --provider nope'), w('proxy --disable'), w('proxy --status')]);

// 5. hard places
scenario('5-space home', [ON, ON, w('hud --status'), w('memory --disable'), w('memory --enable'), w('skills list'), w('uninstall --yes')], { homeName: 'my home' });
scenario('5-colon home', [ON, w('hud --status'), w('skills list'), w('uninstall --yes')], { homeName: 'a:b' });
const settings = (home, value) => fs.writeFileSync(path.join(home, '.claude/settings.json'), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
const own = (home, line) => ({ model: 'opus', permissions: { allow: ['Bash(ls:*)'], deny: ['Read(x)'] }, env: { A: 'b' }, statusLine: { type: 'command', command: line },
  hooks: { Stop: [{ hooks: [{ type: 'command', command: `bash "${home}/my/scripts/hooks/run-hook" capture-turn` }, { type: 'command', command: 'echo user' }] }],
    SessionStart: [{ hooks: [{ type: 'command', command: `bash "${home}/.devflow/scripts/hooks/run-hook" session-start-context` }, { type: 'command', command: 'C:\\me\\scripts\\hooks\\run-hook session-start-memory' }] }] } });
const lines = { mine: () => '~/.claude/statusline.sh', wrapped: h => `bash "${h}/.devflow/scripts/hud.sh"`, plain: h => `${h}/.devflow/scripts/hud.sh`, back: () => 'C:\\x\\.devflow\\scripts\\hud.sh', other: h => `bash "${h}/.devflow/scripts/hud.sh" --x` };
for (const [k, f] of Object.entries(lines)) scenario(`5-settings ${k}`, [R, w('hud --status'), w('hud --disable'), w('hud --enable'), w('memory --disable'), w('ambient --disable'), w('uninstall --yes')], { setup: home => settings(home, own(home, f(home))) });
scenario('5-settings broken', [R, w('memory --enable'), w('hud --status'), w('uninstall --yes')], { setup: h => settings(h, '{ "a": ') });
scenario('5-settings empty', [R, w('uninstall --yes')], { setup: h => settings(h, '') });
scenario('5-link claude', [R, R, w('uninstall --yes')], { setup: h => { fs.rmdirSync(`${h}/.claude`); fs.mkdirSync(`${h}/real`); fs.symlinkSync(`${h}/real`, `${h}/.claude`); } });
for (const d of ['skills', 'agents', 'commands', 'rules']) scenario(`5-link ${d}`, [R, R, w('uninstall --yes')], { setup: h => { fs.mkdirSync(`${h}/real`); fs.symlinkSync(`${h}/real`, `${h}/.claude/${d}`); } });
const help = [/The install is not complete\./];
const lock = (rel, mode) => h => { fs.mkdirSync(path.join(h, rel), { recursive: true }); fs.chmodSync(path.join(h, rel), mode); };
for (const d of ['.claude/skills', '.claude/commands', '.claude/agents', '.devflow/scripts', '.claude/commands/devflow']) scenario(`5-stop ${d}`, [R, lock(d, 0o755), R, w('uninstall --yes')], { setup: lock(d, 0o555), tolerate: help });
scenario('5-stop file', [R], { setup: h => fs.writeFileSync(`${h}/.claude/skills`, 'x'), tolerate: help });
scenario('5-config-dir', [R, w('skills list'), w('uninstall --yes')], { env: h => ({ CLAUDE_CONFIG_DIR: `${h}/cfg` }) });
scenario('5-config-dir drive', [R, w('skills list'), w('uninstall --yes')], { env: () => ({ CLAUDE_CONFIG_DIR: 'C:/cfg' }) });
scenario('5-nogit', [R, w('memory --status'), w('knowledge --status'), w('uninstall --yes')], { setup: (h, p) => fs.renameSync(`${p}/.git`, `${h}/.t/moved`) });
scenario('5-nojq', [R], { env: () => ({ PATH: path.join(WORK, 'bin-nojq') }) });

// 6. routing: only on a machine with no real relay
if (PROXY) {
  const steps = ports => [R, 'enable', w('proxy --status'), w('agents --set code --model sol --provider codex'), w('agents --list'), R, w('proxy --provider codex --off'), w('proxy --status'), w('proxy --disable'), w('proxy --status'), w('uninstall --yes')]
    .map(s => s === 'enable' ? { argvOf: side => ['proxy', '--enable', '--port', ports[side]] } : s);
  scenario('6-proxy', steps({ old: '4977', new: '4978' })); scenario('6-proxy left-on', [...steps({ old: '4987', new: '4988' }).slice(0, 3), w('uninstall --yes')]);
}

await main(() => {
  const res = ['', `shipped scripts: ${shippedOk} installed files equal the file of their own package; not equal: ${shippedBad.length}`, ...[...new Set(shippedBad)].slice(0, 20)];
  res.push(`script paths that differ between the versions (${allowed.size}): ${[...allowed].join(' ')}`);
  for (const [t, n] of intended) res.push(`intended text, ${n} times: ${t}`);
  const after = systemHash(); res.push(`system settings file unchanged: ${before === after}`); if (!SYSTEM && before !== after) process.exitCode = 2;
  return res;
});
