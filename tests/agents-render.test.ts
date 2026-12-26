/**
 * Tests for src/cli/agents-view/render.ts — pure TUI frame renderer.
 *
 * Uses stripAnsi for content-only assertions (no ANSI color codes in comparisons).
 * Tests three canonical states: proxy-on with dirty row / proxy-off with dormant
 * row / minimal edge cases.
 */

import { PassThrough } from 'node:stream';
import { modelCatalog, modelRow } from './fixtures/model-catalog.js';
import { describe, it, expect } from 'vitest';
import { runAgentsTui } from '../src/cli/agents-view/terminal.js';
import {
  renderFrame,
  buildPickerAxes,
  computeViewportHeight,
  formatAgentName,
  FIXED_ROWS,
} from '../src/cli/agents-view/index.js';
import { providerSetupLines } from '../src/core/routing-providers.js';
import { stripAnsi, yellow } from '../src/hud/colors.js';
import type { AgentsViewState, AgentRow } from '../src/cli/agents-view/state.js';
import { type ExternalModelCatalog } from '../src/core/model-discovery.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const UNKNOWN_CATALOG: ExternalModelCatalog = { known: false };
const CODEX_ONLY = new Set(['codex'] as const);

function makeRow(overrides: Partial<AgentRow> = {}): AgentRow {
  return {
    name: 'code',
    shippedDefault: 'sonnet',
    configuredModel: 'default',
    originalModel: 'default',
    configuredEffort: 'default',
    originalEffort: 'default',
    shippedEffort: undefined,
    dormantModel: null,
    installed: true,
    inRegistry: true,
    worker: false,
    ...overrides,
  };
}

function makeState(
  overrides: Partial<AgentsViewState> & { readonly catalog?: ExternalModelCatalog } = {},
): AgentsViewState {
  const { catalog: catalogOverride, ...stateOverrides } = overrides;
  const proxyEnabled = stateOverrides.proxyEnabled ?? true;
  const catalog: ExternalModelCatalog = catalogOverride ?? UNKNOWN_CATALOG;
  const rows = stateOverrides.rows ?? [
    makeRow({ name: 'debug', shippedDefault: 'opus' }),
    makeRow({ name: 'code', shippedDefault: 'sonnet' }),
    makeRow({ name: 'design', shippedDefault: 'opus' }),
  ];
  return {
    rows,
    cursor: 1,
    activeField: 'model',
    viewportOffset: 0,
    viewportHeight: 10,
    proxyEnabled,
    picker: buildPickerAxes(catalog, CODEX_ONLY),
    providerHint: [],
    ...stateOverrides,
  };
}

function renderStripped(
  state: AgentsViewState,
  dims: { rows: number; cols: number } = { rows: 24, cols: 80 },
): string[] {
  return renderFrame(state, dims).map(stripAnsi);
}

// ---------------------------------------------------------------------------
// Basic structure
// ---------------------------------------------------------------------------

describe('renderFrame — structure', () => {
  it('shows the mismatch, but does not add a mark to an unproven line', () => {
    const rows = [
      makeRow({ configuredModel: 'opus', originalModel: 'opus', savedPair: { kind: 'mismatch' } }),
      makeRow({ configuredModel: 'custom', originalModel: 'custom', savedPair: { kind: 'unproven' },
        configuredProvider: 'cursor', originalProvider: 'cursor' }),
      makeRow({ savedPair: { kind: 'mismatch' }, configuredProvider: 'kimi', originalProvider: 'kimi' }),
    ];
    const text = renderStripped(makeState({ rows, providerSignIn: () => 'signed in' })).join('\n');
    expect(text).toContain('opus (mismatch)');
    expect(text).toContain('default (mismatch)');
    expect(text).toContain('custom');
    expect(text).not.toMatch(/unavailable|signed in/);
  });
  it('returns an array of strings', () => {
    const lines = renderFrame(makeState(), { rows: 24, cols: 80 });
    expect(Array.isArray(lines)).toBe(true);
    expect(lines.length).toBeGreaterThan(0);
  });

  it('includes title line with "Devflow Agents"', () => {
    const lines = renderStripped(makeState());
    const titleLine = lines.find(l => l.includes('Devflow Agents'));
    expect(titleLine).toBeDefined();
  });

  it('shows proxy status in header — proxy on', () => {
    const lines = renderStripped(makeState({ proxyEnabled: true }));
    const titleLine = lines.find(l => l.includes('Devflow Agents'));
    expect(titleLine).toBeDefined();
    expect(titleLine).toContain('proxy: enabled');
  });

  it('shows proxy status in header — proxy off', () => {
    const lines = renderStripped(makeState({ proxyEnabled: false }));
    const titleLine = lines.find(l => l.includes('Devflow Agents'));
    expect(titleLine).toBeDefined();
    expect(titleLine).toContain('proxy: disabled');
  });

  it('T7: column header includes AGENT, MODEL, EFFORT, and STATE (Fix 3)', () => {
    const lines = renderStripped(makeState());
    const headerLine = lines.find(l =>
      l.includes('AGENT') && l.includes('MODEL') && l.includes('EFFORT') && l.includes('STATE')
    );
    expect(headerLine).toBeDefined();
  });

  it('includes keybinding footer', () => {
    const lines = renderStripped(makeState());
    const footer = lines.find(l => l.includes('enter') && l.includes('esc'));
    expect(footer).toBeDefined();
  });

  it('shows all three agents by name (capitalized for TUI — Fix 4)', () => {
    const lines = renderStripped(makeState());
    const text = lines.join('\n');
    // Fix 4: formatAgentName title-cases each hyphen-separated segment
    expect(text).toContain('Debug');
    expect(text).toContain('Code');
    expect(text).toContain('Design');
    // Original lowercase names must NOT appear (they are transformed)
    expect(text).not.toContain('debug');
  });
});

// ---------------------------------------------------------------------------
// Cursor row marker
// ---------------------------------------------------------------------------

