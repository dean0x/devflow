import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ancestorDirs, checkTrustedPath, readOwnFileSync } from '../src/core/read-own-file.js';

let dir: string;
let file: string;
const policy = { maxBytes: 8, mode: 'exact-0600' } as const;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'read-own-file-'));
  file = join(dir, 'state');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function writeState(text = 'data', mode = 0o600): void {
  writeFileSync(file, text);
  chmodSync(file, mode);
}

describe('readOwnFileSync', () => {
  it('returns absent for a missing entry and follows the platform answer for a child of a file', () => {
    expect(readOwnFileSync(file, policy)).toEqual({ kind: 'absent' });
    writeState();
    expect(readOwnFileSync(join(file, 'child'), policy)).toEqual(process.platform === 'win32'
      ? { kind: 'absent' }
      : { kind: 'rejected', reason: 'io' });
  });

  it.each([true, false])('rejects a link (target exists: %s)', (exists) => {
    const target = join(dir, 'target');
    if (exists) writeFileSync(target, 'data', { mode: 0o600 });
    symlinkSync(target, file);
    expect(readOwnFileSync(file, policy)).toEqual({ kind: 'rejected', reason: 'link' });
  });

  it('rejects a FIFO without waiting for a writer', () => {
    execFileSync('mkfifo', [file]);
    expect(readOwnFileSync(file, policy)).toEqual({ kind: 'rejected', reason: 'not-file' });
  });

  it('rejects another owner even in any mode', () => {
    writeState();
    vi.spyOn(process, 'getuid').mockReturnValue(lstatSync(file).uid + 1);
    expect(readOwnFileSync(file, { ...policy, mode: 'any' })).toEqual({ kind: 'rejected', reason: 'owner' });
  });

  it.each([
    [0o400, 'exact-0600', 'rejected'], [0o400, 'private', 'ok'],
    [0o640, 'private', 'rejected'], [0o644, 'any', 'ok'],
  ] as const)('applies mode %# with policy %s', (mode, modePolicy, kind) => {
    writeState('data', mode);
    expect(readOwnFileSync(file, { ...policy, mode: modePolicy })).toMatchObject(
      kind === 'ok' ? { kind } : { kind, reason: 'mode' },
    );
  });

  it('returns the descriptor identity with bytes at the cap', () => {
    writeState('12345678');
    const { dev, ino, size, mtimeMs } = lstatSync(file);
    expect(readOwnFileSync(file, policy)).toEqual({
      kind: 'ok', bytes: Buffer.from('12345678'), identity: { dev, ino, size, mtimeMs },
    });
  });

  it('rejects a file over the cap', () => {
    writeState('123456789');
    expect(readOwnFileSync(file, policy)).toEqual({ kind: 'rejected', reason: 'size' });
  });
});

describe('trusted paths', () => {
  it('lists ancestors through the root and rejects unchecked paths', () => {
    expect(ancestorDirs('/a/b/c')).toEqual(['/a/b', '/a', '/']);
    expect(ancestorDirs('a/b')).toBeNull();
    expect(ancestorDirs('/a/../b')).toBeNull();
    expect(ancestorDirs(`/${'a/'.repeat(64)}file`)).toBeNull();
  });

  it('accepts the regular file only with an owner ID and refuses links', () => {
    writeState();
    expect(checkTrustedPath(file, [dir])).toBe(process.getuid !== undefined);
    const link = join(dir, 'link');
    symlinkSync(file, link);
    expect(checkTrustedPath(link, [dir])).toBe(false);
    const child = join(dir, 'child');
    mkdirSync(child, { mode: 0o700 });
    const dirLink = join(dir, 'dir-link');
    symlinkSync(child, dirLink);
    expect(checkTrustedPath(file, [dirLink])).toBe(false);
  });

  it('rejects a group-write folder and an unchecked ancestor list', () => {
    writeState();
    chmodSync(dir, 0o770);
    expect(checkTrustedPath(file, [dir])).toBe(false);
    expect(checkTrustedPath(file, null)).toBe(false);
  });
});
