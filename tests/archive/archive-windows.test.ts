import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installArchiveBundle, loadArchiveRuntime, resolveArchivePackage } from '../../src/core/archive-bundle.js';
import * as bundleSource from '../../src/core/archive-bundle.js';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import { loadArchiveSetup, type ArchiveRun } from '../../src/core/archive-setup.js';
import { scriptsDir } from '../../src/core/assets.js';
import { beginArchiveUninstall, chooseArchivePurge, cleanArchiveProjects, removeArchiveInstall, type ConfirmPrompt } from '../../src/cli/commands/uninstall.js';
import { cleanDisabledArchiveProjects, disableArchive, loadArchiveContext, retainedArchiveStores } from '../../src/cli/commands/archive.js';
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
  expect(result.error, cliOutput(result)).toBeUndefined();
  return result;
}

function cliOutput(result: { stdout: string; stderr: string }): string {
  return `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`;
}

function archiveCli(cwd: string, manifest: string, flag: string) {
  return cli(cwd, ['archive', flag], { TEST_ARCHIVE_MANIFEST: manifest });
}

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', args, { cwd, env: windowsEnv(), encoding: 'utf8', timeout: 15_000 });
  expect(result.status, cliOutput(result)).toBe(0);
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
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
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
  appendFileSync(join(homedir(), 'archive-calls'), JSON.stringify([basename(process.cwd()), command, ...args]) + '\\n');
  const key = join(process.cwd(), '.git');
  const anchor = join(key, 'archive-anchor');
  if (args.includes('--purge') && existsSync(anchor)) {
    const name = createHash('sha256').update(key.toLowerCase()).digest('hex').slice(0, 32);
    const id = readFileSync(anchor, 'utf8').trim();
    if (!${JSON.stringify([ACTIVE_ID, OLDER_ID])}.includes(id)) throw new Error('Unexpected store ID');
    rmSync(join(homedir(), 'AppData', 'Local', 'dean0x-archive', name, id), { recursive: true });
    rmSync(anchor);
  }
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
  return { repo, key, folder, active: join(folder, ACTIVE_ID), older: join(folder, OLDER_ID), anchor: join(key, 'archive-anchor') };
}

async function uninstallArchive(confirm: ConfirmPrompt = async () => false) {
  for (const [name, value] of Object.entries(windowsEnv())) vi.stubEnv(name, value);
  const output: string[] = [];
  const write = (chunk: unknown) => { output.push(String(chunk)); return true; };
  vi.spyOn(process.stdout, 'write').mockImplementation(write);
  vi.spyOn(process.stderr, 'write').mockImplementation(write);
  const purges = await chooseArchivePurge(devflow, confirm);
  const state = await beginArchiveUninstall(devflow);
  if (state.kind !== 'ready') throw new Error(output.join('\n'));
  const held = () => true;
  const cleaned = await cleanArchiveProjects(state, join(devflow, 'scripts'), purges, held);
  const complete = cleaned && await removeArchiveInstall(state, held);
  return { complete, output: output.join('\n') };
}

function storeAt(path: string) {
  fs.mkdirSync(path);
  fs.writeFileSync(join(path, 'data'), 'test');
}

it('selects only the store named in the Git folder', () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'archive-store-path-')));
  const runtime = loadArchiveRuntime();
  if (!runtime.ok) throw new Error('Cannot load the archive runtime');
  const key = join(base, '.git');
  const folder = join(base, 'stores', 'Local', 'AppData', 'Home');
  const active = join(folder, ACTIVE_ID);
  const project = { key, root: base };
  const windows = { ...runtime.value, isWindows: () => true, windowsArchiveKeyFolder: () => folder };
  try {
    fs.mkdirSync(key);
    fs.mkdirSync(folder, { recursive: true });
    storeAt(active);
    fs.writeFileSync(join(folder, 'archive-anchor'), ACTIVE_ID);
    expect(retainedArchiveStores(project, windows)).toEqual([{ path: active, size: '4 bytes', active: false }]);
    fs.writeFileSync(join(key, 'archive-anchor'), `${ACTIVE_ID}\r\n`);
    expect(retainedArchiveStores(project, windows)).toEqual([{ path: active, size: '4 bytes', active: true }]);
  } finally {
    fs.rmSync(base, { recursive: true });
  }
});

