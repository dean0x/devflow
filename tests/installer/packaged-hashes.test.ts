import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { skillFolderName } from '../../src/core/plugins.js';
import { hashBytes, loadPackagedHashes } from '../../src/targets/claude-code/packaged-hashes.js';
import { saveChangedFiles } from '../../src/targets/claude-code/save-changed.js';
import { managedCliArgs, requireBuiltCli, ROOT, sandboxEnv } from '../helpers.js';
import { at, exists, makeHome, openSession, put, removeHome, treeSnapshot, type TestHome } from './install-backup-harness.js';

const INIT = ['init', '--recommended', '--plugin=devflow-core-skills', '--no-memory', '--no-knowledge'] as const;
const SUBPROCESS_TIMEOUT_MS = 60_000;
const CASE = { timeout: SUBPROCESS_TIMEOUT_MS };
const COMMAND = 'commands/devflow/debug.md';
const SETUP = 'agents/devflow/setup.md';
const BYTES = 'My own contents.\n';
let home: TestHome;
let backupRoot: string;
let manifest: string;

beforeEach(async () => {
  home = await makeHome();
  backupRoot = path.join(home.home, '.devflow', 'install-backups');
  manifest = path.join(home.home, '.devflow', 'manifest.json');
});

afterEach(async () => removeHome(home));

