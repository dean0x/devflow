import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import { loadArchiveSetup } from '../../src/core/archive-setup.js';
import { scriptsDir } from '../../src/core/assets.js';
import { sandboxEnv } from '../helpers.js';

const TIMEOUT = 60_000;
const VERSION = '1.2.3';

const fakeArchive = `
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
const dir = process.cwd() + '/.git/';
const file = name => dir + name;
const read = name => existsSync(file(name)) ? readFileSync(file(name), 'utf8').trim() : '';
const write = (name, data = '') => writeFileSync(file(name), data);
const command = process.argv[2];
write('calls', command + '\\n');
function fail(code) { console.error(code + ': Test diagnostic.'); process.exitCode = 1; }
if (command === 'doctor') {
  if (read('doctor-code')) fail(read('doctor-code'));
  else if (!existsSync(file('store'))) fail('NOT_ACTIVE');
  else {
    const curator = read('curator-code') || 'ok';
    const report = { nested: { closing: '}', text: 'HOOK_MISSING' }, setup: existsSync(file('module-hooks')) ? read('setup-code') || curator : 'HOOK_MISSING' };
    console.log('archive: ' + JSON.stringify(report, null, 2));
    console.log('curation: ' + JSON.stringify({ curator }, null, 2));
    console.log('Store note: This text does not report status.');
  }
} else if (command === 'init') {
  if (process.argv.slice(3).join(' ') !== '--curator-model claude-haiku-5-5') fail('BAD_INPUT');
  else if (read('init-code')) fail(read('init-code'));
  else if (existsSync(file('hold'))) {
    try { writeFileSync(file('entered'), '', { flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; fail('LOCK_BUSY'); }
    if (!process.exitCode) {
      for (let count = 0; count < 500 && !existsSync(file('release')); count++) await setTimeout(20);
      if (!existsSync(file('release'))) fail('IO_ERROR');
    }
  }
  if (!process.exitCode) {
    const already = existsSync(file('store')) && existsSync(file('module-hooks'));
    write('store');
    write('module-hooks');
    console.log(already ? 'already initialized' : 'initialized');
  }
} else if (command === 'uninstall') {
  const hadHooks = existsSync(file('module-hooks'));
  if (hadHooks) unlinkSync(file('module-hooks'));
  if (existsSync(file('store'))) console.log('uninstalled');
  else if (hadHooks) console.log('No store was found. The hook entries are removed.');
  else console.log('No store was found. No owned hook entries were found.');
}
`;

const loaded = loadArchiveConsent();
if (!loaded.ok) throw new Error('Cannot load archive consent');
const consent = loaded.value;
let scratch: string;
let home: string;
let devflow: string;
let repo: string;
let key: string;
let helper: string;

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd, env: sandboxEnv(home), encoding: 'utf8', timeout: TIMEOUT, killSignal: 'SIGKILL',
  });
  expect(result.status, result.stderr).toBe(0);
}

