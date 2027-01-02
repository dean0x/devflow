import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import { loadArchiveSetup } from '../../src/core/archive-setup.js';
import { scriptsDir } from '../../src/core/assets.js';
import { sandboxEnv } from '../helpers.js';

const TIMEOUT = 60_000;
const VERSION = '1.2.3';
const PROJECT_RECORD = {
  schema: 1, project_id: '00000000-0000-4000-8000-000000000001', created_at: '2026-12-01T00:00:00Z', remote: null,
};

const fakeArchive = `
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
const dir = process.cwd() + '/.git/';
const settings = process.cwd() + '/.claude/settings.json';
const file = name => dir + name;
const read = name => existsSync(file(name)) ? readFileSync(file(name), 'utf8').trim() : '';
const write = (name, data = '') => writeFileSync(file(name), data);
const command = process.argv[2];
write('calls', command + '\\n');
const choice = () => JSON.parse(readFileSync(process.env.ARCHIVE_CONSENT_FILE, 'utf8')).projects[file('').slice(0, -1)]?.state;
const standaloneRecord = ${JSON.stringify(JSON.stringify(PROJECT_RECORD))};
function fail(code) { console.error(code + ': Test diagnostic.'); process.exitCode = 1; }
if (command === 'doctor') {
  if (existsSync(file('store-at-doctor'))) {
    mkdirSync(file('archive-store'));
    write('archive-store/project.json', standaloneRecord);
  }
  if (read('doctor-code')) fail(read('doctor-code'));
  else if (!existsSync(file('store'))) fail('NOT_ACTIVE');
  else {
    const curator = read('curator-code') || 'ok';
    const report = { nested: { closing: '}', text: 'HOOK_MISSING' }, setup: existsSync(file('module-hooks')) ? curator : 'HOOK_MISSING' };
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
    if (existsSync(settings)) writeFileSync(settings, '{"hooks":{}}');
    console.log(already ? 'already initialized' : 'initialized');
  }
} else if (command === 'uninstall') {
  if (existsSync(file('expect-project-off'))) write('observed-choice', choice() ?? 'absent');
  if (process.argv.length > 3) fail('BAD_INPUT');
  if (existsSync(settings)) writeFileSync(settings, '{}');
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

function start(cwd = repo, common = key): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, [helper, devflow, cwd, common], {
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

function makeStore(managed: boolean, folder = join(key, 'archive-store')): string {
  mkdirSync(folder, { recursive: true });
  const record = join(folder, 'project.json');
  writeFileSync(record, JSON.stringify({ ...PROJECT_RECORD, ...(managed ? { managed: true } : {}) }));
  return record;
}

function makeSessionFolder(): string {
  makeStore(true);
  const folder = join(key, 'archive-store', 'archive', 'sessions', '2026', '12');
  mkdirSync(folder, { recursive: true });
  return folder;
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
  it('leaves the stand-alone archive and its hooks as they are', async () => {
    const record = makeStore(false);
    const settings = join(repo, '.claude', 'settings.json');
    mkdirSync(dirname(settings));
    writeFileSync(settings, '{"hooks":{"SessionStart":[]}}\n');
    put('module-hooks', 'stand-alone hooks');
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    const paths = [record, settings, join(devflow, 'archive', 'consent.json')];
    const before = paths.map(file => readFileSync(file));

    expect(await start()).toEqual(SILENT);

    expect(paths.map(file => readFileSync(file))).toEqual(before);
    expect(get('module-hooks')).toBe('stand-alone hooks');
    expect(ready('calls')).toBe(false);
    expect(get(CODE)).toBe('ARCHIVE_NEEDS_UPDATE');
  });

  it('keeps the stand-alone archive hooks when the project does not permit the Devflow archive', async () => {
    makeStore(false);
    put('module-hooks');
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    commitPolicy(false);

    expect(await start()).toEqual(SILENT);

    expect(ready('module-hooks')).toBe(true);
    expect(ready('calls')).toBe(false);
    expect(latestConsent().projects[key]?.state).toBe('no');
  });

  it.each(['older store', 'both stores', 'separate store folder', 'missing record'])(
    'leaves the store as it is with %s', async location => {
      const active = join(key, 'archive-store');
      if (location === 'both stores') makeStore(true);
      if (location === 'missing record') mkdirSync(active);
      else if (location === 'separate store folder') {
        const separate = join(scratch, 'separate');
        makeStore(true, separate);
        symlinkSync(separate, active);
      } else makeStore(false, join(repo, '.archive'));
      expect(consent.machineYes(devflow, VERSION).ok).toBe(true);

      expect(await start()).toEqual(SILENT);

      expect(latestConsent().projects).toEqual({});
      expect(ready('calls')).toBe(false);
      expect(get(CODE)).toBe('ARCHIVE_NEEDS_UPDATE');
    },
  );

  it.each(['external record', 'large record', 'damaged record'])('leaves the store as it is with a %s', async issue => {
    const record = makeStore(true);
    if (issue === 'external record') {
      const separate = makeStore(true, join(scratch, 'separate'));
      rmSync(record);
      symlinkSync(separate, record);
    } else writeFileSync(record, issue === 'large record' ? readFileSync(record, 'utf8').padEnd(64 * 1024 + 1) : '{');
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);

    expect(await start()).toEqual(SILENT);

    expect(latestConsent().projects).toEqual({});
    expect(ready('calls')).toBe(false);
    expect(get(CODE)).toBe('ARCHIVE_NEEDS_UPDATE');
  });

  it.each([true, false])('keeps the project choice if a stand-alone archive appears before setup (project yes: %s)', async projectYes => {
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    if (projectYes) expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    const before = latestConsent();
    put('store-at-doctor');

    expect(await start()).toEqual(SILENT);

    expect(latestConsent()).toEqual(before);
    expect(get('calls')).toBe('doctor');
    expect(ready('module-hooks')).toBe(false);
    expect(get(CODE)).toBe('ARCHIVE_NEEDS_UPDATE');
  });

  it.each([true, false])('turns the archive off and keeps the sessions (project yes: %s)', async projectYes => {
    const folder = makeSessionFolder();
    const files = [join(folder, 'other.jsonl'), join(folder, 'other.agent.json')];
    files.forEach((file, index) => writeFileSync(file, String(index)));
    const before = files.map(file => readFileSync(file));
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    if (projectYes) expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    put('module-hooks');
    put('expect-project-off');

    expect(await start()).toEqual(SILENT);

    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(get('observed-choice')).toBe('no');
    expect(get('calls')).toBe('uninstall');
    expect(ready('module-hooks')).toBe(false);
    expect(files.map(file => readFileSync(file))).toEqual(before);
    expect(get(CODE)).toBe('ARCHIVE_OTHER_SESSIONS');
    expect(await start()).toEqual(SILENT);
    expect(ready(CODE)).toBe(false);
  });

  it('keeps the hooks until it can save the project off', async () => {
    const folder = makeSessionFolder();
    writeFileSync(join(folder, 'other.jsonl'), 'Other session');
    writeFileSync(join(folder, 'other.agent.json'), '{}');
    put('module-hooks');
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    const lock = consent.acquireConsentLock(devflow);
    if (!lock.ok) throw new Error('Cannot hold archive consent');
    try {
      expect(await start()).toEqual(SILENT);
      expect(latestConsent().projects[key]?.state).toBe('on');
      expect(ready('calls')).toBe(false);
      expect(ready('module-hooks')).toBe(true);
    } finally {
      lock.value.release();
    }
    expect(await start()).toEqual(SILENT);
    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(ready('module-hooks')).toBe(false);
  });

  it('turns the project off even when the archive package is absent', async () => {
    const folder = makeSessionFolder();
    writeFileSync(join(folder, 'other.jsonl'), 'Other session');
    writeFileSync(join(folder, 'other.agent.json'), '{}');
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    rmSync(join(devflow, 'archive', VERSION, 'bin.js'));

    expect(await start()).toEqual(SILENT);

    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(get(CODE)).toBe('ARCHIVE_OTHER_SESSIONS');
    expect(ready('calls')).toBe(false);
  });

  it('accepts a store with more than 4,096 Claude Code sessions', () => {
    const folder = makeSessionFolder();
    for (let index = 0; index < 4097; index++) writeFileSync(join(folder, `${index}.jsonl`), '');
    const setup = loadArchiveSetup();
    expect(setup.ok && setup.value.checkArchiveStore({ root: repo, key })).toEqual({ kind: 'ready' });
  });

  it('checks the year, month and session within one limit', () => {
    writeFileSync(join(makeSessionFolder(), 'claude.jsonl'), '');
    const setup = loadArchiveSetup();
    if (!setup.ok) throw new Error('Cannot load archive setup');
    const project = { root: repo, key };
    expect(setup.value.checkArchiveStore(project, 3)).toEqual({ kind: 'ready' });
    for (const limit of [2, -1, 100_001, NaN]) {
      expect(setup.value.checkArchiveStore(project, limit)).toEqual({ kind: 'store-unavailable', code: 'ARCHIVE_NEEDS_UPDATE' });
    }
  });

  it.each(['separate folder', 'unavailable folder'])(
    'leaves the sessions as they are with a store that has a %s', async issue => {
      const folder = makeSessionFolder();
      if (issue === 'separate folder') {
        rmdirSync(folder);
        symlinkSync(scratch, folder);
      } else chmodSync(folder, 0o000);
      expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
      const file = join(devflow, 'archive', 'consent.json');
      const before = readFileSync(file);

      try {
        expect(await start()).toEqual(SILENT);
      } finally {
        if (issue === 'unavailable folder') chmodSync(folder, 0o700);
      }

      expect(readFileSync(file)).toEqual(before);
      expect(ready('calls')).toBe(false);
      expect(get(CODE)).toBe('ARCHIVE_NEEDS_UPDATE');
    },
  );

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
