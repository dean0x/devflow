/**
 * D-SELF-REVIEW-NEW-FILES — /self-review with no arguments reviews every uncommitted
 * change: staged, unstaged and new files. `git diff` never lists a file that is not in the
 * index, and a build usually adds such files, so the file list needs a command of its own
 * for them. That command must work from a subdirectory too: a plain `git ls-files --others`
 * lists only the current directory, with paths relative to it, while `git diff --name-only`
 * lists the whole repository from its root.
 *
 * The rule is prose around git commands. This file extracts the commands from both compiled
 * builds, runs them in a real repository and applies the skip rule that the prose states.
 * The spawn prompts carry the two facts an agent cannot see in `git diff`: a new file is in
 * scope as a whole, and its commit needs `git add` and `--only`, or it takes other staged files.
 */

import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { requireDistFile, resolveCurationOffSource, sectionBetween } from '../helpers.js';
import { useGitRepoTemplate } from '../helpers/git-template.js';
import { GIT_NO_BACKGROUND_ENV } from '../setup/home-isolation.js';

const GIT_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: os.tmpdir(),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  ...GIT_NO_BACKGROUND_ENV,
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
};

const NESTED_REPO_RULE = 'Skip other repositories: entries that end in `/` or `/"`';
const NEW_FILE_LINE = 'An untracked file is new: all of it is in scope. Commit only files you change: `git add`, then `git commit --only {paths}`.';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' });

function write(root: string, file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}

const copyRepo = useGitRepoTemplate((dir) => {
  git(dir, 'init', '-q');
  write(dir, '.gitignore', 'ignored/\n*.log\n');
  write(dir, 'src/clean.ts', 'clean\n');
  write(dir, 'src/staged.ts', 'old\n');
  write(dir, 'src/unstaged.ts', 'old\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
});

/** The numbered step of Phase 0 that lists the files when the command has no arguments. */
function listStep(md: string): string {
  const step = sectionBetween(md, '\n2. Else ', '\n3. ');
  if (step === null) throw new Error('self-review has no step 2 that lists the files');
  return step;
}

/** The files the step lists from `cwd`: its git commands, run verbatim, less what its prose skips. */
function listedFiles(md: string, cwd: string): string[] {
  const step = listStep(md);
  const commands = [...step.matchAll(/`(git [^`]+)`/g)].map(m => m[1]);
  expect(commands.length, 'no git command read from step 2').toBeGreaterThan(1);
  const lines = commands.flatMap(c => execSync(c, { cwd, env: GIT_ENV, encoding: 'utf8' }).split('\n'));
  const skipsNested = step.includes(NESTED_REPO_RULE);
  return [...new Set(lines)].filter(l => l !== '' && !(skipsNested && /\/"?$/.test(l))).sort();
}

const BUILDS = [
  ['curation-on', requireDistFile('self-review.md')],
  ['curation-off', resolveCurationOffSource('commands', 'self-review') ?? ''],
] as const;

describe.each(BUILDS)('D-SELF-REVIEW-NEW-FILES, %s build', (_build, md) => {
  let repo: string;

  beforeEach(() => {
    repo = copyRepo(fs.mkdtempSync(path.join(os.tmpdir(), 'self-review-files-')));
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it.each(['.', 'src'])('lists staged, unstaged and new files from %s, with paths from the repository root', (from) => {
    write(repo, 'src/staged.ts', 'new\n');
    write(repo, 'src/added.ts', 'new\n');
    git(repo, 'add', 'src/staged.ts', 'src/added.ts');
    write(repo, 'src/unstaged.ts', 'new\n');
    write(repo, 'src/deep/new.ts', 'new\n');
    write(repo, 'docs/new file.md', 'new\n');
    write(repo, 'ignored/out.js', 'x\n');
    write(repo, 'src/debug.log', 'x\n');

    expect(listedFiles(md, path.join(repo, from))).toEqual([
      'docs/new file.md', 'src/added.ts', 'src/deep/new.ts', 'src/staged.ts', 'src/unstaged.ts',
    ]);
  });

  it('a new file alone is a change', () => {
    write(repo, 'src/new.ts', 'new\n');
    expect(listedFiles(md, repo)).toEqual(['src/new.ts']);
  });

  it('a clean tree with only an ignored file is no change', () => {
    write(repo, 'src/debug.log', 'x\n');
    expect(listedFiles(md, repo)).toEqual([]);
  });

  it.each(['vendor/other', 'vendor/autre-dépôt'])('another repository inside this one is not listed: %s', (dir) => {
    write(repo, `${dir}/a.ts`, 'x\n');
    git(path.join(repo, dir), 'init', '-q');
    git(path.join(repo, dir), 'add', '-A');
    git(path.join(repo, dir), 'commit', '-q', '-m', 'other');
    expect(listedFiles(md, repo)).toEqual([]);
  });

  it('a git failure is not an empty list, and the paths work from any directory', () => {
    expect(md).toContain('3. If git fails, report the error and stop. Make each path absolute (git lists from the repo root). If FILES_CHANGED is empty, report "No changes to review" and exit');
  });

  it.each(['Polish', 'Harden'])('the %s prompt says how to treat a new file', (agent) => {
    const prompt = sectionBetween(md, `Agent(subagent_type="${agent}"`, '### Phase');
    expect(prompt).toContain(`FILES_CHANGED: {files_changed}\n${NEW_FILE_LINE}\n`);
  });

  it('the commit rule commits a changed new file and leaves another staged file out', () => {
    write(repo, 'src/new.ts', 'new\n');
    write(repo, 'src/other.ts', 'new\n');
    git(repo, 'add', 'src/other.ts');
    const file = path.join(repo, 'src/new.ts');
    const prompt = sectionBetween(md, 'Agent(subagent_type="Polish"', '### Phase') ?? '';
    const commands = [...prompt.matchAll(/`git ([^`]+)`/g)].map(m => m[1].replace(' {paths}', '').split(' '));
    expect(commands.map(c => c[0])).toEqual(['add', 'commit']);

    const cwd = path.join(repo, 'src');
    git(cwd, ...commands[0], file);
    git(cwd, ...commands[1], '-q', '-m', 'polish', file);

    expect(git(repo, 'diff', '--name-only', 'HEAD~1..HEAD').trim()).toBe('src/new.ts');
    expect(git(repo, 'diff', '--name-only', '--cached').trim()).toBe('src/other.ts');
  });
});
