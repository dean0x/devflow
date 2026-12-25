import { describe, expect, it } from 'vitest';
import { buildModelChoices } from '../src/core/model-choices.js';
import { modelCatalog, modelRow } from './fixtures/model-catalog.js';

const routedCursor = (family: string, resolvedId: string, billing: unknown) => modelRow('cursor', family, {
  bareName: null, modelLine: `cursor:${family}`, resolvedId, billing, verified: false,
});

describe('buildModelChoices', () => {
  it.each(['picker', 'routable'] as const)('excludes Gemini from %s choices in an old catalog', scope => {
    const catalog = modelCatalog([modelRow('gemini', 'carbon')]);
    expect(catalog.rows).toHaveLength(1);
    expect(buildModelChoices(catalog, scope)).toEqual([]);
  });

  it('keeps provider table order and relay order within each provider', () => {
    const catalog = modelCatalog([
      routedCursor('astra', 'gpt-astra', 'included'), modelRow('kimi', 'neon', { resolvedId: 'kimi-neon' }),
      modelRow('codex', 'sol'), modelRow('codex', 'astra', { resolvedId: 'gpt-astra' }),
      routedCursor('neon', 'kimi-neon', 'included-quota'), modelRow('kimi', 'carbon', { resolvedId: 'kimi-carbon' }),
      routedCursor('carbon', 'kimi-carbon', 'paid-only'),
    ]);
    expect(buildModelChoices(catalog).map(({ provider, name, modelLine }) => [provider, name, modelLine])).toEqual([
      ['codex', 'sol', 'sol'], ['codex', 'astra', 'astra'],
      ['kimi', 'neon', 'neon'], ['kimi', 'carbon', 'carbon'],
      ['cursor', 'astra', 'cursor:astra'], ['cursor', 'neon', 'cursor:neon'], ['cursor', 'carbon', 'cursor:carbon'],
    ]);
  });

  it('keeps all billed choices and treats missing billing as paid-only', () => {
    const catalog = modelCatalog([
      modelRow('codex', 'sol', { billing: 'paid-only' }), modelRow('kimi', 'k3', { billing: undefined }),
      modelRow('kimi', 'carbon', { billing: 'included' }), routedCursor('opus', 'claude-opus-test', 'included'),
      routedCursor('sonnet', 'claude-sonnet-test', 'included-quota'),
      routedCursor('haiku', 'claude-haiku-test', 'paid-only'), routedCursor('fable', 'claude-fable-test', undefined),
      modelRow('cursor', 'composer', { billing: 'unknown' }), modelRow('cursor', 'grok', { billing: 'subscription' }),
    ]);
    expect(buildModelChoices(catalog).map(({ name, modelLine, billing }) => [name, modelLine, billing])).toEqual([
      ['sol', 'sol', 'subscription'], ['k3', 'k3', 'subscription'], ['carbon', 'carbon', 'subscription'],
      ['opus', 'cursor:opus', 'included'], ['sonnet', 'cursor:sonnet', 'included-quota'],
      ['haiku', 'cursor:haiku', 'paid-only'], ['fable', 'cursor:fable', 'paid-only'],
      ['composer', 'composer', 'paid-only'], ['grok', 'grok', 'subscription'],
    ]);
  });

  it('yields an ID only for a selectable null-family row', () => {
    const catalog = modelCatalog([
      modelRow('kimi', 'solo', { family: null, efforts: ['low', 'high', 'bogus'] }),
      modelRow('kimi', 'k3', { family: null, picker: false }), modelRow('kimi', 'old', { retired: true }),
      modelRow('kimi', 'unroutable', { routable: false }), modelRow('together', 'not-admitted'),
      modelRow('codex', 'v-next', { resolvedId: 'gpt-next-version', aliases: [{ name: 'my-custom-name' }] }),
    ]);
    expect(buildModelChoices(catalog)).toEqual([
      { provider: 'codex', name: 'v-next', modelLine: 'v-next', kind: 'family', efforts: [], billing: 'subscription', targetId: 'gpt-next-version', routedName: 'codex:v-next' },
      { provider: 'kimi', name: 'solo', modelLine: 'solo', kind: 'model', efforts: ['low', 'high'], billing: 'subscription', targetId: 'solo', routedName: 'kimi:solo' },
    ]);
  });

  it('has no external choices when the catalog is unknown', () => {
    expect(buildModelChoices({ known: false })).toEqual([]);
  });
});
