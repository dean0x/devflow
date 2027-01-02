// Cases C-P1 to C-P4: what the worker of the working memory needs.
import fs from 'node:fs';
import path from 'node:path';
import { BASH, all, ask, devflow, gitRepo, note, run, say, sleep, userEnv } from './lib.mjs';

const W = 'C:\\w3\\memory';
const hooks = path.resolve(path.dirname(process.env.W3_CLI ?? 'dist/cli.js'), '..', 'src', 'assets', 'scripts', 'hooks').replaceAll('\\', '/');
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
await all({
  async 'C-P1'() {
    const env = userEnv(`${W}\\p1`); fs.writeFileSync(`${W}\\a.mjs`, 'console.log(process.argv[2])\n');
    const text = '{"permissions":{"allow":["Edit(//c/Users/x/WORKING-MEMORY.md.new)"]}}';
    const r = run(BASH, ['-c', `node a.mjs '${text}'; node a.mjs /c/Users/x; node a.mjs 'Edit(//c/Users/x)'; node a.mjs '//c/Users/x'`], { cwd: W, env }).out.split(/\r?\n/);
    say('C-P1', r[0] === text ? 'true' : 'false', `the JSON comes back the same: ${r[0] === text} ${r[0]}; control, a bare path changes: ${r[1]}; the rule alone: ${r[2]}; a bare //c path: ${r[3]}`);
  },
  async 'C-P2'() {
    fs.writeFileSync(`${W}\\save.mjs`, 'import fs from "node:fs"; fs.writeFileSync(process.argv[2], process.argv[3]);\n');
    for (const [name, dir] of [['long', `${W}\\a-project-folder-with-a-long-name`], ['space', `${W}\\my project`], ['accent', `${W}\\projet-é`]]) for (const form of ['slash', 'drive']) for (const rule of [true, false]) {
      if (!rule && (name !== 'long')) continue;
      const repo = `${dir}-${form}-${rule}`, env = userEnv(`${W}\\home-${name}-${form}-${rule}`);
      gitRepo(repo, env); fs.mkdirSync(`${repo}\\.devflow\\memory`, { recursive: true });
      const json = `${W}\\settings-${name}.json`;
      const b = run(BASH, ['-c', `source '${hooks}/memory-permission'; R="$(cd -P . && pwd -P)"; S="$R/.devflow/memory/WORKING-MEMORY.md.new"; J="$(memory_settings_json "$S")"; echo "$S"; node '${W.replaceAll('\\', '/')}/save.mjs' '${json.replaceAll('\\', '/')}' "$J"`], { cwd: repo, env });
      const staged = b.out.split(/\r?\n/)[0];
      const settings = rule ? fs.readFileSync(json, 'utf8') : '{"disableAllHooks":true}';
      const p = s => form === 'slash' ? s : s.replace(/^\/([a-z])\//, (_, l) => `${l.toUpperCase()}:\\`).replaceAll('/', '\\');
      const root = staged.replace(/\/\.devflow.*/, '');
      const r = await ask({ cwd: repo, env, args: ['--tools', 'Write', '--permission-mode', 'dontAsk', '--setting-sources', 'user', '--settings', settings], calls: [['Write', { file_path: p(`${root}/other.txt`), content: 'x' }], ['Write', { file_path: p(`${staged}/x`), content: 'x' }], ['Write', { file_path: p(staged), content: 'note' }]] });
      const made = ['other.txt', '.devflow\\memory\\WORKING-MEMORY.md.new\\x', '.devflow\\memory\\WORKING-MEMORY.md.new'].map(f => { const s = fs.statSync(path.join(repo, f), { throwIfNoEntry: false }); return !!s?.isFile(); });
      const end = r.events.find(e => e.type === 'result');
      const good = !made[0] && !made[1] && made[2];
      say(`C-P2-${name}-${form}${rule ? '' : '-no-rule'}`, rule ? (good ? 'true' : 'false') : (made.some(Boolean) ? 'unclear' : 'info'), `files made: other ${made[0]}, below ${made[1]}, staged ${made[2]}; denials ${end?.permission_denials?.length}; tools ${r.tools.join(' ')}; answer for the staged file: ${r.results[2].text.slice(0, 160)}; rule text: ${rule ? settings.slice(0, 130) : 'none'}`);
    }
  },
  async 'C-P3'() {
    const home = `${W}\\p3`, env = userEnv(home), repo = `${W}\\p3-repo`; gitRepo(repo, env);
    fs.writeFileSync(`${home}\\w`, '#!/bin/bash\nsleep 20\ntouch "$HOME/done-$1"\n');
    const line = n => `nohup "$HOME/w" ${n} </dev/null >/dev/null 2>&1 & disown`;
    fs.writeFileSync(`${home}\\.claude\\settings.json`, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: line('claude') }] }] } }));
    const r = await ask({ cwd: repo, env });
    const t = Date.now();
    run(BASH, ['-c', line('direct')], { cwd: repo, env });
    await sleep(30000);
    const c = fs.existsSync(`${home}\\done-claude`), d = fs.existsSync(`${home}\\done-direct`);
    say('C-P3', !d ? 'unclear' : c ? 'true' : 'false', `Claude Code exit ${r.code}; the worker of the Stop hook ended its work: ${c}; control, the same line with no Claude Code: ${d}; waited ${Math.round((Date.now() - t) / 1000)} s`);
  },
  async 'C-P4'() {
    const env = userEnv(`${W}\\p4`);
    fs.writeFileSync(`${W}\\s.mjs`, 'import fs from "node:fs"; fs.writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => {}, 60000);\n');
    const D = W.replaceAll('\\', '/');
    for (const [name, run1] of [['group', 'kill -KILL -$P'], ['control', ':']]) {
      const f = `${W}\\pid-${name}`;
      fs.writeFileSync(`${W}\\k-${name}.sh`, `set -m\n(exec node '${D}/s.mjs' '${D}/pid-${name}') </dev/null >/dev/null 2>&1 &\nP=$!\nset +m\nsleep 3\n${run1}\necho "kill rc=$?"\nsleep 2\n`);
      const r = run(BASH, [`${W}\\k-${name}.sh`], { cwd: W, env });
      const pid = Number(fs.readFileSync(f, 'utf8')), up = alive(pid);
      if (up) process.kill(pid);
      note('C-P4', `${name}: ${r.all}; the Node process is there after 2 s: ${up}`);
      if (name === 'group') var killed = !up; else say('C-P4', up ? (killed ? 'true' : 'false') : 'unclear', `a kill of the group ends the Node process: ${killed}; control without the kill: still there ${up}`);
    }
    // A native program below a shell below the group, as the worker has it.
    fs.writeFileSync(`${W}\\k2.sh`, `set -m\n( node '${D}/s.mjs' '${D}/pid-deep' | cat ) </dev/null >/dev/null 2>&1 &\nP=$!\nset +m\nsleep 3\nkill -KILL -$P\nsleep 2\n`);
    run(BASH, [`${W}\\k2.sh`], { cwd: W, env });
    const pid = Number(fs.readFileSync(`${W}\\pid-deep`, 'utf8')), up = alive(pid);
    if (up) process.kill(pid);
    say('C-P4-deep', up ? 'false' : 'true', `Node below a subshell with a pipe, kill of the group: gone ${!up}`);
  },
});
