import { join } from 'node:path';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import type { NoticeItem } from './provider-fallback.js';
import { isCanonicalUtc, isDoctorSignInState, type ProviderSignInState } from './provider-sign-in.js';
import type { Result } from './proxy-state.js';
import type { ProxyUpdateLock } from './proxy-update-lock.js';
import { readOwnFileSync } from './read-own-file.js';
import { isRoutingProviderId, ROUTING_PROVIDERS, type RoutingProviderId } from './routing-providers.js';

export const PROVIDER_STATE_FILE = 'proxy-provider-state.json';
export const PROVIDER_NOTICE_CLAIM_DIR = '.proxy-notice-seen';
export const PROVIDER_REFRESH_MIN_INTERVAL_MS = 60_000;
export const PROVIDER_STATE_MAX_AGE_MS = 6 * 60 * 60_000;
const filePolicy = { maxBytes: 16 * 1024, mode: 'exact-0600' } as const;

export interface ProviderStateRow {
  readonly id: RoutingProviderId;
  readonly state: ProviderSignInState;
  readonly expiresAt: string | null;
  readonly renewable: boolean;
  readonly active: boolean;
}

export const MAX_NOTICE_ITEMS = 8;
export const MAX_NOTICE_AGENTS = 999;
export type ProviderNotice = Readonly<{ occurrence: string; items: readonly NoticeItem[] }>;

// Schema 1 snapshots from before notice publication can omit the field.
export type ProviderState = Readonly<{
  schema: 1;
  providers: readonly ProviderStateRow[];
  notice?: ProviderNotice | null;
  readonly relayCapable?: true;
  /** A successful partial update still needs a full rule refresh. */
  ruleChangesSkipped?: true;
} & (
  | { checkStatus: 'ok'; resultAt: number; pendingSince: null }
  | { checkStatus: 'pending'; resultAt: number | null; pendingSince: number; ruleRepairRejected?: true }
)>;

export type ProviderStatePublication = ProviderState & Readonly<{ notice: ProviderNotice | null }>;
export type ProviderStateRead = { kind: 'absent' | 'invalid' } | { kind: 'valid'; value: ProviderState };

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isTime(value: unknown, now: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= now;
}

/** D-PROVIDER-PROOF: The file is untrusted input. A provider that its program proves never holds a sign-in result. */
function isSavedState(id: RoutingProviderId, state: unknown): state is ProviderSignInState {
  if (ROUTING_PROVIDERS[id].evidence === 'program') return state === 'installed' || state === 'not_checked' || state === 'unknown';
  return isDoctorSignInState(state);
}

function parseRow(value: unknown): ProviderStateRow | null {
  if (!hasExactKeys(value, ['id', 'state', 'expiresAt', 'renewable', 'active'])) return null;
  const { id, state, expiresAt, renewable, active } = value;
  if (typeof id !== 'string' || !isRoutingProviderId(id) || !isSavedState(id, state) ||
      (expiresAt !== null && !isCanonicalUtc(expiresAt)) || typeof renewable !== 'boolean' || typeof active !== 'boolean') return null;
  return { id, state, expiresAt, renewable, active };
}

function parseNoticeItem(value: unknown): NoticeItem | null {
  if (!hasExactKeys(value, ['kind', 'provider', 'agents'])) return null;
  const { kind, provider, agents } = value;
  if (kind !== 'turned-on' && kind !== 'written-back' && kind !== 'fell-back') return null;
  if (typeof provider !== 'string' || !isRoutingProviderId(provider)) return null;
  if (typeof agents !== 'number' || !Number.isInteger(agents) || agents < 0 || agents > MAX_NOTICE_AGENTS) return null;
  return { kind, provider, agents };
}

