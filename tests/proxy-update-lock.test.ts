import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  inspectProxyUpdateAdmission,
  peekProxyUpdateLock,
  PROXY_LOCK_EMPTY_AGE_MS,
  PROXY_LOCK_POLL_MS,
  PROXY_LOCK_WAIT_MS,
  proxyUpdateLockMessage,
  withProxyUpdateLock,
} from '../src/core/proxy-update-lock.js';

vi.mock('node:fs', { spy: true });
const platform = vi.hoisted(() => ({ override: undefined as NodeJS.Platform | undefined }));
vi.mock(import('../src/core/read-own-file.js'), async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, get HAS_NO_FILE_OWNER() {
    return platform.override === undefined ? actual.HAS_NO_FILE_OWNER : platform.override === 'win32';
  } };
});

let dir: string;
let lock: string;
let holder: string;
const token = '0'.repeat(32);
const noWait = { wait: 'none' } as const;
/** Windows gives no file owner and no file mode. */
const onPosix = it.skipIf(process.platform === 'win32');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'proxy-update-lock-'));
  lock = join(dir, '.proxy-update.lock');
  holder = join(lock, 'holder');
});

afterEach(() => {
  platform.override = undefined;
  vi.mocked(fs.mkdirSync).mockReset();
  vi.mocked(fs.openSync).mockReset();
  vi.mocked(fs.renameSync).mockReset();
  vi.mocked(fs.unlinkSync).mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function seedHolder(record: string, mode = 0o600): void {
  mkdirSync(lock, { mode: 0o700 });
  writeFileSync(holder, record, { mode });
  chmodSync(holder, mode);
}

function probeFails(code: string): void {
  vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code }); });
}

it('reports a new empty lock as busy in the uninstall preview', () => {
  mkdirSync(lock, { mode: 0o700 });
  expect(inspectProxyUpdateAdmission(dir)).toBe('busy');
});

it('replaces a dead holder and releases only its new record', async () => {
  seedHolder(`42 ${token}`);
  const entry = lstatSync(lock);
  probeFails('ESRCH');
  const held = await withProxyUpdateLock(dir, noWait, (handle) => {
    expect(lstatSync(lock).ino).toBe(entry.ino);
    expect(readFileSync(holder, 'utf8')).toMatch(new RegExp(`^${process.pid} [a-f0-9]{32}$`));
    if (process.platform !== 'win32') expect(lstatSync(holder).mode & 0o777).toBe(0o600);
    return handle;
  });
  expect(held.ok).toBe(true);
  if (held.ok) expect(held.value.stillHeld()).toBe(false);
  expect(existsSync(lock)).toBe(false);
});

it.each([undefined, 'EPERM', 'EIO'])('does not break a lock when the process probe gives %s', async (code) => {
  const record = `${process.pid} ${token}`;
  seedHolder(record);
  if (code) probeFails(code);
  const work = vi.fn();
  expect(peekProxyUpdateLock(dir)).toBe('busy');
  expect(await withProxyUpdateLock(dir, noWait, work)).toEqual({ ok: false, error: 'busy' });
  expect(readFileSync(holder, 'utf8')).toBe(record);
  expect(work).not.toHaveBeenCalled();
});

it.each(['fresh', 'old', 'nonempty'])('breaks only a proven empty, old folder (%s)', async (state) => {
  mkdirSync(lock, { mode: 0o700 });
  if (state === 'nonempty') writeFileSync(join(lock, 'other'), 'keep');
  if (state !== 'fresh') {
    const old = new Date(Date.now() - PROXY_LOCK_EMPTY_AGE_MS - 1000);
    utimesSync(lock, old, old);
  }
  const work = vi.fn(() => 'entered');
  expect(peekProxyUpdateLock(dir)).toBe(state === 'old' ? 'free' : 'busy');
  const result = await withProxyUpdateLock(dir, noWait, work);
  expect(result.ok).toBe(state === 'old');
  expect(work).toHaveBeenCalledTimes(state === 'old' ? 1 : 0);
  expect(existsSync(lock)).toBe(state !== 'old');
});

it.for([['broken', 0o600], [`42 ${token}`, 0o644], [`0 ${token}`, 0o600]] as const)(
  'does not break an unverified holder (%#)', async ([record, mode], { skip }) => {
    skip(process.platform === 'win32' && mode !== 0o600, 'Windows gives no file mode');
    seedHolder(record, mode);
    const work = vi.fn();
    expect(peekProxyUpdateLock(dir)).toBe('busy');
    expect(await withProxyUpdateLock(dir, noWait, work)).toEqual({ ok: false, error: 'unverified' });
    expect(proxyUpdateLockMessage('unverified')).toBe('Devflow cannot verify the update lock. No change was made.');
    expect(work).not.toHaveBeenCalled();
    expect(readFileSync(holder, 'utf8')).toBe(record);
  },
);

