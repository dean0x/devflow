/**
 * The backup session (`install-backup.ts`) in isolation: what it classifies, what it moves, what it
 * removes and what it keeps when a step fails. Every test works in a temp home, with the clock and
 * the random bytes injected, and nothing here reads or writes the real home.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  classify,
  createBackupSession,
  createPathSet,
  DEFAULT_ENTRY_CAP,
  escapeName,
  formatCappedList,
  runFolderName,
  type BackupSession,
  type BackupSessionOptions,
} from '../../src/targets/claude-code/install-backup.js';
import { assertTempHome, TEMP_HOME_PREFIX } from '../setup/home-isolation.js';

const CLOCK = new Date(Date.UTC(2026, 9, 30, 4, 55, 13, 987));
const RUN_NAME = '20261030T045513Z-a0a1a2a3';

const clock = (): Date => CLOCK;
const stampBytes = (size: number): Uint8Array => Uint8Array.from({ length: size }, (_, i) => 0xa0 + i);

const shipped = createPathSet([
  'commands/devflow/a.md',
  'commands/devflow/b.md',
  'skills/devflow:git/SKILL.md',
  'skills/devflow:git/references/pr/ensure.md',
  'skills/devflow:compliance/SKILL.md',
]);
/** A retired skill folder of the seeded sets; no registry ever named it. */
const OLD_SKILL = 'old';
const retired = createPathSet(['commands/devflow/old.md', `skills/devflow:${OLD_SKILL}/SKILL.md`]);
const sets = { shipped, retired };

let home: string;
let claudeDir: string;
let devflowDir: string;
let backupRoot: string;
let runFolder: string;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), TEMP_HOME_PREFIX));
  assertTempHome(home);
  console.log(`install-backup test home: ${await fs.realpath(home)}`);
  claudeDir = path.join(home, 'claude');
  devflowDir = path.join(home, 'devflow');
  backupRoot = path.join(devflowDir, 'install-backups');
  runFolder = path.join(backupRoot, RUN_NAME);
  await fs.mkdir(claudeDir, { recursive: true });
  await fs.mkdir(devflowDir, { recursive: true });
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

const at =(rel: string): string => path.join(claudeDir, ...rel.split('/'));
const inRun = (rel: string): string => path.join(runFolder, ...rel.split('/'));
const exists = (target: string): Promise<boolean> => fs.lstat(target).then(() => true, () => false);

async function put(rel: string, text = rel): Promise<string> {
  const target = at(rel);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, text);
  return target;
}

function open(overrides: Partial<BackupSessionOptions> = {}): BackupSession {
  return createBackupSession({ shipped, retired, claudeDir, devflowDir, now: clock, bytes: stampBytes, ...overrides });
}

