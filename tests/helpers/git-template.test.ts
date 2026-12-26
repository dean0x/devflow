/**
 * The per-file git template: each copy is a full repository of its own, and the check
 * refuses a template that a copy must not carry.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { assertTemplateCopyable, useGitRepoTemplate } from './git-template.js';
import { sandboxEnv } from '../helpers.js';

const git = (dir: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const scratch: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  scratch.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('useGitRepoTemplate', () => {
  const copyRepo = useGitRepoTemplate((dir) => {
    git(dir, '-c', 'init.defaultBranch=main', 'init', '-q');
    fs.writeFileSync(path.join(dir, 'README.md'), 'seed\n');
    git(dir, 'add', 'README.md');
    git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'maintenance.auto=false', 'commit', '-qm', 'seed');
  });

  it('gives a repository rooted at the copy, with the template commit and files', () => {
    const repo = copyRepo(path.join(tempDir('git-template-test-'), 'repo'));
    expect(git(repo, 'rev-parse', '--show-toplevel')).toBe(repo);
    expect(git(repo, 'log', '--format=%s')).toBe('seed');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(fs.readFileSync(path.join(repo, 'README.md'), 'utf8')).toBe('seed\n');
  });

  it('gives copies that do not share state: a commit in one leaves the other as it was', () => {
    const base = tempDir('git-template-test-');
    const first = copyRepo(path.join(base, 'first'));
    const second = copyRepo(path.join(base, 'second'));
    git(first, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'maintenance.auto=false', 'commit', '-q', '--allow-empty', '-m', 'only-first');
    expect(git(first, 'log', '--format=%s')).toBe('only-first\nseed');
    expect(git(second, 'log', '--format=%s')).toBe('seed');
  });
});

describe('background jobs of git', () => {
  const copyRepo = useGitRepoTemplate((dir) => {
    git(dir, 'init', '-q');
  });

  /** The background jobs that a commit under `env` starts. The probe runs them in the foreground, so none outlives the test. */
  function jobsOfCommit(env: NodeJS.ProcessEnv): string[] {
    const repo = copyRepo(path.join(tempDir('git-template-jobs-'), 'repo'));
    const run = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'maintenance.autoDetach=false', '-c', 'gc.autoDetach=false',
      'commit', '-q', '--allow-empty', '-m', 'job'], { cwd: repo, env: { ...env, GIT_TRACE: '1' }, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    return run.stderr.split('\n').filter(line => /run_command: .*\b(maintenance|gc)\b/.test(line));
  }

  it('a commit in a template copy starts none, in the worker env and in a sandboxed env', () => {
    expect(jobsOfCommit(process.env)).toEqual([]);
    expect(jobsOfCommit(sandboxEnv(tempDir('devflow-test-home-')))).toEqual([]);
  });

  it('RED PROBE: without the settings of the suite, the same commit starts one', () => {
    expect(jobsOfCommit({ ...process.env, GIT_CONFIG_COUNT: '0' })).toHaveLength(1);
  });
});

describe('assertTemplateCopyable', () => {
  function plainRepo(): string {
    const dir = tempDir('git-template-check-');
    git(dir, 'init', '-q');
    return dir;
  }

  it('accepts a plain repository', () => {
    expect(() => assertTemplateCopyable(plainRepo())).not.toThrow();
  });

  it('refuses a symbolic link', () => {
    const dir = plainRepo();
    fs.symlinkSync(path.join(dir, 'README.md'), path.join(dir, 'link'));
    expect(() => assertTemplateCopyable(dir)).toThrow(/symbolic link/);
  });

  it.each(['index.lock', 'objects/maintenance.lock'])('refuses the lock file %s', (lock) => {
    const dir = plainRepo();
    fs.writeFileSync(path.join(dir, '.git', lock), '');
    expect(() => assertTemplateCopyable(dir)).toThrow(/lock file/);
  });

  it('refuses a config that names a worktree', () => {
    const dir = plainRepo();
    fs.appendFileSync(path.join(dir, '.git', 'config'), '[extensions]\n\tworktreeConfig = true\n');
    expect(() => assertTemplateCopyable(dir)).toThrow(/names a worktree/);
  });
});
