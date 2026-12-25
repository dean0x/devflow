import { modelCatalog, modelRow } from './fixtures/model-catalog.js';
import { describe, expect, it } from 'vitest';
import { MODEL_NAME_RE } from '../src/core/agent-frontmatter.js';
import {
  countFallbackRuleSlots, deriveFallbackRules, describeRoutingRules, displayRuleSource, FALLBACK_SOURCE_RE, gateNamedSources,
  parseFallbackList, parseLiveRedirectSources, parseTriggers,
  removeRulesForProvider, RESERVED_SOURCE_RE, validateFallbackPrimary, validateFallbackTargets,
  type DeriveFallbackRulesInput,
} from '../src/core/fallback-rules.js';
import type { ExternalModelCatalog } from '../src/core/model-discovery.js';

const primary = 'claude-sonnet-4-5';
const alternate = 'claude-opus-4-5';
const claudeCatalog = {
  known: true,
  ids: new Set([primary, alternate]),
  aliasToId: new Map([['sonnet', primary], ['opus', alternate]]),
} as const;

function catalog(...extra: unknown[]): ExternalModelCatalog {
  return modelCatalog([
    modelRow('codex', 'sol', { resolvedId: 'gpt-test' }),
    modelRow('codex', 'gpt-test', { family: null, picker: false }),
    modelRow('kimi', 'k-test', { resolvedId: 'kimi-test' }),
    modelRow('cursor', 'composer'), modelRow('gemini', 'gemini-test'), modelRow('together', 'together-test'), ...extra,
  ]);
}

function inputs(changes: Partial<DeriveFallbackRulesInput> = {}): DeriveFallbackRulesInput {
  return {
    agentNames: ['code'], mapping: { code: { fallback: ['sol'] } }, shippedDefaults: { code: { model: 'sonnet' } },
    externalCatalog: catalog(), claudeCatalog, proposedBlocks: new Set(['kimi']), authorized: new Set(['codex', 'kimi']),
    providerModes: { codex: 'auto', kimi: 'on' }, installedSources: new Set(), ...changes,
  };
}

const rule = { primary: 'anthropic', claudeModel: primary, fallbacks: [{ target: 'codex:sol' }] } as const;
const source = 'devflow-sonnet-4-5-8893995c';
const userRules = Object.fromEntries(Array.from({ length: 15 }, (_, index) => [`user-${index}`, {}]));

const clearedInput = inputs({ mapping: {}, existingRedirects: { [source]: rule } });