/** Every file below `dir` as a sorted list of relative paths, folders suffixed with a slash. */
async function tree(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of (await fs.readdir(path.join(dir, rel), { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const child = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(`${child}/`, ...(await tree(dir, child)));
    else out.push(child);
  }
  return out;
}

describe('classify', () => {
  it('puts a name in both sets under shipped', () => {
    const both = createPathSet(['commands/devflow/x.md']);
    expect(classify('commands/devflow/x.md', 'file', { shipped: both, retired: both })).toBe('shipped');
    expect(classify('commands/devflow/old.md', 'file', sets)).toBe('retired');
    expect(classify('commands/devflow/a.md', 'file', sets)).toBe('shipped');
  });

  it('answers shipped for a folder that holds a shipped path and unknown for one that does not', () => {
    expect(classify('skills/devflow:git/references', 'directory', sets)).toBe('shipped');
    expect(classify(`skills/devflow:${OLD_SKILL}`, 'directory', sets)).toBe('retired');
    expect(classify('skills/python', 'directory', sets)).toBe('unknown');
  });

  it('knows the exact devflow leftovers as sidecar', () => {
    expect(classify('commands/devflow/a.md.tmp.4242', 'file', sets)).toBe('sidecar');
    expect(classify('commands/devflow/a.md.tmp.4242', 'link', sets)).toBe('sidecar');
    expect(classify('skills/devflow:git.tmp', 'directory', sets)).toBe('sidecar');
    expect(classify('skills/devflow:git.old', 'directory', sets)).toBe('sidecar');
    expect(classify('skills/devflow:git.4242-lq3k9x.tmp', 'directory', sets)).toBe('sidecar');
    expect(classify('skills/devflow:compliance.tmp', 'directory', { shipped: createPathSet([]), retired: createPathSet([]) })).toBe('sidecar');
  });

  it('does not take a user name with a leftover suffix for a sidecar', () => {
    expect(classify('commands/devflow/mine.md.tmp', 'file', sets)).toBe('unknown');
    expect(classify('commands/devflow/a.md.bak', 'file', sets)).toBe('unknown');
    expect(classify('commands/devflow/a.md.tmp.x', 'file', sets)).toBe('unknown');
  });

  it.each(['a.md.old', 'a.md.tmp', 'a.md.4242-lq3k9x.tmp'])('takes a file or a link named %s beside a shipped file for unknown', name => {
    expect(classify(`commands/devflow/${name}`, 'file', sets)).toBe('unknown');
    expect(classify(`commands/devflow/${name}`, 'link', sets)).toBe('unknown');
    expect(classify(`commands/devflow/${name}`, 'special', sets)).toBe('unknown');
  });

  it('moves a file named like an old copy or a bare temp copy, and unlinks the temp copy that devflow writes', async () => {
    const old = await put('commands/devflow/a.md.old', 'my old copy');
    const bare = await put('commands/devflow/a.md.tmp', 'my scratch');
    const written = await put('commands/devflow/a.md.tmp.4242', 'an interrupted write');
    const session = open();

    await session.prepass([at('commands/devflow')]);
    const removal = await session.removeListed(at('commands/devflow'));

    expect(await fs.readFile(inRun('commands/devflow/a.md.old'), 'utf8')).toBe('my old copy');
    expect(await fs.readFile(inRun('commands/devflow/a.md.tmp'), 'utf8')).toBe('my scratch');
    expect(await exists(old)).toBe(false);
    expect(await exists(bare)).toBe(false);
    expect(await exists(inRun('commands/devflow/a.md.tmp.4242'))).toBe(false);
    expect(removal.removed).toEqual([written]);
  });

  it('calls only a .DS_Store file junk', () => {
    expect(classify('commands/devflow/.DS_Store', 'file', sets)).toBe('junk');
    expect(classify('commands/devflow/.DS_Store', 'directory', sets)).toBe('unknown');
    expect(classify('commands/devflow/.DS_Store', 'link', sets)).toBe('unknown');
    expect(classify('commands/devflow/.hidden', 'file', sets)).toBe('unknown');
    expect(classify('commands/devflow/.gitkeep', 'file', sets)).toBe('unknown');
  });

  it('classifies a name the same way through the session', () => {
    expect(open().classify('commands/devflow/old.md', 'file')).toBe('retired');
  });
});

describe('createPathSet', () => {
  it('holds a path, and every folder above it, and nothing else', () => {
    const set = createPathSet(['a/b/c.md']);
    expect(set.files.has('a/b/c.md')).toBe(true);
    expect(set.holds('a')).toBe(true);
    expect(set.holds('a/b')).toBe(true);
    expect(set.holds('a/b/c.md')).toBe(true);
    expect(set.holds('a/x')).toBe(false);
    expect(set.holds('ab')).toBe(false);
  });
});

describe('print helpers', () => {
  it('prints ESC, C0 and C1 control characters as \\xNN and nothing else', () => {
    expect(escapeName('a\u001b[31mred')).toBe('a\\x1b[31mred');
    expect(escapeName('line\nbreak')).toBe('line\\x0abreak');
    expect(escapeName('c1\u009bcsi')).toBe('c1\\x9bcsi');
    expect(escapeName('del\u007f')).toBe('del\\x7f');
    expect(escapeName('plain-é.md')).toBe('plain-é.md');
  });

  it('keeps the name on disk when the printed form is escaped', async () => {
    const name = 'commands/devflow/e\u001bsc.md';
    const target = await put(name, 'user text');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    const [unit] = session.snapshot().moved;
    expect(path.basename(unit.original)).toBe('e\u001bsc.md');
    expect(escapeName(path.basename(unit.original))).toBe('e\\x1bsc.md');
    expect(await fs.readFile(inRun(name), 'utf8')).toBe('user text');
    expect(await exists(target)).toBe(false);
  });

  it('builds the run folder name from the UTC clock and four bytes', () => {
    expect(runFolderName(CLOCK, Uint8Array.of(0xde, 0xad, 0xbe, 0xef))).toBe('20261030T045513Z-deadbeef');
    expect(runFolderName(new Date(Date.UTC(2027, 0, 2, 3, 4, 5)), Uint8Array.of(0, 1, 2, 255))).toBe('20270102T030405Z-000102ff');
    expect(runFolderName(CLOCK, Uint8Array.of(0xab))).toBe('20261030T045513Z-ab000000');
  });

  it('shows the first five names and counts the rest', () => {
    expect(formatCappedList([])).toBe('');
    expect(formatCappedList(['a', 'b', 'c'])).toBe('a, b, c');
    expect(formatCappedList(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c, d, e');
    expect(formatCappedList(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])).toBe('a, b, c, d, e, 3 more');
    expect(formatCappedList(['x\u001b'])).toBe('x\\x1b');
  });
});

describe('the backup root', () => {
  it('makes no root and no run folder when nothing moves', async () => {
    await put('commands/devflow/a.md');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    await session.removeListed(at('commands/devflow'));
    expect(await exists(backupRoot)).toBe(false);
    expect(session.snapshot().runFolder).toBeNull();
    expect(session.snapshot().moved).toEqual([]);
  });

  it('makes the root and the run folder with mode 0700 at the first move', async () => {
    await put('commands/devflow/mine.md');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect((await fs.stat(backupRoot)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(runFolder)).mode & 0o777).toBe(0o700);
    expect(session.snapshot().runFolder).toBe(runFolder);
  });

  it('moves nothing and warns once when a link stands at the root', async () => {
    const outside = path.join(home, 'outside');
    await fs.mkdir(outside);
    await fs.symlink(outside, backupRoot);
    const one = await put('commands/devflow/one.md');
    const two = await put('commands/devflow/two.md');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(await exists(one)).toBe(true);
    expect(await exists(two)).toBe(true);
    expect(await fs.readdir(outside)).toEqual([]);
    expect(session.snapshot().rootRefusal).toEqual({ path: backupRoot, reason: 'link' });
    expect(session.snapshot().moved).toEqual([]);
    expect(session.snapshot().failures).toEqual([]);
    expect(session.keptUnder(at('commands/devflow'))).toEqual([one, two]);
  });

  it('moves nothing and warns once when a file stands at the root', async () => {
    await fs.writeFile(backupRoot, 'not a folder');
    const one = await put('commands/devflow/one.md');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(await exists(one)).toBe(true);
    expect(await fs.readFile(backupRoot, 'utf8')).toBe('not a folder');
    expect(session.snapshot().rootRefusal).toEqual({ path: backupRoot, reason: 'not-a-directory' });
  });

  it('moves nothing when the root cannot be made', async () => {
    const realMkdir = fs.mkdir.bind(fs);
    vi.spyOn(fs, 'mkdir').mockImplementation(async (target, opts) => {
      if (target === backupRoot) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return realMkdir(target, opts);
    });
    const one = await put('commands/devflow/one.md');
    const two = await put('commands/devflow/two.md');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(await exists(one)).toBe(true);
    expect(await exists(two)).toBe(true);
    expect(await exists(backupRoot)).toBe(false);
    expect(session.snapshot().rootRefusal).toEqual({ path: backupRoot, reason: 'EACCES' });
    expect(session.snapshot().failures).toEqual([]);
  });

  it('fails the move step after five run folder name collisions and tries no sixth', async () => {
    await fs.mkdir(runFolder, { recursive: true });
    await fs.writeFile(path.join(runFolder, 'earlier-run.txt'), 'kept');
    const bytes = vi.fn(stampBytes);
    const one = await put('commands/devflow/one.md');
    const two = await put('commands/devflow/two.md');
    const session = open({ bytes });
    await session.prepass([at('commands/devflow')]);
    await session.prepass([at('commands/devflow')]);
    expect(bytes).toHaveBeenCalledTimes(5);
    expect(await exists(one)).toBe(true);
    expect(await exists(two)).toBe(true);
    expect(session.snapshot().rootRefusal?.reason).toBe('run-folder-collisions');
    expect(session.snapshot().runFolder).toBeNull();
    expect(await fs.readdir(runFolder)).toEqual(['earlier-run.txt']);
  });

  it('never reuses an earlier run folder', async () => {
    await fs.mkdir(runFolder, { recursive: true });
    await fs.writeFile(path.join(runFolder, 'earlier-run.txt'), 'kept');
    let calls = 0;
    const bytes = (size: number): Uint8Array => (++calls <= 4 ? stampBytes(size) : Uint8Array.from({ length: size }, () => 0xff));
    await put('commands/devflow/mine.md');
    const session = open({ bytes });
    await session.prepass([at('commands/devflow')]);
    const second = path.join(backupRoot, '20261030T045513Z-ffffffff');
    expect(session.snapshot().runFolder).toBe(second);
    expect(await fs.readdir(runFolder)).toEqual(['earlier-run.txt']);
    expect(await exists(path.join(second, 'commands', 'devflow', 'mine.md'))).toBe(true);
  });

  it('uses one run folder for every move of the session', async () => {
    await put('commands/devflow/one.md');
    await put('skills/devflow:git/mine.md');
    const bytes = vi.fn(stampBytes);
    const session = open({ bytes });
    await session.prepass([at('commands/devflow')]);
    await session.prepass([at('skills/devflow:git')]);
    expect(bytes).toHaveBeenCalledTimes(1);
    expect((await fs.readdir(backupRoot))).toEqual([RUN_NAME]);
  });
});

describe('the pre-pass', () => {
  it('moves an unknown file to the same relative path under the run folder, with the same bytes', async () => {
    const mine = await put('commands/devflow/mine.md', 'my own command');
    const session = open();
    const result = await session.prepass([at('commands/devflow')]);
    expect(await exists(mine)).toBe(false);
    expect(await fs.readFile(inRun('commands/devflow/mine.md'), 'utf8')).toBe('my own command');
    expect(result.moved).toEqual([{ original: mine, backup: inRun('commands/devflow/mine.md'), kind: 'file' }]);
  });

  it('lists shipped files for removal and does not move them', async () => {
    const a = await put('commands/devflow/a.md');
    const b = await put('commands/devflow/b.md');
    const session = open();
    const result = await session.prepass([at('commands/devflow')]);
    expect(result.moved).toEqual([]);
    expect(await exists(a)).toBe(true);
    expect(await exists(b)).toBe(true);
    const removal = await session.removeListed(at('commands/devflow'));
    expect([...removal.removed].sort()).toEqual([a, b]);
    expect(removal.folderRemoved).toBe(true);
    expect(await exists(at('commands/devflow'))).toBe(false);
    expect(session.snapshot().retiredRemoved).toEqual([]);
  });

  it('removes a retired file and names it, and moves a user file beside it in a folder that holds nothing shipped', async () => {
    const old = await put(`skills/devflow:${OLD_SKILL}/SKILL.md`);
    const mine = await put(`skills/devflow:${OLD_SKILL}/notes.md`, 'my notes');
    const session = open();
    await session.prepass([at(`skills/devflow:${OLD_SKILL}`)]);
    const removal = await session.removeListed(at(`skills/devflow:${OLD_SKILL}`));
    expect(removal.folderRemoved).toBe(true);
    expect(await exists(old)).toBe(false);
    expect(await exists(mine)).toBe(false);
    expect(session.snapshot().retiredRemoved).toEqual([old]);
    expect(session.snapshot().moved.map(unit => unit.original)).toEqual([mine]);
    expect(await fs.readFile(inRun(`skills/devflow:${OLD_SKILL}/notes.md`), 'utf8')).toBe('my notes');
  });

  it('descends into a known folder and keeps the relative path of what it moves', async () => {
    const ensure = await put('skills/devflow:git/references/pr/ensure.md');
    await put('skills/devflow:git/SKILL.md');
    await put('skills/devflow:git/references/pr/mine.md', 'pr notes');
    await put('skills/devflow:git/references/extra/deep/file.md', 'deep');
    const session = open();
    await session.prepass([at('skills/devflow:git')]);
    expect(await fs.readFile(inRun('skills/devflow:git/references/pr/mine.md'), 'utf8')).toBe('pr notes');
    expect(await fs.readFile(inRun('skills/devflow:git/references/extra/deep/file.md'), 'utf8')).toBe('deep');
    const removal = await session.removeListed(at('skills/devflow:git'));
    expect(removal.folderRemoved).toBe(true);
    expect(await exists(ensure)).toBe(false);
    expect(await exists(at('skills/devflow:git'))).toBe(false);
  });

  it('removes a .DS_Store without naming it and moves any other dot file', async () => {
    const junk = await put('commands/devflow/.DS_Store');
    const hidden = await put('commands/devflow/.hidden', 'secret settings');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    const removal = await session.removeListed(at('commands/devflow'));
    expect(removal.folderRemoved).toBe(true);
    expect(await exists(junk)).toBe(false);
    expect(session.snapshot().moved.map(unit => unit.original)).toEqual([hidden]);
    expect(JSON.stringify(session.snapshot())).not.toContain('.DS_Store');
    expect(await fs.readFile(inRun('commands/devflow/.hidden'), 'utf8')).toBe('secret settings');
  });

  it('removes a leftover of a devflow name and walks a leftover folder by the name it copies', async () => {
    const leftover = await put('commands/devflow/a.md.tmp.4242');
    const staged = await put('skills/devflow:compliance.tmp/SKILL.md');
    const mine = await put('skills/devflow:compliance.tmp/mine.md', 'mine');
    const session = open();
    await session.prepass([at('commands/devflow'), at('skills/devflow:compliance.tmp')]);
    await session.removeListed(at('commands/devflow'));
    const removal = await session.removeListed(at('skills/devflow:compliance.tmp'));
    expect(await exists(leftover)).toBe(false);
    expect(await exists(staged)).toBe(false);
    expect(removal.folderRemoved).toBe(true);
    expect(session.snapshot().moved.map(unit => unit.original)).toEqual([mine]);
    expect(session.snapshot().retiredRemoved).toEqual([]);
  });

  it('moves a link as a link and leaves its target alone', async () => {
    const outside = path.join(home, 'outside.txt');
    await fs.writeFile(outside, 'the target');
    await fs.utimes(outside, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    const before = await fs.stat(outside);
    const link = at('commands/devflow/link.md');
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink('../../../outside.txt', link);
    const session = open();
    await session.prepass([at('commands/devflow')]);
    const moved = inRun('commands/devflow/link.md');
    expect((await fs.lstat(moved)).isSymbolicLink()).toBe(true);
    expect(await fs.readlink(moved)).toBe('../../../outside.txt');
    expect(await exists(link)).toBe(false);
    const after = await fs.stat(outside);
    expect(await fs.readFile(outside, 'utf8')).toBe('the target');
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.ino).toBe(before.ino);
    expect(session.snapshot().moved[0].kind).toBe('link');
  });

  it('moves a FIFO by rename and never opens it', async ctx => {
    const fifo = at('commands/devflow/pipe');
    await fs.mkdir(path.dirname(fifo), { recursive: true });
    try {
      execFileSync('mkfifo', [fifo]);
    } catch {
      ctx.skip('this machine cannot make a FIFO with mkfifo');
    }
    const open_ = vi.spyOn(fs, 'open');
    const readFile = vi.spyOn(fs, 'readFile');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(open_).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
    expect(await exists(fifo)).toBe(false);
    expect((await fs.lstat(inRun('commands/devflow/pipe'))).isFIFO()).toBe(true);
    expect(session.snapshot().moved[0].kind).toBe('special');
  });

  it('does not walk a root that is a link', async () => {
    const outside = path.join(home, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'theirs.md'), 'theirs');
    await fs.mkdir(path.join(claudeDir, 'commands'), { recursive: true });
    await fs.symlink(outside, at('commands/devflow'));
    const readdir = vi.spyOn(fs, 'readdir');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(readdir).not.toHaveBeenCalledWith(at('commands/devflow'), expect.anything());
    expect(await tree(outside)).toEqual(['theirs.md']);
    expect(session.snapshot().moved).toEqual([]);
    expect(session.snapshot().failures).toEqual([{ path: at('commands/devflow'), action: 'scan', reason: 'not-a-real-folder' }]);
    expect((await session.removeListed(at('commands/devflow'))).folderRemoved).toBe(false);
    expect((await fs.lstat(at('commands/devflow'))).isSymbolicLink()).toBe(true);
  });

  it('skips a target that is absent and refuses one outside the Claude dir', async () => {
    const session = open();
    const outside = path.join(home, 'elsewhere');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'file.md'), 'x');
    await session.prepass([at('commands/devflow'), outside]);
    expect(session.snapshot().failures).toEqual([{ path: outside, action: 'scan', reason: 'outside-claude-dir' }]);
    expect(await tree(outside)).toEqual(['file.md']);
    expect(await exists(backupRoot)).toBe(false);
  });
});

