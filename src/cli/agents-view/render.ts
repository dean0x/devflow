/** Pure renderer for the agents picker. Each row fits an 80-column terminal. */

import {
  bold,
  dim,
  green,
  yellow,
  cyan,
  gray,
  stripAnsi,
  truncate,
} from '../../core/ansi.js';
import { padToVisible, truncateVisible, sanitizeCell } from '../tui/cells.js';
import {
  isDirtyModel,
  isDirtyEffort,
  unsavedCount,
  choiceFor,
  effortCycleFor,
  hasRemovedRoute,
  lockedProviderFor,
  lockedReason,
  persistedModelFor,
  persistedProviderFor,
  rowState,
  type AgentRow,
  type AgentsViewState,
} from './state.js';
import { AGENT_STATE_LABELS, formatEffortDisplay } from '../../core/agent-state.js';
import type { ProviderSignInLabel } from '../../core/provider-fallback.js';
import { limitHere } from '../../core/windows-limits.js';
import { CLAUDE_PROVIDER_LABEL, OLD_RELAY_NOTICE, RELAY_FAILED_PREFIX, RELAY_HOLD_PREFIX, ROUTING_PROVIDERS } from '../../core/routing-providers.js';

// ---------------------------------------------------------------------------
// Layout constants
// ---------------------------------------------------------------------------

/** Non-viewport fixed lines in a rendered frame (see layout comment above). */
export const FIXED_ROWS = 11;
const MIN_VIEWPORT = 1;
const MIN_HELD_COLUMNS = 80;

// ---------------------------------------------------------------------------
// Viewport height (exported so terminal.ts and agents.ts share one definition)
// ---------------------------------------------------------------------------

/** D-RELAY-HOLD-DISPLAY: Show both commands, or show only the held count. */
export function wrapProviderHints(hints: readonly string[], columns: number, rows?: number): readonly string[] {
  const wrap = (line: string): readonly string[] => {
    let marker = '. Devflow shows ';
    if (line === OLD_RELAY_NOTICE) marker = ', then ';
    else if (line.startsWith(RELAY_FAILED_PREFIX)) marker = '. Run ';
    const split = line.indexOf(marker) + 1;
    const lines = split > 0 && line.length + 2 > columns ? [line.slice(0, split), line.slice(split + 1)] : [line];
    return lines.map(part => `  ${part}`);
  };
  const fit = (line: string) => truncateVisible(line, columns);
  const start = hints.findIndex(line => line.startsWith(RELAY_HOLD_PREFIX));
  const end = start < 0 ? -1 : hints.findIndex((line, index) => index > start && line === OLD_RELAY_NOTICE);
  if (end < 0) return hints.flatMap(wrap).map(fit);

  const before = hints.slice(0, start).flatMap(wrap);
  const held = hints.slice(start, end + 1).flatMap(wrap);
  const after = hints.slice(end + 1).flatMap(wrap);
  const fitsHeight = rows === undefined || rows >= FIXED_ROWS + before.length + held.length + after.length + MIN_VIEWPORT;
  const fitsWidth = columns >= MIN_HELD_COLUMNS && held.every(line => stripAnsi(line).length <= columns);
  return [...before, ...(fitsHeight && fitsWidth ? held : held.slice(0, 1)), ...after].map(fit);
}

/** Reserve space for the footer and the visible provider hint lines. */
export function computeViewportHeight(termRows: number, hintRows: number): number {
  return Math.max(MIN_VIEWPORT, termRows - FIXED_ROWS - hintRows);
}

const COL_AGENT = 12;
/** The narrowest PROVIDER column. */
const COL_PROVIDER = 9;
/** A focused cell adds two arrows and the unsaved mark to its value. */
const FOCUSED_CELL_EXTRA = 3;
const COL_MODEL = 21;
const COL_EFFORT = 22;
const COL_STATE = 14;

/** The column widens only for a long name that this frame can show: a saved one or an offered one. */
function providerColumnWidth({ picker, rows }: AgentsViewState): number {
  const shown = [...picker.providers, ...rows.map(persistedProviderFor)];
  return Math.max(COL_PROVIDER, ...shown.map(id =>
    id === undefined || id === 'claude' ? 0 : ROUTING_PROVIDERS[id].label.length + FOCUSED_CELL_EXTRA));
}

// ---------------------------------------------------------------------------
// Name formatter — TUI only
// ---------------------------------------------------------------------------

