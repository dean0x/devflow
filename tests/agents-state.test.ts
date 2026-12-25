/** Behavior of the agents picker reducer. */
import { modelCatalog, modelRow } from './fixtures/model-catalog.js';
import { describe, it, expect, vi, onTestFinished } from 'vitest';
import * as fs from 'node:fs';
import * as childProcess from 'node:child_process';
import {
  reduce,
  buildRow,
  buildPickerAxes,
  persistedModelFor,
  persistedProviderFor,
  EFFORT_CYCLE,
  cycleNext,
  cyclePrev,
  isDirtyModel,
  isDirtyEffort,
  lockedProviderFor,
  lockedReason,
  unsavedCount,
  rowState,
  type AgentRow,
  type AgentsViewState,
} from '../src/cli/agents-view/state.js';
import { EFFORT_LEVELS, type AgentMappingFile } from '../src/core/agent-models.js';
import { mergeTuiRowsIntoMapping } from '../src/cli/commands/agents.js';
import { providerOfName } from '../src/core/model-discovery.js';
import { buildProviderView } from '../src/core/provider-fallback.js';
import { CLAUDE_MODEL_ALIASES } from '../src/core/external-models.js';

vi.mock('node:fs', { spy: true });
vi.mock('node:child_process', { spy: true });

const CODEX_ONLY = new Set(['codex'] as const);

const PROVIDER_CATALOG = modelCatalog([
  modelRow('gemini', 'gemini-pro'), modelRow('codex', 'sol', { resolvedId: 'gpt-sol' }),
  modelRow('kimi', 'kimi', { resolvedId: 'kimi-latest' }),
  modelRow('cursor', 'auto', { bareName: null, modelLine: 'cursor:auto' }),
  modelRow('cursor', 'composer', { bareName: null, modelLine: 'cursor:composer' }),
]);


// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

function makeState(overrides: Partial<AgentsViewState> = {}): AgentsViewState {
  const proxyEnabled = 'proxyEnabled' in overrides ? (overrides.proxyEnabled ?? true) : true;
  const rows = overrides.rows ?? [
    makeRow({ name: 'debug', shippedDefault: 'opus' }),
    makeRow({ name: 'code', shippedDefault: 'sonnet' }),
    makeRow({ name: 'design', shippedDefault: 'opus' }),
  ];
  return {
    cursor: overrides.cursor ?? 1,
    activeField: overrides.activeField ?? 'model',
    viewportOffset: overrides.viewportOffset ?? 0,
    viewportHeight: overrides.viewportHeight ?? 10,
    rows,
    proxyEnabled,
    picker: overrides.picker ?? buildPickerAxes(PROVIDER_CATALOG, proxyEnabled ? CODEX_ONLY : new Set()),
    providerHint: overrides.providerHint ?? [],
  };
}

// ---------------------------------------------------------------------------
// buildRow
// ---------------------------------------------------------------------------

describe('buildRow', () => {
  it('builds a row with no mapping entry — default model, no dormancy', () => {
    const row = buildRow({
      name: 'code',
      shippedDefault: 'sonnet',
      proxyEnabled: false,
      installed: true,
      inRegistry: true,
    });
    expect(row.configuredModel).toBe('default');
    expect(row.originalModel).toBe('default');
    expect(row.dormantModel).toBeNull();
  });

  it('builds a row with a claude model mapping — applied directly', () => {
    const row = buildRow({
      name: 'code',
      shippedDefault: 'sonnet',
      savedModel: 'opus',
      proxyEnabled: false,
      installed: true,
      inRegistry: true,
    });
    expect(row.configuredModel).toBe('opus');
    expect(row.originalModel).toBe('opus');
    expect(row.dormantModel).toBeNull();
  });

  it('builds a dormant row — external model + proxy off → configuredModel is default', () => {
    const row = buildRow({
      name: 'code',
      shippedDefault: 'sonnet',
      savedModel: 'gpt-5.5',
      proxyEnabled: false,
      installed: true,
      inRegistry: true,
    });
    expect(row.configuredModel).toBe('default');
    expect(row.originalModel).toBe('gpt-5.5');
    expect(row.dormantModel).toBe('gpt-5.5');
  });

  it('builds a non-dormant row — external model + proxy ON → configuredModel is the model', () => {
    const row = buildRow({
      name: 'code',
      shippedDefault: 'sonnet',
      savedModel: 'gpt-5.5',
      proxyEnabled: true,

      installed: true,
      inRegistry: true,
    });
    expect(row.configuredModel).toBe('gpt-5.5');
    expect(row.originalModel).toBe('gpt-5.5');
    expect(row.dormantModel).toBeNull();
  });

  it('builds a row with saved effort', () => {
    const row = buildRow({
      name: 'code',
      shippedDefault: 'sonnet',
      savedEffort: 'high',
      proxyEnabled: false,
      installed: true,
      inRegistry: true,
    });
    expect(row.configuredEffort).toBe('high');
    expect(row.originalEffort).toBe('high');
  });

  it('keeps the exact stored model and provider on an effort edit', () => {
    const row = buildRow({ name: 'code', shippedDefault: 'sonnet', proxyEnabled: true, installed: true, inRegistry: true,
      savedModel: 'cursor:cursor-grok-4.6-high', savedProvider: 'cursor', savedPair: { kind: 'agreed', provider: 'cursor' } });
    const state = makeState({ rows: [row], cursor: 0, activeField: 'effort' });
    const after = reduce(state, 'right').state.rows[0];
    expect(persistedModelFor(after)).toBe('cursor:cursor-grok-4.6-high');
    expect(isDirtyModel(after)).toBe(false);
    expect(after.configuredEffort).toBe('low');
  });
});