describe('bounds', () => {
  it('moves an unknown subtree of 10,000 files with one rename and never lists it', async () => {
    const subtree = at('commands/devflow/mine');
    const batches = 100;
    const perBatch = 100;
    for (let b = 0; b < batches; b++) {
      const folder = path.join(subtree, `part-${b}`);
      await fs.mkdir(folder, { recursive: true });
      await Promise.all(Array.from({ length: perBatch }, (_, i) => fs.writeFile(path.join(folder, `f${i}.txt`), '')));
    }
    await put('commands/devflow/a.md');
    const rename = vi.spyOn(fs, 'rename');
    const readdir = vi.spyOn(fs, 'readdir');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(rename).toHaveBeenCalledWith(subtree, inRun('commands/devflow/mine'));
    const listed = readdir.mock.calls.map(call => String(call[0]));
    expect(listed.filter(dir => dir.startsWith(subtree))).toEqual([]);
    expect(session.snapshot().moved).toEqual([{ original: subtree, backup: inRun('commands/devflow/mine'), kind: 'directory' }]);
    expect((await fs.readdir(inRun('commands/devflow/mine/part-99'))).length).toBe(perBatch);
  });

  it('keeps a folder whole with one cap line when it holds more entries than the cap', async () => {
    const a = await put('commands/devflow/a.md');
    const mine = await put('commands/devflow/mine.md');
    await put('commands/devflow/b.md');
    await put('commands/devflow/c.md');
    const session = open({ entryCap: 3 });
    const result = await session.prepass([at('commands/devflow')]);
    expect(result.capHits).toEqual([{ folder: at('commands/devflow'), entries: 4, cap: 3 }]);
    expect(result.moved).toEqual([]);
    const removal = await session.removeListed(at('commands/devflow'));
    expect(removal.removed).toEqual([]);
    expect(removal.folderRemoved).toBe(false);
    expect(await exists(a)).toBe(true);
    expect(await exists(mine)).toBe(true);
    expect(await exists(backupRoot)).toBe(false);
    expect(session.keptUnder(at('commands/devflow'))).toEqual([at('commands/devflow')]);
    expect(session.isKept(mine)).toBe(true);
    await session.prepass([at('commands/devflow')]);
    expect(session.snapshot().capHits).toHaveLength(1);
  });

  it('walks a folder that holds exactly the cap', async () => {
    await put('commands/devflow/a.md');
    await put('commands/devflow/mine.md');
    const session = open({ entryCap: 2 });
    const result = await session.prepass([at('commands/devflow')]);
    expect(result.capHits).toEqual([]);
    expect(result.moved).toHaveLength(1);
  });

  it('uses 10,000 as the default cap', () => {
    expect(DEFAULT_ENTRY_CAP).toBe(10_000);
  });
});

