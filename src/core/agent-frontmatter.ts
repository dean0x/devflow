/**
 * Agent frontmatter rewriting utilities.
 *
 * Pure module — zero I/O. All functions take content strings and return
 * new content strings; callers own file reads and writes.
 *
 * Pure core-layer module, no Claude Code adapter concerns.
 * No process.exit(); all fallible paths return Result.
 *
 * Regex scoping guarantee: ALL operations are confined to the FIRST `---…---`
 * block. Model/effort lines in the document body are never touched.
 *
 * EOL safety: CRLF files are detected by checking the first frontmatter
 * delimiter line. The EOL token is threaded through all replacements so the
 * output preserves the file's original line-ending style byte-for-byte.
 */

import { parseQualifiedModel } from './routing-providers.js';

// ---------------------------------------------------------------------------
// Result type (local; matches codebase per-module pattern)
// ---------------------------------------------------------------------------

export type FrontmatterError =
  | 'no-frontmatter'
  | 'unterminated-frontmatter'
  | 'invalid-model'
  | 'invalid-effort';

// ---------------------------------------------------------------------------
// Model name validation
// ---------------------------------------------------------------------------

/**
 * Character and length limits for bare model names.
 *
 * Rules:
 *  - Start with an alphanumeric character.
 *  - Remaining characters: alphanumeric, dot, underscore, hyphen.
 *  - Total length: 1–64 characters.
 *
 * Accepts all real Anthropic model IDs (e.g. "claude-3-5-sonnet-20241022"),
 * devflow aliases ("sonnet", "opus", "haiku", "fable", "inherit"), and
 * well-formed third-party IDs (e.g. "gpt-5.6-sol").
 */
export const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** True when `model` passes the bare name grammar. */
export function isValidModelName(model: string): boolean {
  return MODEL_NAME_RE.test(model);
}

/** True when `model` has a supported qualifier and a valid id. */
export function isValidQualifiedModelName(model: string): boolean {
  return parseQualifiedModel(model).ok;
}

/** True when `model` is a bare or qualified agent model name. */
export function isValidAgentModelName(model: string): boolean {
  return isValidModelName(model) || isValidQualifiedModelName(model);
}

// ---------------------------------------------------------------------------
// Effort level validation
// ---------------------------------------------------------------------------

/** Effort levels that can appear in agent frontmatter. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevel = typeof EFFORT_LEVELS[number];

const EFFORT_LEVELS_SET: ReadonlySet<string> = new Set(EFFORT_LEVELS);

/** True when `value` is one of EFFORT_LEVELS. */
export function isEffortLevel(value: string): value is EffortLevel {
  return EFFORT_LEVELS_SET.has(value);
}

export type Result<T, E = FrontmatterError> =
  | { ok: true; value: T }
  | { ok: false; error: E };

function Ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

function Err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Detect EOL style from the opening `---` line.
 * Returns '\r\n' for CRLF files, '\n' for LF files.
 */
function detectEol(content: string): '\r\n' | '\n' {
  return content.startsWith('---\r\n') ? '\r\n' : '\n';
}

/**
 * Extract the frontmatter block (between the first pair of `---` delimiters).
 *
 * Returns:
 *   { fmBody, openDelim, closeDelim, afterClose }
 * where `fmBody` is the text between the two delimiters (excluding EOLs of
 * the delimiters themselves), and `afterClose` is everything after the
 * closing delimiter line.
 *
 * Frontmatter regex is scoped strictly to the first `---…---` block so a
 * `model:` line in the document body is never matched.
 */
interface FmParts {
  fmBody: string;
  openDelim: string;  // `---` + EOL
  closeDelim: string; // `---` + EOL  (or `---` at EOF)
  afterClose: string;
  eol: '\r\n' | '\n';
}

function parseFrontmatter(content: string): Result<FmParts, FrontmatterError> {
  const eol = detectEol(content);

  // Must begin with `---<EOL>`
  if (!content.startsWith(`---${eol}`)) {
    return Err('no-frontmatter');
  }

  // Regex for the FIRST `---…---` block only.
  // Capture groups: 1=body, 2=line-ending of closing delimiter (may be empty at EOF).
  const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;
  const m = FM_RE.exec(content);
  if (!m) {
    return Err('unterminated-frontmatter');
  }

  const fullMatch = m[0];
  const fmBody = m[1];
  const closeEol = m[2];

  const openDelim = `---${eol}`;
  const closeDelim = `---${closeEol}`;
  const afterClose = content.slice(fullMatch.length);

  return Ok({ fmBody, openDelim, closeDelim, afterClose, eol });
}

// ---------------------------------------------------------------------------
// readFrontmatterModel
// ---------------------------------------------------------------------------

