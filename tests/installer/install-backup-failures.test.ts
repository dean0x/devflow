/**
 * What the install does when a move or a removal cannot go as planned, and what it does at a root
 * that is a link or not a folder: a link of the user's moves as a link, a refused move leaves the
 * file and its folder, a file that appears after the scan stays, and a refused root gets no move and
 * no removal. Every test works in a temp home, with the clock and the random bytes injected through
 * the backup session, and nothing here reads or writes the real home.
 */
import { execFileSync, spawnSync } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sweepLegacySkillFolders } from '../../src/targets/claude-code/legacy-sweep.js';
import { formatBackupSummary } from '../../src/cli/commands/install-report.js';
import { RETIRED_SHIPPED } from '../../src/core/retired-shipped-names.js';
import { createBackupSession, createPathSet, type BackupSession } from '../../src/targets/claude-code/install-backup.js';
import { LEGACY_SKILL_NAMES } from '../../src/targets/claude-code/legacy.js';
import { FIXTURE_FOLDER } from '../fixtures/workflow-folder.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv, testBackups } from '../helpers.js';
import { assertTempHome } from '../setup/home-isolation.js';
import {
  at,
  backupRootOf,
  exists,
  filesBelow,
  firstPrefixedLegacyName,
  makeHome,
  onlyRunFolder,
  openSession,
  plantReleasedSkill,
  put,
  releasedSkillFile,
  removeHome,
  runInstall,
  treeSnapshot,
  type TestHome,
  USER_SKILL_FOLDER,
} from './install-backup-harness.js';

let home: TestHome;

beforeEach(async () => {
  home = await makeHome();
  assertTempHome(home.home);
  console.log(`install-backup-failures test home: ${await fs.realpath(home.home)}`);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await removeHome(home);
});

const inRun = (run: string, rel: string): string => path.join(run, ...rel.split('/'));
const relativeToClaude = (target: string): string => path.relative(home.claudeDir, target).split(path.sep).join('/');
const warnLines = (report: { backups: Parameters<typeof formatBackupSummary>[0] }): string[] =>
  formatBackupSummary(report.backups).filter(line => line.level === 'warn').map(line => line.message);

