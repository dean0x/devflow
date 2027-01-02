import fs, { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, parse, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import type { ArchiveConsentModule } from '../../src/core/archive-consent.js';
import { fillArchiveConsent } from './full-consent.js';

const modulePath = fileURLToPath(new URL('../../src/assets/scripts/lib/archive-consent.cjs', import.meta.url));
function consent(): ArchiveConsentModule {
  const loaded = loadArchiveConsent();
  if (!loaded.ok) throw new Error(`Cannot load archive consent: ${loaded.error.kind}`);
  return loaded.value;
}
const windows = process.platform === 'win32';
const projects = windows ? join(parse(tmpdir()).root, 'project') : '/project';
const a = join(projects, 'a', '.git');
const b = join(projects, 'b', '.git');
const c = join(projects, 'c', '.git');
const version = '0.2.0';
const at = '2026-12-22T01:02:03.000Z';
const id = 'consent-id-first';
const next = { now: () => new Date('2026-12-23T01:02:03.000Z'), randomId: () => 'consent-id-later' };
const deps = { now: () => new Date(at), randomId: () => id };
const entry = { state: 'on', at, id } as const;
const model = { v: 1, all: true, bundle: version, projects: { [a]: entry } } as const;

let root: string;
let dir: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'archive-consent-'));
  dir = join(root, 'archive');
  file = join(dir, 'consent.json');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(bytes: string | Buffer, mode = 0o600) {
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(file, bytes, { mode });
}

function saved() {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writer(op: 'projectYes' | 'automaticYes', project: string, barrier: string) {
  const fixture = fileURLToPath(new URL('./consent-writer.cjs', import.meta.url));
  const child = spawn(process.execPath, [fixture, modulePath, op, root, project, version, barrier], {
    timeout: 60_000, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe'],
  });
  const done = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  return { child, done };
}

function ready(child: ReturnType<typeof writer>['child']) {
  return new Promise<string>((resolve, reject) => {
    child.stdout.once('data', (bytes: Buffer) => resolve(bytes.toString()));
    child.once('close', code => reject(new Error(`Writer closed before it was ready: ${code}`)));
  });
}

function withWindows<T>(run: () => T): T {
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return run(); } finally { Object.defineProperty(process, 'platform', { value: platform }); }
}

function busyError(code: string) {
  return Object.assign(new Error('File is busy'), { code });
}

