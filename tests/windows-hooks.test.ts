import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, parse } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { managedCliArgs, requireBuiltCli, ROOT, sandboxEnv } from './helpers.js';

const WINDOWS = process.platform === 'win32';
const HOOKS = join(ROOT, 'src', 'assets', 'scripts', 'hooks');
const HOOK_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 3 * HOOK_TIMEOUT_MS;
const QUEUE = '.pending-turns.jsonl';

let base = '';
let home = '';

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'devflow-windows-hooks-')));
  home = join(base, 'home dir');
  const machine = join(home, '.devflow');
  mkdirSync(machine, { recursive: true });
  writeFileSync(join(machine, 'manifest.json'), JSON.stringify({ version: '2.0.0', features: { memory: true, curation: true } }));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function bash(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, input: string) {
  return spawnSync('bash', args, { cwd, env, input, encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, killSignal: 'SIGKILL' });
}

function runHook(name: 'capture-prompt' | 'ensure-proxy', cwd: string, fields: Record<string, string>, env = sandboxEnv(home)) {
  const script = join(HOOKS, name);
  const run = bash([WINDOWS ? script.replaceAll('\\', '/') : script], cwd, env, JSON.stringify({ ...fields, cwd }));
  expect(run.error).toBeUndefined();
  expect(run.status, run.stderr).toBe(0);
  return run;
}

function withoutJq(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const entries = (env.PATH ?? '').split(delimiter).map(entry => WINDOWS ? entry.replace(/^"|"$/g, '') : entry).filter(Boolean);
  const hasJq = (dir: string) => ['jq', 'jq.exe'].some(name => existsSync(join(dir, name)));
  const kept = entries.filter(dir => !hasJq(dir));
  const filtered = { ...env, PATH: kept.join(delimiter) };
  if (WINDOWS) return filtered;

  // Keep real shell tools that share a folder with jq, without putting that folder back on PATH.
  const removed = entries.filter(dir => !kept.includes(dir));
  const commands = ['cat', 'date', 'dirname', 'git', 'grep', 'mkdir', 'sed', 'stat', 'touch', 'tr', 'wc'];
  const bindings = commands.flatMap(name => {
    if (kept.some(dir => existsSync(join(dir, name)))) return [];
    const file = removed.map(dir => join(dir, name)).find(existsSync);
    return file === undefined ? [] : [`hash -p '${file.replaceAll("'", "'\\''")}' ${name}`];
  });
  if (bindings.length === 0) return filtered;
  const startup = join(base, 'bash-env');
  writeFileSync(startup, bindings.join('\n') + '\n');
  return { ...filtered, BASH_ENV: startup };
}

it.for(['normal environment', 'empty OSTYPE', 'no jq'] as const)(
  'stores the full prompt at the repository root with %s', (variant, { skip }) => {
    const repo = join(base, 'repo');
    const cwd = join(repo, 'sub', 'deep');
    const env = sandboxEnv(home, variant === 'empty OSTYPE' ? { OSTYPE: '' } : {});
    const hookEnv = variant === 'no jq' ? withoutJq(env) : env;
    if (variant === 'no jq') {
      const probe = bash([], base, hookEnv, 'command -v node >/dev/null || exit 1\nif command -v jq >/dev/null; then exit 2; fi\n');
      // The Windows job must run this case with Node on its own PATH entry.
      if (!WINDOWS && (probe.status === 1 || probe.error?.code === 'ENOENT')) {
        skip('Bash and Node must stay on PATH after jq is removed');
        return;
      }
      expect(probe.error).toBeUndefined();
      expect(probe.status, 'Bash must find Node but not jq').toBe(0);
    } else if (WINDOWS) {
      const probe = bash([], base, env, 'command -v jq\n');
      expect(probe.status, 'Bash must find jq').toBe(0);
    }
    mkdirSync(cwd, { recursive: true });
    const git = spawnSync('git', ['init', '-q', '.'], { cwd: repo, env, encoding: 'utf8', timeout: HOOK_TIMEOUT_MS });
    expect(git.status, git.stderr).toBe(0);
    const prefix = '/note café déjà vu 🚀\n';
    const prompt = prefix + 'x'.repeat(40_000 - [...prefix].length);

    runHook('capture-prompt', cwd, { prompt, session_id: 'session-1' }, hookEnv);

    const queue = join(repo, '.devflow', 'curation', QUEUE);
    const rows = readFileSync(queue, 'utf8').replace(/\r?\n$/, '').split(/\r?\n/);
    expect(rows).toHaveLength(1);
    const row: unknown = JSON.parse(rows[0]);
    expect(typeof row === 'object' && row !== null && 'content' in row && row.content === prompt,
      'The curation row must hold the full prompt').toBe(true);
    expect(existsSync(join(repo, '.devflow', 'memory', QUEUE))).toBe(!WINDOWS);
    expect(existsSync(join(cwd, '.devflow'))).toBe(false);
  }, TEST_TIMEOUT_MS,
);

