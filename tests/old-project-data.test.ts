/**
 * The cases of the old project data that an init run does not reach in the test suite: a
 * repository at HOME, a bare repository, Git before 2.31, a platform without the archive,
 * settings that can not be read and a folder name with control characters.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { archiveStanding, loadArchiveContext, type ArchiveContext } from '../src/cli/commands/archive.js';
import { formatOldEntries, formatRawTurns } from '../src/cli/commands/install-report.js';
import { findOldProjectData } from '../src/core/old-project-data.js';
import { useWarmFakeExecutables } from './helpers/warm-fake-executable.js';

let base: string;
let home: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'devflow-old-data-')));
  home = join(base, 'home');
  mkdirSync(home);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args],
    { cwd, stdio: 'pipe', timeout: 30_000 });
}

function put(root: string, rel: string, text = 'x\n'): string {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

function repository(name: string): string {
  const root = join(base, name);
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q');
  return root;
}

describe('findOldProjectData', () => {
  it('gives no project outside git', async () => {
    const folder = join(base, 'plain');
    put(folder, '.devflow/curation/decisions.md');

    expect(await findOldProjectData(folder, home)).toBeNull();
  });

  it('gives no project when the home folder is the repository', async () => {
    const root = repository('home');
    put(root, '.devflow/curation/decisions.md');

    expect(await findOldProjectData(root, root)).toBeNull();
  });

  /** A bare clone at `folder` and a linked worktree of it with entries and both kinds of raw-turn file. */
  function bareWorktree(folder: string): string {
    const source = repository('source');
    git(source, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(base, 'clone', '-q', '--bare', source, folder);
    const tree = join(base, 'tree');
    git(join(base, folder), 'worktree', 'add', '-q', tree);
    for (const file of ['curation/decisions.md', 'curation/.pending-turns.jsonl', 'memory/.pending-turns.jsonl']) {
      put(tree, `.devflow/${file}`);
    }
    return tree;
  }

  it.each(['bare.git', 'project/.git'])('names what a worktree of the bare repository %s holds, with no archive folder', async folder => {
    const tree = bareWorktree(folder);

    expect(await findOldProjectData(tree, home)).toMatchObject({
      entryFolders: [join(tree, '.devflow/curation')],
      archiveFolder: null,
      rawTurnFiles: [join(tree, '.devflow/curation/.pending-turns.jsonl'), join(tree, '.devflow/memory/.pending-turns.jsonl')],
    });
  });

  it('looks beside a bare .git when that folder has a .devflow folder', async () => {
    const tree = bareWorktree('project/.git');
    const project = join(base, 'project');
    put(project, '.devflow/curation/pitfalls.md');
    put(project, '.devflow/curation/.pending-turns.jsonl');

    expect(await findOldProjectData(tree, home)).toMatchObject({
      entryFolders: [join(project, '.devflow/curation')],
      archiveFolder: null,
      rawTurnFiles: [join(project, '.devflow/curation/.pending-turns.jsonl'), join(tree, '.devflow/memory/.pending-turns.jsonl')],
    });
  });

  it.each([
    { state: 'holds entries', file: 'decisions.md', archive: 'curation' },
    { state: 'holds no entry file', file: 'decisions-ledger.jsonl', archive: 'learning' },
  ])('gives the archive folder when curation/ $state', async ({ file, archive }) => {
    const root = repository('repo');
    put(root, `.devflow/curation/${file}`);
    put(root, '.devflow/learning/pitfalls.md');

    const data = await findOldProjectData(root, home);

    expect(data?.archiveFolder).toBe(join(root, '.devflow', archive));
  });

  it.each([
    { thing: 'a link', arrange: (path: string) => symlinkSync(home, path) },
    { thing: 'a file', arrange: (path: string) => writeFileSync(path, 'x\n') },
  ])('does not look in a linked worktree when the main checkout has $thing at .devflow', async ({ arrange }) => {
    const root = repository('repo');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(root, 'worktree', 'add', '-q', join(base, 'tree'));
    put(join(base, 'tree'), '.devflow/curation/decisions.md');
    arrange(join(root, '.devflow'));

    const data = await findOldProjectData(join(base, 'tree'), home);

    expect(data).toMatchObject({ entryFolders: [], archiveFolder: null });
  });
});

