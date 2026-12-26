/**
 * tests/helpers/git-template.ts
 *
 * One git repository per test file, copied for each test. A test file that needs a fresh
 * repository in every test would otherwise start git two or more times per test (init,
 * then a commit). Here git runs only in `beforeAll`, and each test gets a file copy of the
 * result. A copy is a full repository: git keeps no absolute path in a plain `init`.
 */

import { afterAll, beforeAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** A fresh repository holds a few dozen entries; the bound stops a walk that runs away. */
const GIT_TEMPLATE_ENTRY_LIMIT = 2000;

/**
 * Throws when the template holds what a copy must not carry: a link, a lock file or a
 * worktree entry. Each would tie the copy to the template or to another repository.
 */
export function assertTemplateCopyable(root: string): void {
  const pending = [root];
  let seen = 0;
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    for (const name of fs.readdirSync(dir)) {
      seen += 1;
      if (seen > GIT_TEMPLATE_ENTRY_LIMIT) {
        throw new Error(`git template holds more than ${GIT_TEMPLATE_ENTRY_LIMIT} entries`);
      }
      const entry = path.join(dir, name);
      const info = fs.lstatSync(entry);
      if (info.isSymbolicLink()) throw new Error(`git template holds a symbolic link: ${entry}`);
      if (name.endsWith('.lock')) throw new Error(`git template holds a lock file: ${entry}`);
      if (info.isDirectory()) pending.push(entry);
    }
  }
  if (fs.readFileSync(path.join(root, '.git', 'config'), 'utf8').includes('worktree')) {
    throw new Error('git template config names a worktree');
  }
}

/** Copy the template into `dir` (made when absent) and return `dir`. */
export type CopyGitRepo = (dir: string) => string;

/**
 * Register the template setup and teardown on the surrounding scope (the file, or the
 * `describe` this is called in) and return the copier. `build` runs once, in `beforeAll`,
 * with an empty folder: it makes the repository there. Call this once per scope while the
 * file is collected, never inside a test.
 */
export function useGitRepoTemplate(build: (dir: string) => void): CopyGitRepo {
  let templateDir = '';

  beforeAll(() => {
    templateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-template-'));
    build(templateDir);
    assertTemplateCopyable(templateDir);
  });

  afterAll(() => {
    if (templateDir !== '') fs.rmSync(templateDir, { recursive: true, force: true });
    templateDir = '';
  });

  return (dir) => {
    // An empty template path would copy the current directory: the checkout's own repository.
    if (templateDir === '') {
      throw new Error('copyGitRepo: the git template is built in beforeAll; call this from a test or a per-test hook');
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(templateDir, dir, { recursive: true, verbatimSymlinks: true });
    return dir;
  };
}
