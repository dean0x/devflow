// Checks the state of the home folder between the steps of beta-check.yml. Only the check `own` writes files in `.claude`.
import { execSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const { EXPECTED, START, TAG } = process.env;
const claude = join(homedir(), '.claude');
const devflow = join(homedir(), '.devflow');
const snapshotFile = join(process.env.RUNNER_TEMP ?? tmpdir(), 'beta-check-snapshot.json');
// Claude Code on Windows starts hooks with Git Bash. A plain `bash` can be the one of WSL.
const bash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash';
const ownFiles = {
  'skills/devflow.notes/SKILL.md': '---\nname: notes\ndescription: my notes\n---\nmine\n',
  'commands/devflow/own.md': '---\ndescription: my command\n---\nmine\n',
  'agents/devflow/own.md': '---\nname: own\ndescription: my agent\n---\nmine\n',
};
const problems = [];
const check = (ok, text) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) problems.push(text);
};
const list = (...parts) => (existsSync(join(...parts)) ? readdirSync(join(...parts)).sort() : []);
const manifestVersion = () => {
  const file = join(devflow, 'manifest.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')).version : null;
};
const settings = () => {
  const file = join(claude, 'settings.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : {};
};
const ourCommands = () => {
  const { hooks = {}, statusLine } = settings();
  const all = Object.values(hooks).flatMap(groups => groups.flatMap(group => group.hooks.map(hook => hook.command ?? '')));
  return [...all, statusLine?.command ?? ''].filter(command => command.replaceAll('\\', '/').includes('/.devflow/'));
};
const snapshot = () => Object.fromEntries(
  readdirSync(claude, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name))
    .map(file => [relative(claude, file), createHash('sha256').update(readFileSync(file)).digest('hex')])
    .sort(([a], [b]) => (a < b ? -1 : 1)),
);

const checks = {
  own() {
    for (const [file, text] of Object.entries(ownFiles)) {
      mkdirSync(dirname(join(claude, file)), { recursive: true });
      writeFileSync(join(claude, file), text);
    }
    console.log(`ok   wrote ${Object.keys(ownFiles).length} files of the user`);
  },
  kept() {
    for (const [file, text] of Object.entries(ownFiles)) {
      check(existsSync(join(claude, file)) && readFileSync(join(claude, file), 'utf-8') === text, `${file} is kept with the same content`);
    }
  },
  tags() {
    const tags = JSON.parse(execSync('npm view devflow-kit dist-tags --json', { encoding: 'utf-8' }));
    check(tags[TAG] === EXPECTED, `npm tag ${TAG} is ${tags[TAG]}`);
  },
  version() {
    const version = execSync(`npx -y devflow-kit@${TAG} --version`, { encoding: 'utf-8' }).trim();
    check(version === EXPECTED, `devflow-kit@${TAG} prints ${version}`);
  },
  stopped(outcome) {
    check(outcome === 'failure', `the old install ended with: ${outcome}`);
    check(list(claude, 'commands', 'devflow').length > 0, 'the old install left commands');
    check(!list(claude, 'skills').some(name => name.startsWith('devflow')), 'the old install left no skills');
    check(manifestVersion() === null, 'the old install left no manifest');
  },
  installed() {
    check(homedir().includes(' ') === (START === 'spaced'), `the home folder is ${homedir()}`);
    check(manifestVersion() === EXPECTED, `the manifest records ${manifestVersion()}`);
    check(existsSync(join(claude, 'skills', 'devflow.git', 'SKILL.md')), 'the git skill is there');
    check(list(claude, 'commands', 'devflow').includes('implement.md'), 'the implement command is there');
    check(list(claude, 'agents', 'devflow').includes('git.md'), 'the git agent is there');
    check(ourCommands().length > 1, `settings.json starts ${ourCommands().length} devflow commands`);
    writeFileSync(snapshotFile, JSON.stringify(snapshot()));
  },
  same() {
    const before = JSON.parse(readFileSync(snapshotFile, 'utf-8'));
    const after = snapshot();
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(file => before[file] !== after[file]);
    check(Object.keys(after).length > 0, `${Object.keys(after).length} files in .claude`);
    check(changed.length === 0, `changed files: ${changed.slice(0, 20).join(', ') || 'none'}`);
    check(manifestVersion() === EXPECTED, `the manifest records ${manifestVersion()}`);
  },
  status() {
    const command = settings().statusLine?.command ?? '';
    check(command.replaceAll('\\', '/').includes('/.devflow/'), 'settings.json has the devflow status line');
    const input = JSON.stringify({
      hook_event_name: 'Status', session_id: 'beta-check', transcript_path: join(tmpdir(), 'none.jsonl'), cwd: process.cwd(),
      model: { id: 'claude-opus-5-6', display_name: 'Opus' },
      workspace: { current_dir: process.cwd(), project_dir: process.cwd() },
      context_window: { context_window_size: 200_000, used_percentage: 10 },
    });
    const run = spawnSync(bash, ['-c', command], { encoding: 'utf-8', input, timeout: 60_000, killSignal: 'SIGKILL' });
    check(run.status === 0 && run.stderr === '' && run.stdout.includes('Opus'), `the status line starts (exit ${run.status})`);
    console.log(run.error ?? '', run.stdout?.slice(0, 1000), run.stderr?.slice(0, 1000));
  },
  hooks() {
    const hooks = Object.entries(settings().hooks ?? {}).flatMap(([event, groups]) =>
      groups.flatMap(group => group.hooks.map(hook => ({ event, command: hook.command ?? '' }))))
      .filter(({ command }) => command.replaceAll('\\', '/').includes('/.devflow/'));
    check(hooks.length > 0, `${hooks.length} devflow hooks to start`);
    for (const { event, command } of hooks) {
      const input = JSON.stringify({
        session_id: 'beta-check', hook_event_name: event, cwd: process.cwd(), source: 'startup', prompt: 'hello',
        transcript_path: join(tmpdir(), 'none.jsonl'),
      });
      const run = spawnSync(bash, ['-c', command], { encoding: 'utf-8', input, timeout: 60_000, killSignal: 'SIGKILL' });
      const ok = run.status === 0 && run.stderr === '' && !run.stdout.includes('is paused for this project');
      check(ok, `${event}: ${command.split(/[\\/]/).at(-1)} (exit ${run.status})`);
      if (!ok) console.log(run.error ?? '', run.stderr?.slice(0, 1000), run.stdout?.slice(0, 1000));
    }
  },
  removed() {
    const own = Object.keys(ownFiles).filter(file => existsSync(join(claude, file)));
    const left = ['skills', 'commands', 'agents', 'rules'].flatMap(kind =>
      list(claude, kind).filter(name => name.startsWith('devflow')).flatMap(name => {
        const folder = `${kind}/${name}`;
        const files = readdirSync(join(claude, folder), { recursive: true, withFileTypes: true })
          .filter(entry => !entry.isDirectory())
          .map(entry => relative(claude, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
        return files.length === 0 ? [folder] : files.filter(file => !own.includes(file));
      }));
    check(left.length === 0, `left in .claude: ${left.join(', ') || 'none'}`);
    check(ourCommands().length === 0, `settings.json starts ${ourCommands().length} devflow commands`);
    check(!existsSync(join(devflow, 'scripts')), 'the scripts folder is gone');
    check(manifestVersion() === null, 'the manifest is gone');
  },
};

const [name, ...args] = process.argv.slice(2);
if (!Object.hasOwn(checks, name ?? '')) throw new Error(`unknown check: ${name}`);
checks[name](...args);
if (problems.length > 0) process.exitCode = 1;
