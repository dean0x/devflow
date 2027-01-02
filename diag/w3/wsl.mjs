// Cases B-P5, B12 and B13 after wsl.ps1.
import fs from 'node:fs';
import { GIT, all, ask, devflow, gitRepo, hookInput, linesOf, note, pathKey, run, say, settingsOf, userEnv } from './lib.mjs';
const W = 'C:\\w3\\wsl', home = `${W}\\home`, repo = `${W}\\repo`, env = userEnv(home, { WSL_UTF8: '1' });
gitRepo(repo, env); devflow(['init', '--recommended', '--curation'], { cwd: repo, env });
const line = linesOf(settingsOf(home)).find(([, l]) => l.includes('capture-prompt'))[1];
const wsl = (script, timeout = 300000) => run('C:\\Windows\\System32\\wsl.exe', ['-d', 'Ubuntu-24.04', '-u', 'root', '--', 'bash', '-lc', script], { env, timeout });
const up = wsl('uname -r');
await all({
  async 'B-P5'() {
    const f = /"([^"]+)"/.exec(line)[1];
    const r = run('C:\\Windows\\System32\\bash.exe', [f, 'capture-prompt'], { cwd: repo, env, input: hookInput('UserPromptSubmit', repo) });
    say('B-P5', up.code !== 0 ? 'unclear' : r.code === 127 ? 'true' : 'false', `a distribution is there: ${up.code === 0} ${up.out.trim()}; WSL bash with the C:/ path: exit ${r.code} ${r.all.slice(0, 250)}`);
  },
  async B12() {
    const got = {};
    for (const [name, b] of [['bin', `${GIT}\\bin\\bash.exe`], ['usr-bin', `${GIT}\\usr\\bin\\bash.exe`]]) {
      const e = { ...env, CLAUDE_CODE_GIT_BASH_PATH: b }; const k = pathKey(e); e[k] = e[k].split(';').filter(p => !/\\Git\\(usr\\)?bin|\\Git\\(mingw64|ucrt64)/i.test(p)).join(';');
      const q = `${repo}\\.devflow\\curation\\.pending-turns.jsonl`; fs.rmSync(q, { force: true });
      const s = settingsOf(home), keep = JSON.stringify(s, null, 2); s.hooks.UserPromptSubmit.push({ hooks: [{ type: 'command', command: `echo "$(type -p bash)" > ${W.replaceAll('\\', '/')}/which-${name}.txt` }] });
      fs.writeFileSync(`${home}\\.claude\\settings.json`, JSON.stringify(s, null, 2));
      const r = await ask({ cwd: repo, env: e, calls: [['Bash', { command: 'type -p bash', description: 'x' }]], args: ['--allowedTools', 'Bash'] });
      fs.writeFileSync(`${home}\\.claude\\settings.json`, keep);
      const w = `${W}\\which-${name}.txt`, hooks = r.hooks.filter(h => h.subtype === 'hook_response');
      got[name] = { which: fs.existsSync(w) ? fs.readFileSync(w, 'utf8').trim() : '(no file)', row: fs.existsSync(q), exits: hooks.map(h => h.exit_code).join(' '), tool: r.results[0].text.slice(0, 100), err: hooks.find(h => h.exit_code)?.stderr?.slice(0, 160) };
    }
    say('B12', !got.bin.row ? 'unclear' : !got['usr-bin'].row ? 'true' : 'false', `with Git\\usr\\bin\\bash.exe: ${JSON.stringify(got['usr-bin'])}; control, Git\\bin\\bash.exe: ${JSON.stringify(got.bin)}`);
  },
  async B13() {
    if (up.code !== 0) { say('B13', 'unclear', 'no distribution'); return; }
    const p = process.env.W3_PRODUCT.replace(/^([A-Z]):/i, (_, l) => `/mnt/${l.toLowerCase()}`).replaceAll('\\', '/');
    const n = wsl('apt-get update -qq >/dev/null 2>&1; apt-get install -y -qq xz-utils curl git jq >/dev/null 2>&1; curl -fsSL https://nodejs.org/dist/v22.12.0/node-v22.12.0-linux-x64.tar.xz | tar -xJ -C /usr/local --strip-components=1; node --version; git --version');
    const before = fs.readdirSync(`${home}\\.claude\\skills`).length;
    const r = wsl(`cd /mnt/c/w3/wsl/repo && CLAUDE_CONFIG_DIR=/mnt/c/w3/wsl/home/.claude node ${p}/dist/cli.js init --recommended; echo rc=$?`);
    const names = fs.readdirSync(`${home}\\.claude\\skills`), lines = linesOf(settingsOf(home)).map(([, l]) => l);
    const u = lines.filter(l => !/C:\//.test(l)), c = lines.filter(l => /C:\//.test(l));
    say('B13', /rc=0/.test(r.out) ? (names.length > before || u.length > 0 ? 'true' : 'false') : 'unclear', `node in WSL ${n.out.trim()}; init in WSL: ${r.all.slice(-200)}; skill folders ${before}, then ${names.length} (${names.slice(0, 2).join(' ')} … ${names.at(-1)}); hook lines with C:/ ${c.length}, others ${u.length}: ${u[0] ?? ''}`);
    const again = devflow(['init', '--recommended'], { cwd: repo, env }); const l2 = linesOf(settingsOf(home)).map(([, l]) => l);
    note('B13', `init on Windows after that: exit ${again.code}; lines with C:/ ${l2.filter(l => /C:\//.test(l)).length}, others ${l2.filter(l => !/C:\//.test(l)).length}; skill folders ${fs.readdirSync(`${home}\\.claude\\skills`).length}`);
  },
});
