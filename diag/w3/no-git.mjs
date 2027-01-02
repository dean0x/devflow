// Case B2: no Git for Windows. usage: node no-git.mjs <control|none|path|env> with Git in its normal folder or in C:\GitX.
import fs from 'node:fs';
import path from 'node:path';
import { GIT, ask, devflow, gitRepo, note, pathKey, run, say, show, userEnv } from './lib.mjs';

const mode = process.argv[2];
const id = `B2-${mode}`;
const OTHER = 'C:\\GitX';
const home = `C:\\w3\\${id}\\profile`, repo = `C:\\w3\\${id}\\repo`;
const env = userEnv(home);
const K = pathKey(env);
env[K] = env[K].split(';').filter(p => mode === 'control' || !/\\Git\\/i.test(`${p}\\`)).join(';');
if (mode === 'path') env[K] = `${OTHER}\\cmd;${env[K]}`;
if (mode === 'env') env.CLAUDE_CODE_GIT_BASH_PATH = `${OTHER}\\bin\\bash.exe`;
try {
  fs.mkdirSync(repo, { recursive: true });
  gitRepo(repo, env, mode === 'control' ? 'git' : `${OTHER}\\cmd\\git.exe`);
  // --- simple checks that init could make
  const where = name => run('C:\\Windows\\System32\\where.exe', [name], { cwd: repo, env });
  const bash = where('bash'), git = where('git');
  const gits = git.out.split(/\r?\n/).filter(Boolean);
  const beside = gits.map(g => path.join(path.dirname(g), '..', 'bin', 'bash.exe')).filter(b => fs.existsSync(b));
  note(id, `checks: CLAUDE_CODE_GIT_BASH_PATH=${env.CLAUDE_CODE_GIT_BASH_PATH ?? '(not set)'}; normal folder has bash.exe: ${fs.existsSync(`${GIT}\\bin\\bash.exe`)}; git on PATH: ${gits.join(', ') || 'none'}; bash beside git: ${beside.join(', ') || 'none'}; where bash (exit ${bash.code}): ${bash.out || 'none'}`);
  note(id, `System32 bash.exe exists: ${fs.existsSync('C:\\Windows\\System32\\bash.exe')}; WindowsApps entry on PATH: ${/WindowsApps/i.test(env[K])}`);
  const plain = run('bash', ['-c', 'uname -a; echo "HOME=$HOME"'], { cwd: repo, env, timeout: 60000 });
  note(id, `plain bash: exit=${plain.code} ${plain.err} ${plain.all.replaceAll('\0', '').slice(0, 300)}`);
  // --- init
  const init = devflow(['init', '--recommended'], { cwd: repo, env });
  show(id, 'init', init.all.slice(-2200));
  const named = /git bash|git for windows|bash/i.exec(init.all);
  note(id, `init exit=${init.code}; says Ready: ${/ready/i.test(init.all)}; names bash or Git for Windows: ${named ? init.all.slice(Math.max(0, named.index - 80), named.index + 80) : 'no'}`);
  // --- Claude Code
  const dbg = `C:\\w3\\${id}\\debug.txt`;
  const r = await ask({ cwd: repo, env, calls: [['Bash', { command: 'uname -s; echo "HOME=$HOME"', description: 'x' }], ['PowerShell', { command: '$PSVersionTable.PSVersion.ToString(); "HOME=$env:HOME"', description: 'x' }]], args: ['--allowedTools', 'Bash PowerShell', '--debug-file', dbg] });
  note(id, `Claude Code exit=${r.code}; requests=${r.requests}; stderr: ${r.err.slice(0, 400)}`);
  note(id, `tools: ${r.tools.join(' ')}`);
  note(id, `Bash tool: ${r.results[0].text.slice(0, 300)}`);
  note(id, `PowerShell tool: ${r.results[1].text.slice(0, 300)}`);
  const done = r.hooks.filter(h => h.subtype === 'hook_response');
  for (const h of done) note(id, `hook ${h.hook_event ?? h.hook_name}: exit=${h.exit_code} outcome=${h.outcome} stderr=${String(h.stderr ?? '').replaceAll('\0', '').slice(0, 250)} stdout=${String(h.stdout ?? '').replaceAll('\0', '').slice(0, 120)}`);
  if (fs.existsSync(dbg)) show(id, 'debug lines on shells', fs.readFileSync(dbg, 'utf8').split('\n').filter(l => /git.?bash|bash\.exe|powershell|hook.*(error|fail|not)/i.test(l)).slice(0, 14).map(l => l.slice(0, 260)).join('\n'));
  const row = fs.existsSync(path.join(repo, '.devflow', 'curation', '.pending-turns.jsonl'));
  const bashTool = r.tools.includes('Bash'), hooksGood = done.length > 0 && done.every(h => h.exit_code === 0);
  const fact = `Bash in the tool list: ${bashTool}; PowerShell in the list: ${r.tools.includes('PowerShell')}; hooks that end with 0: ${done.filter(h => h.exit_code === 0).length} of ${done.length}; row of capture-prompt: ${row}; init exit ${init.code}, says Ready: ${/ready/i.test(init.all)}, names bash: ${!!named}`;
  if (mode === 'control') say(id, bashTool && hooksGood && row ? 'true' : 'unclear', `control works: ${fact}`);
  else if (mode === 'none') say(id, !bashTool && !row && init.code === 0 ? 'true' : bashTool && row ? 'false' : 'unclear', fact);
  else say(id, bashTool && row ? 'true' : 'false', `Git in another folder works: ${fact}`);
} catch (e) { say(id, 'unclear', `the script stopped: ${e.stack}`); }
