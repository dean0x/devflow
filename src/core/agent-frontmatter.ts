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

import { checkModelLinePair, parseQualifiedModel } from './routing-providers.js';

const MODEL_RE = /^model:[ \t]*(.*?)[ \t]*$/m;
const PROVIDER_RE = /(?:^|(?<=\n))provider:([^\r\n]*)(?=\r?(?:\n|$))/;
const EFFORT_RE = /^effort:[ \t]*(.*?)[ \t]*$/m;

/** Trim only YAML inline spaces. Leave all other characters for the pair check. */
function providerValue(raw: string): string {
  return /^[\t -~]*$/.test(raw) ? raw.trim() : raw;
}

// ---------------------------------------------------------------------------
// Result type (local; matches codebase per-module pattern)
// ---------------------------------------------------------------------------

export type FrontmatterError =
  | 'no-frontmatter'
  | 'unterminated-frontmatter'
  | 'invalid-model'
  | 'invalid-provider'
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

  return Ok(MODEL_RE.exec(parts.value.fmBody)?.[1] ?? '');
}

/** An absent provider differs from an explicit empty or duplicate value. */
export function readFrontmatterProvider(content: string): Result<string | undefined, FrontmatterError> {
  const parts = parseFrontmatter(content);
  if (!parts.ok) return Err(parts.error);
  const { fmBody } = parts.value;
  const provider = PROVIDER_RE.exec(fmBody);
  if (provider === null) return Ok(undefined);
  const duplicate = PROVIDER_RE.test(fmBody.slice(provider.index + provider[0].length));
  return Ok(duplicate ? '' : providerValue(provider[1]));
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

  return Ok(EFFORT_RE.exec(parts.value.fmBody)?.[1] ?? '');
}

// ---------------------------------------------------------------------------
// rewriteAgentFrontmatter
// ---------------------------------------------------------------------------

export interface RewriteOptions {
  /** New model identifier. Omit it to keep the model line. */
  model?: string;
  /** Provider to place after the model. Omit it to remove the line on a model write. */
  provider?: string;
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

/** D-EFR-1: Remove one line and one adjacent EOL. Preserve all other blanks. */
function removeFrontmatterLine(body: string, match: RegExpExecArray | RegExpMatchArray): string {
  const start = match.index ?? 0;
  const end = start + match[0].length;
  if (end < body.length) return body.slice(0, start) + body.slice(end + (body[end] === '\r' ? 2 : 1));
  if (start === 0) return '';
  return body.slice(0, start - (body[start - 2] === '\r' ? 2 : 1));
}

/** D-MODEL-PROVIDER-PAIR: Remove duplicate lines in one pass, not one copy of the file per line. */
function pairProviderLine(body: string, provider: string | undefined, eol: string): string {
  const first = PROVIDER_RE.exec(body);
  if (first === null && provider === undefined) return body;
  if (first !== null && providerValue(first[1]) === provider) {
    const model = MODEL_RE.exec(body);
    if (model !== null && first.index === model.index + model[0].length + eol.length &&
        !PROVIDER_RE.test(body.slice(first.index + first[0].length))) return body;
  }
  // Only a last provider line needs its preceding EOL instead of its following EOL.
  const rest = body.replace(/(?:^|(?<=\n))provider:[^\r\n]*\r?\n/g, '');
  const last = PROVIDER_RE.exec(rest);
  const clean = last === null ? rest : removeFrontmatterLine(rest, last);
  if (provider === undefined) return clean;
  return clean.replace(MODEL_RE, match => `${match}${eol}provider: ${provider}`);
}

/**
 * Rewrite the `model:`, `provider:` and `effort:` lines in the first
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
 *  - `invalid-provider`: the supplied provider is not admitted or disagrees with the model.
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

  if (opts.provider !== undefined && (opts.model === undefined || checkModelLinePair(opts).kind === 'mismatch')) {
    return Err('invalid-provider');
  }

  let newBody = fmBody;
  if (opts.model !== undefined) {
    const modelMatch = MODEL_RE.exec(newBody);
    if (modelMatch === null) newBody = `model: ${opts.model}${eol}${newBody}`;
    else if (modelMatch[1] !== opts.model) newBody = newBody.replace(MODEL_RE, () => `model: ${opts.model}`);

    newBody = pairProviderLine(newBody, opts.provider, eol);
  }

  const effortMatch = EFFORT_RE.exec(newBody);
  if (opts.effort === null) {
    if (effortMatch !== null) newBody = removeFrontmatterLine(newBody, effortMatch);
  } else if (effortMatch !== null) {
    if (effortMatch[1] !== opts.effort) newBody = newBody.replace(EFFORT_RE, () => `effort: ${opts.effort}`);
  } else {
    const anchor = opts.provider !== undefined || (opts.model === undefined && PROVIDER_RE.test(newBody)) ? PROVIDER_RE : MODEL_RE;
    newBody = anchor.test(newBody)
      ? newBody.replace(anchor, match => `${match}${eol}effort: ${opts.effort}`)
      : `effort: ${opts.effort}${eol}${newBody}`;
  }

  const newContent = openDelim + newBody + eol + closeDelim + afterClose;
  const changed = newContent !== content;

  return Ok({ content: newContent, changed });
}

// ---------------------------------------------------------------------------
// Stamped tool entries — a separate concern from rewriteAgentFrontmatter
// ---------------------------------------------------------------------------

/**
 * Why stamping is NOT part of rewriteAgentFrontmatter: the rewriter manages the
 * `model:`, `provider:` and `effort:` lines and nothing else (it never reads or writes `tools:`,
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
