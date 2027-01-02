// Case B1: the home folder of Git Bash is on another drive than the profile. Start from PowerShell, with no HOME.
import fs from 'node:fs';
import path from 'node:path';
import { BASH, all, ask, devflow, gitRepo, note, run, say, show, userEnv } from './lib.mjs';

const HOOK_FILE = 'C:/w3/hook-home.txt';
async function one(id, drive) {
  const profile = `C:\\w3\\${id}\\profile`;
  const env = userEnv(profile, drive ? { HOMEDRIVE: drive, HOMEPATH: '\\' } : {});
  const repo = `C:\\w3\\${id}\\repo`;
  gitRepo(repo, env);
  const init = devflow(['init', '--recommended'], { cwd: repo, env });
  show(id, 'init', init.all.slice(-1500));
  const at = d => fs.existsSync(path.join(d, '.devflow', 'scripts', 'resolve-root.cjs'));
  note(id, `HOME at start: ${env.HOME ?? '(not set)'}; HOMEDRIVE+HOMEPATH=${env.HOMEDRIVE}${env.HOMEPATH}; init exit=${init.code}; scripts in the profile: ${at(profile)}; on the home drive: ${drive ? at(`${drive}\\`) : 'same folder'}; init says Ready: ${/ready/i.test(init.all)}`);
  const line = 'echo "HOME=$HOME"; ls "$HOME/.devflow/scripts/resolve-root.cjs"; node "$HOME/.devflow/scripts/resolve-root.cjs"; echo "rc=$?"';
  const direct = run(BASH, ['-c', line], { cwd: repo, env });
  note(id, `Git Bash direct: ${direct.all}`);
  const file = path.join(profile, '.claude', 'settings.json');
  const set = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const ev of ['SessionStart', 'UserPromptSubmit']) ((set.hooks ??= {})[ev] ??= []).push({ hooks: [{ type: 'command', command: `echo "${ev} HOME=$HOME profile=$USERPROFILE" >> ${HOOK_FILE}` }] });
  fs.writeFileSync(file, JSON.stringify(set, null, 2));
  fs.rmSync(HOOK_FILE, { force: true });
  const r = await ask({ cwd: repo, env, calls: [['Bash', { command: line, description: 'x' }]], args: ['--allowedTools', 'Bash'] });
  const hook = fs.existsSync(HOOK_FILE) ? fs.readFileSync(HOOK_FILE, 'utf8') : '(the hook wrote no file)';
  note(id, `Claude Code exit=${r.code}; Bash tool: ${r.results[0].text}`);
  note(id, `hook: ${hook}`);
  const queue = path.join(repo, '.devflow', 'curation', '.pending-turns.jsonl');
  note(id, `hook events: ${r.hooks.length}; not 0: ${JSON.stringify(r.hooks.filter(h => h.exit_code !== undefined && h.exit_code !== 0)).slice(0, 400)}; row of capture-prompt: ${fs.existsSync(queue)}`);
  return { bash: r.results[0].text, hook, init: init.code, queue: fs.existsSync(queue) };
}
await all({
  async 'B1-home-drive'() {
    fs.mkdirSync('D:\\home', { recursive: true });
    const s = run('subst', ['H:', 'D:\\home']);
    note('B1', `subst exit=${s.code}; H:\\ exists: ${fs.existsSync('H:\\')}; HOME of this PowerShell step: ${process.env.HOME ?? '(not set)'}`);
    const normal = await one('B1-control', null);
    const drive = await one('B1-drive', 'H:');
    const gone = await one('B1-drive-not-there', 'Q:');
    const lost = t => /HOME=\/h\/?(\s|$)/im.test(t) && /rc=[1-9]/.test(t);
    const good = t => /rc=0/.test(t);
    say('B1', good(normal.bash) && lost(drive.bash) ? 'true' : good(normal.bash) && good(drive.bash) ? 'false' : 'unclear', `control finds the scripts: ${good(normal.bash)}, row: ${normal.queue}; home drive loses them: ${lost(drive.bash)}, row: ${drive.queue}; drive not there finds them: ${good(gone.bash)}, row: ${gone.queue}`);
  },
});