describe('fallback input', () => {
  it('keeps target order and normalizes trigger order', () => {
    expect(parseFallbackList('sol, k-test')).toEqual({ ok: true, value: ['sol', 'k-test'] });
    expect(parseTriggers('server_error,limit')).toEqual({ ok: true, value: ['limit', 'server_error'] });
  });

  it('keeps routed and bare names in the given order', () => {
    const names = parseFallbackList('kimi:k-test, sol');
    expect(names).toEqual({ ok: true, value: ['kimi:k-test', 'sol'] });
    expect(validateFallbackTargets(['kimi:k-test', 'sol'], catalog())).toEqual({
      ok: true, value: { targets: ['kimi:k-test', 'codex:sol'], warnings: [] },
    });
  });

  it('accepts three maximum-length routed names with separators', () => {
    const names = ['a', 'b', 'c'].map(char => `codex:${char.repeat(128)}`);
    expect(parseFallbackList(names.join(', '))).toEqual({ ok: true, value: names });
  });

  it.each(['', 'sol,', 'sol,k-test,gpt-test,other', 'sol,sol', 'kimi:two:parts', 'sol\nother'])('refuses the target list %j', raw => {
    expect(parseFallbackList(raw)).toMatchObject({ ok: false });
  });

  it.each(['', 'overload', 'limit,limit', 'limit,other', 'limit,overload,server_error,limit'])('refuses the trigger list %j', raw => {
    expect(parseTriggers(raw)).toMatchObject({ ok: false });
  });

  it.each(['composer', 'cursor:composer'])('names supported providers when %s cannot be a fallback', name => {
    expect(validateFallbackTargets([name], catalog())).toMatchObject({
      ok: false, error: expect.stringMatching(/cannot use .* as a fallback.*Codex, Kimi/),
    });
  });

  it.each([
    ['gemini-test', 'Fallback model gemini-test is not available.'],
    ['gemini:gemini-test', 'Gemini is not available.'],
    ['together-test', 'Fallback model together-test is not available.'],
  ])('refuses %s because its provider is unavailable', (name, error) => {
    expect(validateFallbackTargets([name], catalog())).toEqual({ ok: false, error });
  });

  it.each(['unknown', 'kimi:sol'])('refuses a target without a row for %s', name => {
    expect(validateFallbackTargets([name], catalog())).toEqual({ ok: false, error: `Fallback model ${name} is not available.` });
  });

  it.each(['gpt-test', 'codex:gpt-test', 'codex:sol'])('refuses %s if sol already names the same target', name => {
    expect(validateFallbackTargets(['sol', name], catalog())).toEqual({
      ok: false, error: 'Use each fallback model only once, also when it has an alias.',
    });
  });

  it('accepts a valid bare target with a cold catalog warning', () => {
    expect(validateFallbackTargets(['unknown'], { known: false })).toMatchObject({
      ok: true, value: { targets: null, warnings: [expect.any(String)] },
    });
  });

  it('uses the sign-in line for an unknown provider', () => {
    expect(validateFallbackTargets(['k-test'], catalog(), { providers: {
      kimi: { mode: 'auto', active: false, evidence: { kind: 'unknown' } },
    } })).toEqual({ ok: true, value: {
      targets: ['kimi:k-test'], warnings: ['Kimi: sign-in status unknown. Devflow shows Kimi models after a check confirms sign-in: kimi login.'],
    } });
  });

  it('resolves a warm alias and an exact Claude ID', () => {
    expect(validateFallbackPrimary('sonnet', claudeCatalog)).toEqual({ ok: true, value: { claudeModel: primary, warnings: [] } });
    expect(validateFallbackPrimary(alternate, claudeCatalog)).toEqual({ ok: true, value: { claudeModel: alternate, warnings: [] } });
  });

  it.each(['fable', 'claude-unknown'])('accepts %s with a cold Claude catalog warning only', model => {
    expect(validateFallbackPrimary(model, claudeCatalog)).toMatchObject({ ok: false });
    expect(validateFallbackPrimary(model, { known: false })).toMatchObject({
      ok: true, value: { claudeModel: null, warnings: [expect.any(String)] },
    });
  });

  it.each(['inherit', 'best', 'sol'])('does not accept %s as a Claude primary', model => {
    expect(validateFallbackPrimary(model, { known: false })).toMatchObject({ ok: false });
  });
});

