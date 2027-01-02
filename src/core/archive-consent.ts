import { join } from 'node:path';
import { scriptsDir } from './assets.js';
import { loadScript } from './evidence-policy.js';
import type { EvidencePolicyLoadError, Result, SurfaceKind } from './evidence-policy.js';

export interface ArchiveConsentEntry {
  readonly state: 'on' | 'off' | 'no';
  readonly id: string;
  readonly at: string;
}

export interface ArchiveConsent {
  readonly v: 1;
  readonly all: boolean;
  readonly bundle: string;
  readonly projects: Readonly<Record<string, ArchiveConsentEntry>>;
}

export interface ArchiveConsentDeps {
  readonly now?: () => Date;
  readonly randomId?: () => string;
}

interface ArchiveGrantOptions extends ArchiveConsentDeps {
  readonly check?: (version: string) => boolean;
}

export type ArchiveConsentState = { readonly kind: 'missing' } | { readonly kind: 'valid'; readonly consent: ArchiveConsent };
export type ArchiveConsentRead = Result<ArchiveConsentState, 'INVALID_CONSENT'>;
export type ArchiveConsentSnapshot = Extract<ArchiveConsentState, { kind: 'missing' }> |
  (Extract<ArchiveConsentState, { kind: 'valid' }> & { readonly revision: string });
export type ArchiveConsentSnapshotRead = Result<ArchiveConsentSnapshot, 'INVALID_CONSENT'>;

export type ArchiveConsentChange = Result<
  { readonly changed: boolean; readonly resetInvalid: boolean; readonly grantId?: string },
  'INVALID_CONSENT' | 'INVALID_CHANGE' | 'WRITE_FAILED' | 'LOCK_BUSY' | 'CONSENT_CHANGED' | 'TERMS_CHANGED' | 'GRANT_BLOCKED'
>;

/** The CLI uses the same consent reader and writer as the installed scripts. */
export interface ArchiveConsentModule {
  consentPath(devflowDir: string): string;
  readConsent(devflowDir: string): ArchiveConsentRead;
  readConsentSnapshot(devflowDir: string): ArchiveConsentSnapshotRead;
  acquireConsentLock(devflowDir: string): Result<
    { stillHeld(): boolean; release(): void }, 'INVALID_CONSENT' | 'LOCK_BUSY' | 'WRITE_FAILED'
  >;
  consentLockBlocker(devflowDir: string): 'INVALID_CONSENT' | 'LOCK_BUSY' | 'WRITE_FAILED' | undefined;
  listProjects(devflowDir: string): Result<readonly (readonly [string, ArchiveConsentEntry])[], 'INVALID_CONSENT'>;
  archiveConsentIsOn(consent: ArchiveConsent): boolean;
  projectHasConsent(consent: ArchiveConsent, projectKey: string, now?: Date): boolean;
  machineYes(devflowDir: string, version: string, options?: ArchiveConsentDeps & {
    readonly keepProjectOff?: () => boolean;
    readonly projectGrant?: { readonly key: string; readonly check: (version: string) => boolean };
  }): ArchiveConsentChange;
  recommendedYes(devflowDir: string, version: string, expected: ArchiveConsentSnapshot): ArchiveConsentChange;
  machineOff(devflowDir: string, refreshRevision?: boolean): ArchiveConsentChange;
  projectYes(devflowDir: string, projectKey: string, version: string, options?: ArchiveGrantOptions): ArchiveConsentChange;
  projectOff(devflowDir: string, projectKey: string, options?: ArchiveConsentDeps & { readonly expectedGrantId?: string }): ArchiveConsentChange;
  projectForbidden(devflowDir: string, projectKey: string, version?: string, deps?: ArchiveConsentDeps): ArchiveConsentChange;
  automaticYes(devflowDir: string, projectKey: string, options?: ArchiveGrantOptions): ArchiveConsentChange;
  setBundleVersion(devflowDir: string, version: string, expectedVersion?: string): ArchiveConsentChange;
}

const SURFACE = {
  consentPath: 'function', readConsent: 'function', readConsentSnapshot: 'function', acquireConsentLock: 'function',
  consentLockBlocker: 'function',
  listProjects: 'function', archiveConsentIsOn: 'function', projectHasConsent: 'function',
  machineYes: 'function', recommendedYes: 'function', machineOff: 'function', projectYes: 'function', projectOff: 'function',
  projectForbidden: 'function', automaticYes: 'function', setBundleVersion: 'function',
} as const satisfies Record<keyof ArchiveConsentModule, SurfaceKind>;

export function loadArchiveConsent(dir = scriptsDir()): Result<ArchiveConsentModule, EvidencePolicyLoadError> {
  return loadScript(join(dir, 'lib', 'archive-consent.cjs'), SURFACE);
}
