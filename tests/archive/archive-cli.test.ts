import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scriptsDir } from '../../src/core/assets.js';
import { managedCliArgs, requireBuiltCli, sandboxEnv } from '../helpers.js';
import { useWarmFakeExecutables } from '../helpers/warm-fake-executable.js';

const SUBPROCESS_TIMEOUT_MS = 60_000;
const VERSION = '0.2.5';
const PROJECT_RECORD = {
  schema: 1, project_id: '00000000-0000-4000-8000-000000000001', created_at: '2026-12-01T00:00:00Z', remote: null,
};
const MANAGED_RECORD = JSON.stringify({ ...PROJECT_RECORD, managed: true });
const RECORD_BYTES = Buffer.byteLength(MANAGED_RECORD);
const DOCTOR = 'archive: {\n  "setup": "ok"\n}\ncuration: {}\n';
const PROJECT_READY = 'This project is set up now, and its next session is stored.';
const OTHER_PROJECTS = 'In other projects, setup occurs at the first session.';
const doctorWith = (setup: string, executable: unknown) =>
  `archive: ${JSON.stringify({ setup }, null, 2)}\ncuration: ${JSON.stringify({ executable }, null, 2)}\n`;
const CLAUDE_CASES = [
  {
    mode: 'claude-missing', initStatus: 1,
    doctor: doctorWith('HOOK_MISSING', { check: 'NOT_FOUND', version: null, versionCheck: 'skipped' }),
    message: 'Unified long-term memory could not find Claude Code (NOT_FOUND). Check that `claude` is on PATH. Then run devflow archive --enable.',
  },
  {
    mode: 'claude-fails', initStatus: 0,
    doctor: doctorWith('IO_ERROR', { check: 'ok', version: null, versionCheck: 'IO_ERROR' }),
    message: 'Unified long-term memory could not check the Claude Code version (IO_ERROR). Check that `claude --version` works. Then run devflow archive --enable.',
  },
  {
    mode: 'claude-old', initStatus: 0,
    doctor: doctorWith('CURATION_VERSION', { check: 'ok', version: '2.1.285', versionCheck: 'ok' }),
    message: 'Unified long-term memory needs Claude Code 2.1.286 or later (CURATION_VERSION). Update Claude Code. Then run devflow archive --enable.',
  },
  {
    mode: 'claude-good', initStatus: 0,
    doctor: doctorWith('ok', { check: 'ok', version: '2.1.286', versionCheck: 'ok' }),
    message: undefined,
  },
] as const;
const DOCTORS = Object.fromEntries([
  ...CLAUDE_CASES.map(({ mode, doctor }) => [mode, doctor]),
  ['claude-invalid-code', doctorWith('IO_ERROR', { check: 'NOT_FOUND\n', version: null, versionCheck: 'skipped' })],
  ['claude-invalid-shape', doctorWith('IO_ERROR', { check: 'NOT_FOUND', version: '2.1.286', versionCheck: 'ok' })],
]);
const fakeBin = (version: string) => `
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const cwd = process.cwd();
const file = process.env.ARCHIVE_CONSENT_FILE;
const consent = JSON.parse(readFileSync(file, 'utf8'));
const state = consent.projects[join(cwd, '.git')]?.state ?? null;
const version = ${JSON.stringify(version)};
appendFileSync(join(process.env.HOME, 'calls'), JSON.stringify({ args, cwd, state, file, version }) + '\\n');
const config = join(cwd, '.devflow', 'config.json');
const store = join(cwd, '.git', 'archive-store');
const hooks = join(cwd, '.git', 'archive-test-hooks');
const legacy = join(cwd, '.archive');
const mode = process.env.FAKE_ARCHIVE_MODE;
if (mode === 'git-failed') {
  console.error((args[0] === 'doctor' ? 'curation: ' : '') + 'GIT_FAILED: Try again later.');
  process.exitCode = 1;
} else if (mode === 'silent') {
  process.exitCode = 0;
} else if (mode === 'signal') {
  console.log('Partial archive output');
  process.kill(process.pid, 'SIGTERM');
} else if (mode === 'overflow' || mode === 'large') {
  process.stdout.write('a'.repeat((mode === 'overflow' ? 17 : 2) * 1024 * 1024));
} else if (args[0] === 'init') {
  if (mode === 'busy') {
    console.error('LOCK_BUSY: An install holds the lock.');
    process.exitCode = 1;
  } else if (mode === 'claude-missing' || mode === 'other-not-found') {
    console.error('NOT_FOUND: The requested record does not exist.');
    process.exitCode = 1;
  } else {
    const already = existsSync(store);
    mkdirSync(store, { recursive: true, mode: 0o700 });
    if (!existsSync(join(store, 'project.json'))) {
      writeFileSync(join(store, 'project.json'), ${JSON.stringify(MANAGED_RECORD)}, { mode: 0o600 });
    }
    writeFileSync(join(store, 'data'), '1234567');
    writeFileSync(hooks, '');
    mkdirSync(join(cwd, '.devflow'), { recursive: true });
    const created = !existsSync(config);
    const body = created ? {} : JSON.parse(readFileSync(config, 'utf8'));
    body.features ??= {};
    if (!Object.hasOwn(body.features, 'curation')) {
      body.features.curation = false;
      writeFileSync(config, JSON.stringify(body));
      const { dev, ino } = statSync(config);
      writeFileSync(join(store, 'undo.json'), JSON.stringify({ created, dev, ino }));
    }
    if (mode === 'off-during-setup' || mode === 'off-during-failed-setup') {
      consent.all = false;
      consent.projects[join(cwd, '.git')].state = 'off';
      writeFileSync(file, JSON.stringify(consent));
    }
    if (mode === 'off-during-failed-setup') {
      console.error('IO_ERROR: Setup did not complete.');
      process.exitCode = 1;
    } else console.log(already ? 'already initialized' : 'initialized');
  }
} else if (args[0] === 'uninstall') {
  const log = join(process.env.HOME, 'cleanup-order');
  if (existsSync(log)) appendFileSync(log, 'cleanup call\\n');
  if (state === 'on') throw new Error('Consent still on');
  if (version === '0.4.0' && existsSync(join(store, 'curation', 'curation.db'))) {
    const db = join(store, 'curation', 'curation.db');
    const header = readFileSync(db);
    if (header.readUInt32BE(60) === 1) {
      header.writeUInt32BE(2, 60);
      writeFileSync(db, header);
    }
  }
  if (existsSync(join(cwd, '.git', 'fail-cleanup'))) {
    console.error('IO_ERROR: Cleanup failed.');
    process.exitCode = 1;
  } else {
    const undo = join(store, 'undo.json');
    if (existsSync(config) && existsSync(undo)) {
      const saved = JSON.parse(readFileSync(undo, 'utf8'));
      const { dev, ino } = statSync(config);
      if (dev !== saved.dev || ino !== saved.ino) {
        console.error('Restore features.curation manually. Path: .devflow/config.json');
      } else if (saved.created) {
        rmSync(config);
      } else {
        const body = JSON.parse(readFileSync(config, 'utf8'));
        delete body.features.curation;
        writeFileSync(config, JSON.stringify(body));
      }
      rmSync(undo);
    }
    const hadHooks = existsSync(hooks);
    if (hadHooks) rmSync(hooks);
    const anchor = join(cwd, '.git', 'archive-anchor');
    const purging = args[1] === '--purge';
    const hasLegacyStore = existsSync(join(legacy, 'project.json'));
    if (!existsSync(store) && !hasLegacyStore) {
      const finished = purging && existsSync(anchor);
      if (finished) rmSync(anchor);
      if (hadHooks) console.log('No store was found. The hook entries are removed.');
      else console.log(finished ? 'purge finished' : 'No store was found. No owned hook entries were found.');
    } else if (purging) {
      const hasActiveStore = existsSync(store);
      rmSync(hasActiveStore ? store : legacy, { recursive: true });
      console.log(hasActiveStore && hasLegacyStore
        ? 'Uninstalled and removed the active store. The older store in .archive/ stays on disk.'
        : 'uninstalled and purged');
    } else console.log('uninstalled');
  }
} else if (args[0] === 'doctor') {
  const doctors = ${JSON.stringify(DOCTORS)};
  process.stdout.write(Object.hasOwn(doctors, mode) ? doctors[mode] : ${JSON.stringify(DOCTOR)});
} else if (args[0] === 'curation') {
  console.log('Curation status: ready');
} else {
  process.exitCode = 7;
}
`;

interface Call {
  args: string[];
  cwd: string;
  state: string | null;
  file: string;
  version: string;
}

let root: string;
let home: string;
let repo: string;
let devflow: string;
let consentFile: string;
let modules: string;

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', args, {
    cwd, env: sandboxEnv(home), encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
  expect(result.status, result.stderr).toBe(0);
}