const forwardSlashes = (dir: string) => dir.replaceAll('\\', '/');
const bashPath = (dir: string) => forwardSlashes(dir).replace(/^([a-z]):\//iu, '/$1/');

function prepareScratch() {
  root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'archive-win-')));
  devflow = join(root, '.devflow');
  archive = join(devflow, 'archive');
  file = join(archive, 'consent.json');
  lock = join(archive, 'consent.lock');
  fs.mkdirSync(devflow);
}

function removeScratch() {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true });
}

function windowsCleanupFixture() {
  const projectRoot = repository();
  const key = fs.realpathSync.native(join(projectRoot, '.git'));
  const project = { key, root: dirname(key) };
  const folder = join(root, 'AppData', 'Local', 'dean0x-archive', 'project');
  fs.mkdirSync(folder, { recursive: true });
  expect(consent().machineYes(devflow, version).ok).toBe(true);
  expect(consent().projectYes(devflow, key, version).ok).toBe(true);
  const loaded = loadArchiveContext(devflow, project.root);
  if (loaded === undefined) throw new Error('Cannot load the archive context');
  const ctx = {
    ...loaded, out: vi.fn(), error: vi.fn(),
    runtime: {
      ...loaded.runtime, isWindows: () => true, windowsArchiveKeyFolder: () => folder,
      checkInstalledArchive: () => ({ ok: true, value: 'archive' } as const),
    },
    setup: {
      ...archiveSetup(), uninstallArchiveProject: vi.fn((): ArchiveRun => ({ status: 0, stdout: '', stderr: '', code: undefined })),
    },
  };
  return { ctx, project, folder, active: join(folder, ACTIVE_ID), older: join(folder, OLDER_ID), anchor: join(key, 'archive-anchor') };
}

describe('Windows archive store cleanup', () => {
  beforeEach(prepareScratch);
  afterEach(removeScratch);

  it.each(['oversize', 'folder', 'invalid ID'])('reports both stores that stay when the selection is %s', kind => {
    const { ctx, project, folder, active, older, anchor } = windowsCleanupFixture();
    storeAt(active);
    storeAt(older);
    if (kind === 'folder') fs.mkdirSync(anchor);
    else fs.writeFileSync(anchor, kind === 'oversize' ? ACTIVE_ID + ' '.repeat(1024) : 'not a store');
    const stores = retainedArchiveStores(project, ctx.runtime);
    expect(stores.problem).toBe(`The active archive store cannot be checked: ${folder}.`);
    expect(stores).toHaveLength(2);
    expect(stores.every(store => !store.active)).toBe(true);
  });

  it('reports a store folder that cannot be checked below a missing target', () => {
    const { ctx, project, folder } = windowsCleanupFixture();
    const parent = dirname(folder);
    fs.rmdirSync(folder);
    fs.rmdirSync(parent);
    fs.symlinkSync(join(root, 'missing'), parent, process.platform === 'win32' ? 'junction' : 'dir');
    expect(retainedArchiveStores(project, ctx.runtime).problem).toBe(`The archive store folder cannot be checked: ${folder}.`);
  });

  it.each(['project consent lock', 'machine consent lock', 'Git'])('keeps both stores when the selection changes during the %s call', cause => {
    const { ctx, project, active, older, anchor } = windowsCleanupFixture();
    storeAt(active);
    storeAt(older);
    fs.writeFileSync(anchor, ACTIVE_ID);
    const options = { purgeProjects: new Map([[project.key, active]]) };
    let status: number;
    if (cause !== 'Git') {
      fs.mkdirSync(lock);
      vi.spyOn(Atomics, 'wait').mockImplementationOnce(() => {
        fs.writeFileSync(anchor, OLDER_ID);
        fs.rmdirSync(lock);
        return 'timed-out';
      });
    }
    if (cause === 'project consent lock') {
      status = disableArchive(ctx, project, true, options);
    } else {
      if (cause === 'Git') {
        const resolve = ctx.setup.resolveArchiveProject;
        vi.spyOn(ctx.setup, 'resolveArchiveProject').mockImplementationOnce(cwd => {
          fs.writeFileSync(anchor, OLDER_ID);
          return resolve(cwd);
        });
      }
      expect(consent().machineOff(devflow).ok).toBe(true);
      status = cleanDisabledArchiveProjects(ctx, options);
    }
    expect(status).toBe(1);
    expect(ctx.error).toHaveBeenCalledWith('The active archive store changed. No store was deleted.\n');
    expect(ctx.setup.uninstallArchiveProject).not.toHaveBeenCalled();
    expect(fs.existsSync(active) && fs.existsSync(older)).toBe(true);
    expect(consent().listProjects(devflow)).toMatchObject({
      ok: true, value: [[project.key, { state: cause === 'project consent lock' ? 'no' : 'off' }]],
    });
  });

  it('completes cleanup and lists older stores with no active store', () => {
    const { ctx, project, older } = windowsCleanupFixture();
    storeAt(older);
    ctx.setup.uninstallArchiveProject.mockReturnValueOnce({ status: 1, stdout: '', stderr: '', code: 'NOT_ACTIVE' });
    expect(consent().machineOff(devflow).ok).toBe(true);
    expect(cleanDisabledArchiveProjects(ctx, { retainedStoreMessage: store => `The store stays: ${store.path}.` })).toBe(0);
    expect(ctx.out).toHaveBeenCalledWith(`The store stays: ${older}.\n`);
    expect(fs.existsSync(older)).toBe(true);
    expect(consent().listProjects(devflow)).toMatchObject({ ok: true, value: [[project.key, { state: 'off' }]] });
  });
});

