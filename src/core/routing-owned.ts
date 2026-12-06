import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { MODEL_NAME_RE } from './agent-frontmatter.js';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import type { Result } from './proxy-state.js';
import type { ProxyUpdateLock } from './proxy-update-lock.js';
import { readOwnFileSync } from './read-own-file.js';
import { parseQualifiedModel } from './routing-providers.js';

export const ROUTING_OWNED_FILE = 'proxy-routing-owned.json';
const MAX_FALLBACKS = 64;
const policy = { maxBytes: 16 * 1024, mode: 'private' } as const;
export type FallbackValue = Readonly<{ claudeModel: 'opus' | 'sonnet' | 'haiku' }>;
export type FallbackMap = Readonly<Record<string, FallbackValue>>;
export type LiveFallbacks = Readonly<Record<string, unknown>>;
export type OwnedRead = { kind: 'absent' | 'unreadable' } | { kind: 'valid'; map: FallbackMap };
export type OwnedWriteError = 'lock-lost' | 'unreadable-owned' | 'invalid-owned' | 'owned-io';
export interface FallbackPlan {
  readonly next: LiveFallbacks;
  readonly release: readonly string[];
  readonly claim: FallbackMap;
  readonly dropped: number;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

function isOwnedMap(value: unknown): value is FallbackMap {
  if (!object(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= MAX_FALLBACKS && entries.every(([key, entry]) =>
    (MODEL_NAME_RE.test(key) || parseQualifiedModel(key).ok) && object(entry) && Object.keys(entry).length === 1 &&
    Object.hasOwn(entry, 'claudeModel') && ['opus', 'sonnet', 'haiku'].some(alias => alias === entry.claudeModel));
}

/** @D-FALLBACK-OWNERSHIP Read one bounded record of committed values, not a journal. */
export function readOwned(devflowDir: string): OwnedRead {
  const read = readOwnFileSync(join(devflowDir, ROUTING_OWNED_FILE), policy);
  if (read.kind === 'absent') return read;
  if (read.kind === 'ok') {
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(read.bytes);
      const record: unknown = JSON.parse(text);
      if (object(record) && Object.keys(record).length === 2 && Object.hasOwn(record, 'version') &&
          record.version === 1 && Object.hasOwn(record, 'authFallbacks') && isOwnedMap(record.authFallbacks)) {
        return { kind: 'valid', map: record.authFallbacks };
      }
    } catch {
      return { kind: 'unreadable' };
    }
  }
  return { kind: 'unreadable' };
}

function matches(live: LiveFallbacks, key: string, value: FallbackValue): boolean {
  return Object.hasOwn(live, key) && isDeepStrictEqual(live[key], value);
}

/** @D-FALLBACK-OWNERSHIP The exact committed value, not the name, gives ownership. */
export function planFallbacks(
  live: LiveFallbacks, generated: FallbackMap, owned: OwnedRead, keptProviders: (key: string) => boolean,
): FallbackPlan {
  const previous = owned.kind === 'valid' ? owned.map : {};
  const next = new Map(Object.entries(live).filter(([key]) => {
    const value = Object.hasOwn(previous, key) ? previous[key] : undefined;
    return value === undefined || !matches(live, key, value) || keptProviders(key);
  }));
  const claim: [string, FallbackValue][] = [];
  let dropped = 0;
  for (const [key, value] of Object.entries(generated).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (next.has(key)) continue;
    if (next.size >= MAX_FALLBACKS) { dropped++; continue; }
    next.set(key, value);
    if (!matches(live, key, value)) claim.push([key, value]);
  }
  const nextMap = Object.fromEntries(next);
  const release = Object.entries(previous).filter(([key, value]) =>
    !matches(live, key, value) || !matches(nextMap, key, value)).map(([key]) => key);
  return { next: nextMap, release, claim: Object.fromEntries(claim), dropped };
}

async function writeOwned(handle: ProxyUpdateLock, map: FallbackMap): Promise<Result<void, OwnedWriteError>> {
  if (!isOwnedMap(map)) return { ok: false, error: 'invalid-owned' };
  const bytes = `${JSON.stringify({ version: 1, authFallbacks: map })}\n`;
  if (Buffer.byteLength(bytes) > policy.maxBytes) return { ok: false, error: 'invalid-owned' };
  try {
    const written = await writeFileAtomicExclusive(join(handle.devflowDir, ROUTING_OWNED_FILE), bytes,
      { exactMode: 0o600 }, handle.stillHeld);
    return written ? { ok: true, value: undefined } : { ok: false, error: 'lock-lost' };
  } catch {
    return { ok: false, error: 'owned-io' };
  }
}

/** @D-FALLBACK-OWNERSHIP Release before the candidate. Stop the change if this step fails. */
export async function releaseOwned(handle: ProxyUpdateLock, keys: readonly string[]): Promise<Result<void, OwnedWriteError>> {
  if (!handle.stillHeld()) return { ok: false, error: 'lock-lost' };
  if (keys.length === 0) return { ok: true, value: undefined };
  const current = readOwned(handle.devflowDir);
  if (current.kind !== 'valid') return { ok: false, error: 'unreadable-owned' };
  const released = new Set(keys);
  return writeOwned(handle, Object.fromEntries(Object.entries(current.map).filter(([key]) => !released.has(key))));
}

/** @D-FALLBACK-OWNERSHIP Call only after the live rename succeeds. */
export async function claimOwned(handle: ProxyUpdateLock, claim: FallbackMap): Promise<Result<void, OwnedWriteError>> {
  if (!handle.stillHeld()) return { ok: false, error: 'lock-lost' };
  if (Object.keys(claim).length === 0) return { ok: true, value: undefined };
  const current = readOwned(handle.devflowDir);
  return writeOwned(handle, { ...(current.kind === 'valid' ? current.map : {}), ...claim });
}

/** @D-FALLBACK-OWNERSHIP After failure, restore only released values that still match the live config. */
export async function restoreAfterFailure(
  handle: ProxyUpdateLock, released: readonly string[], previous: FallbackMap, freshLive: LiveFallbacks,
): Promise<Result<void, OwnedWriteError>> {
  if (!handle.stillHeld()) return { ok: false, error: 'lock-lost' };
  const current = readOwned(handle.devflowDir);
  if (current.kind === 'unreadable') return { ok: false, error: 'unreadable-owned' };
  const keys = new Set(released);
  const restored = Object.entries(previous).filter(([key, value]) => keys.has(key) && matches(freshLive, key, value));
  if (restored.length === 0) return { ok: true, value: undefined };
  return writeOwned(handle, { ...(current.kind === 'valid' ? current.map : {}), ...Object.fromEntries(restored) });
}
