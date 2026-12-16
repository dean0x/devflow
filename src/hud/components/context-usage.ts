import type { ComponentResult, GatherContext, StdinData } from '../types.js';
import { dim, green, yellow, red } from '../colors.js';
import { formatTokenCount } from '../token-format.js';

const BAR_WIDTH = 8;

type ContextWindow = NonNullable<StdinData['context_window']>;

/** A finite, non-negative number, or null. Stdin JSON is not validated upstream. */
function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Tokens in the context: input + cache read + cache creation.
 * `current_usage: null` (before the first API call) counts as 0 tokens.
 * Null when a positive window size or `current_usage.input_tokens` is missing.
 */
function contextTokens(cw: ContextWindow): { tokens: number; window: number } | null {
  const window = count(cw.context_window_size);
  if (window === null || window === 0) return null;
  const usage = cw.current_usage;
  if (usage === null) return { tokens: 0, window };
  const input = count(usage?.input_tokens);
  if (usage === undefined || input === null) return null;
  const tokens =
    input +
    (count(usage.cache_read_input_tokens) ?? 0) +
    (count(usage.cache_creation_input_tokens) ?? 0);
  return { tokens, window };
}

function tierColor(pct: number): (s: string) => string {
  if (pct < 50) return green;
  if (pct < 80) return yellow;
  return red;
}

/**
 * Context window usage component.
 * Shows tokens in the context against the window size, for example
 * `Context ██░░░░░░ 210k / 1M`. The bar fill and the green / yellow / red
 * tier use tokens / window.
 * Without `current_usage` or the window size, it falls back to Claude Code's
 * `used_percentage` (for example `Context ███░░░░░ 42%`).
 */
export default async function contextUsage(
  ctx: GatherContext,
): Promise<ComponentResult | null> {
  const cw = ctx.stdin.context_window;
  if (!cw) return null;

  let pct: number;
  let label: string;
  const usage = contextTokens(cw);
  if (usage) {
    pct = Math.round((usage.tokens / usage.window) * 100);
    label = `${formatTokenCount(usage.tokens)} / ${formatTokenCount(usage.window)}`;
  } else {
    const used = count(cw.used_percentage);
    if (used === null) return null;
    pct = Math.round(used);
    label = `${pct}%`;
  }

  const filled = Math.min(BAR_WIDTH, Math.round((pct / 100) * BAR_WIDTH));
  const filledBar = '█'.repeat(filled);
  const emptyBar = '░'.repeat(BAR_WIDTH - filled);
  const colorFn = tierColor(pct);

  const raw = `Context ${filledBar}${emptyBar} ${label}`;
  const text = dim('Context ') + colorFn(filledBar) + dim(emptyBar) + ' ' + colorFn(label);

  return { text, raw };
}
