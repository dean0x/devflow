import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, opendirSync, promises as fs, renameSync, rmdirSync, rmSync, writeFileSync, type Stats } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadArchiveConsent } from './archive-consent.js';
import { scriptsDir } from './assets.js';
import { loadScript } from './evidence-policy.js';
import type { EvidencePolicyLoadError, Result, SurfaceKind } from './evidence-policy.js';
import { resolvePackageBin } from './tokenmeter-bin.js';

export const ARCHIVE_PACKAGE = '@dean0x/archive';
const BIN_NAME = 'archive';
const MAX_FILES = 1024;
const MAX_BYTES = 64 * 1024 * 1024;
const IF_ABSENT = { throwIfNoEntry: false } as const;

type PlatformError = 'UNSUPPORTED_PLATFORM' | 'UNSUPPORTED_NODE';
type RuntimeError = PlatformError | 'MISSING_BIN';
type PlatformRuntime = { readonly platform: string; readonly nodeVersion: string };
export interface ArchiveLinkError { readonly code: 'SYMBOLIC_LINK'; readonly path: string }
export interface ArchiveRuntimeModule {
  isArchiveVersion(value: unknown): value is string;
  checkArchivePlatform(version?: string, runtime?: PlatformRuntime): Result<undefined, PlatformError>;
  checkArchiveRuntime(binPath: string | undefined, runtime?: PlatformRuntime, version?: string): Result<string, RuntimeError>;
  inspectBundlePath(devflowDir: string, version?: string): Result<string | undefined, ArchiveLinkError>;
  checkInstalledArchive(devflowDir: string, version: string, runtime?: PlatformRuntime): Result<string, RuntimeError | ArchiveLinkError>;
  isWindows(): boolean;
  windowsArchiveKeyFolder(key: string, home: string): string;
  isPrivateDirectory(stat: Stats): boolean;
  watchPaths(...paths: string[]): () => boolean;
  whileBusy<T>(run: () => T, ...paths: string[]): T;
}

const RUNTIME_SURFACE = {
  isArchiveVersion: 'function', checkArchivePlatform: 'function', checkArchiveRuntime: 'function',
  inspectBundlePath: 'function', checkInstalledArchive: 'function',
  isWindows: 'function', isPrivateDirectory: 'function', watchPaths: 'function', whileBusy: 'function', windowsArchiveKeyFolder: 'function',
} as const satisfies Record<keyof ArchiveRuntimeModule, SurfaceKind>;

export function loadArchiveRuntime(dir = scriptsDir()): Result<ArchiveRuntimeModule, EvidencePolicyLoadError> {
  return loadScript(join(dir, 'lib', 'archive-runtime.cjs'), RUNTIME_SURFACE);
}

export interface ArchivePackage {
  readonly version: string;
  readonly binPath: string;
}

export type ArchiveBundleError = RuntimeError | ArchiveLinkError | 'ARCHIVE_PACKAGE_UNAVAILABLE' | 'ARCHIVE_RUNTIME_UNAVAILABLE' | 'ARCHIVE_COPY_FAILED';
export type ArchiveBundleUpdateError = ArchiveBundleError | 'ARCHIVE_CONSENT_UNAVAILABLE' | 'ARCHIVE_CONSENT_UPDATE_FAILED';

