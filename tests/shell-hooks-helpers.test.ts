/**
 * The stdin-EPIPE race in the hook harness, pinned deterministically.
 *
 * A hook guard (DEVFLOW_BG_UPDATER=1, for one) may exit 0 before it reads stdin.
 * When that exit beats Node's write of `input`, the write fails with EPIPE and
 * `execSync` throws — although the child did exactly what the test asserts. On
 * a JSON event of a few hundred bytes that is a timing race (release CI run
 * 36301721937). Here the input is 8 MiB: far past any pipe buffer, so a child
 * that never reads stdin ALWAYS leaves the parent's write to fail with EPIPE,
 * and every case below is decided by the rule, never by scheduling.
 *
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { sandboxEnv } from './helpers.js';
import {
  HOOK_BASH,
  HOOKS_DIR,
  bashFor,
  classifyStdinRun,
  execHook,
  onRunPath,
  resolveOnPath,
  runHook,
  spawnWithStdin,
} from './shell-hooks-helpers.js';

/** Several MiB: larger than any pipe buffer, so an unread write cannot complete. */
const BIG = 'x'.repeat(8 * 1024 * 1024);

let dir: string;
/** Exits 0 without reading stdin, after writing to both streams. */
let exitsCleanEarly: string;
/** Exits 3 without reading stdin: a genuinely failing child. */
let failsEarly: string;
/** Reads all of stdin, then reports how many bytes arrived. */
let readsAll: string;