describe.skipIf(process.platform === 'win32')('init skill shadow reads', () => {
  const INIT_ARGS = ['init', '--recommended', '--no-ambient', '--no-memory', '--no-knowledge', '--no-curation', '--no-compliance'];
  const OPTIONS = { timeout: 120_000 };
  const SHADOW_TEXT = '---\nname: mine\n---\nMy shadow.\n';

  function runCli(args: readonly string[], exit: number, preload?: string): string {
    const result = spawnSync(process.execPath, managedCliArgs([
      ...(preload === undefined ? [] : ['--require', preload]), requireBuiltCli(), ...args,
    ]), {
      encoding: 'utf-8',
      timeout: 60_000,
      killSignal: 'SIGKILL',
      cwd: home.home,
      env: sandboxEnv(home.home, { CLAUDE_CONFIG_DIR: home.claudeDir }),
    });
    if (result.error) throw result.error;
    const output = result.stdout + result.stderr;
    expect(result.status, output).toBe(exit);
    return output;
  }

  async function makeShadow(name: string, text = SHADOW_TEXT): Promise<string> {
    const dir = path.join(home.home, '.devflow', 'skills', name);
    await fs.mkdir(path.join(dir, 'references'), { recursive: true });
    await fs.writeFile(path.join(dir, 'SKILL.md'), text);
    return dir;
  }

  async function expectUnchangedHome(before: Record<string, string>): Promise<void> {
    const after = await treeSnapshot(home.home);
    expect(Object.keys(before).length).toBeGreaterThan(100);
    for (const [entry, bytes] of Object.entries(before)) {
      expect(after[entry] === bytes, `${entry} changed or went missing`).toBe(true);
    }
    expect(Object.keys(after)).toHaveLength(Object.keys(before).length);
  }

  function expectShadowError(output: string, file: string, code: string): void {
    const error = output.split('\n').find(line => line.includes(file));
    expect(error).toEqual(expect.stringContaining('skill "git"'));
    expect(error).toEqual(expect.stringContaining(`(${code})`));
    expect(output).toContain('npx devflow-kit skills unshadow git');
  }

  it.each([
    ['missing file', 'absent.md', 'ENOENT'],
    ['folder', '.', 'EISDIR'],
  ])('keeps every installed file when a selected shadow links to a %s', OPTIONS, async (_, target, code) => {
    runCli(INIT_ARGS, 0);
    const shadow = await makeShadow('git');
    const link = path.join(shadow, 'references', 'broken.md');
    await fs.symlink(target, link);
    const before = await treeSnapshot(home.home);

    const output = runCli(INIT_ARGS, 1);

    await expectUnchangedHome(before);
    expectShadowError(output, link, code);
  });

  it.skipIf(process.getuid?.() === 0)('keeps every installed file when a selected shadow file has no read permission', OPTIONS, async () => {
    runCli(INIT_ARGS, 0);
    const file = path.join(await makeShadow('git'), 'references', 'denied.md');
    await fs.writeFile(file, 'This file cannot be read.', { mode: 0o600 });
    const before = await treeSnapshot(home.home);
    await fs.chmod(file, 0o000);

    let output: string;
    try {
      output = runCli(INIT_ARGS, 1);
    } finally {
      await fs.chmod(file, 0o600);
    }

    await expectUnchangedHome(before);
    expectShadowError(output, file, 'EACCES');
  });

  it('keeps the installed tree when the second read of a selected shadow file fails', OPTIONS, async () => {
    runCli(INIT_ARGS, 0);
    const file = path.join(await makeShadow('git'), 'references', 'read-error.md');
    await fs.writeFile(file, Buffer.alloc(64 * 1024 + 1, 65));
    const preload = path.join(home.home, 'fail-second-read.cjs');
    await fs.writeFile(preload, `
const fs = require('node:fs').promises;
const open = fs.open;
fs.open = async (source, ...args) => {
  const handle = await open(source, ...args);
  if (source !== ${JSON.stringify(file)}) return handle;
  const read = handle.read.bind(handle);
  let reads = 0;
  handle.read = (...args) => {
    if (++reads === 2) throw Object.assign(new Error('read failed'), { code: 'EIO' });
    return read(...args);
  };
  return handle;
};`);
    const before = await treeSnapshot(home.home);

    const output = runCli(INIT_ARGS, 1, preload);

    expectShadowError(output, file, 'EIO');
    await expectUnchangedHome(before);
  });

  it('refuses a pipe in a selected shadow before it changes the install', OPTIONS, async ctx => {
    runCli(INIT_ARGS, 0);
    const pipe = path.join(await makeShadow('git'), 'references', 'pipe');
    const before = await treeSnapshot(home.home);
    try {
      execFileSync('mkfifo', [pipe], { timeout: 5_000, killSignal: 'SIGKILL' });
    } catch {
      ctx.skip('this machine cannot make a FIFO with mkfifo');
    }

    let output: string;
    try {
      output = runCli(INIT_ARGS, 1);
    } finally {
      await fs.unlink(pipe);
    }

    await expectUnchangedHome(before);
    expectShadowError(output, pipe, 'EINVAL');
  });

  it('leaves an unreadable dormant shadow alone in init and a feature switch', OPTIONS, async () => {
    const shadow = await makeShadow('rust');
    const file = path.join(shadow, 'references', 'denied.md');
    await fs.writeFile(file, 'This file cannot be read.', { mode: 0o000 });
    const link = path.join(shadow, 'references', 'broken.md');
    await fs.symlink('absent.md', link);

    runCli(INIT_ARGS, 0);
    runCli(['curation', '--enable'], 0);

    expect(await exists(at(home, 'skills/devflow:rust'))).toBe(false);
    expect(await exists(at(home, 'skills/devflow:apply-decisions/SKILL.md'))).toBe(true);
    expect(await fs.readFile(path.join(shadow, 'SKILL.md'), 'utf-8')).toBe(SHADOW_TEXT);
    expect(await fs.readlink(link)).toBe('absent.md');
    expect((await fs.stat(file)).mode & 0o777).toBe(0o000);
  });

  it.skipIf(process.getuid?.() === 0)('still stops when it cannot list a dormant shadow folder', OPTIONS, async () => {
    const folder = path.join(await makeShadow('rust'), 'references');
    const mode = (await fs.stat(folder)).mode & 0o777;
    const before = await treeSnapshot(home.home);
    await fs.chmod(folder, 0o000);

    let output: string;
    try {
      output = runCli(INIT_ARGS, 1);
    } finally {
      await fs.chmod(folder, mode);
    }

    expect(output).toContain(`shadow of skill "rust": could not read ${folder} (EACCES)`);
    expect(await treeSnapshot(home.home)).toEqual(before);
  });

  it.each([
    ['removes', []],
    ['replaces', ['--plugin=devflow-core-skills']],
  ] as const)('keeps the installed tree when init %s the file a shadow uses', OPTIONS, async (_, extra) => {
    runCli(INIT_ARGS, 0);
    const target = await put(home, 'skills/devflow:git/references/local.md', 'my installed file\n');
    const alias = path.join(home.home, 'alias');
    await fs.symlink(path.dirname(target), alias);
    const file = path.join(await makeShadow('git'), 'references', path.basename(target));
    await fs.symlink(path.join(alias, path.basename(target)), file);
    const before = await treeSnapshot(home.home);

    const output = runCli([...INIT_ARGS, ...extra], 1);

    expect(output).toContain(`(${file})`);
    await expectUnchangedHome(before);
  });

  it('keeps the installed tree when a partial install replaces a command a shadow uses', OPTIONS, async () => {
    runCli(INIT_ARGS, 0);
    const target = await put(home, 'commands/devflow/code-review.md', 'my installed command\n');
    const file = path.join(await makeShadow('git'), 'references', 'linked.md');
    await fs.symlink(target, file);
    const before = await treeSnapshot(home.home);

    const output = runCli([...INIT_ARGS, '--plugin=devflow-code-review'], 1);

    expect(output).toContain(`(${file})`);
    await expectUnchangedHome(before);
  });

  it('stops a partial install when a shadow uses a listed file in an unselected skill', OPTIONS, async () => {
    runCli(INIT_ARGS, 0);
    const target = await put(home, 'skills/devflow:rust/SKILL.md', 'my Rust skill\n');
    const file = path.join(await makeShadow('git'), 'references', 'linked.md');
    await fs.symlink(target, file);
    const before = await treeSnapshot(home.home);

    const output = runCli([...INIT_ARGS, '--plugin=devflow-core-skills'], 1);

    expect(output).toContain(`uses a file this install changes (${file})`);
    await expectUnchangedHome(before);
  });

  it('copies a shadow link to a user skill in a partial install', OPTIONS, async () => {
    runCli(INIT_ARGS, 0);
    const target = await put(home, 'skills/my-rust/SKILL.md', 'my Rust skill\n');
    const file = path.join(await makeShadow('git'), 'references', 'linked.md');
    await fs.symlink(target, file);

    runCli([...INIT_ARGS, '--plugin=devflow-core-skills'], 0);

    expect(await fs.readFile(target, 'utf8')).toBe('my Rust skill\n');
    expect(await fs.readFile(at(home, 'skills/devflow:git/references/linked.md'), 'utf8')).toBe('my Rust skill\n');
  });

  it('keeps the install intact if the selected shadow exceeds the copy depth', OPTIONS, async () => {
    runCli(INIT_ARGS, 0);
    const shadow = await makeShadow('git');
    const deep = path.join(shadow, ...Array(9).fill('deep'));
    await fs.mkdir(deep, { recursive: true });
    const preload = path.join(home.home, 'listing-before-growth.cjs');
    await fs.writeFile(preload, `
const fs = require('node:fs').promises;
const readdir = fs.readdir;
let first = true;
fs.readdir = async (file, ...args) => {
  const entries = await readdir(file, ...args);
  if (first && file === ${JSON.stringify(shadow)}) {
    first = false;
    return entries.filter(entry => entry.name !== 'deep');
  }
  return entries;
};`);
    const before = await treeSnapshot(home.home);

    const output = runCli(INIT_ARGS, 1, preload);

    expectShadowError(output, deep, 'copy-source-depth-limit');
    await expectUnchangedHome(before);
  });

  it('copies a link to a regular file and does not read an excluded posting file', OPTIONS, async () => {
    const shadow = await makeShadow('git');
    await fs.symlink('../SKILL.md', path.join(shadow, 'references', 'linked.md'));
    await fs.symlink('absent.md', path.join(shadow, 'references', 'github-posting.md'));

    runCli(INIT_ARGS, 0);

    expect(await fs.readFile(at(home, 'skills/devflow:git/references/linked.md'), 'utf-8')).toBe(SHADOW_TEXT);
    expect(await exists(at(home, 'skills/devflow:git/references/github-posting.md'))).toBe(false);
  });

  it('warns and installs the shipped skill when a shadow has an empty SKILL.md', OPTIONS, async () => {
    const shadow = await makeShadow('git', '');
    await fs.symlink('absent.md', path.join(shadow, 'references', 'broken.md'));

    const output = runCli(INIT_ARGS, 0);

    expect(output).toMatch(/shadow.+git.+SKILL\.md/i);
    expect((await fs.readFile(at(home, 'skills/devflow:git/SKILL.md'))).length).toBeGreaterThan(0);
  });
});