/** Locate the self-contained ESM build. An explicit package folder supports local builds and tests. */
export async function resolveArchivePackage(packageDir?: string): Promise<Result<ArchivePackage, ArchiveBundleError>> {
  const runtime = loadArchiveRuntime();
  if (!runtime.ok) return { ok: false, error: 'ARCHIVE_RUNTIME_UNAVAILABLE' };
  const platform = runtime.value.checkArchivePlatform();
  if (!platform.ok && (platform.error !== 'UNSUPPORTED_PLATFORM' || !runtime.value.isWindows())) return platform;
  const unavailable = platform.ok ? { ok: false, error: 'ARCHIVE_PACKAGE_UNAVAILABLE' } as const : platform;
  try {
    const bin = packageDir === undefined
      ? await resolvePackageBin(ARCHIVE_PACKAGE, BIN_NAME)
      : { ok: true as const, value: { binPath: join(await fs.realpath(packageDir), 'dist', 'bin.js') } };
    if (!bin.ok) return unavailable;
    const { binPath } = bin.value;
    const root = dirname(dirname(binPath));
    if (binPath !== join(root, 'dist', 'bin.js') || !(await fs.lstat(dirname(binPath))).isDirectory()) return unavailable;
    const manifest: unknown = JSON.parse(await fs.readFile(join(root, 'package.json'), 'utf8'));
    if (!isArchiveManifest(manifest, runtime.value)) return unavailable;
    const supported = runtime.value.checkArchiveRuntime(binPath, undefined, manifest.version);
    return supported.ok ? { ok: true, value: { version: manifest.version, binPath } } : supported;
  } catch {
    return unavailable;
  }
}

function isArchiveManifest(value: unknown, runtime: ArchiveRuntimeModule): value is { version: string } {
  if (typeof value !== 'object' || value === null) return false;
  const manifest = value as Record<string, unknown>;
  const bin = manifest.bin;
  return manifest.name === ARCHIVE_PACKAGE && manifest.type === 'module' && runtime.isArchiveVersion(manifest.version) &&
    typeof bin === 'object' && bin !== null && 'archive' in bin && bin.archive === './dist/bin.js';
}

function privateArchiveDirectory(devflowDir: string, runtime: ArchiveRuntimeModule): string | undefined {
  if (!lstatSync(devflowDir, IF_ABSENT)?.isDirectory()) return undefined;
  const dir = join(devflowDir, 'archive');
  try { mkdirSync(dir, { mode: 0o700 }); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return undefined;
  }
  const stat = lstatSync(dir, IF_ABSENT);
  return stat !== undefined && runtime.isPrivateDirectory(stat) ? dir : undefined;
}

function stageArchiveFiles(source: string, stage: string, copyFile: typeof copyFileSync): boolean {
  const dir = opendirSync(source);
  let bytes = 0;
  try {
    // The published build has a flat dist folder with its entry, chunks and workers.
    for (let count = 0; count <= MAX_FILES; count++) {
      const entry = dir.readSync();
      if (entry === null) return true;
      if (count === MAX_FILES || !entry.isFile() || entry.name === 'package.json') return false;
      const from = join(source, entry.name);
      const stat = lstatSync(from);
      bytes += stat.size;
      if (!stat.isFile() || bytes > MAX_BYTES) return false;
      copyFile(from, join(stage, entry.name), constants.COPYFILE_EXCL);
    }
    return false;
  } finally {
    dir.closeSync();
  }
}

