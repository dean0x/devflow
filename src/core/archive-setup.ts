import { join } from 'node:path';
import { scriptsDir } from './assets.js';
import { loadScript } from './evidence-policy.js';
import type { EvidencePolicyLoadError, Result, SurfaceKind } from './evidence-policy.js';

export interface ArchiveProject {
  readonly root: string;
  readonly key: string;
}

export interface ArchiveRun {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly code: string | undefined;
}

export type ArchiveSetupResult =
  | { readonly kind: 'ready'; readonly run: ArchiveRun }
  | { readonly kind: 'busy' | 'forbidden' | 'no-consent' }
  | { readonly kind: 'failed'; readonly code: string; readonly run?: ArchiveRun };

/** The same lifecycle functions serve the package CLI and the installed start helper. */
export interface ArchiveSetupModule {
  resolveArchiveProject(cwd: string): Result<ArchiveProject, 'NO_PROJECT' | 'GIT_FAILED'>;
  readArchiveProjectPolicy(project: ArchiveProject): Result<'allowed' | 'forbidden', 'GIT_FAILED' | 'PROJECT_CONFIG_INVALID'>;
  runArchiveEntry(devflowDir: string, cwd: string, argv: readonly string[]): ArchiveRun;
  setupArchiveProject(devflowDir: string, project: ArchiveProject): ArchiveSetupResult;
  uninstallArchiveProject(devflowDir: string, project: ArchiveProject, purge?: boolean): ArchiveRun;
}

const SURFACE = {
  resolveArchiveProject: 'function', readArchiveProjectPolicy: 'function', runArchiveEntry: 'function',
  setupArchiveProject: 'function', uninstallArchiveProject: 'function',
} as const satisfies Record<keyof ArchiveSetupModule, SurfaceKind>;

export function loadArchiveSetup(dir = scriptsDir()): Result<ArchiveSetupModule, EvidencePolicyLoadError> {
  return loadScript(join(dir, 'lib', 'archive-setup.cjs'), SURFACE);
}