it('does not accept a symlink as the lock folder', async () => {
  const target = join(dir, 'other');
  mkdirSync(target);
  symlinkSync(target, lock);
  expect(await withProxyUpdateLock(dir, noWait, () => 'entered')).toEqual({ ok: false, error: 'unverified' });
  expect(lstatSync(lock).isSymbolicLink()).toBe(true);
});

onPosix.each([0o775, 0o702])('refuses a machine folder with group or other write access (%i)', async (mode) => {
  chmodSync(dir, mode);
  const work = vi.fn();

  expect(await withProxyUpdateLock(dir, noWait, work)).toEqual({ ok: false, error: 'root-writable' });
  expect(work).not.toHaveBeenCalled();
  expect(lstatSync(dir).mode & 0o777).toBe(mode);
  expect(existsSync(lock)).toBe(false);
});

it('refuses a link to the machine folder without changing its target', async () => {
  const link = join(dir, 'machine-link');
  symlinkSync(dir, link, 'dir');
  const work = vi.fn();

  expect(await withProxyUpdateLock(link, noWait, work)).toEqual({ ok: false, error: 'unverified' });
  expect(work).not.toHaveBeenCalled();
  expect(existsSync(lock)).toBe(false);
});

onPosix('keeps the plain refusal for a machine folder with a different owner', async () => {
  chmodSync(dir, 0o775);
  const entry = lstatSync(dir);
  entry.uid += 1;
  vi.spyOn(fs, 'lstatSync').mockReturnValueOnce(entry);
  const work = vi.fn();

  expect(await withProxyUpdateLock(dir, noWait, work)).toEqual({ ok: false, error: 'unverified' });
  expect(work).not.toHaveBeenCalled();
  expect(existsSync(lock)).toBe(false);
});

it('leaves a replacement live holder at its path after a stale probe', async () => {
  seedHolder(`42 ${token}`);
  const live = `${process.pid} ${'1'.repeat(32)}`;
  vi.spyOn(process, 'kill').mockImplementationOnce(() => {
    writeFileSync(holder, live);
    throw Object.assign(new Error(), { code: 'ESRCH' });
  }).mockReturnValue(true);
  const { renameSync: rename } = await vi.importActual<typeof fs>('node:fs');
  const observations: string[] = [];
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to);
    observations.push(existsSync(holder) ? readFileSync(holder, 'utf8') : 'absent');
  });

  const work = vi.fn();
  expect(await withProxyUpdateLock(dir, noWait, work)).toEqual({ ok: false, error: 'busy' });
  expect(work).not.toHaveBeenCalled();
  expect(observations).not.toContain('absent');
  expect(readFileSync(holder, 'utf8')).toBe(live);
});

it('lets only one of two readers of the same dead holder enter', async () => {
  seedHolder(`42 ${token}`);
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const winner = vi.fn(async () => { await gate; });
  const slow = vi.fn();
  const other = vi.fn();
  let live: string | undefined;
  let first: ReturnType<typeof withProxyUpdateLock> | undefined;
  let concurrent: ReturnType<typeof withProxyUpdateLock> | undefined;
  const deadProbe = () => { throw Object.assign(new Error(), { code: 'ESRCH' }); };
  vi.spyOn(process, 'kill').mockImplementationOnce(() => {
    first = withProxyUpdateLock(dir, noWait, winner);
    live = readFileSync(holder, 'utf8');
    return deadProbe();
  }).mockImplementation((pid) => pid === 42 ? deadProbe() : true);
  const { renameSync: rename } = await vi.importActual<typeof fs>('node:fs');
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to);
    if (live !== undefined && !existsSync(holder)) concurrent = withProxyUpdateLock(dir, noWait, other);
  });

  try {
    expect(await withProxyUpdateLock(dir, noWait, slow)).toEqual({ ok: false, error: 'busy' });
    concurrent ??= withProxyUpdateLock(dir, noWait, other);
    expect(await concurrent).toEqual({ ok: false, error: 'busy' });
    expect(winner).toHaveBeenCalledTimes(1);
    expect(slow).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    expect(existsSync(holder) && readFileSync(holder, 'utf8')).toBe(live);
  } finally {
    release();
    await first;
  }
  expect(existsSync(lock)).toBe(false);
});

