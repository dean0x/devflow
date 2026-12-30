// tests/core/tracked-areas-runners.test.ts
//
// The two runners of the tracked-areas check give one answer on real repositories:
// hooks/lib/tracked-areas.cjs itself and probeTrackedArea (src/core/tracked-areas.ts).
// The uninstall cleanup keeps the folders that the leaf's pathspecs name.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { git, initGitRepo, trackInGit } from '../decisions/curation-fixtures.js';
import { CURATION_DIR_NAME, LEGACY_NAMES, getMemoryDir } from '../../src/core/project-paths.js';
import { probeTrackedArea } from '../../src/core/tracked-areas.js';
import { partitionProjectData } from '../../src/cli/commands/uninstall.js';

type Answer = 'tracked' | 'untracked' | 'unknown';
type Area = 'curation' | 'memory';
type Env = Record<string, string>;

interface Leaf {
  AREA_PATHSPECS: Readonly<Record<Area, readonly string[]>>;
  inspectTrackedArea(root: unknown, area: unknown): { answer: Answer; cause: string | null };
}

const LEAF_PATH = path.resolve(import.meta.dirname, '../../src/assets/scripts/hooks/lib/tracked-areas.cjs');
const leaf = createRequire(import.meta.url)(LEAF_PATH) as Leaf;

const AREAS: readonly Area[] = ['curation', 'memory'];
const LIGATURE = '\u{FB02}';
const BACKUP_SUFFIX = '20261001T000001Z-00000001';
const BACKUP = `${LEGACY_NAMES.backupPrefix}${BACKUP_SUFFIX}`;

/** The answers a fixture expects, per area. */
type Expected = Readonly<Record<Area, Answer>>;
const answers = (curation: Answer, memory: Answer): Expected => ({
  curation,
  memory,
});
const ALL_TRACKED = answers('tracked', 'tracked');
const ALL_UNTRACKED = answers('untracked', 'untracked');
const ALL_UNKNOWN = answers('unknown', 'unknown');
const CURATION_ONLY = answers('tracked', 'untracked');
const MEMORY_ONLY = answers('untracked', 'tracked');

interface Fixture {
  readonly name: string;
  readonly expected: Expected;
  /** Build the project; `root` is the project directory, `tmp` the scratch folder around it. */
  setup(root: string, tmp: string): void;
  /** The root to ask about, when it is not the project directory itself. */
  rootOf?(root: string, tmp: string): string;
  /** The environment the runners run under, on top of the process environment. */
  env?(tmp: string): Env;
}

