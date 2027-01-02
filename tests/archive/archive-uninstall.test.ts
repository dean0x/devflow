import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, promises as fs, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enumerateDryRunExtras, runDryRunPhase, runFullPhaseForScope, type ConfirmPrompt } from '../../src/cli/commands/uninstall.js';
import * as bundleSource from '../../src/core/archive-bundle.js';
import { loadArchiveSetup } from '../../src/core/archive-setup.js';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import { scriptsDir } from '../../src/core/assets.js';
import { sandboxEnv } from '../helpers.js';
import { fillArchiveConsent } from './full-consent.js';

const VERSION = '0.2.5';
const STORE_RECORD = '{"schema":1,"project_id":"archive-test","managed":true}';
const STORE_SIZE = Buffer.byteLength(STORE_RECORD) + Buffer.byteLength('data');
const FAKE_BIN = `
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
const cwd = process.cwd();
const key = join(cwd, '.git');
const consent = JSON.parse(readFileSync(process.env.ARCHIVE_CONSENT_FILE, 'utf8'));
if (consent.all || consent.projects[key].state === 'on') throw new Error('Consent still on');
const args = process.argv.slice(2);
appendFileSync(join(process.env.HOME, 'archive-calls'), JSON.stringify([basename(cwd), ...args]) + '\\n');
if (existsSync(join(key, 'fail-cleanup'))) {
  console.error('IO_ERROR: Cleanup failed.');
  process.exitCode = 1;
} else {
  if (existsSync(join(key, 'switch-bundle'))) {
    writeFileSync(process.env.ARCHIVE_CONSENT_FILE, JSON.stringify({ ...consent, bundle: '1.0.0' }));
  }
  if (existsSync(join(key, 'machine-yes'))) {
    writeFileSync(process.env.ARCHIVE_CONSENT_FILE, JSON.stringify({ ...consent, all: true }));
  }
  if (existsSync(join(key, 'project-yes'))) {
    consent.projects[key].state = 'on';
    writeFileSync(process.env.ARCHIVE_CONSENT_FILE, JSON.stringify(consent));
  }
  const store = join(key, 'archive-store');
  if (!existsSync(store)) console.log('No store was found. No owned hook entries were found.');
  else if (args.includes('--purge')) {
    rmSync(store, { recursive: true });
    console.log('uninstalled and purged');
  } else console.log('uninstalled');
  console.log('The MCP entry can still be there. To remove it, run in this project: claude mcp remove archive -s local');
}
`;

let home: string;
let devflowDir: string;
let archiveDir: string;
let claudeDir: string;
let devflowScriptsDir: string;
let consent: ReturnType<typeof loadArchiveConsent> & { ok: true };
let output: string[];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "archive uninstall's-")));
  vi.stubEnv('HOME', home);
  devflowDir = join(home, '.devflow');
  archiveDir = join(devflowDir, 'archive');
  claudeDir = join(home, '.claude');
  devflowScriptsDir = join(devflowDir, 'scripts');
  const loaded = loadArchiveConsent();
  if (!loaded.ok) throw new Error(`Could not load the consent writer: ${loaded.error.kind}`);
  consent = loaded;
  output = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { output.push(String(chunk)); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { output.push(String(chunk)); return true; });
  installScripts();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function installScripts(): void {
  mkdirSync(join(devflowScriptsDir, 'lib'), { recursive: true });
  cpSync(join(scriptsDir(), 'archive.mjs'), join(devflowScriptsDir, 'archive.mjs'));
  cpSync(join(scriptsDir(), 'lib', 'archive-consent.cjs'), join(devflowScriptsDir, 'lib', 'archive-consent.cjs'));
  cpSync(join(scriptsDir(), 'lib', 'archive-runtime.cjs'), join(devflowScriptsDir, 'lib', 'archive-runtime.cjs'));
}

function installBundle(): void {
  mkdirSync(archiveDir, { mode: 0o700, recursive: true });
  for (const name of [VERSION, '1.0.0', '.stage-leftover', 'compile-cache']) mkdirSync(join(archiveDir, name));
  writeFileSync(join(archiveDir, VERSION, 'package.json'), '{"type":"module"}');
  writeFileSync(join(archiveDir, VERSION, 'bin.js'), FAKE_BIN);
  expect(consent.value.machineYes(devflowDir, VERSION).ok).toBe(true);
}

