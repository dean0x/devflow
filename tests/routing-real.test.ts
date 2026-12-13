import { describe, expect, it } from 'vitest';
import { buildRoutingTable, MODEL_REGISTRY, resolveModel } from 'subswitch/dist/models.js';
import { decideRoute } from 'subswitch/dist/router.js';
import { isValidAgentModelName } from '../src/core/agent-frontmatter.js';

const { table } = buildRoutingTable(MODEL_REGISTRY, { codex: {}, kimi: {}, gemini: {}, cursor: {}, together: {} }, { cursorFamilies: true });

describe('pinned relay model routing', () => {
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
