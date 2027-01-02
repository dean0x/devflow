import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installArchiveBundle, loadArchiveRuntime, resolveArchivePackage } from '../../src/core/archive-bundle.js';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import { loadArchiveSetup } from '../../src/core/archive-setup.js';
import { scriptsDir } from '../../src/core/assets.js';
import { requireBuiltCli, sandboxEnv } from '../helpers.js';

const version = '0.6.0-beta.1';
const LESSONS_OFF = 'The lessons do not run on Windows yet. The archive saves your sessions.';
const SETUP_FAILED = 'SETUP_PAUSED: The archive setup did not finish.';
const preload = new URL('./archive-cli-preload.mjs', import.meta.url).href;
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

function windowsEnv() {
  const drive = parse(root).root.slice(0, -1);
  return sandboxEnv(root, {
    HOMEDRIVE: drive, HOMEPATH: root.slice(drive.length), SYSTEMROOT: process.env.SYSTEMROOT ?? process.env.SystemRoot ?? '',
  });
}

function cli(cwd: string, args: readonly string[], extra: Record<string, string> = {}, input?: string) {
  const result = spawnSync(process.execPath, ['--import', preload, requireBuiltCli(), ...args], {
    cwd, env: { ...windowsEnv(), ...extra }, input, encoding: 'utf8', timeout: 30_000,
  });
  expect(result.error).toBeUndefined();
  return result;
}

function archiveCli(cwd: string, manifest: string, flag: string) {
  return cli(cwd, ['archive', flag], { TEST_ARCHIVE_MANIFEST: manifest });
}

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', args, { cwd, env: windowsEnv(), encoding: 'utf8', timeout: 15_000 });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
}

function repository(dir = join(root, 'Project Checkout')) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Initial', '--allow-empty');
  return dir;
}

function archiveSetup() {
  const loaded = loadArchiveSetup();
  if (!loaded.ok) throw new Error('Cannot load archive setup');
  for (const [name, value] of Object.entries(windowsEnv())) vi.stubEnv(name, value);
  return loaded.value;
}

const windowsArchive = (eol = '\n') => `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [command, ...args] = process.argv.slice(2);
const marker = join(process.cwd(), '.git', 'session-store');
const fault = join(process.cwd(), '.git', 'setup-fault');
if (command === 'init') {
  if (args.length !== 0) {
    console.error('BAD_INPUT: Setup takes no options.');
    process.exitCode = 1;
  } else {
    const answer = existsSync(marker) ? 'already initialized' : 'initialized';
    writeFileSync(marker, JSON.stringify(args));
    process.stdout.write([answer, 'The archive saves your sessions.', ''].join(${JSON.stringify(eol)}));
  }
} else if (command === 'doctor') {
  const setup = existsSync(fault) ? readFileSync(fault, 'utf8') : existsSync(marker) ? 'ok' : 'HOOK_MISSING';
  console.log('archive: ' + JSON.stringify({ setup }));
  console.log('curation: ' + JSON.stringify({ curator: 'NOT_ON_WINDOWS' }));
  console.log('The archive saves your sessions.');
} else if (command === 'uninstall') {
  console.log(args.includes('--purge') ? 'uninstalled and purged' : 'uninstalled');
} else if (command === 'curation' || command === 'notes') {
  console.error('NOT_ON_WINDOWS: Lessons are off.');
  process.exitCode = 1;
}
`;

function packageFixture(packageVersion: string, program = `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(root, 'archive-started'))}, '');`) {
  const dir = join(root, 'package');
  fs.mkdirSync(join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: '@dean0x/archive', version: packageVersion, type: 'module', bin: { archive: './dist/bin.js' },
  }));
  fs.writeFileSync(join(dir, 'dist', 'bin.js'), program);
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

function installEntryScripts() {
  fs.cpSync(scriptsDir(), join(devflow, 'scripts'), { recursive: true });
}

async function installWindowsFixture() {
  const pkg = await resolveArchivePackage(packageFixture(version, windowsArchive('\r\n')));
  if (!pkg.ok) throw new Error(`Cannot find the archive: ${pkg.error}`);
  expect(installArchiveBundle(devflow, pkg.value)).toEqual({ ok: true, value: version });
  installEntryScripts();
  expect(consent().machineYes(devflow, version).ok).toBe(true);
}

const ACTIVE_ID = '12345678-1234-4123-8123-123456789012';
const OLDER_ID = 'abcdef01-2345-4567-abcd-0123456789ab';
const RETENTION = 'The archive keeps its store in your user folder. The store stays when you delete the clone.';

function windowsKeyFolder(key: string, home: string): string {
  const runtime = loadArchiveRuntime();
  if (!runtime.ok) throw new Error('Cannot load the archive runtime');
  return runtime.value.windowsArchiveKeyFolder(key, home);
}

