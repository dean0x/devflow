import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ensurePrivateFolder, preparePrivateFolder } from '../src/core/private-folder.js';

let root: string;
let folder: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'devflow-private-folder-'));
  folder = join(root, 'folder');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it('checks an existing private folder without a change', () => {
  mkdirSync(folder, { mode: 0o700 });
  const before = lstatSync(folder);
  expect(preparePrivateFolder(folder).ok).toBe(true);
  expect(ensurePrivateFolder(folder)).toBe(true);
  expect(lstatSync(folder).ino).toBe(before.ino);
});

it('does not create a missing folder on a check', () => {
  expect(preparePrivateFolder(folder).ok).toBe(false);
  expect(readdirSync(root)).toEqual([]);
});

it('creates a missing folder with mode 0700 on ensure', () => {
  expect(ensurePrivateFolder(folder)).toBe(true);
  expect(lstatSync(folder).mode & 0o7777).toBe(0o700);
});

it.each([0o750, 0o707, 0o1700])('refuses mode %i without a change', mode => {
  mkdirSync(folder, { mode: 0o700 });
  chmodSync(folder, mode);
  expect(preparePrivateFolder(folder).ok).toBe(false);
  expect(ensurePrivateFolder(folder)).toBe(false);
  expect(lstatSync(folder).mode & 0o7777).toBe(mode);
});

it('refuses a folder with a different owner', () => {
  mkdirSync(folder, { mode: 0o700 });
  vi.spyOn(process, 'getuid').mockReturnValue(lstatSync(folder).uid + 1);
  expect(preparePrivateFolder(folder).ok).toBe(false);
  expect(ensurePrivateFolder(folder)).toBe(false);
});

it('refuses a link even when its target is private', () => {
  const target = join(root, 'target');
  mkdirSync(target, { mode: 0o700 });
  symlinkSync(target, folder, 'dir');
  expect(preparePrivateFolder(folder).ok).toBe(false);
  expect(ensurePrivateFolder(folder)).toBe(false);
});

it('refuses a file with mode 0700', () => {
  writeFileSync(folder, '', { mode: 0o700 });
  expect(preparePrivateFolder(folder).ok).toBe(false);
  expect(ensurePrivateFolder(folder)).toBe(false);
});
