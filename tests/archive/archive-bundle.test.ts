import fs, { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installArchiveBundle, loadArchiveRuntime, resolveArchivePackage, updateArchiveBundle } from '../../src/core/archive-bundle.js';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';

const V1 = '0.2.3';
const V2 = '0.2.5';
const V3 = '0.3.0';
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
  expect(consent().projectYes(devflow, '/example/.git', version).ok).toBe(true);
}

function snapshot(version: string) {
  const dir = join(archive, version);
  return Object.fromEntries(readdirSync(dir).map(name => [name, readFileSync(join(dir, name), 'utf8')]));
}

const versionTerms = [
  ['0.2.0', 1], ['0.2.2', 1], [V1, 1], [V2, 1], ['0.4.0', 2], ['0.5.0', 2], [V3, undefined],
] as const;

it('assigns a terms number to the pinned archive package', () => {
  const manifest: { optionalDependencies: Record<string, string> } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const pin = manifest.optionalDependencies['@dean0x/archive'] ?? '';
  const runtime = loadArchiveRuntime();
  if (!runtime.ok) throw new Error('Cannot load the archive runtime');
  expect(runtime.value.archiveTermsNumber?.(pin)).toBeTypeOf('number');
});

const supported = process.platform === 'darwin' || process.platform === 'linux';
const versionPairs = versionTerms.flatMap(([saved, savedTerms]) =>
  versionTerms.map(([packaged, packagedTerms]) => ({ saved, savedTerms, packaged, packagedTerms })),
);

it.each(versionPairs)('compares and updates Archive from $saved to $packaged by terms number', async ({ saved, savedTerms, packaged, packagedTerms }) => {
  const runtime = loadArchiveRuntime();
  if (!runtime.ok) throw new Error('Cannot load the archive runtime');
  expect(runtime.value.archiveTermsNumber?.(saved)).toBe(savedTerms);
  let comparison = 'unknown';
  if (saved === packaged || (savedTerms !== undefined && savedTerms === packagedTerms)) comparison = 'same';
  else if (savedTerms !== undefined && packagedTerms !== undefined) comparison = packagedTerms > savedTerms ? 'higher' : 'lower';
  expect(runtime.value.compareArchiveTerms?.(saved, packaged)).toBe(comparison);
  if (!supported) return;

  await seed(saved);
  const result = await updateArchiveBundle(devflow, { packageDir: fixture(packaged) });
  const expected = comparison === 'same' || comparison === 'higher' ? packaged : saved;
  expect(consent().readConsent(devflow)).toMatchObject({ ok: true, value: { consent: { bundle: expected } } });
  expect(result).toMatchObject({ ok: true, value: { updated: expected !== saved } });
});