it.each([
  [String.raw`C:\dev\App\.git`, 'e755989773d8a065d2f50d6d80a1fb91'],
  [String.raw`D:\Müller\x\.git`, 'b8267c0d9fdc7c441df8de10f7d16b45'],
])('finds the store key folder in the Windows user folder for %s', (key, name) => {
  expect(windowsKeyFolder(key, String.raw`C:\Users\Test`)).toBe(`${String.raw`C:\Users\Test\AppData\Local\dean0x-archive`}\\${name}`);
});

function storeProject(repo = repository()) {
  const key = join(fs.realpathSync.native(repo), '.git');
  expect(consent().projectYes(devflow, key, version).ok).toBe(true);
  const folder = windowsKeyFolder(key, root);
  fs.mkdirSync(folder, { recursive: true });
  return { repo, key, folder, active: join(folder, ACTIVE_ID), older: join(folder, OLDER_ID), anchor: join(folder, 'archive-anchor') };
}

function storeAt(path: string) {
  fs.mkdirSync(path);
  fs.writeFileSync(join(path, 'data'), 'test');
}

const forwardSlashes = (dir: string) => dir.replaceAll('\\', '/');
const bashPath = (dir: string) => forwardSlashes(dir).replace(/^([a-z]):\//iu, '/$1/');

describe.runIf(process.platform === 'win32')('archive on Windows', () => {
  beforeEach(() => {
    root = fs.mkdtempSync(join(tmpdir(), 'archive-win-'));
    devflow = join(root, '.devflow');
    archive = join(devflow, 'archive');
    file = join(archive, 'consent.json');
    lock = join(archive, 'consent.lock');
    fs.mkdirSync(devflow);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true });
  });

  it.each(['old package', 'absent package'])('keeps the archive off with an %s', kind => {
    const manifest = kind === 'old package' ? join(packageFixture('0.5.9'), 'package.json') : '';
    const result = archiveCli(root, manifest, '--enable');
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

  it('enables the archive and reports status without lessons', () => {
    const repo = repository();
    installEntryScripts();
    const manifest = join(packageFixture(version, windowsArchive()), 'package.json');
    const enabled = archiveCli(repo, manifest, '--enable');
    expect(enabled.stdout).toContain('initialized\nThe archive saves your sessions.\n');
    for (const result of [enabled, archiveCli(repo, manifest, '--status')]) {
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.split(/\r?\n/u).filter(line => line === LESSONS_OFF)).toEqual([LESSONS_OFF]);
      expect(result.stderr).toBe('');
    }
  }, 35_000);

  it('preserves the setup failure message and does not report success', () => {
    const repo = repository();
    installEntryScripts();
    const program = `
if (process.argv[2] === 'init') {
  console.error(${JSON.stringify(SETUP_FAILED)});
  process.exitCode = 1;
}
`;
    const manifest = join(packageFixture(version, program), 'package.json');
    const result = archiveCli(repo, manifest, '--enable');
    expect(result.status).toBe(1);
    expect(result.stderr.split(/\r?\n/u)).toContain(SETUP_FAILED);
    expect(result.stdout).toBe('');
  }, 35_000);

  it.each([
    ['active', true, false, 'line end'],
    ['both', true, true, 'line end'],
    ['older', false, true, 'absent'],
    ['older with an unreadable selection', true, true, 'oversize'],
    ['older with a folder in place of the selection', true, false, 'folder'],
  ])('names the stores for the Windows purge: %s', (_name, hasActive, hasOlder, anchorKind) => {
    const { repo, active, older, anchor } = storeProject();
    if (hasActive) storeAt(active);
    if (hasOlder) storeAt(older);
    if (anchorKind === 'line end') fs.writeFileSync(anchor, `${ACTIVE_ID}\r\n`);
    if (anchorKind === 'oversize') fs.writeFileSync(anchor, `${ACTIVE_ID}${' '.repeat(1024)}`);
    if (anchorKind === 'folder') fs.mkdirSync(anchor);

    const purge = cli(repo, ['archive', '--purge', '--project'], { TEST_ARCHIVE_PURGE: '1' }, 'no\n');
    expect(purge.status, purge.stderr).toBe(1);
    if (anchorKind === 'line end') expect(purge.stdout).toContain(`Store for this purge: ${active}, 4 bytes.`);
    else expect(purge.stdout).not.toContain('Store for this purge:');
    if (hasOlder) expect(purge.stdout).toContain(`Older store that stays: ${older}, 4 bytes.`);
    if (hasActive && anchorKind !== 'line end') expect(purge.stdout).toContain(`Older store that stays: ${active}, 4 bytes.`);
  });

  it.each(['lock file', 'another name', 'linked folder'])('reports no store for a Windows key folder with a %s', kind => {
    const { repo, folder, active, anchor } = storeProject();
    if (kind === 'lock file') fs.writeFileSync(join(folder, 'archive-install.lock'), '');
    if (kind === 'another name') storeAt(join(folder, 'other'));
    if (kind === 'linked folder') {
      const target = join(root, 'other');
      storeAt(target);
      fs.symlinkSync(target, active, 'junction');
      fs.writeFileSync(anchor, ACTIVE_ID);
    }
    const purge = cli(repo, ['archive', '--purge', '--project'], { TEST_ARCHIVE_PURGE: '1' }, 'yes\n');
    expect(purge.status).toBe(1);
    expect(purge.stdout).toContain('No archive store was found.');
    expect(purge.stderr).toContain('The archive is not installed. No archive store was found.');
    expect(purge.stdout + purge.stderr).not.toContain(folder);
  });

  it('names the Windows key folder and each store for manual removal', () => {
    const { repo, folder, active, older, anchor } = storeProject();
    storeAt(active);
    storeAt(older);
    fs.writeFileSync(anchor, ACTIVE_ID);
    const purge = cli(repo, ['archive', '--purge', '--project'], { TEST_ARCHIVE_PURGE: '1' }, 'yes\n');
    expect(purge.status).toBe(1);
    expect(purge.stderr).toContain(`The archive is not installed. Delete the folder at ${folder} by hand.`);
    expect(purge.stderr).toContain(`Stores in this folder: ${active} and ${older}.`);
    expect(fs.existsSync(active) && fs.existsSync(older)).toBe(true);
  });

  it('reports which Windows stores stay in full uninstall', async () => {
    await installWindowsFixture();
    const { repo, active, older, anchor } = storeProject();
    storeAt(active);
    storeAt(older);
    fs.writeFileSync(anchor, ACTIVE_ID);
    const preview = cli(repo, ['uninstall', '--scope', 'user', '--dry-run']);
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain(`The store stays: ${active}, 4 bytes. ${RETENTION}`);
    expect(preview.stdout).toContain(`The store stays: ${older}, 4 bytes. ${RETENTION}`);
    const old = storeProject(repository(join(root, 'Other project')));
    storeAt(old.older);
    const uninstall = cli(repo, ['uninstall', '--scope', 'user', '--yes'], { TEST_ARCHIVE_SETUP_MODE: 'advanced' });
    expect(uninstall.status, uninstall.stderr).toBe(0);
    expect(uninstall.stdout).toContain(`Store for this purge: ${active}, 4 bytes.`);
    expect(uninstall.stdout).toContain(`Older store that stays: ${older}, 4 bytes.`);
    expect(uninstall.stdout).toContain(`Older store that stays: ${old.older}, 4 bytes.`);
    expect(uninstall.stdout).not.toContain(`Store for this purge: ${old.older}`);
    expect(fs.existsSync(active) && fs.existsSync(older) && fs.existsSync(old.older)).toBe(true);
    expect(consent().readConsent(devflow)).toMatchObject({ ok: true, value: { kind: 'valid' } });
  }, 60_000);

  it.each(['status', 'disable', 'uninstall preview', 'full uninstall'])('reports Windows stores after a clone is gone: %s', action => {
    const { repo, key, active, older, anchor } = storeProject();
    storeAt(active);
    storeAt(older);
    fs.writeFileSync(anchor, ACTIVE_ID);
    fs.renameSync(repo, join(root, 'Moved project'));
    const args = action === 'uninstall preview' ? ['uninstall', '--scope', 'user', '--dry-run']
      : action === 'full uninstall' ? ['uninstall', '--scope', 'user', '--yes'] : ['archive', `--${action}`];
    const result = cli(root, args);
    expect(result.status, result.stderr).toBe(action === 'disable' ? 1 : 0);
    const out = result.stdout + result.stderr;
    expect(out).toContain('The project folder is not there.');
    expect(out).toContain(`${active}, 4 bytes`);
    expect(out).toContain(`${older}, 4 bytes`);
    expect(fs.existsSync(active) && fs.existsSync(older)).toBe(true);
    expect(consent().listProjects(devflow)).toMatchObject({ ok: true, value: [[key, expect.anything()]] });
  }, 35_000);

  it('shows how to delete an older store after disable on Windows', async () => {
    await installWindowsFixture();
    const { repo, older } = storeProject();
    storeAt(older);
    const disabled = archiveCli(repo, '', '--disable');
    expect(disabled.status, disabled.stderr).toBe(0);
    expect(disabled.stdout).toContain(`The store stays: ${older}, 4 bytes. ${RETENTION} To delete it, delete this folder by hand.`);
    expect(fs.existsSync(older)).toBe(true);
  }, 35_000);

  it('finds one project from its main and linked checkouts, letter case and slash forms', () => {
    const repo = repository();
    const linked = join(root, 'linked checkout');
    git(repo, 'worktree', 'add', '-qb', 'linked', linked);
    expect(fs.lstatSync(join(linked, '.git')).isFile()).toBe(true);
    const { resolveArchiveProject } = archiveSetup();
    const project = { root: fs.realpathSync.native(repo), key: fs.realpathSync.native(join(repo, '.git')) };
    for (const cwd of [repo, linked, join(root, 'PROJECT CHECKOUT'), forwardSlashes(repo)]) {
      expect(resolveArchiveProject(cwd)).toEqual({ ok: true, value: project });
    }
  });

  it('finds the same project from its short folder name', ({ skip }) => {
    const repo = repository();
    const result = spawnSync('cmd.exe', ['/d', '/c', 'for %I in (.) do @echo %~fsI'], {
      cwd: repo, env: windowsEnv(), windowsVerbatimArguments: true, encoding: 'utf8', timeout: 15_000,
    });
    expect(result.status, result.error?.message ?? result.stderr).toBe(0);
    const short = result.stdout.trim();
    const canonical = fs.realpathSync.native(repo);
    if (!short || short.toLowerCase() === canonical.toLowerCase()) skip('The volume did not give a short path.');
    expect(fs.realpathSync.native(short)).toBe(canonical);
    expect(archiveSetup().resolveArchiveProject(short)).toEqual({
      ok: true, value: { root: canonical, key: fs.realpathSync.native(join(repo, '.git')) },
    });
  });

  it('uses the Git configuration of the user profile when HOME is absent', () => {
    const repo = repository();
    const { resolveArchiveProject } = archiveSetup();
    vi.stubEnv('HOME', undefined);
    expect(resolveArchiveProject(repo)).toEqual({
      ok: true, value: { root: fs.realpathSync.native(repo), key: fs.realpathSync.native(join(repo, '.git')) },
    });
    fs.writeFileSync(join(root, '.gitconfig'), '[\n');
    expect(resolveArchiveProject(repo)).toEqual({ ok: false, error: 'NO_PROJECT' });
  });

  it('accepts each setup answer with CRLF and a note on the next line', async () => {
    const repo = repository();
    await installWindowsFixture();
    const setup = archiveSetup();
    const project = { root: fs.realpathSync.native(repo), key: fs.realpathSync.native(join(repo, '.git')) };
    expect(consent().projectYes(devflow, project.key, version).ok).toBe(true);

    for (const answer of ['initialized', 'already initialized']) {
      expect(setup.setupArchiveProject(devflow, project)).toMatchObject({
        kind: 'ready', run: { status: 0, stdout: `${answer}\r\nThe archive saves your sessions.\r\n` },
      });
    }
    expect(fs.readFileSync(join(project.key, 'session-store'), 'utf8')).toBe('[]');
    expect(setup.diagnoseArchiveProject(devflow, project)).toMatchObject({
      archiveSetup: 'ok', curator: 'NOT_ON_WINDOWS', lessonsOff: true,
    });
  });

  it.each([
    { name: 'drive letter', format: forwardSlashes },
    { name: 'drive folder', format: bashPath },
  ])('sets up and reports the archive from a Git Bash path with a $name', async ({ format }) => {
    const repo = repository();
    const key = fs.realpathSync.native(join(repo, '.git'));
    const notice = join(key, 'devflow-archive-code');
    await installWindowsFixture();
    const helper = join(devflow, 'scripts', 'archive-start.cjs');
    const args = [join(root, '.DEVFLOW'), repo, join(repo, '.GIT')].map(format);
    const start = () => {
      const result = spawnSync(process.execPath, [helper, ...args], {
        cwd: root, env: windowsEnv(), encoding: 'utf8', timeout: 30_000,
      });
      expect(result.status, result.error?.message ?? result.stderr).toBe(0);
    };

    fs.writeFileSync(notice, 'IO_ERROR\n');
    start();
    expect(fs.existsSync(join(key, 'session-store'))).toBe(true);
    expect(fs.existsSync(notice)).toBe(false);
    expect(consent().readConsent(devflow)).toMatchObject({
      ok: true, value: { kind: 'valid', consent: { projects: { [key]: { state: 'on' } } } },
    });

    fs.writeFileSync(join(key, 'setup-fault'), 'SETTINGS_UNPARSABLE');
    start();
    expect(fs.readFileSync(notice, 'utf8').trim()).toBe('SETTINGS_UNPARSABLE');
  }, 35_000);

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

  it('saves consent after the old lock handle closes', () => {
    fs.mkdirSync(lock, { recursive: true });
    const fd = fs.openSync(lock, 'r');
    try {
      fs.rmdirSync(lock);
      const acquired = consent().acquireConsentLock(devflow);
      if (acquired.ok) acquired.value.release();
      else expect(acquired).toEqual({ ok: false, error: 'LOCK_BUSY' });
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
