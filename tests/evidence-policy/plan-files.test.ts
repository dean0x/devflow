/**
 * tests/evidence-policy/plan-files.test.ts
 *
 * Suite for src/assets/scripts/plan-files.cjs: the three checks a plan run makes before
 * agents pass report files by path (`claim`, `check <path>`, `hash <file>`), and the check of
 * a written design file (`forecast <file>`). The git half
 * of the answer is resolve-settings.cjs's own (gitToplevel), so this suite holds the script
 * to what it adds:
 *
 *   - `claim` makes a stamp-only run folder, one folder at a time, and refuses a linked or
 *     tracked plan folder, a root with a character the paths refuse, and any argument;
 *   - `check` accepts one new file name in a claimed folder and refuses every other path:
 *     relative, dotted, outside the plan folder, badly named, existing, tracked (in any
 *     spelling a case-folding file system opens), linked, in a run folder no claim made,
 *     under a root that is not its own git toplevel;
 *   - `check` fails closed with exit 4 when git does not answer, or its listing overflows;
 *   - `hash` prints the sha256 of a regular file (one of exactly the size bound included) and
 *     refuses a link, a folder, a FIFO and a huge file, and a link put in place after its lstat;
 *   - `forecast` accepts a design file whose first section is its Overview and whose Implementation Plan section ends with its one
 *     Size forecast total line, with per-PR lines before it; it refuses a missing or misplaced Overview and a missing,
 *     misplaced or misshapen total line, and names both defects on one line when both occur;
 *   - `locate` and `collect --head` judge a finding's file and line in one real commit, never in the working tree;
 *   - every failure is closed: nothing on stdout, one reason line on stderr, a non-zero exit;
 *   - the boundary: main() never throws, runs git by argv with no shell and no time limit,
 *     and the boundary prints only a line that passes the grammar.
 *
 * Real git in temp folders for the path rules; an injected clock and exec for the rest.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { createHash } from 'crypto';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { childTestTimeout, makeFifo, realGit, runResolver, scopedEnv, scriptedExec, type ExecFn, type ScriptedCall } from './scripted-shim.js';

const PLAN_SCRIPT = path.resolve(import.meta.dirname, '../../src/assets/scripts/plan-files.cjs');

interface Outcome {
  readonly code: number;
  readonly line: string;
}

interface Deps {
  readonly exec?: ExecFn;
  readonly now?: () => Date;
  readonly cwd?: string;
  readonly machineDir?: string;
  readonly sessionId?: string;
}

interface PlanScript {
  readonly EXIT_CODES: Readonly<Record<'OK' | 'USAGE' | 'REFUSED' | 'INTERNAL_ERROR', number>>;
  readonly OUTPUT_RE: RegExp;
  readonly main: (argv: readonly string[], deps?: Deps) => Outcome;
  readonly settleOutcome: (outcome: unknown, operation?: string) => Outcome;
}

const planScript = createRequire(import.meta.url)(PLAN_SCRIPT) as PlanScript;

const STAMP_RE = /^\d{4}-\d{2}-\d{2}_\d{4}(?:\d{2})?$/;
const TOPLEVEL_ARGV = ['rev-parse', '--show-toplevel'];
/**
 * The plan folder in every spelling a case-folding file system opens as `.devflow/docs/plan`:
 * git's `icase` folds ASCII letters, and APFS also folds U+FB02 to "fl" and U+017F to "s".
 */
const PLAN_LISTING_PATHSPECS = [
  ':(icase,literal).devflow/docs/plan',
  ':(icase,literal).devflow/doc\u{17F}/plan',
  ':(icase,literal).dev\u{FB02}ow/docs/plan',
  ':(icase,literal).dev\u{FB02}ow/doc\u{17F}/plan',
];
const LS_FILES_ARGV = ['--no-literal-pathspecs', '-c', 'core.fsmonitor=false', 'ls-files', '-z', '--', ...PLAN_LISTING_PATHSPECS];