describe('archive consent with Windows file rules', () => {
  afterEach(() => vi.restoreAllMocks());

  it('refuses a different open file even when its file number differs by one above 2^53', () => {
    put(JSON.stringify(model));
    const lstat = fs.lstatSync;
    const fstat = fs.fstatSync;
    vi.spyOn(fs, 'lstatSync').mockImplementation(((path: fs.PathLike, opts?: fs.StatSyncOptions) => {
      const stat = lstat(path, opts);
      return path === file && stat ? Object.assign(stat, { ino: typeof stat.ino === 'bigint' ? 2n ** 53n : 2 ** 53 }) : stat;
    }) as typeof fs.lstatSync);
    vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, opts?: { bigint?: boolean }) => {
      const stat = fstat(fd, opts);
      return Object.assign(stat, { ino: opts?.bigint ? 2n ** 53n + 1n : 2 ** 53 });
    }) as typeof fs.fstatSync);
    expect(withWindows(() => consent().readConsent(root))).toEqual({ ok: false, error: 'INVALID_CONSENT' });
  });

  it.each(['EPERM', 'EACCES', 'EBUSY'])('saves consent after a temporary %s', code => {
    put(JSON.stringify(model));
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw busyError(code); });
    expect(withWindows(() => consent().machineOff(root)).ok).toBe(true);
    expect(rename).toHaveBeenCalledTimes(2);
    expect(saved().all).toBe(false);
    expect(fs.readdirSync(dir)).toEqual(['consent.json']);
  });

  it.each([false, true])('retries a busy consent lock release without removing a replacement (%s)', replace => {
    put(JSON.stringify(model));
    const lock = join(dir, 'consent.lock');
    const previous = join(dir, 'previous-lock');
    const rmdir = vi.spyOn(fs, 'rmdirSync').mockImplementationOnce(() => { throw busyError('EBUSY'); });
    vi.spyOn(Atomics, 'wait').mockImplementationOnce(() => {
      if (replace) {
        fs.renameSync(lock, previous);
        mkdirSync(lock);
      }
      return 'timed-out';
    });
    withWindows(() => {
      const acquired = consent().acquireConsentLock(root);
      if (!acquired.ok) throw new Error(`Could not acquire the consent lock: ${acquired.error}`);
      acquired.value.release();
    });
    expect(fs.existsSync(lock)).toBe(replace);
    expect(fs.existsSync(previous)).toBe(replace);
    expect(rmdir).toHaveBeenCalledTimes(replace ? 1 : 2);
  });

  it('leaves a consent lock in place when it stays busy past the wait limit', () => {
    put(JSON.stringify(model));
    const lock = join(dir, 'consent.lock');
    const waits = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
    vi.spyOn(fs, 'rmdirSync').mockImplementation(() => { throw busyError('EBUSY'); });
    withWindows(() => {
      const acquired = consent().acquireConsentLock(root);
      if (!acquired.ok) throw new Error(`Could not acquire the consent lock: ${acquired.error}`);
      expect(acquired.value.release).not.toThrow();
    });
    expect(waits.mock.calls.reduce((total, call) => total + (call[3] ?? 0), 0)).toBe(500);
    expect(fs.existsSync(lock)).toBe(true);
  });

  it('stops after the wait limit and keeps the prior consent', () => {
    put(JSON.stringify(model));
    const waits = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw busyError('EBUSY'); });
    expect(withWindows(() => consent().machineOff(root))).toEqual({ ok: false, error: 'WRITE_FAILED' });
    const delays = waits.mock.calls.map(call => call[3] ?? 0);
    expect(delays.slice(0, 5)).toEqual([5, 10, 20, 40, 50]);
    expect(Math.max(...delays)).toBe(50);
    expect(delays.reduce((sum, ms) => sum + ms, 0)).toBe(500);
    expect(saved()).toEqual(model);
    expect(fs.readdirSync(dir)).toEqual(['consent.json']);
  });

  it('keeps a manual edit that arrives in the wait', () => {
    put(JSON.stringify(model));
    const manual = { ...model, bundle: '0.6.0' };
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw busyError('EPERM'); });
    vi.spyOn(Atomics, 'wait').mockImplementationOnce(() => {
      writeFileSync(file, JSON.stringify(manual));
      return 'timed-out';
    });
    expect(withWindows(() => consent().machineOff(root))).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(saved()).toEqual(manual);
    expect(fs.readdirSync(dir)).toEqual(['consent.json']);
  });

  it('keeps the prior consent and the replacement file before publication', () => {
    put(JSON.stringify(model));
    const other = join(root, 'replacement.json');
    writeFileSync(other, 'replacement');
    const write = fs.writeFileSync;
    let temp = '';
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((fd, text, options) => {
      write(fd, text, options);
      const names = fs.readdirSync(dir).filter(name => name.endsWith('.tmp'));
      expect(names).toHaveLength(1);
      temp = join(dir, ...names);
      fs.renameSync(temp, join(root, 'first.json'));
      fs.renameSync(other, temp);
    });

    expect(withWindows(() => consent().machineOff(root))).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(saved()).toEqual(model);
    expect(readFileSync(temp, 'utf8')).toBe('replacement');
  });

  it('does not publish or delete a replacement temporary file after a wait', () => {
    put(JSON.stringify(model));
    const other = join(root, 'replacement.json');
    writeFileSync(other, 'replacement');
    const rename = fs.renameSync;
    let temp = '';
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(from => {
      temp = String(from);
      throw busyError('EPERM');
    });
    vi.spyOn(Atomics, 'wait').mockImplementationOnce(() => {
      rename(other, temp);
      return 'timed-out';
    });
    expect(withWindows(() => consent().machineOff(root))).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(saved()).toEqual(model);
    expect(readFileSync(temp, 'utf8')).toBe('replacement');
  });

  it('uses one wait budget to remove a busy temporary file after a consent change', () => {
    put(JSON.stringify(model));
    const waits = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
    vi.spyOn(fs, 'unlinkSync').mockImplementation(() => { throw busyError('EBUSY'); });
    const result = withWindows(() => consent().automaticYes(root, b, { randomId() {
      writeFileSync(file, JSON.stringify({ ...model, all: false }));
      return id;
    } }));
    expect(result).toEqual({ ok: false, error: 'WRITE_FAILED' });
    expect(waits.mock.calls.reduce((total, call) => total + (call[3] ?? 0), 0)).toBe(500);
    expect(saved().all).toBe(false);
  });

  it('keeps a replacement consent file with the same contents', () => {
    put(JSON.stringify(model));
    const other = join(root, 'replacement.json');
    writeFileSync(other, JSON.stringify(model), { mode: 0o600 });
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw busyError('EPERM'); });
    vi.spyOn(Atomics, 'wait').mockImplementationOnce(() => {
      rename(other, file);
      return 'timed-out';
    });
    expect(withWindows(() => consent().machineOff(root))).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(saved()).toEqual(model);
  });

  // Windows retries a busy replace.
  it.skipIf(windows)('tries a busy replace only once on this system', () => {
    put(JSON.stringify(model));
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw busyError('EACCES'); });
    expect(consent().machineOff(root)).toEqual({ ok: false, error: 'WRITE_FAILED' });
    expect(rename).toHaveBeenCalledTimes(1);
    expect(saved()).toEqual(model);
  });
});

