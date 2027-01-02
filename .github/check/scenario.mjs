// The steps of one case for two versions: files, exit code and printed text after each step.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PKG, SIDES, WORK, add, clean, envFor, has, lineDiff, main, run, systemHash, tree, treeDiff } from './lib.mjs';
import { project } from './project.mjs';

export const SYSTEM = has('system-settings'), PROXY = has('with-proxy'), SELF = has('self-check'), SAME_SIDE = has('old-old');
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

/**
 * steps: an argument list, or {pkg, argv, cwd, want, says}, or a function (home, proj, side, env).
 * want (the exit code) and says (texts that the output has, in this order) are checks of the new version only.
 * A function may give back {label, out, err, code, must}: must = a list of [true or false, text], for the new version only.
 */
export function scenario(name, steps, { homeName = 'home', setup, env: extra = {}, tolerate = [] } = {}) {
  add(name, async () => {
    const seen = {}, broken = [];
    await Promise.all(SIDES.map(async side => {
      const home = path.join(WORK, side, name.replace(/[^A-Za-z0-9.-]/g, '_'), homeName); fs.mkdirSync(home, { recursive: true });
      const env = envFor(home, typeof extra === 'function' ? extra(home) : extra); const proj = await project(home, env);
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true }); if (setup) await setup(home, proj, side);
      seen[side] = [];
      for (const step of steps) {
        if (typeof step === 'function') {
          const said = await step(home, proj, side, env); if (!said?.label) continue;
          if (side === 'new') for (const [ok, text] of said.must ?? []) if (!ok) broken.push(`CHECK of the new version failed: ${said.label}: ${text}`);
          seen[side].push({ label: said.label, code: said.code ?? 0, out: clean(said.out, side, home), err: clean(said.err ?? '', side, home), t: tree(home, side) }); continue;
        }
        const { pkg = side, cwd = proj, argv = step.argvOf?.(side) } = Array.isArray(step) ? { argv: step } : step;
        const r = await run(node, [path.join(PKG[pkg], 'dist/cli.js'), ...argv], { cwd, env });
        if (SELF && side === 'new') r.out += 'planted\n';
        if (side === 'new' && step.want !== undefined && r.code !== step.want) broken.push(`CHECK of the new version failed: ${argv.join(' ')}: exit ${r.code}, not ${step.want}`);
        if (side === 'new' && step.says) { const text = `${r.out}${r.err}`; let from = 0; for (const s of step.says) { const i = text.indexOf(s, from); if (i < 0) { broken.push(`CHECK of the new version failed: ${argv.join(' ')}: does not say "${s}" at its place`); break; } from = i + s.length; } }
        const t = tree(home, side, undefined, pkg);
        if (pkg === side) checkShipped(home, side);
        seen[side].push({ label: clean(`${pkg === side ? '' : `[${pkg}] `}${argv.join(' ')}`, side, home), code: r.code, out: clean(r.out, side, home, pkg), err: clean(r.err, side, home, pkg), t });
      }
    }));
    const diffs = [...broken]; let files = 0, bytes = 0; const codes = [];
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

export const R = 'init --recommended'.split(' ');
export const w = s => s.split(' ');
export const OFF = w('init --recommended --no-ambient --no-memory --no-hud --no-knowledge --no-curation --no-rules --no-behavior --no-compliance --no-archive --no-proxy');
export const ON = w('init --recommended --ambient --memory --hud --knowledge --curation --rules --behavior --compliance gdpr,hipaa --archive --security user');
export const STATES = { default: R, on: ON, off: OFF, comp: [...R, '--compliance', 'gdpr,hipaa', '--tracker', 'jira'], plugin: w('init --plugin=implement,code-review') };

export const settings = (home, value) => fs.writeFileSync(path.join(home, '.claude/settings.json'), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
export const own = (home, line) => ({ model: 'opus', permissions: { allow: ['Bash(ls:*)'], deny: ['Read(x)'] }, env: { A: 'b' }, statusLine: { type: 'command', command: line },
  hooks: { Stop: [{ hooks: [{ type: 'command', command: `bash "${home}/my/scripts/hooks/run-hook" capture-turn` }, { type: 'command', command: 'echo user' }] }],
    SessionStart: [{ hooks: [{ type: 'command', command: `bash "${home}/.devflow/scripts/hooks/run-hook" session-start-context` }, { type: 'command', command: 'C:\\me\\scripts\\hooks\\run-hook session-start-memory' }] }] } });

export const finish = () => main(() => {
  const res = ['', `shipped scripts: ${shippedOk} installed files equal the file of their own package; not equal: ${shippedBad.length}`, ...[...new Set(shippedBad)].slice(0, 20)];
  res.push(`script paths that differ between the versions (${allowed.size}): ${[...allowed].join(' ')}`);
  for (const [t, n] of intended) res.push(`intended text, ${n} times: ${t}`);
  const after = systemHash(); res.push(`system settings file unchanged: ${before === after}`); if (!SYSTEM && before !== after) process.exitCode = 2;
  return res;
});
