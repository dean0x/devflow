import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, type Stats } from 'node:fs';
import { resolve } from 'node:path';

const PRIVATE_FOLDER_MODE = 0o700;
export const MISSING_FOLDER = 'it does not exist';
const WRONG_MODE = 'its mode must be 0700';
const CHANGED_FOLDER = 'it changed during repair';

type FolderResult = { ok: true; value: Stats } | { ok: false; error: string };

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function readOwnedFolder(folder: string, uid: number): FolderResult {
  try {
    const entry = lstatSync(folder);
    if (entry.isSymbolicLink()) return { ok: false, error: 'it is a symbolic link' };
    if (!entry.isDirectory()) return { ok: false, error: 'it is not a directory' };
    if (entry.uid !== uid) return { ok: false, error: 'it belongs to a different user' };
    return { ok: true, value: entry };
  } catch (error) {
    return { ok: false, error: hasErrorCode(error, 'ENOENT') ? MISSING_FOLDER : 'cannot check the folder' };
  }
}

function isPrivate(entry: Stats): boolean {
  return (entry.mode & 0o7777) === PRIVATE_FOLDER_MODE;
}

function sameFolder(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid;
}

function repairOwnedFolder(folder: string, before: Stats, uid: number): FolderResult {
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = constants;
  if (!O_DIRECTORY || !O_NOFOLLOW) return { ok: false, error: 'cannot verify the folder during repair' };
  try {
    // Change the verified directory, not whichever entry now has its name.
    const fd = openSync(folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    try {
      const opened = fstatSync(fd);
      if (!opened.isDirectory() || !sameFolder(opened, before)) return { ok: false, error: CHANGED_FOLDER };
      fchmodSync(fd, PRIVATE_FOLDER_MODE);
      const checked = readOwnedFolder(folder, uid);
      if (!checked.ok) return checked;
      if (!sameFolder(checked.value, opened)) return { ok: false, error: CHANGED_FOLDER };
      return isPrivate(checked.value) ? checked : { ok: false, error: WRONG_MODE };
    } finally {
      closeSync(fd);
    }
  } catch {
    return { ok: false, error: 'cannot set its mode to 0700' };
  }
}

/** Check one absolute folder. Create or repair it only when the caller opts in. */
export function preparePrivateFolder(
  folder: string, { create = false, repair = false }: { create?: boolean; repair?: boolean } = {},
): FolderResult {
  const uid = process.getuid?.();
  if (uid === undefined) return { ok: false, error: 'cannot check its owner on this platform' };
  if (resolve(folder) !== folder) return { ok: false, error: 'its path is not absolute and normalized' };

  let checked = readOwnedFolder(folder, uid);
  if (!checked.ok && checked.error === MISSING_FOLDER && create) {
    try {
      mkdirSync(folder, { mode: PRIVATE_FOLDER_MODE });
    } catch (error) {
      if (!hasErrorCode(error, 'EEXIST')) return { ok: false, error: 'cannot create the folder' };
    }
    checked = readOwnedFolder(folder, uid);
  }
  if (!checked.ok || isPrivate(checked.value)) return checked;
  return repair ? repairOwnedFolder(folder, checked.value, uid) : { ok: false, error: WRONG_MODE };
}

/** Create a missing folder. Require an existing folder to already have mode 0700. */
export function ensurePrivateFolder(folder: string): boolean {
  return preparePrivateFolder(folder, { create: true }).ok;
}