describe('a link of the user', () => {
  it('moves as a link with its text unchanged and leaves the file it points to alone', async () => {
    await runInstall(home, { shape: 'full' });
    const outside = path.join(home.home, 'outside');
    await fs.mkdir(outside);
    const pointedTo = path.join(outside, 'target.txt');
    await fs.writeFile(pointedTo, 'the file the links point to\n');
    const before = await fs.stat(pointedTo);
    const relativeText = path.join('..', '..', '..', 'outside', 'target.txt');
    const absoluteLink = at(home, 'commands/devflow/mine-absolute.md');
    const relativeLink = at(home, 'commands/devflow/mine-relative.md');
    await fs.symlink(pointedTo, absoluteLink);
    await fs.symlink(relativeText, relativeLink);

    const report = await runInstall(home, { shape: 'full' });

    const run = await onlyRunFolder(home);
    for (const [link, text] of [[absoluteLink, pointedTo], [relativeLink, relativeText]] as const) {
      const moved = inRun(run, relativeToClaude(link));
      expect((await fs.lstat(moved)).isSymbolicLink(), `${link} moved as a link`).toBe(true);
      expect(await fs.readlink(moved), `${link} kept its text`).toBe(text);
      expect(await exists(link), `${link} left its folder`).toBe(false);
    }
    expect(report.backups.moved.map(unit => [unit.original, unit.kind]).sort()).toEqual([
      [absoluteLink, 'link'],
      [relativeLink, 'link'],
    ]);
    const after = await fs.stat(pointedTo);
    expect(await fs.readFile(pointedTo, 'utf8')).toBe('the file the links point to\n');
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it('is not walked when it stands at a root, and the install replaces it as it always did', async () => {
    await runInstall(home, { shape: 'full' });
    const outside = path.join(home.home, 'outside-commands');
    await fs.mkdir(path.join(outside, 'nested'), { recursive: true });
    await fs.writeFile(path.join(outside, 'mine.md'), 'mine\n');
    await fs.writeFile(path.join(outside, 'nested', 'deep.md'), 'deep\n');
    await fs.writeFile(path.join(outside, `${RETIRED_SHIPPED.commands[0]}.md`), 'a retired name, in another place\n');
    const slot = at(home, 'commands/devflow');
    await fs.rm(slot, { recursive: true });
    await fs.symlink(outside, slot);
    const before = await treeSnapshot(outside);

    const report = await runInstall(home, { shape: 'full' });

    expect(await treeSnapshot(outside), 'nothing moved or removed in the folder the link points to').toEqual(before);
    expect(report.replacedLinks).toContain(slot);
    expect((await fs.lstat(slot)).isDirectory(), 'a real folder stands where the link was').toBe(true);
    expect(report.backups.moved).toEqual([]);
    expect(report.backups.retiredRemoved).toEqual([]);
    expect(backupRootOf(home)).toBeNull();
  });
});

describe('a move that is refused', () => {
  it('keeps the file and its folder, moves the rest, completes and warns once per file (EACCES)', async () => {
    await runInstall(home, { shape: 'full' });
    const stuckCommand = await put(home, 'commands/devflow/stuck.md', 'stuck command\n');
    const stuckAgent = await put(home, 'agents/devflow/stuck.md', 'stuck agent\n');
    const fineCommand = await put(home, 'commands/devflow/fine.md', 'fine command\n');
    const fineRule = await put(home, 'rules/devflow/fine.md', 'fine rule\n');
    const realRename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === stuckCommand || from === stuckAgent) {
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      }
      return realRename(from, to);
    });

    const report = await runInstall(home, { shape: 'full' });

    const run = await onlyRunFolder(home);
    expect(await fs.readFile(stuckCommand, 'utf8')).toBe('stuck command\n');
    expect(await fs.readFile(stuckAgent, 'utf8')).toBe('stuck agent\n');
    expect(await filesBelow(at(home, 'commands/devflow')), 'the folder keeps the file and the install wrote into it').toContain('stuck.md');
    expect(await filesBelow(at(home, 'agents/devflow'))).toContain('stuck.md');
    expect(await exists(fineCommand)).toBe(false);
    expect(await exists(fineRule)).toBe(false);
    expect(await fs.readFile(inRun(run, 'commands/devflow/fine.md'), 'utf8')).toBe('fine command\n');
    expect(await fs.readFile(inRun(run, 'rules/devflow/fine.md'), 'utf8')).toBe('fine rule\n');
    expect([...report.backups.failures].sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: stuckAgent, action: 'move', reason: 'EACCES' },
      { path: stuckCommand, action: 'move', reason: 'EACCES' },
    ]);
    expect(report.overlayFailures).toEqual([]);

    const warnings = warnLines(report);
    expect(warnings).toHaveLength(2);
    for (const stuck of [stuckCommand, stuckAgent]) {
      expect(warnings.filter(message => message.includes(stuck)), `${stuck} is named once`).toHaveLength(1);
    }
  });

  it('leaves a file in place on EXDEV, names the reason and makes no copy', async () => {
    await runInstall(home, { shape: 'full' });
    const across = await put(home, 'commands/devflow/across.md', 'across\n');
    const fine = await put(home, 'commands/devflow/fine.md', 'fine\n');
    const realRename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === across) throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' });
      return realRename(from, to);
    });
    const copyFile = vi.spyOn(fs, 'copyFile');
    const cp = vi.spyOn(fs, 'cp');

    const report = await runInstall(home, { shape: 'full' });

    const backupRoot = path.join(home.devflowDir, 'install-backups');
    const intoBackups = (calls: ReadonlyArray<ReadonlyArray<unknown>>): unknown[][] =>
      calls.filter(call => String(call[1]).startsWith(backupRoot)).map(call => [...call]);
    expect(intoBackups(copyFile.mock.calls), 'no copy into the backup folder').toEqual([]);
    expect(intoBackups(cp.mock.calls), 'no recursive copy into the backup folder').toEqual([]);
    expect(await fs.readFile(across, 'utf8')).toBe('across\n');
    expect(report.backups.failures).toEqual([{ path: across, action: 'move', reason: 'EXDEV' }]);
    expect(warnLines(report).filter(message => message.includes(across) && message.includes('EXDEV'))).toHaveLength(1);
    const run = await onlyRunFolder(home);
    expect(await exists(fine)).toBe(false);
    expect(await filesBelow(run)).toEqual(['commands/devflow/fine.md']);
  });
});

