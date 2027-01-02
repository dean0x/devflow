import { join } from 'node:path';
import { scriptsDir } from './assets.js';
import { loadScript } from './evidence-policy.js';
import type { EvidencePolicyLoadError, Result, SurfaceKind } from './evidence-policy.js';

export interface ArchiveProject {
  readonly root: string;
  readonly key: string;
}

export interface ArchivePurgeTarget {
  readonly path: string;
  readonly storeId: string;
  readonly recordDev: number;
  readonly recordIno: number;
}

export interface ArchiveRun {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly code: string | undefined;
}

export type ArchiveStoreBlock =
  | { readonly kind: 'stand-alone'; readonly code: 'ARCHIVE_NEEDS_UPDATE' }
  | { readonly kind: 'store-unavailable'; readonly code: 'ARCHIVE_NEEDS_UPDATE'; readonly format?: true }
  | {
    readonly kind: 'other-sessions';
    readonly code: 'ARCHIVE_OTHER_SESSIONS';
    readonly storeId?: string;
    readonly forgetId?: string;
    readonly forgetProblem?: 'anchor' | 'session-id';
  };

export type ArchiveStoreCheck = { readonly kind: 'ready' } | ArchiveStoreBlock;

export type ArchiveSetupResult =
  | { readonly kind: 'ready' | 'turned-off'; readonly run: ArchiveRun }
  | { readonly kind: 'busy' | 'forbidden' | 'no-consent' }
  | { readonly kind: 'failed'; readonly code: string; readonly run?: ArchiveRun }
  | ArchiveStoreBlock;

export type ArchiveExecutableIssue =
  | { readonly kind: 'check' | 'version-check'; readonly code: string }
  | { readonly kind: 'old'; readonly minimum: string };

export interface ArchiveDoctor {
  readonly run: ArchiveRun;
  readonly archiveSetup: string | undefined;
  readonly curator: string | undefined;
  readonly executableIssue: ArchiveExecutableIssue | undefined;
}

/** The same lifecycle functions serve the package CLI and the installed start helper. */
export interface ArchiveSetupModule {
  resolveArchiveProject(cwd: string): Result<ArchiveProject, 'NO_PROJECT' | 'GIT_FAILED'>;
  readArchiveProjectPolicy(project: ArchiveProject): Result<'allowed' | 'forbidden', 'GIT_FAILED' | 'PROJECT_CONFIG_INVALID'>;
  checkArchiveStore(project: ArchiveProject, version: string | undefined, maxSessionEntries?: number): ArchiveStoreCheck;
  recordStoreBlock(devflowDir: string, project: ArchiveProject, store: ArchiveStoreBlock, grantId?: string): string | undefined;
  runArchiveEntry(devflowDir: string, cwd: string, argv: readonly string[]): ArchiveRun;
  diagnoseArchiveProject(devflowDir: string, project: ArchiveProject): ArchiveDoctor;
  setupArchiveProject(devflowDir: string, project: ArchiveProject): ArchiveSetupResult;
  uninstallArchiveProject(devflowDir: string, project: ArchiveProject, purge?: boolean, cleanupVersion?: string): ArchiveRun;
  archivePurgeTarget(project: ArchiveProject, dir: string): ArchivePurgeTarget | undefined;
  checkArchiveCleanupStore(project: ArchiveProject, purge: boolean): 'none' | 'legacy' | 'newer' | 'unavailable' | 'stand-alone';
  checkArchiveCleanupLauncher(devflowDir: string, oneTime: boolean): boolean;
  listArchiveSetupMarkers(devflowDir: string): Result<
    { readonly live: readonly string[]; readonly stale: readonly string[] }, 'SETUP_MARKERS_UNAVAILABLE'
  >;
}

const SURFACE = {
  resolveArchiveProject: 'function', readArchiveProjectPolicy: 'function', checkArchiveStore: 'function', runArchiveEntry: 'function',
  diagnoseArchiveProject: 'function', setupArchiveProject: 'function', uninstallArchiveProject: 'function',
  archivePurgeTarget: 'function', checkArchiveCleanupStore: 'function', checkArchiveCleanupLauncher: 'function',
  listArchiveSetupMarkers: 'function', recordStoreBlock: 'function',
} as const satisfies Record<keyof ArchiveSetupModule, SurfaceKind>;

export function loadArchiveSetup(dir = scriptsDir()): Result<ArchiveSetupModule, EvidencePolicyLoadError> {
  return loadScript(join(dir, 'lib', 'archive-setup.cjs'), SURFACE);
}
