/**
 * The cases of the old project data that an init run does not reach in the test suite: a
 * repository at HOME, a bare repository, a platform without the archive, settings that can
 * not be read and a folder name with control characters.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { archiveStanding, loadArchiveContext, type ArchiveContext } from '../src/cli/commands/archive.js';
import { formatOldEntries, formatRawTurns } from '../src/cli/commands/install-report.js';
import { findOldProjectData } from '../src/core/old-project-data.js';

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

  it('gives no project from a worktree of a bare repository', async () => {
    const source = repository('source');
    git(source, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(base, 'clone', '-q', '--bare', source, 'bare.git');
    git(join(base, 'bare.git'), 'worktree', 'add', '-q', join(base, 'tree'));

    expect(await findOldProjectData(join(base, 'tree'), home)).toBeNull();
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
