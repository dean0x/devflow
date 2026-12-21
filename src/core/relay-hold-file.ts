import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import { PROVIDER_STATE_MAX_AGE_MS } from './provider-state-file.js';
import type { ProxyUpdateLock } from './proxy-update-lock.js';
import { readOwnFileSync, type OwnFileRead } from './read-own-file.js';
import { compareRelayVersions, parseRelayPid, PINNED_RELAY_VERSION, RELAY_PID_POLICY } from './relay-facts.js';

export const RELAY_HOLD_FILE = 'proxy-relay-hold.json';
const RELAY_HOLD_RENEW_MS = PROVIDER_STATE_MAX_AGE_MS / 2;
const HOLD_POLICY = { maxBytes: 512, mode: 'exact-0600' } as const;
const HOLD_KEYS = ['schema', 'at', 'pid', 'running', 'count', 'commands'] as const;

type DesiredHold = Readonly<{ pid: number; running: string | null; count: number; commands: boolean }>;
type RelayHold = DesiredHold & Readonly<{ schema: 1; at: number }>;
type HoldWriteResult = { ok: true; value: undefined } | { ok: false; error: 'lock-lost' | 'state-io' | 'invalid-state' };
const saved = { ok: true, value: undefined } as const;

function hasHoldKeys(value: unknown): value is Record<(typeof HOLD_KEYS)[number], unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === HOLD_KEYS.length && HOLD_KEYS.every(key => Object.hasOwn(value, key));
}

function parseHold(value: unknown): RelayHold | null {
  if (!hasHoldKeys(value)) return null;
  const { schema, at, pid, running, count, commands } = value;
  if (schema !== 1 || typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 999 ||
      typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0 ||
      typeof pid !== 'number' || !Number.isInteger(pid) || pid < 1 || pid > 0x7fff_ffff || typeof commands !== 'boolean') return null;
  if (running !== null) {
    const order = compareRelayVersions(running, PINNED_RELAY_VERSION);
    if (typeof running !== 'string' || order === null || order >= 0) return null;
  }
  return { schema, at, pid, running, count, commands };
}

function decodeHold(read: OwnFileRead): RelayHold | null {
  if (read.kind !== 'ok') return null;
  try {
    return parseHold(JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(read.bytes)) as unknown);
  } catch {
    return null;
  }
}

function matchesSavedRelayPid(dir: string, pid: number): boolean {
  const saved = readOwnFileSync(join(dir, 'proxy.pid'), RELAY_PID_POLICY);
  return saved.kind === 'ok' && parseRelayPid(saved.bytes) === pid;
}

/** A preflight for a locked clear. Age does not prevent a clear. */
export function hasRelayHoldForSavedPid(dir: string): boolean {
  const record = decodeHold(readOwnFileSync(join(dir, RELAY_HOLD_FILE), HOLD_POLICY));
  return record !== null && matchesSavedRelayPid(dir, record.pid);
}

/** @D-RELAY-HOLD-DISPLAY Verify the file and its PID before the liveness check. */
export function readRelayHold(dir: string, now = Date.now(),
  { isAlive = pid => process.kill(pid, 0) }: { readonly isAlive?: (pid: number) => boolean } = {},
): RelayHold | null {
  const record = decodeHold(readOwnFileSync(join(dir, RELAY_HOLD_FILE), HOLD_POLICY));
  if (record === null || record.at > now || now - record.at > PROVIDER_STATE_MAX_AGE_MS) return null;
  if (!matchesSavedRelayPid(dir, record.pid)) return null;
  try {
    return isAlive(record.pid) ? record : null;
  } catch {
    return null;
  }
}

/** @D-RELAY-HOLD-DISPLAY Publish only a new value or a renewal under the update lock. */
export async function writeRelayHold(handle: ProxyUpdateLock, desired: DesiredHold, now: number): Promise<HoldWriteResult> {
  if (!handle.stillHeld()) return { ok: false, error: 'lock-lost' };
  const record = parseHold({ ...desired, schema: 1, at: now });
  if (record === null) return { ok: false, error: 'invalid-state' };
  const path = join(handle.devflowDir, RELAY_HOLD_FILE);
  const prior = decodeHold(readOwnFileSync(path, HOLD_POLICY));
  if (prior !== null && prior.at <= now && now - prior.at <= RELAY_HOLD_RENEW_MS &&
      prior.pid === record.pid && prior.running === record.running && prior.count === record.count &&
      prior.commands === record.commands) return saved;
  try {
    const written = await writeFileAtomicExclusive(path, `${JSON.stringify(record)}\n`, { exactMode: 0o600 }, handle.stillHeld);
    return written ? saved : { ok: false, error: 'lock-lost' };
  } catch {
    return { ok: false, error: 'state-io' };
  }
}

/** @D-RELAY-HOLD-DISPLAY Clear only the current relay's record. Age does not prevent a clear. */
export function clearRelayHold(handle: ProxyUpdateLock, pid: number): HoldWriteResult {
  const path = join(handle.devflowDir, RELAY_HOLD_FILE);
  const read = readOwnFileSync(path, HOLD_POLICY);
  if (read.kind === 'rejected' && read.reason === 'io') return { ok: false, error: 'state-io' };
  if (decodeHold(read)?.pid !== pid) return saved;
  if (!handle.stillHeld()) return { ok: false, error: 'lock-lost' };
  try {
    unlinkSync(path);
    return saved;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? saved : { ok: false, error: 'state-io' };
  }
}