describe.skipIf(!supported)('archive bundle', () => {
  it('checks the platform, minimum Node version, and regular bin with one function', () => {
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

  it.each(['0.2.0', '0.2.2'])('updates released pin %s without a new project yes', async version => {
    await seed(version);
    const before = consent().readConsent(devflow);
    if (!before.ok || before.value.kind !== 'valid') throw new Error('Could not read the consent fixture');
    expect(await updateArchiveBundle(devflow, { packageDir: fixture(V2) })).toEqual({ ok: true, value: { updated: true } });
    expect(consent().readConsent(devflow)).toEqual({ ok: true, value: { kind: 'valid', consent: { ...before.value.consent, bundle: V2 } } });
  });

  it('keeps the file and does not copy when the machine and projects are off', async () => {
    await seed(V1);
    const api = consent();
    expect(api.machineOff(devflow).ok).toBe(true);
    const file = api.consentPath(devflow);
    const before = readFileSync(file);
    expect(await updateArchiveBundle(devflow, { packageDir: fixture(V2) })).toEqual({ ok: true, value: { updated: false } });
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(existsSync(join(archive, V2))).toBe(false);
  });

  it('keeps the off when consent changes during the copy', async () => {
    await seed(V1);
    const api = consent();
    const file = api.consentPath(devflow);
    let stopped: Buffer | undefined;
    const copyFile: typeof copyFileSync = (from, to, flags) => {
      if (stopped === undefined) {
        expect(api.machineOff(devflow).ok).toBe(true);
        stopped = readFileSync(file);
      }
      copyFileSync(from, to, flags);
    };
    const result = await updateArchiveBundle(devflow, { packageDir: fixture(V2), copyFile });
    expect(api.readConsent(devflow)).toMatchObject({
      ok: true, value: { consent: { bundle: V1, projects: { '/example/.git': { state: 'off' } } } },
    });
    expect(result).toEqual({ ok: true, value: { updated: false } });
    expect(stopped !== undefined && readFileSync(file).equals(stopped)).toBe(true);
  });

  it.each([[V1, V3, 'unknown'], [V3, V2, 'unknown'], ['0.4.0', V2, 'lower']])(
    'keeps saved %s when packaged %s has %s terms', async (saved, packaged, comparison) => {
      await seed(saved);
      const file = consent().consentPath(devflow);
      const before = readFileSync(file);
      expect(await updateArchiveBundle(devflow, { packageDir: fixture(packaged) })).toEqual({
        ok: true, value: { updated: false, kept: { saved, packaged, comparison } },
      });
      expect(readFileSync(file).equals(before)).toBe(true);
      expect(existsSync(join(archive, packaged))).toBe(false);
    },
  );

  it('changes only the bundle when the packaged terms are higher', async () => {
    await seed(V1);
    const api = consent();
    expect(api.machineYes(devflow, V1).ok).toBe(true);
    expect(api.projectYes(devflow, '/stopped/.git', V1).ok).toBe(true);
    expect(api.machineOff(devflow).ok).toBe(true);
    const file = api.consentPath(devflow);
    const prior = JSON.parse(readFileSync(file, 'utf8'));
    const on = { ...prior, all: true, projects: { ...prior.projects, '/example/.git': { ...prior.projects['/example/.git'], state: 'on' } } };
    writeFileSync(file, JSON.stringify(on));
    expect(await updateArchiveBundle(devflow, { packageDir: fixture('0.4.0') })).toEqual({ ok: true, value: { updated: true } });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...on, bundle: '0.4.0' });
  });

  it('retains the older bundle and does not overwrite an installed version', async () => {
    await seed(V1);
    const first = snapshot(V1);
    const v2 = fixture(V2);
    expect(await updateArchiveBundle(devflow, { packageDir: v2 })).toEqual({ ok: true, value: { updated: true } });
    const second = snapshot(V2);
    writeFileSync(join(v2, 'dist', 'chunk.js'), 'export const value = "replacement";');
    expect(await updateArchiveBundle(devflow, { packageDir: v2 })).toEqual({ ok: true, value: { updated: false } });
    expect(snapshot(V1)).toEqual(first);
    expect(snapshot(V2)).toEqual(second);
    expect(consent().readConsent(devflow)).toMatchObject({ ok: true, value: { consent: { all: false, bundle: V2, projects: { '/example/.git': { state: 'on' } } } } });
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

  it('does not select a new bundle if the open consent file has a different owner', async () => {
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
    expect(await updateArchiveBundle(devflow, { packageDir: join(home, 'missing') })).toEqual({ ok: false, error: 'ARCHIVE_PACKAGE_UNAVAILABLE' });
    expect(readFileSync(file, 'utf8')).toBe(bytes);
  });

  it('does not publish a bundle with a linked chunk', async () => {
    await seed(V1);
    const packageDir = fixture(V2);
    symlinkSync(join(archive, V1, 'chunk.js'), join(packageDir, 'dist', 'linked.js'));
    expect((await updateArchiveBundle(devflow, { packageDir })).ok).toBe(false);
    expect(existsSync(join(archive, V2))).toBe(false);
  });

  it('does not replace or select a version folder linked to another folder', async () => {
    await seed(V1);
    const packageDir = fixture(V2);
    symlinkSync(join(packageDir, 'dist'), join(archive, V2), 'dir');
    expect((await updateArchiveBundle(devflow, { packageDir })).ok).toBe(false);
    expect(consent().readConsent(devflow)).toMatchObject({ ok: true, value: { consent: { bundle: V1 } } });
  });
});
