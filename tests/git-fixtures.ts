/** Git for tests: a fixed identity, real repositories, and PATH folders where git fails or is absent. */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/** Child env for git: a fixed identity and no system or global config. */
export const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@test.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@test.com',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};

/** Run git in `dir` and return its trimmed stdout. Throws on a non-zero exit. */
export function git(dir: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: dir, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * Make `dir` a git repository on branch `main` holding `files` (path relative to
 * `dir` → content) in one commit, and return that commit's SHA.
 */
export function initGitRepo(dir: string, files: Readonly<Record<string, string>> = {}): string {
  git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  git(dir, ['add', '-A']);
  git(dir, ['-c', 'maintenance.auto=false', 'commit', '-q', '--allow-empty', '-m', 'init']);
  return git(dir, ['rev-parse', 'HEAD']);
}

/**
 * Make `dir` a git repository (when it is not one yet) and force-add each of `rels` (paths
 * below `dir`; one that is absent is written first) to its index, so that git tracks it
 * whatever the ignore rules say. With `commit` the entries are committed as well; without
 * it they are only staged.
 */
export function trackInGit(dir: string, rels: string | readonly string[], { commit = false }: { readonly commit?: boolean } = {}): void {
  const list = typeof rels === 'string' ? [rels] : rels;
  if (!fs.existsSync(path.join(dir, '.git'))) git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  for (const rel of list) {
    const abs = path.join(dir, rel);
    const present = (() => {
      try {
        fs.lstatSync(abs);
        return true;
      } catch {
        return false;
      }
    })();
    if (present) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, 'content of the repository\n');
  }
  git(dir, ['add', '-f', '--', ...list]);
  if (commit) git(dir, ['-c', 'maintenance.auto=false', 'commit', '-q', '-m', 'add files']);
}

/**
 * A PATH that is a folder under `dir` and nothing else: it holds a `git` that always
 * exits non-zero, linked to the system's `false` (a fresh script is slow to start on
 * some machines), and, with `node`, the running node. Answers the folder.
 */
export function pathWithFailingGit(dir: string, { node = false }: { readonly node?: boolean } = {}): string {
  const bin = path.join(dir, 'failing-git-bin');
  fs.mkdirSync(bin, { recursive: true });
  const failing = ['/usr/bin/false', '/bin/false'].find(candidate => fs.existsSync(candidate));
  if (failing === undefined) throw new Error('no false program on this machine');
  fs.symlinkSync(failing, path.join(bin, 'git'));
  if (node) fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  return bin;
}

/** A PATH that is an empty folder under `dir`: no `git` and no other command. Answers the folder. */
export function pathWithoutGit(dir: string): string {
  const bin = path.join(dir, 'no-git-bin');
  fs.mkdirSync(bin, { recursive: true });
  return bin;
}