describe('plan-files.cjs on real git', { timeout: 60_000 }, () => {
  let base: string;
  let home: string;
  let outside: string;
  let emptyBin: string;
  let counter = 0;

  const run = (args: readonly string[], cwd: string) => runResolver({ home, args, cwd, script: PLAN_SCRIPT });

  const initRepo = (dir: string): void => {
    fs.mkdirSync(dir, { recursive: true });
    realGit(dir, home, ['init', '-q']);
    realGit(dir, home, ['commit', '-q', '--allow-empty', '-m', 'init']);
  };

  /** A new repository, so no test sees another's folders. */
  const freshRepo = (name = 'repo'): string => {
    const dir = path.join(base, `${name}-${counter++}`);
    initRepo(dir);
    return dir;
  };

  const claimIn = (repo: string): string => {
    const r = run(['claim'], repo);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const runDir = /^RUN_DIR=(.+)\n$/.exec(r.stdout)?.[1] ?? '';
    expect(runDir).not.toBe('');
    return runDir;
  };

  const expectClosed = (r: { stdout: string; stderr: string; status: number | null }, status: number): void => {
    expect(r.stdout).toBe('');
    expect(r.status).toBe(status);
    expect(r.stderr.trimEnd().split('\n'), r.stderr).toHaveLength(1);
    expect(r.stderr).toMatch(/^plan-files: /);
  };

  beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-files-')));
    home = path.join(base, 'home');
    fs.mkdirSync(path.join(home, '.devflow'), { recursive: true });
    outside = path.join(base, 'outside');
    fs.mkdirSync(outside);
    emptyBin = path.join(base, 'empty-bin');
    fs.mkdirSync(emptyBin);
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  /** A new empty folder that no other test writes in, for an assertion that nothing was made there. */
  const emptyFolder = (): string => fs.mkdtempSync(path.join(base, 'empty-'));

  describe('claim', () => {
    it('makes the stamp folder under the plan folder from a subdirectory and prints its path', () => {
      const repo = freshRepo();
      const sub = path.join(repo, 'packages', 'app');
      fs.mkdirSync(sub, { recursive: true });
      const r = run(['claim'], sub);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      const runDir = /^RUN_DIR=(.+)\n$/.exec(r.stdout)?.[1] ?? '';
      expect(path.dirname(runDir)).toBe(path.join(repo, '.devflow', 'docs', 'plan'));
      expect(path.basename(runDir)).toMatch(STAMP_RE);
      for (const dir of [path.join(repo, '.devflow'), path.join(repo, '.devflow', 'docs'), path.dirname(runDir), runDir]) {
        expect(fs.lstatSync(dir).isDirectory(), dir).toBe(true);
      }
    });

    it('keeps folders that already exist and adds the stamp folder beside the others', () => {
      const repo = freshRepo();
      const first = claimIn(repo);
      fs.writeFileSync(path.join(first, 'explore-1.md'), 'kept\n');
      const second = path.join(path.dirname(first), '2000-01-01_0000');
      fs.mkdirSync(second);
      const third = claimIn(repo);
      expect(fs.readFileSync(path.join(first, 'explore-1.md'), 'utf8')).toBe('kept\n');
      expect(fs.existsSync(second)).toBe(true);
      expect(path.dirname(third)).toBe(path.dirname(first));
    });

    it('refuses any argument', () => {
      const repo = freshRepo();
      const r = run(['claim', 'my title'], repo);
      expectClosed(r, 1);
      expect(fs.existsSync(path.join(repo, '.devflow'))).toBe(false);
    });

    it('refuses outside a git repository and makes nothing', () => {
      const bare = emptyFolder();
      expectClosed(run(['claim'], bare), 2);
      expect(fs.readdirSync(bare)).toEqual([]);
    });

    it.each([
      ['.devflow', (repo: string, target: string) => fs.symlinkSync(target, path.join(repo, '.devflow'))],
      ['docs', (repo: string, target: string) => {
        fs.mkdirSync(path.join(repo, '.devflow'));
        fs.symlinkSync(target, path.join(repo, '.devflow', 'docs'));
      }],
      ['plan', (repo: string, target: string) => {
        fs.mkdirSync(path.join(repo, '.devflow', 'docs'), { recursive: true });
        fs.symlinkSync(target, path.join(repo, '.devflow', 'docs', 'plan'));
      }],
    ])('refuses a linked %s folder and writes nothing through the link', (_label, link) => {
      const repo = freshRepo();
      const linked = emptyFolder();
      link(repo, linked);
      expectClosed(run(['claim'], repo), 2);
      expect(fs.readdirSync(linked)).toEqual([]);
    });

    it('refuses a plan folder that git tracks', () => {
      const repo = freshRepo();
      const tracked = path.join(repo, '.devflow', 'docs', 'plan', '2000-01-01_0000');
      fs.mkdirSync(tracked, { recursive: true });
      fs.writeFileSync(path.join(tracked, 'explore-1.md'), 'x\n');
      realGit(repo, home, ['add', '-f', '.devflow/docs/plan']);
      realGit(repo, home, ['commit', '-q', '-m', 'track']);
      const r = run(['claim'], repo);
      expectClosed(r, 2);
      expect(fs.readdirSync(path.dirname(tracked))).toEqual(['2000-01-01_0000']);
    });

    it.each([
      ['a single quote', "it's a repo"],
      ['a tab', 'tab\there'],
      ['a dollar sign', 'cost$repo'],
    ])('refuses a checkout root with %s in its path', (_label, name) => {
      const repo = path.join(base, `${name}-${counter++}`);
      initRepo(repo);
      expectClosed(run(['claim'], repo), 2);
      expect(fs.existsSync(path.join(repo, '.devflow'))).toBe(false);
    });
  });

  describe('claim with an injected clock', () => {
    let errors: ReturnType<typeof vi.spyOn>;

    afterEach(() => {
      errors.mockRestore();
    });

    const quiet = (): string[] => {
      const lines: string[] = [];
      errors = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
        lines.push(String(chunk));
        return true;
      });
      return lines;
    };

    it('names the minute, then the second on a clash, and fails closed on a second clash', () => {
      const lines = quiet();
      const repo = freshRepo();
      const now = (): Date => new Date(2026, 10, 8, 14, 5, 30);
      const planDir = path.join(repo, '.devflow', 'docs', 'plan');
      const argv = ['node', 'plan-files.cjs', 'claim'];

      expect(planScript.main(argv, { now, cwd: repo })).toEqual({ code: 0, line: `RUN_DIR=${planDir}/2026-11-08_1405` });
      expect(planScript.main(argv, { now, cwd: repo })).toEqual({ code: 0, line: `RUN_DIR=${planDir}/2026-11-08_140530` });
      expect(lines).toEqual([]);

      expect(planScript.main(argv, { now, cwd: repo })).toEqual({ code: 4, line: '' });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^plan-files: /);
      expect(fs.readdirSync(planDir).sort()).toEqual(['2026-11-08_1405', '2026-11-08_140530']);
    });

    it('pads every part of the stamp', () => {
      quiet();
      const repo = freshRepo();
      const now = (): Date => new Date(2026, 0, 2, 3, 4, 5);
      const out = planScript.main(['node', 'plan-files.cjs', 'claim'], { now, cwd: repo });
      expect(out.line.endsWith('/2026-01-02_0304')).toBe(true);
    });

    it('fails closed, and makes nothing, when the clock gives no usable date', () => {
      const lines = quiet();
      const repo = freshRepo();
      const now = (): Date => new Date(Number.NaN);
      expect(planScript.main(['node', 'plan-files.cjs', 'claim'], { now, cwd: repo })).toEqual({ code: 4, line: '' });
      expect(lines).toHaveLength(1);
      expect(fs.existsSync(path.join(repo, '.devflow'))).toBe(false);
    });
  });

  describe('claim of a reviews, bug-analysis or research run folder', () => {
    /** Claim `family`/`slug` in `repo` and return the printed run folder. */
    const claimFamily = (repo: string, family: string, slug: string): string => {
      const r = run(['claim', family, slug], repo);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      const runDir = /^RUN_DIR=(.+)\n$/.exec(r.stdout)?.[1] ?? '';
      expect(runDir).not.toBe('');
      return runDir;
    };

    it.each([
      ['reviews', 'feat-12-login.v2_x'],
      ['bug-analysis', 'Feature-X'],
      ['research', 'jwt-auth-2'],
    ])('makes a %s stamp folder under the slug folder and prints its path', (family, slug) => {
      const repo = freshRepo();
      const sub = path.join(repo, 'packages');
      fs.mkdirSync(sub);
      const runDir = claimFamily(sub, family, slug);
      expect(path.dirname(runDir)).toBe(path.join(repo, '.devflow', 'docs', family, slug));
      expect(path.basename(runDir)).toMatch(STAMP_RE);
      expect(fs.lstatSync(runDir).isDirectory()).toBe(true);
    });

    it.each(['reviews', 'bug-analysis', 'research'])('outside a git checkout, claims a %s folder under the working folder', family => {
      const bare = emptyFolder();
      const r = run(['claim', family, 'jwt'], bare);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      const runDir = /^RUN_DIR=(.+)\n$/.exec(r.stdout)?.[1] ?? '';
      expect(path.dirname(runDir)).toBe(path.join(bare, '.devflow', 'docs', family, 'jwt'));
      expect(path.basename(runDir)).toMatch(STAMP_RE);
      expect(fs.lstatSync(runDir).isDirectory()).toBe(true);
    });

    it('outside a git checkout, still refuses a linked folder and writes nothing through the link', () => {
      const bare = emptyFolder();
      const linked = emptyFolder();
      fs.symlinkSync(linked, path.join(bare, '.devflow'));
      expectClosed(run(['claim', 'research', 'jwt'], bare), 2);
      expect(fs.readdirSync(linked)).toEqual([]);
    });

    it('outside a git checkout, the plan and design claims still refuse and make nothing', () => {
      const bare = emptyFolder();
      expectClosed(run(['claim'], bare), 2);
      expectClosed(run(['claim', 'design'], bare), 2);
      expect(fs.readdirSync(bare)).toEqual([]);
    });

    it('accepts a folder that git tracks, unlike the plan folder', () => {
      const repo = freshRepo();
      const tracked = path.join(repo, '.devflow', 'docs', 'research', 'jwt', '2000-01-01_0000');
      fs.mkdirSync(tracked, { recursive: true });
      fs.writeFileSync(path.join(tracked, 'codebase.md'), 'x\n');
      realGit(repo, home, ['add', '-f', '.devflow/docs/research']);
      realGit(repo, home, ['commit', '-q', '-m', 'track']);
      const runDir = claimFamily(repo, 'research', 'jwt');
      expect(path.dirname(runDir)).toBe(path.dirname(tracked));
    });

    it.each([
      ['.devflow', ['.devflow']],
      ['docs', ['.devflow', 'docs']],
      ['family', ['.devflow', 'docs', 'reviews']],
      ['slug', ['.devflow', 'docs', 'reviews', 'main']],
    ])('refuses a linked %s folder and writes nothing through the link', (_label, parts) => {
      const repo = freshRepo();
      const linked = emptyFolder();
      const at = path.join(repo, ...parts);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.symlinkSync(linked, at);
      expectClosed(run(['claim', 'reviews', 'main'], repo), 2);
      expect(fs.readdirSync(linked)).toEqual([]);
    });

    it.each([
      ['reviews', '..'],
      ['reviews', '.'],
      ['reviews', 'a/b'],
      ['reviews', "it's"],
      ['bug-analysis', 'cost$x'],
      ['bug-analysis', ''],
      ['bug-analysis', 'x'.repeat(201)],
      ['research', 'Upper-case'],
      ['research', 'my title'],
      ['research', 'jwt.auth'],
      ['research', 'x'.repeat(51)],
    ])('refuses the %s slug %j and makes nothing', (family, slug) => {
      const repo = freshRepo();
      expectClosed(run(['claim', family, slug], repo), 2);
      expect(fs.existsSync(path.join(repo, '.devflow'))).toBe(false);
    });

    it.each([
      [['claim', 'plan', 'x']],
      [['claim', 'reviews']],
      [['claim', 'unknown', 'x']],
      [['claim', 'research', 'a', 'b']],
      [['claim', 'design', 'x']],
    ])('refuses the argument list %j as a usage error', args => {
      const repo = freshRepo();
      expectClosed(run(args, repo), 1);
      expect(fs.existsSync(path.join(repo, '.devflow'))).toBe(false);
    });

    it('names the minute, then the second on a clash, with an injected clock', () => {
      const errors = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        const repo = freshRepo();
        const now = (): Date => new Date(2026, 10, 8, 14, 5, 30);
        const argv = ['node', 'plan-files.cjs', 'claim', 'bug-analysis', 'main'];
        const dir = path.join(repo, '.devflow', 'docs', 'bug-analysis', 'main');
        expect(planScript.main(argv, { now, cwd: repo })).toEqual({ code: 0, line: `RUN_DIR=${dir}/2026-11-08_1405` });
        expect(planScript.main(argv, { now, cwd: repo })).toEqual({ code: 0, line: `RUN_DIR=${dir}/2026-11-08_140530` });
        expect(planScript.main(argv, { now, cwd: repo })).toEqual({ code: 4, line: '' });
      } finally {
        errors.mockRestore();
      }
    });
  });

  describe('claim design and check of a design file', () => {
    const DESIGN_NAMES = ['42-jwt-auth.2026-04-07_1430.md', 'multi-jwt-auth.2026-04-07_1430.md', 'PROJ-7-x.2026-04-07_143005.md', 'untitled.2026-04-07_1430.md'];

    const claimDesign = (repo: string): string => {
      const r = run(['claim', 'design'], repo);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      const dir = /^DIR=(.+)\n$/.exec(r.stdout)?.[1] ?? '';
      expect(dir).toBe(path.join(repo, '.devflow', 'docs', 'design'));
      return dir;
    };

    it('makes the design folder, keeps it on a second claim, and prints its path', () => {
      const repo = freshRepo();
      const dir = claimDesign(repo);
      fs.writeFileSync(path.join(dir, 'kept.2000-01-01_0000.md'), 'kept\n');
      expect(claimDesign(repo)).toBe(dir);
      expect(fs.readdirSync(dir)).toEqual(['kept.2000-01-01_0000.md']);
    });

    it.each(DESIGN_NAMES)('accepts the new design file %s', name => {
      const repo = freshRepo();
      const target = path.join(claimDesign(repo), name);
      const r = run(['check', target], outside);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(r.stdout).toBe(`OK=${target}\n`);
    });

    it('accepts a design folder that git tracks', () => {
      const repo = freshRepo();
      const dir = claimDesign(repo);
      fs.writeFileSync(path.join(dir, 'old.2000-01-01_0000.md'), 'x\n');
      realGit(repo, home, ['add', '-f', '.devflow/docs/design']);
      realGit(repo, home, ['commit', '-q', '-m', 'track']);
      expect(run(['check', path.join(dir, DESIGN_NAMES[0])], repo).status).toBe(0);
    });

    it.each([
      ['.devflow', ['.devflow']],
      ['docs', ['.devflow', 'docs']],
      ['design', ['.devflow', 'docs', 'design']],
    ])('claim refuses a linked %s folder and writes nothing through the link', (_label, parts) => {
      const repo = freshRepo();
      const linked = emptyFolder();
      const at = path.join(repo, ...parts);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.symlinkSync(linked, at);
      expectClosed(run(['claim', 'design'], repo), 2);
      expect(fs.readdirSync(linked)).toEqual([]);
    });

    it('check refuses a design file under a linked design folder', () => {
      const repo = freshRepo();
      const linked = emptyFolder();
      fs.mkdirSync(path.join(repo, '.devflow', 'docs'), { recursive: true });
      fs.symlinkSync(linked, path.join(repo, '.devflow', 'docs', 'design'));
      expectClosed(run(['check', path.join(repo, '.devflow', 'docs', 'design', DESIGN_NAMES[0])], repo), 2);
    });

    it('check refuses an existing file, a link and a dangling link at the path', () => {
      const repo = freshRepo();
      const dir = claimDesign(repo);
      const target = emptyFolder();
      fs.writeFileSync(path.join(dir, DESIGN_NAMES[0]), 'x\n');
      fs.symlinkSync(path.join(target, 'f.md'), path.join(dir, DESIGN_NAMES[1]));
      fs.writeFileSync(path.join(target, 'g.md'), 'x\n');
      fs.symlinkSync(path.join(target, 'g.md'), path.join(dir, DESIGN_NAMES[2]));
      for (const name of DESIGN_NAMES.slice(0, 3)) {
        expectClosed(run(['check', path.join(dir, name)], repo), 2);
      }
      expect(fs.readdirSync(target)).toEqual(['g.md']);
    });

    it.each([
      'jwt-auth.md',
      'jwt-auth.2026-04-07.md',
      '-jwt.2026-04-07_1430.md',
      '.jwt.2026-04-07_1430.md',
      'jwt auth.2026-04-07_1430.md',
      'jwt-auth.2026-04-07_1430.txt',
    ])('check refuses the design name %j', name => {
      const repo = freshRepo();
      expectClosed(run(['check', path.join(claimDesign(repo), name)], repo), 2);
    });

    it('check refuses a design file when no claim made the folder', () => {
      const repo = freshRepo();
      expectClosed(run(['check', path.join(repo, '.devflow', 'docs', 'design', DESIGN_NAMES[0])], repo), 2);
      expect(fs.existsSync(path.join(repo, '.devflow'))).toBe(false);
    });
  });

  describe('check', () => {
    it('accepts a new report file in a claimed folder', () => {
      const repo = freshRepo();
      const target = path.join(claimIn(repo), 'explore-1.md');
      const r = run(['check', target], repo);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(r.stdout).toBe(`OK=${target}\n`);
    });

    it('does not depend on the working directory', () => {
      const repo = freshRepo();
      const target = path.join(claimIn(repo), 'skim-12.md');
      const r = run(['check', target], outside);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(`OK=${target}\n`);
    });

    it('refuses a relative path, a dotted path and a path outside the plan folder', () => {
      const repo = freshRepo();
      const runDir = claimIn(repo);
      const stamp = path.basename(runDir);
      const cases = [
        path.join('.devflow', 'docs', 'plan', stamp, 'explore-1.md'),
        `${runDir}/../${stamp}/explore-1.md`,
        `${runDir}/./explore-1.md`,
        `${runDir}//explore-1.md`,
        `${runDir}/explore-1.md/`,
        path.join(repo, 'explore-1.md'),
        path.join(repo, '.devflow', 'docs', stamp, 'explore-1.md'),
        path.join(outside, 'explore-1.md'),
        path.join(repo, '.devflow', 'docs', 'plan', 'explore-1.md'),
      ];
      for (const target of cases) {
        expectClosed(run(['check', target], repo), 2);
      }
    });

    it.each([
      ['an upper-case letter', 'Explore-1.md'],
      ['a missing number', 'explore.md'],
      ['a four-digit number', 'explore-1000.md'],
      ['a digit in the word', 'explore2-1.md'],
      ['another extension', 'explore-1.txt'],
      ['a hidden name', '.explore-1.md'],
      ['a nested name', 'sub/explore-1.md'],
    ])('refuses a name with %s', (_label, name) => {
      const repo = freshRepo();
      expectClosed(run(['check', path.join(claimIn(repo), name)], repo), 2);
    });

    it('refuses a stamp folder that is not a stamp', () => {
      const repo = freshRepo();
      const planDir = path.join(repo, '.devflow', 'docs', 'plan');
      claimIn(repo);
      for (const stamp of ['my-title', '2026-11-08', '2026-11-08_14', '2026-11-08_1405123']) {
        expectClosed(run(['check', path.join(planDir, stamp, 'explore-1.md')], repo), 2);
      }
    });

    it.each([
      ['a single quote', "'"],
      ['a double quote', '"'],
      ['a dollar sign', '$'],
      ['a backtick', '`'],
      ['a backslash', '\\'],
      ['a star', '*'],
      ['a question mark', '?'],
      ['a square bracket', '['],
      ['a closing square bracket', ']'],
      ['a curly brace', '{'],
      ['a closing curly brace', '}'],
      ['a tab', '\t'],
      ['a newline', '\n'],
    ])('refuses a path with %s in it', (_label, ch) => {
      const repo = freshRepo();
      const runDir = claimIn(repo);
      expectClosed(run(['check', `${runDir}/explore-1${ch}.md`], repo), 2);
      expectClosed(run(['check', `${path.dirname(runDir)}/${path.basename(runDir)}${ch}/explore-1.md`], repo), 2);
    });

    it('refuses a file that exists, whatever it holds', () => {
      const repo = freshRepo();
      const target = path.join(claimIn(repo), 'explore-1.md');
      fs.writeFileSync(target, '');
      expectClosed(run(['check', target], repo), 2);
    });

    it('refuses a link at the file name, to a file or to nothing', () => {
      const repo = freshRepo();
      const runDir = claimIn(repo);
      const real = path.join(outside, 'secret.md');
      fs.writeFileSync(real, 'secret\n');
      fs.symlinkSync(real, path.join(runDir, 'explore-1.md'));
      fs.symlinkSync(path.join(outside, 'missing.md'), path.join(runDir, 'explore-2.md'));
      expectClosed(run(['check', path.join(runDir, 'explore-1.md')], repo), 2);
      expectClosed(run(['check', path.join(runDir, 'explore-2.md')], repo), 2);
      fs.rmSync(real);
    });

    it('refuses a file name that git tracks even when the file is gone', () => {
      const repo = freshRepo();
      const runDir = claimIn(repo);
      const target = path.join(runDir, 'explore-1.md');
      fs.writeFileSync(target, 'x\n');
      realGit(repo, home, ['add', '-f', '.devflow/docs/plan']);
      realGit(repo, home, ['commit', '-q', '-m', 'track']);
      fs.rmSync(target);
      expectClosed(run(['check', target], repo), 2);
    });

    it.each(['.devflow', 'docs', 'plan', 'the stamp'])('refuses a path through a linked %s folder', (label) => {
      const repo = freshRepo();
      const stamp = '2026-11-08_1405';
      const real = path.join(outside, `real-${counter++}`);
      fs.mkdirSync(path.join(real, 'docs', 'plan', stamp), { recursive: true });
      const devflow = path.join(repo, '.devflow');
      if (label === '.devflow') {
        fs.symlinkSync(real, devflow);
      } else if (label === 'docs') {
        fs.mkdirSync(devflow);
        fs.symlinkSync(path.join(real, 'docs'), path.join(devflow, 'docs'));
      } else if (label === 'plan') {
        fs.mkdirSync(path.join(devflow, 'docs'), { recursive: true });
        fs.symlinkSync(path.join(real, 'docs', 'plan'), path.join(devflow, 'docs', 'plan'));
      } else {
        fs.mkdirSync(path.join(devflow, 'docs', 'plan'), { recursive: true });
        fs.symlinkSync(path.join(real, 'docs', 'plan', stamp), path.join(devflow, 'docs', 'plan', stamp));
      }
      expectClosed(run(['check', path.join(devflow, 'docs', 'plan', stamp, 'explore-1.md')], repo), 2);
    });

    it('refuses a root that is not the git toplevel of its own folder', () => {
      const repo = freshRepo();
      const nested = path.join(repo, 'packages', 'app');
      fs.mkdirSync(path.join(nested, '.devflow', 'docs', 'plan', '2026-11-08_1405'), { recursive: true });
      expectClosed(run(['check', path.join(nested, '.devflow', 'docs', 'plan', '2026-11-08_1405', 'explore-1.md')], repo), 2);
    });

    it('refuses a root reached through a link, because the toplevel names the real folder', () => {
      const repo = freshRepo();
      const runDir = claimIn(repo);
      const alias = path.join(base, `alias-${counter++}`);
      fs.symlinkSync(repo, alias);
      const viaAlias = path.join(alias, '.devflow', 'docs', 'plan', path.basename(runDir), 'explore-1.md');
      expectClosed(run(['check', viaAlias], repo), 2);
    });

    it('refuses a root outside any git repository, and one that does not exist', () => {
      const bare = path.join(base, `bare-${counter++}`);
      fs.mkdirSync(path.join(bare, '.devflow', 'docs', 'plan', '2026-11-08_1405'), { recursive: true });
      expectClosed(run(['check', path.join(bare, '.devflow', 'docs', 'plan', '2026-11-08_1405', 'explore-1.md')], bare), 2);
      const missing = path.join(base, `missing-${counter++}`);
      expectClosed(run(['check', path.join(missing, '.devflow', 'docs', 'plan', '2026-11-08_1405', 'explore-1.md')], outside), 2);
    });

    it.each(['.devflow', 'docs', 'plan', 'stamp'])('refuses a path when the %s folder is absent, because no claim made it', (label) => {
      const repo = freshRepo();
      const parts = ['.devflow', 'docs', 'plan', '2026-11-08_1405'];
      const present = ['.devflow', 'docs', 'plan', 'stamp'].indexOf(label);
      if (present > 0) fs.mkdirSync(path.join(repo, ...parts.slice(0, present)), { recursive: true });
      const r = run(['check', path.join(repo, ...parts, 'explore-1.md')], repo);
      expectClosed(r, 2);
      expect(r.stderr).toMatch(/^plan-files: no run folder was claimed/);
      expect(fs.existsSync(path.join(repo, ...parts.slice(0, present + 1)))).toBe(false);
    });

    it('refuses a path directly below the file system root, whatever its other parts hold', () => {
      const r = run(['check', '/.devflow/docs/plan/2026-11-08_1405/explore-1.md'], outside);
      expectClosed(r, 2);
      expect(r.stderr).toMatch(/^plan-files: the path is not below a checkout root/);
    });

    it('refuses a root that is a file, not a folder', () => {
      const file = path.join(base, `root-file-${counter++}`);
      fs.writeFileSync(file, 'x\n');
      const r = run(['check', path.join(file, '.devflow', 'docs', 'plan', '2026-11-08_1405', 'explore-1.md')], outside);
      expectClosed(r, 2);
      expect(r.stderr).toMatch(/^plan-files: the root is not a folder/);
    });

    it('fails closed with exit 4 when git is not installed on the path', () => {
      const repo = freshRepo();
      const target = path.join(claimIn(repo), 'explore-1.md');
      const r = runResolver({
        home, args: ['check', target], cwd: repo, script: PLAN_SCRIPT, extraEnv: { PATH: emptyBin },
      });
      expectClosed(r, 4);
      expect(r.stderr).toMatch(/^plan-files: git did not answer/);
    });

    it('refuses no argument and two arguments, as a usage error', () => {
      const repo = freshRepo();
      expectClosed(run(['check'], repo), 1);
      expectClosed(run(['check', '/a', '/b'], repo), 1);
    });
  });

  describe('a plan folder that git tracks under another spelling', () => {
    const spellings: ReadonlyArray<readonly [string, string]> = [
      ['upper-case letters', '.DEVFLOW/docs/plan/2000-01-01_0000/a-1.md'],
      ['a mixed-case docs and plan folder', '.devflow/Docs/PLAN/2000-01-01_0000/a-1.md'],
      ['the fl ligature in .devflow', '.dev\u{FB02}ow/docs/plan/2000-01-01_0000/a-1.md'],
      ['the long s in docs', '.devflow/doc\u{17F}/plan/2000-01-01_0000/a-1.md'],
    ];

    /**
     * Put `entry` in the index with no file on disk and `core.ignorecase` off, so the answer
     * does not depend on the file system the test runs on.
     */
    const trackEntry = (repo: string, entry: string): void => {
      realGit(repo, home, ['config', 'core.ignorecase', 'false']);
      const seed = path.join(base, `seed-${counter++}.txt`);
      fs.writeFileSync(seed, 'x\n');
      const blob = realGit(repo, home, ['hash-object', '-w', seed]).trim();
      realGit(repo, home, ['update-index', '--add', '--cacheinfo', `100644,${blob},${entry}`]);
    };

    it.each(spellings)('claim refuses an entry spelled with %s, and makes nothing', (_label, entry) => {
      const repo = freshRepo();
      trackEntry(repo, entry);
      const r = run(['claim'], repo);
      expectClosed(r, 2);
      expect(r.stderr).toMatch(/^plan-files: git tracks files under the plan folder/);
      expect(fs.existsSync(path.join(repo, '.devflow'))).toBe(false);
    });

    it.each(spellings)('check refuses a report in a claimed folder when an entry is spelled with %s', (_label, entry) => {
      const repo = freshRepo();
      const target = path.join(claimIn(repo), 'explore-1.md');
      trackEntry(repo, entry);
      const r = run(['check', target], repo);
      expectClosed(r, 2);
      expect(r.stderr).toMatch(/^plan-files: git tracks files under the plan folder/);
    });
  });

  describe('hash', () => {
    it('prints the sha256 of the file bytes', () => {
      const file = path.join(base, 'report.md');
      const bytes = Buffer.from('# report\nbody é\n', 'utf8');
      fs.writeFileSync(file, bytes);
      const r = run(['hash', file], outside);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(r.stdout).toBe(`SHA256=${createHash('sha256').update(bytes).digest('hex')}\n`);
    });

    it('hashes an empty file', () => {
      const file = path.join(base, 'empty.md');
      fs.writeFileSync(file, '');
      expect(run(['hash', file], outside).stdout).toBe(
        'SHA256=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\n',
      );
    });

    it('refuses a link, a folder, a missing file and a relative path', () => {
      const real = path.join(base, 'real.md');
      fs.writeFileSync(real, 'x\n');
      const link = path.join(base, 'link.md');
      fs.symlinkSync(real, link);
      expectClosed(run(['hash', link], outside), 2);
      expectClosed(run(['hash', outside], outside), 2);
      expectClosed(run(['hash', path.join(base, 'missing.md')], outside), 2);
      expectClosed(run(['hash', 'real.md'], base), 2);
      expectClosed(run(['hash', `${base}/../${path.basename(base)}/real.md`], outside), 2);
    });

    it('refuses a dangling link and a FIFO, and never waits on the FIFO', () => {
      const dangling = path.join(base, 'dangling.md');
      fs.symlinkSync(path.join(base, 'gone.md'), dangling);
      expectClosed(run(['hash', dangling], outside), 2);
      const fifo = path.join(base, 'fifo.md');
      expect(makeFifo(fifo, home), 'mkfifo must make the FIFO').toBe(true);
      expectClosed(run(['hash', fifo], outside), 2);
    });

    it.each(['$', "'", '`', '*'])('refuses a path with %s in it', (ch) => {
      const file = path.join(base, `odd${ch}.md`);
      fs.writeFileSync(file, 'x\n');
      expectClosed(run(['hash', file], outside), 2);
    });

    it('refuses a file over the size bound without reading it', () => {
      const file = path.join(base, 'huge.md');
      fs.writeFileSync(file, '');
      fs.truncateSync(file, 16 * 1024 * 1024 + 1);
      expectClosed(run(['hash', file], outside), 2);
    });

    it('refuses no argument and two arguments, as a usage error', () => {
      expectClosed(run(['hash'], outside), 1);
      expectClosed(run(['hash', '/a', '/b'], outside), 1);
    });
  });

  describe('forecast', () => {
    const LINE = 'Size forecast: files 3-5, added 120-200, removed 0-30, commits 2-3';

    const OVERVIEW = '## Overview\n\n### Problem\n\nIt fails today.\n\n';

    /** A design artifact that opens with its Overview and whose Implementation Plan section ends with `tail`. */
    const artifact = (tail: string, eol = '\n'): string => [
      '---', 'status: APPROVED', '---', '', '# Feature', '', '## Overview', '', '### Problem', '', 'It fails today.', '', '## Acceptance Criteria', '', 'AC-1: it works', '',
      '## Implementation Plan', '', '1. Step one — Files: `a.ts`', '', tail, '',
      '## Patterns to Follow', '', '- `a.ts:1`', '', '## Test Plan', '', '- [ ] TP-1 (AC-1): check it', '',
    ].join(eol);

    const writeArtifact = (text: string): string => {
      const file = path.join(base, `design-${counter++}.md`);
      fs.writeFileSync(file, text);
      return file;
    };

    it.each([
      ['LF line ends', artifact(LINE)],
      ['CRLF line ends', artifact(LINE, '\r\n')],
      ['zero ranges', artifact('Size forecast: files 0-0, added 0-0, removed 0-0, commits 0-0')],
      ['the section last in the file', `${OVERVIEW}## Implementation Plan\n\n1. Step\n\n${LINE}\n`],
      ['a numbered heading', artifact(LINE).replace('## Implementation Plan', '## 4. Implementation Plan')],
      ['a numbered Overview heading', artifact(LINE).replace('## Overview', '## 1. Overview')],
      ['a fenced heading before the Overview', `\`\`\`\n## Notes\n\`\`\`\n\n${artifact(LINE)}`],
      ['a fenced example that holds a heading and a forecast line', artifact(`\`\`\`markdown\n## Notes\n${LINE}\n\`\`\`\n\n${LINE}`)],
      ['per-PR lines before the total line', artifact(`PR 1: Size forecast: files 1-2, added 10-20, removed 0-5, commits 1-2\n\nSize forecast: files 1-2, added 10-20, removed 0-5, commits 1-2\nSize forecast: files 2-3, added 110-180, removed 0-25, commits 1-1\n\n${LINE}`)],
      ['a forecast line in another section too', `${artifact(LINE)}## Notes\n\n${LINE}\n`],
    ])('accepts an artifact whose Implementation Plan ends with the line (%s)', (_label, text) => {
      const file = writeArtifact(text);
      const r = run(['forecast', file], outside);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(r.stdout).toBe(`OK=${file}\n`);
    });

    it.each([
      ['no Size forecast line', artifact('2. Step two'), 'the Implementation Plan section does not end with a Size forecast line'],
      ['the line before the last step', artifact(`${LINE}\n\n2. Step two`), 'the Implementation Plan section does not end with a Size forecast line'],
      ['the line in another section', `${artifact('2. Step two')}## Notes\n\n${LINE}\n`, 'the Implementation Plan section does not end with a Size forecast line'],
      ['no Implementation Plan heading', `${OVERVIEW}## Plan\n\n${LINE}\n`, 'the file has 0 "## Implementation Plan" headings, expected 1'],
      ['two Implementation Plan headings', `${artifact(LINE)}## Implementation Plan\n\nmore\n`, 'the file has 2 "## Implementation Plan" headings, expected 1'],
      ['a bullet', artifact(`- ${LINE}`), 'the Implementation Plan section does not end with a Size forecast line'],
      ['backticks', artifact(`\`${LINE}\``), 'the Implementation Plan section does not end with a Size forecast line'],
      ['a leading space', artifact(` ${LINE}`), 'the Size forecast line does not fit its shape'],
      ['a trailing space', artifact(`${LINE} `), 'the Size forecast line does not fit its shape'],
      ['a missing range', artifact('Size forecast: files 3-5, added 120-200, removed 0-30'), 'the Size forecast line does not fit its shape'],
      ['the template placeholders', artifact('Size forecast: files a-b, added a-b, removed a-b, commits a-b'), 'the Size forecast line does not fit its shape'],
      ['a number of ten digits', artifact('Size forecast: files 3-5, added 120-2000000000, removed 0-30, commits 2-3'), 'the Size forecast line does not fit its shape'],
      ['the line only inside a code fence', artifact(`~~~\n${LINE}\n~~~`), 'the Implementation Plan section does not end with a Size forecast line'],
      ['a code fence after the line', artifact(`${LINE}\n\n\`\`\`\nexample\n\`\`\``), 'the Implementation Plan section does not end with a Size forecast line'],
      ['a low above its high', artifact('Size forecast: files 3-5, added 200-120, removed 0-30, commits 2-3'), 'a Size forecast range has its low above its high'],
      ['no Overview section', artifact(LINE).replace(/## Overview\n\n### Problem\n\nIt fails today\.\n\n/, ''), 'the first section is not "## Overview"'],
      ['the Overview after another section', `## Summary\n\nx\n\n${artifact(LINE)}`, 'the first section is not "## Overview"'],
      ['the Overview only inside a code fence', artifact(LINE).replace('## Overview', '```\n## Overview\n```'), 'the first section is not "## Overview"'],
      ['another first heading that starts with Overview', artifact(LINE).replace('## Overview', '## Overview of the plan'), 'the first section is not "## Overview"'],
      ['no section at all', `${LINE}\n`, 'the first section is not "## Overview"; the file has 0 "## Implementation Plan" headings, expected 1'],
      ['no Overview and no Size forecast line', artifact('2. Step two').replace('## Overview', '## Summary'), 'the first section is not "## Overview"; the Implementation Plan section does not end with a Size forecast line'],
    ])('refuses an artifact with %s', (_label, text, reason) => {
      const r = run(['forecast', writeArtifact(text)], outside);
      expectClosed(r, 2);
      expect(r.stderr).toBe(`plan-files: ${reason} — failing closed\n`);
    });

    it('refuses a link, a folder, a missing file and a relative path, as hash does', () => {
      const real = writeArtifact(artifact(LINE));
      const link = path.join(base, `design-link-${counter++}.md`);
      fs.symlinkSync(real, link);
      expectClosed(run(['forecast', link], outside), 2);
      expectClosed(run(['forecast', outside], outside), 2);
      expectClosed(run(['forecast', path.join(base, 'missing-design.md')], outside), 2);
      expectClosed(run(['forecast', path.basename(real)], base), 2);
    });

    it('refuses no argument and two arguments, as a usage error', () => {
      expectClosed(run(['forecast'], outside), 1);
      expectClosed(run(['forecast', '/a', '/b'], outside), 1);
    });
  });

  describe('list reviews', () => {
    const branch = 'fix/review/topic';
    const slug = 'fix-review-topic';
    const old = '2000-11-08_1400';
    const recent = '2000-11-08_140500';
    // A stamp is a local wall-clock name, so a review made at instant A in a zone up to UTC+14
    // carries a stamp of at most A + 14 h when its fields are read as UTC. A stamp is in the future
    // when that reading, less 14 h, is later than now (plus ten minutes of skew for a listing).
    const now = (): Date => new Date(Date.UTC(2000, 10, 8, 14, 5, 30));
    const edge = '2000-11-09_040530';
    const cutoff = '2000-11-09_041530';
    const future = '2000-11-09_041531';
    const summary = 'review-summary.md';
    const resolution = 'resolution-summary.md';
    const open = ['list', 'reviews', 'open'];
    const resolved = ['list', 'reviews', 'resolved'];
    const nodeFs = createRequire(import.meta.url)('fs') as typeof fs;
    const reviews = (repo: string): string => path.join(repo, '.devflow', 'docs', 'reviews', slug);
    const reviewRepo = (name?: string): string => {
      const repo = freshRepo(name);
      realGit(repo, home, ['branch', '-m', branch]);
      return repo;
    };
    const makeStamp = (repo: string, stamp: string, name?: string, text = 'summary\n'): string => {
      const dir = path.join(reviews(repo), stamp);
      fs.mkdirSync(dir, { recursive: true });
      if (name !== undefined) fs.writeFileSync(path.join(dir, name), text);
      return dir;
    };
    const list = (repo: string, args = open, clock = now): Outcome => {
      const exec: ExecFn = (file, gitArgs, opts) => spawnSync(file, gitArgs, { ...opts, cwd: repo, env: scopedEnv(home) });
      return planScript.main(['node', PLAN_SCRIPT, ...args], { cwd: repo, now: clock, exec });
    };
    /** Claim a review folder with the real writer at `at` and give it a review summary. */
    const claimAt = (repo: string, at: Date): string => {
      const exec: ExecFn = (file, gitArgs, opts) => spawnSync(file, gitArgs, { ...opts, cwd: repo, env: scopedEnv(home) });
      const out = planScript.main(['node', PLAN_SCRIPT, 'claim', 'reviews', slug], { cwd: repo, now: () => at, exec });
      expect(out.code).toBe(0);
      const dir = out.line.slice('RUN_DIR='.length);
      fs.writeFileSync(path.join(dir, summary), 'summary\n');
      return dir;
    };
    /** Run `body` with the process time zone set to `zone`, then put the old zone back. */
    const inZone = <T>(zone: string, body: () => T): T => {
      const previous = process.env.TZ;
      process.env.TZ = zone;
      try {
        return body();
      } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
      }
    };
    /**
     * A review claimed at 01:40 New York time, before the clocks fall back, and the clock 30
     * minutes of real time later, when the wall clock reads 01:10.
     */
    const fallBack = (repo: string): { readonly dir: string; readonly later: () => Date } => {
      const dir = claimAt(repo, new Date(Date.UTC(2026, 10, 1, 5, 40)));
      expect(path.basename(dir)).toBe('2026-11-01_0140');
      const later = (): Date => new Date(Date.UTC(2026, 10, 1, 6, 10));
      expect(later().getHours()).toBe(1);
      expect(later().getMinutes()).toBe(10);
      return { dir, later };
    };
    const expectList = (out: Outcome, count: number, stamps: number, dir = 'none'): void => {
      expect(out).toEqual({ code: 0, line: `COUNT=${count} STAMPS=${stamps} DIR=${dir}` });
    };

    afterEach(() => vi.restoreAllMocks());

    it('uses the branch slug and the checkout root from a subdirectory, with the path last', () => {
      const repo = reviewRepo('repo with spaces');
      makeStamp(repo, old, summary);
      const dir = makeStamp(repo, recent, summary);
      const sub = path.join(repo, 'packages', 'app');
      fs.mkdirSync(sub, { recursive: true });
      expect(run(open, sub)).toMatchObject({ status: 0, stderr: '', stdout: `COUNT=2 STAMPS=2 DIR=${dir}\n` });
    });

    it('does not count a cut summary as a complete review', () => {
      const repo = reviewRepo();
      const dir = makeStamp(repo, old, summary);
      makeStamp(repo, recent);
      expectList(list(repo), 1, 2, dir);
      makeStamp(repo, recent, 'review-summary.md.cut');
      expectList(list(repo), 1, 2, dir);
    });

    it('counts complete reviews but returns no open path when the newest one is resolved', () => {
      const repo = reviewRepo();
      makeStamp(repo, old, summary);
      makeStamp(repo, recent, summary);
      makeStamp(repo, recent, resolution, '');
      expectList(list(repo), 2, 2);
    });

    it('counts resolved stamps even if the resolution file is empty, and returns the newest', () => {
      const repo = reviewRepo();
      makeStamp(repo, old, resolution);
      const dir = makeStamp(repo, recent, resolution, '');
      makeStamp(repo, cutoff, summary);
      expectList(list(repo, resolved), 2, 3, dir);
    });

    it.each(['.devflow', '.devflow/docs', '.devflow/docs/reviews', '.devflow/docs/reviews/fix-review-topic'])('reports zero without creating an absent %s', absent => {
      const repo = reviewRepo();
      const target = path.join(repo, absent);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      expect(run(open, repo)).toMatchObject({ status: 0, stdout: 'COUNT=0 STAMPS=0 DIR=none\n', stderr: '' });
      expect(fs.existsSync(target)).toBe(false);
      expectClosed(run([...open, '--stamp', recent], repo), 2);
      expect(fs.existsSync(target)).toBe(false);
    });

    it('counts empty and in-flight stamp folders only in STAMPS and ignores other names', () => {
      const repo = reviewRepo();
      makeStamp(repo, old, summary, '');
      makeStamp(repo, recent);
      makeStamp(repo, 'not-a-stamp', summary);
      expectList(list(repo), 0, 2);
    });

    it('finds the newest complete review past ten newer incomplete stamps', () => {
      const repo = reviewRepo();
      const dir = makeStamp(repo, old, summary);
      for (let second = 10; second < 21; second++) makeStamp(repo, `2000-11-08_1405${second}`);
      expectList(list(repo), 1, 12, dir);
    });

    it('returns an explicitly selected review even when it is resolved and is not the newest', () => {
      const repo = reviewRepo();
      const dir = makeStamp(repo, old, summary);
      makeStamp(repo, old, resolution);
      makeStamp(repo, recent, summary);
      expectList(list(repo, [...open, '--stamp', old]), 2, 2, dir);
    });

    it.each(['missing-folder', 'missing-summary', 'empty-summary'])('refuses an explicit stamp with a %s', defect => {
      const repo = reviewRepo();
      makeStamp(repo, old, summary);
      if (defect === 'missing-summary') makeStamp(repo, recent);
      if (defect === 'empty-summary') makeStamp(repo, recent, summary, '');
      expectClosed(run([...open, '--stamp', recent], repo), 2);
    });

    it('counts a stamp beyond the zone allowance and the clock skew only in STAMPS and refuses it as an explicit target', () => {
      const repo = reviewRepo();
      const dir = makeStamp(repo, cutoff, summary);
      makeStamp(repo, future, summary);
      expectList(list(repo), 1, 2, dir);
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      expect(list(repo, [...open, '--stamp', future])).toEqual({ code: 2, line: '' });
      expect(list(repo, [...open, '--stamp', cutoff])).toEqual({ code: 2, line: '' });
      expect(stderr).toHaveBeenCalledTimes(2);
    });

    it('accepts an explicit stamp whose earliest instant is now and refuses one a second later', () => {
      const repo = reviewRepo();
      const dir = makeStamp(repo, edge, summary);
      makeStamp(repo, '2000-11-09_040531', summary);
      expectList(list(repo, [...open, '--stamp', edge]), 2, 2, dir);
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      expect(list(repo, [...open, '--stamp', '2000-11-09_040531'])).toEqual({ code: 2, line: '' });
      expect(stderr).toHaveBeenCalledOnce();
    });

    it.each(['9999-12-31_235959', '2000-11-09_050530'])('keeps a stamp %s, past every zone offset and the skew, out of the count and out of an explicit target', far => {
      const repo = reviewRepo();
      const dir = makeStamp(repo, recent, summary);
      makeStamp(repo, far, summary);
      expectList(list(repo), 1, 2, dir);
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      expect(list(repo, [...open, '--stamp', far])).toEqual({ code: 2, line: '' });
      expect(stderr).toHaveBeenCalledOnce();
    });

    it.each(['2000-13-01_0000', '2000-11-31_0000', '2000-11-08_2500', '2000-11-08_126000', '2000-00-10_0000'])(
      'keeps a stamp %s that names no real date out of the count and out of an explicit target', unreal => {
        const repo = reviewRepo();
        const dir = makeStamp(repo, old, summary);
        makeStamp(repo, unreal, summary);
        expectList(list(repo), 1, 2, dir);
        const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
        expect(list(repo, [...open, '--stamp', unreal])).toEqual({ code: 2, line: '' });
        expect(stderr).toHaveBeenCalledOnce();
      },
    );

    it('fails closed when the clock gives no usable date', () => {
      const repo = reviewRepo();
      makeStamp(repo, old, summary);
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      expect(list(repo, open, () => new Date(Number.NaN))).toEqual({ code: 4, line: '' });
      expect(stderr).toHaveBeenCalledOnce();
    });

    describe('after a clock change', () => {
      it('counts and selects a review claimed before a fall-back, though the wall clock now reads earlier than its stamp', () => {
        const repo = reviewRepo();
        inZone('America/New_York', () => {
          const { dir, later } = fallBack(repo);
          expectList(list(repo, open, later), 1, 1, dir);
        });
      });

      it('accepts the stamp of a review claimed before a fall-back as an explicit target', () => {
        const repo = reviewRepo();
        inZone('America/New_York', () => {
          const { dir, later } = fallBack(repo);
          expectList(list(repo, [...open, '--stamp', '2026-11-01_0140'], later), 1, 1, dir);
        });
      });

      it('counts a review claimed in a zone far east after the machine moves far west', () => {
        const repo = reviewRepo();
        const dir = inZone('Pacific/Auckland', () => {
          const claimed = claimAt(repo, new Date(Date.UTC(2026, 11, 14, 0, 0)));
          expect(path.basename(claimed)).toBe('2026-12-14_1300');
          return claimed;
        });
        inZone('America/Los_Angeles', () => {
          const later = (): Date => new Date(Date.UTC(2026, 11, 14, 0, 5));
          expect(later().getDate()).toBe(13);
          expect(later().getHours()).toBe(16);
          expectList(list(repo, open, later), 1, 1, dir);
          expectList(list(repo, [...open, '--stamp', '2026-12-14_1300'], later), 1, 1, dir);
        });
      });
    });

    it.each([
      ['.devflow', 'file'], ['.devflow', 'link'], ['.devflow/docs', 'file'], ['.devflow/docs', 'link'],
      ['.devflow/docs/reviews', 'file'], ['.devflow/docs/reviews', 'link'],
      ['.devflow/docs/reviews/fix-review-topic', 'file'], ['.devflow/docs/reviews/fix-review-topic', 'link'],
      [recent, 'stamp file'], [recent, 'stamp link'],
      [`${recent}/${summary}`, 'summary link'], [`${recent}/${summary}`, 'summary directory'],
      [`${recent}/${resolution}`, 'summary link'],
    ])('refuses %s when it is a %s', (relative, type) => {
      const repo = reviewRepo();
      const target = path.join(relative.startsWith('.devflow') ? repo : reviews(repo), relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (type.endsWith('link')) fs.symlinkSync(outside, target);
      else if (type.endsWith('directory')) fs.mkdirSync(target);
      else fs.writeFileSync(target, 'not a folder');
      expectClosed(run(open, repo), 2);
    });

    it('refuses a detached HEAD, a branch outside the slug rule, and a run outside git', () => {
      const repo = reviewRepo();
      realGit(repo, home, ['branch', '-m', 'fix/not+plain']);
      expectClosed(run(open, repo), 2);
      realGit(repo, home, ['checkout', '--detach', '-q']);
      expectClosed(run(open, repo), 2);
      expectClosed(run(open, outside), 2);
    });

    it.each(["root's quote", 'root\nwith control'])('refuses a root path with %j', name => {
      expectClosed(run(open, reviewRepo(name)), 2);
    });

    it.each(['', '../escape', recent + '\n'])('refuses an invalid explicit stamp %j', value => {
      expectClosed(run([...open, '--stamp', value], reviewRepo()), 2);
    });

    it('does not follow a summary link when the file type changes after lstat', () => {
      const repo = reviewRepo();
      const regular = path.join(makeStamp(repo, old, summary), summary);
      const linked = path.join(makeStamp(repo, recent), summary);
      fs.symlinkSync(regular, linked);
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const lstat = nodeFs.lstatSync;
      vi.spyOn(nodeFs, 'lstatSync').mockImplementation(((p: fs.PathLike) => lstat(p === linked ? regular : p)) as typeof lstat);
      expect(list(repo)).toEqual({ code: 2, line: '' });
      expect(stderr).toHaveBeenCalledOnce();
    });

    it.each(['open folder', 'read folder', 'stat slug', 'stat stamp', 'stat summary', 'open summary', 'read summary'] as const)(
      'returns exit 4 without a result when %s fails', method => {
        const repo = reviewRepo();
        const dir = makeStamp(repo, old, summary);
        const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
        const failure = (): never => { throw Object.assign(new Error('unreadable'), { code: 'EACCES' }); };
        const target = path.join(dir, summary);
        if (method === 'open folder') vi.spyOn(nodeFs, 'opendirSync').mockImplementation(failure);
        if (method === 'read folder') vi.spyOn(nodeFs.Dir.prototype, 'readSync').mockImplementation(failure);
        if (method === 'read summary') vi.spyOn(nodeFs, 'readSync').mockImplementation(failure);
        if (method === 'stat slug' || method === 'stat stamp' || method === 'stat summary') {
          const original = nodeFs.lstatSync;
          const check = { 'stat slug': reviews(repo), 'stat stamp': dir, 'stat summary': target }[method];
          vi.spyOn(nodeFs, 'lstatSync').mockImplementation(((p: fs.PathLike) => p === check ? failure() : original(p)) as typeof original);
        }
        if (method === 'open summary') {
          const original = nodeFs.openSync;
          vi.spyOn(nodeFs, 'openSync').mockImplementation((p, flags, mode) => p === target ? failure() : original(p, flags, mode));
        }
        expect(list(repo)).toEqual({ code: 4, line: '' });
        expect(stderr).toHaveBeenCalledOnce();
      },
    );

    it('accepts 1000 entries but refuses 1001, even when the excess entries are not stamps', () => {
      const repo = reviewRepo();
      const dir = makeStamp(repo, old, summary);
      for (let i = 0; i < 999; i++) fs.writeFileSync(path.join(reviews(repo), `entry-${i}`), '');
      expectList(list(repo), 1, 1, dir);
      fs.writeFileSync(path.join(reviews(repo), 'entry-999'), '');
      expectClosed(run(open, repo), 2);
    });

    it('fails closed when git cannot run', () => {
      const repo = reviewRepo();
      expectClosed(runResolver({ home, args: open, cwd: repo, script: PLAN_SCRIPT, extraEnv: { PATH: emptyBin } }), 4);
    });
  });

  // The longest case starts four Node children and sets up a Git fixture.
  describe('collect reports through the CLI', { timeout: childTestTimeout(5) }, () => {
    const reviewEnd = '<!-- end of review report -->';
    const reviewStart = '# Security Review Report';
    const cleanReview = `${reviewStart}\n\nNo findings.\n${reviewEnd}\n`;
    let reportRepo: string;

    beforeAll(() => { reportRepo = freshRepo('report'); });

    const claimRun = (family = 'reviews', cwd = reportRepo): string => {
      const result = run(['claim', family, `topic-${counter++}`], cwd);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/^RUN_DIR=\/[^\n]+\n$/);
      return result.stdout.slice('RUN_DIR='.length, -1);
    };
    const stageAt = (dir: string, name = 'security'): string => path.join(dir, `${name}.md.part`);
    const collectArgs = (dir: string, name: string, value: 'none' | '@written') =>
      ['collect', dir, `${name}=${value}`];
    const collect = (dir: string, name = 'security', value: 'none' | '@written' = 'none', cwd = reportRepo) =>
      run(collectArgs(dir, name, value), cwd);
    const promote = (file: string, cwd = reportRepo) =>
      collect(path.dirname(file), path.basename(file, '.md.part'), '@written', cwd);
    const expectAnswer = (r: ReturnType<typeof run>, answer: string, note = ''): void => {
      expect(r.status).toBe(0);
      expect(r.stderr).toBe(note);
      expect(r.stdout).toBe(`${answer}\n`);
    };
    const expectRefusal = (r: ReturnType<typeof run>, name: string, reason: string): void => {
      expect(r.status).toBe(0);
      expect(r.stdout).toBe(`${name}: not saved (${reason})\n`);
      expect(r.stderr.trimEnd().split('\n').filter(line => !line.startsWith('plan-files: KEPT '))).toHaveLength(1);
      expect(r.stderr.startsWith(`plan-files: ${name}: `)).toBe(true);
    };
    const frame = (text: string): string => text.replace(/^(?=[^\n])/gm, '  ');
    const expectPromoted = (file: string, text: string, note = ''): void => {
      const final = file.slice(0, -'.part'.length);
      expectAnswer(promote(file), `${path.basename(file, '.md.part')}: saved`, note);
      expect(fs.readFileSync(final, 'utf8') === text, 'the promoted bytes must match').toBe(true);
      expect(fs.existsSync(file)).toBe(false);
    };
    const expectSavedCut = (file: string, text: string, source: string, length: number, preview: string): void => {
      const name = path.basename(file, '.md.part');
      const cut = file.replace(/\.part$/, '.cut');
      fs.writeFileSync(file, source);
      expectPromoted(file, text,
        `plan-files: KEPT ${name}: ${JSON.stringify(cut)}\n`
        + `plan-files: NOTE ${name}: ${length} characters after the end line were left out: ${preview}\n`);
      expect(fs.readFileSync(cut)).toEqual(Buffer.from(source));
    };
    const expectKept = (text: string, reason = 'check failed', family = 'reviews', name = 'security'): void => {
      const file = stageAt(claimRun(family), name);
      fs.writeFileSync(file, text);
      const result = promote(file);
      const cut = file.replace(/\.part$/, '.cut');
      expectRefusal(result, name, reason);
      expect(result.stderr).toContain(`plan-files: KEPT ${name}: ${JSON.stringify(cut)}\n`);
      expect(fs.existsSync(cut)).toBe(true);
      expect(fs.readFileSync(cut, 'utf8') === text, 'the staging bytes must match').toBe(true);
      expect(fs.existsSync(file)).toBe(false);
      expect(fs.existsSync(file.slice(0, -'.part'.length))).toBe(false);
    };

    it.each([
      ['reviews', 'security'],
      ['bug-analysis', 'functional'],
      ['research', 'market'],
    ])('admits a valid pair in a claimed %s run', (family, name) => {
      const dir = claimRun(family);
      expectAnswer(collect(dir, name, 'none'), `${name}: no copy`);
      expect(fs.readdirSync(dir)).toEqual([]);
    });

    it('saves a bug report when the run folder contains the PR description', () => {
      const dir = claimRun('bug-analysis');
      const description = path.join(dir, 'pr-description.txt');
      const file = stageAt(dir, 'functional');
      const text = '# Functional Bug Analysis\nNo findings.\n<!-- end of bug analysis report -->\n';
      fs.writeFileSync(description, 'PR intent\n');
      expectAnswer(collect(dir, 'functional', 'none'), 'functional: no copy');
      fs.writeFileSync(file, text);
      expectPromoted(file, text);
      expect(fs.readFileSync(description, 'utf8')).toBe('PR intent\n');
    });

    it('refuses a real run folder with a name that is not a stamp', () => {
      const dir = claimRun();
      const renamed = path.join(path.dirname(dir), 'not-a-stamp');
      fs.renameSync(dir, renamed);
      expectClosed(collect(renamed), 2);
    });

    it('refuses a linked root even when Git names that root', () => {
      const link = path.join(emptyFolder(), 'root');
      fs.symlinkSync(reportRepo, link);
      const dir = path.join(link, path.relative(reportRepo, claimRun()));
      const { exec } = scriptedExec([{ tool: 'git', args: TOPLEVEL_ARGV, stdout: `${link}\n` }]);
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const result = planScript.main(['node', PLAN_SCRIPT, ...collectArgs(dir, 'security', 'none')], { cwd: link, exec });
      stderr.mockRestore();
      expect(result).toEqual({ code: 2, line: '' });
    });

    it('checks the current checkout even when the environment redirects Git', () => {
      const other = freshRepo();
      const args = collectArgs(claimRun(), 'security', 'none');
      const result = runResolver({ home, args, cwd: reportRepo, script: PLAN_SCRIPT,
        extraEnv: { GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other } });
      expectAnswer(result, 'security: no copy');
    });

    it('refuses a report file as the run folder', () => {
      expectClosed(collect(path.join(claimRun(), 'security.md')), 2);
    });

    it('refuses a name from another family', () => {
      expectRefusal(collect(claimRun(), 'codebase'), 'codebase', 'check failed');
    });

    it('admits a working directory below the root but not a nested run folder', () => {
      const dir = claimRun();
      const child = path.join(reportRepo, 'packages');
      fs.mkdirSync(child);
      expectAnswer(collect(dir, 'security', 'none', child), 'security: no copy');
      const nested = path.join(child, path.relative(reportRepo, dir));
      fs.mkdirSync(nested, { recursive: true });
      expectClosed(collect(nested, 'security', 'none', child), 2);
    });

    it('uses the working directory as the root of a research run outside git', () => {
      const cwd = emptyFolder();
      const dir = claimRun('research', cwd);
      expectAnswer(collect(dir, 'codebase', 'none', cwd), 'codebase: no copy');
      expectClosed(collect(dir, 'codebase', 'none', dir), 2);
      const text = '<!-- trust: trusted -->\n# Codebase Research\nBody\n<!-- end of research report -->\n';
      const file = stageAt(dir, 'codebase');
      fs.writeFileSync(file, text);
      expectAnswer(promote(file, cwd), 'codebase: saved');
      expect(fs.readFileSync(path.join(dir, 'codebase.md'), 'utf8') === text).toBe(true);
    });

    const tenFindings = Array.from({ length: 10 }, (_, i) => `${i === 9 ? '- ' : ''}**[I${i + 1}] Text** — Confidence: 75%`).join('\n');
    const reportKinds = [
      ['reviews', 'security', `${reviewStart}\n${tenFindings}\n${reviewEnd}\n`],
      ['reviews', 'review-summary', '# Code Review Summary\n| Finding | Confidence: 75% |\n<!-- end of review summary -->\n'],
      ['bug-analysis', 'functional', '# Functional Bug Analysis\n**[I1] text** — Confidence: 75%\n<!-- end of bug analysis report -->\n'],
      ['bug-analysis', 'bug-analysis-summary', '# Bug Analysis Summary\nNo findings.\n<!-- end of bug analysis summary -->\n'],
      ['research', 'technology', '<!-- trust: mixed -->\n# Technology Evaluation\nBody\n<!-- end of research report -->\n'],
      ['research', 'research-summary', '# Research Summary\nBody\n<!-- end of research summary -->\n'],
    ] as const;

    it('saves a review summary from its title after a mode heading', () => {
      const text = '# Code Review Summary\nNo findings.\n<!-- end of review summary -->\n';
      const file = stageAt(claimRun(), 'review-summary');
      fs.writeFileSync(file, `## Mode: Review\n\n${text}`);
      expectPromoted(file, text,
        'plan-files: NOTE review-summary: 17 characters before the start line were left out: ## Mode: Review\n');
    });

    it.each(reportKinds)('saves %s/%s after a line of text', (family, name, text) => {
      const file = stageAt(claimRun(family), name);
      fs.writeFileSync(file, `Report follows.\n${text}`);
      expectPromoted(file, text,
        `plan-files: NOTE ${name}: 16 characters before the start line were left out: Report follows.\n`);
    });

    it('uses the frame at the title and keeps CRLF line ends', () => {
      const text = cleanReview.replaceAll('\n', '\r\n');
      const file = stageAt(claimRun());
      fs.writeFileSync(file, `Report follows.\r\n${frame(text)}`);
      expectPromoted(file, text,
        'plan-files: NOTE security: 17 characters before the start line were left out: Report follows.\n');
    });

    it('keeps a research title that is also the start line of another report', () => {
      const text = '<!-- trust: untrusted -->\n# Code Review Summary\nBody\n<!-- end of research report -->\n';
      const file = stageAt(claimRun('research'), 'external');
      fs.writeFileSync(file, `Report follows.\n${text}`);
      expectPromoted(file, text,
        'plan-files: NOTE external: 16 characters before the start line were left out: Report follows.\n');
    });

    it('keeps a second title inside a code fence after the start line', () => {
      const text = cleanReview.replace('No findings.', '```md\n# Bug Analysis Summary\n```\nNo findings.');
      const file = stageAt(claimRun());
      fs.writeFileSync(file, `Report follows.\n${text}`);
      expectPromoted(file, text,
        'plan-files: NOTE security: 16 characters before the start line were left out: Report follows.\n');
    });

    it('keeps the exact source after a title with no end line', () => {
      expectKept(`\nReport follows.\n${reviewStart}\nNo findings.\n\n`, 'no end line');
    });

    it.each([
      ['a title inside a code block', `Report follows.\n\`\`\`md\n${cleanReview}\`\`\`\n`],
      ['a second title after a draft', `Report follows.\n${reviewStart}\nDraft.\n${cleanReview}`],
      ['a title of another kind after a draft', `Report follows.\n${reviewStart}\nDraft.\n# Bug Analysis Summary\n${reviewEnd}\n`],
      ['a finding label before the title', `Report follows.\n- **[I1] Finding**\n${cleanReview}`],
      ['a confidence line before the title', `Report follows.\nConfidence: 75%\n${cleanReview}`],
      ['an end line of another kind before the title', `Report follows.\n<!-- end of bug analysis report -->\n${cleanReview}`],
    ])('keeps the exact source with %s', (_reason, text) => {
      expectKept(text, 'no start line');
    });

    it.each([
      ['a plain finding label after an introduction', 'Intro.\n- [I1] HIGH: Drops updates\n'],
      ['an indented finding label after an introduction', 'Intro.\n - **[I1] HIGH: Drops updates**\n'],
      ['a draft for another focus', '# Performance Review Report  \nDraft.\n'],
      ['a list fence', '- ```md\n'],
      ['a tilde fence', '- ~~~md\n'],
      ['a finding label', '- [I1] HIGH: Drops updates\n'],
      ['a confidence line', 'Proof (98% cOnFiDeNcE, Functional)\n'],
      ['a confidence word in underscores', 'Drops updates \u2014 _Confidence: 99%_\n'],
      ['rows with a bare carriage return', 'Intro.\r# Performance Review Report\rDraft.\n'],
      ['an end line of another kind with trailing spaces', '<!-- end of bug analysis report -->  \n'],
      ['another focus title with trailing spaces', '# Performance Review Report  \n'],
      ['two lines of plain text', 'Report follows.\nDetails below.\n'],
    ])('keeps the exact source before %s', (_reason, prefix) => {
      expectKept(prefix + cleanReview, 'no start line');
    });

    it('keeps the exact source when a list fence contains the report title', () => {
      expectKept(`Here is an example:\n- \`\`\`md\n${frame(cleanReview)}`, 'no start line');
    });

    it('keeps the exact source when a bug finding precedes the summary', () => {
      const text = '## Critical & High Bugs\n**Drops updates** — `file.js:9` (98% confidence, Functional)\n'
        + '# Bug Analysis Summary\nNo findings.\n<!-- end of bug analysis summary -->\n';
      expectKept(text, 'no start line', 'bug-analysis', 'bug-analysis-summary');
    });

    it.each([
      ['a draft of another trust tier', 'Report follows.\n<!-- trust: untrusted -->  \n# External Research\nDraft.\n'],
      ['a trust line with trailing spaces', '<!-- trust: untrusted -->  \n'],
    ])('keeps the exact research source with %s before it', (_reason, prefix) => {
      const text = prefix + '<!-- trust: trusted -->\n# Codebase Research\nOK\n<!-- end of research report -->\n';
      expectKept(text, 'no start line', 'research', 'codebase');
    });

    it('saves after one line of text with blank lines around it', () => {
      const file = stageAt(claimRun());
      fs.writeFileSync(file, ` \t\r\n\nReport follows.\n\n \t\n${cleanReview}`);
      expectPromoted(file, cleanReview,
        'plan-files: NOTE security: 20 characters before the start line were left out: Report follows.\n');
    });

    it('keeps a second title when the report starts at the first title', () => {
      const text = `${reviewStart}\nDraft.\n${cleanReview}`;
      const file = stageAt(claimRun());
      fs.writeFileSync(file, text);
      expectPromoted(file, text);
    });

    describe.each([{ form: 'clean', encode: (s: string) => s }, { form: 'framed', encode: frame }])('$form reports', ({ encode }) => {
      it.each(reportKinds)('promotes %s/%s as clean text', (family, name, text) => {
        const dir = claimRun(family);
        const file = stageAt(dir, name);
        fs.writeFileSync(file, encode(text));
        expectPromoted(file, text);
        expect(fs.readdirSync(path.dirname(dir))).toEqual([path.basename(dir)]);
      });

      it.each([
        ['platform-like lines', 'agentId: example\n<usage>sample</usage>'],
        ['inline code at the start of a line', '```inline``` is an example.'],
      ])('keeps %s in the report body', (_label, body) => {
        const text = cleanReview.replace('No findings.', body);
        const file = stageAt(claimRun());
        fs.writeFileSync(file, encode(text));
        expectPromoted(file, text);
      });

      it.each(['\n \t\r\n', 'agentId: sample\n', '<usage>\nsubagent_tokens: 12\n</usage>\n',
        '\nagentId: sample\n<usage>subagent_tokens: 12</usage>\n\n',
      ])('keeps only the report before a blank or platform trailer %j', (trailer) => {
        const file = stageAt(claimRun());
        fs.writeFileSync(file, encode(cleanReview) + trailer);
        expectPromoted(file, cleanReview);
        expect(fs.readdirSync(path.dirname(file))).toEqual(['security.md']);
      });

      it('unwraps a fenced reply before the platform trailer', () => {
        const file = stageAt(claimRun());
        const text = cleanReview.replace('No findings.', '```txt\nAn example.\n```');
        fs.writeFileSync(file, encode('````md\n' + text + '````\n') + 'agentId: sample\n<usage>details</usage>\n');
        expectPromoted(file, text);
      });

      it('keeps the report before extra text and prints one safe note', () => {
        const file = stageAt(claimRun());
        const trailer = `\nOK=sample\t\x1b\r\u2028é\u{1F680}${'x'.repeat(90)}\nexit=0\n`;
        fs.writeFileSync(file, encode(cleanReview) + trailer);
        expectPromoted(file, cleanReview,
          `plan-files: NOTE security: ${[...trailer].length} characters after the end line were left out: OK=sample??????${'x'.repeat(65)}\n`);
        expect(fs.readdirSync(path.dirname(file))).toEqual(['security.md']);
      });

      it.each([
        ['## More', '## More'],
        ['More\n====\n## Later', 'More'],
        ['```text', '```text'],
        ['- **[I1] More**', '- **[I1] More**'],
        ['Confidence: 75%', 'Confidence: 75%'],
      ])('saves the report and keeps the source before %j', (line, preview) => {
        const trailer = encode(`${line}\nMore report text.\n`);
        expectSavedCut(stageAt(claimRun()), cleanReview, encode(cleanReview) + trailer, trailer.length, preview);
      });

      it.each(['', '<usage>subagent_tokens: 12</usage>\n'])('saves a summary before private notes and platform text %j', platform => {
        const text = '# Code Review Summary\nNo findings.\n<!-- end of review summary -->\n';
        const trailer = encode('## Private notes\nMore report text.\n') + platform;
        expectSavedCut(stageAt(claimRun(), 'review-summary'), text, encode(text) + trailer, trailer.length, '## Private notes');
      });

      it('names the first heading after prose and a finding label', () => {
        const trailer = encode('More details follow.\n- **[I1] More**\n## Private notes\n## Next\n');
        expectSavedCut(stageAt(claimRun()), cleanReview, encode(cleanReview) + trailer, trailer.length, '## Private notes');
      });

      it.each([
        ['a code block with a heading', '~~~md\n## Example\n~~~\n## Private notes\n', '## Private notes'],
        ['a code block before a rule', '~~~\na\n~~~\n---\n## Private notes\n', '## Private notes'],
        ['only a code block', '~~~md\n## Example\n~~~\n', '~~~md'],
      ])('names the section and not the code after %s', (_label, rows, preview) => {
        const trailer = encode(rows);
        expectSavedCut(stageAt(claimRun()), cleanReview, encode(cleanReview) + trailer, trailer.length, preview);
      });

      it.each([reviewStart, `${reviewStart}  `, '# Performance Review Report\t', '<!-- trust: trusted -->'])('refuses a second report start %j and keeps the source', start => {
        expectKept(encode(`${cleanReview}${start}\nMore findings.\n`));
      });

      it('keeps inner code indentation, tabs, CRLF, and ordinary body prose', () => {
        const text = [reviewStart, 'The report follows:', '````txt', '    code', '\tmore', '```', '````', reviewEnd].join('\r\n');
        const file = stageAt(claimRun());
        fs.writeFileSync(file, encode(text));
        expectPromoted(file, text);
      });
    });

    const external = '<!-- trust: untrusted -->\n# External Research: Topic\nBody\n<!-- end of research report -->\n';
    it.each([
      ['reviews', 'security', cleanReview.replace('Security', 'Performance'), 'the title names another report: performance'],
      ['research', 'external', external.replace('External', 'Market'), 'the title names another report: market'],
      ['research', 'external', external.replace('External Research: Topic', ' '), 'the report title is a placeholder or empty'],
      ['reviews', 'security', cleanReview.replace('Security', '{Security}'), 'the report title is a placeholder or empty'],
      ['reviews', 'security', cleanReview.replace('Security', '...'), 'the report title is a placeholder or empty'],
    ])('refuses the %s/%s report %j with reason %s', (family, name, text, reason) => {
      const file = stageAt(claimRun(family), name);
      fs.writeFileSync(file, text);
      const result = promote(file);
      expectRefusal(result, name, 'check failed');
      const cut = file.replace(/\.part$/, '.cut');
      expect(result.stderr).toBe(`plan-files: ${name}: ${reason}\nplan-files: KEPT ${name}: ${JSON.stringify(cut)}\n`);
      expect(fs.readFileSync(cut, 'utf8')).toBe(text);
      expect(fs.existsSync(file)).toBe(false);
    });

    it('keeps a non-ASCII research question without a note', () => {
      const file = stageAt(claimRun('research'), 'external');
      const text = external.replace('External Research: Topic', '如何缓存');
      fs.writeFileSync(file, text);
      expectPromoted(file, text);
    });

    it.each(['JavaScript', '性能'])('keeps the unusual title %s with one note', (title) => {
      const file = stageAt(claimRun());
      const text = cleanReview.replace('Security', title);
      fs.writeFileSync(file, text);
      expectPromoted(file, text, 'plan-files: NOTE security: the title does not name security\n');
    });

    it('keeps the exact staging mode on a framed report', () => {
      const file = stageAt(claimRun());
      fs.writeFileSync(file, frame(cleanReview));
      fs.chmodSync(file, 0o400);
      expectPromoted(file, cleanReview);
      expect(fs.statSync(file.slice(0, -5)).mode & 0o777).toBe(0o400);
    });

    it('keeps the framed staging copy if writing the final text fails', () => {
      const file = stageAt(claimRun());
      const text = frame(cleanReview);
      fs.writeFileSync(file, text);
      const nodeFs = createRequire(import.meta.url)('fs') as typeof fs;
      const write = vi.spyOn(nodeFs, 'writeFileSync').mockImplementation(() => { throw new Error('disk full'); });
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const { exec } = scriptedExec([{ tool: 'git', args: TOPLEVEL_ARGV, stdout: `${reportRepo}\n` }]);
      const outcome = planScript.main(['node', PLAN_SCRIPT, ...collectArgs(path.dirname(file), 'security', '@written')], { cwd: reportRepo, exec });
      write.mockRestore();
      stderr.mockRestore();
      expect(outcome).toEqual({ code: 0, line: 'security: not saved (write failed)' });
      expect(fs.readFileSync(file, 'utf8')).toBe(text);
      expect(fs.existsSync(file.slice(0, -5))).toBe(false);
    });

    it('accepts a one-space blank line inside a frame', () => {
      const file = stageAt(claimRun());
      fs.writeFileSync(file, frame(cleanReview).replace('\n\n', '\n \n'));
      expectPromoted(file, cleanReview.replace('\n\n', '\n \n'));
    });

    it.each([
      ['wrong first line', cleanReview.replace(reviewStart, 'Review Report'), 'no start line'],
      ['an outer fence before extra report structure', '```md\n' + cleanReview + '```\n## More\n', 'no start line'],
      ['end line in capitals', cleanReview.replace(reviewEnd, reviewEnd.toUpperCase()), 'no end line'],
      ['end line twice', cleanReview.replace(reviewEnd, `${reviewEnd}\n${reviewEnd}`)],
      ['empty body', `${reviewStart}\n \n${reviewEnd}\n`],
      ['end line quoted inside a code fence', cleanReview.replace('No findings.', `~~~\n${reviewEnd}\n~~~`)],
      ['one-space body indent', frame(cleanReview).replace('  No findings.', ' No findings.')],
      ['start indent only', cleanReview.replace(reviewStart, `  ${reviewStart}`)],
      ['end indent only', cleanReview.replace(reviewEnd, `  ${reviewEnd}`), 'no end line'],
    ])('keeps an original staging copy with %s', (_condition, text, reason) => { expectKept(text, reason); });

    it.each([
      ['missing anchor', '**[I2] text** — Confidence: 75%'],
      ['repeated anchor', '**[I1] text** — Confidence: 75%\n**[I1] text** — Confidence: 75%'],
      ['out-of-order anchors', [1, 3, 2, 4].map(n => `**[I${n}] Queue check** — Confidence: 75%`).join('\n')],
      ['fenced Confidence line', '**[I1] text** — Confidence: 75%\n```\nConfidence: 20%\n```'],
      ['fenced anchor', '```\n**[I1] text** — Confidence: 75%\n```'],
    ])('keeps the exact report with %s', (_condition, body) => {
      const file = stageAt(claimRun());
      const text = `${reviewStart}\n${body}\n${reviewEnd}\n`;
      fs.writeFileSync(file, frame(text));
      expectAnswer(promote(file), 'security: saved (format fault)', 'plan-files: NOTE security: check finding labels and the Confidence count\n');
      expect(fs.readFileSync(file.slice(0, -5), 'utf8')).toBe(text);
    });

    it.each([
      ['open fence', '```\nNo findings.', 'no end line'],
      ['mismatched fences', '```\nNo findings.\n~~~', 'no end line'],
      ['info text on a closing fence', '```\nNo findings.\n```not a closer', 'no end line'],
    ])('refuses an anchored report with %s', (_condition, body, reason) => {
      expectKept(`${reviewStart}\n${body}\n${reviewEnd}\n`, reason);
    });

    it('rejects the wrong research tier and a missing research heading', () => {
      for (const heading of ['<!-- trust: trusted -->\n# External Research', '<!-- trust: untrusted -->\nExternal Research']) {
        const file = stageAt(claimRun('research'), 'external');
        const text = `${heading}\nBody\n<!-- end of research report -->\n`;
        fs.writeFileSync(file, text);
        expectRefusal(promote(file), 'external', 'no start line');
        expect(fs.readFileSync(file.replace(/\.part$/, '.cut'), 'utf8') === text).toBe(true);
        expect(fs.existsSync(file)).toBe(false);
      }
    });

    it.each(['FIFO', 'oversize'])('refuses a %s staging copy and leaves it in place', (kind) => {
      const file = stageAt(claimRun());
      if (kind === 'FIFO') expect(makeFifo(file, home)).toBe(true);
      else {
        fs.writeFileSync(file, cleanReview);
        fs.truncateSync(file, 16 * 1024 * 1024 + 1);
      }
      const before = fs.lstatSync(file);
      const result = promote(file);
      if (kind === 'FIFO') expectClosed(result, 2);
      else expectRefusal(result, 'security', 'check failed');
      expect(fs.lstatSync(file).ino).toBe(before.ino);
      expect(fs.lstatSync(file).size).toBe(before.size);
      expect(fs.existsSync(file.slice(0, -5))).toBe(false);
    });
  });

  describe('usage', () => {
    it.each([
      [[]], [['unknown']], [['--help']], [['claim', '--x']],
      [['list', 'reviews', 'open', 'fake-slug']],
      [['list', 'reviews', 'resolved', '--stamp', '2000-11-08_1400']],
      [['list', 'reviews', 'open', '--stamp']],
    ])('refuses %j as a usage error', (args) => {
      const result = run(args, outside);
      expectClosed(result, 1);
      expect(result.stderr).toContain('list reviews open|resolved');
    });

    it.each(['check', 'report'])('refuses the old %s report operation', verb => {
      expectClosed(run([verb, '/report.md.part', '--run', 'security,review-summary'], outside), 1);
    }, childTestTimeout());
  });

  it('fails when git is not installed on the path', () => {
    const repo = freshRepo();
    const r = runResolver({
      home, args: ['claim'], cwd: repo, script: PLAN_SCRIPT, extraEnv: { PATH: emptyBin },
    });
    expectClosed(r, 4);
    expect(fs.existsSync(path.join(repo, '.devflow'))).toBe(false);
  });
});

