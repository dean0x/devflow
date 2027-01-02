import fs, { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installArchiveBundle, loadArchiveRuntime, resolveArchivePackage, updateArchiveBundle } from '../../src/core/archive-bundle.js';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';

const onWindows = process.platform === 'win32';
const project = onWindows ? join(parse(tmpdir()).root, 'example', '.git') : '/example/.git';
const V1 = '1.0.0';
const V2 = '2.0.0';
const V3 = '3.0.0';
let home: string;
let devflow: string;
let archive: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'archive-bundle-')));
  devflow = join(home, '.devflow');
  archive = join(devflow, 'archive');
  mkdirSync(devflow, { mode: 0o700 });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function fixture(version: string) {
  const root = mkdtempSync(join(home, 'package-'));
  const dist = join(root, 'dist');
  mkdirSync(dist);
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: '@dean0x/archive', version, type: 'module', bin: { archive: './dist/bin.js' },
  }));
  writeFileSync(join(dist, 'bin.js'), 'import { value } from "./chunk.js"; console.log(value);');
  writeFileSync(join(dist, 'chunk.js'), `export const value = ${JSON.stringify(version)};`);
  return root;
}

function consent() {
  const loaded = loadArchiveConsent();
  if (!loaded.ok) throw new Error(`Cannot load archive consent: ${loaded.error.kind}`);
  return loaded.value;
}

async function seed(version: string) {
  const loaded = await resolveArchivePackage(fixture(version));
  if (!loaded.ok) throw new Error(`Cannot resolve archive package: ${loaded.error}`);
  expect(installArchiveBundle(devflow, loaded.value)).toEqual({ ok: true, value: version });
  expect(consent().projectYes(devflow, project, version).ok).toBe(true);
}

function snapshot(version: string) {
  const dir = join(archive, version);
  return Object.fromEntries(readdirSync(dir).map(name => [name, readFileSync(join(dir, name), 'utf8')]));
}

const windows = { platform: 'win32', nodeVersion: '24.0.0' };

describe('archive versions on Windows', () => {
  it('accepts Git Bash paths only on Windows', () => {
    const { gitPathToNative } = createRequire(import.meta.url)('../../src/assets/scripts/lib/archive-runtime.cjs');
    expect(gitPathToNative('/c/example/.git', 'win32')).toBe('c:\\example\\.git');
    expect(gitPathToNative('C:/example/.git', 'win32')).toBe('C:\\example\\.git');
    expect(gitPathToNative('/c/example/.git', 'darwin')).toBe('/c/example/.git');
  });

  it.each([
    [undefined, false], ['unknown', false], ['0.6.00', false], ['0.6.0-beta.01', false],
    ['0.5.9', false], ['0.6.0-alpha.9', false], ['0.6.0-beta', false], ['0.6.0-beta.0.99', false],
    ['0.6.0-beta.1', true], ['0.6.0-beta.2', true], ['0.6.0-beta.1+build.7', true],
    ['0.6.0-beta.z', true], ['0.6.0', true], ['0.10.0', true], ['1.0.0', true],
  ])('accepts %s only if its version supports Windows', (version, accepted) => {
    const loaded = loadArchiveRuntime();
    if (!loaded.ok) throw new Error('Cannot load archive runtime');
    expect(loaded.value.checkArchivePlatform(version, windows).ok).toBe(accepted);
  });

  it('refuses an old Node version before it checks the archive version', () => {
    const loaded = loadArchiveRuntime();
    if (!loaded.ok) throw new Error('Cannot load archive runtime');
    expect(loaded.value.checkArchivePlatform(undefined, { ...windows, nodeVersion: '22.21.0' }))
      .toEqual({ ok: false, error: 'UNSUPPORTED_NODE' });
  });

  it.each([['0.5.9', false], ['0.6.0-beta.1', true]])('checks the installed bundle version %s', (version, accepted) => {
    const loaded = loadArchiveRuntime();
    if (!loaded.ok) throw new Error('Cannot load archive runtime');
    const target = join(archive, version);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'package.json'), '{"type":"module"}');
    writeFileSync(join(target, 'bin.js'), '');
    expect(loaded.value.checkInstalledArchive(devflow, version, windows).ok).toBe(accepted);
  });
});

