/**
 * The per-file git template: each copy is a full repository of its own, and the check
 * refuses a template that a copy must not carry.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { assertTemplateCopyable, useGitRepoTemplate } from './git-template.js';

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

  it('refuses a lock file', () => {
    const dir = plainRepo();
    fs.writeFileSync(path.join(dir, '.git', 'index.lock'), '');
    expect(() => assertTemplateCopyable(dir)).toThrow(/lock file/);
  });

  it('refuses a config that names a worktree', () => {
    const dir = plainRepo();
    fs.appendFileSync(path.join(dir, '.git', 'config'), '[extensions]\n\tworktreeConfig = true\n');
    expect(() => assertTemplateCopyable(dir)).toThrow(/names a worktree/);
  });
});