describe('plan-files.cjs main() with an injected exec', () => {
  let base: string;
  let root: string;
  let errors: ReturnType<typeof vi.spyOn>;

  beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-files-unit-')));
    root = path.join(base, 'root');
    fs.mkdirSync(root);
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  afterEach(() => {
    errors.mockRestore();
    vi.unstubAllEnvs();
  });

  const quiet = (): string[] => {
    const lines: string[] = [];
    errors = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
    return lines;
  };

  const toplevel = (stdout: string, exit = 0): ScriptedCall => ({ tool: 'git', args: TOPLEVEL_ARGV, stdout, exit });
  const lsFiles = (stdout: string, exit = 0): ScriptedCall => ({ tool: 'git', args: LS_FILES_ARGV, stdout, exit });
  const claimArgv = ['node', 'plan-files.cjs', 'claim'];
  const checkArgv = (target: string): string[] => ['node', 'plan-files.cjs', 'check', target];
  const stamp = (): Date => new Date(2026, 10, 8, 14, 5, 30);

  /** A claimed run folder in a root of its own, so no test sees another's folders. */
  const claimedRoot = (): { readonly dir: string; readonly target: string } => {
    const dir = fs.mkdtempSync(path.join(base, 'claimed-'));
    const runDir = path.join(dir, '.devflow', 'docs', 'plan', '2026-11-08_1405');
    fs.mkdirSync(runDir, { recursive: true });
    return { dir, target: path.join(runDir, 'explore-1.md') };
  };

  const branchArgv = ['-c', 'core.fsmonitor=false', 'branch', '--show-current'];
  const listArgv = ['node', PLAN_SCRIPT, 'list', 'reviews', 'open'];

  it('refuses an undecodable checkout root before reading a branch', () => {
    const lines = quiet();
    const { exec, recorded } = scriptedExec([{ tool: 'git', args: TOPLEVEL_ARGV, stdout: Buffer.from([0x2f, 0xff, 0x0a]) }]);
    expect(planScript.main(listArgv, { exec, now: stamp, cwd: root })).toEqual({ code: 4, line: '' });
    expect(recorded.map(c => c.args)).toEqual([TOPLEVEL_ARGV]);
    expect(lines).toHaveLength(1);
  });

  it.each([
    { reason: 'non-zero exit', exit: 1, stdout: Buffer.from('feature/topic\n') },
    { reason: 'invalid UTF-8', exit: 0, stdout: Buffer.from([0xff, 0x0a]) },
  ])('reports a branch read error rather than an empty listing on $reason', ({ exit, stdout }) => {
    const lines = quiet();
    const { exec, recorded } = scriptedExec([toplevel(`${root}\n`), { tool: 'git', args: branchArgv, exit, stdout }]);
    expect(planScript.main(listArgv, { exec, now: stamp, cwd: root })).toEqual({ code: 4, line: '' });
    expect(recorded.map(c => c.args)).toEqual([TOPLEVEL_ARGV, branchArgv]);
    expect(lines).toHaveLength(1);
  });

  it('reads the branch once without a shell, redirects, or a git index call', () => {
    const lines = quiet();
    vi.stubEnv('GIT_DIR', '/not-this-repo');
    vi.stubEnv('GIT_WORK_TREE', '/not-this-worktree');
    vi.stubEnv('GIT_INDEX_FILE', '/not-this-index');
    const { exec, recorded } = scriptedExec([toplevel(`${root}\n`), { tool: 'git', args: branchArgv, stdout: 'feature/review/topic\n' }]);
    const cwd = path.join(root, 'package');
    const out = planScript.main(listArgv, { exec, now: stamp, cwd });
    expect(out).toEqual({ code: 0, line: 'COUNT=0 STAMPS=0 DIR=none' });
    expect(recorded.map(c => c.args)).toEqual([TOPLEVEL_ARGV, branchArgv]);
    for (const call of recorded) {
      expect(call.file).toBe('git');
      expect(call.opts).toMatchObject({ cwd, shell: false, maxBuffer: expect.any(Number) });
      expect(call.opts.timeout).toBeUndefined();
      for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) expect(call.opts.env).not.toHaveProperty(key);
    }
    expect(lines).toEqual([]);
  });

  it('runs every git call by argv, with no shell and no time limit of its own', () => {
    quiet();
    const { exec, recorded } = scriptedExec([toplevel(`${root}\n`), lsFiles('')]);
    const out = planScript.main(claimArgv, { exec, now: stamp, cwd: root });
    expect(out.code).toBe(0);
    expect(recorded.map(c => c.file)).toEqual(['git', 'git']);
    expect(recorded.map(c => c.args)).toEqual([TOPLEVEL_ARGV, LS_FILES_ARGV]);
    for (const call of recorded) {
      expect(call.opts.shell, call.args.join(' ')).toBe(false);
      expect(call.opts.timeout, call.args.join(' ')).toBeUndefined();
      expect(typeof call.opts.maxBuffer, call.args.join(' ')).toBe('number');
    }
  });

  it.each([
    ['cannot be started', 'ENOENT'],
    ['times out', 'ETIMEDOUT'],
  ])('fails closed with exit 4 when git %s for the toplevel', (_label, spawnError) => {
    const lines = quiet();
    const { exec } = scriptedExec([{ tool: 'git', args: TOPLEVEL_ARGV, spawnError }]);
    expect(planScript.main(claimArgv, { exec, now: stamp, cwd: root })).toEqual({ code: 4, line: '' });
    expect(lines).toEqual(['plan-files: git did not answer — failing closed\n']);
  });

  it('fails closed with exit 4, and makes no folder, when the tracked-file listing fails', () => {
    const lines = quiet();
    const fresh = path.join(base, 'fresh');
    fs.mkdirSync(fresh);
    const { exec } = scriptedExec([toplevel(`${fresh}\n`), lsFiles('', 128)]);
    expect(planScript.main(claimArgv, { exec, now: stamp, cwd: fresh })).toEqual({ code: 4, line: '' });
    expect(lines).toHaveLength(1);
    expect(fs.readdirSync(fresh)).toEqual([]);
  });

  it('runs the tracked-file listing without the variables that redirect git, and keeps the others', () => {
    quiet();
    const fresh = fs.mkdtempSync(path.join(base, 'env-'));
    vi.stubEnv('GIT_INDEX_FILE', path.join(fresh, 'empty-index'));
    vi.stubEnv('GIT_DIR', path.join(fresh, 'other.git'));
    vi.stubEnv('GIT_LITERAL_PATHSPECS', '1');
    vi.stubEnv('PLAN_FILES_KEPT', 'kept');
    const { exec, recorded } = scriptedExec([toplevel(`${fresh}\n`), lsFiles('')]);
    expect(planScript.main(claimArgv, { exec, now: stamp, cwd: fresh }).code).toBe(0);
    const listing = recorded.find(call => call.args.includes('ls-files'));
    expect(listing, 'the listing call must be made').toBeDefined();
    const env = (listing?.opts.env ?? {}) as Record<string, string | undefined>;
    expect(env.GIT_INDEX_FILE).toBeUndefined();
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_LITERAL_PATHSPECS).toBeUndefined();
    expect(env.PLAN_FILES_KEPT).toBe('kept');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
  });

  it('fails closed with exit 4, and prints nothing, when check gets no answer to the tracked-file listing', () => {
    const lines = quiet();
    const { dir, target } = claimedRoot();
    const { exec } = scriptedExec([toplevel(`${dir}\n`), lsFiles('', 128)]);
    expect(planScript.main(checkArgv(target), { exec })).toEqual({ code: 4, line: '' });
    expect(lines).toEqual(['plan-files: git did not answer for the plan folder — failing closed\n']);
  });

  it('fails closed with exit 4, not as a tracked folder, when check gets a listing that overflows', () => {
    const lines = quiet();
    const { dir, target } = claimedRoot();
    const { exec } = scriptedExec([toplevel(`${dir}\n`), lsFiles(`${'x'.repeat(4097)}\0`)]);
    expect(planScript.main(checkArgv(target), { exec })).toEqual({ code: 4, line: '' });
    expect(lines).toEqual(['plan-files: git did not answer for the plan folder — failing closed\n']);
  });

  it('fails closed with exit 2 when the listing names a tracked entry, whatever the exit status', () => {
    const lines = quiet();
    const fresh = path.join(base, 'tracked');
    fs.mkdirSync(fresh);
    const { exec } = scriptedExec([toplevel(`${fresh}\n`), lsFiles('.devflow/docs/plan/x/a-1.md\0', 1)]);
    expect(planScript.main(claimArgv, { exec, now: stamp, cwd: fresh })).toEqual({ code: 2, line: '' });
    expect(lines).toHaveLength(1);
    expect(fs.readdirSync(fresh)).toEqual([]);
  });

  it('fails closed with exit 2 when git names a toplevel that holds a control character', () => {
    const lines = quiet();
    const { exec } = scriptedExec([toplevel(`${root}\tx\n`)]);
    expect(planScript.main(claimArgv, { exec, now: stamp, cwd: root })).toEqual({ code: 2, line: '' });
    expect(lines).toHaveLength(1);
  });

  it('fails closed with exit 4 when git answers with a path that is not absolute', () => {
    const lines = quiet();
    const { exec } = scriptedExec([toplevel('relative/path\n')]);
    expect(planScript.main(claimArgv, { exec, now: stamp, cwd: root })).toEqual({ code: 4, line: '' });
    expect(lines).toHaveLength(1);
  });

  it('never throws: an exec that throws fails closed with exit 4', () => {
    const lines = quiet();
    const exec: ExecFn = () => {
      throw new Error('boom');
    };
    expect(planScript.main(claimArgv, { exec, now: stamp, cwd: root })).toEqual({ code: 4, line: '' });
    expect(lines).toEqual(['plan-files: internal error — failing closed\n']);
  });

  it('never throws on a bad argv', () => {
    quiet();
    expect(planScript.main(null as unknown as string[]).code).toBe(1);
    expect(planScript.main(['node', 'plan-files.cjs', 'check', 7 as unknown as string]).code).toBe(1);
  });
});

