import { spawn, spawnSync } from 'node:child_process';
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import { loadArchiveSetup } from '../../src/core/archive-setup.js';
import { scriptsDir } from '../../src/core/assets.js';
import { sandboxEnv } from '../helpers.js';

const TIMEOUT = 60_000;
const VERSION = '0.2.5';
const NEW_VERSION = '0.4.0';
const UNKNOWN_VERSION = '0.3.0';
const PROJECT_RECORD = {
  schema: 1, project_id: '00000000-0000-4000-8000-000000000001', created_at: '2026-12-01T00:00:00Z', remote: null,
};

const fakeArchive = `
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
const dir = process.cwd() + '/.git/';
const settings = process.cwd() + '/.claude/settings.json';
const file = name => dir + name;
const read = name => existsSync(file(name)) ? readFileSync(file(name), 'utf8').trim() : '';
const write = (name, data = '') => writeFileSync(file(name), data);
const args = process.argv.slice(2);
const [command] = args;
const state = JSON.parse(readFileSync(process.env.ARCHIVE_CONSENT_FILE, 'utf8')).projects[dir.slice(0, -1)]?.state ?? null;
appendFileSync(file('calls'), JSON.stringify({ args, state }) + '\\n');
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
  if (args.length !== 1) fail('BAD_INPUT');
  else if (read('uninstall-code')) fail(read('uninstall-code'));
  else {
    if (existsSync(settings)) writeFileSync(settings, '{}');
    const hadHooks = existsSync(file('module-hooks'));
    if (hadHooks) unlinkSync(file('module-hooks'));
    if (existsSync(file('store'))) console.log('uninstalled');
    else if (hadHooks) console.log('No store was found. The hook entries are removed.');
    else console.log('No store was found. No owned hook entries were found.');
  }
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
  const preload = join(scratch, 'start-preload.cjs');
  const before = existsSync(preload) ? ['--require', preload] : [];
  const child = spawn(process.execPath, [...before, helper, devflow, cwd, common], {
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
function calls(): unknown[] { return ready('calls') ? get('calls').split('\n').map(line => JSON.parse(line)) : []; }
function preload(source: string): void { writeFileSync(join(scratch, 'start-preload.cjs'), `const fs = require('node:fs');\n${source}`); }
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
  for (const version of [VERSION, NEW_VERSION, UNKNOWN_VERSION]) {
    const bundle = join(devflow, 'archive', version);
    mkdirSync(bundle, { recursive: true, mode: 0o700 });
    writeFileSync(join(bundle, 'package.json'), '{"type":"module"}');
    writeFileSync(join(bundle, 'bin.js'), fakeArchive);
  }
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const supported = process.platform === 'darwin' || process.platform === 'linux';
describe.skipIf(!supported)('archive start', { timeout: TIMEOUT }, () => {
  it.each([VERSION, NEW_VERSION])('leaves the stand-alone archive and its hooks as they are with %s', async version => {
    const record = makeStore(false);
    const settings = join(repo, '.claude', 'settings.json');
    mkdirSync(dirname(settings));
    writeFileSync(settings, '{"hooks":{"SessionStart":[]}}\n');
    put('module-hooks', 'stand-alone hooks');
    expect(consent.machineYes(devflow, version).ok).toBe(true);
    const paths = [record, settings, join(devflow, 'archive', 'consent.json')];
    const before = paths.map(file => readFileSync(file));

    expect(await start()).toEqual(SILENT);

    expect(paths.map(file => readFileSync(file))).toEqual(before);
    expect(get('module-hooks')).toBe('stand-alone hooks');
    expect(ready('calls')).toBe(false);
    expect(get(CODE)).toBe('ARCHIVE_NEEDS_UPDATE');
  });

  it.for([
    ...['format 2', 'bad magic', 'short header', 'unreadable file', 'linked file'].map(issue => ({ issue, version: VERSION })),
    { issue: 'format 2', version: UNKNOWN_VERSION },
  ])('does not set up Archive $version with $issue', async ({ issue, version }, { skip }) => {
    const record = makeStore(true);
    const file = join(key, 'archive-store', 'curation', 'curation.db');
    mkdirSync(dirname(file));
    const header = Buffer.alloc(100);
    header.write(issue === 'bad magic' ? 'not SQLite' : 'SQLite format 3\0');
    header.writeUInt32BE(issue === 'format 2' ? 2 : 1, 60);
    if (issue === 'linked file') {
      const outside = join(scratch, 'other.db');
      writeFileSync(outside, header);
      symlinkSync(outside, file);
    } else writeFileSync(file, issue === 'short header' ? header.subarray(0, 64) : header, { mode: issue === 'unreadable file' ? 0 : 0o600 });
    if (issue === 'unreadable file') {
      let readable = false;
      try { readFileSync(file); readable = true; }
      catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code !== 'EACCES' && code !== 'EPERM') throw error;
      }
      if (readable) skip();
    }
    expect(consent.machineYes(devflow, version).ok).toBe(true);
    const recordBytes = readFileSync(record);
    const consentFile = consent.consentPath(devflow);
    const consentBytes = readFileSync(consentFile);

    expect(await start()).toEqual(SILENT);

    expect(calls()).toEqual([]);
    expect(get(CODE)).toBe('ARCHIVE_NEEDS_UPDATE');
    expect(readFileSync(consentFile).equals(consentBytes), 'consent changed').toBe(true);
    expect(readFileSync(record).equals(recordBytes), 'store record changed').toBe(true);
    if (issue === 'format 2') expect(readFileSync(file).equals(header), 'store header changed').toBe(true);
  });

  it('sets up an older Archive with store format 1', async () => {
    makeStore(true);
    const file = join(key, 'archive-store', 'curation', 'curation.db');
    mkdirSync(dirname(file));
    const header = Buffer.alloc(4096);
    header.write('SQLite format 3\0');
    header.writeUInt32BE(1, 60);
    writeFileSync(file, header);
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);

    expect(await start()).toEqual(SILENT);

    expect(ready('module-hooks')).toBe(true);
    expect(readFileSync(file)).toEqual(header);
  });

  it('sets up a newer Archive without a project refusal for other sessions', async () => {
    const month = makeSessionFolder();
    writeFileSync(join(month, 'other.jsonl'), 'Other session');
    writeFileSync(join(month, 'other.agent.json'), '{}');
    expect(consent.machineYes(devflow, NEW_VERSION).ok).toBe(true);

    expect(await start()).toEqual(SILENT);

    expect(latestConsent().projects[key]?.state).toBe('on');
    expect(ready('module-hooks')).toBe(true);
    expect(readFileSync(join(month, 'other.jsonl'), 'utf8')).toBe('Other session');
  });

  it('turns off an unknown Archive version for a store with other sessions', async () => {
    const month = makeSessionFolder();
    const data = [['other.jsonl', 'Other session'], ['other.agent.json', '{}']] as const;
    for (const [name, bytes] of data) writeFileSync(join(month, name), bytes);
    const record = join(key, 'archive-store', 'project.json');
    const before = readFileSync(record);
    put('module-hooks');
    expect(consent.projectYes(devflow, key, UNKNOWN_VERSION).ok).toBe(true);

    expect(await start()).toEqual(SILENT);

    expect(calls()).toEqual([{ args: ['uninstall'], state: 'no' }]);
    expect(get(CODE)).toBe('ARCHIVE_OTHER_SESSIONS');
    expect(latestConsent()).toMatchObject({ bundle: UNKNOWN_VERSION, projects: { [key]: { state: 'no' } } });
    expect(ready('module-hooks')).toBe(false);
    expect(readFileSync(record).equals(before), 'store record changed').toBe(true);
    for (const [name, bytes] of data) expect(readFileSync(join(month, name), 'utf8') === bytes, name).toBe(true);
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
    expect(calls().at(-1)).toMatchObject({ args: ['doctor'] });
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

    expect(await start()).toEqual(SILENT);

    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(calls()).toEqual([{ args: ['uninstall'], state: 'no' }]);
    expect(ready('module-hooks')).toBe(false);
    expect(files.map(file => readFileSync(file))).toEqual(before);
    expect(get(CODE)).toBe('ARCHIVE_OTHER_SESSIONS');
    expect(await start()).toEqual(SILENT);
    expect(ready(CODE)).toBe(false);
    expect(calls()).toEqual([{ args: ['uninstall'], state: 'no' }]);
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

  it.each(['busy', 'absent'])('removes the hooks at the next start after the package was %s', async issue => {
    const folder = makeSessionFolder();
    writeFileSync(join(folder, 'other.jsonl'), 'Other session');
    writeFileSync(join(folder, 'other.agent.json'), '{}');
    put('module-hooks');
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    const bin = join(devflow, 'archive', VERSION, 'bin.js');
    if (issue === 'busy') put('uninstall-code', 'LOCK_BUSY');
    else rmSync(bin);

    expect(await start()).toEqual(SILENT);

    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(get(CODE)).toBe('ARCHIVE_CLEANUP_PENDING');
    expect(ready('module-hooks')).toBe(true);
    const removal = { args: ['uninstall'], state: 'no' };
    const first = issue === 'busy' ? [removal] : [];
    expect(calls()).toEqual(first);
    if (issue === 'busy') put('uninstall-code');
    else writeFileSync(bin, fakeArchive);

    expect(await start()).toEqual(SILENT);
    expect(await start()).toEqual(SILENT);
    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(ready('module-hooks')).toBe(false);
    expect(ready(CODE) && get(CODE)).not.toBe('ARCHIVE_CLEANUP_PENDING');
    expect(calls()).toEqual([...first, removal]);
  });

  it('keeps the hooks if a stand-alone store is present after the project turns off', async () => {
    const folder = makeSessionFolder();
    writeFileSync(join(folder, 'other.jsonl'), 'Other session');
    writeFileSync(join(folder, 'other.agent.json'), '{}');
    put('module-hooks');
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    const file = consent.consentPath(devflow);
    const record = join(key, 'archive-store', 'project.json');
    const replacement = JSON.stringify(PROJECT_RECORD);
    preload(`
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        rename(from, to);
        if (to === ${JSON.stringify(file)}) fs.writeFileSync(${JSON.stringify(record)}, ${JSON.stringify(replacement)});
      };
    `);

    expect(await start()).toEqual(SILENT);

    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(calls()).toEqual([]);
    expect(ready('module-hooks')).toBe(true);
    expect(readFileSync(record, 'utf8')).toBe(replacement);
    expect(get(CODE)).toBe('ARCHIVE_NEEDS_UPDATE');
  });

  it('keeps the hooks if a stand-alone store is present after setup', async () => {
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    put('hold');
    const pending = start();
    try {
      await vi.waitFor(() => expect(ready('entered')).toBe(true), { timeout: 15_000 });
      expect(consent.projectOff(devflow, key).ok).toBe(true);
      makeStore(false);
    } finally {
      put('release');
      expect(await pending).toEqual(SILENT);
    }

    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(calls()).toEqual([{ args: ['doctor'], state: 'on' }, { args: ['init', '--curator-model', 'claude-haiku-5-5'], state: 'on' }]);
    expect(ready('module-hooks')).toBe(true);
    expect(get(CODE)).toBe('ARCHIVE_NEEDS_UPDATE');
  });

  it.each([false, true])('sets up a project with a plain .archive file (existing store: %s)', async existing => {
    const file = join(repo, '.archive');
    writeFileSync(file, 'Project file');
    if (existing) makeStore(true);
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);

    expect(await start()).toEqual(SILENT);

    expect(latestConsent().projects[key]?.state).toBe('on');
    expect(ready('module-hooks')).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('Project file');
  });

  it('turns the project off but keeps the hooks if a later folder is unavailable', async () => {
    const month = makeSessionFolder();
    const year = dirname(month);
    mkdirSync(join(year, '11'));
    const entries = fs.opendirSync(year);
    const names = [];
    try { names.push(entries.readSync()?.name, entries.readSync()?.name); }
    finally { entries.closeSync(); }
    const first = join(year, names[0] ?? '12');
    const later = join(year, names[1] ?? '11');
    writeFileSync(join(first, 'other.jsonl'), 'Other session');
    writeFileSync(join(first, 'other.agent.json'), '{}');
    put('module-hooks');
    expect(consent.projectYes(devflow, key, VERSION).ok).toBe(true);
    preload(`
      const open = fs.opendirSync;
      fs.opendirSync = (dir, ...args) => {
        if (dir === ${JSON.stringify(later)}) throw new Error('Folder unavailable.');
        return open(dir, ...args);
      };
    `);

    expect(await start()).toEqual(SILENT);

    expect(latestConsent().projects[key]?.state).toBe('no');
    expect(calls()).toEqual([]);
    expect(ready('module-hooks')).toBe(true);
    expect(get(CODE)).toBe('ARCHIVE_OTHER_SESSIONS');
  });

  it.each(['stand-alone', 'new project', 'same project'])('checks the record again after it changes to %s during the scan', mode => {
    const folder = makeSessionFolder();
    const record = join(key, 'archive-store', 'project.json');
    const next = { ...PROJECT_RECORD, managed: mode !== 'stand-alone', project_id: mode === 'new project' ? 'new' : PROJECT_RECORD.project_id };
    const replacement = `${record}.next`;
    writeFileSync(replacement, JSON.stringify(next));
    const open = fs.opendirSync;
    const scan = vi.spyOn(fs, 'opendirSync').mockImplementation((dir, ...args) => {
      if (dir === folder) renameSync(replacement, record);
      return open(dir, ...args);
    });
    const setup = loadArchiveSetup();
    if (!setup.ok) throw new Error('Cannot load archive setup');

    try {
      expect(setup.value.checkArchiveStore({ root: repo, key }, VERSION)).toEqual({
        kind: mode === 'stand-alone' ? 'stand-alone' : 'store-unavailable', code: 'ARCHIVE_NEEDS_UPDATE',
      });
    } finally {
      scan.mockRestore();
    }
  });

  it('accepts a store with more than 4,096 Claude Code sessions', () => {
    const folder = makeSessionFolder();
    for (let index = 0; index < 4097; index++) writeFileSync(join(folder, `${index}.jsonl`), '');
    const setup = loadArchiveSetup();
    expect(setup.ok && setup.value.checkArchiveStore({ root: repo, key }, VERSION)).toEqual({ kind: 'ready' });
  });

  it('checks the year, month and session within one limit', () => {
    writeFileSync(join(makeSessionFolder(), 'claude.jsonl'), '');
    const setup = loadArchiveSetup();
    if (!setup.ok) throw new Error('Cannot load archive setup');
    const project = { root: repo, key };
    expect(setup.value.checkArchiveStore(project, VERSION, 3)).toEqual({ kind: 'ready' });
    for (const limit of [2, -1, 100_001, NaN]) {
      expect(setup.value.checkArchiveStore(project, VERSION, limit)).toEqual({ kind: 'store-unavailable', code: 'ARCHIVE_NEEDS_UPDATE' });
    }
  });

  async function expectStartLeavesStore(): Promise<void> {
    expect(consent.machineYes(devflow, VERSION).ok).toBe(true);
    const file = join(devflow, 'archive', 'consent.json');
    const before = readFileSync(file);

    expect(await start()).toEqual(SILENT);

    expect(readFileSync(file)).toEqual(before);
    expect(ready('calls')).toBe(false);
    expect(get(CODE)).toBe('ARCHIVE_NEEDS_UPDATE');
  }

  it('leaves the sessions as they are with a linked folder', async () => {
    const folder = makeSessionFolder();
    rmdirSync(folder);
    symlinkSync(scratch, folder);

    await expectStartLeavesStore();
  });

  it.skipIf(process.getuid?.() === 0)('leaves the sessions as they are with an unavailable folder', async () => {
    const folder = makeSessionFolder();
    chmodSync(folder, 0o000);
    try {
      await expectStartLeavesStore();
    } finally {
      chmodSync(folder, 0o700);
    }
  });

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
    expect(calls().at(-1)).toMatchObject({ args: ['doctor'] });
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
    expect(calls().at(-1)).toMatchObject({ args: ['doctor'] });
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
    expect(calls().at(-1)).toMatchObject({ args: ['uninstall'] });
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
    expect(calls().at(-1)).toMatchObject({ args: ['uninstall'] });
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
