import { describe, expect, it } from 'vitest';
import * as relayConfig from 'subswitch/dist/config.js';
import { claudeModelRows } from 'subswitch/dist/claude-models.js';
import { buildRedirectTable, redirectSummary } from 'subswitch/dist/model-redirect.js';
import { buildModelRows, isReservedAnthropicName, MODEL_REGISTRY } from 'subswitch/dist/models.js';
import { deriveFallbackRules, FALLBACK_SOURCE_RE, FALLBACK_TRIGGERS, MAX_FALLBACKS,
  MAX_ROUTING_RULES, parseLiveRedirectSources, RESERVED_SOURCE_RE, retireOwnedRedirects } from '../src/core/fallback-rules.js';
import { parseClaudeModelsJson, parseModelsJson } from '../src/core/model-discovery.js';
import { ROUTING_PROVIDERS } from '../src/core/routing-providers.js';

const configPath = '/fixture/proxy-routing.json';
const port = 49152;
const base = { port, providers: { kimi: {} } };
const load = (config: Readonly<Record<string, unknown>>) => relayConfig.loadConfig({
  configPath, env: {}, readFile: (path: string) => {
    expect(path).toBe(configPath);
    return JSON.stringify(config);
  },
});

function chooseFallback() {
  const options = load(base);
  expect(options.ok).toBe(true);
  const rows = buildModelRows(MODEL_REGISTRY, relayConfig.aliasesByProvider(options.value.config));
  const external = parseModelsJson(JSON.stringify({ schemaVersion: 1, kind: 'models', models: rows }));
  const claude = parseClaudeModelsJson(JSON.stringify({ schemaVersion: 2, kind: 'models', client: 'codex', models: claudeModelRows({}) }));
  if (!external.ok || !claude.ok) throw new Error('Cannot load the model fixture.');
  const kimi = external.value.models.find(row => row.provider === 'kimi');
  expect(kimi).toBeDefined();
  const derived = deriveFallbackRules({
    agentNames: ['review'], mapping: { review: { fallback: ['sol', kimi?.id ?? ''] } }, shippedDefaults: { review: { model: 'sonnet' } },
    providerModes: { codex: 'auto', kimi: 'auto' }, proposedBlocks: new Set(['codex', 'kimi']), installedSources: new Set(),
    externalCatalog: { known: true, source: 'cache', ...external.value }, claudeCatalog: { known: true, ...claude.value },
  });
  const source = derived.agentSources.get('review') ?? '';
  expect(source).toMatch(/^devflow-[a-z0-9-]+-[a-f0-9]{8}$/);
  return { source, redirects: derived.rules, primary: claude.value.aliasToId.get('sonnet') };
}

function redirectsFor(config: Readonly<Record<string, unknown>>) {
  const loaded = load(config);
  expect(loaded.ok).toBe(true);
  const { config: resolved } = loaded.value;
  const table = buildRedirectTable(resolved, (id: string) => relayConfig.providerConfigFor(resolved, id));
  expect(table.ok).toBe(true);
  return table.value;
}

it('loads a derived rule and reports its active source in the health summary', () => {
  const { source, redirects, primary } = chooseFallback();
  const table = redirectsFor({ ...base, modelRedirects: redirects });
  expect(table.match(source)).toMatchObject({ kind: 'primary', claudeModel: primary, fallbacks: [
    expect.objectContaining({ provider: 'codex' }), expect.objectContaining({ provider: 'kimi' }),
  ] });
  const summary = redirectSummary(table, () => 'unknown');
  expect(summary).toMatchObject([{ source, kind: 'primary', enabled: true, claudeModel: primary, fallbacks: 2 }]);
  expect(parseLiveRedirectSources({ modelRedirects: summary }).get(source)).toBe(primary);
});

it('rewrites a retired source to Claude with no fallback and no Kimi block', () => {
  const { source, redirects, primary } = chooseFallback();
  const table = redirectsFor({ port, modelRedirects: retireOwnedRedirects(redirects) });
  expect(table.match(source)).toEqual({ kind: 'rewrite', source, claudeModel: primary, marker: `${source}->anthropic` });
  expect(parseLiveRedirectSources({ modelRedirects: redirectSummary(table, () => 'unknown') }).size).toBe(0);
});

