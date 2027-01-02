// Cases W10, B5 (an old jq) and the rest of B1 (what the hooks leave in the repository).
import fs from 'node:fs';
import path from 'node:path';
import { BASH, all, ask, devflow, filesBelow, gitRepo, hook, linesOf, note, pathKey, run, say, settingsOf, userEnv } from './lib.mjs';

await all({
  async W10() {
    const env = userEnv('C:\\w3\\w10');
    const ps = run('pwsh', ['-NoProfile', '-Command', 'node -p process.env.HOME'], { env }).out.trim();
    const cmd = run('cmd', ['/c', 'node -p process.env.HOME'], { env }).out.trim();
    const gb = run(BASH, ['-c', 'node -p process.env.HOME'], { env }).out.trim();
    say('W10', ps === 'undefined' && cmd === 'undefined' && gb === 'C:\\w3\\w10' ? 'true' : 'false', `PowerShell: ${ps}; cmd: ${cmd}; Git Bash: ${gb}`);
  },
  async B5() {
    const got = {};
    for (const [name, dir] of [['control', null], ['1.6', 'C:\\w3\\jq16']]) {
      const home = `C:\\w3\\jq-${name}\\home`, repo = `C:\\w3\\jq-${name}\\repo`, env = userEnv(home);
      if (dir) env[pathKey(env)] = `${dir};${env[pathKey(env)]}`;
      gitRepo(repo, env);
      const init = devflow(['init', '--recommended', '--curation'], { cwd: repo, env });
      const jq = run(BASH, ['-c', "jq --version; printf '{}' | jq -b .; echo rc=$?"], { cwd: repo, env });
      const line = linesOf(settingsOf(home)).find(([, l]) => l.includes('capture-prompt'))[1];
      const h = hook(line, 'UserPromptSubmit', repo, env);
      const row = fs.existsSync(path.join(repo, '.devflow', 'curation', '.pending-turns.jsonl'));
      got[name] = { rc: /rc=(\d+)/.exec(jq.out)?.[1], row, init: init.code, jqWord: /jq[^\n]{0,80}/i.exec(init.all)?.[0] ?? 'no' };
      note('B5', `${name}: ${jq.all}; init exit=${init.code}, names jq: ${got[name].jqWord}; capture-prompt exit=${h.code} output=${h.all.slice(0, 200)}; row in the queue: ${row}`);
    }
    say('B5', !got.control.row ? 'unclear' : !got['1.6'].row && got['1.6'].rc !== '0' ? 'true' : 'false', `control: jq -b exit ${got.control.rc}, row ${got.control.row}; jq 1.6: exit ${got['1.6'].rc}, row ${got['1.6'].row}, init names jq: ${got['1.6'].jqWord}`);
  },
  async 'B1-left'() {
    fs.mkdirSync('D:\\home', { recursive: true }); run('subst', ['H:', 'D:\\home']); note('B1-left', `H: is there: ${fs.existsSync('H:\\')}`);
    for (const [name, drive] of [['control', null], ['drive', 'H:']]) {
      const home = `C:\\w3\\left-${name}\\home`, repo = `C:\\w3\\left-${name}\\repo`, env = userEnv(home, drive ? { HOMEDRIVE: drive, HOMEPATH: '\\' } : {});
      gitRepo(repo, env);
      devflow(['init', '--recommended'], { cwd: repo, env });
      const m = JSON.parse(fs.readFileSync(path.join(home, '.devflow', 'manifest.json'), 'utf8'));
      await ask({ cwd: repo, env, prompt: 'first prompt' });
      const st = run('git', ['status', '--short'], { cwd: repo, env });
      const sizes = filesBelow(path.join(repo, '.devflow')).map(f => `${f}(${fs.statSync(path.join(repo, '.devflow', f)).size})`);
      note('B1-left', `${name}: features in the manifest ${JSON.stringify(m.features).slice(0, 260)}; files in repo/.devflow: ${sizes.join(', ') || 'none'}; git status: ${st.out || 'clean'}; files in H:\\.devflow: ${drive ? filesBelow('H:\\.devflow').join(', ') || 'none' : '-'}`);
    }
  },
});
