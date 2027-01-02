import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChildProcess, execFile, execFileSync, spawnSync, type ExecFileException } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';
import { getGitRoot, TRUNK_BRANCHES, TRUNK_BRANCH_PREFIXES, isTrunkBranch } from '../src/core/git.js';
import { useSystemProgramPath } from '../src/core/windows-limits.js';
import { managedCliArgs, parseSkillMdBranches, requireBuiltCli, sandboxEnv } from './helpers.js';

vi.mock('child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('child_process')>(),
  execFile: vi.fn(),
}));

const SUBPROCESS_TIMEOUT_MS = 30_000;
const WINDOWS_PROGRAM_SEARCH = 'NoDefaultCurrentDirectoryInExePath';
const mockedExecFile = vi.mocked(execFile);

function mockGitOutput(error: ExecFileException | null, stdout: string): void {
  mockedExecFile.mockImplementation((_file, _args, _options, callback) => {
    callback?.(error, stdout, '');
    return new ChildProcess();
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

beforeEach(() => {
  mockedExecFile.mockReset();
});

// ---------------------------------------------------------------------------
// TRUNK_BRANCHES / isTrunkBranch — canonical list guards
// ---------------------------------------------------------------------------

describe('TRUNK_BRANCHES', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  /**
   * These guards ensure TRUNK_BRANCHES stays in sync with the canonical list
   * in the worktree-support SKILL.md (Protected Branches section).
   *
   * The SKILL.md canonical list: main, master, develop, integration, trunk,
   * release/*, staging, production.
   *
   * TRUNK_BRANCHES covers the exact literals; TRUNK_BRANCH_PREFIXES covers `release/`.
   */

  it('matches SKILL.md literal branches exactly — set equality in both directions', () => {
    const { literals: skillLiterals } = parseSkillMdBranches();
    const trunkSet = new Set(TRUNK_BRANCHES as readonly string[]);
    const skillSet = new Set(skillLiterals);

    // SKILL.md → TRUNK_BRANCHES: every SKILL.md literal must appear in TRUNK_BRANCHES
    for (const name of skillLiterals) {
      expect(
        trunkSet.has(name),
        `TRUNK_BRANCHES is missing '${name}' from SKILL.md canonical list`,
      ).toBe(true);
    }

    // TRUNK_BRANCHES → SKILL.md: every TRUNK_BRANCHES entry must appear in SKILL.md
    for (const name of TRUNK_BRANCHES as readonly string[]) {
      expect(
        skillSet.has(name),
        `TRUNK_BRANCHES has '${name}' but SKILL.md canonical list does not`,
      ).toBe(true);
    }
  });

  it('TRUNK_BRANCH_PREFIXES matches SKILL.md wildcard prefixes exactly — set equality in both directions', () => {
    const { prefixes: skillPrefixes } = parseSkillMdBranches();
    const trunkPrefixSet = new Set(TRUNK_BRANCH_PREFIXES as readonly string[]);
    const skillPrefixSet = new Set(skillPrefixes);

    // SKILL.md → TRUNK_BRANCH_PREFIXES: every SKILL.md wildcard prefix must appear
    for (const prefix of skillPrefixes) {
      expect(
        trunkPrefixSet.has(prefix),
        `TRUNK_BRANCH_PREFIXES is missing '${prefix}' from SKILL.md canonical list`,
      ).toBe(true);
    }

    // TRUNK_BRANCH_PREFIXES → SKILL.md: every entry must appear in SKILL.md
    for (const prefix of TRUNK_BRANCH_PREFIXES as readonly string[]) {
      expect(
        skillPrefixSet.has(prefix),
        `TRUNK_BRANCH_PREFIXES has '${prefix}' but SKILL.md canonical list does not`,
      ).toBe(true);
    }
  });

  it('does NOT contain bare "release" (only the release/ prefix is canonical)', () => {
    expect((TRUNK_BRANCHES as readonly string[]).includes('release')).toBe(false);
  });

  it('does NOT contain "stable" (not in the worktree-support canonical list)', () => {
    expect((TRUNK_BRANCHES as readonly string[]).includes('stable')).toBe(false);
  });
});

describe('isTrunkBranch', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  it('returns true for develop', () => {
    expect(isTrunkBranch('develop')).toBe(true);
  });

  it('returns true for main', () => {
    expect(isTrunkBranch('main')).toBe(true);
  });

  it('returns true for staging', () => {
    expect(isTrunkBranch('staging')).toBe(true);
  });

  it('returns true for production', () => {
    expect(isTrunkBranch('production')).toBe(true);
  });

  it('returns true for release/1.2 (release/ prefix)', () => {
    expect(isTrunkBranch('release/1.2')).toBe(true);
  });

  it('returns true for release/2.0.0 (release/ prefix)', () => {
    expect(isTrunkBranch('release/2.0.0')).toBe(true);
  });

  it('returns false for bare "release" (no trailing slash)', () => {
    expect(isTrunkBranch('release')).toBe(false);
  });

  it('returns false for feat/my-feature', () => {
    expect(isTrunkBranch('feat/my-feature')).toBe(false);
  });

  it('returns false for fix/bug-42', () => {
    expect(isTrunkBranch('fix/bug-42')).toBe(false);
  });

  it('returns false for an empty string', () => {
    expect(isTrunkBranch('')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// getGitRoot
// ---------------------------------------------------------------------------

describe('getGitRoot', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  it('on Windows, devflow starts only programs of the system path', async () => {
    const cwd = homedir();
    const root = join(cwd, 'project');
    mockGitOutput(null, `  ${root}  \n`);

    const result = await getGitRoot(cwd);

    expect(mockedExecFile).toHaveBeenCalledExactlyOnceWith(
      'git', ['rev-parse', '--show-toplevel'], expect.objectContaining({ cwd, timeout: 0 }), expect.any(Function),
    );
    expect(mockedExecFile.mock.calls[0]?.[2]?.shell ?? false).toBe(false);
    expect(result).toBe(root);
  });

  it.each([['not a git repository', 128], ['git not found', 'ENOENT']])('returns null: %s', async (_name, code) => {
    mockGitOutput(Object.assign(new Error('git failed'), { code }), process.cwd());
    expect(await getGitRoot()).toBeNull();
  });

  it.each([['newlines', '/repo\nextra'], ['semicolons', '/repo;extra'], ['&&', '/repo && extra'], ['empty output', '']])(
    'returns null on %s', async (_name, stdout) => {
      mockGitOutput(null, stdout);
      expect(await getGitRoot()).toBeNull();
    },
  );

  it('finds a repository from its root and subfolders', async () => {
    const actual = await vi.importActual<typeof import('child_process')>('child_process');
    mockedExecFile.mockImplementation(actual.execFile);
    const plain = realpathSync.native(mkdtempSync(join(tmpdir(), 'devflow-git-')));
    try {
      const repo = join(plain, 'repo');
      const sub = join(repo, 'sub');
      const space = join(sub, 'with space');
      mkdirSync(space, { recursive: true });
      execFileSync('git', ['init', '-q'], { cwd: repo, env: sandboxEnv(homedir()), timeout: SUBPROCESS_TIMEOUT_MS });

      expect(await getGitRoot(repo)).toBe(repo);
      expect(await getGitRoot(sub)).toBe(repo);
      expect(await getGitRoot(space)).toBe(repo);
      expect(await getGitRoot(plain)).toBeNull();
      expect(await getGitRoot(join(plain, 'missing'))).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

describe('on Windows, devflow starts only programs of the system path', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  it.each([
    ['win32', {}, { [WINDOWS_PROGRAM_SEARCH]: '1' }],
    ['win32', { nodefaultcurrentdirectoryinexepath: '0' }, { nodefaultcurrentdirectoryinexepath: '1' }],
    ['darwin', { [WINDOWS_PROGRAM_SEARCH]: '0' }, { [WINDOWS_PROGRAM_SEARCH]: '0' }],
    ['linux', {}, {}],
  ] satisfies [NodeJS.Platform, NodeJS.ProcessEnv, NodeJS.ProcessEnv][])('%# %s', (platform, input, output) => {
    const env = { ...input, PATH: 'example' };

    useSystemProgramPath(platform, env);
    expect(env).toEqual({ ...output, PATH: 'example' });
  });

  it('CLI', () => {
    const preload = `data:text/javascript,${encodeURIComponent(`
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const write = process.stdout.write;
      process.stdout.write = function (...args) {
        process.stdout.write = write;
        write.call(this, String(process.env.${WINDOWS_PROGRAM_SEARCH}) + '\\n');
        return write.apply(this, args);
      };
    `)}`;
    const result = spawnSync(process.execPath, managedCliArgs(['--import', preload, requireBuiltCli(), 'flags', '--status']), {
      encoding: 'utf-8', env: sandboxEnv(homedir()), timeout: SUBPROCESS_TIMEOUT_MS,
    });

    expect(result.status, result.error?.message ?? result.stderr).toBe(0);
    expect(result.stdout).toContain('Claude Code Flags');
    expect(result.stdout).toMatch(/^1\r?\n/);
  });

  it.runIf(process.platform === 'win32')('starts Git from the system path', () => {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'devflow-git-path-')));
    try {
      const repo = join(home, 'project');
      mkdirSync(join(home, '.claude'));
      mkdirSync(repo);
      execFileSync('git', ['init', '-q'], { cwd: repo, env: sandboxEnv(home), timeout: SUBPROCESS_TIMEOUT_MS });
      copyFileSync(process.execPath, join(repo, 'git.exe'));

      for (const [command, option] of [['init', '--recommended'], ['uninstall', '--yes']]) {
        const trace = join(home, `${command}-git.jsonl`);
        const result = spawnSync(process.execPath, managedCliArgs([requireBuiltCli(), command, option]), {
          cwd: repo, encoding: 'utf8', input: '', timeout: SUBPROCESS_TIMEOUT_MS,
          env: sandboxEnv(home, { GIT_TRACE2_EVENT: trace }),
        });
        expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
        expect(existsSync(trace), `${command} did not start Git`).toBe(true);
        expect(readFileSync(trace, 'utf8')).toMatch(/"event":"start"[^\n]+"rev-parse","--show-toplevel"/);
      }
    } finally {
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 120_000);
});
