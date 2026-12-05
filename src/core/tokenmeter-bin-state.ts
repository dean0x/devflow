import * as fs from 'node:fs';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { checkTrustedPath, readOwnFileSync, type TrustedPathDeps } from './read-own-file.js';

const MAX_STATE_BYTES = 4 * 1024;
const PACKAGE_PATH = `${sep}${join('node_modules', '@dean0x', 'tokenmeter')}${sep}`;

function parseBinPath(state: unknown): string | null {
  if (typeof state !== 'object' || state === null) return null;
  if (!('version' in state) || state.version !== 1 || !('binPath' in state)) return null;
  const { binPath } = state;
  if (typeof binPath !== 'string' || !isAbsolute(binPath) || normalize(binPath) !== binPath) return null;
  return binPath;
}

/** D-TOKENMETER-BIN-TRUST: Check the saved path after init writes it and before each HUD spawn. */
export function readTokenmeterBin(devflowDir: string, deps: TrustedPathDeps = {}): string | null {
  const state = readOwnFileSync(join(devflowDir, 'tokenmeter.json'), { maxBytes: MAX_STATE_BYTES, mode: 'exact-0600' });
  if (state.kind !== 'ok') return null;
  try {
    const parsed: unknown = JSON.parse(state.bytes.toString('utf-8'));
    const binPath = parseBinPath(parsed);
    if (binPath === null) return null;
    const start = binPath.lastIndexOf(PACKAGE_PATH);
    if (start < 0 || fs.realpathSync(binPath) !== binPath) return null;

    const packageDir = binPath.slice(0, start + PACKAGE_PATH.length - 1);
    const scopeDir = dirname(packageDir);
    const dirs = new Set([dirname(scopeDir), scopeDir, packageDir, join(packageDir, 'bin'), join(packageDir, 'dist')]);
    // Check all directories on the bin path inside the package, including nested bins.
    const packageParents = dirname(binPath).slice(packageDir.length).split(sep).filter(Boolean);
    let parent = packageDir;
    for (const part of packageParents) {
      parent = join(parent, part);
      dirs.add(parent);
    }
    return checkTrustedPath(binPath, dirs, deps) ? binPath : null;
  } catch {
    return null;
  }
}