describe('failures', () => {
  it('keeps a file and its folder when its rename is refused, and moves the rest', async () => {
    const stuck = await put('commands/devflow/stuck.md', 'stuck');
    const fine = await put('commands/devflow/fine.md');
    const other = await put('skills/devflow:git/references/pr/other.md', 'other');
    await put('commands/devflow/a.md');
    await put('skills/devflow:git/SKILL.md');
    const realRename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === stuck || from === other) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return realRename(from, to);
    });
    const session = open();
    await session.prepass([at('commands/devflow'), at('skills/devflow:git')]);
    const commands = await session.removeListed(at('commands/devflow'));
    const skill = await session.removeListed(at('skills/devflow:git'));
    expect(commands.folderRemoved).toBe(false);
    expect(skill.folderRemoved).toBe(false);
    expect(await fs.readFile(stuck, 'utf8')).toBe('stuck');
    expect(await fs.readFile(other, 'utf8')).toBe('other');
    expect(await exists(fine)).toBe(false);
    expect(await exists(at('commands/devflow/a.md'))).toBe(false);
    expect(session.snapshot().failures).toEqual([
      { path: stuck, action: 'move', reason: 'EACCES' },
      { path: other, action: 'move', reason: 'EACCES' },
    ]);
    expect(session.keptUnder(at('commands/devflow'))).toEqual([stuck]);
    expect(session.isKept(stuck)).toBe(true);
    expect(session.isKept(fine)).toBe(false);
  });

  it('leaves a file in place on EXDEV, names the reason and makes no copy', async () => {
    const across = await put('commands/devflow/across.md', 'across');
    const fine = await put('commands/devflow/fine.md');
    const realRename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === across) throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' });
      return realRename(from, to);
    });
    const copyFile = vi.spyOn(fs, 'copyFile');
    const cp = vi.spyOn(fs, 'cp');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(await fs.readFile(across, 'utf8')).toBe('across');
    expect(session.snapshot().failures).toEqual([{ path: across, action: 'move', reason: 'EXDEV' }]);
    expect(copyFile).not.toHaveBeenCalled();
    expect(cp).not.toHaveBeenCalled();
    expect(await tree(runFolder)).toEqual(['commands/', 'commands/devflow/', 'commands/devflow/fine.md']);
    expect(await exists(fine)).toBe(false);
  });

  it('refuses a file whose inode changed after the scan, names it, and moves the others', async () => {
    const victim = await put('commands/devflow/victim.md', 'original');
    const other = await put('commands/devflow/other.md', 'other');
    // The scan moves its entries in name order, so `other.md` goes first. Its rename is the hook
    // that swaps `victim.md`: after the scan saw the file and before the move checks its identity.
    const realRename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === other) {
        const swap = `${victim}.swap`;
        await fs.writeFile(swap, 'replacement');
        await realRename(swap, victim);
      }
      return realRename(from, to);
    });
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(await fs.readFile(victim, 'utf8')).toBe('replacement');
    expect(await exists(other)).toBe(false);
    expect(session.snapshot().failures).toEqual([{ path: victim, action: 'move', reason: 'changed-since-scan' }]);
    expect(session.snapshot().moved.map(unit => unit.original)).toEqual([other]);
    expect(session.isKept(victim)).toBe(true);
  });

  it('refuses a move whose destination already exists', async () => {
    const mine = await put('commands/devflow/mine.md', 'mine');
    const realMkdir = fs.mkdir.bind(fs);
    vi.spyOn(fs, 'mkdir').mockImplementation(async (target, opts) => {
      const made = await realMkdir(target, opts);
      if (target === runFolder) {
        await realMkdir(inRun('commands/devflow'), { recursive: true });
        await fs.writeFile(inRun('commands/devflow/mine.md'), 'already here');
      }
      return made;
    });
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(await fs.readFile(mine, 'utf8')).toBe('mine');
    expect(await fs.readFile(inRun('commands/devflow/mine.md'), 'utf8')).toBe('already here');
    expect(session.snapshot().failures).toEqual([{ path: mine, action: 'move', reason: 'destination-exists' }]);
  });

  it('keeps a file that cannot be inspected', async () => {
    const mine = await put('commands/devflow/mine.md');
    const realLstat = fs.lstat.bind(fs);
    vi.spyOn(fs, 'lstat').mockImplementation(async (target, opts) => {
      if (target === mine) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return realLstat(target, opts);
    });
    const session = open();
    await session.prepass([at('commands/devflow')]);
    vi.restoreAllMocks();
    expect(await exists(mine)).toBe(true);
    expect(session.snapshot().failures).toEqual([{ path: mine, action: 'scan', reason: 'EACCES' }]);
    expect(session.isKept(mine)).toBe(true);
  });

  it('keeps a folder it cannot read', async () => {
    await put('skills/devflow:git/references/pr/ensure.md');
    const unreadable = at('skills/devflow:git/references');
    const realReaddir = fs.readdir.bind(fs);
    vi.spyOn(fs, 'readdir').mockImplementation(async (target, opts) => {
      if (target === unreadable) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return realReaddir(target, opts);
    });
    const session = open();
    await session.prepass([at('skills/devflow:git')]);
    const removal = await session.removeListed(at('skills/devflow:git'));
    expect(removal.folderRemoved).toBe(false);
    expect(session.snapshot().failures).toEqual([{ path: unreadable, action: 'scan', reason: 'EACCES' }]);
    expect(session.keptUnder(at('skills/devflow:git'))).toEqual([unreadable]);
    expect(await exists(at('skills/devflow:git/references/pr/ensure.md'))).toBe(true);
  });
});