function script(name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  return file;
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-stdin-epipe-'));
  exitsCleanEarly = script('exits-clean-early', 'echo early-out\necho early-err >&2\nexit 0');
  failsEarly = script('fails-early', 'echo fail-out\necho fail-err >&2\nexit 3');
  readsAll = script('reads-all', 'wc -c | tr -d " "');
  script('claude', 'exit 99');
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the race the helper exists for', () => {
  it('execSync throws EPIPE although the child exited 0 (the old pattern)', () => {
    let thrown: unknown;
    try {
      execSync(`bash "${exitsCleanEarly}"`, { input: BIG, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      thrown = e;
    }
    const err = thrown as { code?: string; status?: number | null; signal?: string | null };
    expect(err, 'execSync must throw on the unread 8 MiB write').toBeDefined();
    expect(err.code).toBe('EPIPE');
    // The child itself succeeded: the throw is about the stdin write alone.
    expect(err.status).toBe(0);
    expect(err.signal).toBeNull();
  });
});

describe('spawnWithStdin', () => {
  it('reports a clean exit, with both streams, when the child exits 0 before reading stdin', () => {
    const run = spawnWithStdin('bash', [exitsCleanEarly], { input: BIG });
    expect(run).toEqual({
      kind: 'clean',
      stdout: 'early-out\n',
      stderr: 'early-err\n',
      status: 0,
      signal: null,
      stdinEpipe: true,
    });
  });

  it('reports a non-zero exit as a failure, even when that child also left stdin unread', () => {
    const run = spawnWithStdin('bash', [failsEarly], { input: BIG });
    expect(run).toEqual({
      kind: 'failed',
      stdout: 'fail-out\n',
      stderr: 'fail-err\n',
      status: 3,
      signal: null,
      stdinEpipe: true,
    });
  });

  it('delivers the whole input to a child that reads it (no EPIPE on the normal path)', () => {
    const run = spawnWithStdin('bash', [readsAll], { input: BIG });
    expect(run.kind).toBe('clean');
    expect(run.stdinEpipe).toBe(false);
    expect(run.stdout.trim()).toBe(String(BIG.length));
  });

  it('throws a harness failure that is not the child exiting: a missing executable', () => {
    expect(() => spawnWithStdin(path.join(dir, 'no-such-binary'), [], { input: 'x' })).toThrow(/ENOENT/);
  });

  it('throws a harness failure that is not the child exiting: a timeout', () => {
    expect(() => spawnWithStdin('bash', ['-c', 'sleep 5'], { input: 'x', timeout: 100 })).toThrow(/ETIMEDOUT/);
  });
});

describe('execHook — execSync semantics minus the race', () => {
  it('returns stdout when the hook exits 0 before reading stdin', () => {
    expect(execHook(exitsCleanEarly, BIG)).toBe('early-out\n');
  });

  it('throws, naming the exit status and stderr, when the hook exits non-zero', () => {
    expect(() => execHook(failsEarly, BIG)).toThrow(/status 3[\s\S]*fail-err/);
  });
});

describe('runHook — exit code as a value, unchanged by the race', () => {
  const bigEvent = { payload: BIG };

  it('reports exit 0 and stdout when the hook exits 0 before reading stdin', () => {
    expect(runHook(exitsCleanEarly, bigEvent, dir)).toEqual({ stdout: 'early-out\n', stderr: '', exitCode: 0 });
  });

  it('reports the real non-zero exit, with stdout and stderr, when the hook fails before reading stdin', () => {
    expect(runHook(failsEarly, bigEvent, dir)).toEqual({ stdout: 'fail-out\n', stderr: 'fail-err\n', exitCode: 3 });
  });
});

describe('onRunPath, HOOK_BASH and bashFor — tools found by full path, with no process', () => {
  it('onRunPath gives the absolute path of the first match on the run PATH', () => {
    const git = onRunPath('git');
    expect(path.isAbsolute(git)).toBe(true);
    expect(git).toBe(resolveOnPath('git', process.env.PATH ?? ''));
  });

  it('onRunPath throws when the run PATH has no such tool', () => {
    expect(() => onRunPath('devflow-no-such-tool')).toThrow(/no absolute devflow-no-such-tool on the run PATH/);
  });

  it('HOOK_BASH is the absolute bash that the run PATH finds first', () => {
    expect(path.isAbsolute(HOOK_BASH)).toBe(true);
    expect(path.basename(HOOK_BASH)).toBe('bash');
    expect(HOOK_BASH).toBe(resolveOnPath('bash', process.env.PATH ?? ''));
  });

  it('bashFor gives the first absolute bash of the child PATH, else HOOK_BASH', () => {
    const farm = fs.mkdtempSync(path.join(os.tmpdir(), 'bash-farm-'));
    try {
      fs.symlinkSync(HOOK_BASH, path.join(farm, 'bash'));
      expect(bashFor(`${farm}:${process.env.PATH ?? ''}`)).toBe(path.join(farm, 'bash'));
      expect(bashFor('/devflow-no-such-dir')).toBe(HOOK_BASH);
      expect(bashFor(undefined)).toBe(HOOK_BASH);
    } finally {
      fs.rmSync(farm, { recursive: true, force: true });
    }
  });

  it('runHook runs the hook under the bash that the child PATH finds first', () => {
    const farm = fs.mkdtempSync(path.join(os.tmpdir(), 'bash-farm-'));
    const marker = path.join(farm, 'ran');
    try {
      fs.writeFileSync(path.join(farm, 'bash'), `#!${HOOK_BASH}\n: > ${JSON.stringify(marker)}\nexec ${JSON.stringify(HOOK_BASH)} "$@"\n`, { mode: 0o755 });
      expect(runHook(exitsCleanEarly, {}, dir, { PATH: farm })).toEqual({ stdout: 'early-out\n', stderr: '', exitCode: 0 });
      expect(fs.existsSync(marker), 'the farm bash ran the hook').toBe(true);
    } finally {
      fs.rmSync(farm, { recursive: true, force: true });
    }
  });

  it('runHook starts the hook with a PATH that holds no bash', () => {
    const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'no-bash-bin-'));
    try {
      expect(runHook(exitsCleanEarly, {}, dir, { PATH: emptyBin })).toEqual({ stdout: 'early-out\n', stderr: '', exitCode: 0 });
    } finally {
      fs.rmSync(emptyBin, { recursive: true, force: true });
    }
  });
});