describe('provider cycle', () => {
  const CYCLE_CATALOG = modelCatalog([
    modelRow('codex', 'sol'), modelRow('codex', 'terra'), modelRow('kimi', 'kimi'), modelRow('kimi', 'kimi-fast'),
    modelRow('gemini', 'neon'), modelRow('gemini', 'carbon'),
    modelRow('cursor', 'auto', { bareName: null, modelLine: 'cursor:auto' }),
    modelRow('cursor', 'composer', { bareName: null, modelLine: 'cursor:composer' }),
  ]);
  const picker = buildPickerAxes(CYCLE_CATALOG, new Set(['codex', 'kimi', 'gemini', 'cursor']));
  // Each saved model is not the first model of its provider, so a return must restore it.
  const SAVED = { claude: 'sonnet', codex: 'terra', kimi: 'kimi-fast', cursor: 'cursor:composer' } as const;
  type Start = keyof typeof SAVED;

  function savedRow(start: Start): AgentRow {
    const provider = start === 'claude' ? undefined : start;
    return makeRow({ configuredProvider: provider, originalProvider: provider, configuredModel: SAVED[start], originalModel: SAVED[start] });
  }

  it('offers selectable providers in table order', () => {
    expect(picker.providers).toEqual(['claude', 'codex', 'kimi', 'cursor']);
  });

  it('keeps a saved Gemini row visible and lets the provider key move it', () => {
    const row = buildRow({ name: 'code', shippedDefault: 'sonnet', savedModel: 'carbon', savedProvider: 'gemini',
      savedPair: { kind: 'mismatch' }, proxyEnabled: true, installed: true, inRegistry: true });
    const state = makeState({ picker, rows: [row], cursor: 0, activeField: 'provider' });
    expect(persistedModelFor(row)).toBe('carbon');
    expect(persistedProviderFor(row)).toBe('gemini');
    expect(lockedProviderFor(row, picker)).toBe('gemini');
    const moved = reduce(state, 'right').state.rows[0];
    expect(persistedProviderFor(moved)).toBe('cursor');
    expect(persistedModelFor(moved)).toBe('cursor:auto');
  });

  it.each(Object.keys(SAVED) as Start[])('cycles right and left through every provider from %s', start => {
    const n = picker.providers.length;
    const from = picker.providers.indexOf(start);
    for (const [key, step] of [['right', 1], ['left', -1]] as const) {
      let state = makeState({ picker, rows: [savedRow(start)], cursor: 0, activeField: 'provider' });
      const seen: string[] = [];
      for (let i = 1; i <= n; i++) {
        state = reduce(state, key).state;
        const row = state.rows[0];
        const provider = row.configuredProvider ?? 'claude';
        seen.push(provider);
        if (provider === start) {
          expect(row.configuredModel).toBe(SAVED[start]);
          expect(isDirtyModel(row)).toBe(false);
        } else {
          expect(picker.models.get(provider)).toContain(row.configuredModel);
          expect(isDirtyModel(row)).toBe(true);
        }
      }
      expect(seen).toEqual(Array.from({ length: n }, (_, i) => picker.providers[(from + step * (i + 1) + n * 2) % n]));
    }
  });

  it('moves a row on a provider with no route to Claude and back, in both directions', () => {
    const claudeOnly = buildPickerAxes({ known: false }, new Set());
    const row = savedRow('codex');
    for (const key of ['right', 'left'] as const) {
      let state = makeState({ picker: claudeOnly, rows: [row], cursor: 0, activeField: 'provider' });
      for (let i = 0; i < 3; i++) {
        state = reduce(state, key).state;
        expect(state.rows[0]).toMatchObject({ configuredProvider: undefined, configuredModel: 'haiku' });
        state = reduce(state, key).state;
        expect(state.rows[0]).toMatchObject({ configuredProvider: 'codex', configuredModel: 'terra' });
        expect(isDirtyModel(state.rows[0])).toBe(false);
      }
    }
  });

  it('cycles the Claude models after a move to Claude and keeps the saved line on its own provider', () => {
    const claudeOnly = buildPickerAxes({ known: false }, new Set());
    let state = makeState({ picker: claudeOnly, rows: [savedRow('codex')], cursor: 0, activeField: 'provider' });
    state = reduce(state, 'right').state;
    state = { ...state, activeField: 'model' };
    const models: string[] = [];
    for (let i = 0; i < CLAUDE_MODEL_ALIASES.length + 1; i++) {
      state = reduce(state, 'right').state;
      models.push(state.rows[0].configuredModel);
    }
    expect(models).toEqual([...CLAUDE_MODEL_ALIASES.slice(1), 'default', CLAUDE_MODEL_ALIASES[0]]);
    const back = reduce({ ...state, activeField: 'provider' }, 'right').state.rows[0];
    expect(back).toMatchObject({ configuredProvider: 'codex', configuredModel: 'terra' });
    expect(reduce({ ...state, rows: [back], activeField: 'model' }, 'right').state.rows[0]).toBe(back);
  });

  it('moves a clean dormant row from its shown saved provider on the first press, in both directions', () => {
    const claudeOnly = buildPickerAxes({ known: false }, new Set());
    const row = buildRow({ name: 'code', shippedDefault: 'sonnet', savedModel: 'gpt-5.5', savedProvider: 'codex',
      savedPair: { kind: 'agreed', provider: 'codex' }, proxyEnabled: false, installed: true, inRegistry: true });
    expect(row.dormantModel).toBe('gpt-5.5');
    expect(persistedProviderFor(row)).toBe('codex');
    for (const key of ['right', 'left'] as const) {
      let state = makeState({ proxyEnabled: false, picker: claudeOnly, rows: [row], cursor: 0, activeField: 'provider' });
      for (let i = 0; i < 2; i++) {
        state = reduce(state, key).state;
        expect(persistedProviderFor(state.rows[0])).toBeUndefined();
        expect(persistedModelFor(state.rows[0])).toBe('haiku');
        state = reduce(state, key).state;
        expect(persistedProviderFor(state.rows[0])).toBe('codex');
        expect(persistedModelFor(state.rows[0])).toBe('gpt-5.5');
        expect(isDirtyModel(state.rows[0])).toBe(false);
      }
    }
  });

  it('keeps the saved provider of a rejected pair as a stop in table order', () => {
    const picker = buildPickerAxes(PROVIDER_CATALOG, CODEX_ONLY);
    const row = buildRow({ name: 'code', shippedDefault: 'sonnet', savedModel: 'gpt-5.5', savedProvider: 'kimi',
      savedPair: { kind: 'mismatch' }, proxyEnabled: true, installed: true, inRegistry: true });
    let state = makeState({ picker, rows: [row], cursor: 0, activeField: 'provider' });
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      state = reduce(state, 'right').state;
      seen.push(`${persistedProviderFor(state.rows[0]) ?? 'claude'}/${state.rows[0].configuredModel}`);
    }
    expect(seen).toEqual(['claude/haiku', 'codex/sol', 'kimi/gpt-5.5']);
    expect(isDirtyModel(state.rows[0])).toBe(false);
  });

  it('saves nothing for a row that returns to its saved provider', () => {
    const claudeOnly = buildPickerAxes({ known: false }, new Set());
    const mapping: AgentMappingFile = { version: 1, agents: { code: { model: 'terra', provider: 'codex' } } };
    let state = makeState({ picker: claudeOnly, rows: [savedRow('codex')], cursor: 0, activeField: 'provider' });
    state = reduce(reduce(state, 'right').state, 'right').state;
    expect(mergeTuiRowsIntoMapping(state.rows, mapping, mapping).mapping).toEqual(mapping);
  });

  it('keeps a Claude row on Claude when no other provider has a route', () => {
    const claudeOnly = buildPickerAxes({ known: false }, new Set());
    const state = makeState({ picker: claudeOnly, rows: [savedRow('claude')], cursor: 0, activeField: 'provider' });
    expect(reduce(state, 'right').state.rows[0]).toBe(state.rows[0]);
    expect(reduce(state, 'left').state.rows[0]).toBe(state.rows[0]);
  });
});

