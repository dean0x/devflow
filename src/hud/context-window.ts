import type { StdinData } from './types.js';

/** A window size in a model id, for example `claude-opus-4-6[1m]`. */
const ID_WINDOW = /\[(\d+)\s*([km])\]/i;
/** A window size in a display name, for example `Opus 4.6 (1M context)`. */
const NAME_WINDOW = /\((\d+)\s*([km])\s*context\)/i;

/** True for a usable token count. Stdin is parsed without a schema, so check each value. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function parseWindow(text: string | undefined, pattern: RegExp): number | null {
  if (typeof text !== 'string') return null;
  const match = pattern.exec(text);
  if (!match) return null;
  const unit = match[2].toLowerCase() === 'm' ? 1_000_000 : 1000;
  return Number(match[1]) * unit;
}

/**
 * The real context window of the session model, in tokens, or null when unknown.
 *
 * D-REAL-WINDOW: Claude Code sends `context_window_size` as the model window.
 * The model id or display name can also state it (`[1m]`, `(1M context)`).
 * When both are present, the larger one wins, so a smaller reported base
 * never shrinks a window that the model name states.
 */
export function modelWindowSize(stdin: StdinData): number | null {
  const sizes = [
    stdin.context_window?.context_window_size,
    parseWindow(stdin.model?.id, ID_WINDOW),
    parseWindow(stdin.model?.display_name, NAME_WINDOW),
  ].filter((size): size is number => isCount(size) && size > 0);
  return sizes.length > 0 ? Math.max(...sizes) : null;
}

/**
 * The tokens now in the context window, or null when stdin has no usage data.
 *
 * D-CONTEXT-TOKENS: the count is input plus cache creation plus cache read
 * tokens from `current_usage`. Without `current_usage`, it is
 * `total_input_tokens`, which Claude Code computes as the same sum.
 */
export function contextTokens(stdin: StdinData): number | null {
  const cw = stdin.context_window;
  const usage = cw?.current_usage;
  if (usage) {
    const parts = [
      usage.input_tokens,
      usage.cache_creation_input_tokens,
      usage.cache_read_input_tokens,
    ].filter(isCount);
    if (parts.length > 0) return parts.reduce((sum, part) => sum + part, 0);
  }
  return isCount(cw?.total_input_tokens) ? cw.total_input_tokens : null;
}

/** A compact token count: `850`, `177k`. */
export function formatTokens(tokens: number): string {
  return tokens < 1000 ? String(Math.round(tokens)) : `${Math.round(tokens / 1000)}k`;
}