function makeRepo(name: string) {
  const folder = join(root, name);
  mkdirSync(folder);
  git(folder, 'init', '-q');
  git(folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Initial', '--allow-empty');
  return folder;
}

function writePackage(version: string): void {
  const pkg = join(modules, '@dean0x', 'archive');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@dean0x/archive', type: 'module', version, bin: { archive: './dist/bin.js' } }));
  writeFileSync(join(pkg, 'dist', 'bin.js'), fakeBin(version));
}

function run(args: string[], opts: {
  cwd?: string; mode?: string; input?: string; terminal?: boolean; path?: string; xdgConfigHome?: string;
  home?: string; runtime?: string; wizard?: string; archiveAnswer?: 'yes' | 'no';
  recordAtResolution?: string; resolutionLog?: string; lateSession?: string; manifest?: string; consentLog?: string; consentAtInstall?: string;
  replaceStore?: 'prompt' | 'copy';
} = {}) {
  const terminal = opts.terminal ? ['--import', join(root, 'terminal.mjs')] : [];
  const consentTrace = opts.consentLog === undefined ? [] : ['--import', join(root, 'trace-consent.mjs')];
  const preload = fileURLToPath(new URL('./archive-cli-preload.mjs', import.meta.url));
  const result = spawnSync(process.execPath, managedCliArgs(['--import', preload, ...terminal, ...consentTrace, requireBuiltCli(), ...args]), {
    cwd: opts.cwd ?? repo,
    env: sandboxEnv(opts.home ?? home, {
      TEST_ARCHIVE_MANIFEST: opts.runtime === 'missing' ? '' : (opts.manifest ?? join(modules, '@dean0x', 'archive', 'package.json')),
      TEST_ARCHIVE_RUNTIME: opts.runtime ?? '',
      TEST_ARCHIVE_RECORD: opts.recordAtResolution ?? '',
      TEST_ARCHIVE_RESOLUTION_LOG: opts.resolutionLog ?? '',
      TEST_ARCHIVE_REPLACE_STORE: opts.replaceStore ?? '',
      TEST_ARCHIVE_LATE_SESSION: opts.lateSession ?? '',
      FAKE_ARCHIVE_MODE: opts.mode ?? '',
      TEST_ARCHIVE_SETUP_MODE: opts.wizard ?? '',
      TEST_ARCHIVE_ANSWER: opts.archiveAnswer ?? 'yes',
      TEST_ARCHIVE_CONSENT_AT_INSTALL: opts.consentAtInstall ?? '',
      PATH: opts.path ?? '/usr/bin:/bin',
      ...(opts.xdgConfigHome === undefined ? {} : { XDG_CONFIG_HOME: opts.xdgConfigHome }),
    }),
    encoding: 'utf8', input: opts.input, timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 18 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

const archive = (...args: string[]) => run(['archive', ...args]);
const archiveWith = (args: string[], opts: Parameters<typeof run>[1]) => run(['archive', ...args], opts);
const out = (result: ReturnType<typeof run>) => result.stdout + result.stderr;
const calls = (): Call[] => existsSync(join(home, 'calls'))
  ? readFileSync(join(home, 'calls'), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line) as Call) : [];
const stored = (): { all: boolean; bundle: string; projects: Record<string, { state: string }> } => JSON.parse(readFileSync(consentFile, 'utf8'));
const ok = (result: ReturnType<typeof run>) => expect(result.status, out(result)).toBe(0);
const yes = ['--enable', '--project'];
const no = ['--disable', '--project'];
const purge = ['--purge', '--project'];

const supported = process.platform === 'darwin' || process.platform === 'linux';
describe.skipIf(!supported)('devflow archive', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  const writeFake = useWarmFakeExecutables();
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'archive-cli-')));
    home = join(root, 'home');
    devflow = join(home, '.devflow');
    consentFile = join(devflow, 'archive', 'consent.json');
    cpSync(scriptsDir(), join(devflow, 'scripts'), { recursive: true });
    modules = join(root, 'modules');
    writePackage(VERSION);
    writeFileSync(join(root, 'terminal.mjs'), `
      Object.defineProperty(process.stdin, 'isTTY', { value: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: true });
    `);
    repo = makeRepo('repo');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it.each(['archive --disable', 'init --no-archive'])('leaves no selected bundle after %s without consent', command => {
    mkdirSync(join(home, '.claude'));
    const args = command === 'archive --disable' ? ['archive', '--disable'] : ['init', '--recommended', '--no-archive'];
    ok(run(args));
    const status = archive('--status');
    ok(status);
    expect(status.stdout).toContain('No archive bundle is selected.');
    expect(existsSync(consentFile)).toBe(false);
  });

  it('enables the machine and project, reports doctor as printed, and passes exact arguments and status', () => {
    ok(archive('--enable'));
    expect(stored().all).toBe(true);
    expect(calls()[0]).toEqual({ args: ['init', '--curator-model', 'claude-haiku-5-5'], cwd: repo, state: 'on', file: consentFile, version: VERSION });
    ok(archive('--disable'));
    expect(stored().all).toBe(false);
    ok(archive(...yes));
    expect(stored().all).toBe(false);
    const status = archive('--status', '--project');
    ok(status);
    expect(status.stdout).toContain(DOCTOR + 'Curation status: ready\n');
    const args = ['redact', '--rerun', '--', 'two words'];
    expect(archive(...args).status).toBe(7);
    expect(calls().slice(-3).map(call => call.args)).toEqual([['doctor'], ['curation', 'status'], args]);
    expect(calls().at(-1)?.file).toBe(consentFile);
    for (const [command, flag] of [['init', '--enable'], ['uninstall', '--disable']]) {
      for (const args of [[command], ['--other', 'value', command]]) {
        const refused = archive(...args);
        expect(refused.status).toBe(1);
        expect(out(refused)).toContain(`devflow archive ${flag}`);
      }
    }
    expect(calls().at(-1)?.args).toEqual(args);
  });

  it('discloses project-only consent before setup', () => {
    const enabled = archive(...yes);
    ok(enabled);
    expect(enabled.stdout).toMatch(/^Unified long-term memory\nOne memory for all your Claude Code sessions\.\n\nKeeps private copies of your sessions on this computer\nfor this Git project only\./u);
    expect(enabled.stdout).toMatch(/150,000 tokens a day\.\ninitialized\n$/u);
    expect(enabled.stdout).not.toContain('for all Git projects');
    expect(stored()).toMatchObject({ all: false, projects: { [join(repo, '.git')]: { state: 'on' } } });
  });

  function writeStore(managed: boolean): string {
    const store = join(repo, '.git', 'archive-store');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'project.json'), JSON.stringify({ ...PROJECT_RECORD, ...(managed ? { managed: true } : {}) }));
    return store;
  }

  function writeSessions(other: boolean, store = writeStore(true)): void {
    const month = join(store, 'archive', 'sessions', '2026', '12');
    mkdirSync(month, { recursive: true });
    writeFileSync(join(month, 'claude.jsonl'), 'Claude Code session');
    writeFileSync(join(month, 'other.agent.json'), '{}');
    if (other) writeFileSync(join(month, 'other.jsonl'), 'Other session');
  }

  it.each([true, false])('leaves the stand-alone archive as it is on enable (project only: %s)', projectOnly => {
    const store = writeStore(false);
    const record = join(store, 'project.json');
    const settings = join(repo, '.claude', 'settings.json');
    mkdirSync(join(repo, '.claude'));
    writeFileSync(settings, '{"hooks":{"SessionStart":[]}}\n');
    const before = [record, settings].map(file => readFileSync(file));

    const result = archive(...(projectOnly ? yes : ['--enable']));

    expect(result.status).toBe(projectOnly ? 1 : 0);
    expect(out(result)).toContain('ARCHIVE_NEEDS_UPDATE');
    expect(out(result)).toContain('stand-alone archive');
    expect(out(result)).toContain('devflow archive --status');
    if (projectOnly) expect(existsSync(consentFile)).toBe(false);
    else expect(stored()).toMatchObject({ all: true, projects: {} });
    expect([record, settings].map(file => readFileSync(file))).toEqual(before);
    expect(calls()).toEqual([]);
  });

  it('does not save a project yes if a stand-alone store appears during package resolution', () => {
    const record = join(repo, '.git', 'archive-store', 'project.json');

    const result = archiveWith(yes, { recordAtResolution: record });

    expect(result.status).toBe(1);
    expect(out(result)).toContain('ARCHIVE_NEEDS_UPDATE');
    expect(existsSync(consentFile)).toBe(false);
    expect(calls()).toEqual([]);
    expect(readFileSync(record, 'utf8')).toBe('{"schema":1,"project_id":"stand-alone"}\n');
  });

  it('keeps this project off when machine enable leaves its stand-alone archive as it is', () => {
    ok(archive('--enable'));
    ok(archive('--disable'));
    writeStore(false);
    const previous = stored().projects[join(repo, '.git')];
    const previousCalls = calls();

    ok(archive('--enable'));

    expect(stored().all).toBe(true);
    expect(stored().projects[join(repo, '.git')]).toEqual(previous);
    expect(calls()).toEqual(previousCalls);
  });

  it('names the stand-alone archive in status without a saved choice', () => {
    writeStore(false);

    const result = archive('--status');

    ok(result);
    expect(out(result)).toContain('ARCHIVE_NEEDS_UPDATE');
    expect(out(result)).toContain('This project uses the stand-alone archive. Unified long-term memory leaves it as it is.');
    expect(calls()).toEqual([]);
  });

  const key = () => join(repo, '.git');
  const sessionStem = (id: string) => join(key(), 'archive-store', 'archive', 'sessions', '2026', '12', id);
  const sessionBytes = (stem: string) => [readFileSync(`${stem}.jsonl`, 'utf8'), readFileSync(`${stem}.agent.json`, 'utf8')];
  const hooks = () => join(key(), 'archive-test-hooks');
  const cleanupNotice = () => join(key(), 'devflow-archive-cleanup');
  const forgetCommand = 'npx devflow-kit archive forget';
  const sessionId = '11111111-2222-4333-8444-555555555555';

  function writePair(stem: string): void {
    mkdirSync(dirname(stem), { recursive: true, mode: 0o700 });
    writeFileSync(`${stem}.jsonl`, 'Other session', { mode: 0o600 });
    writeFileSync(`${stem}.agent.json`, '{}', { mode: 0o600 });
  }

  it.each([
    { args: yes, status: 1, late: false },
    { args: ['--enable'], status: 0, late: false },
    { args: yes, status: 1, late: true },
  ])('turns the project off and keeps session files on $args (late pair: $late)', ({ args, status, late }) => {
    ok(archive(...yes));
    expect(existsSync(hooks())).toBe(true);
    const stem = sessionStem('other');
    if (!late) writePair(stem);
    const before = calls().length;

    const result = archiveWith(args, late ? { lateSession: stem } : undefined);

    expect(result.status).toBe(status);
    expect(out(result)).toContain('ARCHIVE_OTHER_SESSIONS');
    expect(stored().projects[key()]?.state).toBe('no');
    expect(calls().slice(before)).toEqual([{ args: ['uninstall'], state: 'no', cwd: repo, file: consentFile, version: VERSION }]);
    expect(existsSync(hooks())).toBe(false);
    expect(sessionBytes(stem)).toEqual(['Other session', '{}']);
  });

  it.each(['session start', 'explicit disable'])('removes hooks and clears a pending notice on %s', next => {
    ok(archive(...yes));
    writeSessions(true);
    const failure = join(key(), 'fail-cleanup');
    writeFileSync(failure, '');

    expect(out(archive(...yes))).toContain('ARCHIVE_CLEANUP_PENDING');
    expect(stored().projects[key()]?.state).toBe('no');
    expect(existsSync(hooks())).toBe(true);
    expect(existsSync(cleanupNotice())).toBe(true);
    rmSync(failure);

    if (next === 'explicit disable') ok(archive(...no));
    else {
      const start = spawnSync(process.execPath, [join(devflow, 'scripts', 'archive-start.cjs'), devflow, repo, key()], {
        cwd: repo, env: sandboxEnv(home), timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
      });
      expect(start.status, start.stderr.toString()).toBe(0);
    }
    expect(existsSync(hooks())).toBe(false);
    expect(existsSync(cleanupNotice())).toBe(false);
    expect(calls().at(-1)).toMatchObject({ args: ['uninstall'], state: 'no' });
  });

  it.each([yes, ['--enable']].map(args => ({ args })))('keeps the project off when forget is not available on $args', ({ args }) => {
    writeSessions(true);

    const result = archive(...args);

    expect(result.status).toBe(args.includes('--project') ? 1 : 0);
    expect(out(result)).toContain('ARCHIVE_OTHER_SESSIONS');
    expect(out(result)).toContain('Unified long-term memory stays off for this project.');
    expect(out(result)).not.toContain(forgetCommand);
    if (args.includes('--project')) expect(existsSync(consentFile)).toBe(false);
    else expect(stored()).toMatchObject({ all: true, projects: { [key()]: { state: 'no' } } });
    expect(calls().map(call => call.args[0])).not.toContain('init');
  });

  function traceConsentWrites(): string {
    const log = join(root, 'consent-log');
    writeFileSync(join(root, 'trace-consent.mjs'), `
import fs from 'node:fs';
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  rename(from, to);
  if (to === ${JSON.stringify(consentFile)}) fs.appendFileSync(${JSON.stringify(log)}, fs.readFileSync(to, 'utf8').trim() + '\\n');
};
`);
    return log;
  }

  it('saves the machine yes and the project refusal together', () => {
    writeSessions(true);
    const log = traceConsentWrites();

    ok(archiveWith(['--enable'], { consentLog: log }));

    const writes = readFileSync(log, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ all: true, projects: { [key()]: { state: 'no' } } });
  });

  function commitArchiveRefusal(): void {
    mkdirSync(join(repo, '.devflow'), { recursive: true });
    writeFileSync(join(repo, '.devflow', 'project.json'), '{"features":{"curation":false}}');
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Team setting');
  }

  it.each([false, true])('retries hook removal for a project that is off (cleanup fails: %s)', fails => {
    ok(archive('--enable'));
    const failure = join(key(), 'fail-cleanup');
    writeFileSync(failure, '');
    expect(archive('--disable').status).toBe(1);
    expect(stored().projects[key()]?.state).toBe('off');
    if (!fails) rmSync(failure);
    writeSessions(true);
    commitArchiveRefusal();
    const before = calls().length;

    const result = archive('--enable');

    ok(result);
    expect(stored()).toMatchObject({ all: true, projects: { [key()]: { state: 'no' } } });
    expect(calls().slice(before)).toEqual([{ args: ['uninstall'], state: 'no', cwd: repo, file: consentFile, version: VERSION }]);
    expect(existsSync(hooks())).toBe(fails);
    expect(existsSync(cleanupNotice())).toBe(fails);
    if (fails) expect(out(result)).toContain('The next session start tries again.');
    expect(sessionBytes(sessionStem('other'))).toEqual(['Other session', '{}']);
  });

  it('saves the machine yes and committed project refusal together before hook removal', () => {
    ok(archive(...yes));
    writeSessions(true);
    commitArchiveRefusal();
    const log = traceConsentWrites();
    const before = calls().length;

    ok(archiveWith(['--enable'], { consentLog: log }));

    const writes = readFileSync(log, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    expect(writes).toEqual([expect.objectContaining({ all: true, projects: { [key()]: expect.objectContaining({ state: 'no' }) } })]);
    expect(calls().slice(before)).toEqual([{ args: ['uninstall'], state: 'no', cwd: repo, file: consentFile, version: VERSION }]);
    expect(existsSync(hooks())).toBe(false);
  });

  it.each([
    { refused: true, other: false },
    { refused: true, other: true },
    { refused: false, other: true },
  ])('turns the project off when the machine yes cannot be saved (committed refusal: $refused, other sessions: $other)', ({ refused, other }) => {
    writePackage('0.2.3');
    ok(archive(...yes));
    writePackage(VERSION);
    writeSessions(other);
    if (refused) commitArchiveRefusal();
    const consent = stored();
    const entry = { state: 'no', id: sessionId, at: '2026-01-01T00:00:00.000Z' };
    const limit = 240 * 1024;
    for (let i = 0; i < 4096 && JSON.stringify(consent).length <= limit; i++) consent.projects[`/repo-${i}/.git`] = entry;
    const bytes = `${JSON.stringify(consent)}\n`;
    expect(Buffer.byteLength(bytes)).toBeGreaterThan(limit);
    expect(Buffer.byteLength(bytes)).toBeLessThan(256 * 1024);
    writeFileSync(consentFile, bytes);
    const before = calls().length;

    const result = archive('--enable');

    expect(result.status).toBe(1);
    expect(out(result)).toContain('Could not save archive consent (INVALID_CHANGE).');
    const { all, bundle, projects } = stored();
    expect({ all, bundle }).toEqual({ all: false, bundle: '0.2.3' });
    expect(projects[key()]?.state).toBe('no');
    expect(calls().slice(before)).toEqual([{ args: ['uninstall'], state: 'no', cwd: repo, file: consentFile, version: '0.2.3' }]);
    expect(existsSync(hooks())).toBe(false);
    if (other) expect(sessionBytes(sessionStem('other'))).toEqual(['Other session', '{}']);
  });

  it('turns the project off for other sessions when the new bundle cannot be copied', () => {
    writePackage('0.2.3');
    ok(archive(...yes));
    writeSessions(true);
    writePackage(VERSION);
    mkdirSync(join(modules, '@dean0x', 'archive', 'dist', 'extra'));
    const before = calls().length;

    const result = archive('--enable');

    expect(result.status).toBe(1);
    expect(out(result)).toContain('ARCHIVE_COPY_FAILED');
    expect(stored()).toMatchObject({ all: false, bundle: '0.2.3', projects: { [key()]: { state: 'no' } } });
    expect(calls().slice(before)).toEqual([{ args: ['uninstall'], state: 'no', cwd: repo, file: consentFile, version: '0.2.3' }]);
    expect(existsSync(hooks())).toBe(false);
    expect(sessionBytes(sessionStem('other'))).toEqual(['Other session', '{}']);
  });

  it.each([yes, ['--enable'], ['--status']].map(args => ({ args })))('does not advise forget when the repository refuses the archive on $args', ({ args }) => {
    ok(archive(...yes));
    writeFileSync(join(key(), 'archive-anchor'), `${PROJECT_RECORD.project_id}\n`, { mode: 0o600 });
    writePair(sessionStem(sessionId));
    expect(out(archive('--status'))).toContain(forgetCommand);
    commitArchiveRefusal();

    const result = archive(...args);

    expect(out(result)).toMatch(/committed project settings/iu);
    expect(out(result)).toContain('Unified long-term memory stays off for this project.');
    expect(out(result)).not.toContain(forgetCommand);
  });

  it('leaves stand-alone hooks in place on a project off', () => {
    ok(archive(...yes));
    writeFileSync(join(key(), 'archive-store', 'project.json'), JSON.stringify(PROJECT_RECORD));
    const before = calls().length;

    const off = archive(...no);

    ok(off);
    expect(out(off)).toContain('The hooks of the stand-alone archive stay.');
    expect(stored().projects[key()]?.state).toBe('no');
    expect(existsSync(hooks())).toBe(true);
    expect(calls()).toHaveLength(before);
  });

  it.each([
    { command: 'project disable', args: ['archive', ...no], managed: true },
    { command: 'full uninstall', args: ['uninstall', '--keep-docs', '--yes'], managed: true },
    { command: 'project disable of a stand-alone store', args: ['archive', ...no], managed: false },
  ])('keeps the older stand-alone store on $command', ({ args, managed }) => {
    mkdirSync(join(home, '.claude'));
    ok(args[0] === 'uninstall' ? run([...init, '--archive']) : archive(...yes));
    if (!managed) rmSync(join(key(), 'archive-store'), { recursive: true });
    const older = join(repo, '.archive');
    mkdirSync(older);
    writeFileSync(join(older, 'project.json'), JSON.stringify({ ...PROJECT_RECORD, project_id: 'stand-alone' }));
    writeFileSync(join(older, 'data'), Buffer.from([0, 255, 10]));
    const snapshot = () => readdirSync(older).sort().map(name => [name, readFileSync(join(older, name))]);
    const before = snapshot();
    const hookBytes = readFileSync(hooks());
    const beforeCalls = calls().length;
    const enable = archive(...yes);
    expect(enable.status).toBe(1);
    expect(out(enable)).toContain('stand-alone archive');

    ok(run(args));

    expect(snapshot()).toEqual(before);
    expect(existsSync(hooks())).toBe(!managed);
    if (!managed) expect(readFileSync(hooks())).toEqual(hookBytes);
    expect(calls().slice(beforeCalls).map(call => call.args)).toEqual(managed ? [['uninstall']] : []);
  });

  it('opens a managed store with the new Archive even when a session entry is a link', () => {
    writeSessions(false);
    symlinkSync(`${sessionStem('claude')}.jsonl`, `${sessionStem('linked')}.jsonl`);
    writePackage('0.4.0');

    ok(archive(...yes));

    expect(stored().projects[key()]?.state).toBe('on');
    expect(calls().map(call => call.args[0])).toEqual(['init', 'doctor']);
  });

  it.each(['stand-alone', 'unavailable'])('saves a committed refusal in the same write when the store is %s', kind => {
    ok(archive(...yes));
    writeFileSync(join(writeStore(false), 'project.json'), kind === 'stand-alone' ? JSON.stringify(PROJECT_RECORD) : '{');
    writeFileSync(join(repo, '.devflow', 'project.json'), '{"features":{"curation":false}}');
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Team setting');
    const log = traceConsentWrites();

    ok(archiveWith(['--enable'], { consentLog: log }));

    const writes = readFileSync(log, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ all: true, projects: { [key()]: { state: 'no' } } });
    expect(existsSync(hooks())).toBe(true);
  });

  it('keeps the project off when a newer Archive is selected', () => {
    writeSessions(true);
    ok(archive('--enable'));
    const refused = stored().projects[key()];
    expect(refused?.state).toBe('no');
    writePackage('0.4.0');
    const before = calls().length;

    ok(archive('--enable'));

    expect(stored()).toMatchObject({ all: true, bundle: '0.4.0', projects: { [key()]: refused } });
    expect(calls()).toHaveLength(before);
  });

  it.each([yes, ['--enable']].flatMap(args => [
    { args, saved: VERSION, packaged: '0.4.0', allowed: true },
    { args, saved: '0.4.0', packaged: VERSION, allowed: false },
  ]))('uses or refuses Archive $packaged over $saved for format 2 and other sessions on $args', ({ args, saved, packaged, allowed }) => {
    seedSavedArchive(saved, true);
    const store = writeStore(true);
    writeSessions(true, store);
    const db = writeStoreFormat(2);
    writePackage(packaged);
    const paths = [db, join(store, 'project.json'), join(store, 'data'), join(store, 'undo.json'),
      `${sessionStem('claude')}.jsonl`, `${sessionStem('other')}.jsonl`, `${sessionStem('other')}.agent.json`];
    const before = (allowed ? [db] : [...paths, consentFile]).map(file => [file, readFileSync(file)] as const);
    const callCount = calls().length;

    const result = archive(...args);

    if (allowed) {
      ok(result);
      expect(stored()).toMatchObject({ bundle: packaged, projects: { [key()]: { state: 'on' } } });
      expect(calls().slice(callCount).map(call => [call.args[0], call.version])).toEqual([['init', packaged], ['doctor', packaged]]);
    } else {
      expect(result.status).toBe(1);
      expect(out(result)).toContain(`the older Archive ${VERSION}`);
      expect(calls()).toHaveLength(callCount);
    }
    for (const [file, bytes] of before) expect(readFileSync(file).equals(bytes), file).toBe(true);
  });

  it.each([
    ['a missing anchor', undefined, sessionId, 'matching archive anchor'],
    ['a different anchor', sessionId, sessionId, 'matching archive anchor'],
    ['a different session name', PROJECT_RECORD.project_id, 'other', 'session names'],
  ])('keeps the store off without a forget step for %s', (_case, anchor, id, cause) => {
    ok(archive(...yes));
    ok(archive(...no));
    if (anchor) writeFileSync(join(key(), 'archive-anchor'), `${anchor}\n`, { mode: 0o600 });
    writePair(sessionStem(id));

    const result = archive('--status');

    ok(result);
    expect(out(result)).toContain(cause);
    expect(out(result)).toContain('Unified long-term memory stays off for this project.');
    expect(out(result)).not.toContain(forgetCommand);
  });

  const realManifest = fileURLToPath(new URL('../../node_modules/@dean0x/archive/package.json', import.meta.url));
  it.skipIf(!existsSync(realManifest))('removes the named session with the command in the archive notice', () => {
    expect(JSON.parse(readFileSync(realManifest, 'utf8'))).toMatchObject({ version: '0.2.5' });
    writeFileSync(join(root, 'claude'), `#!/bin/sh
case "$*" in
  '--version') printf '%s\\n' '2.1.286 (Claude Code)' ;;
  'mcp get archive') printf '%s\\n' 'No MCP server found'; exit 1 ;;
  'mcp add --scope local archive -- '*) exit 0 ;;
  *) exit 97 ;;
esac
`, { mode: 0o700 });
    const opts = { manifest: realManifest, path: `${root}:/usr/bin:/bin` };
    ok(archiveWith(yes, opts));
    writePair(sessionStem(sessionId));

    const blocked = archiveWith(yes, opts);

    expect(blocked.status).toBe(1);
    const command = out(blocked).match(/`npx devflow-kit archive (forget [0-9a-f-]+)`/u)?.[1];
    expect(command).toBe(`forget ${sessionId}`);
    const forgotten = archiveWith(command?.split(' ') ?? [], opts);
    ok(forgotten);
    expect(forgotten.stdout).toContain('forgot 1 session');
    expect(existsSync(`${sessionStem(sessionId)}.jsonl`)).toBe(false);
    ok(archiveWith(yes, opts));
    expect(stored().projects[key()]?.state).toBe('on');
  });

  it.each([['--status'], ['--status', '--project']].map(args => ({ args })))('reports an unreadable store on $args', ({ args }) => {
    ok(archive(...yes));
    writeFileSync(join(key(), 'archive-store', 'project.json'), '{');

    const result = archive(...args);

    expect(result.status).toBe(1);
    expect(out(result)).toContain('Unified long-term memory cannot check the archive store.');
  });

  it.each([
    { managed: false, cause: 'stand-alone archive', next: 'devflow archive --status' },
    { managed: true, cause: 'sessions of other agents', next: 'No archive bundle is selected' },
  ])('names the $cause when the package is absent', ({ managed, cause, next }) => {
    if (managed) writeSessions(true);
    else writeStore(false);

    const result = archiveWith(yes, { runtime: 'missing' });

    expect(result.status).toBe(1);
    expect(out(result)).toContain(cause);
    expect(out(result)).toContain(next);
    expect(existsSync(consentFile)).toBe(false);
    expect(calls()).toEqual([]);
  });

  it('names the stand-alone archive when project settings cannot be read', () => {
    writeStore(false);
    mkdirSync(join(repo, '.devflow'));
    writeFileSync(join(repo, '.devflow', 'project.json'), '{');
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Team setting');

    const result = archive(...yes);

    expect(result.status).toBe(1);
    expect(out(result)).toContain('stand-alone archive');
    expect(out(result)).toContain('devflow archive --status');
    expect(existsSync(consentFile)).toBe(false);
    expect(calls()).toEqual([]);
  });

  it('sets up the Git store and keeps sessions in the older store', () => {
    writeSessions(false);
    const older = join(repo, '.archive');
    writeSessions(true, older);
    writeFileSync(join(older, 'project.json'), MANAGED_RECORD);
    writeFileSync(join(repo, '.git', 'archive-anchor'), `${PROJECT_RECORD.project_id}\n`, { mode: 0o600 });

    ok(archive(...yes));

    expect(stored().projects[join(repo, '.git')]?.state).toBe('on');
    expect(calls().map(call => call.args[0])).toEqual(['init', 'doctor']);
    expect(readFileSync(join(older, 'archive', 'sessions', '2026', '12', 'other.jsonl'), 'utf8')).toBe('Other session');
  });

  it.each(['with an anchor', 'without an anchor'])('checks the older store only if it is in use (%s)', anchor => {
    const older = join(repo, '.archive');
    writeSessions(true, older);
    writeFileSync(join(older, 'project.json'), MANAGED_RECORD);
    if (anchor === 'with an anchor') {
      writeFileSync(join(repo, '.git', 'archive-anchor'), `${PROJECT_RECORD.project_id}\n`, { mode: 0o600 });
    }

    const result = archive(...yes);

    if (anchor === 'with an anchor') {
      expect(result.status).toBe(1);
      expect(out(result)).toContain('sessions of other agents');
      expect(existsSync(consentFile)).toBe(false);
    } else {
      ok(result);
      expect(stored().projects[join(repo, '.git')]?.state).toBe('on');
    }
  });

  it.each(['available', 'missing'])('saves the project refusal and names the other sessions with the package %s', runtime => {
    if (runtime === 'missing') ok(archive(...yes));
    const before = calls();
    writeSessions(true);
    mkdirSync(join(repo, '.devflow'), { recursive: true });
    writeFileSync(join(repo, '.devflow', 'project.json'), '{"features":{"curation":false}}');
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Team setting');

    const result = archiveWith(yes, { runtime });

    expect(result.status).toBe(1);
    expect(stored().projects[join(repo, '.git')]?.state).toBe('no');
    expect(out(result)).toContain('ARCHIVE_OTHER_SESSIONS');
    expect(out(result)).toContain('Unified long-term memory stays off for this project.');
    expect(out(result)).not.toContain(forgetCommand);
    expect(calls()).toEqual(runtime === 'missing'
      ? [...before, { args: ['uninstall'], state: 'no', cwd: repo, file: consentFile, version: VERSION }]
      : before);
  });

  it('reports a committed refusal that has no saved project choice', () => {
    writeSessions(true);
    mkdirSync(join(repo, '.devflow'));
    writeFileSync(join(repo, '.devflow', 'project.json'), '{"features":{"curation":false}}');
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Team setting');

    const result = archiveWith(yes, { runtime: 'missing' });

    expect(result.status).toBe(1);
    expect(out(result)).toContain('No project choice was saved.');
    expect(existsSync(consentFile)).toBe(false);
    expect(existsSync(join(devflow, 'archive', VERSION))).toBe(false);
    expect(calls()).toEqual([]);
  });

  it('clears the pending cleanup file on explicit disable', () => {
    ok(archive(...yes));
    writeFileSync(cleanupNotice(), 'pending\n');

    ok(archive(...no));

    expect(existsSync(cleanupNotice())).toBe(false);
  });

  it('names the sessions of other agents in status after a project off', () => {
    ok(archive(...yes));
    writeSessions(true);
    ok(archive(...no));

    const result = archive('--status');

    ok(result);
    expect(out(result)).toContain('ARCHIVE_OTHER_SESSIONS');
    expect(out(result)).toContain('sessions of other agents');
    expect(calls().at(-1)?.args).toEqual(['uninstall']);
  });

  it('sets up a store with only Claude Code sessions and an unrelated .archive folder', () => {
    writeSessions(false);
    mkdirSync(join(repo, '.archive'));
    writeFileSync(join(repo, '.archive', 'project.json'), '{"name":"My project"}');
    writeFileSync(join(repo, '.archive', 'my-file'), 'Keep this file');

    ok(archive(...yes));

    expect(stored().projects[join(repo, '.git')]?.state).toBe('on');
    expect(calls().map(call => call.args[0])).toEqual(['init', 'doctor']);
    expect(readFileSync(join(repo, '.archive', 'my-file'), 'utf8')).toBe('Keep this file');
  });

  it.each([{ args: no, state: 'no' }, { args: ['--disable'], state: 'off' }])(
    'turns the archive off when the store cannot be checked ($args)', ({ args, state }) => {
      ok(archive('--enable'));
      writeFileSync(join(repo, '.git', 'archive-store', 'project.json'), '{');
      const before = calls().length;

      const result = archive(...args);

      expect(stored().projects[join(repo, '.git')]?.state).toBe(state);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('ARCHIVE_NEEDS_UPDATE');
      expect(calls()).toHaveLength(before);
    });

  it('warns that earlier project choices are lost when enable replaces invalid consent', () => {
    mkdirSync(join(devflow, 'archive'), { mode: 0o700 });
    writeFileSync(consentFile, '{}', { mode: 0o600 });
    const enabled = archive('--enable');
    ok(enabled);
    expect(enabled.stderr).toContain('Warning: The archive consent file was invalid. Earlier project choices are lost.\n');
    expect(stored().all).toBe(true);
  });

  it('reports that a project off changes nothing before any consent', () => {
    expect(archive(...no)).toEqual({
      status: 0,
      stdout: 'Nothing changed: Unified long-term memory is not set up on this computer. If you turn it on later, run this command again to keep this project off.\n',
      stderr: '',
    });
    expect(existsSync(consentFile)).toBe(false);
    expect(calls()).toEqual([]);
  });

  it.each([
    ['windows', 'Unified long-term memory needs macOS or Linux.'],
    ['old-node', 'Unified long-term memory needs Node 22.22 or later.'],
    ['missing', 'The archive package is not available.'],
  ])('leaves the archive off on %s', (runtime, reason) => {
    for (const flags of [['--enable'], yes]) {
      expect(archiveWith(flags, { runtime })).toEqual({ status: 1, stdout: '', stderr: `${reason}\n` });
      expect(existsSync(consentFile)).toBe(false);
    }
    expect(calls()).toEqual([]);
  });

  it('enables the machine in a bare repository without a project', () => {
    const bare = join(root, 'bare');
    mkdirSync(bare);
    git(bare, 'init', '--bare', '-q');
    ok(archiveWith(['--enable'], { cwd: bare }));
    expect(stored()).toMatchObject({ all: true, projects: {} });
    expect(calls()).toEqual([]);
    const project = archiveWith(yes, { cwd: bare });
    expect(project.status).toBe(1);
    expect(project.stderr).toContain('NO_PROJECT');
  });

  it('does not pass unrelated command variables to Git', () => {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFake(join(bin, 'git'), '#!/bin/bash\n[ -z "$FAKE_ARCHIVE_MODE" ] || exit 2\nexit 128\n');
    const result = archiveWith(['--status', '--project'], { path: bin, mode: 'unrelated' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('NO_PROJECT');
  });

  it('passes the user config directory to Git', () => {
    const xdgConfigHome = join(root, 'xdg');
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFake(join(bin, 'git'), `#!/bin/bash\n[ "$XDG_CONFIG_HOME" = ${JSON.stringify(xdgConfigHome)} ] || exit 2\nexit 128\n`);
    const result = archiveWith(['--status', '--project'], { path: bin, xdgConfigHome });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('NO_PROJECT');
  });

  it('reports GIT_FAILED and leaves consent alone when Git does not start', () => {
    const empty = join(root, 'empty-path');
    mkdirSync(empty);
    const enabled = archiveWith(['--enable'], { path: empty });
    expect(enabled.status).toBe(1);
    expect(enabled.stderr).toContain('GIT_FAILED');
    expect(enabled.stderr).not.toContain('NO_PROJECT');
    expect(existsSync(consentFile)).toBe(false);
  });

  it('reports an unavailable bundle for passed commands but lets notes stay empty', () => {
    const noConsent = archive('doctor');
    expect(noConsent.status).toBe(1);
    expect(noConsent.stderr.trim()).toBe('No archive bundle is selected. Run devflow archive --enable.');
    ok(archive(...yes));
    rmSync(join(devflow, 'archive', VERSION, 'bin.js'));
    const noBin = archive('redact', '--rerun');
    expect(noBin.status).toBe(1);
    expect(noBin.stderr).toContain('MISSING_BIN');
    expect(noBin.stderr).toContain('devflow init');
    expect(archive('notes')).toEqual({ status: 0, stdout: '(none)\n', stderr: '' });
  });

  it.each(['missing version', 'missing bin'])('names the project and cause when it cannot repair a %s', damage => {
    ok(archive(...yes));
    const version = join(devflow, 'archive', VERSION);
    if (damage === 'missing version') rmSync(version, { recursive: true });
    else rmSync(join(version, 'bin.js'));
    const result = archiveWith(no, { runtime: 'missing' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(repo);
    expect(result.stderr).toContain('MISSING_BIN');
    expect(stored().projects[join(repo, '.git')]?.state).toBe('no');
  });

  it.each([
    ['signal', 'The archive command stopped before it completed.'],
    ['overflow', 'The archive command exceeded the 16 MiB output limit.'],
  ])('gives one reason for incomplete output after %s', (mode, reason) => {
    ok(archive(...yes));
    const result = archiveWith(['doctor'], { mode });
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(reason);
    expect(result.stdout.length).toBe(0);
  });

  it('passes output above the old limit without a cut', () => {
    ok(archive(...yes));
    const result = archiveWith(['doctor'], { mode: 'large' });
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBe(2 * 1024 * 1024);
    expect(result.stderr).toBe('');
  });

  it('uses the same project for a linked checkout and keeps no after a clean', () => {
    const worktree = join(root, 'worktree');
    git(repo, 'worktree', 'add', '-qb', 'linked', worktree);
    ok(archiveWith(yes, { cwd: worktree }));
    const code = join(repo, '.git', 'devflow-archive-code');
    writeFileSync(code, 'IO_ERROR\n');
    ok(archiveWith(no, { cwd: worktree }));
    expect(existsSync(code)).toBe(false);
    git(repo, 'clean', '-qfdx');
    expect(stored().projects[join(repo, '.git')]?.state).toBe('no');
    expect(calls().at(-1)).toEqual({ args: ['uninstall'], cwd: repo, state: 'no', file: consentFile, version: VERSION });
  });

  it('reads the committed main checkout, not the work file or the linked branch', () => {
    mkdirSync(join(repo, '.devflow'));
    const file = join(repo, '.devflow', 'project.json');
    writeFileSync(file, '{"features":{"learning":false}}');
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Team setting');
    writeFileSync(file, '{"features":{"learning":true}}');
    const linked = join(root, 'linked');
    git(repo, 'worktree', 'add', '-qb', 'linked', linked);
    git(linked, 'rm', '-q', '--', '.devflow/project.json');
    git(linked, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Local policy');
    const result = archiveWith(yes, { cwd: linked });
    ok(result);
    expect(out(result)).toContain('Committed');
    expect(stored().projects[join(repo, '.git')]?.state).toBe('no');
    expect(calls()).toEqual([]);
  });

  it('enables the machine but not a project whose committed settings forbid curation', () => {
    mkdirSync(join(repo, '.devflow'));
    writeFileSync(join(repo, '.devflow', 'project.json'), '{"features":{"curation":false}}');
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Team setting');
    ok(archive('--enable'));
    expect(stored()).toMatchObject({ all: true, projects: { [join(repo, '.git')]: { state: 'no' } } });
    expect(calls()).toEqual([]);
  });

  it.each([
    { args: ['--disable'], all: false, state: 'off' },
    { args: no, all: true, state: 'no' },
  ])('records $state before it reports a linked bundle', ({ args, all, state }) => {
    ok(archive('--enable'));
    const linked = join(devflow, 'archive', VERSION);
    const target = join(root, 'elsewhere');
    renameSync(linked, target);
    symlinkSync(target, linked, 'dir');
    const off = archive(...args);
    expect(off.status).toBe(1);
    expect(off.stderr).toBe(`Replace the symbolic link at ${linked} with a regular directory to use Unified long-term memory.\n`);
    expect(stored()).toMatchObject({ all, projects: { [join(repo, '.git')]: { state } } });
    expect(calls().map(call => call.args[0])).toEqual(['init', 'doctor']);
  });

  it('records off before cleanup and names failed and missing projects without stopping', () => {
    const gone = makeRepo('gone');
    const other = makeRepo('other');
    ok(archive(...yes));
    ok(archiveWith(yes, { cwd: gone }));
    ok(archiveWith(yes, { cwd: other }));
    writeFileSync(join(repo, '.git', 'fail-cleanup'), '');
    rmSync(gone, { recursive: true });
    const off = archive('--disable');
    expect(off.status).toBe(1);
    expect(out(off)).toContain(repo);
    expect(out(off)).toContain(gone);
    expect(calls()).toContainEqual({ args: ['uninstall'], cwd: repo, state: 'off', file: consentFile, version: VERSION });
    expect(calls()).toContainEqual({ args: ['uninstall'], cwd: other, state: 'off', file: consentFile, version: VERSION });
    expect(Object.values(stored().projects).map(entry => entry.state)).toEqual(['off', 'off', 'off']);
  });

  it.each(['bad JSON', 'oversized blob', 'directory'])('refuses project enable with a committed %s policy', damage => {
    const policy = join(repo, '.devflow', 'project.json');
    mkdirSync(join(repo, '.devflow'));
    if (damage === 'directory') {
      mkdirSync(policy);
      writeFileSync(join(policy, 'entry'), '{}');
    } else writeFileSync(policy, damage === 'bad JSON' ? '{"features":{"curation":false},}' : '{}'.padEnd(8 * 1024));
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Commit damaged policy');
    const result = archive(...yes);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PROJECT_CONFIG_INVALID');
    expect(existsSync(consentFile)).toBe(false);
    expect(calls()).toEqual([]);
  });

  it('cleans up after a store was deleted by hand, with or without hooks left', () => {
    ok(archive(...yes));
    rmSync(join(repo, '.git', 'archive-store'), { recursive: true });
    const first = archive(...no);
    ok(first);
    expect(first.stdout).toContain('No store was found. The hook entries are removed.');
    const second = archive(...no);
    ok(second);
    expect(second.stdout).toContain('No store was found. No owned hook entries were found.');
  });

  it('finishes a purge after the store and its hooks are gone', () => {
    ok(archive(...yes));
    ok(archiveWith(purge, { terminal: true, input: 'yes\n' }));
    const anchor = join(repo, '.git', 'archive-anchor');
    writeFileSync(anchor, 'test archive identity');
    const result = archiveWith(purge, { terminal: true, input: 'yes\n' });
    ok(result);
    expect(result.stdout.split('type yes: ')[0]).toMatch(/no archive store/i);
    expect(result.stdout).toContain('purge finished');
    expect(existsSync(anchor)).toBe(false);
  });

  it('names the shared active store and the older store before the purge question in a worktree', () => {
    mkdirSync(join(repo, '.devflow'));
    writeFileSync(join(repo, '.devflow', 'config.json'), '{"features":{"curation":false}}');
    ok(archive(...yes));
    const legacy = join(repo, '.archive');
    mkdirSync(legacy);
    writeFileSync(join(legacy, 'project.json'), '{"schema":1,"project_id":"test"}');
    const linked = join(root, 'linked');
    git(repo, 'worktree', 'add', '-qb', 'linked', linked);
    const result = archiveWith(purge, { cwd: linked, terminal: true, input: 'yes\n' });
    ok(result);
    const [before, after] = result.stdout.split('type yes: ');
    expect(after).toBeDefined();
    expect(before).toContain(`${join(repo, '.git', 'archive-store')}, ${RECORD_BYTES + 7} bytes`);
    expect(before).toMatch(/all worktrees .* share/i);
    expect(before).toMatch(/older .*\.archive.* stays/);
    expect(result.stdout).toContain('Uninstalled and removed the active store. The older store in .archive/ stays on disk.');
    expect(existsSync(join(repo, '.git', 'archive-store'))).toBe(false);
    expect(existsSync(join(legacy, 'project.json'))).toBe(true);
  });

  it.each(['missing', 'wrong schema', 'non-text ID', 'linked record', 'oversized record'])('does not offer a .archive folder with a %s record for deletion', record => {
    ok(archive(...yes));
    const legacy = join(repo, '.archive');
    mkdirSync(legacy);
    const valid = '{"schema":1,"project_id":"test"}';
    const meta = join(legacy, 'project.json');
    if (record === 'linked record') {
      writeFileSync(join(root, 'foreign.json'), valid);
      symlinkSync(join(root, 'foreign.json'), meta);
    } else if (record === 'wrong schema') writeFileSync(meta, '{"schema":2,"project_id":"test"}');
    else if (record === 'non-text ID') writeFileSync(meta, '{"schema":1,"project_id":1}');
    else if (record === 'oversized record') writeFileSync(meta, valid.padEnd(64 * 1024 + 1));
    const off = archive(...no);
    expect(stored().projects[key()]?.state).toBe('no');
    expect(off.status).toBe(record === 'missing' ? 0 : 1);
    expect(off.stdout).not.toContain(legacy);
    rmSync(join(devflow, 'archive', VERSION, 'bin.js'));
    const manual = archiveWith(purge, { terminal: true, input: 'yes\n', runtime: 'missing' });
    expect(manual.status).toBe(1);
    expect(manual.stderr).toContain(join(repo, '.git', 'archive-store'));
    expect(manual.stderr).not.toContain(legacy);
    expect(existsSync(legacy)).toBe(true);
  });

  it('names each store with its size and the delete command at a machine disable', () => {
    const other = makeRepo('other');
    ok(archive(...yes));
    ok(archiveWith(yes, { cwd: other }));
    writeFileSync(join(other, '.git', 'archive-store', 'data'), '123');
    const off = archive('--disable');
    ok(off);
    const lines = off.stdout.split('\n').filter(line => line.includes('The store stays:'));
    expect(lines).toHaveLength(2);
    for (const [folder, size] of [[repo, 7], [other, 3]] as const) {
      const line = lines.find(text => text.includes(`${join(folder, '.git', 'archive-store')}, ${RECORD_BYTES + size} bytes`));
      expect(line, folder).toContain('devflow archive --purge --project');
    }
  });

  it('gives exit code 1 when uninstall can not clean up a project, and 0 on a good retry', () => {
    mkdirSync(join(home, '.claude'));
    ok(run([...init, '--archive']));
    const failure = join(repo, '.git', 'fail-cleanup');
    writeFileSync(failure, '');
    expect(run(['uninstall', '--keep-docs', '--yes']).status).toBe(1);
    for (const kept of [consentFile, join(devflow, 'scripts', 'archive.mjs'), join(devflow, 'archive', VERSION, 'bin.js')]) {
      expect(existsSync(kept), kept).toBe(true);
    }
    rmSync(failure);
    ok(run(['uninstall', '--keep-docs', '--yes']));
    expect(existsSync(join(devflow, 'scripts', 'archive.mjs'))).toBe(false);
  });

  function writeStoreFormat(format: 1 | 2): string {
    const db = join(key(), 'archive-store', 'curation', 'curation.db');
    mkdirSync(dirname(db), { recursive: true });
    const header = Buffer.alloc(100);
    header.write('SQLite format 3\0');
    header.writeUInt32BE(format, 60);
    writeFileSync(db, header);
    return db;
  }

  const installedBin = (version = VERSION): string => join(devflow, 'archive', version, 'bin.js');
  const manualCommand = (version: string): string => `ARCHIVE_CONSENT_FILE='${consentFile}' npx @dean0x/archive@${version} uninstall`;

  const missingSavedCopy = [
    { missing: 'bin.js', wholeCopy: false },
    { missing: 'version folder', wholeCopy: true },
  ];

  it.each(missingSavedCopy)('leaves consent unchanged on a refused enable for an unlisted project without its saved $missing', ({ wholeCopy }) => {
    seedSavedArchive('0.5.0', true);
    const bin = installedBin('0.5.0');
    rmSync(wholeCopy ? dirname(bin) : bin, { recursive: wholeCopy });
    writePackage(VERSION);
    const unlisted = makeRepo('unlisted');
    expect(stored().projects[join(unlisted, '.git')]).toBeUndefined();
    const before = readFileSync(consentFile);
    const callCount = calls().length;

    const enable = archiveWith(yes, { cwd: unlisted });

    expect(readFileSync(consentFile).equals(before), 'consent changed').toBe(true);
    expect(enable.status).toBe(1);
    expect(keptLines(enable)).toHaveLength(1);
    expect(out(enable)).not.toContain('Parts go to Claude to write lessons.');
    expect(calls()).toHaveLength(callCount);
  });

  it.each(missingSavedCopy)('keeps the newer selection and saves the off without its saved $missing', ({ wholeCopy }) => {
    seedSavedArchive('0.5.0', true);
    const bin = installedBin('0.5.0');
    rmSync(wholeCopy ? dirname(bin) : bin, { recursive: wholeCopy });
    writePackage(VERSION);
    const before = calls();

    const off = archive(...no);

    expect(off.status).toBe(1);
    expect(out(off)).toContain(manualCommand('0.5.0'));
    expect(stored()).toMatchObject({ bundle: '0.5.0', projects: { [key()]: { state: 'no' } } });
    expect(calls()).toEqual(before);
  });

  it.each([
    { args: ['archive', ...no], state: 'no', removeStore: false },
    { args: ['archive', ...purge], state: 'no', removeStore: true },
    { args: ['archive', '--disable'], state: 'off', removeStore: false },
    { args: ['uninstall', '--keep-docs', '--yes'], state: 'off', removeStore: false },
  ])('uses the packaged Archive for $args when the saved start file is gone', ({ args, state, removeStore }) => {
    mkdirSync(join(home, '.claude'));
    ok(args[0] === 'uninstall' ? run([...init, '--archive']) : archive(...yes));
    rmSync(installedBin());
    writePackage('0.4.0');
    const data = join(key(), 'archive-store', 'data');
    const before = readFileSync(data);
    const callCount = calls().length;

    const off = run(args, removeStore ? { terminal: true, input: 'yes\n' } : undefined);

    ok(off);
    expect(calls().slice(callCount)).toEqual([{
      args: removeStore ? ['uninstall', '--purge'] : ['uninstall'], state, cwd: repo, file: consentFile, version: '0.4.0',
    }]);
    expect(stored()).toMatchObject({ bundle: VERSION, projects: { [key()]: { state } } });
    expect(existsSync(hooks())).toBe(false);
    if (removeStore) expect(existsSync(dirname(data))).toBe(false);
    else expect(readFileSync(data).equals(before), 'store data changed').toBe(true);
  });

  it('uses the new Archive for one format 2 store and keeps other projects on', () => {
    const other = makeRepo('other');
    ok(archive('--enable'));
    ok(archiveWith(yes, { cwd: other }));
    writeStoreFormat(2);
    writePackage('0.4.0');
    const previous = stored().projects[join(other, '.git')];

    const off = archive(...no);

    ok(off);
    expect(calls().at(-1)).toMatchObject({ args: ['uninstall'], version: '0.4.0' });
    expect(stored()).toMatchObject({ all: true, bundle: VERSION, projects: { [key()]: { state: 'no' }, [join(other, '.git')]: previous } });
    expect(existsSync(join(other, '.git', 'archive-test-hooks'))).toBe(true);
  });

  it('uses the saved Archive for a format 1 store when it can read the store', () => {
    ok(archive(...yes));
    writeStoreFormat(1);
    writePackage('0.4.0');

    const off = archive(...no);

    ok(off);
    expect(existsSync(installedBin('0.4.0'))).toBe(false);
    expect(calls().at(-1)).toMatchObject({ args: ['uninstall'], version: VERSION });
  });

  it('saves off with manual steps when no package is available and finishes on retry', () => {
    ok(archive(...yes));
    rmSync(installedBin());
    const before = calls();
    const resolutionLog = join(root, 'resolution');

    const off = archiveWith(no, { runtime: 'missing', resolutionLog });

    expect(off.status).toBe(1);
    expect(readFileSync(resolutionLog, 'utf8')).toBe('no\n');
    expect(out(off)).toContain(manualCommand(VERSION));
    expect(stored().projects[key()]?.state).toBe('no');
    expect(calls()).toEqual(before);
    ok(archive(...no));
    expect(existsSync(hooks())).toBe(false);
  });

  it.each(['0.2.5', '0.4.0'])('gives only the retry error if the store changes while it checks Archive %s', version => {
    ok(archive(...yes));
    writeStoreFormat(2);
    writePackage(version);
    const record = join(key(), 'archive-store', 'project.json');
    const before = calls();

    const result = archiveWith(no, { recordAtResolution: record });

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(`Archive cleanup stopped for ${repo}. The project or archive consent changed. Run the command again.\n`);
    expect(result.stdout).toBe('');
    expect(stored().projects[key()]?.state).toBe('no');
    expect(calls()).toEqual(before);
  });

  it.each([false, true])('cleans up through a link above HOME only (link below HOME: %s)', linkedScripts => {
    ok(archive(...yes));
    const alias = join(root, 'parent-link');
    symlinkSync(root, alias);
    const scripts = join(devflow, 'scripts');
    if (linkedScripts) {
      const moved = join(home, 'moved-scripts');
      renameSync(scripts, moved);
      symlinkSync(moved, scripts);
    }
    const before = calls().length;

    const result = archiveWith(no, { home: join(alias, 'home') });

    expect(stored().projects[key()]?.state).toBe('no');
    expect(result.status, out(result)).toBe(linkedScripts ? 1 : 0);
    if (linkedScripts) expect(out(result)).toContain('The installed archive launcher is not available.');
    expect(existsSync(hooks())).toBe(linkedScripts);
    expect(calls().slice(before).map(call => call.args)).toEqual(linkedScripts ? [] : [['uninstall']]);
  });

  it('saves off with manual steps when DevFlow cannot check the archive store', () => {
    ok(archive(...yes));
    writeFileSync(join(key(), 'archive-store', 'project.json'), '{');
    const before = calls();

    const off = archive(...no);

    expect(off.status).toBe(1);
    expect(out(off)).toContain(manualCommand(VERSION));
    expect(stored().projects[key()]?.state).toBe('no');
    expect(calls()).toEqual(before);
  });

  it('does not purge with the packaged Archive until a terminal user types yes', () => {
    ok(archive(...yes));
    rmSync(installedBin());
    writePackage('0.4.0');
    const before = calls();
    expect(archiveWith(purge, { input: 'yes\n' }).status).toBe(1);
    expect(archiveWith(purge, { terminal: true, input: 'no\n' }).status).toBe(1);
    expect(calls()).toEqual(before);
    expect(stored().projects[key()]?.state).toBe('on');
    expect(existsSync(installedBin('0.4.0'))).toBe(false);

    ok(archiveWith(purge, { terminal: true, input: 'yes\n' }));

    expect(calls().at(-1)).toMatchObject({ args: ['uninstall', '--purge'], state: 'no' });
  });

  it.each(['prompt', 'copy'] as const)('keeps a replacement store after a yes for the first store (%s)', replaceStore => {
    ok(archive(...yes));
    rmSync(installedBin());
    writePackage('0.4.0');
    const store = join(key(), 'archive-store');
    const next = join(key(), 'next-store');
    cpSync(store, next, { recursive: true });
    writeFileSync(join(next, 'data'), 'replacement data');
    const files = ['project.json', 'data', 'undo.json'];
    const before = files.map(file => readFileSync(join(next, file)));
    const previousCalls = calls();

    const result = archiveWith(purge, { terminal: true, input: 'yes\n', replaceStore });

    expect(result.status, out(result)).toBe(1);
    expect(files.map(file => readFileSync(join(store, file)))).toEqual(before);
    expect(calls()).toEqual(previousCalls);
    expect(result.stderr).toContain('Leave all stores in place.');
    expect(out(result)).not.toMatch(/by hand| uninstall|devflow archive --purge/);
  });

  it.each([
    { problem: 'the launcher is old', args: no },
    { problem: 'the launcher is old', args: purge },
    { problem: 'the copy fails', args: purge },
  ])('gives manual steps for $args when $problem', ({ problem, args }) => {
    ok(archive(...yes));
    writeStoreFormat(2);
    writePackage('0.4.0');
    if (problem === 'the launcher is old') {
      writeFileSync(join(devflow, 'scripts', 'archive.mjs'), `import '../archive/${VERSION}/bin.js';`);
    } else {
      mkdirSync(join(modules, '@dean0x', 'archive', 'dist', 'extra'));
    }
    const before = calls();
    const store = join(key(), 'archive-store');

    const off = archiveWith(args, { terminal: true, input: 'yes\n' });

    expect(off.status).toBe(1);
    expect(out(off)).toContain(manualCommand('0.4.0'));
    expect(stored().projects[key()]?.state).toBe('no');
    expect(calls()).toEqual(before);
    expect(existsSync(store)).toBe(true);
    if (args.includes('--purge')) expect(off.stderr).toContain(`Delete only the store at ${store} by hand.`);
  });

  it('gives an unpinned manual command when the available Archive cannot read the store', () => {
    ok(archive(...yes));
    writeStoreFormat(2);
    const before = calls();

    const result = archive(...no);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('npx @dean0x/archive uninstall');
    expect(result.stdout).not.toContain(manualCommand(VERSION));
    expect(calls()).toEqual(before);
  });

  it('prints the format change before manual cleanup with a newer Archive', () => {
    ok(archive(...yes));
    writeStoreFormat(1);
    rmSync(installedBin());
    writePackage('0.4.0');
    writeFileSync(join(devflow, 'scripts', 'archive.mjs'), `import '../archive/${VERSION}/bin.js';`);
    const before = calls();

    const result = archive(...no);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(manualCommand('0.4.0'));
    const notice = 'format 1 to format 2';
    expect(result.stdout.split(notice)).toHaveLength(2);
    expect(result.stdout.indexOf(notice)).toBeLessThan(result.stdout.indexOf(manualCommand('0.4.0')));
    expect(calls()).toEqual(before);
  });

  it('warns before the new Archive cleans a format 1 store and accepts a later yes on format 2', () => {
    ok(archive(...yes));
    const db = writeStoreFormat(1);
    rmSync(installedBin());
    writePackage('0.4.0');
    const log = join(home, 'cleanup-order');
    writeFileSync(log, '');

    const off = archive(...no);

    ok(off);
    expect(readFileSync(log, 'utf8')).toBe('format notice\ncleanup call\n');
    expect(readFileSync(db).readUInt32BE(60)).toBe(2);
    ok(archive(...yes));
    expect(stored()).toMatchObject({ bundle: '0.4.0', projects: { [key()]: { state: 'on' } } });
  });

  it('reports retained data and only purges after a terminal yes', () => {
    ok(archive(...yes));
    const off = archive(...no);
    ok(off);
    expect(out(off)).toContain(`The store stays: ${join(repo, '.git', 'archive-store')}, ${RECORD_BYTES + 7} bytes.`);
    expect(out(off)).toContain('devflow archive --purge --project');
    expect(archiveWith(purge, { input: 'yes\n' }).status).toBe(1);
    expect(archiveWith(purge, { terminal: true, input: 'no\n' }).status).toBe(1);
    expect(calls().at(-1)?.args).toEqual(['uninstall']);
    ok(archiveWith(purge, { terminal: true, input: 'yes\n' }));
    expect(calls().at(-1)?.args).toEqual(['uninstall', '--purge']);
    expect(calls().at(-1)?.state).toBe('no');
    expect(existsSync(join(repo, '.git', 'archive-store'))).toBe(false);
  });

  it.each(['newer store format', 'invalid consent'])('limits manual purge to the confirmed store with %s', condition => {
    ok(archive(...yes));
    const store = join(key(), 'archive-store');
    const legacy = join(repo, '.archive');
    mkdirSync(legacy);
    writeFileSync(join(legacy, 'project.json'), JSON.stringify(PROJECT_RECORD));
    if (condition === 'invalid consent') writeFileSync(consentFile, '{}');
    else writeStoreFormat(2);

    const result = archiveWith(purge, { terminal: true, input: 'yes\n' });

    expect(result.status).toBe(1);
    expect(result.stdout.split('type yes: ')[0]).toContain(`Store for this purge: ${store},`);
    expect(result.stdout).toContain('The older store in .archive/ stays.');
    expect(result.stderr).toBe(`Unified long-term memory could not complete the purge. Delete only the store at ${store} by hand.\n`);
    expect(readFileSync(join(legacy, 'project.json'), 'utf8')).toBe(JSON.stringify(PROJECT_RECORD));
  });

  it.each(['managed', 'no anchor', 'stand-alone'])('checks the only older store before manual purge (%s)', kind => {
    const older = join(repo, '.archive');
    mkdirSync(older);
    writeFileSync(join(older, 'project.json'), kind === 'stand-alone' ? JSON.stringify(PROJECT_RECORD) : MANAGED_RECORD);
    if (kind !== 'no anchor') writeFileSync(join(key(), 'archive-anchor'), PROJECT_RECORD.project_id, { mode: 0o600 });

    const result = archiveWith(purge, { terminal: true, input: 'yes\n' });

    expect(result.status).toBe(kind === 'stand-alone' ? 0 : 1);
    if (kind === 'managed') expect(result.stderr).toContain(`Delete only the store at ${older} by hand.`);
    else expect(out(result)).not.toMatch(/delete .*store/i);
    expect(calls()).toEqual([]);
    expect(existsSync(join(older, 'project.json'))).toBe(true);
  });

  it('does not suggest deletion if the confirmed store becomes stand-alone', () => {
    ok(archive(...yes));
    writeStoreFormat(2);
    const record = join(key(), 'archive-store', 'project.json');
    const before = calls();

    const result = archiveWith(purge, { terminal: true, input: 'yes\n', recordAtResolution: record });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Store for this purge:');
    expect(result.stderr).toContain('Leave all stores in place.');
    expect(result.stderr).not.toContain('by hand');
    expect(result.stdout).not.toContain(' uninstall');
    expect(calls()).toEqual(before);
  });

  it('keeps the only stand-alone store when the consent file is invalid', () => {
    ok(archive(...yes));
    const store = writeStore(false);
    writeFileSync(consentFile, '{}');
    const before = calls();

    const result = archiveWith(purge, { terminal: true, input: 'yes\n' });

    expect(result.status).toBe(1);
    expect(out(result)).toContain('Leave all stores in place.');
    expect(out(result)).not.toMatch(/delete .*store/i);
    expect(calls()).toEqual(before);
    expect(readFileSync(join(store, 'data'), 'utf8')).toBe('1234567');
  });

  it.each(['missing consent', 'invalid consent', 'missing bin'])('gives manual purge instructions with %s', condition => {
    ok(archive(...yes));
    const store = join(repo, '.git', 'archive-store');
    if (condition === 'missing consent') rmSync(consentFile);
    else if (condition === 'invalid consent') writeFileSync(consentFile, '{}');
    else rmSync(join(devflow, 'archive', VERSION, 'bin.js'));
    const refused = archiveWith(purge, { terminal: true, input: 'no\n' });
    expect(refused.status).toBe(1);
    if (condition === 'missing bin') expect(stored().projects[join(repo, '.git')]?.state).toBe('on');
    const result = archiveWith(purge, { terminal: true, input: 'yes\n', runtime: 'missing' });
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(`Unified long-term memory could not complete the purge. Delete only the store at ${store} by hand.\n`);
    if (condition === 'missing bin') expect(stored().projects[join(repo, '.git')]?.state).toBe('no');
    expect(readFileSync(join(store, 'data'), 'utf8')).toBe('1234567');
    expect(calls().map(call => call.args[0])).toEqual(['init', 'doctor']);
  });

  const init = ['init', '--recommended', '--no-ambient', '--no-memory', '--no-curation', '--no-knowledge', '--no-rules'];

  it.each(CLAUDE_CASES)('reports the Claude Code condition for $mode in enable, init and status', ({ mode, initStatus, message, doctor }) => {
    mkdirSync(join(home, '.claude'));
    const invocations = [
      { args: ['archive', '--enable'], status: initStatus },
      { args: [...init, '--archive'], status: 0 },
      { args: ['archive', '--status'], status: 0 },
    ];
    for (const { args, status } of invocations) {
      const result = run(args, { mode });
      expect(result.status, args.join(' ')).toBe(status);
      expect(result.stderr.split('\n').filter(line => line.startsWith('Unified long-term memory ') && line.includes('Claude Code')), args.join(' '))
        .toEqual(message === undefined ? [] : [message]);
      if (args.includes('--status')) expect(result.stdout).toContain(doctor);
      if (args[0] === 'init') {
        expect(result.stdout).toContain(OTHER_PROJECTS);
        if (message === undefined) {
          expect(result.stdout).toContain(PROJECT_READY);
          expect(result.stdout.indexOf(PROJECT_READY)).toBeGreaterThan(result.stdout.indexOf('initialized'));
        } else {
          expect(result.stdout).not.toContain(PROJECT_READY);
        }
      } else {
        expect(result.stdout).not.toContain(OTHER_PROJECTS);
      }
      expect(stored()).toMatchObject({ all: true, projects: { [join(repo, '.git')]: { state: 'on' } } });
    }
  });

  it.each(['other-not-found', 'claude-invalid-code', 'claude-invalid-shape'])('does not infer a Claude Code issue from %s', mode => {
    const enable = archiveWith(['--enable'], { mode });
    expect(enable.status).toBe(mode === 'other-not-found' ? 1 : 0);
    expect(enable.stderr).not.toContain('Claude Code');
    const report = archiveWith(['--status'], { mode });
    ok(report);
    expect(report.stderr).toBe('');
  });

  it('sets up after the managed config write and keeps consent on re-init', () => {
    const config = join(repo, '.devflow', 'config.json');
    mkdirSync(join(home, '.claude'));
    const enabled = run([...init, '--archive']);
    ok(enabled);
    expect(out(enabled)).toContain('One memory for all your Claude Code sessions.');
    expect(out(enabled)).toContain('for all Git projects. Parts go to Claude to write lessons.');
    expect(calls()).toEqual([
      { args: ['init', '--curator-model', 'claude-haiku-5-5'], cwd: repo, state: 'on', file: consentFile, version: VERSION },
      { args: ['doctor'], cwd: repo, state: 'on', file: consentFile, version: VERSION },
    ]);
    const before = readFileSync(consentFile, 'utf8');
    ok(run([...init, '--archive']));
    expect(readFileSync(consentFile, 'utf8')).toBe(before);
    const off = run([...init, '--no-archive']);
    ok(off);
    expect(stored()).toMatchObject({ all: false, projects: { [join(repo, '.git')]: { state: 'off' } } });
    expect(calls().at(-1)?.args).toEqual(['uninstall']);
    expect(out(off)).toContain('The store stays:');
    expect(out(off)).not.toContain('Restore features.curation manually');
    expect(JSON.parse(readFileSync(config, 'utf8')).features?.curation).toBeUndefined();
    expect(existsSync(join(repo, '.git', 'archive-store', 'data'))).toBe(true);
  });

  it.each(['off-during-setup', 'off-during-failed-setup'])('undoes project enable for %s', mode => {
    const result = archiveWith(yes, { mode });
    expect(result.status).toBe(1);
    expect(out(result)).toContain('Unified long-term memory was turned off during the setup.');
    expect(calls().map(call => call.args[0])).toEqual(['init', 'uninstall']);
    expect(stored().projects[join(repo, '.git')]?.state).toBe('off');
    expect(existsSync(join(repo, '.git', 'archive-test-hooks'))).toBe(false);
  });

  it('saves machine off before the install checks the Claude Code directory', () => {
    ok(archive('--enable'));
    const result = run([...init, '--no-archive']);
    expect(result.status).toBe(1);
    expect(stored().all).toBe(false);
  });

  it.each(['full', 'HUD-only'].flatMap(mode => [
    { mode, saved: VERSION, packaged: '2.0.0' },
    { mode, saved: '2.0.0', packaged: VERSION },
  ]))('keeps the saved version when $saved to $packaged has unknown terms ($mode)', ({ mode, saved, packaged }) => {
    mkdirSync(join(home, '.claude'));
    writePackage(saved);
    ok(archive(...yes));
    const before = readFileSync(consentFile, 'utf8');
    writePackage(packaged);
    ok(run(mode === 'full' ? init : ['init', '--hud-only']));
    expect(stored().bundle).toBe(saved);
    expect(readFileSync(consentFile, 'utf8')).toBe(before);
    expect(existsSync(join(devflow, 'archive', packaged))).toBe(false);
  });

  const passiveInitModes = [
    { mode: 'full', args: ['init'] },
    { mode: 'Recommended', args: init },
    { mode: 'plugin', args: ['init', '--plugin', 'code-review'] },
    { mode: 'HUD-only', args: ['init', '--hud-only'] },
  ];
  const passiveInitMatrix = passiveInitModes.flatMap(mode => [false, true].map(terminal => ({ ...mode, terminal })));
  const initModes: { mode: string; args: string[]; wizard?: string }[] = [
    ...passiveInitModes,
    { mode: 'archive flag', args: [...init, '--archive'] },
    { mode: 'Customize', args: ['init', '--customize'], wizard: 'advanced' },
  ];

  function seedSavedArchive(bundle: string, all: boolean) {
    mkdirSync(join(home, '.claude'));
    writePackage(bundle);
    ok(archive('--enable'));
    const prior = { ...stored(), all, v: 1, bundle };
    writeFileSync(consentFile, JSON.stringify(prior));
    return prior;
  }

  const keptLines = (result: ReturnType<typeof run>) => stripVTControlCharacters(out(result)).split('\n')
    .flatMap(line => {
      const start = line.search(/Unified long-term memory (?:keeps Archive|stays off\. The saved version)/u);
      return start < 0 ? [] : [line.slice(start).trimEnd()];
    });

  it.each(initModes)('keeps lower terms without a question or a new yes in $mode', ({ args, wizard }) => {
    seedSavedArchive('0.4.0', true);
    writePackage('0.2.5');
    const before = readFileSync(consentFile);
    const callsBefore = calls().length;
    const result = run(args, { wizard });
    ok(result);
    expect(keptLines(result)).toEqual([
      'Unified long-term memory keeps Archive 0.4.0. This DevFlow has the older Archive 0.2.5. To update DevFlow: npx devflow-kit@latest init',
    ]);
    expect(out(result).split('npx devflow-kit@latest init')).toHaveLength(2);
    expect(out(result)).not.toContain('Turn on Unified long-term memory?');
    expect(out(result)).not.toContain('Parts go to Claude to write lessons.');
    expect(readFileSync(consentFile).equals(before)).toBe(true);
    expect(calls()).toHaveLength(callsBefore);
  });

  it.each([yes, ['--enable']].flatMap(args => [
    { args, saved: '0.4.0', packaged: VERSION, reason: `the older Archive ${VERSION}` },
    { args, saved: VERSION, packaged: '0.3.0', reason: 'does not know if both have the same limits' },
  ]))('refuses $args from $saved to $packaged before showing the terms', ({ args, saved, packaged, reason }) => {
    seedSavedArchive(saved, true);
    writePackage(packaged);
    const before = readFileSync(consentFile);
    const callsBefore = calls().length;

    const result = archive(...args);

    expect(result.status).toBe(1);
    expect(keptLines(result)).toHaveLength(1);
    expect(out(result)).toContain(reason);
    expect(out(result)).toContain('npx devflow-kit@latest init');
    expect(out(result)).not.toContain('Parts go to Claude to write lessons.');
    expect(readFileSync(consentFile)).toEqual(before);
    expect(existsSync(join(devflow, 'archive', packaged))).toBe(false);
    expect(calls()).toHaveLength(callsBefore);
  });

  it.each(['available', 'missing'].flatMap(runtime => [
    { args: ['--status'], runtime }, { args: ['--status', '--project'], runtime },
  ]))('shows the saved and packaged versions on $args with the package $runtime', ({ args, runtime }) => {
    seedSavedArchive('0.4.0', true);
    writePackage(VERSION);

    const result = archiveWith(args, { runtime });

    ok(result);
    expect(out(result)).toContain('Saved Archive version: 0.4.0');
    expect(out(result)).toContain(`Packaged Archive version: ${runtime === 'missing' ? 'not available' : VERSION}`);
  });

  it.each(passiveInitMatrix)(
    'updates only the version when terms are higher in $mode (terminal: $terminal)', ({ args, terminal }) => {
      const prior = seedSavedArchive('0.2.5', true);
      const other = join(makeRepo('other'), '.git');
      const stopped = { ...prior, projects: { ...prior.projects, [other]: { ...prior.projects[key()], state: 'off' } } };
      writeFileSync(consentFile, JSON.stringify(stopped));
      writePackage('0.4.0');
      const result = run(args, { terminal, wizard: terminal ? 'recommended' : undefined });
      ok(result);
      expect(out(result)).not.toContain('Turn on Unified long-term memory?');
      expect(out(result)).not.toContain('Parts go to Claude to write lessons.');
      expect(stored()).toEqual({ ...stopped, bundle: '0.4.0' });
    },
  );

  it.each(passiveInitMatrix)('keeps consent unchanged with all projects off in $mode (terminal: $terminal)', ({ args, terminal }) => {
    const prior = seedSavedArchive(VERSION, false);
    const stopped = { ...prior, projects: { [key()]: { ...prior.projects[key()], state: 'off' } } };
    const before = Buffer.from(JSON.stringify(stopped));
    writeFileSync(consentFile, before);
    writePackage('0.4.0');

    ok(run(args, { terminal, wizard: terminal ? 'recommended' : undefined }));

    expect(readFileSync(consentFile).equals(before), 'consent changed').toBe(true);
  });

  it('turns on the machine with --archive when only a project is on and the packaged terms fit', () => {
    const prior = seedSavedArchive('0.2.5', false);
    writePackage('0.4.0');
    const result = run([...init, '--archive']);
    ok(result);
    expect(stored()).toEqual({ ...prior, all: true, bundle: '0.4.0' });
  });

  it.each([['0.2.3', '0.2.5'], ['0.2.5', '0.4.0']])(
    'asks in Customize and keeps %s on No when packaged %s has fitting terms', (saved, packaged) => {
      seedSavedArchive(saved, true);
      writePackage(packaged);
      const result = run(['init', '--customize'], { wizard: 'advanced', archiveAnswer: 'no' });
      ok(result);
      expect(out(result)).toContain('Turn on Unified long-term memory?');
      expect(out(result)).toContain('Current setting: on');
      expect(stored()).toMatchObject({ all: false, bundle: saved });
    },
  );

  it.each([
    ['0.4.0', 'This DevFlow has the older Archive 0.2.5.'],
    ['0.3.0', 'This DevFlow has Archive 0.2.5 and does not know if both have the same limits.'],
  ])('explains why --archive stays off with saved %s', (saved, reason) => {
    const prior = seedSavedArchive(saved, false);
    writeFileSync(consentFile, JSON.stringify({ ...prior, projects: {} }));
    writePackage('0.2.5');
    const before = readFileSync(consentFile);
    const result = run([...init, '--archive']);
    ok(result);
    expect(keptLines(result)).toEqual([
      `Unified long-term memory stays off. The saved version is Archive ${saved}. ${reason} To update DevFlow: npx devflow-kit@latest init`,
    ]);
    expect(out(result)).not.toContain('Parts go to Claude to write lessons.');
    expect(out(result)).not.toContain('To turn it on: npx devflow-kit archive --enable');
    expect(readFileSync(consentFile).equals(before)).toBe(true);
  });

  it.each(['0.2.5', '0.3.0', '0.5.0'])('keeps off without a terms notice or a repeat question from %s', saved => {
    const prior = seedSavedArchive(saved, true);
    writeFileSync(consentFile, JSON.stringify({ ...prior, all: false, projects: {} }));
    const before = readFileSync(consentFile);
    writePackage(saved === '0.2.5' ? '0.4.0' : '0.2.5');
    const first = run(init);
    ok(first);
    const repeat = run(['init'], { wizard: 'advanced' });
    ok(repeat);
    for (const result of [first, repeat]) {
      expect(keptLines(result)).toEqual([]);
      expect(out(result)).not.toContain('Turn on Unified long-term memory?');
      expect(out(result)).not.toContain('Parts go to Claude to write lessons.');
    }
    expect(readFileSync(consentFile).equals(before)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(devflow, 'manifest.json'), 'utf8'));
    expect(manifest.knownSettings.archive).toBeDefined();
  });

  it.each(passiveInitModes)('reports damaged saved Archive and unknown terms on one line in $mode', ({ args }) => {
    seedSavedArchive('0.3.0', true);
    rmSync(join(devflow, 'archive', '0.3.0', 'bin.js'));
    writePackage('0.2.5');
    const result = run(args);
    ok(result);
    expect(keptLines(result)).toEqual([
      'Unified long-term memory keeps Archive 0.3.0. The saved copy is damaged. This DevFlow has Archive 0.2.5 and does not know if both have the same limits. To update DevFlow: npx devflow-kit@latest init',
    ]);
  });

  it('keeps the saved Archive when reset requests archive with lower terms', () => {
    seedSavedArchive('0.4.0', true);
    writePackage(VERSION);
    const before = readFileSync(consentFile);

    const result = run([...init, '--reset', '--archive']);

    ok(result);
    expect(keptLines(result)).toHaveLength(1);
    expect(keptLines(result)[0]).toContain('To update DevFlow: npx devflow-kit@latest init');
    expect(out(result)).not.toContain('Parts go to Claude to write lessons.');
    expect(readFileSync(consentFile)).toEqual(before);
  });

  it('gives one update notice when higher terms are saved during init', () => {
    const newer = seedSavedArchive('0.4.0', true);
    writePackage(VERSION);
    writeFileSync(consentFile, JSON.stringify({ ...newer, bundle: VERSION }));
    const before = calls();

    const result = run([...init, '--archive', '--verbose'], {
      terminal: true, wizard: 'recommended', consentAtInstall: JSON.stringify(newer),
    });

    ok(result);
    expect(stored()).toEqual(newer);
    expect(calls()).toEqual(before);
    expect(keptLines(result)).toEqual([
      'Unified long-term memory keeps Archive 0.4.0. This DevFlow has the older Archive 0.2.5. To update DevFlow: npx devflow-kit@latest init',
    ]);
  });

  it.each(['--no-archive', '--reset'])('turns off the saved Archive with %s even when the packaged terms are lower', flag => {
    seedSavedArchive('0.4.0', true);
    writePackage('0.2.5');
    const result = run([...init, flag]);
    ok(result);
    expect(stored()).toMatchObject({ all: false, bundle: '0.4.0' });
    expect(keptLines(result)).toEqual([]);
  });

  it('leaves invalid consent byte for byte on HUD-only init', () => {
    seedSavedArchive('0.4.0', true);
    writeFileSync(consentFile, '{');
    const result = run(['init', '--hud-only']);
    ok(result);
    expect(readFileSync(consentFile, 'utf8')).toBe('{');
  });

  it('keeps the saved bundle after a committed project refusal', () => {
    seedSavedArchive('0.4.0', true);
    writePackage('0.2.5');
    mkdirSync(join(repo, '.devflow'), { recursive: true });
    writeFileSync(join(repo, '.devflow', 'project.json'), '{"features":{"curation":false}}');
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Team setting');
    const refused = archive(...yes);
    expect(refused.status).toBe(1);
    expect(keptLines(refused)).toHaveLength(1);
    expect(stored().projects[key()]?.state).toBe('on');

    const start = spawnSync(process.execPath, [join(devflow, 'scripts', 'archive-start.cjs'), devflow, repo, key()], {
      cwd: repo, env: sandboxEnv(home), timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });

    expect(start.status, start.stderr.toString()).toBe(0);
    expect(stored()).toMatchObject({ bundle: '0.4.0', projects: { [key()]: { state: 'no' } } });
  });

  it('completes init without a promise of storage after an off during setup', () => {
    mkdirSync(join(home, '.claude'));
    const result = run([...init, '--archive'], { mode: 'off-during-setup' });
    ok(result);
    expect(out(result)).toContain('Unified long-term memory was turned off during the setup.');
    expect(result.stdout).not.toContain(PROJECT_READY);
    expect(result.stdout).not.toContain(OTHER_PROJECTS);
    expect(existsSync(join(repo, '.git', 'archive-test-hooks'))).toBe(false);
  });

  it('reports only other projects when setup is busy', () => {
    mkdirSync(join(home, '.claude'));
    const result = run([...init, '--archive'], { mode: 'busy' });
    ok(result);
    expect(result.stdout).toContain('Setup for Unified long-term memory is busy.');
    expect(result.stdout).toContain(OTHER_PROJECTS);
    expect(result.stdout).not.toContain(PROJECT_READY);
    expect(calls().map(call => call.args[0])).toEqual(['init']);
  });

  it('reports only other projects when this project has a stored no', () => {
    ok(archive('--enable'));
    ok(archive(...no));
    mkdirSync(join(home, '.claude'));
    const result = run([...init, '--archive']);
    ok(result);
    expect(result.stdout).toContain('Unified long-term memory has no consent for this project.');
    expect(result.stdout).toContain(OTHER_PROJECTS);
    expect(result.stdout).not.toContain(PROJECT_READY);
    expect(stored().projects[join(repo, '.git')]?.state).toBe('no');
  });

  it('installs devflow when archive setup fails', () => {
    mkdirSync(join(home, '.claude'));
    const result = run([...init, '--archive'], { mode: 'git-failed' });
    ok(result);
    expect(out(result)).toContain('Archive setup stopped');
    expect(out(result)).toContain('GIT_FAILED');
    expect(result.stdout).toContain(OTHER_PROJECTS);
    expect(result.stdout).not.toContain(PROJECT_READY);
    expect(existsSync(join(devflow, 'manifest.json'))).toBe(true);
  });

  it('promises no storage when init cannot save the consent', () => {
    mkdirSync(join(home, '.claude'));
    mkdirSync(devflow, { recursive: true });
    const target = join(root, 'elsewhere');
    mkdirSync(target);
    symlinkSync(target, join(devflow, 'archive'), 'dir');
    const result = run([...init, '--archive']);
    ok(result);
    expect(out(result)).toContain('Replace the symbolic link at');
    expect(result.stdout).not.toContain(OTHER_PROJECTS);
    expect(existsSync(consentFile)).toBe(false);
    expect(existsSync(join(devflow, 'manifest.json'))).toBe(true);
  });

  it('keeps the current project off when its committed settings forbid the archive', () => {
    mkdirSync(join(home, '.claude'));
    mkdirSync(join(repo, '.devflow'));
    writeFileSync(join(repo, '.devflow', 'project.json'), '{"features":{"curation":false}}');
    git(repo, 'add', '-f', '.devflow/project.json');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Team setting');
    const result = run([...init, '--archive']);
    ok(result);
    expect(out(result)).toContain('Committed project settings do not permit Unified long-term memory.');
    expect(result.stdout).toContain(OTHER_PROJECTS);
    expect(result.stdout).not.toContain(PROJECT_READY);
    expect(stored()).toMatchObject({ all: true, projects: { [join(repo, '.git')]: { state: 'no' } } });
    expect(calls()).toEqual([]);
  });

  it('names the old folders and the loss with a deleted clone in the output of disable and uninstall', () => {
    const oldEntries = 'Unified long-term memory never deletes the old decisions and pitfalls in .devflow/curation/ or .devflow/learning/.';
    const loss = 'Deletion of the clone deletes it too.';
    const other = makeRepo('other');
    mkdirSync(join(home, '.claude'));
    ok(run(init));
    ok(archive('--enable'));
    ok(archiveWith(yes, { cwd: other }));
    for (const args of [['archive', ...no], ['archive', '--disable'], ['uninstall', '--keep-docs', '--yes']]) {
      const result = run(args);
      ok(result);
      expect(out(result).split(oldEntries), args.join(' ')).toHaveLength(2);
      const stores = args.includes('--project') ? 1 : 2;
      expect(out(result).split(loss), args.join(' ')).toHaveLength(stores + 1);
    }
  });

  it('repairs a damaged bundle at init and runs doctor from the repaired copy', () => {
    mkdirSync(join(home, '.claude'));
    ok(archive(...yes));
    const bundle = join(devflow, 'archive', VERSION);
    rmSync(join(bundle, 'bin.js'));
    writeFileSync(join(bundle, 'damage'), 'old bundle');
    ok(run(init));
    const doctor = archive('doctor');
    ok(doctor);
    expect(doctor.stdout).toContain(DOCTOR);
    expect(existsSync(join(bundle, 'damage'))).toBe(false);
  });

  it('names the linked version folder when init tries to update the archive', () => {
    mkdirSync(join(home, '.claude'));
    writePackage('0.2.3');
    ok(archive(...yes));
    const newer = '0.2.5';
    writePackage(newer);
    const target = join(root, 'elsewhere');
    mkdirSync(target);
    const linked = join(devflow, 'archive', newer);
    symlinkSync(target, linked, 'dir');
    const result = run(init);
    ok(result);
    expect(out(result)).toContain(`symbolic link at ${linked}`);
    expect(out(result)).not.toContain('[object Object]');
  });

  it('selects a newer bundle with the same terms without changing consent choices', () => {
    mkdirSync(join(home, '.claude'));
    writePackage('0.2.3');
    ok(archive('--enable'));
    const other = makeRepo('other');
    ok(archiveWith(no, { cwd: other }));
    const before: unknown = JSON.parse(readFileSync(consentFile, 'utf8'));
    const newer = '0.2.5';
    writePackage(newer);
    ok(run(init));
    expect(JSON.parse(readFileSync(consentFile, 'utf8'))).toEqual(Object.assign({}, before, { bundle: newer }));
    expect(existsSync(join(devflow, 'archive', newer, 'bin.js'))).toBe(true);
  });

  it('restores curation after a second init in the project', () => {
    const config = join(repo, '.devflow', 'config.json');
    mkdirSync(join(home, '.claude'));
    ok(run(init));
    const before = JSON.parse(readFileSync(config, 'utf8')) as Record<string, unknown>;
    ok(archive(...yes));
    expect(JSON.parse(readFileSync(config, 'utf8')).features.curation).toBe(false);
    ok(run(init));
    const off = archive(...no);
    ok(off);
    const restored = JSON.parse(readFileSync(config, 'utf8')) as { features?: { curation?: boolean } };
    expect(restored).toMatchObject(before);
    expect(restored.features?.curation).toBeUndefined();
    expect(out(off)).not.toContain('Restore features.curation manually');
  });

  it('reports the manual restore when the first init follows enable', () => {
    const config = join(repo, '.devflow', 'config.json');
    ok(archive(...yes));
    expect(readFileSync(config, 'utf8')).toBe('{"features":{"curation":false}}');
    mkdirSync(join(home, '.claude'));
    ok(run(init));
    const off = archive(...no);
    ok(off);
    expect(out(off)).toContain('Restore features.curation manually. Path: .devflow/config.json');
  });

  it('refuses empty lifecycle answers and retries a busy setup at the next start', () => {
    const silent = archiveWith(yes, { mode: 'silent' });
    expect(silent.status).toBe(1);
    expect(out(silent)).toContain('NO_ANSWER');
    expect(archiveWith(no, { mode: 'silent' }).status).toBe(1);
    const busy = archiveWith(yes, { mode: 'busy' });
    ok(busy);
    expect(out(busy)).toContain('next session start');
  });

  it('lists projects after doctor fails and preserves consent on a temporary Git error', () => {
    const enabled = archiveWith(yes, { mode: 'git-failed' });
    expect(enabled.status).toBe(1);
    expect(out(enabled)).toContain('GIT_FAILED');
    expect(stored().projects[join(repo, '.git')]?.state).toBe('on');
    const saved = readFileSync(consentFile, 'utf8');
    const report = archiveWith(['--status'], { mode: 'git-failed' });
    expect(out(report)).toContain(`${join(repo, '.git')}: on`);
    expect(report.stderr).toMatch(/^curation: GIT_FAILED: .+$/m);
    expect(readFileSync(consentFile, 'utf8')).toBe(saved);
  });

  it.each(['.devflow', '.devflow/archive', `.devflow/archive/${VERSION}`])('names a linked %s and gives one repair sentence', relative => {
    ok(archive(...yes));
    const linked = join(home, relative);
    rmSync(linked, { recursive: true });
    const target = join(root, 'elsewhere');
    mkdirSync(target);
    symlinkSync(target, linked, 'dir');
    for (const args of [yes, ['--status'], ['doctor']]) {
      const result = archive(...args);
      expect(out(result).split('\n').filter(line => line.includes('symbolic link'))).toEqual([
        `Replace the symbolic link at ${linked} with a regular directory to use Unified long-term memory.`,
      ]);
    }
    expect(calls().map(call => call.args[0])).toEqual(['init', 'doctor']);
  });
});