/**
 * Title-case each hyphen-separated segment of the agent name for TUI display.
 *
 * Examples: 'code' → 'Code', 'my-custom-agent' → 'My-Custom-Agent'
 *
 * TUI-only — `--list` output uses the raw lowercase name from the registry.
 * Exactly ONE call site: the name cell in the row renderer below.
 *
 * Pure function, no I/O.
 */
export function formatAgentName(name: string): string {
  if (name.length === 0) return name;
  return name
    .split('-')
    .map(seg => (seg.length === 0 ? seg : seg[0].toUpperCase() + seg.slice(1)))
    .join('-');
}

// ---------------------------------------------------------------------------
// Cell renderers (pure, return styled string)
// ---------------------------------------------------------------------------

/**
 * Wrap the focused field's value in the cursor arrows, with the unsaved mark
 * after the value when the field is dirty.
 *
 * D-FOCUSED-CELL-FITS: the arrows and the unsaved mark are never clipped. A
 * column is sized for common values. The cell narrows its wrapper first. The widest form that fits wins:
 *   spaced   "‹ value ● ›"
 *   tight    "‹value●›"           — the padding spaces go, the value stays whole
 *   clipped  "‹valu…●›"           — only a value wider than the column; the
 *                                    value gives way, never the wrapper
 *
 * Pure function, no I/O.
 */
function renderFocusedCell(value: string, dirty: boolean, maxWidth: number): string {
  const valueWidth = stripAnsi(value).length;
  const mark = dirty ? '●' : '';

  const spacedWidth = valueWidth + 4 + (dirty ? 2 : 0);
  if (spacedWidth <= maxWidth) {
    return cyan(`‹ ${value}${dirty ? ` ${mark}` : ''} ›`);
  }

  const tightBudget = Math.max(1, maxWidth - 2 - mark.length);
  if (valueWidth <= tightBudget) {
    return cyan(`‹${value}${mark}›`);
  }
  return cyan(`‹${truncate(stripAnsi(value), tightBudget)}${mark}›`);
}

function renderCell(value: string, dirty: boolean, cursor: boolean, focused: boolean, width: number): string {
  if (cursor && focused) return renderFocusedCell(value, dirty, width);
  return truncateVisible(cursor && dirty ? `● ${value}` : value, width);
}

function modelValue(row: AgentRow, view: AgentsViewState, width: number): string {
  const model = persistedModelFor(row);
  const removed = hasRemovedRoute(row);
  const mismatch = removed || (!isDirtyModel(row) && row.savedPair?.kind === 'mismatch');
  if (model === 'default' && !mismatch) return `default ${dim(`(${sanitizeCell(row.shippedDefault)})`)}`;
  const choice = choiceFor(row, view.picker);
  const name = sanitizeCell(choice?.name ?? model);
  let mark = '';
  if (removed) mark = ' (removed)';
  else if (mismatch) mark = ' (mismatch)';
  else if (lockedProviderFor(row, view.picker) !== undefined) mark = ' (locked)';
  if (mark.length >= width) return name;
  return truncateVisible(name, width - mark.length) + dim(mark);
}

/** Why the model field of the row cannot keep or change its model, if there is a reason. */
function modelFieldReason(row: AgentRow, view: AgentsViewState, signIn: ProviderSignInLabel | undefined): string | undefined {
  if (hasRemovedRoute(row)) return 'The Cursor route is removed. Use the provider key to select another provider.';
  const locked = lockedProviderFor(row, view.picker);
  return locked === undefined ? undefined : lockedReason(locked, view.relayOutdated, signIn);
}

/** Two styled lines for the cursor row. A lock reason wins the second line; a locked key press shows it in yellow. */
function selectedHint(row: AgentRow | undefined, view: AgentsViewState, columns: number): readonly [string, string] {
  if (row === undefined) return ['', ''];
  const model = persistedModelFor(row);
  const choice = choiceFor(row, view.picker);
  const signIn = signInFor(row, view);
  const line = model === 'default' ? `default (${sanitizeCell(row.shippedDefault)})` : sanitizeCell(model);
  const fit = (text: string) => truncateVisible(text, columns);
  const modelLine = dim(fit(`  Model line: ${line}${choice === undefined ? '' : ` · ID: ${sanitizeCell(choice.targetId)}`}${signIn === undefined ? '' : ` · ${signIn}`}`));
  const cause = modelFieldReason(row, view, signIn);
  if (cause !== undefined) {
    const reason = fit(`  ${cause}`);
    return [modelLine, view.lockedPress === true ? yellow(reason) : dim(reason)];
  }
  return [modelLine, ''];
}

