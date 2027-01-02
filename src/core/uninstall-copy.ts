import { promises as fs } from 'fs';
import * as path from 'path';
import { jsonFileText, writeFileAtomicExclusive } from './fs-atomic.js';
import { readManifest, type ManifestData } from './manifest.js';
import { MAX_PREFLIGHT_FILE_BYTES, readRegularFileBytes } from './read-file-bytes.js';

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
  const read = await readRegularFileBytes(filePath, MAX_PREFLIGHT_FILE_BYTES);
  if (read.ok) return read.bytes.toString('utf8');
  if (read.code === 'ENOENT') return null;
  throw new Error(`Could not read ${path.basename(filePath)} (${read.code}).`);
}

/** The settings file can hold credentials, so only the user can read the copies. */
function writeCopy(filePath: string, data: string): Promise<void> {
  return writeFileAtomicExclusive(filePath, data, { exactMode: 0o600 });
}

function isJson(text: string | null): boolean {
  if (text === null) return false;
  try {
    JSON.parse(jsonFileText(text));
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy the manifest and the settings file. Returns the folder, or null when there is no manifest
 * or devflow rejects it: init could not use that copy, so an older one stays as it is. Throws when
 * a file cannot be read or a copy cannot be written.
 *
 * When the copy already holds the same manifest, nothing is written. This run is then a retry of
 * an uninstall that did not complete, and that run can have changed the settings file already.
 * Copied settings that are not JSON made the first run stop, so the retry replaces them.
 */
export async function saveUninstallCopy(devflowDir: string, settingsPath: string): Promise<string | null> {
  const manifest = await readIfPresent(path.join(devflowDir, MANIFEST_FILE));
  if (manifest === null || await readManifest(devflowDir, { heal: false }) === null) return null;

  const dir = getUninstallCopyDir(devflowDir);
  const manifestCopy = path.join(dir, MANIFEST_FILE);
  const settingsCopy = path.join(dir, SETTINGS_FILE);
  const settings = await readIfPresent(settingsPath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (await readIfPresent(manifestCopy) === manifest && isJson(await readIfPresent(settingsCopy))) return dir;

  if (settings === null) await fs.rm(settingsCopy, { force: true });
  else await writeCopy(settingsCopy, settings);
  // The manifest goes last: it is the file that init and a retry look for.
  await writeCopy(manifestCopy, manifest);
  return dir;
}

/** The saved choices, or null when there are none that init can read. */
export function readUninstallCopy(
  devflowDir: string,
  onStoredFeatures?: (features: Readonly<Record<string, unknown>>) => void,
): Promise<ManifestData | null> {
  return readManifest(getUninstallCopyDir(devflowDir), { heal: false, onStoredFeatures });
}
