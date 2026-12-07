import { join } from 'node:path';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import { isCanonicalUtc, isDoctorSignInState, type DoctorSignInState } from './provider-sign-in.js';
import type { Result } from './proxy-state.js';
import type { ProxyUpdateLock } from './proxy-update-lock.js';
import { readOwnFileSync } from './read-own-file.js';
import { isRoutingProviderId, ROUTING_PROVIDERS, type RoutingProviderId } from './routing-providers.js';

export const PROVIDER_STATE_FILE = 'proxy-provider-state.json';
export const PROVIDER_REFRESH_MIN_INTERVAL_MS = 60_000;
export const PROVIDER_STATE_MAX_AGE_MS = 6 * 60 * 60_000;
const filePolicy = { maxBytes: 16 * 1024, mode: 'exact-0600' } as const;

export interface ProviderStateRow {
  readonly id: RoutingProviderId;
  readonly state: DoctorSignInState;
  readonly expiresAt: string | null;
  readonly renewable: boolean;
  readonly active: boolean;
}

export type ProviderState = Readonly<{ schema: 1; providers: readonly ProviderStateRow[] } & (
  | { checkStatus: 'ok'; resultAt: number; pendingSince: null }
  | { checkStatus: 'pending'; resultAt: number | null; pendingSince: number }
)>;

export type ProviderStateRead = { kind: 'absent' | 'invalid' } | { kind: 'valid'; value: ProviderState };

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isTime(value: unknown, now: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= now;
}

function parseRow(value: unknown): ProviderStateRow | null {
  if (!hasExactKeys(value, ['id', 'state', 'expiresAt', 'renewable', 'active'])) return null;
  const { id, state, expiresAt, renewable, active } = value;
  if (typeof id !== 'string' || !isRoutingProviderId(id) || !isDoctorSignInState(state) ||
      (expiresAt !== null && !isCanonicalUtc(expiresAt)) || typeof renewable !== 'boolean' || typeof active !== 'boolean') return null;
  return { id, state, expiresAt, renewable, active };
}

function parseSnapshot(value: unknown, now: number): ProviderState | null {
  if (!hasExactKeys(value, ['schema', 'resultAt', 'checkStatus', 'pendingSince', 'providers'])) return null;
  const { schema, resultAt, checkStatus, pendingSince } = value;
  if (schema !== 1 || !Array.isArray(value.providers) || value.providers.length > Object.keys(ROUTING_PROVIDERS).length) return null;
  const providers: ProviderStateRow[] = [];
  for (const raw of value.providers as unknown[]) {
    const row = parseRow(raw);
    if (row === null || providers.some(provider => provider.id === row.id)) return null;
    providers.push(row);
  }
  if (checkStatus === 'ok' && isTime(resultAt, now) && pendingSince === null) {
    return { schema, resultAt, checkStatus, pendingSince, providers };
  }
  if (checkStatus === 'pending' && isTime(pendingSince, now) &&
      ((resultAt === null && providers.length === 0) || isTime(resultAt, pendingSince))) {
    return { schema, resultAt, checkStatus, pendingSince, providers };
  }
  return null;
}

/** @D-PROVIDER-STATE-FILE Read one private, bounded snapshot without a lock. */
export function readProviderState(devflowDir: string, now = Date.now()): ProviderStateRead {
  const read = readOwnFileSync(join(devflowDir, PROVIDER_STATE_FILE), filePolicy);
  if (read.kind === 'absent') return { kind: 'absent' };
  if (read.kind !== 'ok') return { kind: 'invalid' };
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(read.bytes);
    const value = parseSnapshot(JSON.parse(text) as unknown, now);
    return value === null ? { kind: 'invalid' } : { kind: 'valid', value };
  } catch {
    return { kind: 'invalid' };
  }
}

export function isFresh(state: ProviderState, now = Date.now()): boolean {
  return state.checkStatus === 'ok' && now - state.resultAt < PROVIDER_STATE_MAX_AGE_MS;
}

export function isRefreshThrottled(state: ProviderState, now = Date.now()): boolean {
  return now - (state.pendingSince ?? state.resultAt) < PROVIDER_REFRESH_MIN_INTERVAL_MS;
}

/** @D-PROVIDER-STATE-FILE Check the handle again before the one atomic publication. */
export async function writeProviderState(handle: ProxyUpdateLock, state: ProviderState): Promise<Result<void, 'lock-lost' | 'state-io'>> {
  if (!handle.stillHeld()) return { ok: false, error: 'lock-lost' };
  try {
    const written = await writeFileAtomicExclusive(join(handle.devflowDir, PROVIDER_STATE_FILE),
      `${JSON.stringify(state)}\n`, { exactMode: 0o600 }, handle.stillHeld);
    return written ? { ok: true, value: undefined } : { ok: false, error: 'lock-lost' };
  } catch {
    return { ok: false, error: 'state-io' };
  }
}