function signInFor(row: AgentRow, view: AgentsViewState) {
  if (hasRemovedRoute(row)) return undefined;
  if (row.worker || (!isDirtyModel(row) && (row.savedPair?.kind === 'mismatch' || row.savedPair?.kind === 'unproven'))) return undefined;
  const provider = persistedProviderFor(row);
  return provider === undefined ? undefined : view.providerSignIn?.(provider);
}

/**
 * Render the state cell (installed/active/dormant/orphan) for a row.
 * Pure function. Use the same view as `rowState`.
 */
function renderStateCell(row: AgentRow, view: AgentsViewState, maxWidth: number): string {
  const state = rowState(row, view);
  const signIn = signInFor(row, view);
  if (state === 'saved-inactive' && signIn !== undefined) return truncateVisible(yellow(signIn), maxWidth);
  let cell: string;
  switch (state) {
    case 'active':
      cell = green(AGENT_STATE_LABELS['active']);
      break;
    case 'saved-inactive':
      cell = yellow(AGENT_STATE_LABELS['saved-inactive']);
      break;
    case 'not-installed':
      cell = dim(AGENT_STATE_LABELS['not-installed']);
      break;
    case 'unknown':
      cell = dim(AGENT_STATE_LABELS['unknown']);
      break;
    case 'worker':
      cell = dim(AGENT_STATE_LABELS['worker']);
      break;
    default: {
      const _: never = state;
      void _;
      cell = '';
    }
  }
  return truncateVisible(cell, maxWidth);
}

// ---------------------------------------------------------------------------
// renderFrame
// ---------------------------------------------------------------------------

export interface RenderDims {
  readonly rows: number;
  readonly cols: number;
}

/**
 * Render a complete TUI frame as an array of strings (one per terminal line).
 * No newlines within strings. Safe at any dims (narrows gracefully).
 */
