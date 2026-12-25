import { promises as fs } from 'fs';
import * as path from 'path';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import { readManifest, type ManifestData } from './manifest.js';

/**
 * @file uninstall-copy.ts
 *
 * D-UNINSTALL-COPY: a full uninstall of the machine-wide install first copies the manifest and
 * the Claude settings file to `~/.devflow/uninstall-copy/`, and `devflow init` starts from that
 * manifest when it finds none in `~/.devflow`.
 *
 * The folder is neither user content nor an install artifact (uninstall.ts): it must not add a
 * question to an uninstall, and an artifact sweep must not remove it. Only a confirmed removal of
 * the whole `~/.devflow` folder does.
 */
export const UNINSTALL_COPY_DIR = 'uninstall-copy';

const MANIFEST_FILE = 'manifest.json';
const SETTINGS_FILE = 'settings.json';

export function getUninstallCopyDir(devflowDir: string): string {
  return path.join(devflowDir, UNINSTALL_COPY_DIR);
}

async function readIfPresent(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch {
    return null;
  }
}

/**
 * Copy the manifest and the settings file. Returns the folder, or null when there is no readable
 * manifest: an older copy then stays as it is. Throws when a copy cannot be written.
 *
 * When the copy already holds the same manifest, nothing is written. This run is then a retry of
 * an uninstall that did not complete, and that run can have changed the settings file already.
 *
 * The settings file can hold credentials, so only the user can read the copies.
 */
export async function saveUninstallCopy(devflowDir: string, settingsPath: string): Promise<string | null> {
  const manifest = await readIfPresent(path.join(devflowDir, MANIFEST_FILE));
  if (manifest === null) return null;

  const dir = getUninstallCopyDir(devflowDir);
  const manifestCopy = path.join(dir, MANIFEST_FILE);
  const settingsCopy = path.join(dir, SETTINGS_FILE);
  if (await readIfPresent(manifestCopy) === manifest) return dir;

  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const settings = await readIfPresent(settingsPath);
  if (settings === null) await fs.rm(settingsCopy, { force: true });
  else await writeFileAtomicExclusive(settingsCopy, settings, { exactMode: 0o600 });
  // The manifest goes last: it is the file that init and a retry look for.
  await writeFileAtomicExclusive(manifestCopy, manifest, { exactMode: 0o600 });
  return dir;
}

/** The saved choices, or null when there are none that init can read. */
export function readUninstallCopy(devflowDir: string): Promise<ManifestData | null> {
  return readManifest(getUninstallCopyDir(devflowDir), { heal: false });
}