describe('plan-files.cjs hash reads the file it checked', () => {
  /** The fs module object the script and its bounded reader share, so a spy reaches both. */
  const nodeFs = createRequire(import.meta.url)('fs') as typeof fs;
  const hashArgv = (file: string): string[] => ['node', 'plan-files.cjs', 'hash', file];
  let base: string;
  let lines: string[];

  beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-files-hash-')));
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const quiet = (): void => {
    lines = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
  };

  it('hashes a regular file, and one of exactly the size bound', () => {
    quiet();
    const small = path.join(base, 'small.md');
    fs.writeFileSync(small, 'plan\n');
    expect(planScript.main(hashArgv(small))).toEqual({
      code: 0,
      line: `SHA256=${createHash('sha256').update('plan\n').digest('hex')}`,
    });
    const bound = 16 * 1024 * 1024;
    const full = path.join(base, 'full.md');
    fs.writeFileSync(full, '');
    fs.truncateSync(full, bound);
    expect(planScript.main(hashArgv(full))).toEqual({
      code: 0,
      line: `SHA256=${createHash('sha256').update(Buffer.alloc(bound)).digest('hex')}`,
    });
    expect(lines).toEqual([]);
  });

  it('refuses a link put in place of the file after the lstat: the read never follows it', () => {
    quiet();
    const real = path.join(base, 'real.md');
    fs.writeFileSync(real, 'secret\n');
    const link = path.join(base, 'swapped.md');
    fs.symlinkSync(real, link);
    // The lstat sees the regular file that stood at the path; the link stands there by the read.
    const lstat = nodeFs.lstatSync;
    const spy = vi.spyOn(nodeFs, 'lstatSync').mockImplementation(
      ((p: fs.PathLike) => lstat(p === link ? real : p)) as typeof nodeFs.lstatSync,
    );
    expect(planScript.main(hashArgv(link))).toEqual({ code: 2, line: '' });
    expect(spy.mock.calls.some(([p]) => p === link), 'the seed must land').toBe(true);
    expect(lines).toEqual(['plan-files: the file cannot be read — failing closed\n']);
  });
});