it('admits just one of two breakers that found the same dead claim owner', async () => {
  seedHolder(`42 ${token}`);
  const claimToken = '1'.repeat(32);
  writeFileSync(join(lock, `break-${token}`), `43 ${claimToken}`, { mode: 0o600 });
  vi.spyOn(process, 'kill').mockImplementation((pid) => {
    if (pid === process.pid) return true;
    throw Object.assign(new Error(), { code: 'ESRCH' });
  });
  expect(peekProxyUpdateLock(dir)).toBe('free');
  const gate = Promise.withResolvers<void>();
  const winner = vi.fn(() => gate.promise);
  const loser = vi.fn();
  let first: ReturnType<typeof withProxyUpdateLock> | undefined;
  let live: string | undefined;
  const { linkSync } = await vi.importActual<typeof fs>('node:fs');
  // Both readers reach the same vacant successor before either publishes a claim.
  vi.spyOn(fs, 'linkSync').mockImplementationOnce((source, dest) => {
    first = withProxyUpdateLock(dir, noWait, winner);
    live = readFileSync(holder, 'utf8');
    linkSync(source, dest);
  });
  try {
    expect(await withProxyUpdateLock(dir, noWait, loser)).toEqual({ ok: false, error: 'busy' });
    expect(winner).toHaveBeenCalledTimes(1);
    expect(loser).not.toHaveBeenCalled();
    expect(readFileSync(holder, 'utf8')).toBe(live);
    expect(readFileSync(join(lock, `break-${claimToken}`), 'utf8')).toMatch(new RegExp(`^${process.pid} [a-f0-9]{32}$`));
  } finally {
    gate.resolve();
    await first;
  }
  expect(existsSync(lock)).toBe(false);
});

it.each(['live', 'malformed', 'unreadable'] as const)('keeps a %s claim owner busy', async (kind) => {
  const record = `42 ${token}`;
  seedHolder(record);
  const claim = join(lock, `break-${token}`);
  const owner = kind === 'malformed' ? '' : `${process.pid} ${'1'.repeat(32)}`;
  writeFileSync(claim, owner, { mode: kind === 'unreadable' ? 0o644 : 0o600 });
  vi.spyOn(process, 'kill').mockImplementation((pid) => {
    if (pid === process.pid) return true;
    throw Object.assign(new Error(), { code: 'ESRCH' });
  });
  expect(peekProxyUpdateLock(dir)).toBe('busy');
  const work = vi.fn();
  expect(await withProxyUpdateLock(dir, noWait, work)).toEqual({ ok: false, error: 'busy' });
  expect(work).not.toHaveBeenCalled();
  expect(readFileSync(holder, 'utf8')).toBe(record);
  expect(readFileSync(claim, 'utf8')).toBe(owner);
});

it('stops recovery after sixteen claims', async () => {
  seedHolder(`42 ${token}`);
  let parent = token;
  for (let i = 1; i <= 16; i++) {
    const child = i.toString(16).padStart(32, '0');
    writeFileSync(join(lock, `break-${parent}`), `42 ${child}`, { mode: 0o600 });
    parent = child;
  }
  probeFails('ESRCH');
  expect(peekProxyUpdateLock(dir)).toBe('busy');
  expect(await withProxyUpdateLock(dir, noWait, () => 'entered')).toEqual({ ok: false, error: 'busy' });
});

it('does not replace the same holder if its pid is live on recheck', async () => {
  const record = `42 ${token}`;
  seedHolder(record);
  vi.spyOn(process, 'kill').mockImplementationOnce(() => {
    throw Object.assign(new Error(), { code: 'ESRCH' });
  }).mockReturnValue(true);
  expect(await withProxyUpdateLock(dir, noWait, () => 'entered')).toEqual({ ok: false, error: 'busy' });
  expect(existsSync(holder) && readFileSync(holder, 'utf8')).toBe(record);
});

it('reclaims an old folder that has only claim and temp files', async () => {
  mkdirSync(lock, { mode: 0o700 });
  writeFileSync(join(lock, `break-${token}`), `42 ${'1'.repeat(32)}`, { mode: 0o600 });
  probeFails('ESRCH');
  writeFileSync(join(lock, `holder.tmp-${token}`), '');
  const old = new Date(Date.now() - PROXY_LOCK_EMPTY_AGE_MS - 1000);
  utimesSync(lock, old, old);
  expect(await withProxyUpdateLock(dir, noWait, (handle) => handle.stillHeld())).toEqual({ ok: true, value: true });
  expect(existsSync(lock)).toBe(false);
});

