import type { ComponentResult, GatherContext } from '../types.js';
import { dim, green, yellow, red } from '../colors.js';
import { contextTokens, formatTokens, modelWindowSize } from '../context-window.js';

const BAR_WIDTH = 8;

/**
 * Context window usage component: `Context ██░░░░░░ 177k · 18%`.
 * The percent is a share of the real model window, not of the auto-compact
 * window that `used_percentage` uses (D-REAL-WINDOW, D-CONTEXT-TOKENS).
 * Bar and percent share a 3-tier color gradient: green / yellow / red.
 * Hidden when stdin has no window size or no usage data, or the usage is zero
 * (Claude Code sends zeros after /compact until the next API call).
 */
export default async function contextUsage(
  ctx: GatherContext,
): Promise<ComponentResult | null> {
  const window = modelWindowSize(ctx.stdin);
  const tokens = contextTokens(ctx.stdin);
  if (window === null || tokens === null || tokens === 0) return null;

  const pct = Math.round((tokens / window) * 100);
  const filled = Math.min(BAR_WIDTH, Math.round((pct / 100) * BAR_WIDTH));
  const empty = BAR_WIDTH - filled;

  let colorFn: (s: string) => string;
  if (pct < 50) {
    colorFn = green;
  } else if (pct < 80) {
    colorFn = yellow;
  } else {
    colorFn = red;
  }

  const filledBar = '█'.repeat(filled);
  const emptyBar = '░'.repeat(empty);
  const count = `${formatTokens(tokens)} · `;

  const raw = `Context ${filledBar}${emptyBar} ${count}${pct}%`;
  const text =
    dim('Context ') +
    colorFn(filledBar) +
    dim(emptyBar) +
    ' ' +
    dim(count) +
    colorFn(`${pct}%`);

  return { text, raw };
}