describe('deriveFallbackRules', () => {
  it.each(['sonnet', 'custom'])('omits named rules for a rejected pair with model %s', model => {
    const base = inputs({ mapping: { code: { model: 'sonnet', fallback: ['sol'] } }, agentNames: ['code'] });
    const good = deriveFallbackRules(base);
    expect(good.agentSources.get('code')).toBe(source);
    const rejected = { ...base, mapping: { code: { model, provider: 'cursor', fallback: ['sol'] } },
      existingRedirects: { [source]: rule }, installedAgentSources: new Map([['code', source]]) };
    const result = deriveFallbackRules(rejected);
    expect(result.agentSources.size).toBe(0);
    expect(result.retainedAgentSources.size).toBe(0);
    expect(countFallbackRuleSlots({ ...rejected, existingRedirects: {} })).toBe(0);
  });
  const orderedInput = inputs({
    agentNames: ['plain', 'reverse', 'set'], mapping: {
      plain: { model: 'sonnet', fallback: ['gpt-test', 'k-test'] },
      reverse: { model: 'sonnet', fallback: ['k-test', 'gpt-test'] },
      set: { model: 'sonnet', fallback: ['gpt-test', 'k-test'], triggers: ['limit', 'overload'] },
    },
  });
  const longModel = `claude-${'a'.repeat(57)}`;
  const longInput = inputs({
    mapping: { code: { model: longModel, fallback: ['sol'] } }, claudeCatalog: { ...claudeCatalog, ids: new Set([longModel]) },
  });
  const userRulesInput = inputs({ existingRedirects: { other: {}, 'opus[1m]': {}, best: {} } });

  it('emits valid named sources and only primary rule fields across the derive fixtures', () => {
    for (const fixture of [inputs(), orderedInput, longInput, userRulesInput, clearedInput]) {
      const { rules, agentSources } = deriveFallbackRules(fixture);
      const activeSources = new Set(agentSources.values());
      for (const name of [...Object.keys(rules), ...activeSources]) {
        expect(name).not.toMatch(RESERVED_SOURCE_RE);
        expect(name).toMatch(FALLBACK_SOURCE_RE);
        expect(name.length).toBeLessThanOrEqual(64);
      }
      for (const [name, body] of Object.entries(rules)) {
        expect(body).not.toHaveProperty('target');
        expect(body).not.toHaveProperty('metered');
        if (body.enabled !== false || activeSources.has(name)) expect(body).not.toHaveProperty('enabled');
      }
    }
  });

  it('does not admit a new agent to a committed rule without fresh authority', () => {
    const result = deriveFallbackRules(inputs({
      agentNames: ['code', 'review'], mapping: { code: { fallback: ['sol'] }, review: { model: primary, fallback: ['sol'] } },
      existingRedirects: { [source]: rule }, authorized: new Set(), installedAgentSources: new Map([['code', source]]),
    }));
    expect(result.rules).toEqual({ [source]: rule });
    expect([...result.retainedAgentSources]).toEqual([['code', source]]);
    expect(result.agentSources.size).toBe(0);
  });

  it('does not grant a new primary or reactivate a retired source without target authority', () => {
    const retired = { ...rule, enabled: false };
    const result = deriveFallbackRules(inputs({
      agentNames: ['code', 'review'], mapping: { code: { fallback: ['sol'] }, review: { model: alternate, fallback: ['sol'] } },
      existingRedirects: { [source]: retired }, authorized: new Set(), installedAgentSources: new Map([['code', source]]),
    }));
    expect(result.rules).toEqual({ [source]: retired });
    expect([...result.dropped.keys()]).toEqual(['code', 'review']);
    expect(result.retainedAgentSources.size).toBe(0);
    expect(result.agentSources.size).toBe(0);
  });

  it('shares a rule for the same effective settings and uses only roster agents', () => {
    const result = deriveFallbackRules(inputs({
      agentNames: ['review', 'code'],
      mapping: { code: { fallback: ['sol'] }, review: { model: primary, fallback: ['sol'] }, orphan: { fallback: ['k-test'] } },
    }));
    expect(result.rules).toEqual({ [source]: rule });
    expect([...result.agentSources]).toEqual([['code', source], ['review', source]]);
  });

  it('preserves ordered targets and emits triggers only when stored', () => {
    const result = deriveFallbackRules(orderedInput);
    const get = (agent: string) => result.rules[result.agentSources.get(agent) ?? ''];
    expect(get('plain')).toEqual({ ...rule, fallbacks: [{ target: 'codex:gpt-test' }, { target: 'kimi:k-test' }] });
    expect(get('reverse')?.fallbacks).toEqual([{ target: 'kimi:k-test' }, { target: 'codex:gpt-test' }]);
    expect(get('set')?.triggers).toEqual(['limit', 'overload']);
    expect(Object.keys(result.rules)).toEqual(Object.keys(result.rules).sort());
  });

  it('keeps long names within the agent and relay name grammars', () => {
    const result = deriveFallbackRules(longInput);
    const name = result.agentSources.get('code') ?? '';
    expect(name).toMatch(/^devflow-a{47}-[a-f0-9]{8}$/);
    expect(name).toMatch(MODEL_NAME_RE);
  });

  it.each([
    { model: 'claude-unknown', fallback: ['sol'] }, { fallback: ['unknown'] }, { fallback: ['gemini-test'] },
    { fallback: ['cursor:composer'] }, { fallback: ['together-test'] }, { fallback: ['sol', 'gpt-test'] },
  ])('drops an invalid setting once: %j', setting => {
    const result = deriveFallbackRules(inputs({ mapping: { code: setting } }));
    expect(result.rules).toEqual({});
    expect([...result.dropped]).toEqual([['code', expect.any(String)]]);
    expect(result.agentSources.size).toBe(0);
  });

  it.each([
    { proposedBlocks: new Set<never>() }, { providerModes: { kimi: 'off' } },
    { providerModes: { kimi: 'unknown' } }, { providerModes: {} },
  ] satisfies Partial<DeriveFallbackRulesInput>[])('requires both a proposed Kimi block and a known eligible mode: %j', changes => {
    const result = deriveFallbackRules(inputs({ mapping: { code: { fallback: ['k-test'] } }, ...changes }));
    expect(result.rules).toEqual({});
    expect(result.dropped.get('code')).toEqual(expect.any(String));
  });

  it('waits for both catalogs before proposing a rule', () => {
    expect(deriveFallbackRules(inputs({ externalCatalog: { known: false } })).rules).toEqual({});
    expect(deriveFallbackRules(inputs({ claudeCatalog: { known: false } })).rules).toEqual({});
  });

  it.each([
    { externalCatalog: catalog(modelRow('codex', source, { family: null, picker: false })) },
    { externalCatalog: catalog(modelRow('codex', source, { resolvedId: 'other' })) },
    { providerAliases: new Set([source]) }, { codexIngressAliases: new Set([source]) }, { routes: new Set([source]) },
  ])('drops a source that collides with an existing route: %j', changes => {
    const result = deriveFallbackRules(inputs(changes));
    expect(result.rules).toEqual({});
    expect(result.dropped.get('code')).toMatch(/collides/);
  });

  it('does not treat a catalog user alias as a route', () => {
    const externalCatalog = catalog(modelRow('cursor', 'grok', { aliases: [{ name: source, source: 'config' }] }));
    expect(deriveFallbackRules(inputs({ externalCatalog })).rules).toEqual({ [source]: rule });
  });

  it('does not reuse a stored name with a different target policy', () => {
    const stored = { ...rule, fallbacks: [{ target: 'codex:sol', metered: true }] };
    const result = deriveFallbackRules(inputs({ existingRedirects: { [source]: stored } }));
    expect(result.dropped.get('code')).toMatch(/collides/);
    expect(result.agentSources.size).toBe(0);
  });

  it('keeps the first agent when two different bodies have the same name', () => {
    const early = 'fixture-73571';
    const late = 'fixture-149961';
    const externalCatalog = catalog(...[early, late].map(id => modelRow('codex', id)));
    const result = deriveFallbackRules(inputs({
      agentNames: ['z', 'a'], externalCatalog, mapping: { z: { model: primary, fallback: [late] }, a: { model: primary, fallback: [early] } },
    }));
    expect([...result.agentSources]).toEqual([['a', 'devflow-sonnet-4-5-344c1068']]);
    expect([...result.dropped]).toEqual([['z', expect.stringContaining('collides')]]);
  });

  it('counts own user keys in file order and does not emit any user or main-session rule', () => {
    const existingRedirects = { ...userRules, ['__proto__']: { target: 'codex:sol' } };
    const result = deriveFallbackRules(inputs({ existingRedirects }));
    expect(result.userRuleKeys).toEqual([...Object.keys(userRules), '__proto__']);
    expect(result.rules).toEqual({});
    expect(result.dropped.get('code')).toMatch(/16/);
    const report = deriveFallbackRules(userRulesInput);
    expect(report.mainSessionUserRules).toEqual(['opus[1m]', 'best']);
  });

  it('does not emit rules over a non-object redirect value', () => {
    expect(deriveFallbackRules(inputs({ existingRedirects: [] })).rules).toEqual({});
  });

  it('retires an old rule when the setting clears, changes targets or changes triggers', () => {
    expect(deriveFallbackRules(clearedInput).rules).toEqual({ [source]: { ...rule, enabled: false } });
    for (const setting of [{ fallback: ['k-test'] }, { fallback: ['sol'], triggers: ['limit'] as const }]) {
      const result = deriveFallbackRules(inputs({ mapping: { code: setting }, existingRedirects: { [source]: rule } }));
      expect(result.rules[source]).toEqual({ ...rule, enabled: false });
      expect(result.agentSources.get('code')).not.toBe(source);
    }
  });

  it('retires Codex on off and reuses the name when Codex is on again', () => {
    const result = deriveFallbackRules(inputs({ providerModes: { codex: 'off' }, existingRedirects: { [source]: rule } }));
    expect(result.rules).toEqual({ [source]: { ...rule, enabled: false } });
    expect(result.agentSources.size).toBe(0);
    expect(deriveFallbackRules(inputs({ existingRedirects: result.rules })).rules).toEqual({ [source]: rule });
  });

  it('prunes an unreferenced retired rule only when the cap needs its slot', () => {
    const old = 'devflow-old';
    const retired = { ...rule, enabled: false };
    expect(deriveFallbackRules(inputs({ existingRedirects: { [old]: retired } })).rules[old]).toEqual(retired);
    const full = { ...userRules, [old]: retired };
    expect(deriveFallbackRules(inputs({ existingRedirects: full })).rules).toEqual({ [source]: rule });
    const retained = deriveFallbackRules(inputs({ existingRedirects: full, installedSources: new Set([old]) }));
    expect(retained.rules).toEqual({ [old]: retired });
    expect(retained.dropped.get('code')).toMatch(/16/);
  });
});

