// tests/hud-git-unknown.test.ts
// What the HUD's git gather says when a git call does not answer (D-HUD-GIT-UNKNOWN), on a
// scripted execFile: the value is null, never a clean tree or a zero, and the other
// values stay.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Failure = 'timeout' | 'exit';

/** The call that does not answer: a part of its argv, and how it ends. */
let broken: { readonly args: string; readonly how: Failure } | null;
let calls: string[];

const ANSWERS: ReadonlyArray<readonly [string, string]> = [
  ['rev-parse --show-toplevel', '/repo\n'],
  ['rev-parse --abbrev-ref', 'feature\n'],
  ['status --porcelain', ' M edited.txt\n'],
  ['symbolic-ref', 'origin/main\n'],
  ['for-each-ref', 'feature\norigin/main\n'],
  ['--left-right', '2\t1\n'],
  ['merge-base', 'abc123\n'],
  ['diff --shortstat', ' 3 files changed, 5 insertions(+), 4 deletions(-)\n'],
  ['describe', 'v1.0.0\n'],
  ['v1.0.0..HEAD', '7\n'],
  ['worktree list', '/repo abc [feature]\n/other abc [x]\n'],
];

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: (_file: string, args: string[], _options: object, done: (err: unknown, stdout: string) => void) => {
    const line = args.join(' ');
    calls.push(line);
    const answer = ANSWERS.find(([part]) => line.includes(part));
    setImmediate(() => {
      if (broken !== null && line.includes(broken.args)) {
        done(Object.assign(new Error('git'), broken.how === 'timeout' ? { killed: true, code: null } : { killed: false, code: 128 }), '');
      } else if (answer === undefined) {
        done(Object.assign(new Error('git'), { killed: false, code: 1 }), '');
      } else {
        done(null, answer[1]);
      }
    });
  },
}));

import { gatherGitStatus } from '../src/hud/git.js';

const WHOLE = {
  branch: 'feature', dirty: true, staged: false, ahead: 1, behind: 2, filesChanged: 3, additions: 5, deletions: 4,
  lastTag: 'v1.0.0', commitsSinceTag: 7, worktreeCount: 2, timedOut: false,
};
const NO_DIFF = { filesChanged: null, additions: null, deletions: null };
const NO_COUNTS = { ahead: null, behind: null };

beforeEach(() => {
  broken = null;
  calls = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('gatherGitStatus when a git call gives no answer', () => {
  it('gives every value when git answers', async () => {
    expect(await gatherGitStatus('/repo')).toEqual(WHOLE);
  });

  it.each([
    ['status --porcelain', { dirty: null, staged: null }],
    ['--left-right', NO_COUNTS],
    ['merge-base', NO_DIFF],
    ['diff --shortstat', NO_DIFF],
    ['for-each-ref', { ...NO_COUNTS, ...NO_DIFF }],
    ['symbolic-ref', { ...NO_COUNTS, ...NO_DIFF }],
    ['describe', { lastTag: null, commitsSinceTag: null }],
    ['v1.0.0..HEAD', { commitsSinceTag: null }],
    ['worktree list', { worktreeCount: null }],
  ])('a timeout of `%s` costs only its own values', async (args, unknown) => {
    broken = { args, how: 'timeout' };
    expect(await gatherGitStatus('/repo')).toEqual({ ...WHOLE, ...unknown, timedOut: true });
  });

  it.each(['rev-parse --show-toplevel', 'rev-parse --abbrev-ref'])('a timeout of `%s` is not "no repository"', async (args) => {
    broken = { args, how: 'timeout' };
    expect(await gatherGitStatus('/repo')).toMatchObject({ branch: null, dirty: null, timedOut: true });
  });

  it('a failed status is not a clean tree', async () => {
    broken = { args: 'status --porcelain', how: 'exit' };
    expect(await gatherGitStatus('/repo')).toEqual({ ...WHOLE, dirty: null, staged: null });
  });

  it('gives null outside a repository', async () => {
    broken = { args: 'rev-parse --show-toplevel', how: 'exit' };
    expect(await gatherGitStatus('/repo')).toBeNull();
  });

  it('starts no call after the time for git is used up', async () => {
    const start = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => (calls.length === 0 ? start : start + 60_000));
    expect(await gatherGitStatus('/repo')).toMatchObject({ branch: null, timedOut: true });
    expect(calls).toHaveLength(1);
  });
});