it.each(['provider alias', 'Claude ingress alias', 'route key'])('rejects a source that collides with a %s', kind => {
  const { source, redirects, primary } = chooseFallback();
  let collision: Readonly<Record<string, unknown>>;
  if (kind === 'provider alias') collision = { providers: { ...base.providers, codex: { aliases: { [source]: 'sol' } } } };
  else if (kind === 'Claude ingress alias') collision = { codexIngress: { claude: { aliases: { [source]: primary } } } };
  else collision = { configVersion: 2, accessProfiles: { native: { provider: 'claude', product: 'claude-code',
    billing: 'subscription', account: 'fixture', credential: { kind: 'native-oauth', authFile: '/fixture/auth.json' } } },
    routes: { [source]: { clients: ['claude-code'], primary: { profile: 'native', model: primary, effort: 'high' } } },
  };
  const result = load({ ...base, ...collision, modelRedirects: redirects });
  expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining(`modelRedirects.${source}`) } });
});

describe('relay mirror pins', () => {
  it('matches the exported rule limits and trigger list', () => {
    expect(MAX_ROUTING_RULES).toBe(relayConfig.MAX_MODEL_REDIRECTS);
    expect(MAX_FALLBACKS).toBe(relayConfig.MAX_MODEL_FALLBACKS);
    expect(FALLBACK_TRIGGERS).toEqual(relayConfig.MODEL_FALLBACK_TRIGGERS);
  });

  it('matches the exported redirect key schema at its character and length boundaries', () => {
    const chars = Array.from({ length: 128 }, (_, index) => String.fromCharCode(index)).concat('é');
    const probes = ['', ...chars.flatMap(char => [char, `a${char}`, `${char}a`]), ...[127, 128, 129].map(n => 'a'.repeat(n))];
    expect(probes.filter(key => FALLBACK_SOURCE_RE.test(key))).toEqual(probes.filter(key => relayConfig.ModelRedirectKeySchema.safeParse(key).success));
  });

  it('matches the exported reserved-name predicate', () => {
    const probes = ['inherit', 'sonnet', 'opus', 'haiku', 'claude-', 'fable', 'best', 'devflow-a', ''].flatMap(name =>
      [name, name.toUpperCase(), `${name}[1m]`, `${name}-variant`]);
    expect(probes.filter(name => RESERVED_SOURCE_RE.test(name))).toEqual(probes.filter(isReservedAnthropicName));
  });

  it.each([
    { provider: 'codex', model: 'gpt-6.2-sol', supported: true },
    { provider: 'kimi', model: 'kimi-for-coding', supported: true },
    { provider: 'gemini', model: 'gemini-4-hydrogen-high', supported: false },
    { provider: 'cursor', model: 'composer', supported: false },
  ] as const)('matches the relay fallback capability for $provider', ({ provider, model, supported }) => {
    const source = 'devflow-capability-probe';
    const config = load({ ...base, providers: { kimi: {}, gemini: {}, cursor: {} }, modelRedirects: {
      [source]: { primary: 'anthropic', claudeModel: 'claude-sonnet-5-5', fallbacks: [{ target: `${provider}:${model}` }] },
    } });
    expect(config).toMatchObject({ ok: true });
    const { config: resolved } = config.value;
    expect(relayConfig.providerConfigFor(resolved, provider).active).toBe(true);
    const table = buildRedirectTable(resolved, (id: string) => relayConfig.providerConfigFor(resolved, id));
    expect(table.ok ? { ok: true, rule: table.value.match(source) } : table).toMatchObject(supported
      ? { ok: true, rule: { kind: 'primary', source, fallbacks: [{ provider, id: model }] } }
      : { ok: false, error: [`modelRedirects.${source}.fallbacks.0: target does not support fallback`] });
    expect(ROUTING_PROVIDERS[provider].fallback).toBe(supported);
  });

  // The relay does not export its capability table, so the api-key row is pinned through the loader.
  it('accepts a metered Together fallback in the relay, and Devflow excludes Together', () => {
    const source = 'devflow-capability-probe';
    const config = load({ ...base, providers: { together: { kind: 'together' } }, modelRedirects: {
      [source]: { primary: 'anthropic', claudeModel: 'claude-sonnet-5-5',
        fallbacks: [{ target: 'together:example/probe-model', metered: true }] },
    } });
    expect(config).toMatchObject({ ok: true });
    const { config: resolved } = config.value;
    const table = buildRedirectTable(resolved, (id: string) => relayConfig.providerConfigFor(resolved, id));
    expect(table.ok ? { ok: true, rule: table.value.match(source) } : table).toMatchObject(
      { ok: true, rule: { kind: 'primary', source, fallbacks: [{ provider: 'together' }] } });
    expect(ROUTING_PROVIDERS.together.fallback).toBe(false);
  });
});