function start(cwd = repo, common = key, preload?: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const nodeArgs = preload ? ['--require', preload] : [];
  const child = spawn(process.execPath, [...nodeArgs, helper, devflow, cwd, common], {
    cwd: home, env: sandboxEnv(home), stdio: ['ignore', 'pipe', 'pipe'], timeout: TIMEOUT, killSignal: 'SIGKILL',
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (data: string) => { stdout += data; });
  child.stderr.setEncoding('utf8').on('data', (data: string) => { stderr += data; });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function windowsFileRules(extra = ''): string {
  const preload = join(dirname(helper), 'windows-file-rules.cjs');
  writeFileSync(preload, `
const runtime = require('./lib/archive-runtime.cjs');
for (const name of ['watchPaths', 'whileBusy']) {
  const run = runtime[name];
  runtime[name] = (...args) => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try { return run(...args); }
    finally { Object.defineProperty(process, 'platform', { value: platform }); }
  };
}
${extra}`);
  return preload;
}

function ready(name: string): boolean { return existsSync(join(key, name)); }
function put(name: string, value = ''): void { writeFileSync(join(key, name), value); }
function get(name: string): string { return readFileSync(join(key, name), 'utf8').trim(); }
function latestConsent() {
  const result = consent.readConsent(devflow);
  if (!result.ok || result.value.kind !== 'valid') throw new Error('Cannot read archive consent');
  return result.value.consent;
}
function commitPolicy(curation: boolean): void {
  mkdirSync(join(repo, '.devflow'), { recursive: true });
  writeFileSync(join(repo, '.devflow/project.json'), JSON.stringify({ features: { curation } }));
  git(repo, 'add', '-f', '.devflow/project.json');
  git(repo, 'commit', '-qm', 'Set project policy');
}

const CODE = 'devflow-archive-code';
const SILENT = { status: 0, stdout: '', stderr: '' };
beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'archive-start-')));
  home = join(scratch, 'home');
  devflow = join(home, '.devflow');
  repo = join(scratch, "project's checkout");
  key = join(repo, '.git');
  helper = join(devflow, 'scripts', 'archive-start.cjs');
  mkdirSync(repo);
  cpSync(scriptsDir(), dirname(helper), { recursive: true });
  git(repo, 'init', '-q');
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Initial commit', '--allow-empty');
  const bundle = join(devflow, 'archive', VERSION);
  mkdirSync(bundle, { recursive: true, mode: 0o700 });
  writeFileSync(join(bundle, 'package.json'), '{"type":"module"}');
  writeFileSync(join(bundle, 'bin.js'), fakeArchive);
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const supported = process.platform === 'darwin' || process.platform === 'linux';
describe.skipIf(!supported)('archive start', { timeout: TIMEOUT }, () => {
  it('does not set up a repository at HOME', async () => {
    const homeKey = join(home, '.git');
    git(home, 'init', '-q');
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);

    expect(await start(home, homeKey)).toEqual(SILENT);
    expect(latestConsent().projects).toEqual({});
    expect(existsSync(join(homeKey, 'calls'))).toBe(false);
  });

  it('does not set up a checkout with a different Git worktree root', async () => {
    git(repo, 'config', 'core.worktree', scratch);
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);

    expect(await start()).toEqual(SILENT);
    expect(latestConsent().projects).toEqual({});
    expect(ready('calls')).toBe(false);
  });

  it('sets up the main checkout from a linked checkout and keeps the first consent', async () => {
    const linked = join(scratch, 'linked');
    git(repo, 'worktree', 'add', '-qb', 'linked', linked);
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    expect(await start(linked)).toEqual(SILENT);
    expect(ready('module-hooks')).toBe(true);
    const entry = latestConsent().projects[key];
    expect(entry?.state).toBe('on');
    expect(await start(linked)).toEqual(SILENT);
    expect(get('calls')).toBe('doctor');
    expect(latestConsent().projects[key]).toEqual(entry);
    expect(ready(CODE)).toBe(false);
  });

  it('leaves an existing code unchanged while another start owns setup', async () => {
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    put('hold');
    put(CODE, 'IO_ERROR\n');
    const first = start();
    try {
      await vi.waitFor(() => expect(ready('entered')).toBe(true), { timeout: 15_000 });
      expect(await start()).toEqual(SILENT);
      expect(get(CODE)).toBe('IO_ERROR');
      expect(ready('module-hooks')).toBe(false);
    } finally {
      put('release');
      expect(await first).toEqual(SILENT);
    }
    expect(ready('module-hooks')).toBe(true);
    expect(ready(CODE)).toBe(false);
  });

  it('keeps the prior notice and the replacement file when a notice update is busy', async () => {
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    put(CODE, 'IO_ERROR\n');
    put('doctor-code', 'GIT_FAILED');
    put('replacement', 'Keep this file');
    const preload = windowsFileRules(`
const fs = require('node:fs');
const path = require('node:path');
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (path.basename(to) !== '${CODE}') return rename(from, to);
  rename(path.join(path.dirname(to), 'replacement'), from);
  throw Object.assign(new Error('File is busy'), { code: 'EBUSY' });
};`);

    expect(await start(repo, key, preload)).toEqual(SILENT);
    expect(get(CODE)).toBe('IO_ERROR');
    const files = readdirSync(key).filter(name => name.startsWith(`${CODE}.`));
    expect(files).toHaveLength(1);
    expect(get(files.join(''))).toBe('Keep this file');
  });

  it('records a setup or curator code until setup and the curator work', async () => {
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    put('init-code', 'SETTINGS_UNPARSABLE');
    expect(await start()).toEqual(SILENT);
    expect(get(CODE)).toBe('SETTINGS_UNPARSABLE');
    expect(statSync(join(key, CODE)).mode & 0o777).toBe(0o600);
    put('init-code');
    put('curator-code', 'IO_ERROR');
    expect(await start()).toEqual(SILENT);
    expect(get(CODE)).toBe('IO_ERROR');
    expect(get('calls')).toBe('doctor');
    put('curator-code');
    expect(await start()).toEqual(SILENT);
    expect(ready(CODE)).toBe(false);
    for (const missing of ['module-hooks', 'store']) {
      rmSync(join(key, missing));
      expect(await start()).toEqual(SILENT);
      expect(ready(missing)).toBe(true);
    }
  });

  it.each([
    ['ok', undefined], ['SETTINGS_UNPARSABLE', 'SETTINGS_UNPARSABLE'],
  ])('keeps the setup result %s when lessons are off', async (setupCode, notice) => {
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    put('store');
    put('module-hooks');
    put('setup-code', setupCode);
    put('curator-code', 'NOT_ON_WINDOWS');
    put(CODE, 'IO_ERROR\n');

    expect(await start()).toEqual(SILENT);
    expect(ready(CODE) ? get(CODE) : undefined).toBe(notice);
  });

  it('reports transient Git failure without changing consent or calling init', async () => {
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    const original = latestConsent();
    put('doctor-code', 'GIT_FAILED');
    expect(await start()).toEqual(SILENT);
    expect(ready('module-hooks')).toBe(false);
    expect(get(CODE)).toBe('GIT_FAILED');
    expect(latestConsent()).toEqual(original);
    put('doctor-code');
    expect(await start()).toEqual(SILENT);
    expect(ready('module-hooks')).toBe(true);
    expect(ready(CODE)).toBe(false);
  });

  it('does not add a first project entry when doctor reports Git failure', async () => {
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    put('doctor-code', 'GIT_FAILED');
    expect(await start()).toEqual(SILENT);
    expect(get(CODE)).toBe('GIT_FAILED');
    expect(latestConsent().projects).toEqual({});
    expect(ready('module-hooks')).toBe(false);
  });

  it('runs the setup when doctor fails, and shows a code that stays', async () => {
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    put('doctor-code', 'IO_ERROR');
    expect(await start()).toEqual(SILENT);
    expect(ready('module-hooks')).toBe(true);
    expect(get(CODE)).toBe('IO_ERROR');
  });

  it.each([
    { committed: true, personal: false },
    { committed: false, personal: true },
    { committed: true, personal: true },
  ])('does not give consent for a true in the settings (%o)', async ({ committed, personal }) => {
    if (committed) commitPolicy(true);
    mkdirSync(join(repo, '.devflow'), { recursive: true });
    if (personal) writeFileSync(join(repo, '.devflow/config.json'), '{"features":{"curation":true}}');
    expect(await start()).toEqual(SILENT);
    expect(ready('calls')).toBe(false);
    expect(consent.readConsent(devflow)).toEqual({ ok: true, value: { kind: 'missing' } });
  });

  it('records a project no for committed false and removes existing hooks', async () => {
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    expect(await start()).toEqual(SILENT);
    expect(ready('module-hooks')).toBe(true);
    commitPolicy(false);
    expect(await start()).toEqual(SILENT);
    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(ready('module-hooks')).toBe(false);
    expect(get('calls')).toBe('uninstall');
    expect(ready(CODE)).toBe(false);
  });

  it('does not set up a new project when committed policy forbids it', async () => {
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    commitPolicy(false);
    expect(await start()).toEqual(SILENT);
    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(ready('module-hooks')).toBe(false);
  });

  it.each(['bad JSON', 'oversized blob', 'directory'])('skips setup with a committed %s policy', async damage => {
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    const policy = join(repo, '.devflow/project.json');
    mkdirSync(dirname(policy));
    if (damage === 'directory') {
      mkdirSync(policy);
      writeFileSync(join(policy, 'entry'), '{}');
    } else writeFileSync(policy, damage === 'bad JSON' ? '{"features":{"curation":false},}' : '{}'.padEnd(8 * 1024));
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, 'commit', '-qm', 'Commit damaged policy');
    expect(await start()).toEqual(SILENT);
    expect(ready(CODE) && get(CODE)).toBe('PROJECT_CONFIG_INVALID');
    expect(latestConsent().projects).toEqual({});
    expect(ready('calls')).toBe(false);
  });

  it('sets up only the project with a yes when the machine switch is off', async () => {
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    expect(await start()).toEqual(SILENT);
    expect(ready('module-hooks')).toBe(true);
    const second = join(scratch, 'second');
    mkdirSync(second);
    git(second, 'init', '-q');
    expect(await start(second, join(second, '.git'))).toEqual(SILENT);
    expect(existsSync(join(second, '.git', 'calls'))).toBe(false);
    expect(Object.keys(latestConsent().projects)).toEqual([key]);
    expect(latestConsent().all).toBe(false);
  });

  it('keeps a private setup marker until it honors project off and removes the hooks', async () => {
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    put('hold');
    const first = start();
    const dir = join(devflow, 'archive');
    const markerNames = () => readdirSync(dir).filter(name => name.startsWith('setup.'));
    try {
      await vi.waitFor(() => expect(ready('entered')).toBe(true), { timeout: 15_000 });
      const names = markerNames();
      expect(names).toHaveLength(1);
      expect(statSync(join(dir, ...names)).mode & 0o777).toBe(0o600);
      expect(consent.projectOff(devflow, key).ok).toBe(true);
      expect(markerNames()).toEqual(names);
    } finally {
      put('release');
      expect(await first).toEqual(SILENT);
    }
    expect(markerNames()).toEqual([]);
    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(ready('module-hooks')).toBe(false);
    expect(get('calls')).toBe('uninstall');
    expect(ready(CODE)).toBe(false);
  });

  it('keeps a replacement setup marker when setup finishes', async () => {
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    put('hold');
    const replacement = join(scratch, 'replacement');
    writeFileSync(replacement, 'Keep this file');
    const dir = join(devflow, 'archive');
    const run = start(repo, key, windowsFileRules());
    let marker: string;
    try {
      await vi.waitFor(() => expect(ready('entered')).toBe(true), { timeout: 15_000 });
      const names = readdirSync(dir).filter(name => name.startsWith('setup.'));
      expect(names).toHaveLength(1);
      marker = join(dir, ...names);
      renameSync(replacement, marker);
    } finally {
      put('release');
      expect(await run).toEqual(SILENT);
    }
    expect(ready('module-hooks')).toBe(true);
    expect(existsSync(marker)).toBe(true);
    expect(readFileSync(marker, 'utf8')).toBe('Keep this file');
  });

  it('lists only real setup markers and separates live processes from stale markers', () => {
    const dir = join(devflow, 'archive');
    const live = join(dir, `setup.${process.pid}.00000000-0000-4000-8000-000000000000`);
    const old = join(dir, `setup.${process.pid}.00000000-0000-4000-8000-000000000001`);
    const dead = join(dir, 'setup.2147483647.00000000-0000-4000-8000-000000000002');
    for (const file of [live, old, dead]) writeFileSync(file, '', { mode: 0o600 });
    utimesSync(old, new Date(0), new Date(0));
    symlinkSync(live, join(dir, `setup.${process.pid}.00000000-0000-4000-8000-000000000003`));
    writeFileSync(join(dir, 'setup.notes'), 'not a marker');
    const loadedSetup = loadArchiveSetup();
    const markers = loadedSetup.ok ? loadedSetup.value.listArchiveSetupMarkers?.(devflow) : undefined;
    expect(markers).toEqual({ ok: true, value: { live: [live], stale: expect.arrayContaining([old, dead]) } });
    expect(markers?.ok && markers.value.stale).toHaveLength(2);
  });

  it('does not follow a linked devflow folder or overwrite a linked code file', async () => {
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    const target = join(scratch, 'target');
    writeFileSync(target, 'LEAVE_ME');
    symlinkSync(target, join(key, CODE));
    put('init-code', 'IO_ERROR');
    expect(await start()).toEqual(SILENT);
    expect(readFileSync(target, 'utf8')).toBe('LEAVE_ME');
    expect(get(CODE)).toBe('LEAVE_ME');
    rmSync(join(key, 'calls'));
    const linkedHome = join(scratch, 'linked-home');
    mkdirSync(linkedHome);
    symlinkSync(devflow, join(linkedHome, '.devflow'));
    const run = spawnSync(process.execPath, [helper, join(linkedHome, '.devflow'), repo, key], {
      cwd: linkedHome, env: sandboxEnv(linkedHome), encoding: 'utf8', timeout: TIMEOUT, killSignal: 'SIGKILL',
    });
    expect({ status: run.status, stdout: run.stdout, stderr: run.stderr }).toEqual(SILENT);
    expect(ready('calls')).toBe(false);
  });
});