it('retires only owned rules with a target on the removed provider', () => {
  const user = { target: 'codex:sol', metered: true };
  const kimi = { ...rule, fallbacks: [{ target: 'kimi:k-test' }] };
  const redirects = Object.freeze({ ['__proto__']: user, 'devflow-kimi': kimi, [source]: rule, sonnet: user });
  const result = removeRulesForProvider(redirects, 'codex');
  expect(Object.keys(result)).toEqual(Object.keys(redirects));
  expect(result).toEqual({ ...redirects, [source]: { ...rule, enabled: false } });
  expect(redirects[source]).toEqual(rule);
});

it('keeps stored field and trigger order when a rule retires or stays retired', () => {
  const previous = { enabled: true, triggers: ['server_error', 'limit'], ...rule };
  const redirects = { [source]: previous };
  const retired = { [source]: { ...previous, enabled: false } };
  const expected = JSON.stringify(retired);
  for (const existingRedirects of [redirects, retired]) {
    expect(JSON.stringify(removeRulesForProvider(existingRedirects, 'codex'))).toBe(expected);
    expect(JSON.stringify(deriveFallbackRules(inputs({ mapping: {}, existingRedirects })).rules)).toBe(expected);
  }
});

describe('countFallbackRuleSlots', () => {
  it.each([
    { state: 'unused retired', stored: { ...rule, enabled: false }, installedSources: new Set<string>(), slots: 0 },
    { state: 'installed retired', stored: { ...rule, enabled: false }, installedSources: new Set([source]), slots: 1 },
    { state: 'enabled obsolete', stored: rule, installedSources: new Set<string>(), slots: 1 },
  ])('counts fallback slots for an $state source', ({ stored, installedSources, slots }) => {
    expect(countFallbackRuleSlots(inputs({ mapping: {}, existingRedirects: { [source]: stored }, installedSources })))
      .toBe(slots);
  });
});

