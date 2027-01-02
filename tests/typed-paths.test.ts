import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, sandboxEnv } from './helpers.js';

const SUBPROCESS_TIMEOUT_MS = 10_000;
const WINDOWS = process.platform === 'win32';
const HOST = 'devflow-path-probe.invalid';
const SCRIPT_DIR = join(ROOT, 'src/assets/scripts');
const NETWORK_PATHS = [
  String.raw`\\${HOST}\share\x`,
  `//${HOST}/share/x`,
  String.raw`\/${HOST}/share/x`,
  '/\\' + HOST + String.raw`\share\x`,
  String.raw`\\?\UNC` + '\\' + HOST + String.raw`\share\x`,
];
const SHA = 'a'.repeat(40);
const TYPED = '<path>';
const FILE = '<file>';
const HOME = '<home>';
const MACHINE = '<machine>';
const REPO = '<repo>';
const KEY = '<key>';
const OUT = '<out>';
const STAMP = '<stamp>';

const settings = 'resolve-settings.cjs';
const root = 'resolve-root.cjs';
const policy = 'resolve-evidence-policy.cjs';
const plan = 'plan-files.cjs';
const evidence = 'verify-evidence.cjs';
const scrub = 'redact-secrets.cjs';
const release = 'release-trace.cjs';
const render = 'hooks/lib/render-decisions.cjs';
const audit = 'claude-md-audit.cjs';
const archive = 'archive-start.cjs';