describe('archive consent', () => {
  it('distinguishes absent and valid files, and accepts future times as file data', () => {
    expect(consent().readConsent(root)).toEqual({ ok: true, value: { kind: 'missing' } });
    const future = { ...model, projects: { [a]: { ...entry, at: '9999-01-01T00:00:00.000Z' } } };
    put(JSON.stringify(future));
    expect(consent().readConsent(root)).toEqual({ ok: true, value: { kind: 'valid', consent: future } });
    expect(consent().projectHasConsent(future, a, deps.now())).toBe(false);
  });

  it.each([
    ['bad JSON', '{'],
    ['invalid UTF-8', Buffer.from([0xff])],
    ['over limit', JSON.stringify(model).padEnd(256 * 1024 + 1)],
    ['wrong schema version', JSON.stringify({ ...model, v: 2 })],
    ['wrong all type', JSON.stringify({ ...model, all: 'true' })],
    ['unexpected key', JSON.stringify({ ...model, extra: 1 })],
    ['empty bundle', JSON.stringify({ ...model, bundle: '' })],
    ['bundle control', JSON.stringify({ ...model, bundle: String.fromCharCode(133) })],
    ['projects array', JSON.stringify({ ...model, projects: [] })],
    ['duplicate top-level key', `{"\\u0076":1,${JSON.stringify(model).slice(1)}`],
    ['duplicate project key', JSON.stringify(model).replace('"projects":{', `"projects":{${JSON.stringify(b)}:${JSON.stringify(entry)},${JSON.stringify(b)}:${JSON.stringify(entry)},`)],
    ['duplicate entry key', JSON.stringify(model).replace('"state":"on"', '"state":"off","st\\u0061te":"on"')],
    ['relative project', JSON.stringify({ ...model, projects: { 'project/.git': entry } })],
    ['unnormalized project', JSON.stringify({ ...model, projects: { [[projects, '..', 'a', '.git'].join(sep)]: entry } })],
    ['project control', JSON.stringify({ ...model, projects: { [join(projects, String.fromCharCode(127))]: entry } })],
    ['unexpected entry key', JSON.stringify({ ...model, projects: { [a]: { ...entry, extra: 1 } } })],
    ['bad state', JSON.stringify({ ...model, projects: { [a]: entry, [b]: { ...entry, state: 'yes' } } })],
    ['bad id', JSON.stringify({ ...model, projects: { [a]: { ...entry, id: `${id}\n` } } })],
    ['invalid UTC time', JSON.stringify({ ...model, projects: { [a]: { ...entry, at: '2026-02-30T01:02:03.000Z' } } })],
  ])('refuses the whole file for %s', (_label, bytes) => {
    put(bytes);
    expect(consent().readConsent(root)).toEqual({ ok: false, error: 'INVALID_CONSENT' });
  });

  // This case needs POSIX modes and symbolic links.
  it.skipIf(windows)('refuses non-private files, links, and a linked archive directory', () => {
    put(JSON.stringify(model));
    chmodSync(file, 0o640);
    expect(consent().readConsent(root).ok).toBe(false);
    chmodSync(file, 0o600);
    linkSync(file, join(root, 'hard-link'));
    expect(consent().readConsent(root).ok).toBe(false);
    rmSync(file);
    symlinkSync(join(root, 'hard-link'), file);
    expect(consent().readConsent(root).ok).toBe(false);
    rmSync(dir, { recursive: true });
    const foreign = mkdirSync(join(root, 'foreign'), { mode: 0o700, recursive: true });
    symlinkSync(foreign!, dir);
    expect(consent().readConsent(root).ok).toBe(false);
    expect(consent().machineYes(root, version, deps).ok).toBe(false);
  });

  // Windows does not use POSIX owner IDs for consent.
  it.skipIf(windows).each(['folder', 'file'])('refuses an archive %s of another owner', part => {
    put(JSON.stringify(model));
    const foreign = part === 'folder' ? dir : file;
    const lstat = fs.lstatSync;
    const spy = vi.spyOn(fs, 'lstatSync').mockImplementation(((path: fs.PathLike, options?: fs.StatSyncOptions) => {
      const stat = lstat(path, options);
      return path === foreign && stat ? Object.assign(stat, { uid: Number(stat.uid) + 1 }) : stat;
    }) as typeof fs.lstatSync);
    try {
      expect(consent().readConsent(root)).toEqual({ ok: false, error: 'INVALID_CONSENT' });
      expect(consent().automaticYes(root, b, deps)).toEqual({ ok: false, error: 'INVALID_CONSENT' });
    } finally {
      spy.mockRestore();
    }
    expect(saved()).toEqual(model);
    expect(consent().readConsent(root)).toMatchObject({ ok: true });
  });

  it.each(['on', 'off', 'no'] as const)('keeps a stored %s when an automatic yes comes', state => {
    const prior = { ...model, projects: { [a]: { ...entry, state } } };
    put(JSON.stringify(prior));
    expect(consent().automaticYes(root, a, next)).toEqual({ ok: true, value: { changed: false, resetInvalid: false } });
    expect(saved()).toEqual(prior);
  });

  it('writes one private project yes while the machine is off', () => {
    expect(consent().projectYes(root, a, version, deps)).toEqual({ ok: true, value: { changed: true, resetInvalid: false } });
    expect(saved()).toEqual({ ...model, all: false });
    // Windows does not use POSIX modes for consent.
    if (!windows) {
      expect(lstatSync(dir).mode & 0o7777).toBe(0o700);
      expect(lstatSync(file).mode & 0o7777).toBe(0o600);
    }
    expect(consent().automaticYes(root, b, next)).toEqual({ ok: true, value: { changed: false, resetInvalid: false } });
    expect(consent().listProjects(root)).toEqual({ ok: true, value: [[a, entry]] });
  });

  it('rotates off entries after machine yes and retains no entries', () => {
    consent().machineYes(root, version, deps);
    consent().automaticYes(root, a, deps);
    consent().automaticYes(root, b, deps);
    consent().projectOff(root, b, next);
    consent().projectForbidden(root, c, version, deps);
    consent().projectYes(root, a, version, next);
    expect(saved().projects[a]).toEqual(entry);
    expect(consent().machineOff(root).ok).toBe(true);
    expect(saved().projects[a]).toEqual({ ...entry, state: 'off' });
    expect(consent().machineYes(root, version, next).ok).toBe(true);
    expect(saved().projects).toEqual({
      [a]: { state: 'on', at: next.now().toISOString(), id: next.randomId() },
      [b]: { ...entry, state: 'no' }, [c]: { ...entry, state: 'no' },
    });
  });

  it('reports a reset only for explicit yes and does not change projects on a version update', () => {
    put('{');
    expect(consent().automaticYes(root, b, deps).ok).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('{');
    expect(consent().projectYes(root, a, version, deps)).toEqual({ ok: true, value: { changed: true, resetInvalid: true } });
    expect(consent().setBundleVersion(root, '0.3.0', version).ok).toBe(true);
    expect(consent().setBundleVersion(root, '0.4.0', version)).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(saved()).toEqual({ ...model, all: false, bundle: '0.3.0' });
  });

  it('records a new project refusal and a machine off after the writer refuses another yes', () => {
    const api = consent();
    expect(api.machineYes(root, version).ok).toBe(true);
    const denied = fillArchiveConsent(api, root, root);

    expect(api.projectOff(root, denied).ok).toBe(true);
    expect(api.machineOff(root).ok).toBe(true);
    const stopped = api.readConsent(root);
    if (!stopped.ok || stopped.value.kind !== 'valid') throw new Error('Consent is not readable.');
    expect(stopped.value.consent.all).toBe(false);
    expect(stopped.value.consent.projects[denied]?.state).toBe('no');
    expect(Object.values(stopped.value.consent.projects).some(value => value.state === 'on')).toBe(false);
  });

  it('uses the reserved space for a bundle version change, not for an explicit yes', () => {
    const api = consent();
    expect(api.machineYes(root, version).ok).toBe(true);
    const denied = fillArchiveConsent(api, root, root);
    const longerVersion = `0.3.0-${'x'.repeat(1024)}`;

    expect(api.projectYes(root, denied, version).ok).toBe(false);
    expect(api.machineYes(root, longerVersion).ok).toBe(false);
    expect(api.setBundleVersion(root, longerVersion).ok).toBe(true);
    expect(saved().bundle).toBe(longerVersion);
  });

  it('keeps the prior consent and releases the lock after a full disk error', () => {
    put(JSON.stringify(model));
    const api = consent();
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('No space left'), { code: 'ENOSPC' });
    });
    try {
      expect(api.machineOff(root)).toEqual({ ok: false, error: 'WRITE_FAILED' });
    } finally {
      write.mockRestore();
    }
    expect(saved()).toEqual(model);
    expect(fs.readdirSync(dir)).toEqual(['consent.json']);
    expect(api.machineOff(root).ok).toBe(true);
  });

  it('leaves a replacement lock and the prior consent intact', () => {
    put(JSON.stringify(model));
    const lock = join(dir, 'consent.lock');
    const lstat = fs.lstatSync;
    const stat = windows ? vi.spyOn(fs, 'lstatSync') : undefined;
    try {
      const change = consent().automaticYes(root, b, { randomId() {
        if (stat) {
          stat.mockImplementation(((path: fs.PathLike, opts?: fs.StatSyncOptions) => {
            const current = lstat(path, opts);
            return path === lock && typeof current?.ino === 'bigint'
              ? Object.assign(current, { ino: current.ino + 1n }) : current;
          }) as typeof fs.lstatSync);
        } else {
          rmdirSync(lock);
          mkdirSync(lock);
        }
        return id;
      } });
      expect(change).toEqual({ ok: false, error: 'LOCK_BUSY' });
    } finally {
      stat?.mockRestore();
    }
    expect(saved()).toEqual(model);
    expect(lstatSync(lock).isDirectory()).toBe(true);
  });

  it('does not restore consent after its removal during a project change', () => {
    put(JSON.stringify(model));
    const change = consent().automaticYes(root, b, { randomId() {
      rmSync(file);
      return id;
    } });
    expect(change).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(consent().readConsent(root)).toEqual({ ok: true, value: { kind: 'missing' } });
  });

  it('refuses consent changes through a linked machine folder', () => {
    put(JSON.stringify(model));
    const linked = join(root, 'link');
    symlinkSync(root, linked, windows ? 'junction' : 'dir');
    expect(consent().readConsent(linked).ok).toBe(false);
    expect(consent().projectOff(linked, a).ok).toBe(false);
    expect(saved()).toEqual(model);
  });

  it('keeps both entries when two processes contend for the same lock', { timeout: 60_000 }, async () => {
    consent().machineYes(root, version, deps);
    const lock = join(dir, 'consent.lock');
    const barrier = join(root, 'continue');
    mkdirSync(lock);
    const first = writer('projectYes', a, barrier);
    const second = writer('projectYes', b, barrier);
    let exits: (number | null)[];
    try {
      expect(await Promise.all([ready(first.child), ready(second.child)])).toEqual(['waiting\n', 'waiting\n']);
    } finally {
      rmdirSync(lock);
      writeFileSync(barrier, '');
      exits = await Promise.all([first.done, second.done]);
    }
    expect(exits).toEqual([0, 0]);
    expect(Object.keys(saved().projects).sort()).toEqual([a, b]);
  });

  it('does not add an automatic yes after a machine off wins the lock', { timeout: 60_000 }, async () => {
    consent().machineYes(root, version, deps);
    consent().projectOff(root, a, deps);
    expect(consent().automaticYes(root, a, next).ok).toBe(true);
    expect(saved().projects[a]).toEqual({ ...entry, state: 'no' });
    const lock = join(dir, 'consent.lock');
    const barrier = join(root, 'continue');
    mkdirSync(lock);
    const pending = writer('automaticYes', b, barrier);
    let exit: number | null;
    try {
      expect(await ready(pending.child)).toBe('waiting\n');
      rmdirSync(lock);
      expect(consent().machineOff(root).ok).toBe(true);
    } finally {
      writeFileSync(barrier, '');
      exit = await pending.done;
    }
    expect(exit).toBe(0);
    expect(saved()).toEqual({ ...model, all: false, projects: { [a]: { ...entry, state: 'no' } } });
  });
});