describe('removal', () => {
  it('leaves a file that appears after the scan, and keeps its folder', async () => {
    const a = await put('commands/devflow/a.md');
    const b = await put('commands/devflow/b.md');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    const late = at('commands/devflow/late.md');
    const realUnlink = fs.unlink.bind(fs);
    const unlink = vi.spyOn(fs, 'unlink').mockImplementation(async target => {
      if (unlink.mock.calls.length === 1) await fs.writeFile(late, 'added during the run');
      return realUnlink(target);
    });
    const removal = await session.removeListed(at('commands/devflow'));
    expect([...removal.removed].sort()).toEqual([a, b]);
    expect(removal.folderRemoved).toBe(false);
    expect(await fs.readFile(late, 'utf8')).toBe('added during the run');
    expect(session.snapshot().failures).toEqual([]);
  });

  it('never removes recursively', async () => {
    await put('commands/devflow/a.md');
    await put('commands/devflow/mine/deep.md', 'deep');
    const rm = vi.spyOn(fs, 'rm');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    await session.removeListed(at('commands/devflow'));
    expect(rm).not.toHaveBeenCalled();
    expect(await fs.readFile(inRun('commands/devflow/mine/deep.md'), 'utf8')).toBe('deep');
  });

  it('removes nothing from a folder whose identity changed after the scan', async () => {
    const a = await put('commands/devflow/a.md');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    const moved = path.join(claudeDir, 'commands', 'devflow-moved');
    await fs.rename(at('commands/devflow'), moved);
    await fs.mkdir(at('commands/devflow'));
    await fs.writeFile(at('commands/devflow/a.md'), 'a different folder');
    const removal = await session.removeListed(at('commands/devflow'));
    expect(removal.removed).toEqual([]);
    expect(removal.folderRemoved).toBe(false);
    expect(await fs.readFile(a, 'utf8')).toBe('a different folder');
    expect(session.snapshot().failures).toEqual([{ path: at('commands/devflow'), action: 'remove', reason: 'changed-since-scan' }]);
  });

  it('reports a folder that is already gone as removed and a folder never scanned as not removed', async () => {
    const session = open();
    expect((await session.removeListed(at('commands/devflow'))).folderRemoved).toBe(true);
    await put('rules/devflow/mine.md');
    expect((await session.removeListed(at('rules/devflow'))).folderRemoved).toBe(false);
    expect(await exists(at('rules/devflow/mine.md'))).toBe(true);
  });

  it('removes a listed entry that is a link without touching what it points to', async () => {
    const outside = path.join(home, 'outside.txt');
    await fs.writeFile(outside, 'the target');
    const link = at('commands/devflow/a.md');
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(outside, link);
    const session = open();
    await session.prepass([at('commands/devflow')]);
    await session.removeListed(at('commands/devflow'));
    expect(await exists(link)).toBe(false);
    expect(await fs.readFile(outside, 'utf8')).toBe('the target');
  });
});

describe('moveWhole', () => {
  it('moves a folder with one rename and no walk', async () => {
    await put('skills/python/SKILL.md', 'python skill');
    await put('skills/python/references/deep/notes.md', 'notes');
    const rename = vi.spyOn(fs, 'rename');
    const readdir = vi.spyOn(fs, 'readdir');
    const session = open();
    const result = await session.moveWhole(at('skills/python'));
    expect(result).toEqual({
      status: 'moved',
      unit: { original: at('skills/python'), backup: inRun('skills/python'), kind: 'directory' },
    });
    expect(rename).toHaveBeenCalledTimes(1);
    expect(readdir).not.toHaveBeenCalled();
    expect(await exists(at('skills/python'))).toBe(false);
    expect(await fs.readFile(inRun('skills/python/references/deep/notes.md'), 'utf8')).toBe('notes');
    expect(session.snapshot().moved).toHaveLength(1);
  });

  it('answers absent for a path that is not there and makes no backup root', async () => {
    const session = open();
    expect(await session.moveWhole(at('skills/python'))).toEqual({ status: 'absent' });
    expect(await exists(backupRoot)).toBe(false);
  });

  it('keeps the folder and names the reason when the rename fails', async () => {
    await put('skills/python/SKILL.md');
    vi.spyOn(fs, 'rename').mockRejectedValue(Object.assign(new Error('cross-device link'), { code: 'EXDEV' }));
    const session = open();
    expect(await session.moveWhole(at('skills/python'))).toEqual({ status: 'kept', reason: 'EXDEV' });
    expect(await exists(at('skills/python/SKILL.md'))).toBe(true);
    expect(session.keptUnder(at('skills'))).toEqual([at('skills/python')]);
  });

  it('keeps the folder when the backup root is refused, with the refusal as the reason', async () => {
    await fs.writeFile(backupRoot, 'not a folder');
    await put('skills/python/SKILL.md');
    const session = open();
    expect(await session.moveWhole(at('skills/python'))).toEqual({ status: 'kept', reason: 'not-a-directory' });
    expect(await exists(at('skills/python/SKILL.md'))).toBe(true);
  });

  it('refuses a path outside the Claude dir', async () => {
    const outside = path.join(home, 'outside');
    await fs.mkdir(outside);
    const session = open();
    expect(await session.moveWhole(outside)).toEqual({ status: 'kept', reason: 'outside-claude-dir' });
    expect(await exists(outside)).toBe(true);
    expect(await exists(backupRoot)).toBe(false);
  });
});

describe('the snapshot', () => {
  it('is frozen from the top down', async () => {
    await put('commands/devflow/mine.md');
    await put('commands/devflow/old.md');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    await session.removeListed(at('commands/devflow'));
    const snap = session.snapshot();
    expect(Object.isFrozen(snap)).toBe(true);
    expect(Object.isFrozen(snap.moved)).toBe(true);
    expect(Object.isFrozen(snap.moved[0])).toBe(true);
    expect(Object.isFrozen(snap.retiredRemoved)).toBe(true);
    expect(Object.isFrozen(snap.failures)).toBe(true);
    expect(Object.isFrozen(snap.capHits)).toBe(true);
    expect(Object.isFrozen(session)).toBe(true);
    expect(Object.isFrozen(session.keptUnder(claudeDir))).toBe(true);
    expect(snap.retiredRemoved).toEqual([at('commands/devflow/old.md')]);
  });

  it('does not change a snapshot taken earlier', async () => {
    await put('commands/devflow/one.md');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    const first = session.snapshot();
    await put('commands/devflow/two.md');
    await session.prepass([at('commands/devflow')]);
    expect(first.moved).toHaveLength(1);
    expect(session.snapshot().moved).toHaveLength(2);
  });
});

describe('the per-target filter of the pre-pass', () => {
  it('leaves an entry the filter refuses where it is, and moves the rest', async () => {
    const note = await put('commands/devflow/note.txt');
    await put('commands/devflow/mine.md');
    const session = open();
    await session.prepass([{ folder: at('commands/devflow'), include: relative => relative.endsWith('.md') }]);
    expect(await exists(note)).toBe(true);
    expect(await exists(at('commands/devflow/mine.md'))).toBe(false);
    expect(await exists(inRun('commands/devflow/mine.md'))).toBe(true);
    expect(session.snapshot().moved.map(unit => unit.original)).toEqual([at('commands/devflow/mine.md')]);
  });

  it('asks about each entry with its path relative to the folder and its kind', async () => {
    await put('skills/devflow:git/SKILL.md');
    await put('skills/devflow:git/references/pr/extra.md');
    const asked: string[] = [];
    const session = open();
    await session.prepass([{
      folder: at('skills/devflow:git'),
      include: (relative, kind) => {
        asked.push(`${relative}:${kind}`);
        return true;
      },
    }]);
    expect(asked).toEqual(expect.arrayContaining(['SKILL.md:file', 'references:directory', 'references/pr:directory', 'references/pr/extra.md:file']));
    expect(await exists(inRun('skills/devflow:git/references/pr/extra.md'))).toBe(true);
  });

  it('does not enter a folder the filter refuses, and keeps it and its listed files out of a later removal', async () => {
    await put('skills/devflow:git/SKILL.md');
    await put('skills/devflow:git/references/pr/ensure.md');
    const stray = await put('skills/devflow:git/references/pr/stray.md');
    const session = open();
    await session.prepass([{
      folder: at('skills/devflow:git'),
      include: relative => relative !== 'references' && !relative.startsWith('references/'),
    }]);
    const removal = await session.removeListed(at('skills/devflow:git'));
    expect(await exists(stray)).toBe(true);
    expect(await exists(at('skills/devflow:git/references/pr/ensure.md'))).toBe(true);
    expect(await exists(at('skills/devflow:git/SKILL.md'))).toBe(false);
    expect(removal.folderRemoved).toBe(false);
    expect(session.snapshot().moved).toEqual([]);
    expect(session.snapshot().failures).toEqual([]);
  });

  it('still takes every entry when a target is a plain path', async () => {
    await put('commands/devflow/mine.md');
    await put('commands/devflow/note.txt');
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(session.snapshot().moved).toHaveLength(2);
  });
});