const EMPTY = /^$/;
const SETTINGS_FALLBACK = /^TRACKER=github TRACKER_SOURCE=default TRACKER_WARN=invalid SITE=none KEY=none REVIEW_PUBLICATION=off COMPLIANCE=generic MEMORY=off CURATION=off KNOWLEDGE=off GATE_LEVEL=full\n$/;
const POLICY_FALLBACK = /^EVIDENCE_POLICY=required SOURCE=error REF=none ISSUE_REQUIRED=true APPLY_CONVENTIONS=true REQUIRE_NON_AUTHOR_APPROVAL=true\n$/;
const refusal: Record<string, readonly [number, RegExp, RegExp]> = {
  [settings]: [1, SETTINGS_FALLBACK, /^resolve-settings: unrecognised argument .*\nUsage: node resolve-settings\.cjs/],
  [root]: [1, EMPTY, /^resolve-root: unrecognised argument .*\nUsage: node resolve-root\.cjs/],
  [policy]: [1, POLICY_FALLBACK, /^resolve-evidence-policy: unrecognised argument .*\nUsage: node resolve-evidence-policy\.cjs/],
  [plan]: [1, EMPTY, /^plan-files: usage: node plan-files\.cjs/],
  [evidence]: [1, EMPTY, /^Usage: node verify-evidence\.cjs/],
  [`${evidence} claim`]: [1, EMPTY, /^verify-evidence: claim: the flags are absent, repeated or bad\nUsage: node verify-evidence\.cjs/],
  [`${evidence} publish`]: [2, /^TRACEABILITY: DEGRADED \(evidence unavailable\)\n$/, /^Usage: node verify-evidence\.cjs/],
  [scrub]: [1, EMPTY, /^Usage: node redact-secrets\.cjs/],
  [release]: [1, EMPTY, /^Usage: node release-trace\.cjs/],
  [render]: [1, EMPTY, /^(?:Usage \(run from the project root|render-decisions: invalid worktree path)/],
  [audit]: [2, EMPTY, EMPTY],
  [archive]: [0, EMPTY, EMPTY],
};

const pathOptions = [
  [settings, 'dir', [TYPED]],
  [root, 'dir', [TYPED]],
  [policy, 'dir', [TYPED]],
  [plan, 'check', ['check', TYPED]],
  [plan, 'forecast', ['forecast', TYPED]],
  [plan, 'hash', ['hash', TYPED]],
  [plan, 'collect', ['collect', TYPED, 'security=@written']],
  [plan, 'locate', ['locate', SHA, 'file:1', `${TYPED}:1-2`]],
  [evidence, 'check file first', ['check', 'tp', TYPED, '--section']],
  [evidence, 'check file last', ['check', 'tp', '--section', TYPED]],
  [evidence, 'render --plan', ['render', '--plan', TYPED]],
  [evidence, 'seed --evidence', ['seed', '--evidence', TYPED, '--no-plan']],
  [evidence, 'seed --plan', ['seed', '--evidence', OUT, '--plan', TYPED]],
  [evidence, 'seed --tp-file', ['seed', '--evidence', OUT, '--tp-file', TYPED]],
  [evidence, 'seed --exceptions', ['seed', '--evidence', OUT, '--no-plan', '--exceptions', TYPED]],
  ...['--evidence', '--state', '--block-out', '--comment-out', '--stale-out'].map(
    flag => [evidence, `verify ${flag}`, ['verify', '--pr', '1', flag, TYPED]] as const),
  [evidence, 'splice --state', ['splice', '--pr', '1', '--state', TYPED, '--block', FILE, '--out', OUT]],
  [evidence, 'splice --block', ['splice', '--pr', '1', '--state', HOME, '--block', TYPED, '--out', OUT]],
  [evidence, 'splice --out', ['splice', '--pr', '1', '--state', HOME, '--block', FILE, '--out', TYPED]],
  [evidence, 'readback --expect', ['readback', '--pr', '1', '--expect', TYPED]],
  [evidence, 'publish --evidence', ['publish', '--pr', '1', '--evidence', TYPED]],
  [evidence, 'readiness --evidence', ['readiness', '--pr', '1', '--evidence', TYPED, '--out', OUT]],
  [evidence, 'readiness --out', ['readiness', '--pr', '1', '--evidence', FILE, '--out', TYPED]],
  [evidence, 'claim --evidence', ['claim', '--evidence', TYPED, '--head', SHA, 'gate']],
  [evidence, 'claim --plan', ['claim', '--evidence', FILE, '--head', SHA, '--plan', TYPED, 'gate']],
  [scrub, 'file input', [TYPED, OUT]],
  [scrub, 'file output', [FILE, TYPED]],
  [scrub, 'emit input', ['--emit', TYPED]],
  [release, 'shipped-check --file', ['shipped-check', '--file', TYPED]],
  [release, 'map --traced-file', ['map', '--from', SHA, '--grammar', 'github', '--traced-file', TYPED]],
  [render, 'render worktree', ['render', TYPED]],
  [render, 'check worktree', ['--check', TYPED]],
  [audit, 'home', ['hook', TYPED, STAMP, REPO]],
  [audit, 'stamp file', ['hook', HOME, TYPED, REPO]],
  [audit, 'roots', ['hook', HOME, STAMP, HOME, TYPED]],
  [archive, 'machine folder', [TYPED, REPO, KEY]],
  [archive, 'current folder', [MACHINE, TYPED, KEY]],
] as const;

// The probe blocks the reserved host before a call reaches the file system or Git.
const PRELOAD = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const child = require('node:child_process');
const { PROBE_PLATFORM, PROBE_ROOT, PROBE_HOST } = process.env;
const windows = process.platform === 'win32';
const simulatedWindows = !windows && PROBE_PLATFORM === 'win32';
if (!windows) Object.defineProperty(process, 'platform', { value: PROBE_PLATFORM });
const native = fs.realpathSync.native;
const resolve = path.resolve;
const home = path.join(PROBE_ROOT, 'home');
const drive = simulatedWindows ? 'C:' + PROBE_ROOT : '';
// Give resolve-root a drive only when the host has none.
if (simulatedWindows && path.basename(process.argv[1]) === 'resolve-root.cjs') {
  path.resolve = (...args) => args.length === 1 && args[0] === home ? 'C:' + home : resolve(...args);
}
const diskPath = p => typeof p === 'string' && p.startsWith(drive) ? p.slice(2) : p;
const localPath = p => {
  if (typeof p !== 'string') return false;
  const absolute = resolve(p);
  return windows ? absolute.toLowerCase().startsWith(PROBE_ROOT.toLowerCase()) : absolute.startsWith(PROBE_ROOT);
};
const blocked = value => typeof value === 'string' && value.includes(PROBE_HOST);
let network = 0;
let local = 0;
function wrap(fn, arity) {
  return (...args) => {
    for (let i = 0; i < arity; i++) {
      if (blocked(args[i])) {
        network += 1;
        throw Object.assign(new Error('probe refused file call'), { code: 'ENOENT' });
      }
      if (simulatedWindows) args[i] = diskPath(args[i]);
      if (localPath(args[i])) local += 1;
    }
    return fn(...args);
  };
}
for (const name of ['accessSync', 'chmodSync', 'existsSync', 'lstatSync', 'mkdirSync', 'mkdtempSync', 'openSync',
  'opendirSync', 'readdirSync', 'readFileSync', 'realpathSync', 'rmdirSync', 'rmSync', 'statSync', 'unlinkSync', 'writeFileSync']) {
  fs[name] = wrap(fs[name], 1);
}
for (const name of ['copyFileSync', 'linkSync', 'renameSync']) fs[name] = wrap(fs[name], 2);
fs.realpathSync.native = wrap(native, 1);
const spawn = child.spawnSync;
child.spawnSync = (cmd, args, options) => {
  if (blocked(options?.cwd) || args.some(blocked)) {
    network += 1;
    return { status: 128, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  }
  if (cmd !== 'git') return { status: null, error: { code: 'ENOENT' } };
  return spawn(cmd, args, simulatedWindows ? { ...options, cwd: diskPath(options?.cwd) } : options);
};
process.on('exit', () => fs.writeSync(2, '\nprobe:' + network + ':' + local + '\n'));
`;

type Platform = 'win32' | 'darwin' | 'linux';
let scratch: string;
let home: string;
let files: Readonly<Record<string, string>>;

beforeAll(() => {
  scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'devflow-typed-paths-')));
  home = join(scratch, 'home');
  const repo = join(scratch, 'repo');
  files = {
    [HOME]: home, [REPO]: repo, [KEY]: join(repo, '.git'), [MACHINE]: join(home, '.devflow'),
    [FILE]: join(scratch, 'in.txt'), [OUT]: join(scratch, 'out.txt'), [STAMP]: join(scratch, 'stamp'),
  };
  mkdirSync(home);
  mkdirSync(join(repo, '.devflow', 'curation'), { recursive: true });
  writeFileSync(files[FILE], '- [ ] TP-1 (AC-1) Check the result — method:ci\n');
  writeFileSync(join(scratch, 'probe.cjs'), PRELOAD);
  writeFileSync(join(scratch, 'known-bad.cjs'), "try { require('node:fs').statSync(process.argv[2]); } catch (err) { process.stderr.write(err.message); }\n");
  const git = spawnSync('git', ['init', '-q', repo], {
    env: sandboxEnv(home), timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL', encoding: 'utf8',
  });
  expect(git.status, git.stderr).toBe(0);
}, SUBPROCESS_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
});

function run(script: string, platform: Platform, args: readonly string[], typed: string) {
  const command = [
    '--require', join(scratch, 'probe.cjs'), script,
    ...args.map(arg => (files[arg] ?? arg).replace(TYPED, () => typed)),
  ];
  const result = spawnSync(process.execPath, command, {
    cwd: files[REPO],
    env: sandboxEnv(home, { PROBE_PLATFORM: platform, PROBE_ROOT: scratch, PROBE_HOST: HOST }),
    timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL', encoding: 'utf8',
  });
  expect(result.error).toBeUndefined();
  const mark = /\nprobe:(\d+):(\d+)\n$/.exec(result.stderr);
  expect(mark, result.stderr).not.toBeNull();
  return {
    status: result.status, stdout: result.stdout, stderr: result.stderr.replace(/\nprobe:\d+:\d+\n$/, ''),
    calls: { network: Number(mark?.[1]), local: Number(mark?.[2]) },
  };
}

const controls = [
  [settings, HOME, [TYPED], /^TRACKER=github /, EMPTY],
  [root, HOME, [TYPED], /^WORKTREE=(?:[A-Z]:)?\/[^\n]+\nLEDGER=(?:[A-Z]:)?\/[^\n]+\n$/, EMPTY],
  [policy, HOME, [TYPED], /^EVIDENCE_POLICY=standard SOURCE=default /, EMPTY],
  [plan, FILE, ['hash', TYPED], /^SHA256=[0-9a-f]{64}\n$/, EMPTY],
  [evidence, FILE, ['check', 'tp', TYPED], EMPTY, EMPTY],
  [scrub, FILE, ['--emit', TYPED], /^D11-OK /, EMPTY],
  [release, FILE, ['shipped-check', '--file', TYPED], /^SHIPPED kept:0 refused:1\n$/, EMPTY],
  [render, REPO, ['render', TYPED], EMPTY, /\[render-decisions\] wrote decisions\.md/],
  [audit, STAMP, ['hook', HOME, TYPED, REPO], /^devflow-claude-md-audit 1\n/, EMPTY],
  [archive, MACHINE, [TYPED, REPO, KEY], EMPTY, EMPTY],
] as const;

const platforms: readonly Platform[] = WINDOWS ? ['win32'] : ['win32', 'darwin', 'linux'];
const controlRows = controls.flatMap(row => platforms.map(platform => [platform, ...row] as const));

describe('on Windows, a network path is refused before any file call', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  it('counts a file call in the probe', () => {
    const result = run(join(scratch, 'known-bad.cjs'), 'win32', [TYPED], NETWORK_PATHS[0]);
    expect(result.calls.network).toBe(1);
    expect(result.stderr).toContain('probe refused file call');
  });

  it.each(pathOptions.flatMap(([script, option, args]) => NETWORK_PATHS.map(typed => [script, option, typed, args] as const)))(
    '%s %s: %s', (script, _option, typed, args) => {
      const [status, stdout, stderr] = refusal[`${script} ${args[0]}`] ?? refusal[script];
      const result = run(join(SCRIPT_DIR, script), 'win32', args, typed);
      expect(result.calls).toEqual({ network: 0, local: 0 });
      expect(result.status).toBe(status);
      expect(result.stdout).toMatch(stdout);
      expect(result.stderr).toMatch(stderr);
    },
  );

  it.each(controlRows)('%s %s: local path', (platform, script, fixture, args, stdout, stderr) => {
    const typed = platform === 'win32' ? files[fixture] : '/' + files[fixture];
    const result = run(join(SCRIPT_DIR, script), platform, args, typed);
    expect(result.calls.network).toBe(0);
    if (script === plan && platform !== 'win32') {
      // Hash keeps its existing absolute path grammar on both POSIX platforms.
      expect(result).toMatchObject({ status: 2, stdout: '', stderr: expect.stringContaining('not an absolute path of plain names') });
      return;
    }
    expect(result.calls.local).toBeGreaterThan(0);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(stdout);
    expect(result.stderr).toMatch(stderr);
  });
});
