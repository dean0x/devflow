// Cases B-P1 and C-P8. This file runs as a user with no administrator right (see user.ps1), and as the runner for the control.
import fs from 'node:fs';
import os from 'node:os';
import { devflow, gitRepo, hook, linesOf, note, run, say, settingsOf } from './lib.mjs';
const id = process.argv[2], home = os.homedir(), env = { ...process.env, USERPROFILE: home, HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2) };
delete env.HOME; fs.mkdirSync(`${home}\\.claude`, { recursive: true });
for (const k of Object.keys(env)) if (/^(CI$|GITHUB_|RUNNER_|ACTIONS_)/.test(k)) delete env[k];
try {
  const g = run('whoami', ['/groups'], { env }).out;
  const admin = /S-1-5-32-544/.test(g), high = /S-1-16-12288/.test(g);
  const repo = `${home}\\w3-repo`; gitRepo(repo, env);
  const a = devflow(['init', '--recommended', '--curation'], { cwd: repo, env });
  const lines = a.code === 0 ? linesOf(settingsOf(home)) : [], res = lines.map(([e, l]) => `${e}:${hook(l, e, repo, env).code}`);
  const b = devflow(['init', '--recommended', '--curation'], { cwd: repo, env });
  const u = devflow(['uninstall', '--yes'], { cwd: repo, env });
  const row = fs.existsSync(`${repo}\\.devflow\\curation\\.pending-turns.jsonl`);
  say(`B-P1-${id}`, a.code === 0 && u.code === 0 && res.every(r => r.endsWith(':0')) ? 'true' : 'false', `all works: administrators in the groups ${admin}, high level ${high}; init ${a.code}, second init ${b.code}, hooks ${res.join(' ')}, row ${row}, uninstall ${u.code}; ${a.code ? a.all.slice(-300) : ''}${u.code ? u.all.slice(-300) : ''}`);
  const d = 'C:\\Program Files\\ClaudeCode'; let r;
  try { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}\\x.json`, '{}'); r = 'written'; fs.rmSync(`${d}\\x.json`); } catch (e) { r = `${e.code} ${e.syscall}`; }
  say(`C-P8-${id}`, r.startsWith('EPERM') || r.startsWith('EACCES') ? 'true' : 'false', `write below C:\\Program Files\\ClaudeCode: ${r}`);
} catch (e) { say(`B-P1-${id}`, 'unclear', e.stack); }