/** @D-PROVIDER-NOTICE Parse the same name in a snapshot and in the claim folder. */
export function parseNoticeOccurrenceTime(occurrence: string): number | null {
  const time = /^([0-9a-z]{1,11})-[0-9a-f]{16}$/u.exec(occurrence)?.[1];
  if (time === undefined || occurrence.length !== time.length + 17) return null;
  const published = Number.parseInt(time, 36);
  return Number.isSafeInteger(published) && published.toString(36) === time ? published : null;
}

/** @D-PROVIDER-NOTICE The occurrence can name an earlier publication of the same items. */
function parseNotice(value: unknown, resultAt: unknown): ProviderNotice | null {
  if (!hasExactKeys(value, ['occurrence', 'items']) || typeof resultAt !== 'number') return null;
  const { occurrence, items } = value;
  if (typeof occurrence !== 'string' || !Array.isArray(items) || items.length === 0 || items.length > MAX_NOTICE_ITEMS) return null;
  const published = parseNoticeOccurrenceTime(occurrence);
  if (published === null || published > resultAt) return null;
  const parsed: NoticeItem[] = [];
  for (const item of items as unknown[]) {
    const row = parseNoticeItem(item);
    if (row === null) return null;
    parsed.push(row);
  }
  return { occurrence, items: parsed };
}

function parseSnapshot(value: unknown, now: number): ProviderState | null {
  const keys = ['schema', 'resultAt', 'checkStatus', 'pendingSince', 'providers'];
  const hasKey = (key: string) => value !== null && typeof value === 'object' && Object.hasOwn(value, key);
  const rejected = hasKey('ruleRepairRejected');
  const skipped = hasKey('ruleChangesSkipped');
  const capable = hasKey('relayCapable');
  if (capable) keys.push('relayCapable');
  if (rejected) keys.push('ruleRepairRejected');
  if (skipped) keys.push('ruleChangesSkipped');
  const withNotice = hasExactKeys(value, [...keys, 'notice']);
  if (!withNotice && !hasExactKeys(value, keys)) return null;
  const { schema, resultAt, checkStatus, pendingSince } = value;
  if (rejected && (value.ruleRepairRejected !== true || checkStatus !== 'pending')) return null;
  if (skipped && value.ruleChangesSkipped !== true) return null;
  if (capable && value.relayCapable !== true) return null;
  const notice = value.notice === null ? null : parseNotice(value.notice, resultAt);
  if (withNotice && value.notice !== null && notice === null) return null;
  const extra = { ...(capable ? { relayCapable: true as const } : {}), ...(withNotice ? { notice } : {}), ...(skipped ? { ruleChangesSkipped: true as const } : {}) };
  if (schema !== 1 || !Array.isArray(value.providers) || value.providers.length > Object.keys(ROUTING_PROVIDERS).length) return null;
  const providers: ProviderStateRow[] = [];
  for (const raw of value.providers as unknown[]) {
    const row = parseRow(raw);
    if (row === null || providers.some(provider => provider.id === row.id)) return null;
    providers.push(row);
  }
  if (checkStatus === 'ok' && isTime(resultAt, now) && pendingSince === null) {
    return { schema, resultAt, checkStatus, pendingSince, providers, ...extra };
  }
  if (checkStatus === 'pending' && isTime(pendingSince, now) &&
      ((resultAt === null && providers.length === 0) || isTime(resultAt, pendingSince))) {
    return { schema, resultAt, checkStatus, pendingSince, providers, ...extra, ...(rejected ? { ruleRepairRejected: true } : {}) };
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
export async function writeProviderState(handle: ProxyUpdateLock, state: ProviderStatePublication): Promise<Result<void, 'lock-lost' | 'state-io'>> {
  if (!handle.stillHeld()) return { ok: false, error: 'lock-lost' };
  try {
    const written = await writeFileAtomicExclusive(join(handle.devflowDir, PROVIDER_STATE_FILE),
      `${JSON.stringify(state)}\n`, { exactMode: 0o600 }, handle.stillHeld);
    return written ? { ok: true, value: undefined } : { ok: false, error: 'lock-lost' };
  } catch {
    return { ok: false, error: 'state-io' };
  }
}
