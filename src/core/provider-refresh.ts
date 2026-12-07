import { unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanupDoctorMarker, runDoctorJson, type DoctorResult } from './doctor-json.js';
import { logProxyDiagnostic } from './proxy-log.js';
import { isProxyEnabled, readRoutingProviders, resolveProxyBin } from './proxy-state.js';
import { withProxyUpdateLock, type ProxyUpdateLock } from './proxy-update-lock.js';
import { isRefreshThrottled, PROVIDER_STATE_FILE, readProviderState, writeProviderState, type ProviderState } from './provider-state-file.js';
import { isRoutingProviderId, ROUTING_PROVIDERS } from './routing-providers.js';

const providerIds = Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId);
export interface ProviderRefreshOptions {
  readonly ifStale?: boolean;
  /** Install root for the frontmatter writer. Never pass it to the routing runtime. */
  readonly claudeDir?: string;
}
export interface LockedProviderRefreshOptions extends ProviderRefreshOptions {
  readonly doctorResult?: DoctorResult;
}
export interface ProviderRefreshDeps {
  readonly resolveBin?: typeof resolveProxyBin;
  readonly runDoctor?: typeof runDoctorJson;
  readonly log?: typeof logProxyDiagnostic;
}
export type ProviderRefreshOutcome = 'disabled' | 'busy' | 'unknown' | 'fresh' | 'ok' | 'pending' | 'failed';

/** @D-REFRESH-RUNNER Check state once without waiting for other writers. */
export async function refreshProviderState(devflowDir: string, opts: ProviderRefreshOptions, deps: ProviderRefreshDeps = {}): Promise<ProviderRefreshOutcome> {
  if (!(await isProxyEnabled(devflowDir))) return 'disabled';
  const locked = await withProxyUpdateLock(devflowDir, { wait: 'none' }, handle => refreshLocked(handle, opts, deps));
  if (locked.ok) return locked.value;
  if (locked.error === 'busy') return 'busy';
  await (deps.log ?? logProxyDiagnostic)(devflowDir, `[provider refresh] Update lock: ${locked.error}.`);
  return 'failed';
}

/** @D-REFRESH-RUNNER Recheck enabled and throttle under the lock. Publish only the snapshot. */
export async function refreshLocked(handle: ProxyUpdateLock, opts: LockedProviderRefreshOptions, deps: ProviderRefreshDeps = {}): Promise<ProviderRefreshOutcome> {
  const { devflowDir } = handle;
  if (!(await isProxyEnabled(devflowDir))) return 'disabled';
  if (!handle.stillHeld()) return 'failed';
  const previous = readProviderState(devflowDir);
  const prior = previous.kind === 'valid' ? previous.value : null;
  if (opts.ifStale && prior !== null && isRefreshThrottled(prior)) return 'fresh';

  let evidence = opts.doctorResult;
  if (evidence === undefined) {
    const runtime = await (deps.resolveBin ?? resolveProxyBin)();
    if (runtime.ok) {
      const result = await (deps.runDoctor ?? runDoctorJson)(handle, {
        binPath: runtime.value.binPath, configPath: join(devflowDir, 'proxy-routing.json'), devflowDir,
      });
      if (result.ok) evidence = result.value;
      else if (result.error === 'unknown') return 'unknown';
    }
  }

  const { enabled } = await readRoutingProviders(devflowDir);
  const now = Date.now();
  const state: ProviderState = evidence?.versionOk ? {
    schema: 1, resultAt: now, checkStatus: 'ok', pendingSince: null,
    providers: providerIds.map(id => {
      const { state, expiresAt, renewable } = evidence.providers[id];
      return { id, state, expiresAt, renewable, active: enabled.has(id) };
    }),
  } : {
    schema: 1, resultAt: prior?.resultAt ?? null, checkStatus: 'pending', pendingSince: now,
    providers: prior?.providers.map(row => ({ ...row, active: enabled.has(row.id) })) ?? [],
  };
  const written = await writeProviderState(handle, state);
  if (written.ok) return state.checkStatus;
  await (deps.log ?? logProxyDiagnostic)(devflowDir, `[provider refresh] Cannot publish provider state: ${written.error}.`);
  return 'failed';
}

/** @D-PROVIDER-CLEANUP-OWNER Uninstall defers the entire writer keep set unless the marker is clear. */
export function cleanupProviderState(handle: ProxyUpdateLock, devflowDir: string, mode: 'disable' | 'reset' | 'uninstall'): 'done' | 'busy' | 'unknown' {
  if (resolve(devflowDir) !== handle.devflowDir || !handle.stillHeld()) return 'busy';
  const marker = cleanupDoctorMarker(handle);
  if (mode === 'uninstall' && marker !== 'done') return marker;
  if (!handle.stillHeld()) return 'busy';
  try { unlinkSync(join(devflowDir, PROVIDER_STATE_FILE)); }
  catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return 'busy'; }
  return marker;
}