describe('cursor row marker', () => {
  it('marks cursor row with ❯', () => {
    const lines = renderStripped(makeState({ cursor: 1 }));
    // The row with ❯ should contain 'Code' (capitalized — Fix 4)
    const cursorLine = lines.find(l => l.includes('❯'));
    expect(cursorLine).toBeDefined();
    expect(cursorLine).toContain('Code');
  });

  it('non-cursor rows do not have ❯', () => {
    const lines = renderStripped(makeState({ cursor: 1 }));
    const nonCursorWithMarker = lines.filter(l => l.includes('❯') && l.includes('Debug'));
    expect(nonCursorWithMarker).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Default rows (no configuration)
// ---------------------------------------------------------------------------

describe('default rows', () => {
  it('shows default model with shipped default in parens', () => {
    const state = makeState({
      rows: [makeRow({ name: 'code', shippedDefault: 'sonnet' })],
      cursor: 0,
      activeField: 'effort', // model not active so no brackets
    });
    const lines = renderStripped(state);
    const text = lines.join('\n');
    // Should show 'default' with '(sonnet)' dim hint
    expect(text).toContain('default');
    expect(text).toContain('sonnet');
  });
});

// ---------------------------------------------------------------------------
// Dirty marker
// ---------------------------------------------------------------------------

describe('dirty marker ●', () => {
  it('shows ● on dirty model field (cursor row, model not active)', () => {
    const state = makeState({
      rows: [
        makeRow({
          name: 'code',
          shippedDefault: 'sonnet',
          configuredModel: 'opus',
          originalModel: 'default', // dirty
        }),
      ],
      cursor: 0,
      activeField: 'effort', // model is NOT the active field
    });
    const lines = renderStripped(state);
    // The cursor row should show ● before the model value
    const cursorLine = lines.find(l => l.includes('❯'));
    expect(cursorLine).toBeDefined();
    expect(cursorLine).toContain('●');
  });

  it('shows ● on dirty effort field (cursor row, effort not active)', () => {
    const state = makeState({
      rows: [
        makeRow({
          name: 'code',
          shippedDefault: 'sonnet',
          configuredEffort: 'high',
          originalEffort: 'default', // dirty
        }),
      ],
      cursor: 0,
      activeField: 'model', // effort is NOT the active field
    });
    const lines = renderStripped(state);
    const text = lines.join('\n');
    expect(text).toContain('●');
  });

  it('does not show ● on clean fields', () => {
    const state = makeState({
      rows: [makeRow({ name: 'code', shippedDefault: 'sonnet' })],
      cursor: 0,
    });
    const lines = renderStripped(state);
    const cursorLine = lines.find(l => l.includes('❯'));
    expect(cursorLine).toBeDefined();
    expect(cursorLine).not.toContain('●');
  });
});

// ---------------------------------------------------------------------------
// Active field brackets
// ---------------------------------------------------------------------------

describe('active field brackets ‹ ›', () => {
  it('wraps model value in ‹ › when model is the active field on cursor row', () => {
    const state = makeState({
      rows: [makeRow({ name: 'code', shippedDefault: 'sonnet' })],
      cursor: 0,
      activeField: 'model',
    });
    const lines = renderStripped(state);
    const cursorLine = lines.find(l => l.includes('❯'));
    expect(cursorLine).toBeDefined();
    expect(cursorLine).toContain('‹');
    expect(cursorLine).toContain('›');
  });

  it('wraps effort value in ‹ › when effort is the active field on cursor row', () => {
    const state = makeState({
      rows: [makeRow({ name: 'code', shippedDefault: 'sonnet', configuredEffort: 'high', originalEffort: 'high' })],
      cursor: 0,
      activeField: 'effort',
    });
    const lines = renderStripped(state);
    const cursorLine = lines.find(l => l.includes('❯'));
    expect(cursorLine).toBeDefined();
    expect(cursorLine).toContain('‹');
    expect(cursorLine).toContain('›');
  });

  it('non-cursor rows do not have ‹ › brackets', () => {
    const state = makeState({ cursor: 1 });
    const lines = renderStripped(state);
    const nonCursorLines = lines.filter(
      l => (l.includes('Debug') || l.includes('Design')) && !l.includes('❯')
    );
    expect(nonCursorLines.length).toBeGreaterThan(0);
    for (const line of nonCursorLines) {
      expect(line).not.toContain('‹');
    }
  });
});

// ---------------------------------------------------------------------------
// Proxy-on with dirty row (canonical state 1)
// ---------------------------------------------------------------------------

describe('proxy-on with dirty row', () => {
  it('renders dirty model with ● on cursor row', () => {
    const state = makeState({
      proxyEnabled: true,
      cursor: 0,
      activeField: 'effort',
      rows: [
        makeRow({
          name: 'code',
          shippedDefault: 'sonnet',
          configuredModel: 'gpt-5.5',
          originalModel: 'default', // dirty
        }),
      ],
    });
    const lines = renderStripped(state);
    const cursorLine = lines.find(l => l.includes('❯'));
    expect(cursorLine).toBeDefined();
    expect(cursorLine).toContain('gpt-5.5');
    expect(cursorLine).toContain('●');
  });

  it('shows unsaved changes count', () => {
    const state = makeState({
      rows: [
        makeRow({ name: 'code', shippedDefault: 'sonnet', configuredModel: 'opus', originalModel: 'default' }),
        makeRow({ name: 'other', shippedDefault: 'haiku', configuredEffort: 'high', originalEffort: 'default' }),
      ],
    });
    const lines = renderStripped(state);
    const text = lines.join('\n');
    expect(text).toContain('2 unsaved');
  });

  it('does not show unsaved count when 0 changes', () => {
    const state = makeState();
    const lines = renderStripped(state);
    const text = lines.join('\n');
    expect(text).not.toContain('unsaved');
  });
});

// ---------------------------------------------------------------------------
// Proxy-off with dormant row (canonical state 2)
// ---------------------------------------------------------------------------

describe('proxy-off with dormant row', () => {
  it('shows the exact saved model for a dormant row', () => {
    const state = makeState({
      proxyEnabled: false,
      cursor: 0,
      activeField: 'effort',
      rows: [
        makeRow({
          name: 'code',
          shippedDefault: 'sonnet',
          configuredModel: 'default',
          originalModel: 'default',
          dormantModel: 'gpt-5.5',
        }),
      ],
    });
    const lines = renderStripped(state);
    const text = lines.join('\n');
    expect(text).toContain('gpt-5.5');
    expect(text).toContain('saved');
  });

  it('shows proxy enable hint in footer when proxy is off', () => {
    const state = makeState({ proxyEnabled: false });
    const lines = renderStripped(state);
    const text = lines.join('\n');
    expect(text).toContain('Run devflow proxy --enable to use external models.');
    expect(text).not.toContain('GPT');
  });
});

// ---------------------------------------------------------------------------
// Provider hint and provider labels (D-PROVIDER-SETUP-HINT, D-PICKER-PROVIDER-LABEL)
// ---------------------------------------------------------------------------

describe('provider hint and labels', () => {
  const OFF_HINT = providerSetupLines(new Set(['codex', 'kimi']), {
    kimi: { mode: 'off', evidence: { kind: 'problem' } },
    cursor: { mode: 'auto', evidence: { kind: 'not_checked' } },
  });

  it('prints each provider hint line under the footer', () => {
    const lines = renderStripped(makeState({ providerHint: OFF_HINT }));

    expect(lines.slice(-2)).toEqual([
      '  Kimi is turned off. To turn it on, run devflow proxy --provider kimi --on.',
      '  Cursor: sign-in status unavailable.',
    ]);
    expect(lines.join('\n')).not.toMatch(/Gemini|agy/);
  });

  it('prints no provider hint line when every provider is on', () => {
    const lines = renderStripped(makeState({ providerHint: [] }));

    expect(lines.join('\n')).not.toContain('turns on at the next routing check');
  });

  it.each([80, 60])('keeps the provider hint within %i columns', (cols) => {
    const lines = renderStripped(makeState({ proxyEnabled: false, providerHint: OFF_HINT }), { rows: 24, cols });

    for (const line of lines) expect(line.length).toBeLessThanOrEqual(cols);
  });

  it('shrinks the viewport by the provider hint lines', () => {
    expect(computeViewportHeight(24, 0)).toBe(24 - FIXED_ROWS);
    expect(computeViewportHeight(24, OFF_HINT.length)).toBe(24 - FIXED_ROWS - OFF_HINT.length);
    expect(computeViewportHeight(10, OFF_HINT.length)).toBe(1);
  });

  it('shows the Cursor family in the table and the exact routed line and ID in the hint', () => {
    const catalog = modelCatalog([modelRow('cursor', 'opus', { bareName: null, modelLine: 'cursor:opus', resolvedId: 'claude-opus-test', billing: 'included' })]);
    const row = makeRow({ configuredModel: 'cursor:opus', originalModel: 'cursor:opus', configuredProvider: 'cursor', originalProvider: 'cursor' });
    const frame = renderStripped(makeState({ rows: [row], cursor: 0, activeField: 'effort', picker: buildPickerAxes(catalog, new Set(['cursor'])) }));
    const line = frame.find(line => line.includes('Code')) ?? '';
    expect(line.slice(14, 23).trim()).toBe('Cursor');
    expect(line.slice(23, 44).trim()).toBe('opus');
    expect(frame.join('\n')).toContain('Model line: cursor:opus · ID: claude-opus-test');
  });

  it('shows the relay price gate only in the selected paid row hint', () => {
    const model = 'cursor:opus';
    const catalog = modelCatalog([modelRow('cursor', 'opus', { bareName: null, modelLine: model,
      resolvedId: 'claude-opus-test', billing: 'paid-only' })]);
    const paid = makeRow({ configuredModel: model, originalModel: model, configuredProvider: 'cursor', originalProvider: 'cursor' });
    const state = makeState({ rows: [paid, makeRow({ name: 'debug' })], cursor: 0,
      picker: buildPickerAxes(catalog, new Set(['cursor'])) });
    const notice = 'The relay refuses it until you set allowPaidModels: true in the Cursor block.';
    const frame = renderStripped(state);
    const hint = frame.findIndex(line => line.includes('Model line: cursor:opus · ID: claude-opus-test'));
    expect(frame[hint + 1]?.trim()).toBe(notice);
    expect(frame.filter(line => line.includes('allowPaidModels'))).toHaveLength(1);
    expect(renderStripped({ ...state, cursor: 1 }).join('\n')).not.toContain('allowPaidModels');
  });

  it.each(['signed out', 'sign-in unknown', 'sign-in stale'] as const)('shows %s for a saved provider', stateLabel => {
    const lines = renderStripped(makeState({
      cursor: 0, rows: [makeRow({ configuredModel: 'k3', originalModel: 'k3', configuredProvider: 'kimi', originalProvider: 'kimi' })],
      providerSignIn: provider => provider === 'kimi' ? stateLabel : undefined,
      providerUsable: () => false,
    }));
    expect(lines.join('\n')).toContain(`Model line: k3 · ${stateLabel}`);
    expect(lines.join('\n')).not.toContain('(unavailable)');
  });

  it('keeps both restart commands visible in an 80-column terminal', () => {
    const restart = 'Restart external model routing: devflow proxy --disable, then devflow proxy --enable.';
    const lines = renderStripped(makeState({ providerHint: [restart] }));
    const notice = lines.slice(lines.findIndex(line => line.includes('Restart external')));
    expect(notice.map(line => line.trim()).join(' ')).toBe(restart);
    expect(notice.every(line => line.length <= 80)).toBe(true);
  });

  it('keeps the held command pair whole at startup and on resize', async () => {
    const count = 'External agents held: 999 or more (relay 0.14.9; need 0.18.0 or newer).';
    const reason = 'The relay update failed: the new relay did not start.';
    const warning = 'Warning: Devflow skipped fallback rules. Affected agents stay on Claude.';
    const held = [count, 'This step affects all Claude Code sessions on this computer.',
      'Replies in progress stop.', 'New requests fail until the second command succeeds.',
      'If devflow did not start the relay, stop it first.'];
    const first = 'Restart external model routing: devflow proxy --disable,';
    const second = 'then devflow proxy --enable.';
    const providers = providerSetupLines(new Set());
    const state = makeState({ rows: Array.from({ length: 24 }, () => makeRow()), cursor: 0,
      providerHint: [reason, ...held, `${first} ${second}`, ...providers, warning] });

    const start = (columns: number, rows: number) => {
      const stdin = new PassThrough();
      const stdout = Object.assign(new PassThrough(), { columns, rows });
      const frames: string[][] = [];
      stdout.on('data', chunk => {
        const frame = stripAnsi(String(chunk));
        if (frame.includes('Devflow Agents')) frames.push(frame.split('\n'));
      });
      const done = runAgentsTui(state, { stdin, stdout });
      return { frames, stdout, finish: () => { stdin.emit('keypress', '', { name: 'escape' }); return done; } };
    };
    const live = start(80, 32);
    try {
      for (const [columns, rows, full] of [[80, 32, true], [79, 32, false], [80, 24, false], [80, 32, true]] as const) {
        Object.assign(live.stdout, { columns, rows }).emit('resize');
        const fresh = start(columns, rows);
        await fresh.finish();
        const frame = live.frames.at(-1) ?? [];
        expect(frame).toEqual(fresh.frames[0]);
        expect(frame).toHaveLength(rows);
        expect(frame.every(line => line.length <= columns)).toBe(true);
        expect(frame.some(line => line.startsWith('❯ Code'))).toBe(true);
        const footer = frame.slice(frame.findIndex(line => line.trim() === reason)).map(line => line.trim());
        expect(footer).toEqual([reason, ...(full ? [...held, first, second] : [count]),
          'Codex: sign-in status unknown.', 'Devflow shows Codex models after a check confirms sign-in: codex login.',
          'Kimi: sign-in status unknown.', 'Devflow shows Kimi models after a check confirms sign-in: kimi login.',
          'Cursor: sign-in status unknown.', 'Devflow shows Cursor models after a check confirms sign-in: agent login.',
          warning]);
      }
    } finally {
      await live.finish();
    }
  });

  it('keeps the status command visible when a failed relay update spans two lines', () => {
    const failed = 'The relay update failed: the relay changed during the update. Run devflow proxy --status.';
    const lines = renderStripped(makeState({ providerHint: [failed] }));
    const notice = lines.slice(lines.findIndex(line => line.includes('The relay update failed')));
    expect(notice.slice(0, 2).map(line => line.trim()).join(' ')).toBe(failed);
    expect(notice.slice(0, 2).every(line => line.length <= 80)).toBe(true);
  });

  it('shows the waiting line for a relay update in one line', () => {
    const waits = 'The relay update waits for an idle moment.';
    const lines = renderStripped(makeState({ providerHint: [waits] }));
    expect(lines.filter(line => line.includes(waits))).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Scroll indicators
// ---------------------------------------------------------------------------

describe('scroll indicators', () => {
  it('shows ↓ N more when rows overflow below', () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      makeRow({ name: `agent-${i}` })
    );
    const state = makeState({
      rows,
      cursor: 0,
      viewportOffset: 0,
      viewportHeight: 5,
    });
    const lines = renderStripped(state, { rows: 14, cols: 80 });
    const text = lines.join('\n');
    expect(text).toContain('more');
    expect(text).toContain('↓');
  });

  it('shows ↑ N more when rows overflow above', () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      makeRow({ name: `agent-${i}` })
    );
    const state = makeState({
      rows,
      cursor: 8,
      viewportOffset: 5,
      viewportHeight: 5,
    });
    const lines = renderStripped(state, { rows: 14, cols: 80 });
    const text = lines.join('\n');
    expect(text).toContain('more');
    expect(text).toContain('↑');
  });

  it('does not show scroll indicator when all rows fit', () => {
    const rows = [
      makeRow({ name: 'agent-0' }),
      makeRow({ name: 'agent-1' }),
      makeRow({ name: 'agent-2' }),
    ];
    const state = makeState({
      rows,
      cursor: 0,
      viewportOffset: 0,
      viewportHeight: 10,
    });
    const lines = renderStripped(state, { rows: 24, cols: 80 });
    const text = lines.join('\n');
    // No scroll indicators when everything fits
    expect(text).not.toMatch(/↓ \d+ more/);
    expect(text).not.toMatch(/↑ \d+ more/);
  });
});

// ---------------------------------------------------------------------------
// Narrow width handling
// ---------------------------------------------------------------------------

describe('narrow width', () => {
  it('renders without throwing at narrow widths', () => {
    const state = makeState();
    expect(() => renderFrame(state, { rows: 24, cols: 40 })).not.toThrow();
  });

  it('renders without throwing at very narrow widths', () => {
    const state = makeState();
    expect(() => renderFrame(state, { rows: 24, cols: 20 })).not.toThrow();
  });

  it('never wraps mid-row (each output line has no newlines)', () => {
    const state = makeState();
    const lines = renderFrame(state, { rows: 24, cols: 30 });
    for (const line of lines) {
      expect(line).not.toContain('\n');
    }
  });
});

// ---------------------------------------------------------------------------
// AC-P3-WIDTH: line widths at 80 and 60 columns
// ---------------------------------------------------------------------------

describe('AC-P3-WIDTH: no line exceeds terminal width', () => {
  // At 80 cols (standard terminal): all columns scale to full size.
  // totalContent = 2 + 12 + 30 + 22 + 14 = 80, so a full data row is 80 chars.
  // The keybindingsLine (77 chars) also fits within 80.
  it('at 80 cols: every stripped line is ≤ 80 visible chars', () => {
    const state = makeState({
      proxyEnabled: false, // shows proxy hint line (longest footer variant)
      rows: [
        makeRow({ name: 'code', shippedDefault: 'sonnet', configuredModel: 'opus', originalModel: 'default' }),
        makeRow({ name: 'design', shippedDefault: 'opus' }),
      ],
      cursor: 0,
      viewportHeight: 10,
    });
    const COLS = 80;
    const lines = renderStripped(state, { rows: 24, cols: COLS });
    for (const line of lines) {
      expect(
        line.length,
        `Line exceeds ${COLS} cols: "${line}"`,
      ).toBeLessThanOrEqual(COLS);
    }
  });

  // At 60 cols: responsive-scale block exercises the Math.max floors.
  // scale = 60/80 = 0.75; column widths after floor: agent=9, model=22, effort=16, state=10.
  // Max data row visible width = 2 + 9 + 22 + 16 + 10 = 59 ≤ 60.
  // keybindingsLine is sliced to dims.cols (60) before dim() is applied.
  it('at 60 cols: every stripped line is ≤ 60 visible chars', () => {
    const state = makeState({
      proxyEnabled: false, // shows proxy hint line (longest footer variant)
      rows: [
        makeRow({ name: 'code', shippedDefault: 'sonnet', configuredModel: 'opus', originalModel: 'default' }),
        makeRow({ name: 'design', shippedDefault: 'opus' }),
      ],
      cursor: 0,
      viewportHeight: 10,
    });
    const COLS = 60;
    const lines = renderStripped(state, { rows: 24, cols: COLS });
    for (const line of lines) {
      expect(
        line.length,
        `Line exceeds ${COLS} cols: "${line}"`,
      ).toBeLessThanOrEqual(COLS);
    }
  });

  // T15: dormant row at 80 cols — 'saved-inactive' (14 chars) fits exactly in
  // COL_STATE=14 without being truncated, so the ANSI colour survives.
  //
  // Falsification record:
  //   RED  before fix (COL_STATE=13): truncateVisible strips ANSI because
  //        visible length 14 > 13, producing bare truncated text without colour.
  //        `allRaw.includes(yellow('saved-inactive'))` → FAIL.
  //   GREEN after fix (COL_STATE=14): visible length === maxWidth, string
  //        returned as-is with ANSI intact → PASS.
  //
  // State column offset at 80 cols: 2 (prefix) + 12 (agent) + 30 (model) +
  //   22 (effort) = 66.  `stripped[4].slice(66)` is exactly the STATE cell
  //   for the first data row (dormant row — cursor is on the second row).
  it('T15: dormant row renders yellow("saved-inactive") unclipped at 80 cols', () => {
    const dormantRow = makeRow({
      name: 'code',
      shippedDefault: 'sonnet',
      configuredModel: 'default',
      originalModel: 'default',
      dormantModel: 'gpt-5.5',
      installed: true,
      inRegistry: true,
    });
    const regularRow = makeRow({ name: 'design', shippedDefault: 'opus' });
    const state = makeState({
      proxyEnabled: false,
      rows: [dormantRow, regularRow],
      cursor: 1,            // cursor on second row — dormant row gets '  ' prefix
      viewportHeight: 10,
    });
    const allRaw = renderFrame(state, { rows: 24, cols: 80 });
    const stripped = allRaw.map(stripAnsi);

    // Raw line must contain the yellow-coloured string intact (ANSI survives truncation check)
    expect(allRaw.some(l => l.includes(yellow('saved-inactive')))).toBe(true);

    // Stripped state column = exactly 'saved-inactive' at offset 66 in the first data row
    // (index 4: title[0], blank[1], header[2], scroll-indicator[3], data[4])
    expect(stripped[4].slice(66)).toBe('saved-inactive');
  });
});

// ---------------------------------------------------------------------------
// viewportHeight ownership — state.viewportHeight is the single owner (ARCH-M5)
// ---------------------------------------------------------------------------

describe('viewportHeight ownership', () => {
  it('renders exactly state.viewportHeight data rows regardless of dims.rows', () => {
    // The state limits the viewport to two rows, even if the terminal has more space.
    // After the ARCH-M5 fix, renderFrame reads state.viewportHeight directly.
    const rows = [
      makeRow({ name: 'code', shippedDefault: 'sonnet' }),
      makeRow({ name: 'design', shippedDefault: 'opus' }),
      makeRow({ name: 'debug', shippedDefault: 'opus' }),
      makeRow({ name: 'skim', shippedDefault: 'haiku' }),
      makeRow({ name: 'git', shippedDefault: 'haiku' }),
    ];
    const state = makeState({
      rows,
      cursor: 0,
      viewportOffset: 0,
      viewportHeight: 2,
    });
    const lines = renderFrame(state, { rows: 24, cols: 80 });
    expect(lines.length).toBe(FIXED_ROWS + 2);
  });
});

// ---------------------------------------------------------------------------
// Minimal / empty state
// ---------------------------------------------------------------------------

describe('minimal state', () => {
  it('renders without throwing for empty rows', () => {
    const state = makeState({ rows: [] });
    expect(() => renderFrame(state, { rows: 24, cols: 80 })).not.toThrow();
  });

  it('renders without throwing for single row', () => {
    const state = makeState({
      rows: [makeRow({ name: 'code', shippedDefault: 'sonnet' })],
      cursor: 0,
    });
    expect(() => renderFrame(state, { rows: 24, cols: 80 })).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Alias rendering (Fix 1 — bare alias, no canonical-id annotation)
// ---------------------------------------------------------------------------

describe('alias rendering', () => {
  // T4 / T14-MANDATORY-REWRITE: alias renders BARE, not as "sol (gpt-5.6-sol)".
  //
  // The OLD behavior (pre-Fix 1) annotated alias models as "sol (gpt-5.6-sol)".
  // Fix 1 removes the annotation branch. Aliases now render bare.
  //
  // Falsification record (T14):
  //   GREEN before Fix 1: renderModelCell showed "sol (gpt-5.6-sol)" via aliasToId.
  //   RED  after rewrite, before code fix: catalog has populated models, buildPickerAxes
  //        puts 'sol' in cycle; old render code showed "(gpt-5.6-sol)" annotation.
  //        New assertion `not.toContain('(gpt-5.6-sol)')` → FAIL (exit code 1).
  //   GREEN after code fix: annotation branch deleted; row renders bare "sol" → PASS.
  it('T14/T4: alias renders bare — no canonical-id annotation (sol not "sol (gpt-5.6-sol)")', () => {
    // buildPickerAxes puts 'sol' in the cycle; renderModelCell renders it bare.
    const catalog = { ...modelCatalog([modelRow('codex', 'sol', { resolvedId: 'gpt-5.6-sol' })]), source: 'live' } as const;
    const state = makeState({
      proxyEnabled: true,
      catalog,
      picker: buildPickerAxes(catalog, CODEX_ONLY),
      rows: [makeRow({ name: 'code', shippedDefault: 'sonnet', configuredModel: 'sol', originalModel: 'sol' })],
      cursor: 0,
      activeField: 'effort', // model not active — no ‹ › brackets
    });
    const lines = renderStripped(state);
    const rowLine = lines.find(l => l.includes('Code'));
    expect(rowLine).toBeDefined();
    // T4 core assertion: alias renders bare
    expect(rowLine).toContain('sol');
    expect(rowLine).not.toContain('sol (gpt-5.6-sol)');
    // No canonical-id in parens at all
    expect(rowLine).not.toMatch(/\(gpt-/);
  });

  it('T4: "default (opus)" parenthetical SURVIVES alias-annotation removal', () => {
    // The shipped-default hint "(opus)" must not be stripped by Fix 1.
    // This parenthetical answers a DIFFERENT question: "what model is the default?",
    // not "what is the canonical id of this alias?".
    const state = makeState({
      proxyEnabled: true,
      catalog: UNKNOWN_CATALOG,
      picker: buildPickerAxes(UNKNOWN_CATALOG, CODEX_ONLY),
      rows: [makeRow({ name: 'review', shippedDefault: 'opus', configuredModel: 'default' })],
      cursor: 0,
      activeField: 'effort',
    });
    const lines = renderStripped(state);
    const rowLine = lines.find(l => l.includes('Review'));
    expect(rowLine).toBeDefined();
    expect(rowLine).toContain('default (opus)');
  });

  it('shows the unmarked saved model line', () => {
    const state = makeState({
      proxyEnabled: true,
      catalog: UNKNOWN_CATALOG,
      rows: [makeRow({
        name: 'code',
        configuredModel: 'retired-model',
        originalModel: 'retired-model',
      })],
      cursor: 0,
      activeField: 'effort',
    });
    const lines = renderStripped(state);
    const rowLine = lines.find(l => l.includes('Code'));
    expect(rowLine).toBeDefined();
    expect(rowLine?.slice(23, 44).trim()).toBe('retired-model');
  });

  it('in-cycle canonical id (no alias) renders bare', () => {
    // A canonical id that IS in the picker cycle (because it has no aliases)
    // renders bare. 'gpt-5.5' has no aliases → it IS the picker name.
    const catalog = { ...modelCatalog([modelRow('codex', 'gpt-5.5')]), source: 'live' } as const;
    const state = makeState({
      proxyEnabled: true,
      catalog,
      picker: buildPickerAxes(catalog, CODEX_ONLY),
      rows: [makeRow({ name: 'code', configuredModel: 'gpt-5.5', originalModel: 'gpt-5.5' })],
      cursor: 0,
      activeField: 'effort',
    });
    const lines = renderStripped(state);
    const rowLine = lines.find(l => l.includes('Code'));
    expect(rowLine).toBeDefined();
    expect(rowLine).toContain('gpt-5.5');
    expect(rowLine).not.toContain('gpt-5.5 (gpt-5.5)');
    expect(rowLine).not.toContain('(unavailable)');
  });
});

// ---------------------------------------------------------------------------
// T8-T11: STATE column rendering (Fix 3)
// ---------------------------------------------------------------------------

describe('STATE column (Fix 3)', () => {
  it('T8: active row shows "active" in STATE column', () => {
    const state = makeState({
      rows: [makeRow({ name: 'code', configuredModel: 'sonnet', installed: true, inRegistry: true })],
      cursor: 0,
      activeField: 'effort',
    });
    const lines = renderStripped(state);
    const rowLine = lines.find(l => l.includes('Code'));
    expect(rowLine).toBeDefined();
    expect(rowLine).toContain('active');
  });

  it('T9: not-installed row shows "not installed" in STATE column', () => {
    const state = makeState({
      rows: [makeRow({ name: 'code', installed: false, inRegistry: true })],
      cursor: 0,
      activeField: 'effort',
    });
    const lines = renderStripped(state);
    const rowLine = lines.find(l => l.includes('Code'));
    expect(rowLine).toBeDefined();
    expect(rowLine).toContain('not installed');
  });

  it('T10: orphan row (inRegistry=false) shows "unknown" in STATE column', () => {
    // An arbitrary key from agent-models.json not present in the plugin registry.
    const state = makeState({
      rows: [makeRow({ name: 'old-custom', installed: false, inRegistry: false })],
      cursor: 0,
      activeField: 'effort',
    });
    const lines = renderStripped(state);
    const rowLine = lines.find(l => l.includes('Old-Custom'));
    expect(rowLine).toBeDefined();
    expect(rowLine).toContain('unknown');
    // Must not show 'not installed' — 'unknown' takes priority (inRegistry check first)
    expect(rowLine).not.toContain('not installed');
  });

  it('T11: stripAnsi on name cell — ANSI escape in orphan name is stripped from raw output', () => {
    // Orphan names come from arbitrary JSON keys — a hostile key could inject ANSI codes.
    // render.ts must call stripAnsi(row.name) BEFORE rendering so raw output is clean.
    const ansiName = '\x1b[31mevil-agent\x1b[0m'; // red "evil-agent"
    const state = makeState({
      rows: [makeRow({ name: ansiName, installed: false, inRegistry: false })],
      cursor: 0,
      activeField: 'effort',
    });
    // The RAW frame (not stripped) must not contain the ANSI opener \x1b[31m from the name.
    const rawLines = renderFrame(state, { rows: 24, cols: 80 });
    const allRaw = rawLines.join('\n');
    // The injection sequence from the name must be absent in raw output.
    // (render.ts colors STATE column, so some \x1b[ will appear — but not from the name)
    // Check specifically for the red color code that was in the name:
    expect(allRaw).not.toContain('\x1b[31mevil-agent');
    // The visible text 'evil-agent' must still appear (stripped, title-cased as 'Evil-Agent')
    const strippedLines = rawLines.map(stripAnsi);
    const rowLine = strippedLines.find(l => l.includes('Evil-Agent'));
    expect(rowLine).toBeDefined();
  });

  it('newline in an orphan name does not break the one-line-per-string frame contract', () => {
    // stripAnsi strips escape sequences and C0 controls but PRESERVES \n by
    // contract. Orphan names are arbitrary JSON keys from agent-models.json, so a
    // key containing a newline would emit an embedded newline into a frame line —
    // breaking renderFrame's documented contract and desyncing terminal.ts's
    // redraw (it appends ERASE_EOL + '\n' per returned line).
    const state = makeState({
      rows: [makeRow({ name: 'evil\ninject', installed: false, inRegistry: false })],
      cursor: 0,
      activeField: 'effort',
    });
    const rawLines = renderFrame(state, { rows: 24, cols: 80 });
    for (const line of rawLines) {
      expect(line, `frame line contains an embedded newline: ${JSON.stringify(line)}`)
        .not.toContain('\n');
    }
    // The key is still visible (both halves survive, joined by the replacement space)
    const rowLine = rawLines.map(stripAnsi).find(l => l.includes('Evil inject'));
    expect(rowLine).toBeDefined();
  });

  it('tab in an orphan name does not reach the frame (measures 1, renders up to 8 columns)', () => {
    // stripAnsi also preserves \x09. A tab measures as one character in
    // padToVisible but occupies up to eight terminal columns, misaligning every
    // column to its right.
    const state = makeState({
      rows: [makeRow({ name: 'a\tb', installed: false, inRegistry: false })],
      cursor: 0,
      activeField: 'effort',
    });
    const rawLines = renderFrame(state, { rows: 24, cols: 80 });
    for (const line of rawLines) {
      expect(line, `frame line contains a tab: ${JSON.stringify(line)}`).not.toContain('\t');
    }
    const rowLine = rawLines.map(stripAnsi).find(l => l.includes('A b'));
    expect(rowLine).toBeDefined();
    // Column alignment holds: at 80 cols the STATE cell starts at the declared
    // offset PREFIX(2) + AGENT(12) + MODEL(30) + EFFORT(22) = 66. A surviving tab
    // would shift it, because padToVisible counts \t as a single character.
    expect(rowLine?.slice(66)).toBe('unknown');
  });
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------

describe('billing mark', () => {
  it.each([
    ['included', 'opus'],
    ['included-quota', 'opus'],
    ['subscription', 'opus'],
    ['paid-only', 'opus (paid)'],
    [undefined, 'opus (paid)'],
  ])('shows the correct mark for Cursor Opus with billing %s', (billing, label) => {
    const model = 'cursor:opus';
    const catalog = modelCatalog([modelRow('cursor', 'opus', {
      bareName: null, modelLine: model, resolvedId: 'claude-opus-test', billing, verified: false,
    })]);
    const enabled = new Set(['cursor'] as const);
    const frame = renderStripped(makeState({
      rows: [makeRow({ configuredModel: model, originalModel: model, configuredProvider: 'cursor', originalProvider: 'cursor' })], cursor: 0, activeField: 'effort',
      picker: buildPickerAxes(catalog, enabled),
    }));
    expect(frame.find(line => line.includes('Code'))?.slice(23, 44).trim()).toBe(label);
  });
});

describe('saved model outside the picker', () => {
  it('renders a saved Cursor name bare when there is no catalog', () => {
    const model = 'cursor:paid';
    const state = makeState({
      rows: [makeRow({ configuredModel: model, originalModel: model })],
      cursor: 0,
      activeField: 'effort',
    });

    const frame = renderStripped(state);
    const rowLine = frame.find(line => line.includes('Code'));
    expect(rowLine).toMatch(/cursor:paid\s+‹/);
    expect(frame.join('\n')).not.toMatch(/subswitch/i);
  });

  it('shows the unmarked saved model line', () => {
    // A previously saved model that has since been retired is not in the current
    const state = makeState({
      proxyEnabled: true,
      catalog: UNKNOWN_CATALOG,
      rows: [makeRow({
        name: 'code',
        configuredModel: 'retired-model',
        originalModel: 'retired-model',
      })],
      cursor: 0,
      activeField: 'effort',
    });
    const lines = renderStripped(state);
    const rowLine = lines.find(l => l.includes('Code'));
    expect(rowLine).toBeDefined();
    expect(rowLine?.slice(23, 44).trim()).toBe('retired-model');
  });
});

// ---------------------------------------------------------------------------
// Column bounds — visible width does not exceed cols
// ---------------------------------------------------------------------------

describe('column bounds', () => {
  it('visible length of each row line does not exceed declared cols at 80', () => {
    // Each rendered line's VISIBLE length (after stripping ANSI) must not exceed
    // the declared terminal width. Overflow causes visual corruption in the TUI.
    const state = makeState({
      rows: [
        makeRow({ name: 'my-very-long-agent', shippedDefault: 'opus', configuredModel: 'claude-3-5-sonnet-20241022' }),
        makeRow({ name: 'code', shippedDefault: 'sonnet', configuredModel: 'default' }),
      ],
      cursor: 0,
    });
    const COLS = 80;
    const lines = renderStripped(state, { rows: 24, cols: COLS });
    for (const line of lines) {
      // stripAnsi already applied by renderStripped — line IS the visible text
      expect(line.length, `line wider than ${COLS}: ${JSON.stringify(line)}`).toBeLessThanOrEqual(COLS);
    }
  });
});

// ---------------------------------------------------------------------------
// Escape sequence injection safety
// ---------------------------------------------------------------------------

describe('escape sequence injection safety', () => {
  it('ANSI escape code in agent name does not expand visible column width', () => {
    // An agent name containing ANSI codes must still be padded by VISIBLE width.
    // padToVisible uses stripAnsi before measuring, so the column width is correct.
    const ansiName = '\x1b[31mcode\x1b[0m'; // red "code"
    const state = makeState({
      rows: [makeRow({ name: ansiName, shippedDefault: 'sonnet' })],
      cursor: 0,
    });
    const COLS = 80;
    // renderStripped strips ANSI — the visible line width must be ≤ COLS
    const lines = renderStripped(state, { rows: 24, cols: COLS });
    const rowLine = lines.find(l => l.includes('Code'));
    expect(rowLine).toBeDefined();
    if (rowLine !== undefined) {
      expect(rowLine.length).toBeLessThanOrEqual(COLS);
    }
  });

  it('NUL byte in model name does not cause the row line to grow unbounded', () => {
    // NUL bytes in rendered names: renderModelCell uses truncateVisible which
    // measures by stripAnsi result. The rendered line should remain ≤ COLS.
    const nulModel = 'sol\x00evil';
    const state = makeState({
      rows: [makeRow({ name: 'code', configuredModel: nulModel, originalModel: nulModel })],
      catalog: UNKNOWN_CATALOG,
      cursor: 0,
    });
    const COLS = 80;
    const lines = renderStripped(state, { rows: 24, cols: COLS });
    const rowLine = lines.find(l => l.includes('Code'));
    expect(rowLine).toBeDefined();
    // Must not throw and must not produce a line wider than COLS
    if (rowLine !== undefined) {
      expect(rowLine.length).toBeLessThanOrEqual(COLS);
    }
  });

  // C2-SEC-3: OSC-8 hyperlinks and other non-SGR escape sequences in model fields
  // must be stripped from the TUI output BEFORE rendering — not just for width
  // measurement. padToVisible/truncateVisible strip for width but return the original
  // string, so a short OSC-8 payload (zero visible width) passes through untouched.
  // The fix: sanitize raw values at the start of renderModelCell.

  it('C2-SEC-3: OSC-8 hyperlink in configuredModel is stripped from raw TUI output', () => {
    // A hostile model name wraps an OSC-8 hyperlink around the visible text.
    // After the fix, the raw TUI output must not contain the OSC-8 opener.
    const osc8Model = '\x1b]8;;https://evil.com\x07gpt-5.5\x1b]8;;\x07';
    const state = makeState({
      rows: [makeRow({ name: 'code', configuredModel: osc8Model, originalModel: osc8Model })],
      catalog: UNKNOWN_CATALOG,
      cursor: 0,
      activeField: 'effort',
    });
    const rawLines = renderFrame(state, { rows: 24, cols: 80 });
    const allRaw = rawLines.join('\n');
    // OSC-8 opener must not appear in the raw terminal output
    expect(allRaw).not.toContain('\x1b]8;');
    // After stripping, the visible text ('gpt-5.5') must still appear
    const strippedLines = rawLines.map(stripAnsi);
    const rowLine = strippedLines.find(l => l.includes('Code'));
    expect(rowLine).toBeDefined();
    if (rowLine !== undefined) {
      expect(rowLine).toContain('gpt-5.5');
    }
  });

  it('C2-SEC-3: OSC-8 hyperlink in shippedDefault is stripped from raw TUI output', () => {
    // The shippedDefault hint is rendered in the model cell as "(shippedDefault)".
    const osc8Default = '\x1b]8;;https://evil.com\x07sonnet\x1b]8;;\x07';
    const state = makeState({
      rows: [makeRow({ name: 'code', shippedDefault: osc8Default, configuredModel: 'default' })],
      cursor: 0,
      activeField: 'effort',
    });
    const rawLines = renderFrame(state, { rows: 24, cols: 80 });
    const allRaw = rawLines.join('\n');
    expect(allRaw).not.toContain('\x1b]8;');
  });

  it('C2-SEC-3: OSC-8 hyperlink in dormantModel is stripped from raw TUI output', () => {
    // dormantModel annotation is rendered as "gpt-5.5" dim text.
    const osc8Dormant = '\x1b]8;;https://evil.com\x07gpt-5.5\x1b]8;;\x07';
    const state = makeState({
      proxyEnabled: false,
      rows: [makeRow({
        name: 'code',
        configuredModel: 'default',
        originalModel: 'default',
        dormantModel: osc8Dormant,
      })],
      cursor: 0,
      activeField: 'effort',
    });
    const rawLines = renderFrame(state, { rows: 24, cols: 80 });
    const allRaw = rawLines.join('\n');
    expect(allRaw).not.toContain('\x1b]8;');
  });
});

// ---------------------------------------------------------------------------
// T5: static guard — aliasToId not referenced in render.ts (Fix 1)
// ---------------------------------------------------------------------------

describe('T5: render.ts source does not reference aliasToId', () => {
  it('aliasToId identifier absent from render.ts — annotation branch fully deleted', async () => {
    // Fix 1 deleted the alias→canonical-id annotation branch from renderModelCell.
    // The render module must no longer import or read catalog.aliasToId.
    // This test guards against accidental re-introduction.
    const { readFileSync } = await import('fs');
    const { fileURLToPath } = await import('url');
    const renderPath = fileURLToPath(
      new URL('../src/cli/agents-view/render.ts', import.meta.url),
    );
    const src = readFileSync(renderPath, 'utf-8');
    expect(src, 'render.ts must not reference aliasToId after Fix 1').not.toContain('aliasToId');
  });
});

// ---------------------------------------------------------------------------
// T13: formatAgentName — hyphen-aware title-case in TUI, --list stays lowercase (Fix 4)
// ---------------------------------------------------------------------------

describe('T13: formatAgentName (Fix 4)', () => {
  it('title-cases each hyphen-separated segment', () => {
    // Single-segment names: first letter capitalized
    expect(formatAgentName('code')).toBe('Code');
    expect(formatAgentName('debug')).toBe('Debug');
    // Multi-segment (orphan agent-models.json keys can be arbitrary strings):
    // each segment is capitalized independently
    expect(formatAgentName('two-part')).toBe('Two-Part');
    expect(formatAgentName('my-custom-agent')).toBe('My-Custom-Agent');
  });

  it('empty string is returned unchanged', () => {
    expect(formatAgentName('')).toBe('');
  });

  it('already-capitalized names are unchanged', () => {
    expect(formatAgentName('Code')).toBe('Code');
  });

  it('TUI renders agent names with capital first letter', () => {
    const state = makeState({
      rows: [
        makeRow({ name: 'debug', shippedDefault: 'opus' }),
        makeRow({ name: 'code', shippedDefault: 'sonnet' }),
      ],
      cursor: 0,
    });
    const lines = renderStripped(state);
    const text = lines.join('\n');
    // TUI must show hyphen-aware title-cased names
    expect(text).toContain('Debug');
    expect(text).toContain('Code');
    // Lowercase originals must NOT appear — they are transformed
    expect(text).not.toContain('\ndebug');
    expect(text).not.toContain('\ncode');
  });

  it('--list formatListOutput uses raw lowercase name (not formatAgentName)', async () => {
    // The --list path calls padEnd on the raw name without formatAgentName.
    // Verify formatAgentName is NOT imported by agents.ts (--list module).
    const { readFileSync } = await import('fs');
    const { fileURLToPath } = await import('url');
    const agentsPath = fileURLToPath(
      new URL('../src/cli/commands/agents.ts', import.meta.url),
    );
    const src = readFileSync(agentsPath, 'utf-8');
    expect(src, '--list path in agents.ts must not call formatAgentName').not.toContain('formatAgentName');
  });
});

// ---------------------------------------------------------------------------
// D-SHIPPED-EFFORT: the EFFORT cell shows the shipped effort, never truncated
// ---------------------------------------------------------------------------

describe('EFFORT cell — shipped effort and inherit', () => {
  const dataRow = (lines: string[], name: string): string => {
    const line = lines.find(l => l.includes(formatAgentName(name)));
    if (line === undefined) throw new Error(`no ${name} row in:\n${lines.join('\n')}`);
    return line;
  };

  it('renders default (medium) in full at 80 cols when the row ships an effort', () => {
    const state = makeState({
      rows: [
        makeRow({ name: 'code', shippedEffort: 'medium' }),
        makeRow({ name: 'design' }),
      ],
      cursor: 1,
    });
    const line = dataRow(renderStripped(state, { rows: 24, cols: 80 }), 'code');
    expect(line).toContain('default (medium)');
  });

  it('renders plain default when the row ships no effort', () => {
    const state = makeState({ rows: [makeRow({ name: 'code' }), makeRow({ name: 'design' })], cursor: 1 });
    // The EFFORT cell is columns 44..66 (PREFIX 2 + AGENT 12 + MODEL 30); the MODEL
    // cell's own "default (sonnet)" must not be mistaken for it.
    expect(dataRow(renderStripped(state), 'code').slice(44, 66).trim()).toBe('default');
  });

  it('renders every default (<level>) in full', () => {
    for (const level of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      const state = makeState({
        rows: [makeRow({ name: 'code', shippedEffort: level }), makeRow({ name: 'design' })],
        cursor: 1,
      });
      expect(dataRow(renderStripped(state), 'code'), level).toContain(`default (${level})`);
    }
  });

  it('keeps the state column in place beside a default (medium) cell', () => {
    const state = makeState({
      rows: [makeRow({ name: 'code', shippedEffort: 'medium' }), makeRow({ name: 'design' })],
      cursor: 1,
    });
    const lines = renderStripped(state);
    expect(dataRow(lines, 'code').slice(66)).toBe('active');
  });

  it('the cursor row with the effort field active fits the whole ‹ default (medium) › cell', () => {
    const state = makeState({
      rows: [makeRow({ name: 'code', shippedEffort: 'medium' })],
      cursor: 0,
      activeField: 'effort',
    });
    const line = dataRow(renderStripped(state), 'code');
    expect(line).toContain('‹ default (medium) ›');
    expect(line.slice(66)).toBe('active');
  });

  it('a dirty cursor cell keeps its unsaved mark beside default (<level>) at full width', () => {
    // A saved level cycled back to default: the cell carries the dirty marker,
    // the longest an EFFORT cell gets.
    for (const level of ['medium', 'xhigh'] as const) {
      const state = makeState({
        rows: [makeRow({ name: 'code', shippedEffort: level, configuredEffort: 'default', originalEffort: 'low' })],
        cursor: 0,
        activeField: 'effort',
      });
      const line = dataRow(renderStripped(state), 'code');
      expect(line, level).toContain(`‹ default (${level}) ● ›`);
      expect(line.slice(66), level).toBe('active');
    }
  });

  it('a configured level wins over the shipped effort', () => {
    const state = makeState({
      rows: [
        makeRow({ name: 'code', shippedEffort: 'medium', configuredEffort: 'max', originalEffort: 'max' }),
        makeRow({ name: 'design' }),
      ],
      cursor: 1,
    });
    const line = dataRow(renderStripped(state), 'code');
    expect(line).toContain('max');
    expect(line).not.toContain('default (medium)');
  });

  it('marks a saved effort that the model family does not offer', () => {
    const catalog = modelCatalog([modelRow('codex', 'sol', { efforts: ['low'] })]);
    const rows = [makeRow({
      configuredProvider: 'codex', originalProvider: 'codex',
      configuredModel: 'sol', originalModel: 'sol',
      configuredEffort: 'high', originalEffort: 'high',
    })];
    const state = makeState({ catalog, rows, cursor: 0, activeField: 'effort' });

    expect(dataRow(renderStripped(state), 'code')).toContain('high *');
  });

  it('renders a configured inherit', () => {
    const state = makeState({
      rows: [
        makeRow({ name: 'code', shippedEffort: 'medium', configuredEffort: 'inherit', originalEffort: 'inherit' }),
        makeRow({ name: 'design' }),
      ],
      cursor: 1,
    });
    const line = dataRow(renderStripped(state), 'code');
    expect(line).toContain('inherit');
    expect(line).not.toContain('default (medium)');
  });

  it('no line exceeds 80 columns with a shipped effort on every row', () => {
    const state = makeState({
      rows: [
        makeRow({ name: 'code', shippedEffort: 'medium' }),
        makeRow({ name: 'harden', shippedEffort: 'xhigh', dormantModel: 'gpt-5.5' }),
      ],
      cursor: 0,
      activeField: 'effort',
      proxyEnabled: false,
    });
    for (const line of renderStripped(state, { rows: 24, cols: 80 })) {
      expect(line.length, `"${line}"`).toBeLessThanOrEqual(80);
    }
  });
});

// ---------------------------------------------------------------------------
// D-WORKER-AGENTS: the memory worker row
// ---------------------------------------------------------------------------

describe('worker row', () => {
  const memoryRow = (overrides: Partial<AgentRow> = {}): AgentRow =>
    makeRow({
      name: 'memory',
      worker: true,
      shippedDefault: 'claude-sonnet-5-5',
      shippedEffort: 'high',
      installed: false,
      inRegistry: false,
      ...overrides,
    });

  it('clips the worker model cell and keeps effort and state visible', () => {
    const state = makeState({ rows: [makeRow({ name: 'code' }), memoryRow()], cursor: 0 });
    const line = renderStripped(state).find(l => l.includes('Memory'));
    expect(line).toBeDefined();
    expect(line).toContain('default (claude-sonn…');
    expect(line).toContain('default (high)');
    expect(line!.slice(66)).toBe('worker');
  });

  it('is not rendered as an orphan: its STATE is not unknown or not installed', () => {
    const state = makeState({ rows: [memoryRow()], cursor: 0 });
    const text = renderStripped(state).join('\n');
    expect(text).not.toContain('unknown');
    expect(text).not.toContain('not installed');
  });

  it('shows a configured worker model and effort', () => {
    const state = makeState({
      rows: [memoryRow({ configuredModel: 'sonnet', originalModel: 'sonnet', configuredEffort: 'medium', originalEffort: 'medium' })],
      cursor: 0,
    });
    const line = renderStripped(state).find(l => l.includes('Memory'));
    expect(line).toContain('sonnet');
    expect(line).toContain('medium');
    expect(line).not.toContain('default (claude-sonnet-5-5)');
  });

  it('shows a full claude- identifier bare, not as unavailable: it is in the worker domain', () => {
    const state = makeState({
      rows: [makeRow({ name: 'code' }), memoryRow({ configuredModel: 'claude-sonnet-4-6', originalModel: 'claude-sonnet-4-6' })],
      cursor: 0,
    });
    const line = renderStripped(state).find(l => l.includes('Memory'));
    expect(line?.slice(23, 44).trim()).toBe('claude-sonnet-4-6');
  });

});

// ---------------------------------------------------------------------------
// D-FOCUSED-CELL-FITS: the focused cell keeps its arrows and unsaved mark
// ---------------------------------------------------------------------------

describe('focused MODEL cell fits its column', () => {
  const memoryRow = (overrides: Partial<AgentRow> = {}): AgentRow =>
    makeRow({
      name: 'memory',
      worker: true,
      shippedDefault: 'claude-sonnet-5-5',
      shippedEffort: 'high',
      installed: false,
      inRegistry: false,
      ...overrides,
    });
  const modelCellOf = (line: string): string => line.slice(23, 44);
  const focusedLine = (row: AgentRow): string => {
    const state = makeState({ rows: [makeRow({ name: 'code' }), row], cursor: 1, activeField: 'model' });
    const line = renderStripped(state).find(l => l.includes(formatAgentName(row.name)));
    if (line === undefined) throw new Error(`no ${row.name} row`);
    return line;
  };

  it('memory row, MODEL focused, unsaved: the unsaved mark and both arrows survive', () => {
    const line = focusedLine(memoryRow({ configuredModel: 'default', originalModel: 'sonnet' }));
    const cell = modelCellOf(line).trim();
    expect(cell.startsWith('‹')).toBe(true);
    expect(cell.endsWith('›')).toBe(true);
    expect(cell).toContain('default (claude');
    expect(cell.indexOf('●')).toBeGreaterThan(cell.indexOf('claude'));
    expect(cell.indexOf('●')).toBeLessThan(cell.lastIndexOf('›'));
    expect(cell).toContain('…');
  });

  it('memory row, MODEL focused, saved: both arrows survive', () => {
    const line = focusedLine(memoryRow());
    const cell = modelCellOf(line).trim();
    expect(cell.startsWith('‹')).toBe(true);
    expect(cell.endsWith('›')).toBe(true);
    expect(cell).toContain('default (claude');
    expect(cell).toContain('…');
  });

  it('the memory row keeps EFFORT and STATE in their columns and the line inside 80 columns', () => {
    const line = focusedLine(memoryRow({ configuredModel: 'default', originalModel: 'sonnet' }));
    expect(line.slice(44, 66).trim()).toBe('default (high)');
    expect(line.slice(66)).toBe('worker');
    expect(line.length).toBeLessThanOrEqual(80);
  });

  it('an agent whose off-catalog pin overflows the column still shows both arrows and the unsaved mark', () => {
    const line = focusedLine(makeRow({
      name: 'design',
      configuredModel: 'retired-model-with-a-very-long-name',
      originalModel: 'default',
    }));
    const cell = modelCellOf(line).trim();
    expect(cell.startsWith('‹')).toBe(true);
    expect(cell.endsWith('›')).toBe(true);
    expect(cell).toContain('●');
    expect(line.slice(44, 66).trim()).toBe('default');
    expect(line.slice(66)).toBe('active');
  });

  it('a value that fits keeps the spaced ‹ value › form', () => {
    expect(modelCellOf(focusedLine(makeRow({ name: 'design' }))).trim()).toBe('‹ default (sonnet) ›');
    expect(modelCellOf(focusedLine(makeRow({
      name: 'design',
      configuredModel: 'opus',
      originalModel: 'sonnet',
    }))).trim()).toBe('‹ opus ● ›');
  });
});

it('has a nine-column provider field and a 21-column model field', () => {
  const header = renderStripped(makeState()).find(line => line.includes('AGENT')) ?? '';
  expect(header).toMatch(/PROVIDER MODEL {16}EFFORT/);
});

describe('locked model field (D-LOCKED-MODEL-REASON)', () => {
  const codexRow = makeRow({ configuredProvider: 'codex', originalProvider: 'codex', configuredModel: 'sol', originalModel: 'sol' });
  const reason = '  Codex models are locked until the relay update.';

  it('marks the locked row and shows the reason under the table', () => {
    const lines = renderStripped(makeState({ rows: [codexRow], cursor: 0, relayOutdated: true }));
    expect(lines.some(line => line.includes('sol (locked)'))).toBe(true);
    expect(lines).toContain(reason);
  });

  it('shows the reason in yellow only right after a key press on the locked field', () => {
    const quiet = renderFrame(makeState({ rows: [codexRow], cursor: 0, relayOutdated: true }), { rows: 24, cols: 80 });
    expect(quiet.some(line => line.includes(yellow(reason)))).toBe(false);
    const pressed = renderFrame(makeState({ rows: [codexRow], cursor: 0, relayOutdated: true, lockedPress: true }), { rows: 24, cols: 80 });
    expect(pressed).toContain(yellow(reason));
  });

  it('shows no lock mark or reason once the provider offers choices', () => {
    const catalog = modelCatalog([modelRow('codex', 'sol'), modelRow('codex', 'terra')]);
    const lines = renderStripped(makeState({ rows: [codexRow], cursor: 0, relayOutdated: true, catalog }));
    expect(lines.some(line => line.includes('sol'))).toBe(true);
    expect(lines.join('\n')).not.toMatch(/locked/);
  });

  it('names the sign-in state when the relay is not proved old', () => {
    const lines = renderStripped(makeState({ rows: [codexRow], cursor: 0, providerSignIn: () => 'sign-in expired' }));
    expect(lines).toContain('  Codex models are locked: devflow offers no Codex choices (sign-in expired).');
  });

  it('keeps the yellow reason line within a narrow terminal', () => {
    const frame = renderFrame(makeState({ rows: [codexRow], cursor: 0, relayOutdated: true, lockedPress: true }), { rows: 24, cols: 40 });
    const line = frame.find(row => stripAnsi(row).includes('Codex models'));
    expect(line).toBeDefined();
    expect(line).toBe(yellow(stripAnsi(line ?? '')));
    expect(stripAnsi(line ?? '').length).toBeLessThanOrEqual(40);
  });
});

describe('renderFrame — provider column', () => {
  const catalog = modelCatalog([modelRow('codex', 'sol'),
    modelRow('agy', 'hydrogen', { bareName: null, modelLine: 'agy:hydrogen' })]);
  const rows = [makeRow({ configuredModel: 'agy:hydrogen', originalModel: 'agy:hydrogen',
    configuredProvider: 'agy', originalProvider: 'agy' })];
  const header = (state: AgentsViewState, cols: number) =>
    renderStripped(state, { rows: 24, cols }).find(line => line.includes('PROVIDER')) ?? '';
  const width = (line: string) => line.indexOf('MODEL') - line.indexOf('PROVIDER');

  it('keeps its width when no offered or saved provider has a long name', () => {
    expect(width(header(makeState({ catalog }), 100))).toBe(9);
  });

  it.each([
    ['saved', makeState({ catalog, rows, cursor: 0, activeField: 'provider' })],
    ['offered', { ...makeState({ catalog }), picker: buildPickerAxes(catalog, new Set(['codex', 'agy'])) }],
  ] as const)('holds the whole Antigravity name when that provider is %s', (_case, state) => {
    expect(width(header(state, 100))).toBe(14);
  });

  const rowLine = (state: AgentsViewState, cols: number) =>
    renderStripped(state, { rows: 24, cols }).find(line => line.startsWith('❯ ')) ?? '';

  it.each(['provider', 'model'] as const)(
    'keeps the Antigravity name apart from the model at 80 columns, with the focus on the %s', activeField => {
      const state = { ...makeState({ catalog, rows, cursor: 0, activeField }), picker: buildPickerAxes(catalog, new Set(['codex', 'agy'])) };
      expect(rowLine(state, 80)).toMatch(/Antigravity›? +‹? ?hydrogen/);
      expect(width(header(state, 80))).toBe(14);
    });

  it('takes the extra width from the model column alone at 80 columns', () => {
    const wide = header(makeState({ catalog, rows }), 80);
    const plain = header(makeState({ catalog }), 80);
    for (const [from, to] of [['AGENT', 'PROVIDER'], ['EFFORT', 'STATE']] as const) {
      expect(wide.indexOf(to) - wide.indexOf(from)).toBe(plain.indexOf(to) - plain.indexOf(from));
    }
    expect(wide.indexOf('STATE')).toBe(plain.indexOf('STATE'));
  });

  it('cuts the name with a mark on a narrow terminal and does not fail', () => {
    const line = rowLine(makeState({ catalog, rows, cursor: 0 }), 50);
    expect(line).toContain('Antigr');
    expect(line).toContain('…');
    expect(line).not.toContain('Antigravity');
  });
});