describe('archive bundle', () => {
  // This case needs a POSIX file link.
  it.skipIf(onWindows)('checks the platform, minimum Node version, and regular bin with one function', () => {
    const loaded = loadArchiveRuntime();
    if (!loaded.ok) throw new Error(`Cannot load archive runtime: ${loaded.error.kind}`);
    const bin = join(fixture(V1), 'dist', 'bin.js');
    const linked = join(home, 'linked.js');
    symlinkSync(bin, linked);
    const check = loaded.value.checkArchiveRuntime;
    expect(check(bin, { platform: 'win32', nodeVersion: '24.0.0' })).toEqual({ ok: false, error: 'UNSUPPORTED_PLATFORM' });
    expect(check(bin, { platform: 'linux', nodeVersion: '22.21.9' })).toEqual({ ok: false, error: 'UNSUPPORTED_NODE' });
    expect(check(linked, { platform: 'darwin', nodeVersion: '22.22.0' })).toEqual({ ok: false, error: 'MISSING_BIN' });
    expect(check(bin, { platform: 'darwin', nodeVersion: '22.22.0' }).ok).toBe(true);
    expect(check(bin, { platform: 'linux', nodeVersion: '24.0.0' }).ok).toBe(true);
  });

  it('leaves the previous bundle and consent unchanged after a stopped copy', async () => {
    await seed(V1);
    const before = snapshot(V1);
    const file = consent().consentPath(devflow);
    const bytes = readFileSync(file, 'utf8');
    let copies = 0;
    const copyFile: typeof copyFileSync = (from, to, flags) => {
      if (copies++ === 1) throw new Error('fixture copy interruption');
      copyFileSync(from, to, flags);
    };
    expect(await updateArchiveBundle(devflow, { packageDir: fixture(V2), copyFile })).toEqual({ ok: false, error: 'ARCHIVE_COPY_FAILED' });
    expect(copies).toBe(2);
    expect(snapshot(V1)).toEqual(before);
    expect(readFileSync(file, 'utf8')).toBe(bytes);
    expect(readdirSync(archive).sort()).toEqual([V1, 'consent.json']);
  });

  it('retains each older bundle and does not overwrite an installed version', async () => {
    await seed(V1);
    const first = snapshot(V1);
    const v2 = fixture(V2);
    expect(await updateArchiveBundle(devflow, { packageDir: v2 })).toEqual({ ok: true, value: { updated: true } });
    const second = snapshot(V2);
    writeFileSync(join(v2, 'dist', 'chunk.js'), 'export const value = "replacement";');
    expect(await updateArchiveBundle(devflow, { packageDir: v2 })).toEqual({ ok: true, value: { updated: false } });
    expect(await updateArchiveBundle(devflow, { packageDir: fixture(V3) })).toEqual({ ok: true, value: { updated: true } });
    expect(snapshot(V1)).toEqual(first);
    expect(snapshot(V2)).toEqual(second);
    expect(JSON.parse(snapshot(V3)['package.json'])).toMatchObject({ type: 'module' });
    expect(consent().readConsent(devflow)).toMatchObject({ ok: true, value: { consent: { all: false, bundle: V3, projects: { [project]: { state: 'on' } } } } });
  });

  it('keeps a repair that another install publishes while this copy is in its stage', async () => {
    await seed(V1);
    rmSync(join(archive, V1, 'bin.js'));
    const first = await resolveArchivePackage(fixture(V1));
    const secondPackage = fixture(V1);
    writeFileSync(join(secondPackage, 'dist', 'chunk.js'), 'export const value = "first repair";');
    const second = await resolveArchivePackage(secondPackage);
    if (!first.ok || !second.ok) throw new Error('Cannot resolve archive fixtures');
    let repairs = 0;
    const copyFile: typeof copyFileSync = (from, to, flags) => {
      if (repairs++ === 0) expect(installArchiveBundle(devflow, second.value).ok).toBe(true);
      copyFileSync(from, to, flags);
    };
    expect(installArchiveBundle(devflow, first.value, copyFile).ok).toBe(true);
    expect(snapshot(V1)['chunk.js']).toContain('first repair');
    expect(readdirSync(archive).sort()).toEqual([V1, 'consent.json']);
  });

  it.each(['publish', 'cleanup'])('leaves a replacement stage alone after a busy %s on Windows', async operation => {
    const source = await resolveArchivePackage(fixture(V1));
    if (!source.ok) throw new Error('Cannot resolve archive fixture');
    const platform = process.platform;
    const move = fs.renameSync;
    let stage = '';
    const busy = (path: fs.PathLike) => {
      stage = String(path);
      throw Object.assign(new Error('Stage is busy'), { code: 'EBUSY' });
    };
    const change = operation === 'publish'
      ? vi.spyOn(fs, 'renameSync').mockImplementationOnce(busy)
      : vi.spyOn(fs, 'rmSync').mockImplementationOnce(busy);
    syncBuiltinESMExports();
    const wait = vi.spyOn(Atomics, 'wait').mockImplementationOnce(() => {
      move(stage, join(home, 'original'));
      mkdirSync(stage);
      writeFileSync(join(stage, 'keep'), 'replacement');
      return 'timed-out';
    });
    const copy = operation === 'cleanup' ? () => { throw new Error('Copy stopped'); } : copyFileSync;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      expect(installArchiveBundle(devflow, source.value, copy)).toEqual({ ok: false, error: 'ARCHIVE_COPY_FAILED' });
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      wait.mockRestore();
      change.mockRestore();
      syncBuiltinESMExports();
    }
    expect(existsSync(join(archive, V1))).toBe(false);
    expect(readFileSync(join(stage, 'keep'), 'utf8')).toBe('replacement');
  });

  it('leaves an incomplete version unpublished after a busy repair', async () => {
    await seed(V1);
    const target = join(archive, V1);
    rmSync(join(target, 'bin.js'));
    const source = await resolveArchivePackage(fixture(V1));
    if (!source.ok) throw new Error('Cannot resolve archive fixture');

    const platform = process.platform;
    const move = fs.renameSync;
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('Version is busy'), { code: 'EBUSY' });
    });
    syncBuiltinESMExports();
    let stage = '';
    const wait = vi.spyOn(Atomics, 'wait').mockImplementationOnce(() => {
      const name = readdirSync(archive).find(entry => entry.startsWith('.stage-'));
      if (name === undefined) throw new Error('Cannot find the staged bundle');
      stage = join(archive, name);
      move(stage, join(home, 'original'));
      mkdirSync(stage);
      writeFileSync(join(stage, 'keep'), 'other folder');
      return 'timed-out';
    });
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      expect(installArchiveBundle(devflow, source.value)).toEqual({ ok: false, error: 'ARCHIVE_COPY_FAILED' });
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      wait.mockRestore();
      rename.mockRestore();
      syncBuiltinESMExports();
    }
    expect(existsSync(target)).toBe(false);
    expect(readFileSync(join(stage, 'keep'), 'utf8')).toBe('other folder');
  });

  it('accepts a bundle that another install publishes at the same time', async () => {
    const source = await resolveArchivePackage(fixture(V1));
    const winnerPackage = fixture(V1);
    writeFileSync(join(winnerPackage, 'dist', 'chunk.js'), 'export const value = "other copy";');
    const winner = await resolveArchivePackage(winnerPackage);
    if (!source.ok || !winner.ok) throw new Error('Cannot resolve archive fixtures');
    const publish = fs.renameSync;
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
      if (!installArchiveBundle(devflow, winner.value).ok) throw new Error('Cannot publish the other bundle');
      publish(from, to);
    });
    syncBuiltinESMExports();
    try {
      expect(installArchiveBundle(devflow, source.value)).toEqual({ ok: true, value: V1 });
    } finally {
      rename.mockRestore();
      syncBuiltinESMExports();
    }
    expect(snapshot(V1)['chunk.js']).toContain('other copy');
    expect(readdirSync(archive)).toEqual([V1]);
  });

  it('does not copy a bundle without valid consent or replace the invalid file', async () => {
    const packageDir = fixture(V1);
    expect(await updateArchiveBundle(devflow, { packageDir })).toEqual({ ok: true, value: { updated: false } });
    expect(existsSync(archive)).toBe(false);
    mkdirSync(archive, { mode: 0o700 });
    const file = consent().consentPath(devflow);
    writeFileSync(file, '{}', { mode: 0o600 });
    expect(await updateArchiveBundle(devflow, { packageDir })).toEqual({ ok: true, value: { updated: false } });
    expect(readdirSync(archive)).toEqual(['consent.json']);
    expect(readFileSync(file, 'utf8')).toBe('{}');
  });

  // Windows does not use POSIX owner IDs for consent.
  it.skipIf(onWindows)('does not select a new bundle if the open consent file has a different owner', async () => {
    await seed(V1);
    const packageDir = fixture(V2);
    const file = consent().consentPath(devflow);
    const before = readFileSync(file);
    const foreign = fs.statSync(file);
    foreign.uid += 1;
    const stat = vi.spyOn(fs, 'fstatSync').mockReturnValueOnce(foreign);
    try {
      expect(await updateArchiveBundle(devflow, { packageDir })).toEqual({ ok: true, value: { updated: false } });
    } finally {
      stat.mockRestore();
    }
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(existsSync(join(archive, V2))).toBe(false);
    expect(await updateArchiveBundle(devflow, { packageDir })).toEqual({ ok: true, value: { updated: true } });
  });

  it('keeps the previous consent when the optional package is absent', async () => {
    await seed(V1);
    const file = consent().consentPath(devflow);
    const bytes = readFileSync(file, 'utf8');
    expect(await updateArchiveBundle(devflow, { packageDir: join(home, 'missing') })).toEqual({
      ok: false, error: onWindows ? 'UNSUPPORTED_PLATFORM' : 'ARCHIVE_PACKAGE_UNAVAILABLE',
    });
    expect(readFileSync(file, 'utf8')).toBe(bytes);
  });

  // This case needs a POSIX file link.
  it.skipIf(onWindows)('does not publish a bundle with a linked chunk', async () => {
    await seed(V1);
    const packageDir = fixture(V2);
    symlinkSync(join(archive, V1, 'chunk.js'), join(packageDir, 'dist', 'linked.js'));
    expect((await updateArchiveBundle(devflow, { packageDir })).ok).toBe(false);
    expect(existsSync(join(archive, V2))).toBe(false);
  });

  it('does not replace or select a version folder linked to another folder', async () => {
    await seed(V1);
    const packageDir = fixture(V2);
    const link = join(archive, V2);
    symlinkSync(join(packageDir, 'dist'), link, onWindows ? 'junction' : 'dir');
    expect((await updateArchiveBundle(devflow, { packageDir })).ok).toBe(false);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(consent().readConsent(devflow)).toMatchObject({ ok: true, value: { consent: { bundle: V1 } } });
  });
});