describe('classifyStdinRun — the rule, on every shape', () => {
  const epipe = Object.assign(new Error('spawnSync bash EPIPE'), { code: 'EPIPE' });
  const base = { stdout: 'o', stderr: 'e' };

  it('EPIPE with status 0 and no signal is benign: clean', () => {
    expect(classifyStdinRun({ ...base, error: epipe, status: 0, signal: null }).kind).toBe('clean');
  });

  it('EPIPE with a non-zero status is a failure', () => {
    expect(classifyStdinRun({ ...base, error: epipe, status: 1, signal: null }).kind).toBe('failed');
  });

  it('EPIPE with a signal is a failure, even though no status was recorded', () => {
    expect(classifyStdinRun({ ...base, error: epipe, status: null, signal: 'SIGTERM' }).kind).toBe('failed');
  });

  it('a signal without any spawn error is a failure', () => {
    expect(classifyStdinRun({ ...base, status: null, signal: 'SIGKILL' }).kind).toBe('failed');
  });

  it('any other spawn error is a harness error, whatever the status', () => {
    const enoent = Object.assign(new Error('spawnSync x ENOENT'), { code: 'ENOENT' });
    const verdict = classifyStdinRun({ ...base, error: enoent, status: 0, signal: null });
    expect(verdict).toEqual({ kind: 'harness-error', error: enoent });
  });

  it('no error, status 0, no signal: clean, and no EPIPE recorded', () => {
    expect(classifyStdinRun({ ...base, status: 0, signal: null })).toEqual({
      kind: 'clean', stdout: 'o', stderr: 'e', status: 0, signal: null, stdinEpipe: false,
    });
  });
});

const JSON_PARSE_TIMEOUT_MS = 30_000;

describe('json-parse stdin', { timeout: JSON_PARSE_TIMEOUT_MS }, () => {
  const hasJq = onRunPath('jq') !== undefined;

  for (const { name, useJq, parseError } of [
    { name: 'jq', useJq: true, parseError: 5 },
    { name: 'node fallback', useJq: false, parseError: 1 },
  ]) {
    describe.skipIf(useJq && !hasJq)(name, () => {
      const runField = (input: string, ...args: string[]) => spawnSync(HOOK_BASH, [
        '-e', '-c', 'source "$1"; _HAS_JQ="$2"; shift 2; "$@"', '_',
        path.join(HOOKS_DIR, 'json-parse'), String(useJq), ...args,
      ], { encoding: 'utf8', input, env: sandboxEnv(os.homedir()), timeout: JSON_PARSE_TIMEOUT_MS, killSignal: 'SIGKILL' });

      it.each([
        { fn: 'json_field', args: ['k', 'fallback'] },
        { fn: 'json_extract_cwd_field', args: ['prompt'] },
      ])('$fn fails without output for invalid JSON', ({ fn, args }) => {
        const { status, stdout, stderr } = runField('not-json{{{', fn, ...args);

        expect({ status, stdout, stderr }).toEqual({ status: parseError, stdout: '', stderr: '' });
      });

      const extract = (event: object) => runField(JSON.stringify(event), 'json_extract_cwd_field', 'prompt');
      it('keeps the path and the field bytes, with SOH as the first separator', () => {
        const cwd = '/project path';
        const prompt = 'tab\tbackslash\\ SOH\x01 DEL\x7f é\n';
        const result = extract({ cwd, prompt });

        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.stdout).toBe(`${cwd}\x01${prompt}`);
      });

      it('uses empty fields for an absent path and a null value', () => {
        const result = extract({ prompt: null });

        expect(result.status).toBe(0);
        expect(result.stdout).toBe('\x01');
      });

      it.each(['/project\x01part', '/project\0part'])('refuses a path with a separator or NUL: %j', cwd => {
        const result = extract({ cwd, prompt: 'turn' });

        expect(result.status).not.toBe(0);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe('');
      });
    });
  }
});