export function renderFrame(
  state: AgentsViewState,
  dims: RenderDims,
): string[] {
  const {
    rows,
    cursor,
    activeField,
    viewportOffset,
    proxyEnabled,
    providerHint,
  } = state;

  // state.viewportHeight is the single owner — clamped to a MIN so tests that
  // set viewportHeight explicitly render exactly that many data rows.
  const viewportHeight = Math.max(MIN_VIEWPORT, state.viewportHeight);

  // Column widths — shrink gracefully at narrow terminals.
  const providerColumn = providerColumnWidth(state);
  const fullWidth = 2 + COL_AGENT + providerColumn + COL_MODEL + COL_EFFORT + COL_STATE;
  // The model column gives up the space of a wider provider column first, so no other column shrinks for it.
  const modelColumn = COL_MODEL - Math.min(providerColumn - COL_PROVIDER, Math.max(0, fullWidth - dims.cols));
  const totalContent = fullWidth - COL_MODEL + modelColumn;
  const scale = Math.min(1, dims.cols / Math.max(totalContent, 1));
  const agentW = Math.max(6, Math.floor(COL_AGENT * scale));
  const providerW = Math.max(4, Math.floor(providerColumn * scale));
  const modelW = Math.max(8, Math.floor(modelColumn * scale));
  const effortW = Math.max(7, Math.floor(COL_EFFORT * scale));
  const stateW = Math.max(5, Math.floor(COL_STATE * scale));

  // ---------------------------------------------------------------------------
  // 1. Title line
  // ---------------------------------------------------------------------------

  const proxyLabel = proxyEnabled
    ? `proxy: ${green('enabled')}`
    : `proxy: ${yellow('disabled')}`;
  const title = bold('  Devflow Agents');
  const titleVisible = stripAnsi(title);
  const proxyVisible = stripAnsi(proxyLabel);
  const gap = Math.max(1, dims.cols - titleVisible.length - proxyVisible.length);
  const titleLine = `${title}${' '.repeat(gap)}${proxyLabel}`;

  // ---------------------------------------------------------------------------
  // 2. Column header
  // ---------------------------------------------------------------------------

  const colHeader =
    '  ' +
    padToVisible(gray('AGENT'), agentW) +
    padToVisible(gray('PROVIDER'), providerW) +
    padToVisible(gray('MODEL'), modelW) +
    padToVisible(gray('EFFORT'), effortW) +
    gray('STATE');

  // ---------------------------------------------------------------------------
  // 3. Determine visible row range
  // ---------------------------------------------------------------------------

  const totalRows = rows.length;
  const lastVisible = Math.min(totalRows - 1, viewportOffset + viewportHeight - 1);
  const visibleRows = rows.slice(viewportOffset, lastVisible + 1);

  const rowsAbove = viewportOffset;
  const rowsBelow = Math.max(0, totalRows - (lastVisible + 1));

  // ---------------------------------------------------------------------------
  // 4. Render visible rows
  // ---------------------------------------------------------------------------

  const renderedRows: string[] = visibleRows.map((row, relIdx) => {
    const absIdx = viewportOffset + relIdx;
    const isCursor = absIdx === cursor;

    const prefix = isCursor ? '❯ ' : '  ';
    // Sanitize the name — mandatory for orphan rows (arbitrary JSON keys from
    // agent-models.json may contain escape sequences, newlines or tabs injected
    // by a hostile file).
    // formatAgentName is TUI-only; --list uses the raw lowercase name.
    const safeName = formatAgentName(sanitizeCell(row.name));
    const nameCell = padToVisible(
      isCursor ? bold(truncateVisible(safeName, agentW)) : truncateVisible(safeName, agentW),
      agentW,
    );
    const dirty = isDirtyModel(row);
    const provider = persistedProviderFor(row);
    const providerLabel = provider === undefined ? CLAUDE_PROVIDER_LABEL : ROUTING_PROVIDERS[provider].label;
    const dimProvider = provider === undefined && row.configuredModel === 'default';
    const providerCell = padToVisible(renderCell(dimProvider ? dim(providerLabel) : providerLabel, dirty, isCursor,
      activeField === 'provider', providerW), providerW);
    const modelFocus = activeField === 'model';
    const reserved = !isCursor ? 0 : modelFocus ? (dirty ? 3 : 2) : (dirty ? 2 : 0);
    const modelCell = padToVisible(renderCell(modelValue(row, state, modelW - reserved), dirty, isCursor, modelFocus, modelW), modelW);
    const effort = formatEffortDisplay(row.configuredEffort, row.shippedEffort);
    const effortMark = effortCycleFor(row, state.picker).includes(row.configuredEffort) ? '' : ' *';
    const effortCell = padToVisible(renderCell(effort + effortMark, isDirtyEffort(row), isCursor, activeField === 'effort', effortW), effortW);
    const stateCell = renderStateCell(row, state, stateW);

    return `${prefix}${nameCell}${providerCell}${modelCell}${effortCell}${stateCell}`;
  });

  // ---------------------------------------------------------------------------
  // 5. Scroll indicators
  // ---------------------------------------------------------------------------

  const upIndicator =
    rowsAbove > 0
      ? dim(`  ↑ ${rowsAbove} more`)
      : '';

  const downIndicator =
    rowsBelow > 0
      ? dim(`  ↓ ${rowsBelow} more`)
      : '';

  // ---------------------------------------------------------------------------
  // 6. Footer
  // ---------------------------------------------------------------------------

  const count = unsavedCount(rows);
  const unsavedLine =
    count > 0
      ? `  ${yellow(`${count} unsaved change${count === 1 ? '' : 's'}`)}`
      : '';

  // Truncate to cols before applying dim so narrow terminals stay within bounds.
  // Uses the same primitive as every cell — one truncation rule per renderer.
  const keybindingsText = '  ↑↓ agent   tab field   ←→/space cycle   d default   enter save   esc cancel';
  const keybindingsLine = dim(truncateVisible(keybindingsText, dims.cols));
  const proxyHintLine = !proxyEnabled
    ? dim(truncateVisible(`  ${limitHere('routing') ?? 'Run devflow proxy --enable to use external models.'}`, dims.cols))
    : '';
  const providerHintLines = wrapProviderHints(providerHint, dims.cols, dims.rows).map(dim);

  // ---------------------------------------------------------------------------
  // Assemble
  // ---------------------------------------------------------------------------

  const out: string[] = [
    titleLine,
    '',
    colHeader,
    upIndicator,
    ...renderedRows,
    downIndicator,
    '',
    unsavedLine,
    ...selectedHint(rows[cursor], state, dims.cols),
    keybindingsLine,
    proxyHintLine,
    ...providerHintLines,
  ];

  return out;
}