it.runIf(WINDOWS)('writes the hook trace to the file named by debug status', () => {
  requireBuiltCli();
  const cwd = join(base, 'project dir');
  mkdirSync(cwd);
  const env = sandboxEnv(home, { DEVFLOW_HOOK_DEBUG: '1' });
  runHook('capture-prompt', cwd, { prompt: '' }, env);

  const status = spawnSync(process.execPath, managedCliArgs([join(ROOT, 'dist', 'cli.js'), 'debug', '--status']), {
    cwd, env, encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
  expect(status.status, status.stderr).toBe(0);
  const file = join(home, '.devflow', 'logs', cwd.replace(/[:\\/]/g, '-'), '.hook-debug.log');
  expect(status.stdout).toContain(`Log file: ${file}`);
  expect(readFileSync(file, 'utf8')).toContain('capture-prompt: EXIT: empty PROMPT');
}, TEST_TIMEOUT_MS);

it('exits within the hook time limit without a queue outside a repository', () => {
  const outside = join(base, 'outside');
  const cwd = join(outside, 'sub', 'deep');
  mkdirSync(cwd, { recursive: true });
  const env = sandboxEnv(home);
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, env, encoding: 'utf8', timeout: HOOK_TIMEOUT_MS });
  expect(git.status, 'The test folder must be outside a repository').toBe(128);

  runHook('capture-prompt', cwd, { prompt: 'hello', session_id: 'session-1' }, env);

  expect(readdirSync(outside, { recursive: true }).sort()).toEqual(['sub', join('sub', 'deep')]);
  if (WINDOWS) {
    const marker = join(HOOKS, 'git-marker').replaceAll('\\', '/');
    const trace = bash(['-xs', '--', marker, cwd], cwd, sandboxEnv(home, { _DF_WINDOWS: 'true' }),
      'source "$1" || exit 2\ndf_has_git_marker "$2"\n');
    expect(trace.status, trace.stderr).toBe(1);
    const drive = parse(cwd).root.replaceAll('\\', '/');
    const checks = trace.stderr.split(/\r?\n/).filter(line => line.includes(' -e ') && line.includes('/.git'));
    expect(checks.filter(line => line.includes(`${drive}.git`))).toHaveLength(1);
    expect(checks.at(-1)).toContain(`${drive}.git`);
  }
}, TEST_TIMEOUT_MS);

it.runIf(WINDOWS)('does not start the relay when proxy configuration is on', () => {
  const configPath = join(home, '.devflow', 'proxy.json');
  const binPath = join(base, 'relay.cjs');
  const marker = join(base, 'relay-called');
  writeFileSync(binPath, `
    require('node:fs').writeFileSync(${JSON.stringify(marker)}, '');
    if (process.argv[2] === '--version') console.log('0.14.0');
    else process.exitCode = 1;
  `);
  writeFileSync(configPath, JSON.stringify({ enabled: true, port: 0, binPath, configPath }));

  const run = runHook('ensure-proxy', base, { hook_event_name: 'SessionStart' });

  expect(run.stdout).toBe('');
  expect(existsSync(marker)).toBe(false);
}, TEST_TIMEOUT_MS);