describe('a file that appears after the scan', () => {
  it('stays, with its folder, and the run completes', async () => {
    await runInstall(home, { shape: 'full' });
    const commandsFolder = at(home, 'commands/devflow');
    const late = path.join(commandsFolder, 'late.md');
    const realUnlink = fs.unlink.bind(fs);
    let injected = false;
    vi.spyOn(fs, 'unlink').mockImplementation(async target => {
      if (!injected && String(target).startsWith(`${commandsFolder}${path.sep}`)) {
        injected = true;
        await fs.writeFile(late, 'added during the run\n');
      }
      return realUnlink(target);
    });

    const report = await runInstall(home, { shape: 'full' });

    expect(injected, 'the file was written between the scan and the removal').toBe(true);
    expect(await fs.readFile(late, 'utf8')).toBe('added during the run\n');
    expect(report.backups.failures).toEqual([]);
    expect(report.backups.moved).toEqual([]);
    expect(backupRootOf(home)).toBeNull();
  });
});

describe('a root that is a link or not a folder', () => {
  it('gets no move and no removal when it is not a folder, while the other roots go on', async () => {
    await runInstall(home, { shape: 'full' });
    const slot = at(home, 'commands/devflow');
    await fs.rm(slot, { recursive: true });
    await fs.writeFile(slot, 'in the way\n');
    const retiredAgent = await put(home, `agents/devflow/${RETIRED_SHIPPED.agents[0]}.md`);
    const mineAgent = await put(home, 'agents/devflow/mine.md', 'mine\n');

    const report = await runInstall(home, { shape: 'full' });

    expect((await fs.lstat(slot)).isFile(), 'the file at the root stays a file').toBe(true);
    expect(await fs.readFile(slot, 'utf8')).toBe('in the way\n');
    expect(report.refusedFolders).toContain(slot);
    expect(await exists(retiredAgent), 'an exact-name removal in another root still runs').toBe(false);
    expect(report.backups.retiredRemoved).toContain(retiredAgent);
    expect(await exists(mineAgent)).toBe(false);
    const run = await onlyRunFolder(home);
    expect(await fs.readFile(inRun(run, 'agents/devflow/mine.md'), 'utf8')).toBe('mine\n');
    expect(report.backups.moved.map(unit => unit.original)).toEqual([mineAgent]);
  });

  it('gets no move and no removal when it is a link that stays, while the other roots go on', async () => {
    await runInstall(home, { shape: 'full' });
    const outside = path.join(home.home, 'outside-commands');
    await fs.mkdir(path.join(outside, 'nested'), { recursive: true });
    await fs.writeFile(path.join(outside, 'mine.md'), 'mine\n');
    await fs.writeFile(path.join(outside, 'nested', 'deep.md'), 'deep\n');
    await fs.writeFile(path.join(outside, `${RETIRED_SHIPPED.commands[0]}.md`), 'a retired name, in another place\n');
    const slot = at(home, 'commands/devflow');
    await fs.rm(slot, { recursive: true });
    await fs.symlink(outside, slot);
    const retiredAgent = await put(home, `agents/devflow/${RETIRED_SHIPPED.agents[0]}.md`);
    const before = await treeSnapshot(outside);

    const report = await runInstall(home, { shape: 'partial' });

    expect(await treeSnapshot(outside), 'the folder the link points to is as it was').toEqual(before);
    expect(await fs.readlink(slot)).toBe(outside);
    expect(report.refusedFolders).toContain(slot);
    expect(await exists(retiredAgent), 'an exact-name removal in another root still runs').toBe(false);
    expect(report.sweptOrphans).toContainEqual({ kind: 'agent', name: RETIRED_SHIPPED.agents[0] });
    expect(report.backups.moved).toEqual([]);
  });

  it('gets no move and no removal below a skills root that is a link, and says so', async () => {
    await runInstall(home, { shape: 'full' });
    const outside = path.join(home.home, 'outside-skills');
    await fs.mkdir(path.join(outside, `devflow:${USER_SKILL_FOLDER}`), { recursive: true });
    await fs.writeFile(path.join(outside, `devflow:${USER_SKILL_FOLDER}`, 'SKILL.md'), 'my skill\n');
    const slot = at(home, 'skills');
    await fs.rm(slot, { recursive: true });
    await fs.symlink(outside, slot);

    const report = await runInstall(home, { shape: 'full' });

    expect(await fs.readFile(path.join(outside, `devflow:${USER_SKILL_FOLDER}`, 'SKILL.md'), 'utf8')).toBe('my skill\n');
    expect((await fs.lstat(slot)).isSymbolicLink()).toBe(true);
    expect(report.backups.moved).toEqual([]);
    expect(backupRootOf(home)).toBeNull();
    expect(report.refusedFolders.filter(folder => folder === slot), 'the skills root is named once').toHaveLength(1);
  });

  describe('with an earlier install of devflow below it', () => {
    /** The skills folder of the install, moved to another place and linked back, with a file of the user in each place devflow looks. */
    async function linkSkillsRootWithEarlierInstall(): Promise<{ readonly slot: string; readonly outside: string }> {
      await runInstall(home, { shape: 'full' });
      const outside = path.join(home.home, 'outside-skills');
      const slot = at(home, 'skills');
      await fs.rename(slot, outside);
      await fs.symlink(outside, slot);
      for (const rel of [
        'devflow:git/references/pr/mine-note.md',
        'devflow:git/references/tracker/github/mine-note.md',
        'devflow:git/references/mine-root-note.md',
        'devflow:git/mine-skill-note.md',
        'devflow:compliance/mine-note.md',
        `devflow:${USER_SKILL_FOLDER}/SKILL.md`,
      ]) {
        const target = path.join(outside, ...rel.split('/'));
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, `my file ${rel}\n`);
      }
      // A shipped file that differs from this release, so that a write below the link would show.
      await fs.writeFile(path.join(outside, 'devflow:git', 'references', 'pr', 'check-ci-status.md'), 'a stale copy\n');
      return { slot, outside };
    }

    it.each([
      { shape: 'full', compliance: true },
      { shape: 'partial', compliance: true },
      { shape: 'full', compliance: false },
    ] as const)('moves, removes and writes nothing in the folder the link points to ($shape install, compliance $compliance)', async ({ shape, compliance }) => {
      const { slot, outside } = await linkSkillsRootWithEarlierInstall();
      const before = await treeSnapshot(outside);

      const report = await runInstall(home, { shape, compliance });

      expect(await treeSnapshot(outside), 'the folder the link points to is as it was').toEqual(before);
      expect((await fs.lstat(slot)).isSymbolicLink()).toBe(true);
      expect(report.refusedFolders.filter(folder => folder === slot), 'the skills root is named once').toHaveLength(1);
      expect(report.backups.moved).toEqual([]);
      expect(report.backups.failures).toEqual([]);
      expect(backupRootOf(home)).toBeNull();
      expect(report.overlaidRefs).toEqual([]);
      expect(report.removedSkills).toEqual([]);
    });
  });
});

