import { join } from 'node:path';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import type { Result } from './proxy-state.js';
import type { ProxyUpdateLock } from './proxy-update-lock.js';
import { readOwnFileSync, type OwnFileRead } from './read-own-file.js';
import { isRoutingProviderId, ROUTING_PROVIDERS, type RoutingProviderId } from './routing-providers.js';

export const OVERRIDE_FILE = 'proxy-providers.json';
const policy = { maxBytes: 4 * 1024, mode: 'private' } as const;
export type OverrideMap = Readonly<Partial<Record<Exclude<RoutingProviderId, 'together'>, 'on' | 'off'>>>;
/** `blockOff` names the providers whose routing block says off. Only `withBlockOff` sets it. */
type BlockOff = { blockOff?: ReadonlySet<RoutingProviderId> };
export type UnreadableReason = Extract<OwnFileRead, { kind: 'rejected' }>['reason'] | 'invalid';
export type OverrideRead = { kind: 'absent' } | ({ kind: 'valid'; map: OverrideMap } & BlockOff) |
  ({ kind: 'unreadable'; reason: UnreadableReason } & BlockOff);
export type OverrideWriteError = 'lock-lost' | 'unreadable-override' | 'invalid-override' | 'override-changed' | 'override-io';
/** One saved mode for each provider of the table, except Together. */
const MAX_SAVED_MODES = Object.keys(ROUTING_PROVIDERS).filter(id => id !== 'together').length;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

function isOverrideMap(value: unknown): value is OverrideMap {
  if (!object(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= MAX_SAVED_MODES && entries.every(([id, mode]) =>
    isRoutingProviderId(id) && id !== 'together' && (mode === 'on' || mode === 'off'));
}

function parseOverride(read: OwnFileRead): OverrideRead {
  if (read.kind === 'absent') return read;
  if (read.kind === 'rejected') return { kind: 'unreadable', reason: read.reason };
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(read.bytes);
    const record: unknown = JSON.parse(text);
    if (object(record) && Object.keys(record).length === 2 && Object.hasOwn(record, 'version') &&
        record.version === 1 && Object.hasOwn(record, 'providers') && isOverrideMap(record.providers)) {
      return { kind: 'valid', map: record.providers };
    }
  } catch {
    return { kind: 'unreadable', reason: 'invalid' };
  }
  return { kind: 'unreadable', reason: 'invalid' };
}

/** @D-PROVIDER-OVERRIDE Absence means auto. A file that cannot be read never means auto. */
export function readOverride(devflowDir: string): OverrideRead {
  return parseOverride(readOwnFileSync(join(devflowDir, OVERRIDE_FILE), policy));
}

/**
 * @D-PROVIDER-OFF-KEY A block that says off wins over each saved mode, also when
 * the modes cannot be read. Each reader of the modes uses this result.
 */
export function withBlockOff(override: OverrideRead, turnedOff: ReadonlySet<RoutingProviderId>): OverrideRead {
  if (turnedOff.size === 0) return override;
  return override.kind === 'absent' ? { kind: 'valid', map: {}, blockOff: turnedOff } : { ...override, blockOff: turnedOff };
}

/**
 * The text for a start that cannot apply the saved offs, because it cannot read
 * them. A delete of the file clears each saved off, so the repair comes first.
 */
export function unreadableOverrideMessage(devflowDir: string, reason: UnreadableReason): string {
  return `Devflow starts no routing while it cannot read the saved provider settings in ${join(devflowDir, OVERRIDE_FILE)} ` +
    `(cause: ${reason}). Repair the file: it must be your own regular file with mode 600 and valid JSON. ` +
    'Then run devflow proxy --enable. If you delete the file, you clear each saved off.';
}

/**
 * The providers with a saved off that the config does not hold. A `write`
 * provider stays on unless its block says off. A `read` provider stays on while
 * its block is on.
 */
export function savedOffWithoutKey(
  override: OverrideRead, { enabled, turnedOff }: Readonly<Record<'enabled' | 'turnedOff', ReadonlySet<RoutingProviderId>>>,
): ReadonlySet<RoutingProviderId> {
  const map: OverrideMap = override.kind === 'valid' ? override.map : {};
  return new Set(Object.keys(map).filter(isRoutingProviderId).filter(id => {
    if (id === 'together' || map[id] !== 'off') return false;
    const { offKey } = ROUTING_PROVIDERS[id];
    return offKey === 'write' ? !turnedOff.has(id) : offKey === 'read' && enabled.has(id);
  }));
}

/** @D-PROVIDER-OVERRIDE Only the provider command writes this file. Require the lock and a readable base. */
export async function writeOverride(handle: ProxyUpdateLock, map: OverrideMap): Promise<Result<void, OverrideWriteError>> {
  if (!handle.stillHeld()) return { ok: false, error: 'lock-lost' };
  if (!isOverrideMap(map)) return { ok: false, error: 'invalid-override' };
  const file = join(handle.devflowDir, OVERRIDE_FILE);
  const base = readOwnFileSync(file, policy);
  if (parseOverride(base).kind === 'unreadable') return { ok: false, error: 'unreadable-override' };
  let refused: OverrideWriteError = 'lock-lost';
  try {
    const written = await writeFileAtomicExclusive(file, `${JSON.stringify({ version: 1, providers: map })}\n`, { exactMode: 0o600 }, () => {
      if (!handle.stillHeld()) return false;
      refused = 'override-changed';
      const live = readOwnFileSync(file, policy);
      if (base.kind === 'absent') return live.kind === 'absent';
      return base.kind === 'ok' && live.kind === 'ok' && base.identity.dev === live.identity.dev &&
        base.identity.ino === live.identity.ino && base.bytes.equals(live.bytes);
    });
    return written ? { ok: true, value: undefined } : { ok: false, error: refused };
  } catch {
    return { ok: false, error: 'override-io' };
  }
}
