import { describe, expect, it } from 'vitest';
import { buildModelChoices } from '../src/core/model-choices.js';
import { modelCatalog, modelRow } from './fixtures/model-catalog.js';

const routedDevin = (family: string, resolvedId: string) => modelRow('devin', family, {
  bareName: null, modelLine: `devin:${family}`, resolvedId, verified: false,
});

describe('buildModelChoices', () => {
  it.each(['picker', 'routable'] as const)('excludes Gemini from %s choices in an old catalog', scope => {
    const catalog = modelCatalog([modelRow('gemini', 'carbon')]);
    expect(catalog.rows).toHaveLength(1);
    expect(buildModelChoices(catalog, scope)).toEqual([]);
  });

  it('keeps provider table order and relay order within each provider', () => {
    const catalog = modelCatalog([
      routedDevin('astra', 'gpt-astra'), modelRow('kimi', 'neon', { resolvedId: 'kimi-neon' }),
      modelRow('codex', 'sol'), modelRow('codex', 'astra', { resolvedId: 'gpt-astra' }),
      routedDevin('neon', 'kimi-neon'), modelRow('kimi', 'carbon', { resolvedId: 'kimi-carbon' }),
      routedDevin('carbon', 'kimi-carbon'),
    ]);
    expect(buildModelChoices(catalog).map(({ provider, name, modelLine }) => [provider, name, modelLine])).toEqual([
      ['codex', 'sol', 'sol'], ['codex', 'astra', 'astra'],
      ['kimi', 'neon', 'neon'], ['kimi', 'carbon', 'carbon'],
      ['devin', 'astra', 'devin:astra'], ['devin', 'neon', 'devin:neon'], ['devin', 'carbon', 'devin:carbon'],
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
      { provider: 'codex', name: 'v-next', modelLine: 'v-next', kind: 'family', efforts: [], targetId: 'gpt-next-version', routedName: 'codex:v-next' },
      { provider: 'kimi', name: 'solo', modelLine: 'solo', kind: 'model', efforts: ['low', 'high'], targetId: 'solo', routedName: 'kimi:solo' },
    ]);
  });

  it('has no external choices when the catalog is unknown', () => {
    expect(buildModelChoices({ known: false })).toEqual([]);
  });
});