describe('a legacy skill folder whose move is refused', () => {
  const PREFIXED = firstPrefixedLegacyName();
  const denyMoveOf = (...stuck: string[]): void => {
    const realRename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (stuck.includes(String(from))) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return realRename(from, to);
    });
  };
  const warnings = (session: BackupSession): string[] =>
    formatBackupSummary(session.snapshot()).filter(line => line.level === 'warn').map(line => line.message);

  it('keeps a prefixed folder and its files after a full install, and warns once (EACCES)', async () => {
    await runInstall(home, { shape: 'full' });
    const folder = at(home, `skills/${PREFIXED}`);
    const kept = await put(home, `skills/${PREFIXED}/mine.md`, 'mine\n');
    const other = path.join(await plantReleasedSkill(home, 'typescript'), 'SKILL.md');
    denyMoveOf(folder);
    const session = await openSession(home);

    await runInstall(home, { shape: 'full', backups: session });
    await sweepLegacySkillFolders({ claudeDir: home.claudeDir, backups: session, legacySkills: LEGACY_SKILL_NAMES });

    expect(await fs.readFile(kept, 'utf8'), 'the file stays in its folder').toBe('mine\n');
    expect(await exists(folder), 'the folder stays').toBe(true);
    expect(await exists(other), 'the other legacy folder still moves').toBe(false);
    expect(session.snapshot().failures).toEqual([{ path: folder, action: 'move', reason: 'EACCES' }]);
    expect(warnings(session).filter(message => message.includes(folder) && message.includes('EACCES'))).toHaveLength(1);
  });

  it('keeps the file and the folder of a listed legacy skill when the move of the file fails', async () => {
    const name = `devflow:${FIXTURE_FOLDER.name}`;
    const listed = `skills/${name}/SKILL.md`;
    const session = createBackupSession({
      shipped: createPathSet([]),
      retired: createPathSet([listed]),
      claudeDir: home.claudeDir,
      devflowDir: home.devflowDir,
      now: () => new Date(Date.UTC(2026, 9, 30, 12, 0, 0)),
      bytes: size => new Uint8Array(size).fill(9),
    });
    const listedFile = await put(home, listed);
    const mine = await put(home, `skills/${name}/mine.md`, 'mine\n');
    denyMoveOf(mine);

    await sweepLegacySkillFolders({
      claudeDir: home.claudeDir, backups: session, legacySkills: [name], retiredFiles: { [name]: ['SKILL.md'] },
    });

    expect(await fs.readFile(mine, 'utf8')).toBe('mine\n');
    expect(await exists(listedFile), 'the listed file is removed').toBe(false);
    expect(await exists(at(home, `skills/${name}`)), 'the folder stays with the file').toBe(true);
    expect(session.snapshot().failures).toEqual([{ path: mine, action: 'move', reason: 'EACCES' }]);
    expect(session.snapshot().retiredRemoved).toEqual([listedFile]);
  });

  it('moves nothing below a skills folder that is a link', async () => {
    await runInstall(home, { shape: 'full' });
    const outside = path.join(home.home, 'outside-skills');
    await fs.mkdir(path.join(outside, 'typescript'), { recursive: true });
    await fs.copyFile(releasedSkillFile('typescript'), path.join(outside, 'typescript', 'SKILL.md'));
    const slot = at(home, 'skills');
    await fs.rm(slot, { recursive: true });
    await fs.symlink(outside, slot);
    const before = await treeSnapshot(outside);
    const session = await openSession(home);

    await sweepLegacySkillFolders({ claudeDir: home.claudeDir, backups: session, legacySkills: LEGACY_SKILL_NAMES });

    expect(await treeSnapshot(outside)).toEqual(before);
    expect(session.snapshot().moved).toEqual([]);
    expect(backupRootOf(home)).toBeNull();
  });
});

