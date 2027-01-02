import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import { loadArchiveSetup } from '../../src/core/archive-setup.js';
import { scriptsDir } from '../../src/core/assets.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from '../helpers.js';

const TIMEOUT = 60_000;
const VERSION = '1.2.3';
const NO_PROJECT = { ok: false, error: 'NO_PROJECT' };
const loaded = loadArchiveSetup();
if (!loaded.ok) throw new Error('Cannot load archive setup');
const { resolveArchiveProject } = loaded.value;
const loadedConsent = loadArchiveConsent();
if (!loadedConsent.ok) throw new Error('Cannot load archive consent');
const consent = loadedConsent.value;

let scratch: string;
let home: string;
let devflow: string;
let repo: string;
let key: string;

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd, env: sandboxEnv(home), encoding: 'utf8', timeout: TIMEOUT, killSignal: 'SIGKILL',
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trimEnd();
}

function addWorktree(...options: string[]): string {
  const worktree = join(scratch, 'worktrees', 'linked checkout');
  git(repo, ...options, 'worktree', 'add', '--detach', worktree);
  return worktree;
}

function worktreeAdmin(worktree: string): string {
  return git(worktree, 'rev-parse', '--absolute-git-dir');
}

function moveByHand(worktree = addWorktree()): string {
  const moved = join(scratch, 'moved checkout');
  renameSync(worktree, moved);
  return moved;
}

function project() {
  return { ok: true, value: { root: repo, key } };
}