describe('displayRuleSource', () => {
  it.each([
    ['control', 'user\nname', String.raw`"user\nname"`],
    ['C1', 'user\u009bname', String.raw`"user\u009bname"`],
    ['quote', 'user"name', String.raw`"user\"name"`],
    ['non-ASCII', 'café', '"caf\\u00e9"'],
    ['overlength', 'x'.repeat(200), `"${'x'.repeat(128)}"`],
  ])('escapes an invalid name with %s input', (_, source, expected) => {
    expect(displayRuleSource(source)).toBe(expected);
  });
});

describe('describeRoutingRules', () => {
  it('warns about enabled Gemini targets without a warning for Together or disabled rules', () => {
    const redirects = Object.freeze({
      sonnet: Object.freeze({ target: 'gemini:gemini-test' }),
      'gemini-fallback': Object.freeze({ ...rule, fallbacks: [{ target: 'gemini:gemini-test' }] }),
      'gemini-disabled': Object.freeze({ ...rule, enabled: false, fallbacks: [{ target: 'gemini:gemini-test' }] }),
      opus: Object.freeze({ target: 'together:together-test' }),
    });
    const before = JSON.stringify(redirects);
    expect(describeRoutingRules(redirects, new Set(['gemini']), {}).warnings).toEqual([
      'Your routing rule sonnet targets Gemini, which is not available.',
      'Your routing rule gemini-fallback targets Gemini, which is not available.',
    ]);
    expect(JSON.stringify(redirects)).toBe(before);
  });

  it('does not confirm a malformed managed rule even when the health summary is valid', () => {
    const health = { modelRedirects: [{ kind: 'primary', source, claudeModel: primary, enabled: false, fallbacks: 1 }] };
    const configured = new Set(['codex'] as const);
    expect(describeRoutingRules({ [source]: { ...rule, enabled: false } }, configured, health).state).toBe('live');
    expect(describeRoutingRules({ [source]: { ...rule, primary: 'other' } }, configured, health).state).toBe('not confirmed');
  });

  it('warns when the routing rules value is not an object', () => {
    expect(describeRoutingRules([], new Set(), {}).warnings).toEqual(['Routing rules must be an object.']);
  });
});