describe('a file of the user in a references unit folder', () => {
  const REFERENCES = 'skills/devflow:git/references';
  /** The two folders the overlay swaps whole: the pr-host unit and one provider unit. */
  const UNITS = ['pr', 'tracker/github'] as const;

  /** Make the rename of `from` fail with `code`, and let every other rename run. */
  function refuseMove(from: string, code = 'EXDEV'): void {
    const realRename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (source, to) => {
      if (source === from) throw Object.assign(new Error(`${code}: injected`), { code });
      return realRename(source, to);
    });
  }

  /** Overwrite one file devflow ships in `unit`, so that the next install has bytes to refresh there. */
  async function staleShippedFile(unit: string): Promise<{ readonly file: string; readonly shipped: Buffer }> {
    const folder = at(home, `${REFERENCES}/${unit}`);
    const [name] = await filesBelow(folder);
    const file = path.join(folder, name);
    const shipped = await fs.readFile(file);
    await fs.writeFile(file, 'a stale copy\n');
    return { file, shipped };
  }

  /** The scratch folders and files a swap leaves beside the live references. */
  async function scratchBelowReferences(): Promise<string[]> {
    return Object.keys(await treeSnapshot(at(home, REFERENCES))).filter(entry => /\.(old|tmp)\b/.test(entry));
  }

  it.each(UNITS)('stays in references/%s with its folder when its move fails (EXDEV)', async unit => {
    await runInstall(home, { shape: 'full' });
    const folder = at(home, `${REFERENCES}/${unit}`);
    const shippedNames = await filesBelow(folder);
    const stale = await staleShippedFile(unit);
    const mine = await put(home, `${REFERENCES}/${unit}/mine-note.md`, 'my note\n');
    refuseMove(mine);

    const report = await runInstall(home, { shape: 'full' });

    expect(await fs.readFile(mine, 'utf8'), 'the file keeps its bytes').toBe('my note\n');
    expect(await filesBelow(folder), 'the folder keeps its files').toEqual([...shippedNames, 'mine-note.md'].sort());
    expect((await fs.readFile(stale.file)).equals(stale.shipped), 'the shipped file is current').toBe(true);
    expect(report.backups.failures).toEqual([{ path: mine, action: 'move', reason: 'EXDEV' }]);
    expect(report.backups.moved).toEqual([]);
    expect(report.overlayFailures).toEqual([]);
    expect(await scratchBelowReferences()).toEqual([]);
    expect(warnLines(report).filter(message => message.includes(mine) && message.includes('EXDEV'))).toHaveLength(1);
  });

  it.each(UNITS)('stays in references/%s on the next run too, and the unit counts as unchanged', async unit => {
    await runInstall(home, { shape: 'full' });
    const mine = await put(home, `${REFERENCES}/${unit}/mine-note.md`, 'my note\n');
    refuseMove(mine);
    await runInstall(home, { shape: 'full' });

    const report = await runInstall(home, { shape: 'full' });

    expect(await fs.readFile(mine, 'utf8')).toBe('my note\n');
    expect(report.overlayFailures).toEqual([]);
    expect(report.overlaidRefs.filter(rel => rel.startsWith(`${unit}/`)), 'nothing was written').toEqual([]);
    expect(report.unchangedRefs.some(rel => rel.startsWith(`${unit}/`))).toBe(true);
  });

  it('stay in both folders when the backup root is refused, and the shipped files are refreshed', async () => {
    await runInstall(home, { shape: 'full' });
    const staleFiles = await Promise.all(UNITS.map(staleShippedFile));
    const mineFiles = await Promise.all(UNITS.map(unit => put(home, `${REFERENCES}/${unit}/mine-note.md`, `note in ${unit}\n`)));
    await fs.writeFile(path.join(home.devflowDir, 'install-backups'), 'in the way\n');

    const report = await runInstall(home, { shape: 'full' });

    expect(report.backups.rootRefusal?.reason).toBe('not-a-directory');
    for (const [index, mine] of mineFiles.entries()) {
      expect(await fs.readFile(mine, 'utf8')).toBe(`note in ${UNITS[index]}\n`);
      expect((await fs.readFile(staleFiles[index].file)).equals(staleFiles[index].shipped)).toBe(true);
    }
    expect(report.overlayFailures).toEqual([]);
    expect(await scratchBelowReferences()).toEqual([]);
  });

  it('stay in both folders when the references subtrees are over the entry cap, and nothing in them moves', async () => {
    await runInstall(home, { shape: 'full' });
    const staleFiles = await Promise.all(UNITS.map(staleShippedFile));
    const mineFiles = await Promise.all(UNITS.map(unit => put(home, `${REFERENCES}/${unit}/mine-note.md`, `note in ${unit}\n`)));
    const mineFlat = await put(home, `${REFERENCES}/tracker/mine-flat.md`, 'a flat note\n');
    const capped = await testBackups(home.home, { claudeDir: home.claudeDir, devflowDir: home.devflowDir, entryCap: 1 });

    const report = await runInstall(home, { shape: 'full', backups: capped });

    expect(report.backups.capHits.map(hit => hit.folder)).toContain(at(home, `${REFERENCES}/pr`));
    for (const [index, mine] of mineFiles.entries()) {
      expect(await fs.readFile(mine, 'utf8')).toBe(`note in ${UNITS[index]}\n`);
      expect((await fs.readFile(staleFiles[index].file)).equals(staleFiles[index].shipped)).toBe(true);
    }
    expect(await fs.readFile(mineFlat, 'utf8'), 'the prune moved nothing out of a capped folder').toBe('a flat note\n');
    expect(report.backups.moved.filter(unit => unit.original.startsWith(at(home, REFERENCES)))).toEqual([]);
    expect(report.overlayFailures).toEqual([]);
    expect(await scratchBelowReferences()).toEqual([]);
  });

  it.each(UNITS)('is moved, not deleted, when it appears in references/%s after the scan', async unit => {
    await runInstall(home, { shape: 'full' });
    const folder = at(home, `${REFERENCES}/${unit}`);
    const stale = await staleShippedFile(unit);
    const realRename = fs.rename.bind(fs);
    let injected = false;
    vi.spyOn(fs, 'rename').mockImplementation(async (source, to) => {
      if (!injected && source === folder) {
        injected = true;
        await fs.writeFile(path.join(folder, 'late-note.md'), 'added during the run\n');
      }
      return realRename(source, to);
    });

    const report = await runInstall(home, { shape: 'full' });

    expect(injected, 'the file was written between the scan and the swap').toBe(true);
    expect((await fs.readFile(stale.file)).equals(stale.shipped)).toBe(true);
    const run = await onlyRunFolder(home);
    const kept = (await filesBelow(run)).filter(file => file.endsWith('/late-note.md'));
    expect(kept, 'the late file is in the backup folder').toHaveLength(1);
    expect(await fs.readFile(path.join(run, kept[0]), 'utf8')).toBe('added during the run\n');
    expect(report.backups.moved.map(unit => path.basename(unit.original))).toEqual(['late-note.md']);
    expect(report.overlayFailures).toEqual([]);
  });

  it('stays in a stranded .old folder of a provider when its move fails', async () => {
    await runInstall(home, { shape: 'full' });
    const stale = await staleShippedFile('tracker/github');
    const mine = await put(home, `${REFERENCES}/tracker/github.old/mine-note.md`, 'my note\n');
    refuseMove(mine);

    const report = await runInstall(home, { shape: 'full' });

    expect(await fs.readFile(mine, 'utf8')).toBe('my note\n');
    expect((await fs.readFile(stale.file)).equals(stale.shipped), 'the shipped file is current').toBe(true);
    expect(report.backups.failures).toEqual([{ path: mine, action: 'move', reason: 'EXDEV' }]);
    expect(report.overlayFailures).toEqual([]);
  });
});