/**
 * Read the `model:` value from the first frontmatter block.
 *
 * Returns Result<string, FrontmatterError> where the string is the trimmed
 * model identifier. Returns an error for missing or unterminated frontmatter.
 * Does NOT error if no `model:` line exists (returns Ok('')).
 *
 * Scoped to the frontmatter block only — a `model:` line in the body is ignored.
 */
export function readFrontmatterModel(content: string): Result<string, FrontmatterError> {
  const parts = parseFrontmatter(content);
  if (!parts.ok) return Err(parts.error);

  const MODEL_RE = /^model:[ \t]*(.*?)[ \t]*$/m;
  const m = MODEL_RE.exec(parts.value.fmBody);
  return Ok(m ? m[1] : '');
}

// ---------------------------------------------------------------------------
// readFrontmatterEffort
// ---------------------------------------------------------------------------

/**
 * Read the `effort:` value from the first frontmatter block.
 *
 * D-SHIPPED-EFFORT: an agent's shipped effort is part of its shipped default,
 * the same as its model, so the reader that answers "what did devflow ship?"
 * must see both. This is the effort twin of readFrontmatterModel and has the
 * same contract: it reads only the leading frontmatter block (an `effort:`
 * line in the body is ignored), returns Ok('') when no `effort:` line exists,
 * and returns an error for missing or unterminated frontmatter.
 *
 * The value is returned as written. Whether it is a valid effort level is the
 * caller's decision (loadShippedAgentDefaults owns that check against
 * EFFORT_LEVELS), so a typo in a shipped file is reported rather than hidden here.
 */
export function readFrontmatterEffort(content: string): Result<string, FrontmatterError> {
  const parts = parseFrontmatter(content);
  if (!parts.ok) return Err(parts.error);

  const EFFORT_RE = /^effort:[ \t]*(.*?)[ \t]*$/m;
  const m = EFFORT_RE.exec(parts.value.fmBody);
  return Ok(m ? m[1] : '');
}

// ---------------------------------------------------------------------------
// rewriteAgentFrontmatter
// ---------------------------------------------------------------------------

export interface RewriteOptions {
  /** New model identifier. Omit it to keep the model line. */
  model?: string;
  /**
   * Effort level to set, or null to remove the effort line.
   * Use null, not the stored `inherit` value, to follow session effort.
   */
  effort: string | null;
}

export interface RewriteResult {
  /** The (possibly updated) file content. */
  content: string;
  /**
   * True when the output is byte-different from the input.
   * False means the input was already in the desired state.
   */
  changed: boolean;
}

/**
 * Rewrite the `model:` and optionally `effort:` lines in the first
 * frontmatter block of `content`.
 *
 * Rules:
 *  - Only the FIRST `---…---` block is modified; body bytes are untouched.
 *  - EOL style (LF or CRLF) is detected and preserved throughout.
 *  - `effort: null` removes the effort line and exactly one adjacent EOL
 *    (preceding when effort is last, trailing otherwise) — no global collapse.
 *  - When effort is a string: insert after model line (if absent) or replace
 *    existing effort line.
 *  - `changed` is a byte-level comparison — cheap idempotency check.
 *
 * Returns Result error for:
 *  - `no-frontmatter`: content does not begin with `---<EOL>`.
 *  - `unterminated-frontmatter`: opening `---` has no closing `---`.
 *  - `invalid-model`: the model name fails the bare and qualified grammars.
 *  - `invalid-effort`: the effort is neither a level nor null.
 */