describe('live source gate', () => {
  const liveRow = { kind: 'primary', source, claudeModel: primary, enabled: true, fallbacks: 1 };
  const live = new Map([[source, primary]]);
  const gate = { agentSources: new Map([['code', source]]), committedRules: { [source]: rule }, relayClass: 'capable', live } as const;

  it('reads only enabled owned primary entries and ignores the fallback count', () => {
    const modelRedirects = [{ ...liveRow, fallbacks: 0 }, { ...liveRow, source: 'sonnet' }, { ...liveRow, source: 'devflow-off', enabled: false },
      { ...liveRow, source: 'devflow-direct', kind: 'on' }, null, { ...liveRow, source: 'devflow-invalid', claudeModel: null }];
    expect(parseLiveRedirectSources({ modelRedirects })).toEqual(live);
  });

  it.each([null, {}, { modelRedirects: [liveRow, liveRow] }, { modelRedirects: Array(17).fill(liveRow) }])('ignores a missing, conflicting or oversize health payload', body => {
    expect(parseLiveRedirectSources(body).size).toBe(0);
  });

  it.each([
    { ...rule, fallbacks: [{ target: 'kimi:k-test' }] },
    { ...rule, triggers: ['limit'] },
    { ...rule, fallbacks: [{ target: 'codex:sol', metered: true }] },
  ])('does not name a source when the committed body differs: %j', changed => {
    expect(gateNamedSources({ ...gate, committedRules: { [source]: changed } }).size).toBe(0);
  });

  it('names a committed enabled rule only with matching live confirmation', () => {
    expect([...gateNamedSources(gate)]).toEqual([['code', source]]);
    expect(gateNamedSources({ ...gate, live: new Map([[source, alternate]]) }).size).toBe(0);
    expect(gateNamedSources({ ...gate, live: new Map() }).size).toBe(0);
    expect(gateNamedSources({ ...gate, committedRules: {} }).size).toBe(0);
    expect(gateNamedSources({ ...gate, committedRules: { [source]: { ...rule, enabled: false } } }).size).toBe(0);
    expect(gateNamedSources({ ...gate, committedRules: Object.create({ [source]: rule }) }).size).toBe(0);
  });

  it.each(['absent', 'old', 'foreign', 'unreadable'] as const)('does not name a source for a %s relay', relayClass => {
    expect(gateNamedSources({ ...gate, relayClass }).size).toBe(0);
  });
});