describe('the leaf and the TypeScript runner agree', { timeout: 120_000 }, () => {
  let tmp: string;
  let root: string;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tracked-area-parity-')));
    root = path.join(tmp, 'project');
    fs.mkdirSync(root);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // --- fixtures ---

  const write = (rel: string, content = 'content of the repository\n'): void => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  const commitFiles = (files: readonly string[]): void => {
    initGitRepo(root);
    for (const rel of files) write(rel);
    trackInGit(root, files);
    git(root, ['commit', '-q', '-m', 'files']);
  };
  const trackGitlink = (rel: string): void => {
    const sha = git(root, ['rev-parse', 'HEAD']);
    git(root, ['update-index', '--add', '--cacheinfo', `160000,${sha},${rel}`]);
  };
  /** Many tracked entries below `folder`: the listing is longer than the leaf's output cap. */
  const trackMany = (folder: string): void => {
    initGitRepo(root);
    const blob = git(root, ['hash-object', '-w', '--stdin']);
    const lines = Array.from({ length: 400 }, (_, i) => `100644 ${blob}\t${folder}/entry-with-a-long-name-${String(i).padStart(4, '0')}.txt`);
    execIndexInfo(lines);
  };
  const execIndexInfo = (lines: readonly string[]): void => {
    const run = spawnSync('git', ['update-index', '--add', '--index-info'], { cwd: root, input: lines.join('\n') + '\n', encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
  };
  const noGitBin = (): string => {
    const bin = path.join(tmp, 'node-only-bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.symlinkSync(process.execPath, path.join(bin, 'node'));
    return bin;
  };
  const failingGitBin = (): string => {
    const bin = noGitBin();
    const failing = ['/usr/bin/false', '/bin/false'].find(candidate => fs.existsSync(candidate)) as string;
    fs.symlinkSync(failing, path.join(bin, 'git'));
    return bin;
  };

  const FIXTURES: readonly Fixture[] = [
    { name: 'no .git entry, folders on disk', expected: ALL_UNTRACKED, setup: () => { write(`.devflow/${CURATION_DIR_NAME}/a.txt`); write('.devflow/memory/a.txt'); } },
    { name: 'a repository that tracks nothing in the folders, which stand on disk', expected: ALL_UNTRACKED, setup: () => { initGitRepo(root, { 'README.md': 'x\n', '.devflow/project.json': '{}\n' }); write(`.devflow/${CURATION_DIR_NAME}/a.txt`); write('.devflow/memory/a.txt'); } },
    { name: 'a committed file below the curation folder', expected: CURATION_ONLY, setup: () => commitFiles([`.devflow/${CURATION_DIR_NAME}/note.txt`]) },
    { name: 'a committed file below the old ledger folder', expected: CURATION_ONLY, setup: () => commitFiles([`.devflow/${LEGACY_NAMES.folder}/note.txt`]) },
    { name: 'a committed file below a backup folder', expected: CURATION_ONLY, setup: () => commitFiles([`.devflow/${BACKUP}/note.txt`]) },
    { name: 'a committed file below the memory folder', expected: MEMORY_ONLY, setup: () => commitFiles(['.devflow/memory/note.txt']) },
    { name: 'a file staged and not committed (memory)', expected: MEMORY_ONLY, setup: () => { initGitRepo(root, { 'README.md': 'x\n' }); write('.devflow/memory/note.txt'); trackInGit(root, ['.devflow/memory/note.txt']); } },
    { name: 'a committed file deleted from the work tree (curation)', expected: CURATION_ONLY, setup: () => { commitFiles([`.devflow/${CURATION_DIR_NAME}/note.txt`]); fs.rmSync(path.join(root, '.devflow'), { recursive: true, force: true }); } },
    { name: 'a skip-worktree file (memory)', expected: MEMORY_ONLY, setup: () => { commitFiles(['.devflow/memory/note.txt']); git(root, ['update-index', '--skip-worktree', '--', '.devflow/memory/note.txt']); } },
    { name: 'a gitlink at the curation folder', expected: CURATION_ONLY, setup: () => { initGitRepo(root, { 'README.md': 'x\n' }); trackGitlink(`.devflow/${CURATION_DIR_NAME}`); } },
    { name: 'a gitlink at the memory folder', expected: MEMORY_ONLY, setup: () => { initGitRepo(root, { 'README.md': 'x\n' }); trackGitlink('.devflow/memory'); } },
    { name: 'a tracked link at the memory folder', expected: MEMORY_ONLY, setup: () => { initGitRepo(root, { 'README.md': 'x\n' }); fs.mkdirSync(path.join(root, '.devflow')); fs.symlinkSync('shared', path.join(root, '.devflow', 'memory')); git(root, ['add', '-f', '--', '.devflow/memory']); } },
    { name: 'the .devflow entry as a tracked link', expected: ALL_TRACKED, setup: () => { initGitRepo(root, { 'README.md': 'x\n' }); fs.symlinkSync('shared', path.join(root, '.devflow')); git(root, ['add', '-f', '--', '.devflow']); } },
    { name: 'the .devflow entry as a tracked plain file', expected: ALL_TRACKED, setup: () => commitFiles(['.devflow']) },
    { name: 'the .DEVFLOW entry as a tracked plain file', expected: ALL_TRACKED, setup: () => commitFiles(['.DEVFLOW']) },
    { name: 'the .dev(fl ligature)ow entry as a tracked plain file', expected: ALL_TRACKED, setup: () => commitFiles([`.dev${LIGATURE}ow`]) },
    { name: 'an upper-case spelling of a curation file', expected: CURATION_ONLY, setup: () => commitFiles([`.DEVFLOW/${CURATION_DIR_NAME.toUpperCase()}/NOTE.TXT`]) },
    { name: 'the ligature spelling of a memory file', expected: MEMORY_ONLY, setup: () => commitFiles([`.dev${LIGATURE}ow/memory/note.txt`]) },
    { name: 'an empty .git entry', expected: ALL_UNKNOWN, setup: () => { fs.mkdirSync(path.join(root, '.git')); } },
    { name: 'git is not on the PATH', expected: ALL_UNKNOWN, setup: () => commitFiles(['.devflow/memory/note.txt']), env: () => ({ PATH: noGitBin() }) },
    { name: 'git exits non-zero', expected: ALL_UNKNOWN, setup: () => commitFiles(['.devflow/memory/note.txt']), env: () => ({ PATH: failingGitBin() }) },
    {
      name: 'git variables that redirect git, set to nothing real, over a tracked memory folder',
      expected: MEMORY_ONLY,
      setup: () => commitFiles(['.devflow/memory/note.txt']),
      env: () => Object.fromEntries(leaf.GIT_REDIRECT_VARIABLES.map(name => [name, name === 'GIT_ICASE_PATHSPECS' ? '0' : '/nonexistent/redirect'])),
    },
    {
      name: 'an index named in the environment that tracks the memory folder, over a project that tracks nothing',
      expected: ALL_UNTRACKED,
      setup: (_root, scratch) => {
        initGitRepo(root, { 'README.md': 'x\n' });
        const other = path.join(scratch, 'other');
        fs.mkdirSync(other);
        initGitRepo(other);
        fs.mkdirSync(path.join(other, '.devflow', 'memory'), { recursive: true });
        fs.writeFileSync(path.join(other, '.devflow', 'memory', 'a.txt'), 'x\n');
        git(other, ['add', '-f', '.devflow/memory/a.txt']);
      },
      env: scratch => ({ GIT_INDEX_FILE: path.join(scratch, 'other', '.git', 'index') }),
    },
    {
      name: 'literal pathspecs forced in the environment, over a tracked memory folder in the upper-case spelling',
      expected: MEMORY_ONLY,
      setup: () => commitFiles(['.DEVFLOW/MEMORY/note.txt']),
      env: () => ({ GIT_LITERAL_PATHSPECS: '1' }),
    },
    { name: 'a listing longer than the output cap, in the memory folder', expected: MEMORY_ONLY, setup: () => trackMany('.devflow/memory') },
    { name: 'a listing longer than the output cap, in the curation folder', expected: CURATION_ONLY, setup: () => trackMany(`.devflow/${CURATION_DIR_NAME}`) },
    { name: 'a root that is not an absolute path', expected: ALL_UNKNOWN, setup: () => commitFiles(['.devflow/memory/note.txt']), rootOf: () => 'project' },
    {
      name: 'a folder above the root whose name holds a colon',
      expected: ALL_UNKNOWN,
      setup: (_root, scratch) => {
        const colon = path.join(scratch, 'a:b');
        fs.mkdirSync(colon);
        fs.renameSync(root, path.join(colon, 'project'));
        root = path.join(colon, 'project');
        commitFiles(['.devflow/memory/note.txt']);
      },
    },
    {
      name: 'a root reached through a link, over a tracked memory folder',
      expected: MEMORY_ONLY,
      setup: (_root, scratch) => {
        commitFiles(['.devflow/memory/note.txt']);
        fs.symlinkSync(root, path.join(scratch, 'link'));
      },
      rootOf: (_root, scratch) => path.join(scratch, 'link'),
    },
    {
      name: 'an empty .git entry at a root inside another repository',
      expected: ALL_UNKNOWN,
      setup: (_root, scratch) => {
        const outer = path.join(scratch, 'outer');
        fs.mkdirSync(outer);
        initGitRepo(outer, { 'README.md': 'x\n' });
        fs.mkdirSync(path.join(outer, 'inner', '.git'), { recursive: true });
        root = path.join(outer, 'inner');
      },
    },
    {
      name: 'a linked worktree whose checkout holds a tracked memory folder',
      expected: MEMORY_ONLY,
      setup: (_root, scratch) => {
        initGitRepo(root, { 'README.md': 'x\n' });
        write('.devflow/memory/note.txt');
        git(root, ['add', '-f', '--', '.devflow/memory/note.txt']);
        git(root, ['commit', '-q', '-m', 'memory']);
        git(root, ['worktree', 'add', '-q', '--detach', path.join(scratch, 'linked')]);
      },
      rootOf: (_root, scratch) => path.join(scratch, 'linked'),
    },
  ];

  // --- runners ---

  /** Run `fn` with `overrides` set in this process's environment, then put the environment back. */
  function withEnv<T>(overrides: Env, fn: () => T): T {
    const saved = new Map<string, string | undefined>();
    for (const [name, value] of Object.entries(overrides)) {
      saved.set(name, process.env[name]);
      process.env[name] = value;
    }
    try {
      return fn();
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }

  describe.each(FIXTURES.map(fixture => [fixture.name, fixture] as const))('%s', (_name, fixture) => {
    it('gives the expected answer through the leaf and the TypeScript runner', async () => {
      fixture.setup(root, tmp);
      const target = fixture.rootOf ? fixture.rootOf(root, tmp) : root;
      const env = fixture.env ? fixture.env(tmp) : {};

      const fromLeaf = Object.fromEntries(AREAS.map(area => [area, withEnv(env, () => leaf.inspectTrackedArea(target, area).answer)])) as Record<Area, Answer>;
      const fromRunner = {} as Record<Area, Answer>;
      for (const area of AREAS) fromRunner[area] = (await withEnvAsync(env, () => probeTrackedArea(target, area))).answer;

      expect(fromLeaf, 'the leaf').toEqual(fixture.expected);
      expect(fromRunner, 'the TypeScript runner').toEqual(fixture.expected);
    });
  });

  /** withEnv for an async probe: the environment is read when the probe starts, so it is set until the probe settles. */
  async function withEnvAsync<T>(overrides: Env, fn: () => Promise<T>): Promise<T> {
    const saved = new Map<string, string | undefined>();
    for (const [name, value] of Object.entries(overrides)) {
      saved.set(name, process.env[name]);
      process.env[name] = value;
    }
    try {
      return await fn();
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }
});

describe('the folder-to-area maps name the folders the leaf names', () => {
  type DataArea = 'curation' | 'memory';
  const DATA_AREAS: readonly DataArea[] = ['curation', 'memory'];
  const MEMORY_FOLDER = path.basename(getMemoryDir(path.sep));

  /**
   * The folder names the leaf's pathspecs of an area cover under the plain `.devflow`
   * spelling. A glob that ends in `*` is the backup folders: it stands for one backup name.
   */
  function leafFolders(area: DataArea): string[] {
    const names = leaf.AREA_PATHSPECS[area].flatMap(spec => {
      const match = /^:\(icase,(?:literal|glob)\)\.devflow\/(.+?)(?:\/\*\*)?$/.exec(spec);
      if (match === null) return [];
      return [match[1].endsWith('*') ? `${match[1].slice(0, -1)}${BACKUP_SUFFIX}` : match[1]];
    });
    return [...new Set(names)];
  }

  const FOLDERS: ReadonlyArray<readonly [DataArea, string]> = DATA_AREAS.flatMap(area => leafFolders(area).map(name => [area, name] as const));

  it('reads the leaf pathspecs as the curation folder, the old ledger folder, a backup folder and the memory folder', () => {
    expect(leafFolders('curation').sort()).toEqual([CURATION_DIR_NAME, LEGACY_NAMES.folder, BACKUP].sort());
    expect(leafFolders('memory')).toEqual([MEMORY_FOLDER]);
  });

  describe('the uninstall cleanup (projectDataAreaOf, through partitionProjectData)', () => {
    const entryOf = (name: string): { name: string; isDir: boolean } => ({ name, isDir: true });
    const OTHER: Readonly<Record<DataArea, DataArea>> = { curation: 'memory', memory: 'curation' };

    it.each(FOLDERS)('keeps %s/%s when its own area is paused and removes it when only the other area is', (area, name) => {
      for (const spelling of [name, name.toUpperCase()]) {
        const own = partitionProjectData([entryOf(spelling)], new Set([area]));
        expect(own.keepPaused, spelling).toEqual([entryOf(spelling)]);
        expect(own.remove, spelling).toEqual([]);

        const other = partitionProjectData([entryOf(spelling)], new Set([OTHER[area]]));
        expect(other.keepPaused, spelling).toEqual([]);
        expect(other.remove, spelling).toEqual([entryOf(spelling)]);
      }
    });

    it('removes a folder that belongs to no area even when both areas are paused', () => {
      const result = partitionProjectData([entryOf('scratch')], new Set<DataArea>(DATA_AREAS));
      expect(result.keepPaused).toEqual([]);
      expect(result.remove).toEqual([entryOf('scratch')]);
    });
  });
});
