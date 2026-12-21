/** D-PROVIDER-AUTHORITY: The installed pin gates new use, not listener identity. */
export const PINNED_RELAY_VERSION = '0.15.1';

function parseRelayVersion(version: unknown): readonly [number, number, number] | null {
  if (typeof version !== 'string') return null;
  const match = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/.exec(version);
  return match?.[0] === version ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function compareRelayVersions(left: unknown, right: unknown): number | null {
  const a = parseRelayVersion(left);
  const b = parseRelayVersion(right);
  if (a === null || b === null) return null;
  return (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
}

export const RELAY_PID_POLICY = { maxBytes: 4096, mode: 'any' } as const;

export function parseRelayPid(bytes: Buffer): number | null {
  const first = bytes.toString('utf8').split('\n', 1)[0]?.trim() ?? '';
  if (!/^[1-9][0-9]{0,9}$/.test(first)) return null;
  const pid = Number(first);
  return pid <= 0x7fff_ffff ? pid : null;
}