describe('a displaced folder in the pre-pass', () => {
  async function displace(): Promise<string> {
    await put('skills/devflow:git/SKILL.md');
    await put('skills/devflow:git/references/pr/ensure.md');
    await put('skills/devflow:git/mine-notes.md');
    const aside = at('.devflow-curation-1-a.tmp.old');
    await fs.rename(at('skills/devflow:git'), aside);
    return aside;
  }

  it('tells its entries apart as if the folder still stood where it was displaced from', async () => {
    const aside = await displace();
    const session = open();

    await session.prepass([{ folder: aside, displacedFrom: at('skills/devflow:git') }]);
    const removal = await session.removeListed(aside);

    expect(session.snapshot().moved.map(unit => unit.original)).toEqual([path.join(aside, 'mine-notes.md')]);
    expect(await fs.readFile(inRun('.devflow-curation-1-a.tmp.old/mine-notes.md'), 'utf8')).toBe('skills/devflow:git/mine-notes.md');
    expect(removal.folderRemoved).toBe(true);
    expect(await exists(aside)).toBe(false);
  });

  it('moves every entry of the same folder when it is scanned under its own name', async () => {
    const aside = await displace();
    const session = open();

    await session.prepass([aside]);

    const moved = session.snapshot().moved.map(unit => path.relative(aside, unit.original)).sort();
    expect(moved).toEqual(['SKILL.md', 'mine-notes.md', 'references']);
  });

  it('refuses a displaced-from path outside the Claude dir', async () => {
    const aside = await displace();
    const session = open();

    const result = await session.prepass([{ folder: aside, displacedFrom: path.join(home, 'elsewhere') }]);

    expect(result.moved).toEqual([]);
    expect(result.failures).toEqual([{ path: aside, action: 'scan', reason: 'outside-claude-dir' }]);
    expect(await exists(path.join(aside, 'mine-notes.md'))).toBe(true);
  });
});