function makeProject(name: string, state: 'on' | 'no' = 'on'): string {
  const root = join(home, name);
  mkdirSync(root);
  const git = spawnSync('git', ['init', '-q'], {
    cwd: root, env: sandboxEnv(home), encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL',
  });
  expect(git.status, git.stderr).toBe(0);
  const key = join(root, '.git');
  const change = state === 'on' ? consent.value.projectYes(devflowDir, key, VERSION) : consent.value.projectForbidden(devflowDir, key);
  expect(change.ok).toBe(true);
  mkdirSync(join(key, 'archive-store'));
  writeFileSync(join(key, 'archive-store', 'project.json'), STORE_RECORD);
  writeFileSync(join(key, 'archive-store', 'data'), 'data');
  writeFileSync(join(key, 'devflow-archive-code'), 'IO_ERROR\n');
  return key;
}

const run = (opts: { isTTY?: boolean; keepDocs?: boolean; confirm?: ConfirmPrompt } = {}) => runFullPhaseForScope({
  scope: 'user', claudeDir, devflowDir, devflowScriptsDir, verbose: false,
  keepDocs: opts.keepDocs ?? false, isTTY: opts.isTTY ?? false, confirm: opts.confirm,
});
const calls = () => readFileSync(join(home, 'archive-calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
const consentPath = () => consent.value.consentPath(devflowDir);
const readEntry = (key: string) => JSON.parse(readFileSync(consentPath(), 'utf8')).projects[key];
function expectInstallKept(): void {
  expect(existsSync(join(devflowScriptsDir, 'archive.mjs'))).toBe(true);
  expect(existsSync(join(archiveDir, VERSION))).toBe(true);
  expect(existsSync(consentPath())).toBe(true);
}

const bundleDir = () => join(archiveDir, VERSION);
const selectedBin = () => join(bundleDir(), 'bin.js');
const neverRun = () => expect(existsSync(join(home, 'archive-calls'))).toBe(false);

function availableBundle(version: string): void {
  const dist = join(home, 'package', 'dist');
  mkdirSync(dist, { recursive: true });
  const binPath = join(dist, 'bin.js');
  writeFileSync(binPath, FAKE_BIN);
  vi.spyOn(bundleSource, 'resolveArchivePackage').mockResolvedValue({ ok: true, value: { binPath, version } });
}

function replaceArchiveWithLink(): string {
  const target = join(home, 'moved-archive');
  renameSync(archiveDir, target);
  symlinkSync(target, archiveDir);
  return target;
}

describe('full archive uninstall', () => {
  it.each([false, true])('leaves the stand-alone store and its hooks on full uninstall (purge accepted: %s)', async accepted => {
    installBundle();
    const store = join(makeProject('stand-alone'), 'archive-store');
    writeFileSync(join(store, 'project.json'), '{"schema":1,"project_id":"stand-alone"}');
    const settingsDir = join(home, 'stand-alone', '.claude');
    mkdirSync(settingsDir);
    const hooks = join(settingsDir, 'settings.local.json');
    writeFileSync(hooks, '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"archive sync"}]}]}}\n');
    const files = readdirSync(store).sort();
    const before = [...files.map(file => join(store, file)), hooks].map(file => [file, readFileSync(file)] as const);
    const managed = accepted ? makeProject('managed') : undefined;
    const confirm = vi.fn<ConfirmPrompt>().mockResolvedValue(true);

    expect(await run({ isTTY: accepted, confirm })).toBe('complete');

    expect(existsSync(store), 'stand-alone store is present').toBe(true);
    expect(readdirSync(store).sort()).toEqual(files);
    for (const [file, bytes] of before) expect(readFileSync(file).equals(bytes), file).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(accepted ? 1 : 0);
    if (managed !== undefined) {
      expect(calls()).toEqual([['managed', 'uninstall', '--purge']]);
      expect(existsSync(join(managed, 'archive-store'))).toBe(false);
    } else neverRun();
  });

  it('completes after the consent writer refuses another project yes', async () => {
    installBundle();
    const key = makeProject('one');
    fillArchiveConsent(consent.value, devflowDir, home);

    expect(await run()).toBe('complete');
    expect(readEntry(key)?.state).toBe('off');
    expect(calls()).toEqual([['one', 'uninstall']]);
    expect(existsSync(bundleDir())).toBe(false);
    expect(existsSync(join(key, 'archive-store'))).toBe(true);
  }, 20_000);

  it('keeps the bundle on a settings error and completes after settings are repaired', async () => {
    installBundle();
    const key = makeProject('one');
    const settings = join(claudeDir, 'settings.json');
    mkdirSync(claudeDir);
    writeFileSync(settings, '{');
    expect(await run()).toBe('failed');
    expect(calls()).toEqual([['one', 'uninstall']]);
    expectInstallKept();
    expect(existsSync(join(archiveDir, '1.0.0'))).toBe(true);
    writeFileSync(settings, '{}');
    expect(await run()).toBe('complete');
    expect(existsSync(join(key, 'archive-store'))).toBe(true);
  });

  it.each(['1.0.0', VERSION, 'after the selected bundle'])('completes after an interruption at %s', async point => {
    installBundle();
    makeProject('one');
    availableBundle(VERSION);
    const rm = fs.rm.bind(fs);
    const readdir = fs.readdir.bind(fs);
    const interrupted = vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (target === join(archiveDir, point)) throw new Error('Stopped during archive removal');
      return rm(target, options);
    });
    const listing = vi.spyOn(fs, 'readdir').mockImplementation(async (target, options) => {
      if (point === 'after the selected bundle' && target === archiveDir && !existsSync(bundleDir())) {
        throw new Error('Stopped after archive removal');
      }
      return readdir(target, options);
    });
    expect(await run()).toBe('failed');
    expect(existsSync(devflowScriptsDir)).toBe(true);
    expect(existsSync(bundleDir())).toBe(point !== 'after the selected bundle');
    if (point === VERSION) expect(existsSync(join(archiveDir, '1.0.0'))).toBe(false);
    interrupted.mockRestore();
    listing.mockRestore();
    expect(await run()).toBe('complete');
    expect(existsSync(devflowScriptsDir)).toBe(false);
  });

  it.each(['missing', 'damaged'])('repairs a %s selected bundle from the same package version', async condition => {
    installBundle();
    makeProject('one');
    availableBundle(VERSION);
    if (condition === 'missing') rmSync(bundleDir(), { recursive: true });
    else rmSync(selectedBin());
    expect(await run()).toBe('complete');
    expect(calls()).toEqual([['one', 'uninstall']]);
    expect(existsSync(bundleDir())).toBe(false);
  });

  it.each(['before consent removal', 'before selected bundle removal', 'during other file removal'])('completes after a stop %s', async point => {
    installBundle();
    const key = makeProject('one');
    rmSync(join(key, 'archive-store'), { recursive: true });
    const unlink = fs.unlink.bind(fs);
    const rm = fs.rm.bind(fs);
    const stop = new Error('Uninstall stopped at a file boundary');
    const unlinkFault = vi.spyOn(fs, 'unlink').mockImplementation(async target => {
      if (target === consentPath() && point === 'before consent removal') throw stop;
      await unlink(target);
    });
    const rmFault = vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (target === bundleDir() && point === 'before selected bundle removal') throw stop;
      if (target === devflowScriptsDir && point === 'during other file removal') throw stop;
      await rm(target, options);
    });
    expect(await run()).toBe(point === 'during other file removal' ? 'complete' : 'failed');
    expect(existsSync(consentPath())).toBe(point === 'before consent removal');
    expect(existsSync(bundleDir())).toBe(point !== 'during other file removal');
    expect(existsSync(devflowScriptsDir)).toBe(true);
    unlinkFault.mockRestore();
    rmFault.mockRestore();
    expect(await run()).toBe('complete');
    expect(existsSync(devflowScriptsDir)).toBe(false);
  });

  it('uses a compatible packaged version for full uninstall and removes it before the saved copy', async () => {
    installBundle();
    const key = makeProject('one');
    availableBundle('0.4.0');
    rmSync(selectedBin());
    const remove = fs.rm.bind(fs);
    const removed: string[] = [];
    vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (target === bundleDir() || target === join(archiveDir, '0.4.0')) removed.push(target);
      return remove(target, options);
    });

    expect(await run()).toBe('complete');

    expect(calls()).toEqual([['one', 'uninstall']]);
    expect(JSON.parse(readFileSync(consentPath(), 'utf8'))).toMatchObject({ bundle: VERSION, projects: { [key]: { state: 'off' } } });
    expect(removed).toEqual([join(archiveDir, '0.4.0'), bundleDir()]);
  });

  it('saves off and keeps the files for a retry when no cleanup package is available', async () => {
    installBundle();
    const key = makeProject('one');
    rmSync(selectedBin());
    const statesAtResolution: unknown[] = [];
    vi.spyOn(bundleSource, 'resolveArchivePackage').mockImplementation(async () => {
      statesAtResolution.push(readEntry(key).state);
      return { ok: false, error: 'ARCHIVE_PACKAGE_UNAVAILABLE' };
    });

    expect(await run()).toBe('failed');

    expect(statesAtResolution).toEqual(['off']);
    neverRun();
    expect(readEntry(key).state).toBe('off');
    expect(output.join('')).toContain('ARCHIVE_CONSENT_FILE=');
    expectInstallKept();
    availableBundle('0.4.0');
    expect(await run()).toBe('complete');
  });

  it('gives a complete manual recovery when the installed package has a different version', async () => {
    installBundle();
    const key = makeProject('one');
    availableBundle('1.0.0');
    rmSync(selectedBin());
    expect(await run()).toBe('failed');
    neverRun();
    expect(readEntry(key).state).toBe('off');
    const steps = output.join('');
    expect(steps).toMatch(/MISSING_BIN/);
    expect(steps).toContain(join(home, 'one'));
    const quoted = `'${consentPath().replaceAll("'", "'\\''")}'`;
    expect(steps).toContain(`ARCHIVE_CONSENT_FILE=${quoted} npx @dean0x/archive@${VERSION} uninstall\nDo not run \`archive init --stand-alone\`.`);
    expect(steps).toContain('That command stores all sessions of this project, also earlier sessions.');
    expect(steps).toMatch(/1\.0\.0/);
    expect(steps).toContain(consentPath());
    expect(steps).toMatch(/run (?:devflow )?uninstall again/i);
    expectInstallKept();
    // After manual project cleanup, the consent file is the only input that needs removal.
    rmSync(consentPath());
    expect(await run()).toBe('complete');
    expect(existsSync(join(key, 'archive-store'))).toBe(true);
  });

  it('previews and removes only regular files that match the consent writer name', async () => {
    installBundle();
    const temp = () => `consent.json.${randomUUID()}.tmp`;
    const regular = temp(), linked = temp(), folder = temp();
    const others = ['consent.json.not-an-id.tmp', `${temp()}\n`];
    const at = (name: string) => join(archiveDir, name);
    for (const name of [regular, ...others]) writeFileSync(at(name), 'keep private');
    symlinkSync(at(others[0]!), at(linked));
    mkdirSync(at(folder));
    await runDryRunPhase({ scopesToUninstall: ['user'], isSelectiveUninstall: false, selectedPlugins: [] });
    const preview = output.join('');
    expect(preview).toContain(at(regular));
    for (const name of [...others, linked, folder]) expect(preview).not.toContain(at(name).trimEnd());
    const unlink = fs.unlink.bind(fs);
    vi.spyOn(fs, 'unlink').mockImplementation(async path => {
      if (path === at(regular)) expect(existsSync(join(archiveDir, 'consent.lock'))).toBe(true);
      await unlink(path);
    });
    expect(await run()).toBe('complete');
    expect(existsSync(at(regular))).toBe(false);
    for (const name of [...others, linked, folder]) expect(existsSync(at(name))).toBe(true);
  });

  it('records off, defers a live setup, and removes its stale marker on retry', async () => {
    installBundle();
    const key = makeProject('one');
    const marker = join(archiveDir, `setup.${process.pid}.${randomUUID()}`);
    writeFileSync(marker, '', { mode: 0o600 });
    expect(await runDryRunPhase({ scopesToUninstall: ['user'], isSelectiveUninstall: false, selectedPlugins: [] })).toBe(false);
    expect(readEntry(key).state).toBe('on');
    expect(output.join('')).not.toContain(bundleDir());
    expect(await run()).toBe('failed');
    expect(readEntry(key).state).toBe('off');
    neverRun();
    expectInstallKept();
    expect(existsSync(join(key, 'devflow-archive-code'))).toBe(true);
    expect(output.join('')).toMatch(/archive setup is running.*uninstall again/i);
    utimesSync(marker, new Date(0), new Date(0));
    expect(await run()).toBe('complete');
    expect(existsSync(marker)).toBe(false);
  });

  it('records off but removes no files when the setup marker scan fails', async () => {
    installBundle();
    const key = makeProject('one');
    const setup = loadArchiveSetup();
    if (!setup.ok) throw new Error('Could not load archive setup');
    vi.spyOn(setup.value, 'listArchiveSetupMarkers').mockReturnValue({ ok: false, error: 'SETUP_MARKERS_UNAVAILABLE' });
    expect(await run()).toBe('failed');
    expect(readEntry(key).state).toBe('off');
    neverRun();
    expectInstallKept();
    expect(existsSync(join(key, 'devflow-archive-code'))).toBe(true);
    expect(output.join('')).toContain('SETUP_MARKERS_UNAVAILABLE');
  });

  it.each(['machine-yes', 'project-yes'] as const)('keeps new consent after %s during cleanup', async grant => {
    installBundle();
    const key = makeProject('one');
    rmSync(join(key, 'archive-store'), { recursive: true });
    writeFileSync(join(key, grant), '');
    expect(await run()).toBe('failed');
    expect(output.join('')).toMatch(/Archive consent changed/);
    expectInstallKept();
    const saved = JSON.parse(readFileSync(consentPath(), 'utf8'));
    expect(grant === 'machine-yes' ? saved.all : saved.projects[key].state === 'on').toBe(true);
  });

  it.each(['devflow', 'scripts'] as const)('refuses a linked %s folder before project cleanup', async folder => {
    installBundle();
    makeProject('one');
    const linked = folder === 'devflow' ? devflowDir : devflowScriptsDir;
    const target = join(home, 'moved');
    renameSync(linked, target);
    symlinkSync(target, linked);
    expect(await run()).toBe('failed');
    expect(output.join('')).toMatch(/symbolic link/);
    expect(output.join('')).toContain(linked);
    expect(output.join('')).not.toMatch(/delete .*consent\.json/i);
    expectInstallKept();
    neverRun();
  });

  it.each(['artifacts', 'consent'] as const)('refuses a new link before removing %s', async stage => {
    installBundle();
    const key = makeProject('one');
    rmSync(join(key, 'archive-store'), { recursive: true });
    rmSync(join(archiveDir, '.stage-leftover'), { recursive: true });
    if (stage === 'consent') rmSync(join(archiveDir, '1.0.0'), { recursive: true });
    const rm = fs.rm.bind(fs);
    let moved: string | undefined;
    let first: string | undefined;
    vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      await rm(target, options);
      if (moved === undefined && typeof target === 'string' && [join(archiveDir, '1.0.0'), join(archiveDir, 'compile-cache')].includes(target)) {
        first = target;
        moved = replaceArchiveWithLink();
      }
    });
    expect(await run()).toBe('failed');
    expect(moved).toBeDefined();
    const survivor = first === join(archiveDir, '1.0.0') ? 'compile-cache' : '1.0.0';
    if (stage === 'artifacts') expect(existsSync(join(archiveDir, survivor))).toBe(true);
    expectInstallKept();
  });

  it('records off first, lists stores that stay and prints the manual MCP command', async () => {
    installBundle();
    const first = makeProject('one');
    const second = makeProject('two', 'no');
    writeFileSync(join(second, 'devflow-archive-cleanup'), 'pending\n');
    mkdirSync(join(archiveDir, 'consent.lock'));
    utimesSync(join(archiveDir, 'consent.lock'), new Date(0), new Date(0));
    const confirm = vi.fn<ConfirmPrompt>().mockImplementation(async () => {
      const before = output.join('');
      expect(before).toContain(`${join(first, 'archive-store')}, ${STORE_SIZE} bytes`);
      expect(before).toContain(`${join(second, 'archive-store')}, ${STORE_SIZE} bytes`);
      expect(before).toMatch(/all worktrees of each clone share/i);
      return false;
    });
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ initialValue: false, message: expect.stringMatching(/archive store/i) }));
    expect(calls()).toEqual([['one', 'uninstall'], ['two', 'uninstall']]);
    const text = output.join('');
    for (const key of [first, second]) {
      expect(text).toContain(`The store stays: ${join(key, 'archive-store')}, ${STORE_SIZE} bytes. Deletion of the clone deletes it too. To delete it later, delete this folder.`);
      expect(existsSync(join(key, 'archive-store'))).toBe(true);
      expect(existsSync(join(key, 'devflow-archive-code'))).toBe(false);
    }
    expect(existsSync(join(second, 'devflow-archive-cleanup'))).toBe(false);
    expect(text).not.toContain('devflow archive --purge');
    expect(text).toContain('claude mcp remove archive -s local');
    expect(existsSync(consentPath())).toBe(true);
    for (const name of [VERSION, '1.0.0', 'compile-cache', '.stage-leftover', 'consent.lock']) {
      expect(existsSync(join(archiveDir, name)), name).toBe(false);
    }
    expect(existsSync(devflowScriptsDir)).toBe(false);
    installScripts();
    installBundle();
    const choice = consent.value.readConsent(devflowDir);
    expect(choice).toMatchObject({ ok: true, value: { consent: { projects: { [second]: { state: 'no' } } } } });
  });

  it('keeps consent for a project set to no even without a store', async () => {
    installBundle();
    const key = makeProject('one', 'no');
    rmSync(join(key, 'archive-store'), { recursive: true });
    expect(await run()).toBe('complete');
    expect(existsSync(consentPath())).toBe(true);
    expect(readEntry(key).state).toBe('no');
  });

  it('completes after a separate purge left no store or hooks', async () => {
    installBundle();
    const key = makeProject('one');
    expect(consent.value.projectOff(devflowDir, key).ok).toBe(true);
    rmSync(join(key, 'archive-store'), { recursive: true });
    expect(await run()).toBe('complete');
    expect(output.join('')).toContain('No store was found. No owned hook entries were found.');
    expect(existsSync(devflowScriptsDir)).toBe(false);
  });

  it('does not count, name or purge a foreign .archive folder', async () => {
    installBundle();
    const key = makeProject('one');
    rmSync(join(key, 'archive-store'), { recursive: true });
    const foreign = join(home, 'one', '.archive');
    mkdirSync(foreign);
    writeFileSync(join(foreign, 'notes.md'), 'Keep these notes.');
    const preview = (await enumerateDryRunExtras(claudeDir, devflowDir)).join('\n');
    expect(preview).not.toContain(foreign);
    const confirm = vi.fn<ConfirmPrompt>().mockResolvedValue(true);
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(confirm).not.toHaveBeenCalled();
    expect(output.join('')).not.toContain(foreign);
    expect(calls()).toEqual([['one', 'uninstall']]);
    expect(readFileSync(join(foreign, 'notes.md'), 'utf8')).toBe('Keep these notes.');
    expect(existsSync(consentPath())).toBe(false);
  });

  it('keeps consent for a retained store even without a project set to no', async () => {
    installBundle();
    const key = makeProject('one');
    expect(await run()).toBe('complete');
    expect(existsSync(join(key, 'archive-store'))).toBe(true);
    expect(existsSync(consentPath())).toBe(true);
    expect(readEntry(key).state).toBe('off');
  });

  it('keeps both bundles if the selection changes during cleanup', async () => {
    installBundle();
    const key = makeProject('one');
    writeFileSync(join(key, 'switch-bundle'), '');
    expect(await run()).toBe('failed');
    expect(calls()).toEqual([['one', 'uninstall']]);
    expect(output.join('')).toContain('Archive consent changed');
    expect(existsSync(join(archiveDir, '1.0.0'))).toBe(true);
    expectInstallKept();
  });

  it('continues cleanup after a failure and retains the scripts, bundle and consent', async () => {
    installBundle();
    const first = makeProject('one');
    const second = makeProject('two');
    writeFileSync(join(first, 'fail-cleanup'), '');
    expect(await run()).toBe('failed');
    expect(calls()).toEqual([['one', 'uninstall'], ['two', 'uninstall']]);
    expect(output.join('')).toContain(join(home, 'one'));
    const choice = consent.value.readConsent(devflowDir);
    expect(choice).toMatchObject({ ok: true, value: { consent: { all: false, projects: { [first]: { state: 'off' }, [second]: { state: 'off' } } } } });
    expect(existsSync(join(devflowScriptsDir, 'archive.mjs'))).toBe(true);
    expect(existsSync(join(archiveDir, VERSION))).toBe(true);
  });

  function expectRecoveryForGoneProject(text: string): void {
    expect(text).toContain(join(home, 'one'));
    expect(text).toContain(`npx @dean0x/archive@${VERSION} uninstall`);
    expect(text).toContain('claude mcp get archive');
    expect(text).toContain('claude mcp remove archive -s local');
  }

  it.each(['on', 'no'] as const)('completes when the only project folder is gone and keeps its entry (%s)', async state => {
    installBundle();
    const key = makeProject('one', state);
    const before = readEntry(key);
    rmSync(join(home, 'one'), { recursive: true });
    const preview = (await enumerateDryRunExtras(claudeDir, devflowDir)).join('\n');
    expectRecoveryForGoneProject(preview);
    expect(preview).not.toContain('cleanup cannot complete');
    expect(await run()).toBe('complete');
    expect(existsSync(join(home, 'archive-calls'))).toBe(false);
    expectRecoveryForGoneProject(output.join(''));
    expect(readEntry(key)).toEqual({ ...before, state: state === 'on' ? 'off' : 'no' });
    expect(existsSync(join(archiveDir, VERSION))).toBe(false);
    expect(existsSync(devflowScriptsDir)).toBe(false);
  });

  it('cleans up the other project when one project folder is gone', async () => {
    installBundle();
    const gone = makeProject('one');
    const other = makeProject('two');
    rmSync(join(home, 'one'), { recursive: true });
    rmSync(join(other, 'archive-store'), { recursive: true });
    expect(await run()).toBe('complete');
    expect(calls()).toEqual([['two', 'uninstall']]);
    expectRecoveryForGoneProject(output.join(''));
    expect(existsSync(join(other, 'devflow-archive-code'))).toBe(false);
    expect(readEntry(gone)).toMatchObject({ state: 'off' });
  });

  it.skipIf(process.getuid?.() === 0)('stops when a project folder gives no access', async () => {
    installBundle();
    makeProject('one');
    makeProject('two');
    chmodSync(join(home, 'one'), 0o000);
    try {
      expect(await run()).toBe('failed');
    } finally {
      chmodSync(join(home, 'one'), 0o700);
    }
    expect(calls()).toEqual([['two', 'uninstall']]);
    expect(output.join('')).toContain(`could not check the project at ${join(home, 'one')}`);
    expectInstallKept();
  });

  it('stops when the project folder exists without its Git folder', async () => {
    installBundle();
    const key = makeProject('one');
    rmSync(key, { recursive: true });
    expect(await run()).toBe('failed');
    expect(output.join('')).toContain(`could not find the project at ${join(home, 'one')}`);
    expectInstallKept();
  });

  it('purges only after a separate yes and removes the empty archive folder', async () => {
    installBundle();
    const key = makeProject('one');
    const confirm = vi.fn<ConfirmPrompt>().mockResolvedValue(true);
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(calls()).toEqual([['one', 'uninstall', '--purge']]);
    expect(existsSync(join(key, 'archive-store'))).toBe(false);
    expect(existsSync(archiveDir)).toBe(false);
  });

  it('keeps a replacement store after a yes for the first store', async () => {
    installBundle();
    const key = makeProject('one');
    const store = join(key, 'archive-store');
    const next = join(key, 'next-store');
    cpSync(store, next, { recursive: true });
    writeFileSync(join(next, 'data'), 'replacement data');
    const files = ['project.json', 'data'];
    const before = files.map(file => readFileSync(join(next, file)));
    const confirm = vi.fn<ConfirmPrompt>().mockImplementation(async () => {
      renameSync(store, join(key, 'first-store'));
      renameSync(next, store);
      return true;
    });

    expect(await run({ isTTY: true, confirm })).toBe('failed');

    expect(confirm).toHaveBeenCalledOnce();
    expect(files.map(file => readFileSync(join(store, file)))).toEqual(before);
    neverRun();
    expect(output.join('')).toContain('Leave all stores in place.');
    expect(output.join('')).not.toMatch(/by hand|After manual project cleanup|delete .*consent/i);
  });

  it.each(['an empty answer', 'a cancel'])('deletes no store after %s', async answer => {
    installBundle();
    const key = makeProject('one');
    // The prompt gives its initial value when the user only presses Enter.
    const confirm = vi.fn<ConfirmPrompt>().mockImplementation(async question =>
      answer === 'a cancel' ? Symbol('cancel') : question.initialValue ?? true);
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(confirm).toHaveBeenCalled();
    expect(calls()).toEqual([['one', 'uninstall']]);
    expect(existsSync(join(key, 'archive-store', 'data'))).toBe(true);
  });

  it.each([{ isTTY: false }, { isTTY: true, keepDocs: true }])('does not purge when questions are skipped (%o)', async opts => {
    installBundle();
    const key = makeProject('one');
    const confirm = vi.fn<ConfirmPrompt>().mockResolvedValue(true);
    expect(await run({ ...opts, confirm })).toBe('complete');
    expect(confirm).not.toHaveBeenCalled();
    expect(existsSync(join(key, 'archive-store'))).toBe(true);
  });

  it.each(['busy', 'stale'])('previews an archive with no consent and a %s lock', async state => {
    const lock = join(archiveDir, 'consent.lock');
    mkdirSync(archiveDir, { mode: 0o700 });
    mkdirSync(lock);
    if (state === 'stale') utimesSync(lock, 0, 0);
    const before = await fs.lstat(lock);
    const busy = state === 'busy';
    const plan = await enumerateDryRunExtras(claudeDir, devflowDir);
    expect(plan.includes(devflowScriptsDir)).toBe(!busy);
    if (busy) expect(output.join('')).toContain('LOCK_BUSY');
    expect((await fs.lstat(lock)).mtimeMs).toBe(before.mtimeMs);
    expect(await fs.readdir(archiveDir)).toEqual(['consent.lock']);
    expect(existsSync(devflowScriptsDir)).toBe(true);
    expect(await run()).toBe(busy ? 'failed' : 'complete');
    expect(existsSync(devflowScriptsDir)).toBe(busy);
  });

  it('previews bundle removal and retained stores without running the module', async () => {
    installBundle();
    const key = makeProject('one');
    const before = readFileSync(consentPath());
    const plan = (await enumerateDryRunExtras(claudeDir, devflowDir)).join('\n');
    expect(plan).toContain(join(archiveDir, VERSION));
    expect(plan).toContain(join(archiveDir, 'compile-cache'));
    expect(plan).toContain(join(key, 'devflow-archive-code'));
    expect(plan).toContain(`The store stays: ${join(key, 'archive-store')}, ${STORE_SIZE} bytes.`);
    const storeLine = async (keepDocs: boolean) => {
      output.length = 0;
      expect(await runDryRunPhase({ scopesToUninstall: ['user'], isSelectiveUninstall: false, selectedPlugins: [], keepDocs })).toBe(true);
      return output.join('').split('\n').filter(line => line.includes(join(key, 'archive-store'))).join();
    };
    expect(await storeLine(false)).toContain(`${STORE_SIZE} bytes (if confirmed)`);
    expect(await storeLine(true)).toContain('The store stays:');
    expect(existsSync(join(home, 'archive-calls'))).toBe(false);
    expect(readFileSync(consentPath()).equals(before)).toBe(true);
  });

  it('does not follow linked artifact paths during a confirmed full wipe', async () => {
    installBundle();
    const key = makeProject('one');
    const target = join(home, 'outside');
    mkdirSync(target);
    writeFileSync(join(target, 'keep'), 'outside');
    rmSync(join(archiveDir, 'compile-cache'), { recursive: true });
    symlinkSync(target, join(archiveDir, 'compile-cache'));
    rmSync(join(key, 'devflow-archive-code'));
    symlinkSync(join(target, 'keep'), join(key, 'devflow-archive-code'));
    writeFileSync(join(devflowDir, 'preference-profile.md'), 'ask about full wipe');
    const confirm = vi.fn<ConfirmPrompt>().mockImplementation(async ({ message }) => message.startsWith('Remove entire'));
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(readFileSync(join(target, 'keep'), 'utf8')).toBe('outside');
    expect(existsSync(join(key, 'devflow-archive-code'))).toBe(true);
    expect(existsSync(consentPath())).toBe(true);
  });

  it('adds no question or output when the archive has never been on', async () => {
    const confirm = vi.fn<ConfirmPrompt>().mockResolvedValue(true);
    expect(await run({ isTTY: true, confirm })).toBe('complete');
    expect(confirm).not.toHaveBeenCalled();
    expect(output.join('')).not.toMatch(/archive/i);
  });

  it('previews no archive line for a linked devflow folder when the archive has never been on', async () => {
    const target = join(home, 'dotfiles');
    renameSync(devflowDir, target);
    symlinkSync(target, devflowDir);
    expect((await enumerateDryRunExtras(claudeDir, devflowDir)).join('\n')).not.toMatch(/archive cleanup/i);
  });

  it('says how to go on when the consent file is invalid', async () => {
    installBundle();
    writeFileSync(consentPath(), '{}');
    expect(await run()).toBe('failed');
    expect(output.join('')).toContain(`Delete ${consentPath()}.`);
    expect(existsSync(devflowScriptsDir)).toBe(true);
    rmSync(consentPath());
    expect(await run()).toBe('complete');
  });
});