/** Publish the entire bundle at once. Never write into a version that another process can use. */
export function installArchiveBundle(
  devflowDir: string, source: ArchivePackage, copyFile = copyFileSync,
): Result<string, ArchiveBundleError> {
  const failure = { ok: false, error: 'ARCHIVE_COPY_FAILED' } as const;
  const runtime = loadArchiveRuntime();
  if (!runtime.ok) return { ok: false, error: 'ARCHIVE_RUNTIME_UNAVAILABLE' };
  const { binPath, version } = source;
  if (!runtime.value.isArchiveVersion(version)) return failure;
  const supported = runtime.value.checkArchiveRuntime(binPath, undefined, version);
  if (!supported.ok) return supported;
  const { isWindows, watchPaths, whileBusy } = runtime.value;
  let stage: string | undefined;
  let displaced: string | undefined;
  let stageIsOurs = () => false, backupIsOurs = () => !isWindows();
  let keepDisplaced = false;
  try {
    const location = runtime.value.inspectBundlePath(devflowDir, version);
    if (!location.ok) return location;
    const dir = privateArchiveDirectory(resolve(devflowDir), runtime.value);
    if (dir === undefined) return failure;
    const target = join(dir, version);
    const success = { ok: true, value: version } as const;
    const installed = () => runtime.value.checkInstalledArchive(devflowDir, version);
    const targetState = (): Result<'absent' | 'ready' | 'damaged', ArchiveBundleError> => {
      const stat = lstatSync(target, IF_ABSENT);
      if (stat === undefined) return { ok: true, value: 'absent' };
      const check = installed();
      if (check.ok) return { ok: true, value: 'ready' };
      if (check.error === 'MISSING_BIN' && stat.isDirectory()) return { ok: true, value: 'damaged' };
      return typeof check.error === 'object' ? check : failure;
    };
    const before = targetState();
    if (!before.ok) return before;
    if (before.value === 'ready') return success;

    stage = mkdtempSync(join(dir, '.stage-'));
    stageIsOurs = watchPaths(devflowDir, dir, stage);
    if (!stageArchiveFiles(dirname(binPath), stage, copyFile) || !lstatSync(join(stage, 'bin.js'), IF_ABSENT)?.isFile()) return failure;
    writeFileSync(join(stage, 'package.json'), '{"type":"module"}\n', { flag: 'wx', mode: 0o600 });
    if (lstatSync(target, IF_ABSENT) !== undefined) {
      const backup = mkdtempSync(join(dir, '.stage-'));
      displaced = backup;
      if (isWindows()) whileBusy(() => rmdirSync(backup), devflowDir, dir, backup);
      const latest = whileBusy(() => {
        const state = targetState();
        if (state.ok && state.value === 'damaged') renameSync(target, backup);
        return state;
      }, devflowDir, dir, target, backup);
      if (!latest.ok) return latest;
      if (latest.value === 'ready') return success;
      keepDisplaced = latest.value === 'damaged';
      if (keepDisplaced) backupIsOurs = watchPaths(devflowDir, dir, backup);
    }
    try {
      const staged = stage;
      const published = whileBusy(() => {
        if (!stageIsOurs()) return false;
        renameSync(staged, target);
        return true;
      }, devflowDir, dir, staged, join(staged, 'bin.js'), join(staged, 'package.json'), target);
      if (!published) return failure;
      stage = undefined;
    } catch {
      // A simultaneous install can publish this version first.
      const check = installed();
      if (!check.ok) return typeof check.error === 'object' ? check : failure;
    }
    keepDisplaced = false;
    return success;
  } catch {
    return failure;
  } finally {
    for (const path of [stage, keepDisplaced ? undefined : displaced]) {
      if (path === undefined) continue;
      const ours = path === stage ? stageIsOurs : backupIsOurs;
      try { whileBusy(() => { if (ours()) rmSync(path, { recursive: true, force: true }); }); } catch { /* Uninstall also removes stages. */ }
    }
  }
}

export interface ArchiveBundleOptions {
  readonly packageDir?: string;
  readonly copyFile?: typeof copyFileSync;
}

/** Re-init can select a new bundle, but only for an existing valid consent file. */
export async function updateArchiveBundle(
  devflowDir: string, options: ArchiveBundleOptions = {},
): Promise<Result<{ readonly updated: boolean }, ArchiveBundleUpdateError>> {
  const consent = loadArchiveConsent();
  if (!consent.ok) return { ok: false, error: 'ARCHIVE_CONSENT_UNAVAILABLE' };
  const previous = consent.value.readConsent(devflowDir);
  if (!previous.ok || previous.value.kind !== 'valid') return { ok: true, value: { updated: false } };
  const source = await resolveArchivePackage(options.packageDir);
  if (!source.ok) return source;
  const install = installArchiveBundle(devflowDir, source.value, options.copyFile);
  if (!install.ok) return install;
  const saved = consent.value.setBundleVersion(devflowDir, install.value, previous.value.consent.bundle);
  return saved.ok
    ? { ok: true, value: { updated: saved.value.changed } }
    : { ok: false, error: 'ARCHIVE_CONSENT_UPDATE_FAILED' };
}