describe.runIf(process.platform === 'win32')('archive on Windows', () => {
  beforeEach(prepareScratch);
  afterEach(removeScratch);

  it.each(['old package', 'absent package'])('keeps the archive off with an %s', kind => {
    const manifest = kind === 'old package' ? join(packageFixture('0.5.9'), 'package.json') : '';
    const result = archiveCli(root, manifest, '--enable');
    expect(result.status, cliOutput(result)).toBe(1);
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
      expect(result.status, cliOutput(result)).toBe(0);
      expect(result.stdout.split(/\r?\n/u).filter(line => line === LESSONS_OFF)).toEqual([LESSONS_OFF]);
      expect(result.stderr).toBe('');
    }
  }, 35_000);

  it.each([
    ['init', 'GIT_BASH_MISSING: Install Git for Windows.'],
    ['init', 'SHARED_FOLDER: Use a private user folder.'],
    ['init', 'PROJECT_LINK: Open the project at its real path.'],
    ['init', 'PROJECT_MOVED: The project moved.'],
    ['init', SETUP_FAILED],
    ['doctor', 'PROJECT_COPIED: Set up the new project.'],
  ])('shows the archive %s message: %s', (command, message) => {
    const repo = repository();
    installEntryScripts();
    const program = `
if (process.argv[2] === ${JSON.stringify(command)}) {
  console.error(${JSON.stringify(message)});
  process.exitCode = 1;
} else if (process.argv[2] === 'init') console.log('initialized');
`;
    const manifest = join(packageFixture(version, program), 'package.json');
    const result = archiveCli(repo, manifest, '--enable');
    expect(result.status, cliOutput(result)).toBe(command === 'init' ? 1 : 0);
    expect(result.stderr.split(/\r?\n/u)).toContain(message);
    expect(result.stdout).toBe(command === 'init' ? '' : 'initialized\n');
  }, 35_000);

  it.each([
    ['active', true, false, 'line end'],
    ['both', true, true, 'line end'],
    ['older', false, true, 'absent'],
    ['older with an ID outside Git', true, false, 'key folder'],
    ['older with an unreadable selection', true, true, 'oversize'],
    ['older with a folder in place of the selection', true, false, 'folder'],
  ])('names the stores for the Windows purge: %s', (_name, hasActive, hasOlder, anchorKind) => {
    const { repo, folder, active, older, anchor } = storeProject();
    if (anchorKind === 'key folder') fs.writeFileSync(join(folder, 'archive-anchor'), ACTIVE_ID);
    if (hasActive) storeAt(active);
    if (hasOlder) storeAt(older);
    if (anchorKind === 'line end') fs.writeFileSync(anchor, `${ACTIVE_ID}\r\n`);
    if (anchorKind === 'oversize') fs.writeFileSync(anchor, `${ACTIVE_ID}${' '.repeat(1024)}`);
    if (anchorKind === 'folder') fs.mkdirSync(anchor);

    const purge = cli(repo, ['archive', '--purge', '--project'], { TEST_ARCHIVE_PURGE: '1' }, 'no\n');
    expect(purge.status, cliOutput(purge)).toBe(1);
    if (anchorKind === 'line end') expect(purge.stdout).toContain(`Store for this purge: ${active}, 4 bytes.`);
    else expect(purge.stdout).not.toContain('Store for this purge:');
    if (hasOlder) expect(purge.stdout).toContain(`Older store that stays: ${older}, 4 bytes.`);
    if (hasActive && anchorKind !== 'line end') expect(purge.stdout).toContain(`Older store that stays: ${active}, 4 bytes.`);
  });

  it.each(['oversize', 'folder'])('keeps both stores after yes when the selection is a %s', async kind => {
    await installWindowsFixture();
    const { repo, active, older, anchor } = storeProject();
    storeAt(active);
    storeAt(older);
    if (kind === 'folder') fs.mkdirSync(anchor);
    else fs.writeFileSync(anchor, ACTIVE_ID + ' '.repeat(1024));
    const purge = cli(repo, ['archive', '--purge', '--project'], { TEST_ARCHIVE_PURGE: '1' }, 'yes\n');
    expect(purge.status, cliOutput(purge)).toBe(1);
    expect(purge.stdout).toContain(`Older store that stays: ${active}, 4 bytes.`);
    expect(purge.stdout).toContain(`Older store that stays: ${older}, 4 bytes.`);
    expect(fs.existsSync(join(root, 'archive-calls'))).toBe(false);
    expect(fs.existsSync(active) && fs.existsSync(older)).toBe(true);
    const uninstall = await uninstallArchive(async () => true);
    expect(uninstall.complete, uninstall.output).toBe(true);
    expect(fs.existsSync(file)).toBe(true);
  }, 35_000);

  it('runs plain cleanup after yes with no active Windows store', async () => {
    await installWindowsFixture();
    const { repo, older } = storeProject();
    storeAt(older);
    const purge = cli(repo, ['archive', '--purge', '--project'], { TEST_ARCHIVE_PURGE: '1' }, 'yes\n');
    expect(purge.status, cliOutput(purge)).toBe(0);
    expect(purge.stdout).not.toContain('Store for this purge:');
    expect(fs.readFileSync(join(root, 'archive-calls'), 'utf8').trim()).toBe(JSON.stringify(['Project Checkout', 'uninstall']));
    expect(fs.existsSync(older)).toBe(true);
  }, 35_000);

  it('does not purge a different active Windows store after yes', async () => {
    await installWindowsFixture();
    const { repo, active, older, anchor } = storeProject();
    storeAt(active);
    storeAt(older);
    fs.writeFileSync(anchor, ACTIVE_ID);
    const purge = cli(repo, ['archive', '--purge', '--project'], {
      TEST_ARCHIVE_PURGE: '1', TEST_ARCHIVE_SELECT_ID: OLDER_ID,
    }, 'yes\n');
    expect(purge.status, cliOutput(purge)).toBe(1);
    expect(purge.stdout).toContain(`Store for this purge: ${active}, 4 bytes.`);
    expect(purge.stderr.trimEnd()).toBe('The active archive store changed. No store was deleted.');
    expect(fs.existsSync(active) && fs.existsSync(older)).toBe(true);
    expect(fs.existsSync(join(root, 'archive-calls'))).toBe(false);
  }, 35_000);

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
    expect(purge.status, cliOutput(purge)).toBe(1);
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
    expect(purge.status, cliOutput(purge)).toBe(1);
    expect(purge.stdout).toContain(`Older store that stays: ${older}, 4 bytes.`);
    expect(purge.stderr).toContain(`The archive is not installed. Delete the folder at ${folder} by hand.`);
    expect(purge.stderr).toContain('This deletes each store in the folder:');
    expect(purge.stderr).toContain(active);
    expect(purge.stderr).toContain(older);
    expect(fs.existsSync(active) && fs.existsSync(older)).toBe(true);
  });

  it.each(['entry limit', 'unusable folder', 'folder with a missing target'])('keeps Windows consent when the store scan cannot finish: %s', async kind => {
    await installWindowsFixture();
    const { repo, folder, active, anchor } = storeProject();
    if (kind === 'entry limit') {
      storeAt(active);
      for (let i = 0; i < 4096; i++) fs.writeFileSync(join(folder, `entry-${i}`), '');
    } else {
      fs.rmdirSync(folder);
      if (kind === 'folder with a missing target') {
        const parent = dirname(folder);
        fs.rmdirSync(parent);
        fs.symlinkSync(join(root, 'missing'), parent, 'junction');
      } else fs.writeFileSync(folder, '');
    }
    fs.writeFileSync(anchor, ACTIVE_ID);
    const purge = cli(repo, ['archive', '--purge', '--project'], { TEST_ARCHIVE_PURGE: '1' }, 'yes\n');
    expect(purge.status, cliOutput(purge)).toBe(1);
    expect(purge.stderr).toContain(`The archive store folder cannot be checked: ${folder}.`);
    expect(cliOutput(purge)).not.toMatch(/Store for this purge:|No archive store was found|by hand/u);
    const uninstall = await uninstallArchive(async () => true);
    expect(uninstall.complete, uninstall.output).toBe(true);
    expect(uninstall.output).toContain(`The archive store folder cannot be checked: ${folder}.`);
    expect(uninstall.output).not.toMatch(/Store for this purge:|by hand/u);
    expect(fs.existsSync(file)).toBe(true);
  }, 60_000);

  it.each(['keeps', 'purges', 'keeps a different active store in'])('%s Windows stores in full archive uninstall', async action => {
    await installWindowsFixture();
    const { repo, active, older, anchor } = storeProject();
    storeAt(active);
    storeAt(older);
    fs.writeFileSync(anchor, ACTIVE_ID);
    const preview = cli(repo, ['uninstall', '--scope', 'user', '--dry-run']);
    expect(preview.status, cliOutput(preview)).toBe(0);
    expect(preview.stdout).toContain(`The store stays: ${active}, 4 bytes. ${RETENTION}`);
    expect(preview.stdout).toContain(`The store stays: ${older}, 4 bytes. ${RETENTION}`);
    const old = storeProject(repository(join(root, 'Other project')));
    storeAt(old.older);
    if (action === 'purges') {
      const result = cli(repo, ['uninstall', '--scope', 'user', '--yes'], {
        TEST_ARCHIVE_SETUP_MODE: 'advanced', TEST_ARCHIVE_PURGE_ANSWER: 'yes',
      });
      expect(result.status, cliOutput(result)).toBe(1);
      expect(cliOutput(result)).toContain(`Store for this purge: ${active}, 4 bytes.`);
      expect(cliOutput(result)).toContain('Devflow cannot verify the update lock.');
      expect(fs.existsSync(join(root, 'archive-calls'))).toBe(false);
    }
    const uninstall = await uninstallArchive(async () => {
      if (action === 'keeps a different active store in') fs.writeFileSync(anchor, OLDER_ID);
      return action !== 'keeps';
    });
    expect(uninstall.complete, uninstall.output).toBe(true);
    expect(uninstall.output).toContain(`Store for this purge: ${active}, 4 bytes.`);
    expect(uninstall.output).toContain(`Older store that stays: ${older}, 4 bytes.`);
    expect(uninstall.output).toContain(`Older store that stays: ${old.older}, 4 bytes.`);
    expect(uninstall.output).not.toContain(`Store for this purge: ${old.older}`);
    const purged = action === 'purges';
    const calls: unknown[] = fs.readFileSync(join(root, 'archive-calls'), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    expect(calls).toContainEqual(['Project Checkout', 'uninstall', ...(purged ? ['--purge'] : [])]);
    expect(calls).toContainEqual(['Other project', 'uninstall']);
    expect(calls).not.toContainEqual(['Other project', 'uninstall', '--purge']);
    if (action === 'keeps a different active store in') expect(uninstall.output).toContain('The active archive store changed.');
    expect(fs.existsSync(active)).toBe(!purged);
    expect(fs.existsSync(older) && fs.existsSync(old.older)).toBe(true);
    expect(consent().readConsent(devflow)).toMatchObject({ ok: true, value: { kind: 'valid' } });
  }, 60_000);

  it.each(['status', 'disable', 'uninstall preview', 'full archive uninstall'])('reports Windows stores after a clone is gone: %s', async action => {
    const { repo, key, folder, active, older, anchor } = storeProject();
    storeAt(active);
    storeAt(older);
    fs.writeFileSync(anchor, ACTIVE_ID);
    fs.renameSync(repo, join(root, 'Moved project'));
    let out: string;
    if (action === 'full archive uninstall') {
      const blocked = cli(root, ['uninstall', '--scope', 'user', '--yes']);
      expect(blocked.status, cliOutput(blocked)).toBe(1);
      expect(cliOutput(blocked)).toContain('Devflow cannot verify the update lock.');
      const uninstall = await uninstallArchive();
      expect(uninstall.complete, uninstall.output).toBe(true);
      out = uninstall.output;
    } else {
      const args = action === 'uninstall preview' ? ['uninstall', '--scope', 'user', '--dry-run'] : ['archive', `--${action}`];
      const result = cli(root, args);
      expect(result.status, cliOutput(result)).toBe(action === 'disable' ? 1 : 0);
      out = cliOutput(result);
    }
    expect(out).toContain('The project folder is not there.');
    expect(out).toContain(`${active}, 4 bytes`);
    expect(out).toContain(`${older}, 4 bytes`);
    expect(out).toContain(`To remove the stores, delete ${folder} by hand.`);
    expect(fs.existsSync(active) && fs.existsSync(older)).toBe(true);
    expect(consent().listProjects(devflow)).toMatchObject({ ok: true, value: [[key, expect.anything()]] });
  }, 35_000);

  it.each(['store', 'unavailable folder'])('keeps consent for a gone project without the package: %s', async kind => {
    vi.spyOn(bundleSource, 'resolveArchivePackage').mockResolvedValue({ ok: false, error: 'ARCHIVE_PACKAGE_UNAVAILABLE' });
    const present = storeProject();
    const gone = storeProject(repository(join(root, 'Other project')));
    if (kind === 'store') storeAt(gone.older);
    else {
      fs.rmdirSync(gone.folder);
      fs.writeFileSync(gone.folder, '');
    }
    fs.renameSync(gone.repo, join(root, 'Moved project'));
    const uninstall = await uninstallArchive();
    expect(uninstall.complete).toBe(false);
    expect(uninstall.output).toContain('Could not use the selected archive bundle');
    expect(uninstall.output).toContain(`In ${dirname(present.key)}, run:`);
    expect(uninstall.output).toContain(kind === 'store' ? `The store stays: ${gone.older}, 4 bytes.` : `The archive store folder cannot be checked: ${gone.folder}.`);
    expect(uninstall.output).toContain(`Keep the consent file at ${file}. Devflow needs it to find these stores.`);
    expect(uninstall.output).not.toContain(`delete ${file}`);
    expect(consent().listProjects(devflow)).toMatchObject({ ok: true, value: expect.arrayContaining([[gone.key, expect.anything()]]) });
  }, 35_000);

  it('shows no store notice after a clone with only a lock file is gone', () => {
    const { repo, folder } = storeProject();
    fs.writeFileSync(join(folder, 'archive-install.lock'), '');
    fs.renameSync(repo, join(root, 'Moved project'));
    const result = cli(root, ['archive', '--status']);
    expect(result.status, cliOutput(result)).toBe(0);
    expect(result.stdout).not.toContain('The project folder is not there.');
    expect(cliOutput(result)).not.toContain(folder);
  });

  it('shows how to delete an older store after disable on Windows', async () => {
    await installWindowsFixture();
    const { repo, older } = storeProject();
    storeAt(older);
    const disabled = archiveCli(repo, '', '--disable');
    expect(disabled.status, cliOutput(disabled)).toBe(0);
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
    expect(result.status, cliOutput(result)).toBe(0);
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
      expect(result.status, cliOutput(result)).toBe(0);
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