describe('a folder over the entry cap', () => {
  const capped = (): Promise<BackupSession> =>
    testBackups(home.home, { claudeDir: home.claudeDir, devflowDir: home.devflowDir, entryCap: 1 });

  it.each(['agents', 'commands'] as const)('keeps a retired file and a file of the user in %s/devflow, and the sweep removes nothing', async kind => {
    await runInstall(home, { shape: 'full' });
    const retiredName = RETIRED_SHIPPED[kind][0];
    const retired = await put(home, `${kind}/devflow/${retiredName}.md`);
    const mine = await put(home, `${kind}/devflow/mine.md`, 'mine\n');

    const report = await runInstall(home, { shape: 'partial', backups: await capped() });

    expect(report.backups.capHits.map(hit => hit.folder), 'precondition: the folder is over the cap').toContain(at(home, `${kind}/devflow`));
    expect(await exists(retired), 'the retired file stays').toBe(true);
    expect(await fs.readFile(mine, 'utf8')).toBe('mine\n');
    expect(report.sweptOrphans).not.toContainEqual({ kind: kind === 'agents' ? 'agent' : 'command', name: retiredName });
    expect(report.backups.moved.filter(unit => unit.original.startsWith(at(home, `${kind}/devflow`)))).toEqual([]);
  });

  it('keeps a leftover of devflow in a references subtree, and the prune removes nothing from it', async () => {
    await runInstall(home, { shape: 'full' });
    const leftover = await put(home, 'skills/devflow:git/references/tracker/_contract.md.tmp.4242', 'an interrupted write left this\n');
    const mine = await put(home, 'skills/devflow:git/references/tracker/mine-flat.md', 'a flat note\n');

    const report = await runInstall(home, { shape: 'full', backups: await capped() });

    expect(report.backups.capHits.map(hit => hit.folder)).toContain(at(home, 'skills/devflow:git/references/tracker'));
    expect(await exists(leftover), 'the leftover stays').toBe(true);
    expect(await fs.readFile(mine, 'utf8')).toBe('a flat note\n');
    expect(report.sweptOrphans.filter(orphan => orphan.kind === 'reference')).toEqual([]);
  });
});

describe('the sweeps of the commands and agents folders', () => {
  it.each(['agents', 'commands'] as const)('remove a retired file of %s/devflow with unlink, never with a recursive rm', async kind => {
    await runInstall(home, { shape: 'full' });
    const retiredName = RETIRED_SHIPPED[kind][0];
    const retired = await put(home, `${kind}/devflow/${retiredName}.md`);
    const rm = vi.spyOn(fs, 'rm');

    const report = await runInstall(home, { shape: 'partial' });

    expect(await exists(retired), 'the retired file is removed').toBe(false);
    expect(report.sweptOrphans).toContainEqual({ kind: kind === 'agents' ? 'agent' : 'command', name: retiredName });
    expect(rm.mock.calls.filter(call => String(call[0]) === retired), 'no recursive removal of the file').toEqual([]);
  });
});