describe('findOldProjectData with other git output', () => {
  const writeFakeExecutable = useWarmFakeExecutables();
  const echo = '--path-format=absolute';
  afterEach(() => vi.unstubAllEnvs());

  /** Put a `git` first on PATH that prints these lines and lists no tracked file. */
  function fakeGit(revParse: readonly string[], worktreeList: readonly string[] = []): void {
    const bin = join(base, 'bin');
    mkdirSync(bin);
    const print = (lines: readonly string[]) => `printf '%s\\n' ${lines.map(line => `'${line}'`).join(' ')}`;
    writeFakeExecutable(join(bin, 'git'), [
      '#!/bin/bash',
      `if [ "$1" = rev-parse ]; then ${print(revParse)}; fi`,
      `if [ "$3" = worktree ]; then ${print(worktreeList)}; fi`,
      '',
    ].join('\n'));
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`);
  }

  it('looks in the current checkout with git before 2.31, with no archive folder', async () => {
    const tree = join(base, 'tree');
    for (const file of ['curation/decisions.md', 'curation/.pending-turns.jsonl', 'memory/.pending-turns.jsonl']) {
      put(tree, `.devflow/${file}`);
    }
    fakeGit([echo, tree, join(base, 'repo/.git/worktrees/tree'), join(base, 'repo/.git')]);

    expect(await findOldProjectData(tree, home)).toEqual({
      mainRoot: tree,
      entryFolders: [join(tree, '.devflow/curation')],
      archiveFolder: null,
      rawTurnFiles: [join(tree, '.devflow/curation/.pending-turns.jsonl'), join(tree, '.devflow/memory/.pending-turns.jsonl')],
    });
  });

  it.each([
    { output: 'an echo with a relative top folder', revParse: [echo, 'repo', '/r/.git', '.git'] },
    { output: 'an echo with one line too few', revParse: [echo, '/r', '/r/.git'] },
    { output: 'an echo with one line too many', revParse: [echo, '/r', 'x', '/r/.git', '.git'] },
    {
      output: 'a worktree list with neither HEAD nor bare on its second line',
      revParse: ['/r', '/m/.git/worktrees/r', '/m/.git'],
      worktreeList: ['worktree /m', 'n'],
    },
  ])('gives no project for $output', async ({ revParse, worktreeList }) => {
    fakeGit(revParse, worktreeList);

    expect(await findOldProjectData(base, home)).toBeNull();
  });
});

describe('archiveStanding', () => {
  function context(platformRuns: boolean, policy: 'allowed' | 'forbidden' | 'unreadable'): ArchiveContext {
    const real = loadArchiveContext(join(home, '.devflow'), base);
    if (real === undefined) throw new Error('no archive scripts');
    return {
      ...real,
      runtime: {
        ...real.runtime,
        checkArchivePlatform: () => platformRuns ? { ok: true, value: undefined } : { ok: false, error: 'UNSUPPORTED_PLATFORM' },
      },
      setup: {
        ...real.setup,
        readArchiveProjectPolicy: () => policy === 'unreadable'
          ? { ok: false, error: 'PROJECT_CONFIG_INVALID' }
          : { ok: true, value: policy },
      },
    };
  }

  it.each([
    { platformRuns: true, policy: 'allowed' as const, standing: 'off' },
    { platformRuns: false, policy: 'allowed' as const, standing: 'unknown' },
    { platformRuns: false, policy: 'forbidden' as const, standing: 'forbidden' },
    { platformRuns: true, policy: 'unreadable' as const, standing: 'unknown' },
  ])('is $standing with platform support $platformRuns and settings $policy', ({ platformRuns, policy, standing }) => {
    const root = repository('repo');

    expect(archiveStanding(context(platformRuns, policy), root)).toBe(standing);
  });
});

describe('the blocks on old data', () => {
  const folder = '/work/a\u001b[2Jb\nc/.devflow/curation';

  it('gives no command when none can be promised', () => {
    const [line] = formatOldEntries({ entryFolders: ['/p/.devflow/curation'], archiveFolder: '/p/.devflow/curation' }, 'unknown');

    expect(line.message).toBe('Your old entries stay in /p/.devflow/curation. Devflow no longer reads them.');
  });

  it('prints no control character of a folder name', () => {
    const lines = [
      ...formatOldEntries({ entryFolders: [folder], archiveFolder: folder }, 'off'),
      ...formatRawTurns([`${folder}/.pending-turns.jsonl`]),
    ];
    const text = lines.map(line => line.message).join('|');

    expect(text).toContain('/work/a?[2Jb?c/.devflow/curation');
    expect(text).not.toContain('\u001b');
    expect(text).not.toContain('b\nc');
  });

  it('prints nothing without old data', () => {
    expect([...formatOldEntries({ entryFolders: [], archiveFolder: null }, 'off'), ...formatRawTurns([])]).toEqual([]);
  });
});