describe('plan-files.cjs collect', () => {
  const end = '<!-- end of review report -->';
  const report = (title: string) => `# ${title} Review Report\r\n\r\nNo\tfindings.\r\n${end}\r\n`;
  const frame = (text: string) => text.replace(/^(?=[^\n])/gm, '  ');
  const cjsFs = createRequire(import.meta.url)('fs') as typeof fs;
  let root: string;
  let dir: string;
  let machineDir: string;
  let copies: string;
  let stderr: string[];

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'collect-'));
    dir = path.join(root, '.devflow/docs/reviews/topic/2026-12-24_1200');
    machineDir = path.join(root, 'home/.devflow');
    copies = path.join(machineDir, 'report-copies/test-session');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(copies, { recursive: true, mode: 0o700 });
    stderr = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(line => { stderr.push(String(line)); return true; });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const collect = (pairs: readonly string[], target = dir, gitRoot = root) => {
    const { exec } = scriptedExec([{ tool: 'git', args: TOPLEVEL_ARGV, stdout: `${gitRoot}\n` }]);
    return planScript.main(['node', PLAN_SCRIPT, 'collect', target, ...pairs], {
      exec, cwd: root, machineDir, sessionId: 'test-session',
    });
  };
  const copy = (id: string, text: string | Buffer) => fs.writeFileSync(path.join(copies, `${id}.md`), text, { mode: 0o600 });
  const cutPath = (name = 'security') => path.join(dir, `${name}.md.cut`);
  const keptLine = (name: string, file: string, temporary = false) =>
    `plan-files: KEPT ${name}: ${JSON.stringify(file)}${temporary ? ' (temporary copy; a new run deletes it)' : ''}\n`;
  const claimRun = () => {
    const { exec } = scriptedExec([{ tool: 'git', args: TOPLEVEL_ARGV, stdout: `${root}\n` }]);
    return planScript.main(['node', PLAN_SCRIPT, 'claim', 'reviews', 'topic'], {
      exec, cwd: root, machineDir, sessionId: 'test-session',
    });
  };
  const saveLines = (...lines: string[]) => ({ code: 0, line: lines.join('\n') });

  it('saves two exact copies in argument order, with the normal new file mode, and consumes them', () => {
    const performance = report('Performance');
    const security = report('Security');
    copy('p', performance);
    copy('s', security);
    expect(collect(['performance=p', 'security=s'])).toEqual(saveLines('performance: saved', 'security: saved'));
    expect(fs.readFileSync(path.join(dir, 'performance.md'), 'utf8') === performance).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'security.md'), 'utf8') === security).toBe(true);
    expect(fs.statSync(path.join(dir, 'security.md')).mode & 0o777).toBe(0o666 & ~process.umask());
    expect(fs.readdirSync(copies)).toEqual([]);
    expect(stderr).toEqual([]);
  });

  it('saves a framed private copy from its title and prints one safe note', () => {
    const text = report('Security');
    copy('s', frame(`Report \u{1F680}.\r\n${text}`));
    expect(collect(['security=s'])).toEqual(saveLines('security: saved'));
    expect(fs.readFileSync(path.join(dir, 'security.md'))).toEqual(Buffer.from(text));
    expect(fs.readdirSync(copies)).toEqual([]);
    expect(stderr).toEqual(['plan-files: NOTE security: 13 characters before the start line were left out: Report ?.\n']);
  });

  it('saves a private copy through its end line and keeps the exact source bytes', () => {
    const text = report('Security');
    const source = Buffer.concat([Buffer.from(`\r\n${text}## Private notes\r\n`), Buffer.from([0xff]), Buffer.from('\r\n\r\n')]);
    copy('s', source);
    expect(collect(['security=s'])).toEqual(saveLines('security: saved'));
    expect(fs.readFileSync(path.join(dir, 'security.md'))).toEqual(Buffer.from(text));
    expect(fs.readFileSync(cutPath())).toEqual(source);
    expect(fs.readdirSync(copies)).toEqual([]);
    expect(stderr).toEqual([
      keptLine('security', cutPath()),
      'plan-files: NOTE security: 21 characters after the end line were left out: ## Private notes\n',
    ]);
  });

  it.each(['arrives', 'rename'])('names the cut file and replaces nothing if the final file %s after the cut save', kind => {
    const final = path.join(dir, 'security.md');
    const text = `${report('Security')}## Private notes\n`;
    copy('s', text);
    if (kind === 'arrives') {
      const copyFile = cjsFs.copyFileSync;
      vi.spyOn(cjsFs, 'copyFileSync').mockImplementationOnce((from, to, mode) => {
        copyFile(from, to, mode);
        fs.writeFileSync(final, 'existing');
      });
    } else {
      vi.spyOn(cjsFs, 'renameSync').mockImplementation(() => { throw new Error('rename'); });
    }
    const reason = kind === 'arrives' ? 'check failed' : 'write failed';
    expect(collect(['security=s'])).toEqual(saveLines(`security: not saved (${reason})`));
    expect(fs.existsSync(final) ? fs.readFileSync(final, 'utf8') : null).toBe(kind === 'arrives' ? 'existing' : null);
    expect(fs.readFileSync(cutPath(), 'utf8')).toBe(text);
    expect(stderr).toContain(keptLine('security', cutPath()));
  });

  it('does not save a report with private notes if a cut file already exists', () => {
    const stage = path.join(dir, 'security.md.part');
    const text = `${report('Security')}## Private notes\r\n`;
    fs.writeFileSync(stage, text);
    fs.writeFileSync(cutPath(), 'Earlier copy.\n');
    expect(collect(['security=@written'])).toEqual(saveLines('security: not saved (write failed)'));
    expect(fs.readFileSync(cutPath(), 'utf8')).toBe('Earlier copy.\n');
    expect(fs.readFileSync(stage, 'utf8')).toBe(text);
    expect(fs.existsSync(path.join(dir, 'security.md'))).toBe(false);
    expect(stderr).toContain(keptLine('security', stage));
  });

  it('gives no copy when the first title after text names another focus', () => {
    copy('p', `Report follows.\r\n${report('Performance')}`);
    expect(collect(['security=p'])).toEqual(saveLines('security: no copy'));
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(stderr).toEqual([]);
  });

  it('keeps the exact private bytes when another trust tier comes first', () => {
    const research = dir.replace('/reviews/', '/research/');
    fs.mkdirSync(research, { recursive: true });
    const bytes = Buffer.from('Report follows.\r\n<!-- trust: untrusted -->\r\n# Codebase Research\r\nDraft.\r\n'
      + '<!-- trust: trusted -->\r\n# Codebase Research\r\nBody.\r\n<!-- end of research report -->\r\n');
    copy('c', bytes);
    expect(collect(['codebase=c'], research)).toEqual(saveLines('codebase: not saved (no start line)'));
    const cut = path.join(research, 'codebase.md.cut');
    expect(fs.readdirSync(research)).toEqual(['codebase.md.cut']);
    expect(fs.readFileSync(cut)).toEqual(bytes);
    expect(stderr).toContain(keptLine('codebase', cut));
  });

  it('keeps exact private bytes after refusal and the next claim of the same session', () => {
    const bytes = Buffer.concat([Buffer.from('```md\r\n# Security Review Report\r\n\tBody '), Buffer.from([0xff])]);
    copy('s', bytes);
    copy('p', report('Performance'));
    expect(collect(['security=s', 'performance=p'])).toEqual(saveLines('security: not saved (no start line)', 'performance: saved'));
    expect(stderr).toContain(keptLine('security', cutPath()));
    expect(fs.readdirSync(copies)).toEqual([]);
    expect(fs.readdirSync(dir).sort()).toEqual(['performance.md', 'security.md.cut']);
    expect(fs.readFileSync(cutPath()).equals(bytes)).toBe(true);
    expect(fs.statSync(cutPath()).mode & 0o777).toBe(fs.statSync(path.join(dir, 'performance.md')).mode & 0o777);
    copy('t', report('Testing'));
    expect(collect(['testing=t'])).toEqual(saveLines('testing: saved'));
    copy('old', 'clear on claim');
    expect(claimRun()).toMatchObject({ code: 0, line: expect.stringMatching(/^RUN_DIR=/) });
    expect(fs.existsSync(path.join(copies, 'old.md'))).toBe(false);
    expect(fs.readFileSync(cutPath()).equals(bytes)).toBe(true);
  });

  it('saves the good reports on both sides of an unknown name', () => {
    copy('s', report('Security'));
    copy('p', report('Performance'));
    expect(collect(['security=s', 'unknown=s', 'performance=p'])).toEqual(
      saveLines('security: saved', 'unknown: not saved (check failed)', 'performance: saved'),
    );
    expect(fs.readdirSync(dir).sort()).toEqual(['performance.md', 'security.md']);
  });

  it('refuses both uses of a repeated name without losing another report', () => {
    copy('s', report('Security'));
    copy('p', report('Performance'));
    expect(collect(['security=s', 'performance=p', 'security=p'])).toEqual(
      saveLines('security: not saved (check failed)', 'performance: saved', 'security: not saved (check failed)'),
    );
    expect(fs.readdirSync(dir)).toEqual(['performance.md']);
    expect(fs.readdirSync(copies)).toEqual(['s.md']);
  });

  it('saves a summary and both staged and copied focus reports in one call', () => {
    const summary = '# Code Review Summary\nNo findings.\n<!-- end of review summary -->\n';
    fs.writeFileSync(path.join(dir, 'security.md.part'), report('Security'));
    copy('p', report('Performance'));
    copy('summary', summary);
    expect(collect(['security=@written', 'review-summary=summary', 'performance=p'])).toEqual(
      saveLines('security: saved', 'review-summary: saved', 'performance: saved'),
    );
    expect(fs.readdirSync(dir).sort()).toEqual(['performance.md', 'review-summary.md', 'security.md']);
  });

  it('prints an unsafe name as an invalid name in both outputs', () => {
    expect(collect(['security\n=none'])).toEqual(saveLines('(invalid name): not saved (check failed)'));
    expect(stderr).toEqual([expect.stringMatching(/^plan-files: \(invalid name\): [^\n]+\n$/)]);
  });

  it('gives no copy when a valid name has no equals sign', () => {
    expect(collect(['security'])).toEqual(saveLines('security: no copy'));
  });

  it('refuses a bad path, another root, and no answer from git', () => {
    const pair = ['security=none'];
    expect(collect(pair, 'relative')).toEqual({ code: 2, line: '' });
    expect(collect(pair, dir, path.dirname(root))).toEqual({ code: 2, line: '' });
    expect(collect(pair, dir, 'not-absolute')).toEqual({ code: 4, line: '' });
    const { exec } = scriptedExec([{ tool: 'git', args: TOPLEVEL_ARGV, spawnError: 'ENOENT' }]);
    expect(planScript.main(['node', PLAN_SCRIPT, 'collect', dir, ...pair], {
      exec, cwd: root, machineDir, sessionId: 'test-session',
    })).toEqual({ code: 4, line: '' });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.each(['foreign', 'preparatory directory', 'linked', 'double-named', 'linked-folder', 'dangling final', 'FIFO final'])('refuses the whole call for a %s entry', kind => {
    const source = path.join(root, 'source');
    const stage = path.join(dir, 'security.md.part');
    fs.writeFileSync(source, 'untouched');
    if (kind === 'foreign') fs.writeFileSync(path.join(dir, 'foreign'), 'untouched');
    if (kind === 'preparatory directory') fs.mkdirSync(path.join(dir, 'diff.patch'));
    if (kind === 'linked') fs.symlinkSync(source, stage);
    if (kind === 'double-named') fs.linkSync(source, stage);
    if (kind === 'dangling final') fs.symlinkSync(path.join(root, 'gone'), path.join(dir, 'security.md'));
    if (kind === 'FIFO final') expect(makeFifo(path.join(dir, 'security.md'), root)).toBe(true);
    if (kind === 'linked-folder') {
      fs.renameSync(dir, `${dir}-moved`);
      fs.symlinkSync(`${dir}-moved`, dir);
    }
    copy('s', report('Security'));
    const entries = () => fs.readdirSync(dir).map(name => {
      const { ino, mode } = fs.lstatSync(path.join(dir, name));
      return { name, ino, mode };
    });
    const before = entries();
    expect(collect(['performance=s'])).toEqual({ code: 2, line: '' });
    expect(collect(['security=@written'])).toEqual({ code: 2, line: '' });
    expect(entries()).toEqual(before);
    expect(fs.readFileSync(source, 'utf8')).toBe('untouched');
  }, childTestTimeout());

  it.each(['mode', 'owner', 'link'])('refuses a copy with a bad %s without a fallback or a save', defect => {
    const source = path.join(copies, 's.md');
    const other = path.join(root, 'other');
    fs.writeFileSync(other, report('Security'), { mode: 0o600 });
    if (defect === 'link') fs.symlinkSync(other, source);
    else copy('s', report('Security'));
    if (defect === 'mode') fs.chmodSync(source, 0o640);
    if (defect === 'owner') {
      const stat = cjsFs.fstatSync;
      vi.spyOn(cjsFs, 'fstatSync').mockImplementation((fd, ...options) => {
        const entry = stat(fd, ...options);
        return Object.assign(entry, { uid: Number(entry.uid) + 1 });
      });
    }
    expect(collect(['security=s'])).toEqual(saveLines('security: not saved (check failed)'));
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(fs.readFileSync(other, 'utf8')).toBe(report('Security'));
  });

  it('keeps a staged report from a different owner without a save', () => {
    const stage = path.join(dir, 'security.md.part');
    const text = report('Security');
    fs.writeFileSync(stage, text);
    const stat = cjsFs.fstatSync;
    vi.spyOn(cjsFs, 'fstatSync').mockImplementationOnce((fd, ...options) => {
      const entry = stat(fd, ...options);
      return Object.assign(entry, { uid: Number(entry.uid) + 1 });
    });
    expect(collect(['security=@written'])).toEqual(saveLines('security: not saved (check failed)'));
    expect(fs.readdirSync(dir)).toEqual(['security.md.part']);
    expect(fs.readFileSync(stage, 'utf8') === text).toBe(true);
  });

  it('saves a fenced stored copy as an exact report', () => {
    const text = report('Security');
    copy('s', '```md\n' + text + '```\n');
    expect(collect(['security=s'])).toEqual(saveLines('security: saved'));
    expect(fs.readFileSync(path.join(dir, 'security.md'), 'utf8') === text).toBe(true);
  });

  it('keeps a final report that appears while it reads the copy', () => {
    copy('s', report('Security'));
    const final = path.join(dir, 'security.md');
    const open = cjsFs.openSync;
    vi.spyOn(cjsFs, 'openSync').mockImplementation((file, ...args) => {
      if (file === path.join(copies, 's.md')) fs.writeFileSync(final, 'kept', { flag: 'wx' });
      return open(file, ...args);
    });
    expect(collect(['security=s'])).toEqual(saveLines('security: not saved (check failed)'));
    expect(fs.readFileSync(final, 'utf8')).toBe('kept');
  });

  it('keeps a prior save and handles a read failure and an absent copy by name', () => {
    copy('s', report('Security'));
    copy('p', report('Performance'));
    const open = cjsFs.openSync;
    vi.spyOn(cjsFs, 'openSync').mockImplementation((file, ...args) => {
      if (file === path.join(copies, 'p.md')) throw new Error('read failure');
      return open(file, ...args);
    });
    expect(collect(['security=s', 'performance=p', 'testing=none'])).toEqual(
      saveLines('security: saved', 'performance: not saved (check failed)', 'testing: no copy'),
    );
    expect(fs.readdirSync(dir)).toEqual(['security.md']);
    expect(fs.readdirSync(copies)).toEqual(['p.md']);
    expect(stderr).toEqual([expect.stringMatching(/^plan-files: performance: [^\n]+\n$/), keptLine('performance', path.join(copies, 'p.md'), true)]);
  });

  it('gives each possible answer in argument order', () => {
    copy('good', report('Testing'));
    copy('start', 'No heading.\n');
    copy('end', '# Performance Review Report\nNo end line.\n');
    copy('mode', report('Complexity'));
    fs.chmodSync(path.join(copies, 'mode.md'), 0o640);
    copy('write', report('Regression'));
    const rename = cjsFs.renameSync;
    vi.spyOn(cjsFs, 'renameSync').mockImplementation((from, to) => {
      if (to === path.join(dir, 'regression.md')) throw new Error('rename');
      rename(from, to);
    });
    const answers = [
      ['regression', 'write', 'not saved (write failed)'], ['complexity', 'mode', 'not saved (check failed)'],
      ['reliability', 'none', 'no copy'], ['performance', 'end', 'not saved (no end line)'],
      ['security', 'start', 'not saved (no start line)'], ['testing', 'good', 'saved'],
    ];
    expect(collect(answers.map(([name, id]) => `${name}=${id}`))).toEqual(
      saveLines(...answers.map(([name, , answer]) => `${name}: ${answer}`)),
    );
    expect(fs.readdirSync(dir).sort()).toEqual(['performance.md.cut', 'regression.md.cut', 'security.md.cut', 'testing.md']);
    expect(fs.readFileSync(cutPath('performance'), 'utf8')).toBe('# Performance Review Report\nNo end line.\n');
    expect(fs.readFileSync(cutPath('regression'), 'utf8')).toBe(report('Regression'));
    expect(fs.readdirSync(copies)).toEqual(['mode.md']);
    expect(stderr).toContain(keptLine('performance', cutPath('performance')));
    expect(stderr.join('')).not.toContain('KEPT testing:');
  });

  it('warns that the next claim deletes a private copy when the cut save fails', () => {
    const source = path.join(copies, 's.md');
    copy('s', 'Missing heading\n');
    vi.spyOn(cjsFs, 'mkdtempSync').mockImplementationOnce(() => { throw new Error('temp'); });
    expect(collect(['security=s'])).toEqual(saveLines('security: not saved (no start line)'));
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(fs.readFileSync(source, 'utf8')).toBe('Missing heading\n');
    expect(stderr).toContain(keptLine('security', source, true));
    expect(claimRun()).toMatchObject({ code: 0, line: expect.stringMatching(/^RUN_DIR=/) });
    expect(fs.existsSync(source)).toBe(false);
  });

  it('keeps a single-link cut with the stage mode when hard links are unavailable', () => {
    const stage = path.join(dir, 'security.md.part');
    fs.writeFileSync(stage, 'Missing heading\n');
    fs.chmodSync(stage, 0o644);
    vi.spyOn(cjsFs, 'linkSync').mockImplementation(() => { throw new Error('hard links unavailable'); });
    const mask = process.umask(0o077);
    try {
      expect(collect(['security=@written'])).toEqual(saveLines('security: not saved (no start line)'));
    } finally {
      process.umask(mask);
    }
    expect(fs.readdirSync(dir)).toEqual(['security.md.cut']);
    const { mode, nlink } = fs.statSync(cutPath());
    expect(mode & 0o777).toBe(0o644);
    expect(nlink).toBe(1);
    expect(stderr).toContain(keptLine('security', cutPath()));
    expect(collect(['testing=none'])).toEqual(saveLines('testing: no copy'));
  });

  it.each(['none', 'no-such-copy', 's'])('names a standing stage and leaves it for a later call (%s)', value => {
    const text = report('Security');
    const stage = path.join(dir, 'security.md.part');
    fs.writeFileSync(stage, text);
    copy('s', 'Missing heading\n');
    expect(collect([`security=${value}`])).toEqual(saveLines('security: not saved (check failed)'));
    expect(fs.readFileSync(stage, 'utf8')).toBe(text);
    expect(stderr).toContain(keptLine('security', stage));
    expect(fs.existsSync(cutPath())).toBe(value === 's');
    if (value === 's') expect(stderr).toContain(keptLine('security', cutPath()));
    expect(collect(['security=@written'])).toEqual(saveLines('security: saved'));
    expect(fs.readFileSync(path.join(dir, 'security.md'), 'utf8')).toBe(text);
  });

  it.each(['before collection', 'during publication'])('never replaces a cut file that appears %s', when => {
    const cut = cutPath();
    const source = path.join(copies, 's.md');
    copy('s', 'Missing heading\r\n');
    if (when === 'before collection') fs.writeFileSync(cut, 'prior bytes');
    else {
      const chmod = cjsFs.chmodSync;
      vi.spyOn(cjsFs, 'chmodSync').mockImplementationOnce((file, mode) => {
        chmod(file, mode);
        fs.writeFileSync(cut, 'prior bytes');
      });
    }
    expect(collect(['security=s'])).toEqual(saveLines('security: not saved (no start line)'));
    expect(fs.readFileSync(cut, 'utf8')).toBe('prior bytes');
    expect(fs.readFileSync(source, 'utf8')).toBe('Missing heading\r\n');
    expect(stderr).toContain(keptLine('security', source, true));
  });

  it('keeps the bytes after the report check throws', () => {
    copy('s', report('Security'));
    vi.spyOn(process, 'umask').mockImplementationOnce(() => { throw new Error('cannot read mode'); });
    expect(collect(['security=s'])).toEqual(saveLines('security: not saved (check failed)'));
    expect(fs.readdirSync(dir)).toEqual(['security.md.cut']);
    expect(fs.readFileSync(cutPath(), 'utf8')).toBe(report('Security'));
    expect(fs.readdirSync(copies)).toEqual([]);
    expect(stderr).toContain(keptLine('security', cutPath()));
  });

  it.each(['security.md', 'security.md.part'])('never approves a fallback over a target that appears at %s', leaf => {
    const open = cjsFs.opendirSync;
    vi.spyOn(cjsFs, 'opendirSync').mockImplementationOnce((...args) => {
      const listing = open(...args);
      const close = listing.closeSync.bind(listing);
      vi.spyOn(listing, 'closeSync').mockImplementationOnce(() => {
        close();
        fs.symlinkSync(path.join(root, 'absent'), path.join(dir, leaf));
      });
      return listing;
    });
    expect(collect(['security=none'])).toEqual(saveLines('security: not saved (check failed)'));
    expect(fs.lstatSync(path.join(dir, leaf)).isSymbolicLink()).toBe(true);
  });

  it('gives no copy for swapped review titles or swapped research titles before the trust check', () => {
    copy('s', report('Security'));
    copy('p', report('Performance'));
    expect(collect(['security=p', 'performance=s'])).toEqual(saveLines('security: no copy', 'performance: no copy'));
    const research = dir.replace('/reviews/', '/research/');
    fs.mkdirSync(research, { recursive: true });
    const footer = 'Findings.\n<!-- end of research report -->\n';
    copy('c', `<!-- trust: trusted -->\n# Codebase Research\n${footer}`);
    copy('e', `<!-- trust: untrusted -->\n# External Research\n${footer}`);
    expect(collect(['codebase=e', 'external=c'], research)).toEqual(saveLines('codebase: no copy', 'external: no copy'));
    copy('c', `<!-- trust: untrusted -->\n# Codebase Research\n${footer}`);
    expect(fs.readdirSync(research)).toEqual([]);
    expect(collect(['codebase=c'], research)).toEqual(saveLines('codebase: not saved (no start line)'));
    expect(fs.readdirSync(research)).toEqual(['codebase.md.cut']);
  });

  it('rejects reused, missing and malformed IDs but saves an unusual title with a note', () => {
    copy('s', report('An unusual focus'));
    fs.linkSync(path.join(copies, 's.md'), path.join(copies, 'shared.md'));
    expect(collect(['security=shared', 'performance=none'])).toEqual(saveLines('security: no copy', 'performance: no copy'));
    fs.unlinkSync(path.join(copies, 'shared.md'));
    expect(collect(['security=s', 'performance=s'])).toEqual(saveLines('security: no copy', 'performance: no copy'));
    expect(collect(['security=not-found', 'performance=../s'])).toEqual(saveLines('security: no copy', 'performance: no copy'));
    expect(collect(['security=s', 'performance='])).toEqual(saveLines('security: saved', 'performance: no copy'));
    expect(stderr).toEqual(['plan-files: NOTE security: the title does not name security\n']);
  });

  it('saves a free research question as the heading, without a title test or a note', () => {
    const research = dir.replace('/reviews/', '/research/');
    fs.mkdirSync(research, { recursive: true });
    copy('e', '<!-- trust: untrusted -->\n# Using {children} in React\nFindings.\n<!-- end of research report -->\n');
    expect(collect(['external=e'], research)).toEqual(saveLines('external: saved'));
    expect(stderr).toEqual([]);
  });

  it.each([0, 1])('collects staged reports and the summary with %i reports saved before', savedBefore => {
    const focuses = ['security', 'performance', 'architecture', 'complexity', 'consistency', 'regression', 'testing', 'reliability'];
    const pairs = (value: string) => focuses.map(name => `${name}=${value}`);
    expect(collect(pairs('none'))).toEqual(saveLines(...focuses.map(name => `${name}: no copy`)));
    const wrappers = [(text: string) => `\n${frame('```md\n' + text + '```\n')}\n`, frame, (text: string) => text];
    focuses.forEach((name, index) => {
      const stage = path.join(dir, `${name}.md.part`);
      fs.writeFileSync(stage, wrappers[index % wrappers.length](report(name)));
      fs.chmodSync(stage, 0o640);
    });
    expect(collect(pairs('none'))).toEqual(saveLines(...focuses.map(name => `${name}: not saved (check failed)`)));
    if (savedBefore > 0) expect(collect([pairs('@written')[0]])).toEqual(saveLines('security: saved'));
    expect(collect(pairs('@written').slice(savedBefore))).toEqual(
      saveLines(...focuses.slice(savedBefore).map(name => `${name}: saved`)),
    );
    for (const name of focuses) {
      const final = path.join(dir, `${name}.md`);
      expect(fs.readFileSync(final, 'utf8') === report(name)).toBe(true);
      expect(fs.statSync(final).mode & 0o777).toBe(0o640);
    }
    expect(collect(['review-summary=none'])).toEqual(saveLines('review-summary: no copy'));
  });

  it('saves the rest on a second copy call after a partial save', () => {
    fs.writeFileSync(path.join(dir, 'diff.patch'), 'diff');
    copy('s', report('Security'));
    expect(collect(['security=s', 'testing=t'])).toEqual(saveLines('security: saved', 'testing: no copy'));
    copy('t', report('Testing'));
    expect(collect(['testing=t'])).toEqual(saveLines('testing: saved'));
    expect(fs.readFileSync(path.join(dir, 'testing.md'), 'utf8') === report('Testing')).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'security.md'), 'utf8') === report('Security')).toBe(true);
  });

  it.each(['security.md', 'security.md.part'])('refuses only the copy pair with an existing %s', leaf => {
    const existing = path.join(dir, leaf);
    fs.writeFileSync(existing, 'kept');
    copy('s', report('Security'));
    copy('p', report('Performance'));
    expect(collect(['security=s', 'performance=p'])).toEqual(
      saveLines('security: not saved (check failed)', 'performance: saved'),
    );
    expect(fs.readFileSync(existing, 'utf8')).toBe('kept');
    expect(fs.readFileSync(path.join(dir, 'performance.md'), 'utf8') === report('Performance')).toBe(true);
    expect(fs.readdirSync(copies)).toEqual([]);
    expect(fs.readdirSync(dir)).toContain('security.md.cut');
    expect(fs.readFileSync(cutPath(), 'utf8')).toBe(report('Security'));
    expect(stderr).toContain(keptLine('security', cutPath()));
  });

  it('never replaces a final report on fallback', () => {
    const final = path.join(dir, 'security.md');
    const stage = path.join(dir, 'security.md.part');
    fs.writeFileSync(final, 'kept');
    fs.writeFileSync(stage, report('Security'));
    expect(collect(['security=@written'])).toEqual(saveLines('security: not saved (check failed)'));
    expect(fs.readFileSync(final, 'utf8')).toBe('kept');
    expect(fs.readdirSync(dir).sort()).toEqual(['security.md', 'security.md.cut']);
    expect(fs.readFileSync(cutPath(), 'utf8') === report('Security')).toBe(true);
  });

  it('accepts 42 pairs with repeated names and gives a usage error for 43', () => {
    const repeated = Array<string>(41).fill('security=none');
    copy('p', report('Performance'));
    expect(collect([...repeated, 'performance=p', 'testing=none'])).toEqual({ code: 1, line: '' });
    expect(stderr).toEqual([expect.stringContaining('usage: node plan-files.cjs')]);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(collect([...repeated, 'performance=p'])).toEqual(saveLines(
      ...repeated.map(() => 'security: not saved (check failed)'), 'performance: saved',
    ));
  });

  it('keeps exact staging bytes with their mode and never returns no copy for a written name', () => {
    const stage = path.join(dir, 'security.md.part');
    const bytes = Buffer.from(frame(frame(report('Security'))));
    fs.writeFileSync(stage, bytes);
    fs.chmodSync(stage, 0o640);
    expect(collect(['security=@written', 'performance=@written'])).toEqual(
      saveLines('security: not saved (no start line)', 'performance: not saved (check failed)'),
    );
    expect(fs.readdirSync(dir)).toEqual(['security.md.cut']);
    expect(fs.readFileSync(cutPath()).equals(bytes)).toBe(true);
    expect(fs.statSync(cutPath()).mode & 0o777).toBe(0o640);
    expect(stderr).toContain(keptLine('security', cutPath()));
    fs.writeFileSync(stage, '# Security Review Report\nBody without end.\n');
    expect(collect(['security=@written'])).toEqual(saveLines('security: not saved (no end line)'));
    expect(fs.readFileSync(cutPath()).equals(bytes)).toBe(true);
    expect(fs.readFileSync(stage, 'utf8')).toBe('# Security Review Report\nBody without end.\n');
    expect(stderr).toContain(keptLine('security', stage));
  });
});