describe('removeExact', () => {
  it('removes a file by its exact path, names it with the retired files and makes no backup root', async () => {
    const file = await put('commands/devflow/stale.md');
    const session = open();

    expect(await session.removeExact(file)).toEqual({ status: 'removed' });

    expect(await exists(file)).toBe(false);
    expect(session.snapshot().retiredRemoved).toEqual([file]);
    expect(session.snapshot().failures).toEqual([]);
    expect(await exists(backupRoot)).toBe(false);
  });

  it('removes a file in the devflow dir as well', async () => {
    const hook = path.join(devflowDir, 'scripts', 'hooks', 'ambient-prompt');
    await fs.mkdir(path.dirname(hook), { recursive: true });
    await fs.writeFile(hook, 'a stale hook');
    const session = open();

    expect(await session.removeExact(hook)).toEqual({ status: 'removed' });

    expect(await exists(hook)).toBe(false);
    expect(session.snapshot().retiredRemoved).toEqual([hook]);
  });

  it('answers absent for a file that is not there and for a folder that is not there', async () => {
    await put('commands/devflow/other.md');
    const session = open();

    expect(await session.removeExact(at('commands/devflow/stale.md'))).toEqual({ status: 'absent' });
    expect(await session.removeExact(at('rules/devflow/stale.md'))).toEqual({ status: 'absent' });

    expect(session.snapshot().retiredRemoved).toEqual([]);
    expect(session.snapshot().failures).toEqual([]);
  });

  it('unlinks a link and leaves the file it points to', async () => {
    const target = path.join(home, 'outside.md');
    await fs.writeFile(target, 'the file the link points to');
    await fs.mkdir(at('commands/devflow'), { recursive: true });
    const link = at('commands/devflow/stale.md');
    await fs.symlink(target, link);
    const session = open();

    expect(await session.removeExact(link)).toEqual({ status: 'removed' });

    expect(await exists(link)).toBe(false);
    expect(await fs.readFile(target, 'utf8')).toBe('the file the link points to');
  });

  it('keeps a folder and everything in it, and records no failure', async () => {
    const inside = await put('commands/devflow/stale.md/mine.md');
    const session = open();

    expect(await session.removeExact(at('commands/devflow/stale.md'))).toEqual({ status: 'kept', reason: 'is-a-folder' });

    expect(await exists(inside)).toBe(true);
    expect(session.snapshot().retiredRemoved).toEqual([]);
    expect(session.snapshot().failures).toEqual([]);
  });

  it('refuses a path outside the Claude dir and the devflow dir, and a path in the backup root', async () => {
    const outside = path.join(home, 'outside.md');
    await fs.writeFile(outside, 'not devflow\'s');
    await fs.mkdir(runFolder, { recursive: true });
    const backedUp = path.join(runFolder, 'mine.md');
    await fs.writeFile(backedUp, 'a backed-up file');
    const session = open();

    expect(await session.removeExact(outside)).toEqual({ status: 'kept', reason: 'outside-install-dirs' });
    expect(await session.removeExact(backedUp)).toEqual({ status: 'kept', reason: 'outside-install-dirs' });

    expect(await fs.readFile(outside, 'utf8')).toBe('not devflow\'s');
    expect(await fs.readFile(backedUp, 'utf8')).toBe('a backed-up file');
    expect(session.snapshot().failures.map(failure => failure.reason)).toEqual(['outside-install-dirs', 'outside-install-dirs']);
  });

  it('removes nothing below a folder that is a link', async () => {
    const elsewhere = path.join(home, 'elsewhere');
    await fs.mkdir(elsewhere);
    const file = path.join(elsewhere, 'stale.md');
    await fs.writeFile(file, 'in another place');
    await fs.mkdir(at('commands'), { recursive: true });
    await fs.symlink(elsewhere, at('commands/devflow'));
    const session = open();

    expect(await session.removeExact(at('commands/devflow/stale.md'))).toEqual({ status: 'kept', reason: 'parent-not-a-folder' });

    expect(await fs.readFile(file, 'utf8')).toBe('in another place');
    expect(session.snapshot().failures).toEqual([
      { path: at('commands/devflow/stale.md'), action: 'remove', reason: 'parent-not-a-folder' },
    ]);
  });

  it('keeps the file and records the reason when the unlink fails', async () => {
    const file = await put('commands/devflow/stale.md');
    const realUnlink = fs.unlink.bind(fs);
    vi.spyOn(fs, 'unlink').mockImplementation(async target => {
      if (target === file) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return realUnlink(target);
    });
    const session = open();

    expect(await session.removeExact(file)).toEqual({ status: 'kept', reason: 'EACCES' });

    expect(await exists(file)).toBe(true);
    expect(session.snapshot().retiredRemoved).toEqual([]);
    expect(session.snapshot().failures).toEqual([{ path: file, action: 'remove', reason: 'EACCES' }]);
  });

  it('leaves a path that an earlier failure kept, without a second record', async () => {
    const stuck = await put('commands/devflow/stuck.md');
    vi.spyOn(fs, 'rename').mockRejectedValue(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
    const session = open();
    await session.prepass([at('commands/devflow')]);
    expect(session.isKept(stuck)).toBe(true);

    expect(await session.removeExact(stuck)).toEqual({ status: 'kept', reason: 'kept-by-earlier-failure' });

    expect(await exists(stuck)).toBe(true);
    expect(session.snapshot().failures).toEqual([{ path: stuck, action: 'move', reason: 'EACCES' }]);
  });
});

describe('a stranded overlay scratch folder', () => {
  const references = 'skills/devflow:git/references';
  const overlayShipped = createPathSet([
    `${references}/pr/ensure.md`,
    `${references}/glossary.md`,
    `${references}/tracker/_contract.md`,
    `${references}/tracker/github/create.md`,
  ]);

  // What each producer in the installer names its scratch folder, and the shipped file it holds.
  it.each([
    ['the backup of the pr-host unit', '.pr-host.pr.old', 'ensure.md'],
    ['the staging folder of the pr-host unit', '.pr-host.pr.4242-lq3k9x.tmp', 'ensure.md'],
    ['the staging folder of the references root documents', '.cross-cutting.root.4242-lq3k9x.tmp', 'glossary.md'],
    ['the staging folder of the tracker documents', '.cross-cutting.tracker.4242-lq3k9x.tmp', '_contract.md'],
  ])('lists devflow\'s own file in %s for removal and moves a user file', async (_label, scratch, devflowFile) => {
    const own = await put(`${references}/tracker/${scratch}/${devflowFile}`, 'a stale devflow file');
    const mine = await put(`${references}/tracker/${scratch}/mine.md`, 'my notes');
    const session = open({ shipped: overlayShipped });

    await session.prepass([at(references)]);
    await session.removeListed(at(references));

    expect(await exists(own)).toBe(false);
    expect(session.snapshot().moved.map(unit => unit.original)).toEqual([mine]);
    expect(await fs.readFile(inRun(`${references}/tracker/${scratch}/mine.md`), 'utf8')).toBe('my notes');
    expect(await exists(at(`${references}/tracker/${scratch}`))).toBe(false);
    expect(session.snapshot().failures).toEqual([]);
  });

  it('moves a file that no unit of the overlay ships, also from a scratch folder', async () => {
    const stray = await put(`${references}/tracker/.pr-host.pr.old/not-shipped.md`, 'not shipped by any release');
    const session = open({ shipped: overlayShipped });

    await session.prepass([at(references)]);

    expect(session.snapshot().moved.map(unit => unit.original)).toEqual([stray]);
  });
});

describe('a linked ancestor', () => {
  let elsewhere: string;

  beforeEach(async () => {
    elsewhere = path.join(home, 'elsewhere');
    await fs.mkdir(elsewhere);
  });

  // `link` is a link to a folder outside the Claude dir. The shipped file and the user file stand
  // below it, in `folder`.
  const cases = [
    { link: 'skills', folder: 'skills/devflow:git', shippedFile: 'skills/devflow:git/SKILL.md', userFile: 'skills/devflow:git/mine.md' },
    {
      link: 'skills/devflow:git/references',
      folder: 'skills/devflow:git/references/pr',
      shippedFile: 'skills/devflow:git/references/pr/ensure.md',
      userFile: 'skills/devflow:git/references/pr/mine.md',
    },
  ];

  async function linkTo(testCase: (typeof cases)[number]): Promise<string[]> {
    for (const rel of [testCase.shippedFile, testCase.userFile]) {
      const inside = path.join(elsewhere, ...path.relative(testCase.link, rel).split('/'));
      await fs.mkdir(path.dirname(inside), { recursive: true });
      await fs.writeFile(inside, rel);
    }
    await fs.mkdir(path.dirname(at(testCase.link)), { recursive: true });
    await fs.symlink(elsewhere, at(testCase.link));
    return tree(elsewhere);
  }

  describe.each(cases)('with a link at $link', testCase => {
    it('scans nothing and keeps the folder', async () => {
      const before = await linkTo(testCase);
      const session = open();

      const result = await session.prepass([at(testCase.folder)]);

      expect(result.moved).toEqual([]);
      expect(result.failures).toEqual([{ path: at(testCase.folder), action: 'scan', reason: 'linked-ancestor' }]);
      expect((await session.removeListed(at(testCase.folder))).removed).toEqual([]);
      expect(session.keptUnder(at(testCase.folder))).toEqual([at(testCase.folder)]);
      expect(await tree(elsewhere)).toEqual(before);
      expect(await exists(backupRoot)).toBe(false);
    });

    it('moves nothing whole', async () => {
      const before = await linkTo(testCase);
      const session = open();

      expect(await session.moveWhole(at(testCase.userFile))).toEqual({ status: 'kept', reason: 'linked-ancestor' });

      expect(await tree(elsewhere)).toEqual(before);
      expect(await exists(backupRoot)).toBe(false);
      expect(session.snapshot().failures).toEqual([{ path: at(testCase.userFile), action: 'move', reason: 'linked-ancestor' }]);
    });

    it('removes no exact file', async () => {
      const before = await linkTo(testCase);
      const session = open();

      expect(await session.removeExact(at(testCase.shippedFile))).toEqual({ status: 'kept', reason: 'linked-ancestor' });

      expect(await tree(elsewhere)).toEqual(before);
      expect(session.snapshot().retiredRemoved).toEqual([]);
      expect(session.snapshot().failures).toEqual([{ path: at(testCase.shippedFile), action: 'remove', reason: 'linked-ancestor' }]);
    });
  });

  it('removes nothing from a scanned folder when a folder above it became a link after the scan', async () => {
    const own = await put('skills/devflow:git/SKILL.md');
    const session = open();
    await session.prepass([at('skills/devflow:git')]);
    const real = path.join(home, 'skills-real');
    await fs.rename(at('skills'), real);
    await fs.symlink(real, at('skills'));

    const removal = await session.removeListed(at('skills/devflow:git'));

    expect(removal).toEqual({ removed: [], folderRemoved: false });
    expect(await fs.readFile(path.join(real, 'devflow:git', 'SKILL.md'), 'utf8')).toBe('skills/devflow:git/SKILL.md');
    expect(await exists(own)).toBe(true);
    expect(session.snapshot().failures).toEqual([{ path: at('skills/devflow:git'), action: 'remove', reason: 'linked-ancestor' }]);
  });

  it('still moves a link that stands at the target itself, as a link', async () => {
    await fs.mkdir(at('skills'), { recursive: true });
    await fs.symlink(elsewhere, at('skills/python'));
    const session = open();

    const result = await session.moveWhole(at('skills/python'));

    expect(result.status).toBe('moved');
    expect(await exists(at('skills/python'))).toBe(false);
    expect((await fs.lstat(inRun('skills/python'))).isSymbolicLink()).toBe(true);
  });

  it('allows a Claude dir that is itself a link', async () => {
    const realClaude = path.join(home, 'real-claude');
    await fs.rename(claudeDir, realClaude);
    await fs.symlink(realClaude, claudeDir);
    await put('commands/devflow/mine.md');
    const session = open();

    const result = await session.prepass([at('commands/devflow')]);

    expect(result.failures).toEqual([]);
    expect(result.moved.map(unit => unit.original)).toEqual([at('commands/devflow/mine.md')]);
  });
});

describe('backup sessions for uninstall', () => {
  it('lists every retained entry and leaves old copies in place', async () => {
    const dir = at('skills');
    const own = await Promise.all(['z', 'y', 'x', 'c', 'b', 'a'].map(name => put(`skills/${name}.md`)));
    const old = await put('skills/devflow:git.old/my-copy.md');
    const listed = await put('skills/devflow:git/SKILL.md');
    const junk = await put('skills/.DS_Store');
    const session = open({ keep: true });

    await session.prepass([dir]);
    expect(await exists(junk)).toBe(true);
    expect(await exists(listed)).toBe(true);
    expect(await exists(backupRoot)).toBe(false);
    const records = session.snapshot().records;
    expect(records?.filter(entry => entry.action === 'keep').map(entry => entry.path)).toEqual(
      [...own, path.dirname(old), dir].sort(),
    );
    const result = await session.removeListed(dir);

    expect([...result.removed].sort()).toEqual([junk, listed].sort());
    expect(await Promise.all([...own, old].map(file => fs.readFile(file, 'utf8')))).toEqual(
      [...own, old].map(file => path.relative(claudeDir, file).split(path.sep).join('/')),
    );
  });

  it('rechecks listed regular files and does not read links or special files', async ctx => {
    const file = await put('commands/devflow/a.md', 'edit');
    const target = await put('commands/own.md', 'own');
    const link = at('commands/devflow/b.md');
    const special = at('commands/devflow/old.md');
    await fs.symlink(target, link);
    try {
      execFileSync('mkfifo', [special], { timeout: 5000 });
    } catch {
      ctx.skip('this machine cannot make a FIFO with mkfifo');
    }
    const session = open({ keep: true });
    await session.prepass([path.dirname(file)]);

    const beforeRemove = vi.fn(async (candidate: string) => (await fs.readFile(candidate, 'utf8')) !== 'edit');
    const result = await session.removeListed(path.dirname(file), beforeRemove);

    expect(result.removed).toEqual([link]);
    expect(beforeRemove.mock.calls).toEqual([[file]]);
    expect(await fs.readFile(target, 'utf8')).toBe('own');
    expect(await fs.readFile(file, 'utf8')).toBe('edit');
    expect((await fs.lstat(special)).isFIFO()).toBe(true);
    expect(session.snapshot().records).toEqual(expect.arrayContaining([
      { path: file, kind: 'file', action: 'keep' },
      { path: link, kind: 'link', action: 'remove' },
      { path: special, kind: 'special', action: 'keep' },
    ]));
  });

  it.each(['commands', 'agents', 'rules', 'skills'])('only user scope walks a link at %s', async name => {
    const outside = path.join(home, 'real');
    const relative = `${name}/listed.md`;
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'listed.md'), 'listed');
    await fs.writeFile(path.join(outside, 'own.md'), 'own');
    await fs.symlink(outside, at(name), 'junction');
    const options = { keep: true, shipped: createPathSet([relative]) };
    const local = open({ ...options, scope: 'local' });
    const user = open({ ...options, scope: 'user' });

    await local.prepass([at(name)]);
    expect(local.snapshot().failures).toContainEqual({ path: at(name), action: 'scan', reason: 'not-a-real-folder' });
    expect((await local.removeListed(at(name))).removed).toEqual([]);
    expect(await fs.readFile(path.join(outside, 'listed.md'), 'utf8')).toBe('listed');
    await user.prepass([at(name)]);
    expect((await user.removeListed(at(name))).removed).toEqual([at(relative)]);
    expect((await fs.lstat(at(name))).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(path.join(outside, 'own.md'), 'utf8')).toBe('own');
    expect(await tree(outside)).toEqual(['own.md']);
  });

  it('refuses a link below the user scope folder', async () => {
    const outside = path.join(home, 'real');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'a.md'), 'listed');
    await fs.mkdir(at('commands'));
    await fs.symlink(outside, at('commands/devflow'), 'junction');
    const session = open({ keep: true, scope: 'user' });

    await session.prepass([at('commands/devflow')]);

    expect(session.snapshot().records).toEqual([{ path: at('commands/devflow'), kind: 'link', action: 'failed' }]);
    expect(await tree(outside)).toEqual(['a.md']);
  });

  it('previews copies, whole moves and removals without a write', async () => {
    const listed = await put('commands/devflow/a.md', 'changed');
    const exact = await put('commands/tracked.md', 'retired');
    const whole = path.dirname(await put('skills/legacy/my.md', 'mine'));
    const before = await tree(home);
    const preview = open({ keep: true, preview: true });
    const apply = open({ keep: true });
    const run = async (session: BackupSession) => {
      await session.prepass([path.dirname(listed)]);
      const copy = await session.copyChanged(listed, Buffer.from('changed'));
      expect(session.snapshot().records).toEqual(expect.arrayContaining([
        { path: listed, kind: 'file', action: 'copy-remove' },
      ]));
      const removal = await session.removeListed(path.dirname(listed));
      return [copy, removal, await session.removeExact(exact), await session.moveWhole(whole), session.snapshot()];
    };

    const planned = await run(preview);

    expect(await tree(home)).toEqual(before);
    expect(await fs.readFile(listed, 'utf8')).toBe('changed');
    expect(await fs.readFile(exact, 'utf8')).toBe('retired');
    expect(await fs.readFile(path.join(whole, 'my.md'), 'utf8')).toBe('mine');
    expect(await run(apply)).toEqual(planned);
  });

  it('leaves a file in place of an old folder alone on uninstall', async () => {
    const file = await put('skills/legacy', 'mine');
    const session = open({ keep: true });
    expect((await session.moveWhole(file)).status).toBe('kept');
    expect(await fs.readFile(file, 'utf8')).toBe('mine');
  });

  it('reports the same unusable backup root in preview and apply', async () => {
    const listed = await put('commands/devflow/a.md', 'changed');
    const outside = path.join(home, 'real');
    await fs.mkdir(outside);
    await fs.symlink(outside, backupRoot, 'junction');
    const run = async (preview: boolean) => {
      const session = open({ keep: true, preview });
      await session.prepass([path.dirname(listed)]);
      const copy = await session.copyChanged(listed, Buffer.from('changed'));
      return { copy, records: session.snapshot().records };
    };

    const planned = await run(true);

    expect(planned.copy).toEqual({ ok: false, path: backupRoot, code: 'link' });
    expect(planned.records).toContainEqual({ path: listed, kind: 'file', action: 'failed' });
    expect(await run(false)).toEqual(planned);
    expect(await tree(outside)).toEqual([]);
  });
});

