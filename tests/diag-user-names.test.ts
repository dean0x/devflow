import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, it } from 'vitest';
import { sandboxEnv } from './helpers.js';
import { HOOKS_DIR, HOOK_BASH, seedSetupAgent } from './shell-hooks-helpers.js';

const NAMES = ['plain', 'First Last', "O'Brien", 'x; y', 'x;y', 'a`b', 'José', 'Smith & Sons', 'A (B)', 'a[b]', 'a,b', 'a=b', '#a', 'a~b', 'a@b', 'a!b', 'a%b', 'a$b', 'a{b}', 'a^b'];
const HOOK_NAMES = ['First Last', "O'Brien", 'x; y', 'a`b', 'José', 'a[b]', 'Smith & Sons'];
const out = join(process.cwd(), 'diag-out.txt');
const say = (text: string) => fs.appendFileSync(out, `DIAG ${new Date().toISOString().slice(14, 19)} ${text}\n`);
let base = '';
beforeEach(() => { base = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'devflow-diag-'))); });
afterEach(() => { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

const slashes = (text: string) => text.replaceAll('\\', '/');
const shellText = (text: string) => `"${text.replace(/[\\"$`]/g, '\\$&')}"`;

it('how node receives a script path', () => {
  say(`bash ${HOOK_BASH} ${spawnSync(HOOK_BASH, ['-c', 'uname -r; type -P jq node'], { encoding: 'utf8', input: '', timeout: 20_000 }).stdout.trim().replaceAll('\n', ' | ')}`);
  const plain = join(base, 'show.sh');
  fs.writeFileSync(plain, [
    'cd "$1" || exit 9',
    'run() { local label="$1"; shift; out=$("$@" 2>&1); printf "%s=%s " "$label" "$(case "$out" in OK*) echo "$out" ;; *) echo FAIL ;; esac)"; }',
    'P="$(pwd)"; W="$(pwd -W)"',
    'run posix node "$P/show.cjs" "$P"',
    'run mixed node "$W/show.cjs" "$W"',
    'run dots node "$W/sub/../show.cjs" "$W"',
    'run home node "$HOME/show.cjs" "$HOME"',
    'run tilde node ~/show.cjs ~',
    'run cygpath node "$(cygpath -m ~)/show.cjs" "$(cygpath -m ~)"',
    'echo',
  ].join('\n'));
  say('ready');
  for (const name of NAMES) {
    const dir = join(base, name);
    fs.mkdirSync(join(dir, 'sub'), { recursive: true });
    fs.writeFileSync(join(dir, 'show.cjs'), "console.log('OK' + (require('fs').existsSync(process.argv[2]) ? '+arg' : '-arg:' + process.argv[2]))");
    const wrapper = join(base, 'start.sh');
    fs.writeFileSync(wrapper, `bash ${shellText(slashes(plain))} ${shellText(slashes(dir))}\n`);
    const env = { ...sandboxEnv(dir), HOME: slashes(dir) };
    const run = spawnSync(HOOK_BASH, [wrapper], { cwd: base, env, encoding: 'utf8', input: '', timeout: 20_000, killSignal: 'SIGKILL' });
    say(`arg [${name}] ${run.status} ${run.stdout.trim()} ${run.stderr.trim()}`);
  }
}, 300_000);

it('where the session-start hook loses its text', () => {
  const realNode = slashes(process.execPath);
  const bin = join(base, 'bin');
  fs.mkdirSync(bin);
  const trace = slashes(join(base, 'trace.txt'));
  fs.writeFileSync(join(bin, 'node'), [
    '#!/bin/bash',
    'err=$(mktemp)',
    `"${realNode}" "$@" 2>"$err"; rc=$?`,
    `{ printf 'exit=%s args=' "$rc"; printf '<%s> ' "$@" | tr '\\n' ' ' | cut -c1-260; echo; grep -m2 -E 'Error' "$err"; } >> "${trace}"`,
    'cat "$err" >&2; rm -f "$err"; exit $rc', '',
  ].join('\n'), { mode: 0o755 });
  for (const name of HOOK_NAMES) for (const form of ['argument', 'file', 'project']) {
    const top = join(base, form, name);
    const dir = form === 'project' ? join(base, 'homes', String(HOOK_NAMES.indexOf(name))) : top;
    const scripts = join(dir, '.devflow', 'scripts');
    fs.mkdirSync(join(dir, '.devflow'), { recursive: true });
    fs.cpSync(dirname(HOOKS_DIR), scripts, { recursive: true });
    fs.writeFileSync(join(dir, '.devflow', 'manifest.json'), JSON.stringify({ features: { curation: true, learning: true, memory: false } }));
    fs.writeFileSync(join(dir, '.devflow', '.tracker.enabled'), 'jira\n');
    seedSetupAgent(join(dir, '.claude'));
    const env: NodeJS.ProcessEnv = { ...sandboxEnv(dir, { LC_ALL: 'C' }), HOME: slashes(dir) };
    const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
    env[pathKey] = `${bin};${env[pathKey] ?? ''}`;
    const root = join(top, 'repo');
    fs.mkdirSync(join(root, 'sub'), { recursive: true });
    spawnSync('git', ['init', '-q'], { cwd: root, env, input: '', timeout: 20_000 });
    fs.mkdirSync(join(root, '.devflow', 'curation'), { recursive: true });
    fs.writeFileSync(join(root, '.devflow', 'curation', '.pending-turns.jsonl'), '{"role":"user","content":"x","ts":1}\n');
    fs.writeFileSync(join(base, 'trace.txt'), '');
    const script = join(scripts, 'hooks', 'session-start-context');
    const start = join(base, 'start.sh');
    fs.writeFileSync(start, `bash ${shellText(slashes(script))}\n`);
    const cwd = `${slashes(root)}/sub`;
    const run = spawnSync(HOOK_BASH, [form === 'argument' ? script : start], {
      cwd, env, encoding: 'utf8', input: JSON.stringify({ cwd, source: 'startup', session_id: 'test-session' }), timeout: 30_000, killSignal: 'SIGKILL',
    });
    say(`hook [${name}] form=${form} exit=${run.status} headings=${[...run.stdout.matchAll(/--- [A-Z ]+ ---/g)].map(match => match[0]).join(',')} message=${/"systemMessage": *"[^"]{0,160}/.exec(run.stdout)?.[0] ?? 'none'} stderr=${run.stderr.trim().slice(0, 160)}`);
    for (const line of fs.readFileSync(join(base, 'trace.txt'), 'utf8').split('\n').filter(Boolean)) say(`   ${line}`);
  }
}, 600_000);
