import { describe, expect, it } from 'vitest';
import { buildRoutingTable, MODEL_REGISTRY, resolveModel } from 'subswitch/dist/models.js';
import { decideRoute } from 'subswitch/dist/router.js';
import { loadConfig } from 'subswitch/dist/config.js';
import { buildPickerCatalog } from 'subswitch/dist/models-catalog.js';
import { buildPickerAxes } from '../src/cli/agents-view/state.js';
import { isValidAgentModelName } from '../src/core/agent-frontmatter.js';
import { buildModelChoices } from '../src/core/model-choices.js';
import { parseModelsJson } from '../src/core/model-discovery.js';

const { table } = buildRoutingTable(MODEL_REGISTRY, { codex: {}, kimi: {}, gemini: {}, cursor: {}, together: {} }, { cursorFamilies: true });

describe('pinned relay model routing', () => {
  it('routes every selectable catalog line to its declared provider', () => {
    const config = loadConfig({ env: {}, readFile: () => '{}' });
    if (!config.ok) throw new Error('Cannot load the relay fixture.');
    const parsed = parseModelsJson(JSON.stringify(buildPickerCatalog(config.value.config)));
    if (!parsed.ok) throw new Error(parsed.error);
    const catalog = { known: true, source: 'live', ...parsed.value } as const;
    const choices = buildModelChoices(catalog);
    expect(choices).toContainEqual(expect.objectContaining({
      provider: 'codex', name: 'astra', modelLine: 'astra', targetId: 'gpt-6.3-astra', kind: 'family',
    }));
    expect(buildPickerAxes(catalog, new Set(['codex'])).models.get('codex')).toContain('astra');
    expect(choices.filter(({ provider }) => provider === 'cursor').map(({ modelLine }) => modelLine))
      .toEqual(['composer', 'grok']);
    expect(choices).toHaveLength(11);
    for (const { provider, modelLine } of choices) {
      expect(decideRoute('POST', '/v1/messages', resolveModel(table, modelLine)))
        .toMatchObject({ kind: 'provider', provider });
    }
  });

  it.each([
    ['sol', 'codex'],
    ['codex:sol', 'codex'],
    ['kimi-for-coding', 'kimi'],
    ['kimi:kimi-for-coding', 'kimi'],
    ['carbon', 'gemini'],
    ['gemini:carbon', 'gemini'],
    ['grok', 'cursor'],
    ['cursor:opus', 'cursor'],
  ])('accepts %s without a rewrite and lets the relay select %s', (line, provider) => {
    const route = decideRoute('POST', '/v1/messages', resolveModel(table, line));
    expect(route).toMatchObject({ kind: 'provider', provider, endpoint: 'messages' });
    expect(isValidAgentModelName(line)).toBe(true);
  });

  it('leaves bare opus to Anthropic', () => {
    const route = decideRoute('POST', '/v1/messages', resolveModel(table, 'opus'));
    expect(route).toEqual({ kind: 'anthropic' });
    expect(isValidAgentModelName('opus')).toBe(true);
  });
});
