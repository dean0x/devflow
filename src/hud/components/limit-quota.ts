import { LIMIT_PROVIDER_SPECS, MAX_LIMIT_ROWS, MAX_LIMIT_WINDOWS, ROUTING_PROVIDERS, limitPoolIndex } from '../../core/routing-providers.js';
import { dim, red } from '../colors.js';
import type { ComponentResult, GatherContext, LimitProviderId, LimitWindowKind, ProviderLimit, ProviderLimitWindow } from '../types.js';
import { renderQuotaWindow } from './usage-quota.js';

const PROVIDER_ORDER = ['gemini', 'kimi', 'cursor'] as const satisfies readonly LimitProviderId[];
const SEPARATOR = ' · ';

/** D-LIMIT-STALE: Hide a row at ten minutes since its last good reading. */
const LIMIT_STALE_AFTER_MS = 600_000;

/** D-LIMIT-MONTH-LABEL: Show calendar months as 1mo, not a fixed day count. */
function windowLabel(kind: LimitWindowKind): string {
  switch (kind) {
    case 'five_hour': return '5h';
    case 'week': return '7d';
    case 'month': return '1mo';
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}

/**
 * D-LIMIT-POOL-MAX: Compare live pools by percent, primary pool, then pool order.
 * D-LIMIT-LIMITED: Any live candidate in a pool that can limit sets the marker at 100% or with its over flag.
 */
function selectWindow(row: ProviderLimit, kind: LimitWindowKind, now: number) {
  const spec = LIMIT_PROVIDER_SPECS[row.id];
  let winner: ProviderLimitWindow | undefined;
  let rank = Infinity;
  let reset = false;
  let limited = false;

  for (const candidate of row.windows) {
    if (candidate.kind !== kind) continue;
    const poolIndex = limitPoolIndex(spec, candidate.pool, kind);
    const pool = spec.pools[poolIndex];
    const { usedPercent, resetsAt } = candidate;
    if (pool === undefined || !(usedPercent >= 0 && usedPercent <= 100) || !Number.isFinite(resetsAt)) continue;
    if (Math.round(resetsAt * 1000) <= now) {
      reset = true;
      continue;
    }

    limited ||= pool.canLimit && (candidate.limited || usedPercent >= 100);
    if (winner === undefined || usedPercent > winner.usedPercent ||
        (usedPercent === winner.usedPercent && poolIndex < rank)) {
      winner = candidate;
      rank = poolIndex;
    }
  }
  return { winner, reset, limited };
}

function renderProvider(row: ProviderLimit, now: number, compact: boolean): ComponentResult | null {
  if (row.windows.length > MAX_LIMIT_WINDOWS || now - row.observedAt >= LIMIT_STALE_AFTER_MS) return null;
  const parts: ComponentResult[] = [];
  let highest: ProviderLimitWindow | undefined;
  let limited = false;
  for (const kind of LIMIT_PROVIDER_SPECS[row.id].kinds) {
    const { winner, reset, limited: windowLimited } = selectWindow(row, kind, now);
    limited ||= windowLimited;
    if (winner) {
      // Kinds are in ascending order. On a tie, keep the longer kind.
      if (highest === undefined || winner.usedPercent >= highest.usedPercent) highest = winner;
      if (!compact) parts.push(renderQuotaWindow(windowLabel(kind), winner.usedPercent, winner.resetsAt));
    } else if (!compact && reset) {
      const raw = `${windowLabel(kind)} reset`;
      parts.push({ raw, text: dim(raw) });
    }
  }
  if (!highest) return null;
  if (compact) parts.push(renderQuotaWindow(windowLabel(highest.kind), highest.usedPercent, null));

  const label = `${ROUTING_PROVIDERS[row.id].label} `;
  return {
    text: dim(label) + parts.map(p => p.text).join(dim(SEPARATOR)) + (limited ? ` ${red('limited')}` : ''),
    raw: label + parts.map(p => p.raw).join(SEPARATOR) + (limited ? ' limited' : ''),
  };
}

/** D-LIMIT-LINE: Give each provider its own line. Below 100 columns show one live window without a countdown. */
export default async function limitQuota(ctx: GatherContext): Promise<ComponentResult | null> {
  const { providerLimits, terminalWidth } = ctx;
  if (!providerLimits?.length || providerLimits.length > MAX_LIMIT_ROWS) return null;
  const now = Date.now();
  const lines: ComponentResult[] = [];
  for (const id of PROVIDER_ORDER) {
    const row = providerLimits.find(limit => limit.id === id);
    if (!row) continue;
    const line = renderProvider(row, now, terminalWidth < 100);
    if (line) lines.push(line);
  }
  if (lines.length === 0) return null;
  return { text: lines.map(line => line.text).join('\n'), raw: lines.map(line => line.raw).join('\n') };
}
