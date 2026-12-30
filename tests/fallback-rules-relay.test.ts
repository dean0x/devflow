import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import * as relayConfig from 'subswitch/dist/config.js';
import { CLAUDE_MODELS, claudeResolver } from 'subswitch/dist/claude-models.js';
import { buildRedirectTable, redirectSummary } from 'subswitch/dist/model-redirect.js';
import { isReservedAnthropicName } from 'subswitch/dist/models.js';
import { buildPickerCatalog } from 'subswitch/dist/models-catalog.js';
import { deriveFallbackRules, FALLBACK_SOURCE_RE, FALLBACK_TRIGGERS, MAX_FALLBACKS,
  MAX_ROUTING_RULES, parseLiveRedirectSources, RESERVED_SOURCE_RE, retireOwnedRedirects } from '../src/core/fallback-rules.js';
import { DOCTOR_JSON_ARGV, parseDoctorJson } from '../src/core/doctor-json.js';
import { parseClaudeModelsJson, parseModelsJson } from '../src/core/model-discovery.js';
import { buildAuthFallbacks } from '../src/core/provider-fallback.js';
import { type HotChange, readRoutingBase, writeRoutingConfigHot } from '../src/core/proxy-state.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { scrubChildEnv } from '../src/core/proxy-log.js';
import { HINT_NOT_ENABLED, ROUTING_PROVIDERS } from '../src/core/routing-providers.js';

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
  const external = parseModelsJson(JSON.stringify(buildPickerCatalog(options.value.config)));
  const claude = parseClaudeModelsJson(JSON.stringify({
    kind: 'models', schemaVersion: 3, client: 'claude-code', models: { claude: CLAUDE_MODELS.map((model: { id: string }) => model.id) },
  }));
  if (!external.ok || !claude.ok) throw new Error('Cannot load the model fixture.');
  const kimiModel = external.value.families.get('kimi')?.get('kimi')?.resolvedId ?? '';
  expect(kimiModel).not.toBe('');
  const catalog = { known: true as const, source: 'cache' as const, ...external.value };
  const derived = deriveFallbackRules({
    agentNames: ['review'], mapping: { review: { fallback: ['sol', `kimi:${kimiModel}`] } }, shippedDefaults: { review: { model: 'sonnet' } },
    providerModes: { codex: 'auto', kimi: 'auto' }, proposedBlocks: new Set(['codex', 'kimi']), authorized: new Set(['codex', 'kimi']), installedSources: new Set(),
    externalCatalog: catalog, claudeCatalog: { known: true, ...claude.value },
  });
  const source = derived.agentSources.get('review') ?? '';
  expect(source).toMatch(/^devflow-[a-z0-9-]+-[a-f0-9]{8}$/);
  return { source, redirects: derived.rules, primary: claude.value.aliasToId.get('sonnet'), kimiModel, catalog };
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
    { provider: 'codex', model: 'gpt-6.2-sol', active: true, refusal: undefined },
    { provider: 'kimi', model: 'kimi-for-coding', active: true, refusal: undefined },
    { provider: 'gemini', model: 'gemini-4-hydrogen-high', active: false, refusal: 'target route was removed' },
    { provider: 'grok', model: 'grok-4.7', active: true, refusal: 'target does not support fallback' },
    { provider: 'cursor', model: 'composer', active: false, refusal: 'target route was removed' },
  ] as const)('matches the relay fallback capability for $provider', ({ provider, model, active, refusal }) => {
    const source = 'devflow-capability-probe';
    const config = load({ ...base, providers: { kimi: {}, gemini: {}, grok: {}, cursor: {} }, modelRedirects: {
      [source]: { primary: 'anthropic', claudeModel: 'claude-sonnet-5-5', fallbacks: [{ target: `${provider}:${model}` }] },
    } });
    expect(config).toMatchObject({ ok: true });
    const { config: resolved } = config.value;
    expect(relayConfig.providerConfigFor(resolved, provider).active).toBe(active);
    const table = buildRedirectTable(resolved, (id: string) => relayConfig.providerConfigFor(resolved, id));
    expect(table.ok ? { ok: true, rule: table.value.match(source) } : table).toMatchObject(refusal === undefined
      ? { ok: true, rule: { kind: 'primary', source, fallbacks: [{ provider, id: model }] } }
      : { ok: false, error: [`modelRedirects.${source}.fallbacks.0: ${refusal}`] });
    expect(ROUTING_PROVIDERS[provider].fallback).toBe(refusal === undefined);
  });

  it('gives a sign-in fallback map that the relay accepts, with no Antigravity, Devin or GLM source', () => {
    const providers = ['codex', 'kimi', 'grok', 'agy', 'devin', 'zai'] as const;
    const choices = ['codex:sol', 'kimi:kimi-for-coding', 'grok:grok-4.7', 'agy:hydrogen', 'devin:opus', 'zai:glm']
      .map(model => ({ model, shippedDefault: 'sonnet' }));
    const authFallbacks = buildAuthFallbacks(new Set(providers), choices, { known: false }, { kind: 'absent' });
    const blocks = Object.fromEntries(providers.map(id => [id, {}]));
    expect(load({ port, providers: blocks, authFallbacks })).toMatchObject({ ok: true });
    for (const source of ['agy:hydrogen', 'devin:opus', 'zai:glm']) {
      const refused = { ...authFallbacks, [source]: { claudeModel: 'sonnet' } };
      expect(load({ port, providers: blocks, authFallbacks: refused }), source).toMatchObject({ ok: false });
    }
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

// The real relay binary on a scratch config: never `serve`, no port, no network.
describe('real relay binary', () => {
  const relayBin = createRequire(import.meta.url).resolve('subswitch/dist/cli.js');
  const home = mkdtempSync(join(tmpdir(), 'devflow-relay-bin-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  function runAt(argv: readonly string[], path: string) {
    const result = spawnSync(process.execPath, [relayBin, ...argv], {
      cwd: home, encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...scrubChildEnv(), HOME: home, XDG_CONFIG_HOME: home, NO_COLOR: '1', SUBSWITCH_CONFIG: path },
    });
    expect(result.error).toBeUndefined();
    return { status: result.status, stdout: result.stdout };
  }

  function run(argv: readonly string[], config: Readonly<Record<string, unknown>>) {
    const path = join(home, 'proxy-routing.json');
    writeFileSync(path, JSON.stringify(config), { mode: 0o600 });
    return runAt(argv, path);
  }

  /** Stage a hot candidate as the provider refresh does, on a base file with no provider block. */
  async function stageCandidate(change: HotChange): Promise<string> {
    const devflowDir = mkdtempSync(join(home, 'devflow-'));
    writeFileSync(join(devflowDir, 'proxy-routing.json'), JSON.stringify({ port }), { mode: 0o600 });
    const staged = await withProxyUpdateLock(devflowDir, { wait: 'none' }, handle =>
      writeRoutingConfigHot(handle, change, readRoutingBase(handle.devflowDir)));
    if (!staged.ok || !staged.value.ok || staged.value.value.kind !== 'candidate') throw new Error(`No candidate: ${JSON.stringify(staged)}`);
    return staged.value.value.path;
  }

  function signInFallbacks() {
    const { catalog, redirects } = chooseFallback();
    const authFallbacks = buildAuthFallbacks(new Set(['codex', 'kimi']), [{ model: 'kimi', shippedDefault: 'sonnet' }], catalog, { kind: 'absent' });
    expect(authFallbacks).toEqual({ kimi: { claudeModel: 'sonnet' } });
    return { authFallbacks, redirects };
  }

  const hints = { notEnabled: HINT_NOT_ENABLED } as const;

  it('passes doctor --json for a candidate with the sign-in fallbacks, hints and rules that Devflow builds', async () => {
    const { authFallbacks, redirects } = signInFallbacks();
    const candidate = await stageCandidate({ addBlocks: ['kimi'], authFallbacks, hints, devflowRedirects: redirects });
    expect(JSON.parse(readFileSync(candidate, 'utf8'))).toMatchObject({ authFallbacks, hints, modelRedirects: redirects });
    const doctor = runAt(DOCTOR_JSON_ARGV, candidate);
    expect(doctor.status).toBe(0);
    expect(parseDoctorJson(doctor.stdout, doctor.status)).toMatchObject({ ok: true, value: { versionOk: true } });
  });

  it('keeps the sign-in fallbacks in the retry candidate after the relay rejects a rule', async () => {
    const { authFallbacks, redirects } = signInFallbacks();
    const providerChange = { addBlocks: ['kimi', 'grok'], authFallbacks, hints } as const;
    // Grok is not a fallback target, so the relay rejects these rules.
    const rejected = Object.fromEntries(Object.entries(redirects).map(([source, rule]) =>
      [source, { ...rule, fallbacks: [{ target: 'grok:grok-4.7' }] }]));
    const first = runAt(DOCTOR_JSON_ARGV, await stageCandidate({ ...providerChange, devflowRedirects: rejected }));
    expect(parseDoctorJson(first.stdout, first.status)).toEqual({ ok: false, error: 'config-error' });
    const retry = await stageCandidate(providerChange);
    const written: unknown = JSON.parse(readFileSync(retry, 'utf8'));
    expect(written).toMatchObject({ providers: { kimi: {}, grok: {} }, authFallbacks, hints });
    expect(written).not.toHaveProperty('modelRedirects');
    const doctor = runAt(DOCTOR_JSON_ARGV, retry);
    expect(doctor.status).toBe(0);
    expect(parseDoctorJson(doctor.stdout, doctor.status)).toMatchObject({ ok: true, value: { versionOk: true } });
  });

  function redirectRows(config: Readonly<Record<string, unknown>>): readonly Record<string, unknown>[] {
    const models = run(['models', '--json'], config);
    expect(models.status).toBe(0);
    const payload: unknown = JSON.parse(models.stdout.toString('utf8'));
    expect(payload).toMatchObject({ kind: 'models', modelRedirects: expect.any(Array) });
    return (payload as { modelRedirects: Record<string, unknown>[] }).modelRedirects;
  }

  it('passes doctor --json and lists every derived rule on in models --json', () => {
    const { redirects } = chooseFallback();
    const config = { ...base, modelRedirects: redirects };
    const doctor = run(DOCTOR_JSON_ARGV, config);
    expect(doctor.status).toBe(0);
    expect(parseDoctorJson(doctor.stdout, doctor.status)).toMatchObject({ ok: true, value: { versionOk: true } });
    const rows = redirectRows(config);
    expect(rows.map(row => row.source).sort()).toEqual(Object.keys(redirects).sort());
    for (const row of rows) expect(row).toMatchObject({ enabled: true, status: 'on', reason: 'ok' });
  });

  it('fails doctor --json with exit 2 for an enabled rule on an inactive provider', () => {
    const { redirects } = chooseFallback();
    const doctor = run(DOCTOR_JSON_ARGV, { port, modelRedirects: redirects });
    expect(doctor.status).toBe(2);
    expect(parseDoctorJson(doctor.stdout, doctor.status)).toEqual({ ok: false, error: 'config-error' });
  });

  it('accepts a retired source with its target provider block removed, as an off rule to its Claude model', () => {
    const { source, redirects, primary } = chooseFallback();
    const config = { port, modelRedirects: retireOwnedRedirects(redirects) };
    const doctor = run(DOCTOR_JSON_ARGV, config);
    expect(doctor.status).toBe(0);
    expect(parseDoctorJson(doctor.stdout, doctor.status)).toMatchObject({ ok: true });
    // The models report still resolves the targets of an off rule, so its status is not asserted here.
    expect(redirectRows(config)).toEqual([
      expect.objectContaining({ source, kind: 'primary', claudeModel: primary, enabled: false }),
    ]);
  });

  it('selects the same opus, sonnet, haiku and fable models as the relay', () => {
    const catalog = run(['models', '--json', '--schema-version', '3', '--client', 'claude-code'], { port });
    expect(catalog.status).toBe(0);
    const parsed = parseClaudeModelsJson(catalog.stdout.toString('utf8'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const resolve = claudeResolver({});
    for (const alias of ['opus', 'sonnet', 'haiku', 'fable']) {
      expect(parsed.value.aliasToId.get(alias)).toMatch(/^claude-/);
      expect(parsed.value.aliasToId.get(alias)).toBe(resolve(alias));
    }
  });
});