function cli(args: readonly string[], status = 0, preload?: string): string {
  const result = spawnSync(process.execPath, managedCliArgs([
    ...(preload === undefined ? [] : ['--require', preload]), requireBuiltCli(), ...args,
  ]), {
    cwd: home.home, env: sandboxEnv(home.home, { CLAUDE_CONFIG_DIR: home.claudeDir }), encoding: 'utf8',
    timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
  if (result.error) throw result.error;
  const out = result.stdout + result.stderr;
  expect(result.status, out).toBe(status);
  return out;
}

async function runFolder(): Promise<string> {
  const runs = await fs.readdir(backupRoot).catch(() => []);
  expect(runs).toHaveLength(1);
  return path.join(backupRoot, runs[0]);
}

const copyIn = (run: string, rel: string): string => path.join(run, 'copies', ...rel.split('/'));
const EIGHT_MIB = 8 * 1024 * 1024;

async function sizeFile(file: string, size: number): Promise<void> {
  const handle = await fs.open(file, 'w');
  try {
    await handle.truncate(size);
  } finally {
    await handle.close();
  }
}

/** Deny one read in the CLI process without making the result depend on its user ID. */
async function refuseRead(file: string): Promise<string> {
  const preload = path.join(home.home, 'refuse-read.cjs');
  await fs.writeFile(preload, `
const fs = require('node:fs').promises;
const open = fs.open;
fs.open = async (file, ...args) => {
  if (file === ${JSON.stringify(file)}) throw Object.assign(new Error('refused'), { code: 'EACCES' });
  return open(file, ...args);
};`);
  return preload;
}

/** Fail the first metadata check for one path in the CLI process. */
async function failInspection(target: string): Promise<string> {
  const preload = path.join(home.home, 'fail-inspection.cjs');
  await fs.writeFile(preload, `
const fs = require('node:fs').promises;
const lstat = fs.lstat;
let failed = false;
fs.lstat = async (file, ...args) => {
  if (!failed && file === ${JSON.stringify(target)}) {
    failed = true;
    throw Object.assign(new Error('inspection failed'), { code: 'EIO' });
  }
  return lstat(file, ...args);
};`);
  return preload;
}

describe('packaged hashes', () => {
  it('includes deep regular files and the Windows form of packaged prompts', async () => {
    const root = path.join(home.home, 'package');
    const assets = path.join(root, 'src', 'assets', 'skills', 'git');
    const compiled = path.join(root, 'dist', ...Array(8).fill('nested'));
    await fs.mkdir(assets, { recursive: true });
    await fs.mkdir(compiled, { recursive: true });
    const raw = '---\nname: old\n---\nRead skills/devflow:git.\n';
    const windows = '---\nname: devflow:git\n---\nRead skills/devflow.git.\n';
    await fs.writeFile(path.join(assets, 'SKILL.md'), raw);
    await fs.writeFile(path.join(compiled, 'file.bin'), BYTES);

    const posix = await loadPackagedHashes(root, 'linux');
    const win = await loadPackagedHashes(root, 'win32');

    const expected = new Set([hashBytes(Buffer.from(raw)), hashBytes(Buffer.from(BYTES))]);
    expect(posix).toEqual({ ok: true, hashes: expected });
    expect(win).toEqual({ ok: true, hashes: new Set([...expected, hashBytes(Buffer.from(windows))]) });
  });

  it('rejects a packaged file above 8 MiB', async () => {
    const root = path.join(home.home, 'package');
    const dist = path.join(root, 'dist');
    await fs.mkdir(path.join(root, 'src', 'assets'), { recursive: true });
    await fs.mkdir(dist);
    const file = path.join(dist, 'large.md');
    await sizeFile(file, EIGHT_MIB + 1);

    expect(await loadPackagedHashes(root)).toEqual({ ok: false, path: file, code: 'EFBIG' });
  });

  it('stops at the package entry limit and closes the directory', async () => {
    const root = path.join(home.home, 'package');
    const dist = path.join(root, 'dist');
    await fs.mkdir(path.join(root, 'src', 'assets'), { recursive: true });
    await fs.mkdir(path.join(dist, 'nested'), { recursive: true });
    const [entry] = await fs.readdir(dist, { withFileTypes: true });
    const dir = await fs.opendir(dist);
    const read = vi.fn(async () => {
      if (read.mock.calls.length > 10_001) throw new Error('Read beyond the entry limit');
      return entry;
    });
    Object.assign(dir, { read });
    const close = vi.spyOn(dir, 'close');
    const open = fs.opendir.bind(fs);
    const spy = vi.spyOn(fs, 'opendir').mockImplementation(async (file, opts) =>
      file === dist ? dir : open(file, opts));
    try {
      expect(await loadPackagedHashes(root)).toEqual({ ok: false, path: dist, code: 'package-entry-limit' });
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      if (close.mock.calls.length === 0) await dir.close();
    }
  });

  it('rejects the whole package set when a tree exceeds its depth bound', async () => {
    const root = path.join(home.home, 'package');
    await fs.mkdir(path.join(root, 'src', 'assets'), { recursive: true });
    await fs.mkdir(path.join(root, 'dist', ...Array(20).fill('d')), { recursive: true });

    expect(await loadPackagedHashes(root)).toEqual({
      ok: false, path: expect.stringContaining(path.join(root, 'dist')), code: 'package-depth-limit',
    });
  });
});

describe('verified copies', () => {
  it('stops before the next copy would take the total above 64 MiB', async () => {
    const files = Array.from({ length: 9 }, (_, i) => `commands/devflow/file-${i}.md`);
    for (const rel of files) await sizeFile(await put(home, rel), EIGHT_MIB);
    const copied: string[] = [];

    const result = await saveChangedFiles({
      claudeDir: home.claudeDir, files, hashes: new Set(),
      save: async file => { copied.push(file); return { ok: true }; },
    });

    expect(result).toEqual({ ok: false, path: at(home, files[8]), code: 'copy-byte-limit' });
    expect(copied).toEqual(files.slice(0, 8).map(rel => at(home, rel)));
  });

  it('keeps the first copy independent of later edits and refuses a second write at the same path', async () => {
    const original = await put(home, SETUP, BYTES);
    const session = await openSession(home);
    expect(await session.copyChanged(original, Buffer.from(BYTES))).toEqual({ ok: true });
    const { copied } = session.snapshot();
    expect(copied).toHaveLength(1);
    const { backup } = copied[0];
    await fs.writeFile(original, 'later edit');
    expect(await session.copyChanged(original, Buffer.from('later edit'))).toEqual({ ok: false, path: backup, code: 'EEXIST' });
    expect(await fs.readFile(backup, 'utf8')).toBe(BYTES);
    expect(await fs.readFile(original, 'utf8')).toBe('later edit');
    expect(session.snapshot().copied).toEqual([{ original, backup }]);
  });
});

describe.skipIf(process.platform === 'win32')('init copies listed contents without a plugin record', () => {
  it.each(['manifest', 'shared skills folder'] as const)('stops before any change when it cannot inspect the %s', CASE, async entry => {
    const original = await put(home, `skills/${skillFolderName('git')}/SKILL.md`, BYTES);
    const target = entry === 'manifest' ? manifest : at(home, 'skills');
    const preload = await failInspection(target);
    const before = await treeSnapshot(home.home);

    const out = cli(INIT, 1, preload);

    expect(out).toContain('Installation failed');
    expect(out).toContain(`${target} (EIO)`);
    expect(await fs.readFile(original, 'utf8')).toBe(BYTES);
    expect(await treeSnapshot(home.home)).toEqual(before);
  });

  it('stops before install changes at an oversized file and keeps the complete copies', CASE, async () => {
    const first = await put(home, SETUP, BYTES);
    const oversized = await put(home, COMMAND);
    await sizeFile(oversized, EIGHT_MIB + 1);

    const out = cli(INIT, 1);

    const run = await runFolder();
    expect(out).toContain(`${oversized} (EFBIG)`);
    expect(out).toContain(`Backup folder: ${run}`);
    expect(await fs.readFile(copyIn(run, SETUP), 'utf8')).toBe(BYTES);
    expect(await exists(copyIn(run, COMMAND))).toBe(false);
    expect(await fs.readFile(first, 'utf8')).toBe(BYTES);
    expect((await fs.stat(oversized)).size).toBe(EIGHT_MIB + 1);
    expect(await exists(manifest)).toBe(false);
  });

  it('does not save an exact copy of a packaged file', CASE, async () => {
    const shipped = await fs.readFile(path.join(ROOT, 'dist', 'commands', 'debug.md'), 'utf8');
    expect(shipped.length).toBeGreaterThan(0);
    await put(home, COMMAND, shipped);

    const out = cli(INIT);

    expect(await exists(backupRoot)).toBe(false);
    expect(out).not.toContain('Copy of ');
  });

  it('stops before install changes if a copy grows past the byte limit after the size check', CASE, async () => {
    const first = await put(home, SETUP, BYTES);
    const second = await put(home, COMMAND, BYTES);
    const preload = path.join(home.home, 'grow-copy.cjs');
    await fs.writeFile(preload, `
const fs = require('node:fs').promises;
const open = fs.open;
fs.open = async (file, ...args) => {
  if (args[0] === 'wx' || !String(file).endsWith('/copies/${COMMAND}')) return open(file, ...args);
  const handle = await open(file, 'r+');
  const stat = handle.stat.bind(handle);
  handle.stat = async () => {
    const before = await stat();
    await handle.truncate(${EIGHT_MIB + 1});
    return before;
  };
  return handle;
};`);

    const out = cli(INIT, 1, preload);

    const run = await runFolder();
    expect(out).toContain(`${copyIn(run, COMMAND)} (EFBIG)`);
    expect(await fs.readFile(copyIn(run, SETUP), 'utf8')).toBe(BYTES);
    expect(await exists(copyIn(run, COMMAND))).toBe(false);
    expect(await fs.readFile(first, 'utf8')).toBe(BYTES);
    expect(await fs.readFile(second, 'utf8')).toBe(BYTES);
    expect(await exists(manifest)).toBe(false);
  });

  it('stops before a change if the copy reads back with different bytes', CASE, async () => {
    const original = await put(home, SETUP, BYTES);
    const preload = path.join(home.home, 'mismatch.cjs');
    await fs.writeFile(preload, `
const fs = require('node:fs').promises;
const open = fs.open;
fs.open = async (file, ...args) => {
  const handle = await open(file, ...args);
  if (args[0] === 'wx' && String(file).includes('/copies/')) {
    const write = handle.writeFile.bind(handle);
    handle.writeFile = () => write(Buffer.from('wrong bytes'));
  }
  return handle;
};`);
    const before = await treeSnapshot(home.home);

    const out = cli(INIT, 1, preload);

    expect(out).toContain(original);
    expect(out).toContain('(copy-verification-failed)');
    expect(await treeSnapshot(home.home)).toEqual(before);
  });

  it('copies skill, rule, Setup and reference files and leaves a non-selected command in place', CASE, async () => {
    const git = `skills/${skillFolderName('git')}`;
    const retired = 'commands/devflow/pre-pr.md';
    const files = [`${git}/SKILL.md`, 'rules/devflow/engineering.md', SETUP, `${git}/references/pr/check-merge-readiness.md`];
    for (const rel of [...files, retired]) await put(home, rel, BYTES);
    // The existing converge leaves an installed command over 1 MiB in place.
    const ownCommand = BYTES.repeat(65_000);
    await put(home, COMMAND, ownCommand);
    const moved = await put(home, 'commands/devflow/my-command.md', BYTES);

    const out = cli(INIT);

    const run = await runFolder();
    for (const rel of [...files, retired]) {
      expect(await fs.readFile(copyIn(run, rel), 'utf8'), rel).toBe(BYTES);
      expect(out).toContain(at(home, rel));
    }
    for (const rel of files) expect(await fs.readFile(at(home, rel), 'utf8') === BYTES, rel).toBe(false);
    expect(await exists(at(home, retired))).toBe(false);
    expect(await fs.readFile(at(home, COMMAND), 'utf8') === ownCommand).toBe(true);
    expect(await fs.readFile(copyIn(run, COMMAND), 'utf8') === ownCommand).toBe(true);
    expect(await fs.readFile(path.join(run, 'commands', 'devflow', 'my-command.md'), 'utf8')).toBe(BYTES);
    expect(await exists(moved)).toBe(false);
    expect(out.match(/Backup folder: /g)).toHaveLength(1);
    expect((await fs.stat(path.dirname(copyIn(run, SETUP)))).mode & 0o777).toBe(0o700);
    expect((await fs.stat(copyIn(run, SETUP))).mode & 0o777).toBe(0o600);
  });

  it('stops at a refused backup folder and keeps the own file on retry', CASE, async () => {
    const original = await put(home, SETUP, BYTES);
    await fs.mkdir(path.dirname(backupRoot), { recursive: true });
    await fs.writeFile(backupRoot, 'Not a directory.\n');
    const before = await treeSnapshot(home.home);

    const out = cli(INIT, 1);

    expect(out).toContain('Installation failed');
    expect(out).toContain(original);
    expect(out).toContain(backupRoot);
    expect(out).toContain('not-a-directory');
    expect(await treeSnapshot(home.home)).toEqual(before);
    expect(await exists(manifest)).toBe(false);
    await fs.unlink(backupRoot);
    cli(INIT);
    expect(await fs.readFile(copyIn(await runFolder(), SETUP), 'utf8')).toBe(BYTES);
  });

  it('leaves no empty backup folders if the first copy cannot create its file', CASE, async () => {
    const original = await put(home, SETUP, BYTES);
    const separator = `${path.sep}copies${path.sep}`;
    const preload = path.join(home.home, 'refuse-copy.cjs');
    await fs.writeFile(preload, `
const fs = require('node:fs').promises;
const open = fs.open;
fs.open = async (file, ...args) => {
  if (typeof file === 'string' && file.includes(${JSON.stringify(separator)})) {
    throw Object.assign(new Error('refused'), { code: 'EACCES' });
  }
  return open(file, ...args);
};`);
    const before = await treeSnapshot(home.home);

    const out = cli(INIT, 1, preload);

    expect(out).toContain(original);
    expect(out).toContain('(EACCES)');
    expect(await treeSnapshot(home.home)).toEqual(before);
  });

  it('does not copy during HUD-only init but copies on init after it', CASE, async () => {
    await put(home, SETUP, BYTES);
    cli(['init', '--hud-only']);
    expect(JSON.parse(await fs.readFile(manifest, 'utf8')).plugins).toEqual([]);
    expect(await exists(backupRoot)).toBe(false);

    cli(INIT);

    expect(await fs.readFile(copyIn(await runFolder(), SETUP), 'utf8')).toBe(BYTES);
  });

  it('does not build the package hashes when init refuses an existing manifest', CASE, async () => {
    await put(home, SETUP, BYTES);
    await fs.mkdir(path.dirname(manifest), { recursive: true });
    await fs.writeFile(manifest, '{');
    const preload = await refuseRead(path.join(ROOT, 'src', 'assets', 'commands', 'implement.mds'));

    cli(INIT, 0, preload);

    expect(await exists(backupRoot)).toBe(false);
    expect(await fs.readFile(at(home, SETUP), 'utf8')).not.toBe(BYTES);
  });

  it('stops before the first change when an asset outside the install cannot be read', CASE, async () => {
    await put(home, SETUP, BYTES);
    const unreadable = path.join(ROOT, 'src', 'assets', 'commands', 'implement.mds');
    const preload = await refuseRead(unreadable);
    const before = await treeSnapshot(home.home);

    const out = cli(INIT, 1, preload);

    expect(out).toContain('Installation failed');
    expect(out).toContain(`${unreadable} (EACCES)`);
    expect(await treeSnapshot(home.home)).toEqual(before);
    expect(await exists(manifest)).toBe(false);
  });

  it('stops before the first change when a packaged settings template cannot be read', CASE, async () => {
    await put(home, SETUP, BYTES);
    const template = path.join(ROOT, 'src', 'targets', 'claude-code', 'templates', 'settings.json');
    expect(await exists(template)).toBe(true);
    const preload = await refuseRead(template);
    const before = await treeSnapshot(home.home);

    const out = cli(INIT, 1, preload);

    expect(out).toContain('Installation failed');
    expect(out).toContain(`${template} (EACCES)`);
    expect(await treeSnapshot(home.home)).toEqual(before);
    expect(await exists(manifest)).toBe(false);
  });

  it('reports complete copies if a later source cannot be read', CASE, async () => {
    const first = await put(home, SETUP, BYTES);
    const refused = await put(home, COMMAND, BYTES);
    const preload = await refuseRead(refused);

    const out = cli(INIT, 1, preload);

    const run = await runFolder();
    expect(out).toContain(first);
    expect(out).toContain(`${refused} (EACCES)`);
    expect(out).toContain(`Backup folder: ${run}`);
    expect(await fs.readFile(copyIn(run, SETUP), 'utf8')).toBe(BYTES);
    expect(await fs.readFile(first, 'utf8')).toBe(BYTES);
    expect(await fs.readFile(refused, 'utf8')).toBe(BYTES);
    expect(await exists(manifest)).toBe(false);
  });
});
