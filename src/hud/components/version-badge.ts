import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { ComponentResult, GatherContext } from '../types.js';
import { yellow } from '../colors.js';
import { MAX_TTL_MS, readCache, writeCache, hudCacheDir } from '../../core/cache.js';
import { getPackageRoot } from '../../core/paths.js';

const VERSION_CACHE_KEY = 'version-check';
/** While this entry lives, no draw starts another check. */
const VERSION_CHECKED_KEY = 'version-checked';
const RECHECK_AFTER_SUCCESS_MS = 24 * 60 * 60 * 1000; // 24 hours
const RECHECK_AFTER_FAILURE_MS = 60 * 60 * 1000; // 1 hour

/** The argument that makes the HUD entry point run `refreshLatestVersion` and draw nothing. */
export const REFRESH_VERSION_ARG = '--refresh-version';

interface VersionInfo {
  latest: string;
}

function validateVersionInfo(data: unknown): VersionInfo | null {
  if (typeof data !== 'object' || data === null) return null;
  const obj = data as Record<string, unknown>;
  if (typeof obj.latest !== 'string') return null;
  return { latest: obj.latest };
}

function getCurrentVersion(devflowDir: string): string | null {
  // Try manifest.json first (most reliable for installed version)
  try {
    const manifestPath = path.join(devflowDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
    if (typeof manifest.version === 'string') return manifest.version;
  } catch {
    // Fall through
  }

  // Try package.json as fallback
  try {
    const pkgPath = path.join(getPackageRoot(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as Record<string, unknown>;
    if (typeof pkg.version === 'string') return pkg.version;
  } catch {
    // Fall through
  }

  return null;
}

/** Give npm only its executable search path, user folders and network settings. */
function windowsNpmEnv(root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { SystemRoot: root };
  for (const key of [
    'PATHEXT', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'npm_config_registry', 'npm_config_offline',
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  const entries = (process.env.PATH ?? '').split(';');
  env.PATH = entries.filter(entry => /^[a-z]:[\\/]/i.test(entry)).join(';');
  return env;
}

function versionCheckCommand() {
  if (process.platform !== 'win32') {
    return { file: 'npm', args: ['view', 'devflow-kit', 'version', '--json'], options: { cwd: homedir() } };
  }

  const root = process.env.SystemRoot;
  if (!root || !/^[a-z]:[\\/][^<>:"|?*\x00-\x1f]*$/i.test(root)) return null;
  const cwd = path.win32.join(root, 'System32');
  return {
    file: path.win32.join(cwd, 'cmd.exe'),
    args: ['/d', '/s', '/c', 'npm.cmd view devflow-kit version --json'],
    options: { cwd, windowsHide: true, env: windowsNpmEnv(root) },
  };
}

function fetchLatestVersion(): Promise<string | null> {
  const command = versionCheckCommand();
  if (!command) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      command.file,
      command.args,
      { ...command.options, timeout: 5000, killSignal: 'SIGKILL' },
      (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          resolve(typeof parsed === 'string' ? parsed : null);
        } catch {
          const trimmed = stdout.trim();
          resolve(trimmed || null);
        }
      },
    );
  });
}

function checkedLately(cacheDir: string): boolean {
  return readCache(cacheDir, VERSION_CHECKED_KEY, (data) => (data === true ? data : null)) !== null;
}

/** Ask npm for the newest version and save it. A failure keeps the last known version. */
export async function refreshLatestVersion(devflowDir: string): Promise<void> {
  const latest = await fetchLatestVersion();
  if (!latest) return;
  const cacheDir = hudCacheDir(devflowDir);
  await writeCache(cacheDir, VERSION_CACHE_KEY, { latest }, MAX_TTL_MS);
  await writeCache(cacheDir, VERSION_CHECKED_KEY, true, RECHECK_AFTER_SUCCESS_MS);
}

/**
 * D-HUD-NPM-DETACHED: no draw waits for npm. When a check is due, the draw starts it as a
 * process of its own and shows the last known version. The entry it writes first holds back
 * the next draws, so a registry that does not answer is asked once an hour.
 */
async function startVersionCheck(cacheDir: string): Promise<void> {
  await writeCache(cacheDir, VERSION_CHECKED_KEY, true, RECHECK_AFTER_FAILURE_MS);
  // In a folder that cannot be written, nothing would hold back the next draws.
  if (!checkedLately(cacheDir)) return;
  const entry = fileURLToPath(new URL('../index.js', import.meta.url));
  const child = spawn(process.execPath, [entry, REFRESH_VERSION_ARG], { cwd: homedir(), detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}

function compareVersions(current: string, latest: string): number {
  const a = current.split('.').map(Number);
  const b = latest.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) < (b[i] || 0)) return -1;
    if ((a[i] || 0) > (b[i] || 0)) return 1;
  }
  return 0;
}

export default async function versionBadge(
  ctx: GatherContext,
): Promise<ComponentResult | null> {
  const current = getCurrentVersion(ctx.devflowDir);
  if (!current) return null;

  const cacheDir = hudCacheDir(ctx.devflowDir); // authoritative path from cache.ts

  // Cache only the npm registry result (expensive); current is always live
  const info = readCache<VersionInfo>(cacheDir, VERSION_CACHE_KEY, validateVersionInfo);
  if (!checkedLately(cacheDir)) await startVersionCheck(cacheDir);

  if (info && compareVersions(current, info.latest) < 0) {
    const badge = `\u2726 Devflow v${info.latest} \u00B7 update: npx devflow-kit@latest init`;
    return { text: yellow(badge), raw: badge };
  }

  // Don't show version when up to date
  return null;
}