describe('the paths of a session', () => {
  // Each row builds its options late: the temp folders exist only inside a test.
  interface PathCase {
    readonly overrides: Partial<BackupSessionOptions>;
    readonly refusedPath: string;
  }
  const refusals: ReadonlyArray<readonly [string, () => PathCase, string]> = [
    ['an empty Claude dir', () => ({ overrides: { claudeDir: '' }, refusedPath: '(empty)' }), 'claude-dir-not-absolute'],
    ['a relative Claude dir', () => ({ overrides: { claudeDir: 'claude' }, refusedPath: 'claude' }), 'claude-dir-not-absolute'],
    ['an empty devflow dir', () => ({ overrides: { devflowDir: '' }, refusedPath: '(empty)' }), 'devflow-dir-not-absolute'],
    ['a relative devflow dir', () => ({ overrides: { devflowDir: 'devflow' }, refusedPath: 'devflow' }), 'devflow-dir-not-absolute'],
    [
      'a backup root inside the Claude dir',
      () => ({ overrides: { devflowDir: path.join(claudeDir, '.devflow') }, refusedPath: path.join(claudeDir, '.devflow', 'install-backups') }),
      'backup-root-overlaps-claude-dir',
    ],
    [
      'a Claude dir inside the backup root',
      () => ({ overrides: { claudeDir: path.join(backupRoot, 'claude') }, refusedPath: backupRoot }),
      'backup-root-overlaps-claude-dir',
    ],
    [
      'a Claude dir that is the backup root',
      () => ({ overrides: { claudeDir: backupRoot }, refusedPath: backupRoot }),
      'backup-root-overlaps-claude-dir',
    ],
  ];

  it.each(refusals)('refuses %s and changes nothing', async (_label, build, reason) => {
    const { overrides, refusedPath } = build();
    const user = await put('commands/devflow/mine.md', 'mine');
    const session = open(overrides);

    const scan = await session.prepass([at('commands/devflow')]);
    const whole = await session.moveWhole(user);
    const exact = await session.removeExact(user);
    const removal = await session.removeListed(at('commands/devflow'));

    expect(session.snapshot().rootRefusal).toEqual({ path: refusedPath, reason });
    expect(scan.moved).toEqual([]);
    expect(scan.failures.map(failure => failure.reason)).toEqual([reason]);
    expect(whole).toEqual({ status: 'kept', reason });
    expect(exact).toEqual({ status: 'kept', reason });
    expect(removal.removed).toEqual([]);
    expect(await fs.readFile(user, 'utf8')).toBe('mine');
    expect(await exists(backupRoot)).toBe(false);
    expect(session.snapshot().runFolder).toBeNull();
  });
});