const supported = process.platform === 'darwin' || process.platform === 'linux';
describe.skipIf(!supported)('archive worktrees', { timeout: TIMEOUT }, () => {
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'archive-worktree-')));
    home = join(scratch, 'home');
    devflow = join(home, '.devflow');
    repo = join(scratch, 'main checkout');
    key = join(repo, '.git');
    mkdirSync(home);
    mkdirSync(repo);
    vi.stubEnv('HOME', home);
    vi.stubEnv('XDG_CONFIG_HOME', undefined);
    git(repo, 'init', '-q');
    git(repo, 'commit', '-qm', 'Initial commit', '--allow-empty');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true });
  });

  it('uses a listed worktree from its path and from a linked parent folder', () => {
    const worktree = addWorktree();
    const alias = join(scratch, 'alias');
    symlinkSync(join(scratch, 'worktrees'), alias);

    expect(resolveArchiveProject(worktree)).toEqual(project());
    expect(resolveArchiveProject(join(alias, 'linked checkout'))).toEqual(project());
  });

  it('uses a worktree with a relative project listing', () => {
    const worktree = addWorktree('-c', 'worktree.useRelativePaths=true');
    const admin = worktreeAdmin(worktree);
    const listing = join(admin, 'gitdir');
    if (isAbsolute(readFileSync(listing, 'utf8'))) {
      writeFileSync(listing, `${relative(admin, join(worktree, '.git'))}\n`);
    }

    expect(resolveArchiveProject(worktree)).toEqual(project());
  });

  it('does not use a worktree that its project does not list', () => {
    const original = addWorktree();
    const moved = moveByHand(original);
    mkdirSync(original);
    git(original, 'init', '-q');

    expect(resolveArchiveProject(moved)).toEqual(NO_PROJECT);
  });

  it('uses the listed worktree and not its copy', () => {
    const worktree = addWorktree();
    const copy = join(scratch, 'copied checkout');
    cpSync(worktree, copy, { recursive: true });

    expect(resolveArchiveProject(copy)).toEqual(NO_PROJECT);
    expect(resolveArchiveProject(worktree)).toEqual(project());
  });

  it.each(['false', 'true'])('does not use a worktree moved by hand until Git repairs it (relative paths: %s)', relativePaths => {
    const worktree = addWorktree('-c', `worktree.useRelativePaths=${relativePaths}`);
    const moved = join(scratch, 'deeper', 'folder', 'moved checkout');
    mkdirSync(join(scratch, 'deeper', 'folder'), { recursive: true });
    renameSync(worktree, moved);
    const beforeRepair = resolveArchiveProject(moved);

    git(repo, 'worktree', 'repair', moved);

    expect({ beforeRepair, afterRepair: resolveArchiveProject(moved) }).toEqual({
      beforeRepair: NO_PROJECT, afterRepair: project(),
    });
  });

  it('uses a worktree after Git moves it', () => {
    const moved = join(scratch, 'moved checkout');
    git(repo, 'worktree', 'move', addWorktree(), moved);

    expect(resolveArchiveProject(moved)).toEqual(project());
  });

  it('starts the archive in a worktree moved by hand only after Git repairs it', () => {
    const moved = moveByHand();
    const scripts = join(devflow, 'scripts');
    const bundle = join(devflow, 'archive', VERSION);
    const called = join(home, 'archive-called');
    cpSync(scriptsDir(), scripts, { recursive: true });
    mkdirSync(bundle, { recursive: true, mode: 0o700 });
    writeFileSync(join(bundle, 'package.json'), '{"type":"module"}');
    writeFileSync(join(bundle, 'bin.js'), `
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      writeFileSync(join(process.env.HOME, 'archive-called'), '');
      console.log('archive: {"setup":"ok"}\\ncuration: {"curator":"ok"}');
    `);
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);

    const start = () => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [join(scripts, 'archive-start.cjs'), devflow, moved, key], {
        cwd: home, env: sandboxEnv(home), encoding: 'utf8', timeout: TIMEOUT, killSignal: 'SIGKILL',
      });
      expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: '', stderr: '' });
      const selected = consent.readConsent(devflow);
      if (!selected.ok || selected.value.kind !== 'valid') throw new Error('Cannot read archive consent');
      return { archiveStarted: existsSync(called), projects: Object.keys(selected.value.consent.projects) };
    };

    expect(start()).toEqual({ archiveStarted: false, projects: [] });
    git(repo, 'worktree', 'repair', moved);
    expect(start()).toEqual({ archiveStarted: true, projects: [key] });
  });

  it('reports no archive project from the CLI after a move by hand', () => {
    const moved = moveByHand();
    const { status, stdout, stderr } = spawnSync(process.execPath, managedCliArgs([
      requireBuiltCli(), 'archive', '--status', '--project',
    ]), { cwd: moved, env: sandboxEnv(home), encoding: 'utf8', timeout: TIMEOUT, killSignal: 'SIGKILL' });

    expect({ status, stdout, stderr }).toEqual({
      status: 1, stdout: '', stderr: 'Could not select an archive project (NO_PROJECT).\n',
    });
  });

  it('does not use a worktree without a project listing', () => {
    const worktree = addWorktree();
    rmSync(join(worktreeAdmin(worktree), 'gitdir'));

    expect(resolveArchiveProject(worktree)).toEqual(NO_PROJECT);
  });

  it('does not use a worktree with an indirect project listing', () => {
    const worktree = addWorktree();
    const listing = join(worktreeAdmin(worktree), 'gitdir');
    const saved = `${listing}.saved`;
    renameSync(listing, saved);
    symlinkSync(saved, listing);

    expect(resolveArchiveProject(worktree)).toEqual(NO_PROJECT);
  });

  it('does not use a worktree with a project listing that is too large', () => {
    const worktree = addWorktree();
    const admin = worktreeAdmin(worktree);
    writeFileSync(join(admin, 'gitdir'), `${'./'.repeat(32 * 1024)}${relative(admin, join(worktree, '.git'))}\n`);

    expect(resolveArchiveProject(worktree)).toEqual(NO_PROJECT);
  });

  it('uses the main checkout and its subfolder', () => {
    const subfolder = join(repo, 'subfolder');
    mkdirSync(subfolder);

    expect(resolveArchiveProject(repo)).toEqual(project());
    expect(resolveArchiveProject(subfolder)).toEqual(project());
  });
});