export function rewriteAgentFrontmatter(
  content: string,
  opts: RewriteOptions,
): Result<RewriteResult, FrontmatterError> {
  // Reject names that cannot be written as plain model scalars.
  if (opts.model !== undefined && !isValidAgentModelName(opts.model)) {
    return Err('invalid-model');
  }
  if (opts.effort !== null && !isEffortLevel(opts.effort)) {
    return Err('invalid-effort');
  }

  const partsResult = parseFrontmatter(content);
  if (!partsResult.ok) return Err(partsResult.error);

  const { fmBody, openDelim, closeDelim, afterClose, eol } = partsResult.value;

  // -------------------------------------------------------------------------
  // 1. Update model line
  // -------------------------------------------------------------------------
  const MODEL_RE = /^model:[ \t]*(.*?)[ \t]*$/m;
  const modelMatch = MODEL_RE.exec(fmBody);
  const currentModel = modelMatch ? modelMatch[1] : '';

  let newBody = fmBody;

  if (opts.model !== undefined && currentModel !== opts.model) {
    if (modelMatch) {
      // Replace the first model line (only)
      newBody = newBody.replace(MODEL_RE, `model: ${opts.model}`);
    } else {
      // No model line — insert before the first key-value line as a fallback.
      // (All real agent files have a model line, so this path exists for robustness.)
      newBody = `model: ${opts.model}${eol}${newBody}`;
    }
  }

  // -------------------------------------------------------------------------
  // 2. Update effort line
  // -------------------------------------------------------------------------
  const EFFORT_RE = /^effort:[ \t]*(.*?)[ \t]*$/m;
  const effortMatch = EFFORT_RE.exec(newBody);
  const currentEffort = effortMatch ? effortMatch[1] : null;

  if (opts.effort !== null) {
    // Add or replace
    if (effortMatch) {
      if (currentEffort !== opts.effort) {
        newBody = newBody.replace(EFFORT_RE, () => `effort: ${opts.effort}`);
      }
    } else {
      // Insert immediately after the model line
      const MODEL_RE2 = /^model:[ \t]*.*$/m;
      newBody = MODEL_RE2.test(newBody)
        ? newBody.replace(MODEL_RE2, (match) => `${match}${eol}effort: ${opts.effort}`)
        : `effort: ${opts.effort}${eol}${newBody}`;
    }
  } else {
    // effort: null — remove effort line if present.
    //
    // D-EFR-1: Remove ONLY the matched effort line plus exactly one adjacent
    // EOL. Never run a global \n{2,} collapse — that would silently corrupt
    // any multi-line YAML value that legitimately contains a blank line.
    //
    // EOL consumed:
    //   • effort is last line  → consume the PRECEDING \r?\n (no trailing EOL
    //     exists in fmBody), so reassembly doesn't produce a stray blank line.
    //   • effort is mid-body   → consume the TRAILING \r?\n after the line.
    //   • effort is first+only → clear the body entirely.
    if (effortMatch) {
      const effortStart = effortMatch.index;
      const effortEnd = effortStart + effortMatch[0].length;

      if (effortEnd < newBody.length) {
        // Not the last line: swallow the trailing EOL (\r?\n) after the line.
        const trailingEolLen = newBody[effortEnd] === '\r' ? 2 : 1;
        newBody = newBody.slice(0, effortStart) + newBody.slice(effortEnd + trailingEolLen);
      } else if (effortStart > 0) {
        // Last line: swallow the preceding EOL (\r?\n) before the line.
        const eolStart = (effortStart >= 2 && newBody[effortStart - 2] === '\r')
          ? effortStart - 2
          : effortStart - 1;
        newBody = newBody.slice(0, eolStart) + newBody.slice(effortEnd);
      } else {
        // effort is the first and only line — clear the body.
        newBody = '';
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. Reassemble and check for changes
  // -------------------------------------------------------------------------
  const newContent = openDelim + newBody + eol + closeDelim + afterClose;
  const changed = newContent !== content;

  return Ok({ content: newContent, changed });
}

// ---------------------------------------------------------------------------
// Stamped tool entries — a separate concern from rewriteAgentFrontmatter
// ---------------------------------------------------------------------------

/**
 * Why stamping is NOT part of rewriteAgentFrontmatter: the rewriter manages the
 * `model:` and `effort:` lines and nothing else (it never reads or writes `tools:`,
 * `disallowedTools:`, `omitClaudeMd:` or `skills:`), so `devflow agents` and the proxy
 * can reapply a mapping to any installed agent without ever touching its tool policy.
 * The functions below are the one place a `tools:` line is edited after the build, and
 * they edit one kind of entry only: a WHOLE-SERVER entry.
 *
 * D-WHOLE-SERVER-ENTRY: Claude Code's allowlist has no wildcard or pattern form for a
 * connected tool server, so a server's tools are granted by naming the server:
 * `mcp__<server>` grants every tool that server exposes. An entry that names a tool
 * (`mcp__<server>__<tool>`) is a different thing and is never stamped, replaced or
 * removed here, so the two kinds cannot be confused: the server name carries no double
 * underscore, which is what separates it from its tool.
 */

export type StampToolsError = FrontmatterError | 'invalid-tool' | 'no-tools-line';

const WHOLE_SERVER_PREFIX = 'mcp__';

/** A server name as it appears in a whole-server entry: the charset Claude Code keeps, no `__`. */
const WHOLE_SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * True when `tool` is a whole-server allowlist entry: `mcp__` and a server name of
 * 1-64 characters from `[A-Za-z0-9_-]` with no `__` (D-WHOLE-SERVER-ENTRY).
 */
export function isWholeServerTool(tool: string): boolean {
  if (!tool.startsWith(WHOLE_SERVER_PREFIX)) return false;
  const name = tool.slice(WHOLE_SERVER_PREFIX.length);
  return WHOLE_SERVER_NAME_RE.test(name) && !name.includes('__');
}

/** The single-line inline form `tools: ["A", "B"]`, within a frontmatter body. */
const INLINE_TOOLS_RE = /^tools:[ \t]*\[([^\r\n]*)\][ \t]*(?=\r?$)/m;

function toolItems(inner: string): string[] {
  return inner.split(',').filter(item => item.trim() !== '');
}

function unquoteTool(item: string): string {
  return item.trim().replace(/^(["'])(.*)\1$/, '$2');
}

/**
 * Replace the whole-server entries of the first frontmatter block's inline `tools:` line
 * with `extraTools`, and touch nothing else.
 *
 * Idempotent: stamping the same list twice yields the same bytes, and stamping a new list
 * replaces the previous one rather than adding to it. Every other entry of the line keeps
 * its original text, and every other byte of the file (other keys, the body, CRLF or LF)
 * is untouched. An empty `extraTools` removes the stamp.
 *
 * Rejects, rather than repairs: an entry that is not a whole-server entry (`invalid-tool`;
 * it would otherwise reach the frontmatter as free text), a file with no inline
 * `tools: [...]` line (`no-tools-line`; a block-list `tools:` is not edited) and a file
 * with no well-formed frontmatter.
 *
 * Pure function — no I/O.
 */
export function stampAgentTools(
  content: string,
  extraTools: readonly string[],
): Result<RewriteResult, StampToolsError> {
  for (const tool of extraTools) {
    if (!isWholeServerTool(tool)) return Err('invalid-tool');
  }

  const parts = parseFrontmatter(content);
  if (!parts.ok) return Err(parts.error);
  const { fmBody, openDelim, closeDelim, afterClose, eol } = parts.value;

  const match = INLINE_TOOLS_RE.exec(fmBody);
  if (!match) return Err('no-tools-line');

  const rawItems = toolItems(match[1]);
  const kept = rawItems.filter(item => !isWholeServerTool(unquoteTool(item)));
  const stamped = [...new Set(extraTools)].map(tool => `"${tool}"`);
  // Nothing to remove and nothing to add: the line, whatever its spacing, is already right.
  if (kept.length === rawItems.length && stamped.length === 0) return Ok({ content, changed: false });

  // The kept entries keep their own text; only the edges lose the padding that no longer
  // borders a neighbour, so the appended entries land after `, ` and the line stays one shape.
  const keptText = kept
    .map((item, i) => {
      const lead = i === 0 ? item.trimStart() : item;
      return i === kept.length - 1 ? lead.trimEnd() : lead;
    })
    .join(',');
  const inner = [keptText, stamped.join(', ')].filter(text => text !== '').join(', ');
  const line = `tools: [${inner}]`;

  const newBody = fmBody.slice(0, match.index) + line + fmBody.slice(match.index + match[0].length);
  const newContent = openDelim + newBody + eol + closeDelim + afterClose;
  return Ok({ content: newContent, changed: newContent !== content });
}

/**
 * The whole-server entries of the first frontmatter block's inline `tools:` line, in
 * order. Ok([]) when the line carries none; an error when there is no line to read.
 * Pure function — no I/O.
 */
export function readStampedTools(content: string): Result<string[], StampToolsError> {
  const parts = parseFrontmatter(content);
  if (!parts.ok) return Err(parts.error);
  const match = INLINE_TOOLS_RE.exec(parts.value.fmBody);
  if (!match) return Err('no-tools-line');
  return Ok(toolItems(match[1]).map(unquoteTool).filter(isWholeServerTool));
}

/**
 * The text a converge installs for an agent: the variant `source` wearing the whole-server
 * entries the installed copy carries. The stamp is applied at install and by
 * `devflow tracker --servers`, never by a converge, so a converge only CARRIES it. Without
 * the carry, switching an agent between prompt variants would drop its stamp and compare
 * unequal to the installed copy on every run.
 *
 * For other agents, remove any whole-server entries from the source.
 * A stamped agent keeps its source when there is nothing safe to carry: either side has no
 * well-formed inline `tools:` line, or the installed copy carries no entries.
 * Pure function — no I/O.
 */
export function carryStampedTools(source: string, installed: string, carry = true): string {
  if (!carry) {
    const stripped = stampAgentTools(source, []);
    return stripped.ok ? stripped.value.content : source;
  }
  const carried = readStampedTools(installed);
  if (!carried.ok || carried.value.length === 0) return source;
  const stamped = stampAgentTools(source, carried.value);
  return stamped.ok ? stamped.value.content : source;
}