describe('plan-files.cjs finding locations', { timeout: 60_000 }, () => {
  let base: string;
  let home: string;
  let repo: string;
  let head: string;
  let dir: string;
  let copies: string;

  beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-files-locate-')));
    home = path.join(base, 'home');
    repo = path.join(base, 'repo');
    copies = path.join(base, 'machine/report-copies/test-session');
    fs.mkdirSync(home);
    fs.mkdirSync(copies, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    realGit(repo, home, ['init', '-q']);
    fs.writeFileSync(path.join(repo, 'src/three.ts'), 'a\nb\nc\n');
    fs.writeFileSync(path.join(repo, 'src/no end.ts'), 'a\nb');
    fs.writeFileSync(path.join(repo, 'src/[x]*.ts'), 'a\n');
    fs.writeFileSync(path.join(repo, 'src/\u00e9.ts'), 'a\n');
    fs.writeFileSync(path.join(repo, 'src/data.bin'), Buffer.from([0, 10, 0, 10]));
    fs.writeFileSync(path.join(repo, 'src/empty.ts'), '');
    fs.symlinkSync('three.ts', path.join(repo, 'src/link.ts'));
    realGit(repo, home, ['add', '-A']);
    realGit(repo, home, ['commit', '-q', '-m', 'files']);
    head = realGit(repo, home, ['rev-parse', 'HEAD']).trim();
    fs.writeFileSync(path.join(repo, 'src/three.ts'), 'a\n'.repeat(50));
    fs.writeFileSync(path.join(repo, 'src/later.ts'), 'a\n');
  });

  beforeEach(() => {
    dir = path.join(repo, '.devflow/docs/reviews/topic/2026-12-24_1200');
    fs.mkdirSync(dir, { recursive: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(path.join(repo, '.devflow'), { recursive: true, force: true });
  });

  afterAll(() => { fs.rmSync(base, { recursive: true, force: true }); });

  const locate = (locations: readonly string[], commit = head, cwd = repo) =>
    runResolver({ home, args: ['locate', commit, ...locations], cwd, script: PLAN_SCRIPT });

  const NO_FILE = 'needs a check (the reviewed commit has no such file, or it is empty)';
  const NOT_PLAIN = 'needs a check (not a path from the repository root)';

  it.each([
    ['src/three.ts:1', 'ok'], ['src/three.ts:3', 'ok'], ['src/three.ts:2-3', 'ok'],
    ['src/three.ts:4', 'needs a check (the file has 3 lines)'],
    ['src/three.ts:2-9', 'needs a check (the file has 3 lines)'],
    ['src/three.ts:3-2', 'needs a check (the line range is reversed)'],
    ['src/no end.ts:2', 'ok'], ['src/no end.ts:3', 'needs a check (the file has 2 lines)'],
    ['src/[x]*.ts:1', 'ok'], ['src/\u00e9.ts:1', 'ok'], ['src/data.bin:2', 'ok'],
    ['src/*.ts:1', NO_FILE], ['src/Three.ts:1', NO_FILE], ['src/later.ts:1', NO_FILE], ['src/empty.ts:1', NO_FILE],
    ['src/link.ts:1', NO_FILE], ['src:1', NO_FILE], [':(glob)src/**:1', NO_FILE],
    ['/etc/hosts:1', NOT_PLAIN], ['../repo/src/three.ts:1', NOT_PLAIN], ['./src/three.ts:1', NOT_PLAIN],
    ['src/three.ts:0', 'needs a check (no file and line given)'], ['src/three.ts', 'needs a check (no file and line given)'],
  ])('judges %s in the commit, not in the working tree: %s', (location, answer) => {
    const result = locate(['src/three.ts:1', location]);
    expect(result).toMatchObject({ status: 0, stdout: `src/three.ts:1: ok\n${location}: ${answer}\n`, stderr: '' });
  });

  it('reads from a subfolder with paths from the repository root', () => {
    expect(locate(['src/three.ts:3'], head, path.join(repo, 'src')).stdout).toBe('src/three.ts:3: ok\n');
  });

  it('never calls a location good or a file absent when the commit cannot be read', () => {
    expect(locate(['src/three.ts:1'], '0'.repeat(40)).stdout).toBe('src/three.ts:1: needs a check (git did not answer)\n');
  });

  it('refuses a name for a commit, a control character and a folder with no checkout', () => {
    expect(locate(['src/three.ts:1'], 'HEAD')).toMatchObject({ status: 1, stdout: '' });
    expect(locate([])).toMatchObject({ status: 1, stdout: '' });
    expect(locate(['a\nb:1'])).toMatchObject({ status: 2, stdout: '' });
    expect(locate(['src/three.ts:1'], head, home)).toMatchObject({ status: 2, stdout: '' });
  });

  const collect = (args: readonly string[]) => {
    const stderr: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(line => { stderr.push(String(line)); return true; });
    const outcome = planScript.main(['node', PLAN_SCRIPT, 'collect', dir, ...args], {
      cwd: repo, machineDir: path.join(base, 'machine'), sessionId: 'test-session',
    });
    return { outcome, stderr };
  };
  const copy = (text: string) => fs.writeFileSync(path.join(copies, 's.md'), text, { mode: 0o600 });
  const REPORT = [
    '# Security Review Report', '', '## Issues in Your Changes (BLOCKING)', '',
    '**[I1] HIGH: real** \u2014 `src/three.ts:3` \u2014 Confidence: 90%', '- Problem: p', '',
    '**[I2] CRITICAL: `call()` past the end** \u2014 `src/three.ts:40` \u2014 Confidence: 95%', '- Problem: p',
    '```', '**[I9] HIGH: quoted** \u2014 `gone.ts:1`', '```', '',
    '## Suggestions (Lower Confidence)', '',
    '- **[I3] LOW: gone** \u2014 `src/gone.ts:1` \u2014 Confidence: 60%', '  brief', '',
    '- **[I4] LOW: nowhere** \u2014 Confidence: 60%', '<!-- end of review report -->', '',
  ];

  it('marks each finding with a false location below its title and changes nothing else', () => {
    copy(REPORT.join('\n'));
    const { outcome, stderr } = collect(['--head', head, 'security=s']);
    expect(outcome).toEqual({ code: 0, line: 'security: saved' });
    expect(stderr).toEqual(['plan-files: NOTE security: findings with a location that needs a check: 3\n']);
    const expected = REPORT.flatMap(line => {
      if (line.startsWith('**[I2]')) return [line, '- Needs a check: the file has 3 lines'];
      if (line.startsWith('- **[I3]')) return [line, '  Needs a check: the reviewed commit has no such file, or it is empty'];
      if (line.startsWith('- **[I4]')) return [line, '  Needs a check: no file and line given'];
      return [line];
    });
    expect(fs.readFileSync(path.join(dir, 'security.md'), 'utf8')).toBe(expected.join('\n'));
  });

  it('saves the exact report with good locations, and with no commit given', () => {
    const good = REPORT.filter(line => !/^(?:- )?\*\*\[I[234]\]/.test(line)).join('\n');
    copy(good);
    expect(collect(['--head', head, 'security=s'])).toEqual({ outcome: { code: 0, line: 'security: saved' }, stderr: [] });
    expect(fs.readFileSync(path.join(dir, 'security.md'), 'utf8')).toBe(good);
    fs.unlinkSync(path.join(dir, 'security.md'));
    copy(REPORT.join('\n'));
    expect(collect(['security=s']).stderr).toEqual([]);
    expect(fs.readFileSync(path.join(dir, 'security.md'), 'utf8')).toBe(REPORT.join('\n'));
  });

  it('keeps every finding, marked, when git cannot read the commit', () => {
    copy(REPORT.join('\n'));
    expect(collect(['--head', 'f'.repeat(40), 'security=s']).outcome).toEqual({ code: 0, line: 'security: saved' });
    const saved = fs.readFileSync(path.join(dir, 'security.md'), 'utf8');
    expect(saved.match(/Needs a check: git did not answer/g)).toHaveLength(3);
    expect(saved).toContain('Needs a check: no file and line given');
  });

  it.each([['--head'], ['--head', 'HEAD', 'security=s'], ['--head', 'a'.repeat(40)]])('gives a usage error for %s %s', (...args) => {
    expect(collect(args).outcome).toEqual({ code: 1, line: '' });
  });
});

describe('plan-files.cjs boundary', () => {
  const { EXIT_CODES, OUTPUT_RE, settleOutcome } = planScript;
  const sha = 'a'.repeat(64);

  it.each([
    ['a claim', 'RUN_DIR=/a/b/2026-11-08_1405'],
    ['a check', 'OK=/a/b/explore-1.md'],
    ['a hash', `SHA256=${sha}`],
    ['an empty review listing', 'COUNT=0 STAMPS=0 DIR=none'],
    ['a review listing with a space in the path', 'COUNT=1 STAMPS=1000 DIR=/a/b c/2000-11-08_1400'],
  ])('passes %s only when its line passes the grammar', (_label, line) => {
    expect(OUTPUT_RE.test(line)).toBe(true);
    expect(settleOutcome({ code: EXIT_CODES.OK, line })).toEqual({ code: 0, line });
  });

  it.each([
    ['an empty line', ''],
    ['a relative path', 'RUN_DIR=a/b'],
    ['a relative checked path', 'OK=a/b'],
    ['a short digest', 'SHA256=abc'],
    ['a digest in capitals', `SHA256=${sha.toUpperCase()}`],
    ['a second line', 'OK=/a\nOK=/b'],
    ['a control character', 'OK=/a\tb'],
    ['another key', 'WORKTREE=/a'],
    ['a relative review path', 'COUNT=1 STAMPS=2 DIR=a/b'],
    ['a zero-padded review count', 'COUNT=01 STAMPS=2 DIR=none'],
    ['a review count with five digits', 'COUNT=10000 STAMPS=10000 DIR=none'],
    ['a review path before the stamp count', 'COUNT=1 DIR=/a STAMPS=2'],
    ['two review lines', 'COUNT=1 STAMPS=2 DIR=/a\nCOUNT=0 STAMPS=0 DIR=none'],
    ['a trailing newline in the result', 'COUNT=0 STAMPS=0 DIR=none\n'],
  ])('turns a success with %s into exit 4 and no output', (_label, line) => {
    expect(settleOutcome({ code: EXIT_CODES.OK, line })).toEqual({ code: 4, line: '' });
  });

  it('admits silent store and only the closed collect answers', () => {
    expect(settleOutcome({ code: 0, line: '' }, 'store')).toEqual({ code: 0, line: '' });
    expect(settleOutcome({ code: 0, line: 'OK=/a' }, 'store')).toEqual({ code: 4, line: '' });
    const line = ['security: saved', 'performance: no copy', 'research-summary: not saved (no start line)',
      'codebase: not saved (no end line)', 'functional: not saved (check failed)', 'regression: not saved (write failed)',
      'unknown: not saved (check failed)', '(invalid name): not saved (check failed)', 'functional: not saved (check failed)'].join('\n');
    expect(settleOutcome({ code: 0, line }, 'collect')).toEqual({ code: 0, line });
  });

  it.each(['made-up: saved', '(invalid name): no copy', 'bad/name: not saved (check failed)', 'security: not saved (unknown)', 'security: saved\t', 'security: saved\n', '',
    Array<string>(43).fill('security: not saved (check failed)').join('\n'), 'security: saved\nsecurity: no copy',
    'security: saved\nsecurity: not saved (check failed)', 'security: not saved (check failed)\nsecurity: no copy',
  ])('refuses collect output outside the closed grammar: %j', line => {
    expect(settleOutcome({ code: 0, line }, 'collect')).toEqual({ code: 4, line: '' });
  });

  it('keeps a usage or refusal code, prints nothing for a failure, and maps every other shape to exit 4', () => {
    expect(settleOutcome({ code: 1, line: 'OK=/a' })).toEqual({ code: 1, line: '' });
    expect(settleOutcome({ code: 2, line: '' })).toEqual({ code: 2, line: '' });
    expect(settleOutcome({ code: 4, line: '' })).toEqual({ code: 4, line: '' });
    expect(settleOutcome({ code: 7, line: '' })).toEqual({ code: 4, line: '' });
    expect(settleOutcome(null)).toEqual({ code: 4, line: '' });
    expect(settleOutcome({ code: 0 })).toEqual({ code: 4, line: '' });
  });
});
