import { lstatSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const PRIVATE_FOLDER_MODE = 0o700;

/** Check one absolute folder. The caller checks the parent when required. */
export function checkPrivateFolder(folder: string): boolean {
  const uid = process.getuid?.();
  if (uid === undefined || resolve(folder) !== folder) return false;
  try {
    const entry = lstatSync(folder);
    return entry.isDirectory() && entry.uid === uid && (entry.mode & 0o7777) === PRIVATE_FOLDER_MODE;
  } catch {
    return false;
  }
}

/** Create one missing folder. Leave an existing folder as it is. */
export function ensurePrivateFolder(folder: string): boolean {
  if (resolve(folder) !== folder || process.getuid === undefined) return false;
  try {
    mkdirSync(folder, { mode: PRIVATE_FOLDER_MODE });
  } catch (err) {
    if (!(err instanceof Error) || !('code' in err) || err.code !== 'EEXIST') return false;
  }
  return checkPrivateFolder(folder);
}
