import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installArchiveBundle, resolveArchivePackage } from '../../src/core/archive-bundle.js';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import { requireBuiltCli, sandboxEnv } from '../helpers.js';

const version = '0.6.0-beta.1';
const modulePath = fileURLToPath(new URL('../../src/assets/scripts/lib/archive-consent.cjs', import.meta.url));
const invalid = { ok: false, error: 'INVALID_CONSENT' };
let root: string;
let devflow: string;
let archive: string;
let file: string;
let lock: string;

function consent() {
  const loaded = loadArchiveConsent();
  if (!loaded.ok) throw new Error('Cannot load archive consent');
  return loaded.value;
}

function packageFixture(packageVersion: string) {
  const dir = join(root, 'package');
  fs.mkdirSync(join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: '@dean0x/archive', version: packageVersion, type: 'module', bin: { archive: './dist/bin.js' },
  }));
  fs.writeFileSync(join(dir, 'dist', 'bin.js'), `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(root, 'archive-started'))}, '');`);
  return dir;
}

function writer(project: string, barrier: string) {
  const fixture = fileURLToPath(new URL('./consent-writer.cjs', import.meta.url));
  const child = spawn(process.execPath, [fixture, modulePath, 'projectYes', devflow, project, version, barrier], {
    env: sandboxEnv(root), stdio: ['ignore', 'pipe', 'ignore'], timeout: 45_000,
  });
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.once('data', () => resolve());
    child.once('error', reject);
    child.once('close', code => reject(new Error(`Writer closed before it was ready: ${code}`)));
  });
  const done = new Promise<number | null>(resolve => child.once('close', resolve));
  return { ready, done };
}

describe.runIf(process.platform === 'win32')('archive on Windows', () => {
  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'archive-win-')));
    devflow = join(root, '.devflow');
    archive = join(devflow, 'archive');
    file = join(archive, 'consent.json');
    lock = join(archive, 'consent.lock');
    fs.mkdirSync(devflow);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true });
  });

  it.each(['old package', 'absent package'])('keeps the archive off with an %s', kind => {
    const preload = fileURLToPath(new URL('./archive-cli-preload.mjs', import.meta.url));
    const manifest = kind === 'old package' ? join(packageFixture('0.5.9'), 'package.json') : '';
    const result = spawnSync(process.execPath, ['--import', preload, requireBuiltCli(), 'archive', '--enable'], {
      cwd: root, env: sandboxEnv(root, { TEST_ARCHIVE_MANIFEST: manifest }), encoding: 'utf8', timeout: 30_000,
    });
    expect(result.status, result.error?.message ?? result.stderr).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trimEnd()).toBe('The archive needs macOS or Linux.');
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.existsSync(join(root, 'archive-started'))).toBe(false);
  }, 35_000);

  it('publishes and repairs a supported bundle', async () => {
    const pkg = await resolveArchivePackage(packageFixture(version));
    if (!pkg.ok) throw new Error(`Cannot find the archive: ${pkg.error}`);
    const bin = join(archive, version, 'bin.js');
    expect(installArchiveBundle(devflow, pkg.value)).toEqual({ ok: true, value: version });
    fs.unlinkSync(bin);
    expect(installArchiveBundle(devflow, pkg.value)).toEqual({ ok: true, value: version });
    expect(fs.readFileSync(bin, 'utf8')).toBe(fs.readFileSync(pkg.value.binPath, 'utf8'));
    expect(fs.readdirSync(archive)).toEqual([version]);
  });

  it('saves and reads a project choice with a Windows path', () => {
    const key = join(root, 'project', '.git');
    expect(consent().projectYes(devflow, key, version).ok).toBe(true);
    expect(consent().readConsent(devflow)).toMatchObject({
      ok: true, value: { kind: 'valid', consent: { bundle: version, projects: { [key]: { state: 'on' } } } },
    });
    expect(fs.existsSync(lock)).toBe(false);
  });

  it.each(['second hard link', 'directory', 'linked directory', 'wrong shape', 'oversize file'])('refuses consent from a %s', kind => {
    expect(consent().machineYes(devflow, version).ok).toBe(true);
    if (kind === 'second hard link') fs.linkSync(file, join(root, 'second.json'));
    if (kind === 'directory' || kind === 'linked directory') {
      fs.unlinkSync(file);
      if (kind === 'directory') fs.mkdirSync(file);
      else fs.symlinkSync(devflow, file, 'junction');
    }
    if (kind === 'wrong shape') fs.writeFileSync(file, '{}');
    if (kind === 'oversize file') fs.truncateSync(file, 256 * 1024 + 1);
    expect(consent().readConsent(devflow)).toEqual(invalid);
  });

  it('does not read consent through a linked archive folder', () => {
    expect(consent().machineYes(devflow, version).ok).toBe(true);
    const other = join(root, 'other');
    fs.renameSync(archive, other);
    fs.symlinkSync(other, archive, 'junction');
    expect(consent().readConsent(devflow)).toEqual(invalid);
    expect(consent().machineYes(devflow, version).ok).toBe(false);
  });

  it.each(['retry', 'edit', 'limit'])('preserves the consent choice after a busy file: %s', kind => {
    expect(consent().machineYes(devflow, version).ok).toBe(true);
    const busy = () => { throw Object.assign(new Error('File is busy'), { code: 'EPERM' }); };
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(busy);
    const original = fs.readFileSync(file, 'utf8');
    const manual = JSON.stringify({ ...JSON.parse(original), bundle: '0.6.0' });
    if (kind === 'limit') rename.mockImplementation(busy);
    if (kind === 'edit') vi.spyOn(Atomics, 'wait').mockImplementationOnce(() => {
      fs.writeFileSync(file, manual);
      return 'timed-out';
    });
    const changed = consent().machineOff(devflow);
    if (kind === 'retry') {
      expect(changed.ok).toBe(true);
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).all).toBe(false);
    } else {
      expect(changed).toEqual({ ok: false, error: kind === 'edit' ? 'CONSENT_CHANGED' : 'WRITE_FAILED' });
      expect(fs.readFileSync(file, 'utf8')).toBe(kind === 'edit' ? manual : original);
    }
    expect(fs.readdirSync(archive)).toEqual(['consent.json']);
  });

  it('waits for a removed lock whose handle remains open', () => {
    fs.mkdirSync(lock, { recursive: true });
    const fd = fs.openSync(lock, 'r');
    try {
      fs.rmdirSync(lock);
      expect(consent().acquireConsentLock(devflow)).toEqual({ ok: false, error: 'LOCK_BUSY' });
    } finally {
      fs.closeSync(fd);
    }
    expect(consent().machineYes(devflow, version).ok).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('keeps two choices when two writers need the same lock', { timeout: 50_000 }, async () => {
    expect(consent().machineYes(devflow, version).ok).toBe(true);
    const held = consent().acquireConsentLock(devflow);
    if (!held.ok) throw new Error('Cannot hold the consent lock');
    const barrier = join(root, 'continue');
    const keys = [join(root, 'first', '.git'), join(root, 'second', '.git')];
    const writers = keys.map(key => writer(key, barrier));
    let exits: (number | null)[];
    try {
      await Promise.all(writers.map(writer => writer.ready));
    } finally {
      held.value.release();
      fs.writeFileSync(barrier, '');
      exits = await Promise.all(writers.map(writer => writer.done));
    }
    expect(exits).toEqual([0, 0]);
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).projects).sort()).toEqual(keys);
    expect(fs.existsSync(lock)).toBe(false);
  });
});