it.each(['openSync', 'writeFileSync'] as const)('returns lock-io and cleans up after a holder %s failure', async (operation) => {
  vi.spyOn(fs, operation).mockImplementationOnce(() => {
    throw Object.assign(new Error(), { code: 'EIO' });
  });
  const work = vi.fn();
  expect(await withProxyUpdateLock(dir, noWait, work)).toEqual({ ok: false, error: 'lock-io' });
  expect(work).not.toHaveBeenCalled();
  expect(existsSync(lock)).toBe(false);
});

const refuse = (code: string) => () => { throw Object.assign(new Error(), { code }); };

it.each(['EPERM', 'EBUSY'])('reports Windows mkdir %s after the normal wait, even with an extended wait', async code => {
  platform.override = 'win32';
  vi.useFakeTimers();
  const mkdir = vi.spyOn(fs, 'mkdirSync').mockImplementation(refuse(code));
  const onBusy = vi.fn();
  const work = vi.fn();
  const result = vi.fn();
  void withProxyUpdateLock(dir, { wait: 'extended', waitMs: PROXY_LOCK_WAIT_MS * 2, onBusy }, work).then(result);

  await vi.advanceTimersByTimeAsync(PROXY_LOCK_WAIT_MS - 1);
  expect(result).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(result).toHaveBeenCalledExactlyOnceWith({ ok: false, error: 'refused', path: lock, code });
  expect(mkdir).toHaveBeenCalledTimes(PROXY_LOCK_WAIT_MS / PROXY_LOCK_POLL_MS + 1);
  expect(onBusy).not.toHaveBeenCalled();
  expect(work).not.toHaveBeenCalled();
});

it.each(['EPERM', 'EBUSY'])('reports Windows holder %s and removes the empty folder', async code => {
  platform.override = 'win32';
  vi.useFakeTimers();
  const open = vi.spyOn(fs, 'openSync').mockImplementation(refuse(code));
  const onBusy = vi.fn();
  const work = vi.fn();
  const result = vi.fn();
  void withProxyUpdateLock(dir, { wait: 'extended', waitMs: PROXY_LOCK_WAIT_MS * 2, onBusy }, work).then(result);

  await vi.advanceTimersByTimeAsync(PROXY_LOCK_WAIT_MS);
  expect(existsSync(lock)).toBe(false);
  expect(result).toHaveBeenCalledExactlyOnceWith({ ok: false, error: 'refused', path: holder, code });
  expect(open).toHaveBeenCalledTimes(PROXY_LOCK_WAIT_MS / PROXY_LOCK_POLL_MS + 1);
  expect(onBusy).not.toHaveBeenCalled();
  expect(work).not.toHaveBeenCalled();
});

it.each(['EPERM', 'EBUSY'].flatMap(code => [true, false].map(removable => ({ code, removable }))))(
  'keeps the Windows holder refusal $code through the wait (claim removable: $removable)', async ({ code, removable }) => {
    platform.override = 'win32';
    vi.useFakeTimers();
    seedHolder(`42 ${token}`);
    vi.spyOn(process, 'kill').mockImplementation(pid => {
      if (pid === 42) return refuse('ESRCH')();
      return true;
    });
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(refuse(code));
    const claim = join(lock, `break-${token}`);
    if (!removable) {
      const { unlinkSync } = await vi.importActual<typeof fs>('node:fs');
      vi.spyOn(fs, 'unlinkSync').mockImplementation(file => {
        if (file === claim) return refuse(code)();
        unlinkSync(file);
      });
    }
    const result = vi.fn();
    const work = vi.fn();
    void withProxyUpdateLock(dir, { wait: 'bounded' }, work).then(result);
    await vi.advanceTimersByTimeAsync(PROXY_LOCK_WAIT_MS);

    expect(result).toHaveBeenCalledExactlyOnceWith({ ok: false, error: 'refused', path: holder, code });
    expect(rename).toHaveBeenCalledTimes(removable ? PROXY_LOCK_WAIT_MS / PROXY_LOCK_POLL_MS + 1 : 1);
    expect(existsSync(claim)).toBe(!removable);
    expect(readFileSync(holder, 'utf8')).toBe(`42 ${token}`);
    expect(work).not.toHaveBeenCalled();
  },
);

