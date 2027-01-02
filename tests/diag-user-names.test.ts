import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, it } from 'vitest';
import { managedCliArgs, ROOT, sandboxEnv } from './helpers.js';
import { HOOK_BASH } from './shell-hooks-helpers.js';

const out = join(process.cwd(), 'diag-out.txt');
const say = (text: string) => fs.appendFileSync(out, `ROW ${text}\n`);
const slashes = (text: string) => text.replaceAll('\\', '/');
const short = (text: string) => text.replace(/\s+/g, ' ').slice(0, 260);
/** Starts only: each script gets no argument, and the row says if node finds the file. */
const SCRIPTS = ['resolve-base.cjs', 'resolve-root.cjs', 'resolve-settings.cjs', 'verify-evidence.cjs', 'plan-files.cjs', 'release-trace.cjs', 'review-verdict.cjs', 'ci-wait.cjs', 'hooks/json-helper.cjs'];
let base = '';
beforeEach(() => { base = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'devflow-diag-'))); });
afterEach(() => { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

it.each(['First Last', "O'Brien"])('an installed devflow in the home folder %s', name => {
  const home = join(base, name);
  const repo = join(base, 'repo');
  fs.mkdirSync(join(home, '.claude'), { recursive: true });
  fs.mkdirSync(repo);
  const env: NodeJS.ProcessEnv = { ...sandboxEnv(home), HOME: slashes(home) };
  const start = join(base, 'start.sh');
  const bash = (command: string, runEnv: NodeJS.ProcessEnv, input = '') => {
    fs.writeFileSync(start, `${command}\n`);
    return spawnSync(HOOK_BASH, [start], { cwd: repo, env: runEnv, encoding: 'utf8', input, timeout: 60_000, killSignal: 'SIGKILL' });
  };
  bash('git init -q . && git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m init', env);
  const init = spawnSync(process.execPath, managedCliArgs([join(ROOT, 'dist', 'cli.js'), 'init', '--recommended', '--hud', '--ambient']), {
    cwd: repo, env: sandboxEnv(home), encoding: 'utf8', input: '', timeout: 120_000,
  });
  say(`[${name}] init exit=${init.status}`);
  const settings = JSON.parse(fs.readFileSync(join(home, '.claude', 'settings.json'), 'utf8')) as {
    hooks?: Record<string, { hooks: { command: string }[] }[]>; statusLine?: { command: string };
  };
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  const noJq = { ...env, [pathKey]: (env[pathKey] ?? '').split(delimiter).filter(dir => !['jq', 'jq.exe'].some(file => fs.existsSync(join(dir, file)))).join(delimiter) };
  for (const [tools, runEnv] of [['jq', env], ['no jq', noJq]] as const) {
    say(`[${name}] ${tools}: ${short(bash('command -v jq node git || true', runEnv).stdout)}`);
    const queue = join(repo, '.devflow', 'curation', '.pending-turns.jsonl');
    fs.rmSync(join(repo, '.devflow'), { recursive: true, force: true });
    for (const [event, groups] of Object.entries(settings.hooks ?? {})) for (const hook of groups.flatMap(group => group.hooks)) {
      const label = hook.command.split(' ').at(-1) ?? '';
      if (!/^(session-start-|capture-|preamble)/.test(label)) continue;
      const rows = () => (fs.existsSync(queue) ? fs.readFileSync(queue, 'utf8').split('\n').filter(Boolean).length : 0);
      const before = rows();
      const run = bash(hook.command, runEnv, JSON.stringify({
        session_id: 'test-session', hook_event_name: event, cwd: slashes(repo), source: 'startup', prompt: 'use the same format', last_assistant_message: 'done',
        tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which?' }] }, tool_response: { questions: [{ question: 'Which?' }], answers: { 'Which?': 'This' } },
      }));
      say(`[${name}] ${tools} hook ${event} ${label}: exit=${run.status} queue +${rows() - before} out=${short(run.stdout)} err=${short(run.stderr)}`);
    }
    if (settings.statusLine) {
      const line = bash(settings.statusLine.command, runEnv, JSON.stringify({ cwd: slashes(repo), workspace: { current_dir: slashes(repo) }, model: { display_name: 'Model' } }));
      say(`[${name}] ${tools} status line: exit=${line.status} out=${short(line.stdout)} err=${short(line.stderr)}`);
    }
  }
  for (const script of SCRIPTS) {
    const run = bash(`node ~/.devflow/scripts/${script}`, env);
    say(`[${name}] start ${script}: exit=${run.status} ${run.stderr.includes('Cannot find module') ? 'NOT FOUND' : 'found'}`);
  }
}, 600_000);
