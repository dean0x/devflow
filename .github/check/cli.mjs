// The CLI of two versions with the same inputs: files, exit code and printed text after each step.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { WORK, tree } from './lib.mjs';
import { OFF, ON, PROXY, R, STATES, SYSTEM, finish, own, scenario, settings, w } from './scenario.mjs';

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

// 7. an install with a wrong name, a file that can not be read, settings that are not complete
const shadow = (home, name) => `${home}/.devflow/skills/${name}/SKILL.md`;
const mine = home => { for (const n of ['security', 'testing']) fs.appendFileSync(shadow(home, n), '\nMY TEXT\n'); };
const left = home => { const ok = ['security', 'testing'].filter(n => { try { return fs.readFileSync(shadow(home, n), 'utf8').includes('MY TEXT'); } catch { return false; } });
  return { label: 'shadows', out: `left: ${ok.join(', ') || 'none'}`, must: [[ok.length === 2, 'both shadows are left']] }; };
const TWO = [R, w('skills shadow security'), w('skills shadow testing'), mine];
for (const [k, name] of Object.entries({ unknown: 'nope', part: 'secur' })) scenario(`7-unshadow ${k}`, [...TWO, { argv: w(`skills unshadow ${name}`), want: 1 }, left, w('skills list')]);
scenario('7-unshadow right name', [...TWO, { argv: w('skills unshadow testing'), want: 0 }, w('skills list')]);
scenario('7-shadow not readable', [...TWO, home => fs.chmodSync(shadow(home, 'security'), 0o000), { argv: R, want: 1 }, home => fs.chmodSync(shadow(home, 'security'), 0o644), left, { argv: R, want: 0 }]);

// Settings with only the first half of the lines, with a byte-order mark, or with no text: exit 1, the file is named, its text stays, nothing else changes.
const SET = home => path.join(home, '.claude/settings.json'), was = new Map();
const KINDS = { half: t => { const l = t.split('\n'); return l.slice(0, Math.floor(l.length / 2)).join('\n'); }, mark: t => `\uFEFF${t}`, empty: () => '' };
const change = kind => (home, proj, side) => { const text = KINDS[kind](fs.readFileSync(SET(home), 'utf8')); fs.writeFileSync(SET(home), text); was.set(home, { text, res: tree(home, side).res }); };
const stays = (home, proj, side) => {
  const { text, res } = was.get(home), now = tree(home, side).res; const changed = [...new Set([...res.keys(), ...now.keys()])].filter(k => res.get(k) !== now.get(k)).sort(); const same = fs.readFileSync(SET(home), 'utf8') === text;
  return { label: 'settings', out: `same text: ${same}, changed entries: ${changed.length}`, must: [[same, 'settings.json stays as it is'], [changed.length === 0, `nothing else changes (${changed.length}: ${changed.slice(0, 8).join(', ')})`]] };
};
const REMOVAL = { uninstall: [w('uninstall --yes')], 'uninstall ambient': [w('uninstall --plugin ambient')] };
const USES = { init: [R], 'init hud-only': [w('init --hud-only')], 'hud enable': [w('hud --enable'), w('hud --disable')], 'flags enable': [w('flags --enable tool-search'), w('flags --disable tool-search')],
  'memory disable': [w('memory --disable')], 'ambient status': [w('ambient --status')], ...REMOVAL };
for (const kind of Object.keys(KINDS)) for (const [k, [argv, first]] of Object.entries(kind === 'empty' ? REMOVAL : USES)) {
  const setup = home => settings(home, own(home, '~/.claude/statusline.sh')), last = [change(kind), { argv, want: 1, says: ['settings.json'] }, stays];
  scenario(`7-settings ${kind}, ${k}`, [[...R, '--ambient'], ...first ? [first] : [], ...last], { setup });
  if (k.startsWith('init')) scenario(`7-settings ${kind}, first ${k}`, last, { setup });
}

// 6. routing: only on a machine with no real relay
if (PROXY) {
  const steps = ports => [R, 'enable', w('proxy --status'), w('agents --set code --model sol --provider codex'), w('agents --list'), R, w('proxy --provider codex --off'), w('proxy --status'), w('proxy --disable'), w('proxy --status'), w('uninstall --yes')]
    .map(s => s === 'enable' ? { argvOf: side => ['proxy', '--enable', '--port', ports[side]] } : s);
  scenario('6-proxy', steps({ old: '4977', new: '4978' })); scenario('6-proxy left-on', [...steps({ old: '4987', new: '4988' }).slice(0, 3), w('uninstall --yes')]);
}

await finish();