it('acquires the lock when a Windows refusal ends', async () => {
  platform.override = 'win32';
  vi.useFakeTimers();
  vi.spyOn(fs, 'mkdirSync').mockImplementationOnce(refuse('EPERM')).mockImplementationOnce(refuse('EBUSY'));
  const onBusy = vi.fn();
  const result = vi.fn();
  void withProxyUpdateLock(dir, { wait: 'extended', waitMs: PROXY_LOCK_WAIT_MS * 2, onBusy }, handle => handle.stillHeld()).then(result);

  await vi.advanceTimersByTimeAsync(PROXY_LOCK_POLL_MS * 2);
  expect(result).toHaveBeenCalledExactlyOnceWith({ ok: true, value: true });
  expect(onBusy).not.toHaveBeenCalled();
  expect(existsSync(lock)).toBe(false);
});

it('does not report a busy holder when Windows refuses a fresh empty folder', async () => {
  platform.override = 'win32';
  mkdirSync(lock, { mode: 0o700 });
  vi.spyOn(fs, 'mkdirSync').mockImplementation(refuse('EBUSY'));

  expect(await withProxyUpdateLock(dir, noWait, vi.fn())).toEqual({ ok: false, error: 'refused', path: lock, code: 'EBUSY' });
  expect(existsSync(lock)).toBe(true);
});

it.each([false, true])('checks the existing holder after a Windows mkdir refusal (dead: %s)', async dead => {
  platform.override = 'win32';
  const record = `${dead ? 42 : process.pid} ${token}`;
  seedHolder(record);
  const entry = lstatSync(lock);
  if (dead) probeFails('ESRCH');
  vi.spyOn(fs, 'mkdirSync').mockImplementation(refuse('EPERM'));

  const result = await withProxyUpdateLock(dir, noWait, handle => {
    expect(lstatSync(lock).ino).toBe(entry.ino);
    return handle.stillHeld();
  });
  expect(result).toEqual(dead ? { ok: true, value: true } : { ok: false, error: 'busy' });
  if (dead) expect(existsSync(lock)).toBe(false);
  else expect(readFileSync(holder, 'utf8')).toBe(record);
});

onPosix.each([
  ['darwin', 'EPERM'], ['darwin', 'EBUSY'], ['linux', 'EPERM'], ['linux', 'EBUSY'],
] as const)('reports %s mkdir %s at once with the existing lock-io text', async (os, code) => {
  platform.override = os;
  const mkdir = vi.spyOn(fs, 'mkdirSync').mockImplementation(refuse(code));
  const onBusy = vi.fn();
  const work = vi.fn();
  const result = await withProxyUpdateLock(dir, { wait: 'extended', waitMs: PROXY_LOCK_WAIT_MS * 2, onBusy }, work);
  expect(result).toEqual({ ok: false, error: 'lock-io' });
  expect(proxyUpdateLockMessage('lock-io')).toBe('Devflow cannot use the update lock. No change was made.');
  expect(mkdir).toHaveBeenCalledOnce();
  expect(onBusy).not.toHaveBeenCalled();
  expect(work).not.toHaveBeenCalled();
});

it('formats a refusal with and without details', () => {
  const result = { ok: false, error: 'refused', path: lock, code: 'EPERM' } as const;
  expect(proxyUpdateLockMessage(result)).toBe(`Windows refused the Devflow update lock at "${lock}" (EPERM). No change was made.`);
  expect(proxyUpdateLockMessage('refused')).toBe('Windows refused the Devflow update lock. No change was made.');
  expect(proxyUpdateLockMessage('refused', 'init')).toBe('Windows refused the Devflow update lock.');
});

it('polls a live holder a fixed number of times and then returns busy', async () => {
  seedHolder(`${process.pid} ${token}`);
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
  vi.useFakeTimers();
  const work = vi.fn();
  const result = withProxyUpdateLock(dir, { wait: 'bounded' }, work);
  await vi.advanceTimersByTimeAsync(PROXY_LOCK_WAIT_MS);
  expect(await result).toEqual({ ok: false, error: 'busy' });
  expect(kill).toHaveBeenCalledTimes(PROXY_LOCK_WAIT_MS / PROXY_LOCK_POLL_MS + 1);
  expect(work).not.toHaveBeenCalled();
});

it('does not remove a replacement holder on release', async () => {
  const record = `${process.pid} ${token}`;
  expect(await withProxyUpdateLock(dir, noWait, (handle) => {
    expect(handle.stillHeld()).toBe(true);
    writeFileSync(holder, record);
    return handle.stillHeld();
  })).toEqual({ ok: true, value: false });
  expect(readFileSync(holder, 'utf8')).toBe(record);
});

it('returns a fixed failure and releases the folder when work fails', async () => {
  const result = await withProxyUpdateLock(dir, noWait, () => Promise.reject(new Error('private details')));
  expect(result).toEqual({ ok: false, error: 'work-failed' });
  expect(peekProxyUpdateLock(dir)).toBe('free');
});