describe('picker axes', () => {
  it('groups selectable families in provider order and skips an empty provider', () => {
    const picker = buildPickerAxes(PROVIDER_CATALOG, new Set(['codex', 'kimi', 'cursor', 'together']));
    expect([...picker.models]).toEqual([
      ['claude', ['default', 'haiku', 'sonnet', 'opus', 'fable']],
      ['codex', ['sol']], ['kimi', ['kimi']], ['cursor', ['cursor:auto', 'cursor:composer']],
    ]);
    expect(picker.providers).toEqual(['claude', 'codex', 'kimi', 'cursor']);
  });

  it('wraps left from Claude to the last offered provider and its first model', () => {
    const picker = buildPickerAxes(PROVIDER_CATALOG, new Set(['codex', 'cursor']));
    const rows = [makeRow({ configuredModel: 'sonnet', originalModel: 'sonnet' })];
    const state = makeState({ picker, rows, cursor: 0, activeField: 'provider' });

    expect(reduce(state, 'left').state.rows[0]).toMatchObject({
      configuredProvider: 'cursor',
      configuredModel: 'cursor:auto',
    });
  });

  it('wraps right from the last offered provider to Claude Haiku', () => {
    const picker = buildPickerAxes(PROVIDER_CATALOG, new Set(['codex', 'cursor']));
    const rows = [makeRow({
      configuredProvider: 'cursor', originalProvider: 'cursor',
      configuredModel: 'cursor:composer', originalModel: 'cursor:composer',
    })];
    const state = makeState({ picker, rows, cursor: 0, activeField: 'provider' });

    expect(reduce(state, 'right').state.rows[0]).toMatchObject({
      configuredProvider: undefined,
      configuredModel: 'haiku',
    });
  });

  it('keeps the saved Kimi row when the model picker does not offer Kimi', () => {
    const row = makeRow({
      configuredProvider: 'kimi', originalProvider: 'kimi',
      configuredModel: 'kimi', originalModel: 'kimi',
    });
    const picker = buildPickerAxes(PROVIDER_CATALOG, CODEX_ONLY);
    const state = makeState({ picker, rows: [row], cursor: 0, activeField: 'model' });

    expect(reduce(state, 'right').state.rows[0]).toEqual(row);
  });

  it('keeps the original non-family line as a stop on its own row', () => {
    const row = makeRow({ configuredModel: 'gpt-6.2-astra', originalModel: 'gpt-6.2-astra', configuredProvider: 'codex', originalProvider: 'codex' });
    const state = makeState({ rows: [row], cursor: 0 });
    const moved = reduce(state, 'right').state;
    expect(moved.rows[0].configuredModel).toBe('sol');
    const restored = reduce(moved, 'right').state.rows[0];
    expect(restored.configuredModel).toBe('gpt-6.2-astra');
    expect(isDirtyModel(restored)).toBe(false);
  });

  it('returns to the saved provider and model after a provider move', () => {
    const catalog = modelCatalog([modelRow('codex', 'sol'), modelRow('codex', 'terra')]);
    const picker = buildPickerAxes(catalog, CODEX_ONLY);
    const row = makeRow({ configuredProvider: 'codex', originalProvider: 'codex', configuredModel: 'terra', originalModel: 'terra' });
    const moved = reduce(makeState({ picker, rows: [row], cursor: 0, activeField: 'provider' }), 'right').state;
    expect(moved.rows[0]).toMatchObject({ configuredProvider: undefined, configuredModel: 'haiku' });
    const back = reduce(moved, 'left').state.rows[0];
    expect(back).toMatchObject({ configuredProvider: 'codex', configuredModel: 'terra' });
    expect(isDirtyModel(back)).toBe(false);
  });

  it('offers only Claude with an empty catalog', () => {
    expect(buildPickerAxes({ known: false }, CODEX_ONLY).providers).toEqual(['claude']);
  });

  it('uses the effort levels of the chosen family and reuses the axes', () => {
    const catalog = modelCatalog([modelRow('kimi', 'k', { efforts: [] }), modelRow('kimi', 'k2', { efforts: ['high', 'low'] })]);
    const picker = buildPickerAxes(catalog, new Set(['kimi']));
    const state = makeState({ picker, cursor: 0, activeField: 'effort', rows: [makeRow({
      configuredModel: 'k', originalModel: 'k', configuredProvider: 'kimi', originalProvider: 'kimi',
    })] });
    const read = vi.spyOn(fs.promises, 'readFile');
    onTestFinished(() => { read.mockRestore(); });
    const effects = [vi.mocked(fs.readFileSync), vi.mocked(fs.readFile), read,
      vi.mocked(childProcess.spawn), vi.mocked(childProcess.spawnSync)];
    effects.forEach(effect => effect.mockClear());
    const moved = reduce(state, 'right').state;
    expect(effects.map(effect => effect.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
    expect(moved.picker).toBe(picker);
    expect(moved.rows[0].configuredEffort).toBe('inherit');
    expect(picker.efforts.get('k2')).toEqual(['default', 'low', 'high', 'inherit']);
  });

  it('moves focus to Model when Provider is active on entry to the worker row', () => {
    const state = makeState({ cursor: 0, activeField: 'provider', rows: [makeRow(), makeRow({ worker: true })] });
    expect(reduce(state, 'down').state.activeField).toBe('model');
  });
});

describe('isDirtyModel / isDirtyEffort / unsavedCount', () => {
  it('not dirty when current equals original', () => {
    const row = makeRow({ configuredModel: 'default', originalModel: 'default' });
    expect(isDirtyModel(row)).toBe(false);
  });

  it('dirty when current differs from original', () => {
    const row = makeRow({ configuredModel: 'opus', originalModel: 'default' });
    expect(isDirtyModel(row)).toBe(true);
  });

  it('not dirty after touch-then-revert (driven via reduce)', () => {
    // Drive reduce: advance to 'haiku', then retreat to 'default'.
    // isDirtyModel is false again because current === original.
    const state = makeState({ activeField: 'model', cursor: 1 });
    const { state: s1 } = reduce(state, 'right'); // default → haiku
    expect(isDirtyModel(s1.rows[1])).toBe(true);
    const { state: s2 } = reduce(s1, 'left');  // haiku → default
    expect(isDirtyModel(s2.rows[1])).toBe(false);
  });

  it('isDirtyEffort tracks effort field independently', () => {
    const row = makeRow({ configuredEffort: 'high', originalEffort: 'default' });
    expect(isDirtyEffort(row)).toBe(true);
  });

  it('unsavedCount counts rows with any dirty field', () => {
    const rows = [
      makeRow({ configuredModel: 'opus', originalModel: 'default' }),  // dirty model
      makeRow({ configuredEffort: 'high', originalEffort: 'default' }), // dirty effort
      makeRow(),  // clean
    ];
    expect(unsavedCount(rows)).toBe(2);
  });

  it('unsavedCount counts row only once when both fields are dirty', () => {
    const rows = [
      makeRow({ configuredModel: 'opus', originalModel: 'default', configuredEffort: 'high', originalEffort: 'default' }),
    ];
    expect(unsavedCount(rows)).toBe(1);
  });

  it('unsavedCount is 0 when no dirty rows', () => {
    const rows = [makeRow(), makeRow({ name: 'other' })];
    expect(unsavedCount(rows)).toBe(0);
  });

  it('not dirty when configuredModel equals dormantModel — cycling to saved GPT value is not a change', () => {
    // Dormant row: savedModel was 'gpt-5.5', proxy is off → configuredModel starts
    // at 'default'. User cycles to 'gpt-5.5' — that equals dormantModel so the
    // persisted mapping entry is unchanged; dirty must be suppressed.
    const row = makeRow({
      configuredModel: 'gpt-5.5',
      originalModel: 'default',
      dormantModel: 'gpt-5.5',
    });
    expect(isDirtyModel(row)).toBe(false);
  });

  it('dirty when configuredModel differs from both originalModel and dormantModel', () => {
    // User cycled from 'default' (originalModel) past 'gpt-5.5' (dormantModel) to
    // something else — that IS a genuine change.
    const row = makeRow({
      configuredModel: 'sonnet',
      originalModel: 'default',
      dormantModel: 'gpt-5.5',
    });
    expect(isDirtyModel(row)).toBe(true);
  });

  it('dirty when dormantModel is null and configuredModel differs from originalModel', () => {
    // Non-dormant row: no dormantModel suppression applies.
    const row = makeRow({ configuredModel: 'opus', originalModel: 'default', dormantModel: null });
    expect(isDirtyModel(row)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Cursor clamping
// ---------------------------------------------------------------------------

describe('cursor clamping', () => {
  it('clamps cursor at top — up from first row stays at 0', () => {
    const state = makeState({ cursor: 0 });
    const { state: next, intent } = reduce(state, 'up');
    expect(next.cursor).toBe(0);
    expect(intent).toBe('none');
  });

  it('clamps cursor at bottom — down from last row stays at last', () => {
    const state = makeState({ cursor: 2 });
    const { state: next, intent } = reduce(state, 'down');
    expect(next.cursor).toBe(2);
    expect(intent).toBe('none');
  });

  it('moves cursor up by 1', () => {
    const state = makeState({ cursor: 2 });
    const { state: next } = reduce(state, 'up');
    expect(next.cursor).toBe(1);
  });

  it('moves cursor down by 1', () => {
    const state = makeState({ cursor: 0 });
    const { state: next } = reduce(state, 'down');
    expect(next.cursor).toBe(1);
  });

  it('k moves cursor up (vim binding)', () => {
    const state = makeState({ cursor: 1 });
    const { state: next } = reduce(state, 'k');
    expect(next.cursor).toBe(0);
  });

  it('j moves cursor down (vim binding)', () => {
    const state = makeState({ cursor: 0 });
    const { state: next } = reduce(state, 'j');
    expect(next.cursor).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Tab toggling
// ---------------------------------------------------------------------------

describe('tab toggling', () => {
  it('toggles from model to effort', () => {
    const state = makeState({ activeField: 'model' });
    const { state: next, intent } = reduce(state, 'tab');
    expect(next.activeField).toBe('effort');
    expect(intent).toBe('none');
  });

  it('tabs from provider to model', () => {
    expect(reduce(makeState({ activeField: 'provider' }), 'tab').state.activeField).toBe('model');
  });
});

// ---------------------------------------------------------------------------
// Model cycle
// ---------------------------------------------------------------------------

describe('model cycle', () => {
  it('cycles model forward through claude aliases (proxy on)', () => {
    const state = makeState({ proxyEnabled: true });
    // Start: default → haiku → sonnet → ...
    let s = state;
    const { state: s1 } = reduce(s, 'right');
    expect(s1.rows[1].configuredModel).toBe('haiku');
    const { state: s2 } = reduce(s1, 'right');
    expect(s2.rows[1].configuredModel).toBe('sonnet');
  });

  it('cycles model forward through all values and wraps back to default (proxy on)', () => {
    const state = makeState({ proxyEnabled: true });
    const allModels = ['default', 'haiku', 'sonnet', 'opus', 'fable'];
    let s = state;
    for (let i = 0; i < allModels.length; i++) {
      expect(s.rows[1].configuredModel).toBe(allModels[i]);
      const { state: next } = reduce(s, 'right');
      s = next;
    }
    expect(s.rows[1].configuredModel).toBe('default');
  });

  it('cycles model backward (left arrow) — default → last in cycle', () => {
    const state = makeState({ proxyEnabled: true });
    const { state: next } = reduce(state, 'left');
    const lastModel = 'fable';
    expect(next.rows[1].configuredModel).toBe(lastModel);
  });

  it('proxy off — model cycle excludes external models', () => {
    const state = makeState({ proxyEnabled: false });
    let s = state;
    const allExpected = ['default', ...CLAUDE_MODEL_ALIASES];
    for (let i = 0; i < allExpected.length; i++) {
      expect(s.rows[1].configuredModel).toBe(allExpected[i]);
      const { state: next } = reduce(s, 'right');
      s = next;
    }
    expect(s.rows[1].configuredModel).toBe('default');
  });

  it('proxy off — dormant row cycles from default, not from external model value', () => {
    // Dormant: savedModel was gpt-5.5 but proxy is off → displayed as 'default'
    const dormantRow = makeRow({
      configuredModel: 'default',
      originalModel: 'default',
      dormantModel: 'gpt-5.5',
    });
    const state = makeState({ proxyEnabled: false, rows: [dormantRow] });
    const adjustedState = { ...state, cursor: 0 };
    const { state: next } = reduce(adjustedState, 'right');
    // Should cycle to 'haiku' (next after 'default' in proxy-off cycle)
    expect(next.rows[0].configuredModel).toBe('haiku');
    // dormantModel still preserved in the row
    expect(next.rows[0].dormantModel).toBe('gpt-5.5');
  });

  it('space cycles model forward (same as right)', () => {
    const state = makeState({ activeField: 'model' });
    const { state: s1 } = reduce(state, 'space');
    const { state: s2 } = reduce(state, 'right');
    expect(s1.rows[1].configuredModel).toBe(s2.rows[1].configuredModel);
  });
});

// ---------------------------------------------------------------------------
// Effort cycle
// ---------------------------------------------------------------------------

describe('effort cycle', () => {
  it('cycles effort forward: default → low → medium → high → xhigh → max → inherit → default', () => {
    const state = makeState({ activeField: 'effort' });
    const allStops = ['default', ...EFFORT_LEVELS, 'inherit'];
    let s = state;
    for (let i = 0; i < allStops.length; i++) {
      expect(s.rows[1].configuredEffort).toBe(allStops[i]);
      const { state: next } = reduce(s, 'right');
      s = next;
    }
    expect(s.rows[1].configuredEffort).toBe('default');
  });

  it('cycles effort backward (left arrow): default wraps to inherit', () => {
    const state = makeState({ activeField: 'effort' });
    const { state: next } = reduce(state, 'left');
    expect(next.rows[1].configuredEffort).toBe('inherit');
  });

  it('the levels keep their forward order: max steps to inherit, inherit steps to default', () => {
    const atMax = makeState({
      activeField: 'effort',
      rows: [makeRow({ configuredEffort: 'max', originalEffort: 'max' })],
      cursor: 0,
    });
    const { state: atInherit } = reduce(atMax, 'right');
    expect(atInherit.rows[0].configuredEffort).toBe('inherit');
    const { state: wrapped } = reduce(atInherit, 'right');
    expect(wrapped.rows[0].configuredEffort).toBe('default');
  });

  it('effort cycle is independent of proxy state', () => {
    const state1 = makeState({ activeField: 'effort', proxyEnabled: true });
    const state2 = makeState({ activeField: 'effort', proxyEnabled: false });
    const { state: next1 } = reduce(state1, 'right');
    const { state: next2 } = reduce(state2, 'right');
    expect(next1.rows[1].configuredEffort).toBe(next2.rows[1].configuredEffort);
  });
});

// ---------------------------------------------------------------------------
// d — reset to default
// ---------------------------------------------------------------------------

describe('d — reset to default', () => {
  it('clears a dormant selection only when the user requests default', () => {
    const row = buildRow({ name: 'code', shippedDefault: 'sonnet', savedModel: 'cursor:opus', savedProvider: 'cursor',
      proxyEnabled: false, installed: true, inRegistry: true });
    const state = makeState({ rows: [row], cursor: 0, activeField: 'provider', proxyEnabled: false });
    expect(persistedModelFor(row)).toBe('cursor:opus');
    expect(persistedModelFor(reduce(state, 'd').state.rows[0])).toBe('default');
  });

  it('resets model to default when activeField is model', () => {
    const state = makeState({
      activeField: 'model',
      rows: [
        makeRow({ name: 'debug', shippedDefault: 'opus' }),
        makeRow({ name: 'code', shippedDefault: 'sonnet', configuredModel: 'opus', originalModel: 'default' }),
        makeRow({ name: 'design', shippedDefault: 'opus' }),
      ],
    });
    const { state: next } = reduce(state, 'd');
    expect(next.rows[1].configuredModel).toBe('default');
  });

  it('resets effort to default when activeField is effort', () => {
    const state = makeState({
      activeField: 'effort',
      rows: [
        makeRow({ name: 'debug', shippedDefault: 'opus' }),
        makeRow({ name: 'code', shippedDefault: 'sonnet', configuredEffort: 'high', originalEffort: 'default' }),
        makeRow({ name: 'design', shippedDefault: 'opus' }),
      ],
    });
    const { state: next } = reduce(state, 'd');
    expect(next.rows[1].configuredEffort).toBe('default');
  });

  it('resetting to default → not dirty (current == original for initially-default field)', () => {
    const state = makeState({ activeField: 'model' });
    const { state: s1 } = reduce(state, 'right'); // configuredModel = 'haiku'
    expect(isDirtyModel(s1.rows[1])).toBe(true);
    const { state: s2 } = reduce(s1, 'd');
    expect(s2.rows[1].configuredModel).toBe('default');
    expect(isDirtyModel(s2.rows[1])).toBe(false);
  });

  it('d only affects the cursor row', () => {
    const state = makeState({
      activeField: 'model',
      rows: [
        makeRow({ name: 'debug', shippedDefault: 'opus', configuredModel: 'opus', originalModel: 'default' }),
        makeRow({ name: 'code', shippedDefault: 'sonnet', configuredModel: 'haiku', originalModel: 'default' }),
        makeRow({ name: 'design', shippedDefault: 'opus', configuredModel: 'fable', originalModel: 'default' }),
      ],
      cursor: 1,
    });
    const { state: next } = reduce(state, 'd');
    expect(next.rows[0].configuredModel).toBe('opus'); // unchanged
    expect(next.rows[1].configuredModel).toBe('default'); // reset
    expect(next.rows[2].configuredModel).toBe('fable'); // unchanged
  });
});

// ---------------------------------------------------------------------------
// Intent: save / cancel
// ---------------------------------------------------------------------------

describe('intents', () => {
  it('enter → save intent', () => {
    const state = makeState();
    const { intent } = reduce(state, 'enter');
    expect(intent).toBe('save');
  });

  it('escape → cancel intent', () => {
    const state = makeState();
    const { intent } = reduce(state, 'escape');
    expect(intent).toBe('cancel');
  });

  it('q → cancel intent', () => {
    const state = makeState();
    const { intent } = reduce(state, 'q');
    expect(intent).toBe('cancel');
  });

  it('ctrl-c → cancel intent', () => {
    const state = makeState();
    const { intent } = reduce(state, 'ctrl-c');
    expect(intent).toBe('cancel');
  });

  it('unknown key → none intent, state unchanged', () => {
    const state = makeState();
    const { state: next, intent } = reduce(state, 'x');
    expect(intent).toBe('none');
    expect(next).toBe(state); // same reference for no-op
  });

  it('enter does not modify state', () => {
    const state = makeState();
    const { state: next } = reduce(state, 'enter');
    expect(next).toBe(state);
  });

  it('cancel does not modify state', () => {
    const state = makeState();
    const { state: next } = reduce(state, 'escape');
    expect(next).toBe(state);
  });
});

// ---------------------------------------------------------------------------
// Viewport scrolling
// ---------------------------------------------------------------------------

describe('viewport scrolling', () => {
  it('viewport follows cursor downward', () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      makeRow({ name: `agent-${i}` })
    );
    const state = makeState({ rows, cursor: 0, viewportOffset: 0, viewportHeight: 3 });
    // Move cursor to row 2 (last in viewport)
    let s = state;
    s = reduce(s, 'down').state;
    s = reduce(s, 'down').state;
    expect(s.cursor).toBe(2);
    expect(s.viewportOffset).toBe(0); // still in view
    // Move one more — cursor at 3, outside viewport of size 3
    s = reduce(s, 'down').state;
    expect(s.cursor).toBe(3);
    expect(s.viewportOffset).toBe(1); // scrolled down
  });

  it('viewport follows cursor upward', () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      makeRow({ name: `agent-${i}` })
    );
    const state = makeState({ rows, cursor: 5, viewportOffset: 5, viewportHeight: 3 });
    const { state: next } = reduce(state, 'up');
    expect(next.cursor).toBe(4);
    expect(next.viewportOffset).toBe(4); // scrolled up to keep cursor visible
  });

  it('viewport stays put when cursor is within view', () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      makeRow({ name: `agent-${i}` })
    );
    const state = makeState({ rows, cursor: 1, viewportOffset: 0, viewportHeight: 5 });
    const { state: next } = reduce(state, 'up');
    expect(next.cursor).toBe(0);
    expect(next.viewportOffset).toBe(0); // no scroll needed
  });
});

// ---------------------------------------------------------------------------
// T6: rowState — single source of truth for TUI row state (Fix 2)
// ---------------------------------------------------------------------------

describe('T6: rowState', () => {
  it.each(['signed-out', 'stored-off'] as const)('shows a saved model as inactive for a %s provider', cause => {
    const now = Date.now();
    const view = buildProviderView(true, cause === 'stored-off' ? { kind: 'valid', map: { cursor: 'off' } } : { kind: 'absent' },
      new Set(['cursor']), { kind: 'reader', snapshot: { kind: 'valid', value: {
        schema: 1, checkStatus: 'ok', resultAt: now, pendingSince: null,
        providers: [{ id: 'cursor', state: cause === 'signed-out' ? 'signed_out' : 'signed_in', expiresAt: null, renewable: false, active: true }],
      } } }, now);
    const row = makeRow({ configuredModel: 'cursor:composer' });
    const providerUsable = (model: string) => {
      const id = providerOfName(PROVIDER_CATALOG, model);
      return id === null || view.usable.has(id);
    };
    expect(rowState(row, { proxyEnabled: true, providerUsable })).toBe('saved-inactive');
  });
  it('active row — no dormancy, proxy on', () => {
    const row = makeRow({ configuredModel: 'sol', dormantModel: null });
    expect(rowState(row, { proxyEnabled: true })).toBe('active');
  });

  it('active row — default model, proxy off', () => {
    // 'default' is not an external model name → not dormant regardless of proxy
    const row = makeRow({ configuredModel: 'default', dormantModel: null });
    expect(rowState(row, { proxyEnabled: false })).toBe('active');
  });

  it('saved-inactive row — dormantModel set, proxy off', () => {
    // When proxy is off and a GPT model is saved, configuredModel = 'default'
    // but dormantModel = 'gpt-5.5'. rowState must detect saved-inactive.
    const row = makeRow({ configuredModel: 'default', dormantModel: 'gpt-5.5' });
    expect(rowState(row, { proxyEnabled: false })).toBe('saved-inactive');
  });

  it('saved-inactive row — dormantModel with alias, proxy off', () => {
    const row = makeRow({ configuredModel: 'default', dormantModel: 'sol' });
    expect(rowState(row, { proxyEnabled: false })).toBe('saved-inactive');
  });

  it('saved-inactive on the KEYPRESS — in-session GPT selection, proxy off, nothing saved yet', () => {
    // The headline behaviour of Fix 2: the user cycles onto a GPT model while the
    // proxy is off. Nothing has been saved, so dormantModel is still null and
    // originalModel is still 'default' — only configuredModel carries the choice.
    // The marker must appear immediately, not after save.
    //
    // This fixture makes configuredModel and originalModel DIFFER and disagree on
    // the answer, so it distinguishes the two: keying on originalModel ('default')
    // would return 'active' and the test would go RED.
    const row = makeRow({
      configuredModel: 'sol',
      originalModel: 'default',
      dormantModel: null,
    });
    expect(rowState(row, { proxyEnabled: false })).toBe('saved-inactive');
  });

  it('marker CLEARS on the keypress — dormant row cycled onto a live Claude model', () => {
    // A dormant row (saved 'gpt-5.5', proxy off) that the user cycles onto 'opus'.
    // The row is now dirty, so mergeTuiRowsIntoMapping will persist 'opus' — a live
    // Claude model — and the STATE column must say so. Keying on dormantModel
    // unconditionally pins the marker to the pre-edit value and reports
    // 'saved-inactive' for a selection that is not dormant at all.
    const row = makeRow({
      configuredModel: 'opus',
      originalModel: 'default',
      dormantModel: 'gpt-5.5',
    });
    expect(isDirtyModel(row)).toBe(true);
    expect(rowState(row, { proxyEnabled: false })).toBe('active');
  });

  it('dormant row cycled onto a DIFFERENT GPT model stays saved-inactive', () => {
    // Same dirty path as above, but the new selection is itself external — the
    // marker must stay on. Guards against "clear the marker whenever dirty".
    const row = makeRow({
      configuredModel: 'sol',
      originalModel: 'default',
      dormantModel: 'gpt-5.5',
    });
    expect(isDirtyModel(row)).toBe(true);
    expect(rowState(row, { proxyEnabled: false })).toBe('saved-inactive');
  });

  it('dormant row cycled BACK onto its own saved value stays saved-inactive', () => {
    // configuredModel === dormantModel → isDirtyModel is suppressed (nothing is
    // written), so the untouched branch applies and the marker stays on.
    const row = makeRow({
      configuredModel: 'gpt-5.5',
      originalModel: 'default',
      dormantModel: 'gpt-5.5',
    });
    expect(isDirtyModel(row)).toBe(false);
    expect(rowState(row, { proxyEnabled: false })).toBe('saved-inactive');
  });

  it('a worker row is "worker" whatever the proxy state, install flags and model', () => {
    const row = makeRow({ name: 'memory', worker: true, installed: false, inRegistry: false, configuredModel: 'sonnet' });
    expect(rowState(row, { proxyEnabled: false })).toBe('worker');
    expect(rowState(row, { proxyEnabled: true })).toBe('worker');
  });
});

// ---------------------------------------------------------------------------
// D-SHIPPED-EFFORT: the effort cycle gains the inherit sentinel
// ---------------------------------------------------------------------------

describe('EFFORT_CYCLE', () => {
  it('is default, the levels in order, then inherit', () => {
    expect(EFFORT_CYCLE).toEqual(['default', ...EFFORT_LEVELS, 'inherit']);
  });

  it('contains inherit, and cycleNext steps past it instead of falling back to the first entry for a miss', () => {
    const at = EFFORT_CYCLE.indexOf('inherit');
    expect(at, 'inherit is missing from the cycle').toBeGreaterThanOrEqual(0);
    expect(cycleNext(EFFORT_CYCLE, 'inherit')).toBe(EFFORT_CYCLE[(at + 1) % EFFORT_CYCLE.length]);
    // The wrap is a real step: the entry after inherit is default, and a value
    // that is NOT in the cycle takes the same first-entry fallback, which is
    // why the membership assertion above is the one that proves the sentinel.
    expect(cycleNext(EFFORT_CYCLE, 'not-in-the-cycle')).toBe(EFFORT_CYCLE[0]);
  });

  it('keeps the existing forward order for every level', () => {
    expect(cycleNext(EFFORT_CYCLE, 'default')).toBe('low');
    expect(cycleNext(EFFORT_CYCLE, 'low')).toBe('medium');
    expect(cycleNext(EFFORT_CYCLE, 'max')).toBe('inherit');
  });

  it('cyclePrev from default lands on inherit', () => {
    expect(cyclePrev(EFFORT_CYCLE, 'default')).toBe('inherit');
  });
});

// ---------------------------------------------------------------------------
// D-WORKER-AGENTS: the memory worker row
// ---------------------------------------------------------------------------

describe('buildRow — shipped effort and the worker row', () => {
  it('carries the shipped effort and a stored inherit', () => {
    const row = buildRow({
      name: 'code',
      shippedDefault: 'sonnet',
      shippedEffort: 'medium',
      savedEffort: 'inherit',
      proxyEnabled: false,
      installed: true,
      inRegistry: true,
    });
    expect(row.shippedEffort).toBe('medium');
    expect(row.configuredEffort).toBe('inherit');
    expect(row.originalEffort).toBe('inherit');
    expect(row.worker).toBe(false);
  });

  it('builds a worker row with the worker defaults', () => {
    const row = buildRow({
      name: 'memory',
      shippedDefault: 'haiku',
      shippedEffort: 'high',
      proxyEnabled: false,
      installed: false,
      inRegistry: false,
      worker: true,
    });
    expect(row.worker).toBe(true);
    expect(row.shippedDefault).toBe('haiku');
    expect(row.shippedEffort).toBe('high');
    expect(row.configuredModel).toBe('default');
    expect(row.configuredEffort).toBe('default');
  });

  it('a worker row is never dormant, and keeps a full claude- identifier as saved', () => {
    const row = buildRow({
      name: 'memory',
      shippedDefault: 'haiku',
      savedModel: 'claude-sonnet-4-6',
      proxyEnabled: false,
      installed: false,
      inRegistry: false,
      worker: true,
    });
    expect(row.dormantModel).toBeNull();
    expect(row.configuredModel).toBe('claude-sonnet-4-6');
  });
});

describe('reduce — a worker row cycles only what a worker accepts', () => {
  const workerRow = (overrides: Partial<AgentRow> = {}): AgentRow =>
    makeRow({ name: 'memory', worker: true, shippedDefault: 'claude-sonnet-5-5', shippedEffort: 'high', installed: false, inRegistry: false, ...overrides });

  it('the model cycle is default and the Claude aliases, even with an external catalog loaded', () => {
    let s = makeState({ rows: [workerRow()], cursor: 0, proxyEnabled: true });
    const seen: string[] = [s.rows[0].configuredModel];
    for (let i = 0; i < 12; i++) {
      s = reduce(s, 'right').state;
      seen.push(s.rows[0].configuredModel);
    }
    expect(new Set(seen)).toEqual(new Set(['default', ...CLAUDE_MODEL_ALIASES]));
  });

  it('tabs from effort to model without a provider stop on a worker row', () => {
    const state = makeState({ rows: [workerRow()], cursor: 0, activeField: 'effort' });

    expect(reduce(state, 'tab').state.activeField).toBe('model');
  });

  it('the effort cycle excludes inherit', () => {
    let s = makeState({ rows: [workerRow()], cursor: 0, activeField: 'effort' });
    const seen: string[] = [s.rows[0].configuredEffort];
    for (let i = 0; i < 10; i++) {
      s = reduce(s, 'right').state;
      seen.push(s.rows[0].configuredEffort);
    }
    expect(new Set(seen)).toEqual(new Set(['default', ...EFFORT_LEVELS]));
  });

  it('backward from default skips inherit: the last stop is max', () => {
    const s = makeState({ rows: [workerRow()], cursor: 0, activeField: 'effort' });
    expect(reduce(s, 'left').state.rows[0].configuredEffort).toBe('max');
  });

  it('an agent row still cycles inherit', () => {
    const s = makeState({ rows: [makeRow()], cursor: 0, activeField: 'effort' });
    expect(reduce(s, 'left').state.rows[0].configuredEffort).toBe('inherit');
  });
});

// ---------------------------------------------------------------------------
// Immutability
// ---------------------------------------------------------------------------

describe('immutability', () => {
  it('reduce returns a new state object (does not mutate)', () => {
    const state = makeState();
    const { state: next } = reduce(state, 'down');
    expect(next).not.toBe(state);
  });

  it('non-cursor rows are not mutated when cycling', () => {
    const state = makeState({ cursor: 1 });
    const originalRow0 = state.rows[0];
    const { state: next } = reduce(state, 'right');
    expect(next.rows[0]).toBe(originalRow0); // same reference
  });
});

it('tabs from effort to provider, then selects the first family of the next provider', () => {
  const state = makeState({ activeField: 'effort' });
  const focused = reduce(state, 'tab').state;
  expect(focused.activeField).toBe('provider');
  expect(isDirtyModel(focused.rows[focused.cursor])).toBe(false);
  expect(reduce(focused, 'right').state.rows[focused.cursor].configuredModel).toBe('sol');
});

describe('locked model field (D-LOCKED-MODEL-REASON)', () => {
  const claudeOnly = buildPickerAxes({ known: false }, new Set());
  const codexRow = makeRow({ configuredProvider: 'codex', originalProvider: 'codex', configuredModel: 'sol', originalModel: 'sol' });

  it('locks a saved third-party row only when its provider has no picker choices', () => {
    expect(lockedProviderFor(codexRow, claudeOnly)).toBe('codex');
    expect(lockedProviderFor(codexRow, buildPickerAxes(PROVIDER_CATALOG, CODEX_ONLY))).toBeUndefined();
    expect(lockedProviderFor(makeRow({ configuredModel: 'opus', originalModel: 'opus' }), claudeOnly)).toBeUndefined();
    expect(lockedProviderFor({ ...codexRow, worker: true }, claudeOnly)).toBeUndefined();
  });

  it('names an old relay only when the relay proved its version, and the sign-in state otherwise', () => {
    expect(lockedReason('codex', true)).toBe('Codex models are locked until the relay update.');
    expect(lockedReason('kimi', false, 'sign-in expired'))
      .toBe('Kimi models are locked: devflow offers no Kimi choices (sign-in expired).');
    expect(lockedReason('kimi', undefined)).toBe('Kimi models are locked: devflow offers no Kimi choices.');
  });

  it('names an unavailable provider instead of a relay update or sign-in', () => {
    expect(lockedReason('gemini', true, 'signed out')).toBe('Gemini is not available. Use the provider key to select another provider.');
  });

  it('marks a model key press on a locked row and clears the mark on the next key', () => {
    const state = makeState({ picker: claudeOnly, rows: [codexRow], cursor: 0, activeField: 'model' });
    for (const key of ['right', 'left', 'space'] as const) {
      const pressed = reduce(state, key).state;
      expect(pressed.lockedPress).toBe(true);
      expect(pressed.rows).toBe(state.rows);
      expect(reduce(pressed, 'tab').state.lockedPress).toBe(false);
      expect(reduce(pressed, 'x').state.lockedPress).toBe(false);
    }
  });

  it('keeps the provider key free on a locked row and does not mark it', () => {
    const state = makeState({ picker: claudeOnly, rows: [codexRow], cursor: 0, activeField: 'provider' });
    const moved = reduce(state, 'right').state;
    expect(moved.lockedPress).not.toBe(true);
    expect(moved.rows[0].configuredProvider).toBeUndefined();
  });

});

describe('locked model field matches a field that cannot cycle (D-LOCKED-MODEL-REASON)', () => {
  const claudeOnly = buildPickerAxes({ known: false }, new Set());
  const codexPicker = buildPickerAxes(modelCatalog([modelRow('codex', 'sol'), modelRow('codex', 'terra')]), CODEX_ONLY);
  const codexRow = makeRow({ configuredProvider: 'codex', originalProvider: 'codex', configuredModel: 'sol', originalModel: 'sol' });
  const pressModel = (row: AgentRow, picker: typeof claudeOnly) =>
    reduce(makeState({ picker, rows: [row], cursor: 0, activeField: 'model' }), 'right').state;

  it('locks a saved row on a provider with no choices, and a row moved back to it', () => {
    const moved = reduce(makeState({ picker: claudeOnly, rows: [codexRow], cursor: 0, activeField: 'provider' }), 'right').state;
    const back = reduce(moved, 'right').state.rows[0];
    const mismatch = makeRow({ savedPair: { kind: 'mismatch' }, configuredProvider: 'kimi', originalProvider: 'kimi' });
    for (const [row, picker] of [[codexRow, claudeOnly], [back, claudeOnly], [mismatch, codexPicker]] as const) {
      expect(lockedProviderFor(row, picker)).toBeDefined();
      const after = pressModel(row, picker);
      expect(after.lockedPress).toBe(true);
      expect(after.rows[0]).toBe(row);
    }
  });

  it('leaves a dormant row, a moved row and an offered provider free to cycle', () => {
    const dormant = buildRow({ name: 'code', shippedDefault: 'sonnet', savedModel: 'sol', savedProvider: 'codex',
      proxyEnabled: false, installed: true, inRegistry: true });
    const moved = reduce(makeState({ picker: claudeOnly, rows: [codexRow], cursor: 0, activeField: 'provider' }), 'right').state.rows[0];
    for (const [row, picker] of [[dormant, claudeOnly], [moved, claudeOnly], [codexRow, codexPicker]] as const) {
      expect(lockedProviderFor(row, picker)).toBeUndefined();
      const after = pressModel(row, picker);
      expect(after.lockedPress).not.toBe(true);
      expect(after.rows[0].configuredModel).not.toBe(row.configuredModel);
    }
  });
});
