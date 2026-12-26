import { INSTALLED_LABEL } from '../../core/provider-sign-in.js';
import { isFresh } from '../../core/provider-state-file.js';
import { ACCESS_WORDS, ROUTING_PROVIDERS } from '../../core/routing-providers.js';
import { dim, red, stripAnsi } from '../colors.js';
import type { ComponentResult, GatherContext } from '../types.js';

function formatAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** @D-PROVIDER-STATE-FILE Render only the validated snapshot. Do not infer routing from sign-in. */
export default async function providers(ctx: GatherContext): Promise<ComponentResult | null> {
  if (ctx.providerState === undefined) return null;
  const { snapshot, now } = ctx.providerState;
  const fresh = isFresh(snapshot, now);
  const compact = ctx.terminalWidth < 100;
  const parts: string[] = [];

  for (const row of snapshot.providers) {
    if (!row.active) continue;
    const { label, access } = ROUTING_PROVIDERS[row.id];
    const { missing } = ACCESS_WORDS[access];
    // A nonrenewable expiry is known even when the last check is stale.
    const pastExpiry = !row.renewable && row.expiresAt !== null && Date.parse(row.expiresAt) <= now;
    const problem = pastExpiry || (fresh && (row.state === 'signed_out' || row.state === 'expired'));
    if (compact && !problem) continue;
    if (problem) {
      parts.push(red(`${label} ${pastExpiry || row.state === 'expired' ? 'expired' : missing}`));
    } else {
      switch (row.state) {
        case 'signed_in': parts.push(label); break;
        case 'installed': parts.push(`${label} ${dim(`(${INSTALLED_LABEL})`)}`); break;
        case 'unknown': parts.push(`${label} ${dim('?')}`); break;
        case 'not_checked': parts.push(`${label} ${dim('unavailable')}`); break;
        case 'signed_out': parts.push(`${label} ${dim(missing)}`); break;
        case 'expired': parts.push(`${label} ${dim('expired')}`); break;
        default: row.state satisfies never;
      }
    }
  }

  if (snapshot.resultAt === null) parts.push(dim('checking'));
  else if (!fresh) parts.push(dim(`stale (${formatAge(now - snapshot.resultAt)})`));
  if (parts.length === 0) return null;
  const text = `${dim('Providers:')} ${parts.join(dim(', '))}`;
  return { text, raw: stripAnsi(text) };
}
