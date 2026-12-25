import { strict as assert } from 'node:assert';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRoutingTable, MODEL_REGISTRY, resolveModel } from 'subswitch/dist/models.js';
import { decideRoute } from 'subswitch/dist/router.js';
import { loadConfig } from 'subswitch/dist/config.js';
import { checkDevinConfigSource } from 'subswitch/dist/devin-config-source.js';
import { buildPickerCatalog } from 'subswitch/dist/models-catalog.js';
import { buildPickerAxes } from '../src/cli/agents-view/state.js';
import { isValidAgentModelName } from '../src/core/agent-frontmatter.js';
import { buildModelChoices } from '../src/core/model-choices.js';
import { parseModelsJson } from '../src/core/model-discovery.js';
import { resolveProxyBin } from '../src/core/proxy-state.js';
import { realDeps } from '../src/core/relay-upgrade.js';
import { HOST, freeLoopbackPort, installFakeCursor, spawnPinnedRelay, stopRelay, waitForPinnedRelay } from './fixtures/pinned-relay.js';

const { table } = buildRoutingTable(MODEL_REGISTRY, {
  codex: {}, kimi: {}, gemini: {}, cursor: {}, together: {}, zai: {}, ollama: {}, devin: {},
}, { cursorFamilies: true });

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
    expect(choices).toHaveLength(8);
    expect(choices.some(({ provider }) => provider === 'gemini')).toBe(false);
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
    ['grok', 'cursor'],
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

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('pinned relay config check (TP-44)', () => {
  let home: string;

  beforeEach(async () => { home = await realpath(await mkdtemp(join(tmpdir(), 'devflow-routing-config-'))); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  const load = (configPath: string, config: object) => loadConfig({
    configPath, env: {}, readFile: () => JSON.stringify(config), checkDevinSource: checkDevinConfigSource,
  });

  async function checkUpdate(configPath: string, config: object) {
    const bin = await resolveProxyBin();
    assert(bin.ok, 'Expected the pinned relay');
    const port = 49123;
    return realDeps.validConfig({ port, binPath: bin.value.binPath, configPath, version: bin.value.version },
      Buffer.from(JSON.stringify({ port, ...config })));
  }

  it.each([
    ['an empty config', {}],
    ['a Devin block in a permitted place', { providers: { devin: {} } }],
  ])('accepts %s', async (_name, config) => {
    const configPath = join(home, 'proxy-routing.json');
    expect(load(configPath, config)).toMatchObject({ ok: true });
    expect(await checkUpdate(configPath, config)).toBe(true);
  });

  it('refuses an unknown block', async () => {
    const configPath = join(home, 'proxy-routing.json');
    const config = { providers: { 'not-a-provider': {} } };
    expect(load(configPath, config)).toMatchObject({
      ok: false, error: { reason: 'schema', message: expect.stringContaining('providers.not-a-provider') },
    });
    expect(await checkUpdate(configPath, config)).toBe(false);
  });

  it('refuses an alias with an ollama: target', async () => {
    const configPath = join(home, 'proxy-routing.json');
    const config = { providers: { codex: { aliases: { local: 'ollama:fixture' } } } };
    expect(load(configPath, config)).toMatchObject({ ok: false, error: { reason: 'ollama_alias' } });
    expect(await checkUpdate(configPath, config)).toBe(false);
  });

  const source = 'claude-opus-4-8';
  const fallbackRule = (target: string, enabled = true) => ({ modelRedirects: {
    [source]: { primary: 'anthropic', enabled, fallbacks: [{ target }] },
  } });

  it('refuses an enabled gemini: fallback that the loader accepts, and accepts the corrected file', async () => {
    const configPath = join(home, 'proxy-routing.json');
    expect(load(configPath, fallbackRule('gemini:carbon'))).toMatchObject({ ok: true });
    expect(await checkUpdate(configPath, fallbackRule('gemini:carbon'))).toBe(false);
    expect(await checkUpdate(configPath, fallbackRule('codex:sol'))).toBe(true);
  });

  it('refuses a provider host that the relay does not start with', async () => {
    const configPath = join(home, 'proxy-routing.json');
    const config = { providers: { kimi: { baseUrl: 'http://127.0.0.1:9' } } };
    expect(load(configPath, config)).toMatchObject({ ok: true });
    expect(await checkUpdate(configPath, config)).toBe(false);
  });

  it.each([
    ['a disabled rule with a gemini: fallback', fallbackRule('gemini:carbon', false)],
    ['a redirect to a removed gemini: target', { modelRedirects: { [source]: { target: 'gemini:carbon' } } }],
  ])('accepts %s, as the relay does', async (_name, config) => {
    expect(await checkUpdate(join(home, 'proxy-routing.json'), config)).toBe(true);
  });

  it('reports a Devin block in a repository as refused, not as a check that could not run', async () => {
    const repo = join(home, 'repo');
    await mkdir(join(repo, '.git'), { recursive: true });
    const configPath = join(repo, 'proxy-routing.json');
    const config = { providers: { devin: {} } };
    expect(load(configPath, config)).toMatchObject({
      ok: false, error: { reason: 'schema', message: expect.stringContaining('the file is in a repository') },
    });
    expect(await checkUpdate(configPath, config)).toBe(false);
    // The same place is good for a config with no Devin block.
    expect(await checkUpdate(configPath, {})).toBe(true);
  });
});

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('pinned relay HTTP delivery', () => {
  let home: string | undefined;
  let relay: ChildProcess | undefined;
  let upstream: Server | undefined;
  let port: number;
  let calls: string;
  let log: string;

  beforeEach(async () => {
    // Use a physical path. The relay refuses sign-in paths through links.
    home = await realpath(await mkdtemp(join(tmpdir(), 'devflow-routing-real-')));
    const configPath = join(home, 'proxy-routing.json');
    calls = join(home, 'cursor-calls');
    await writeFile(calls, '', { mode: 0o600 });
    await installFakeCursor(home, calls);
    // Plain HTTP stays on loopback and carries only test data.
    upstream = createServer((_req, res) => { res.end('fake Claude reply'); });
    await once(upstream.listen(0, HOST), 'listening');
    const address = upstream.address();
    assert(address !== null && typeof address !== 'string');
    port = await freeLoopbackPort();
    await writeFile(configPath, JSON.stringify({
      port, providers: { kimi: {}, gemini: {}, cursor: { allowPaidModels: true } },
      anthropic: { baseUrl: `http://${HOST}:${address.port}` },
    }), { mode: 0o600 });
    log = '';
    relay = spawnPinnedRelay(home, configPath, chunk => { log = (log + chunk.toString('utf8')).slice(-8192); });
    await waitForPinnedRelay(relay, port);
  }, 12000);

  afterEach(async () => {
    try {
      if (relay !== undefined) await stopRelay(relay);
    } finally {
      relay = undefined;
      if (upstream?.listening) {
        upstream.closeAllConnections();
        await once(upstream.close(), 'close');
      }
      upstream = undefined;
      if (home !== undefined) await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  }, 10000);

  async function request(model: string, options: { count?: boolean; effort?: string } = {}) {
    const result = await fetch(`http://${HOST}:${port}/v1/messages${options.count ? '/count_tokens' : ''}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(4000),
      body: JSON.stringify({
        model, max_tokens: 16, messages: [{ role: 'user', content: 'test' }],
        ...(options.effort === undefined ? {} : { output_config: { effort: options.effort } }),
      }),
    });
    return { status: result.status, body: await result.text() };
  }

  async function cursorModels(): Promise<string[]> {
    return (await readFile(calls, 'utf8')).split('\n').filter(call => call && call !== 'mcp' && call !== 'status');
  }

  it('routes bare Codex and Kimi names (TP-72)', async () => {
    // The relay counts tokens locally. Its request log proves which handler ran without any provider sign-in.
    for (const [model, route] of [
      ['astra', 'codex:count_tokens:gpt-6.3-astra'], ['kimi', 'kimi:count_tokens:k3.1-pro'],
    ] as const) {
      const result = await request(model, { count: true });
      expect(result.status, `${model}: ${result.body}`).toBe(200);
      expect(JSON.parse(result.body)).toMatchObject({ input_tokens: expect.any(Number) });
      await vi.waitFor(() => expect(log).toContain(`route=${route} `), { timeout: 2000 });
    }
    expect(await cursorModels()).toEqual([]);
  }, 26000);

  it.each(['neon', 'carbon', 'gemini:carbon'])('refuses the Gemini name %s with the removed route reply (TP-4)', async model => {
    for (const count of [false, true]) {
      const result = await request(model, { count });
      expect(result.status, result.body).toBe(400);
      expect(JSON.parse(result.body)).toMatchObject({
        type: 'error', error: { type: 'invalid_request_error', message: expect.stringContaining('The Gemini route was removed.') },
      });
    }
    expect(await cursorModels()).toEqual([]);
  }, 15000);

  it('delivers bare grok to Cursor and opus to Claude, but refuses cursor:opus without a model call (TP-72)', async () => {
    const grok = await request('grok');
    expect(grok.status, grok.body).toBe(200);
    expect(grok.body).toContain('fake reply');

    const opus = await request('opus');
    expect(opus).toEqual({ status: 200, body: 'fake Claude reply' });
    expect(await cursorModels()).toEqual(['grok-4.7-high']);

    // The pinned relay requires a version or CLI ID for Cursor Opus, even with paid models on.
    const refused = await request('cursor:opus');
    expect(refused.status, refused.body).toBe(400);
    expect(refused.body).toContain('select a specific version or CLI ID');
    expect(await cursorModels()).toEqual(['grok-4.7-high']);
  }, 15000);

  it('logs unsupported grok effort and uses the default without an error (TP-105)', async () => {
    const result = await request('grok', { effort: 'max' });
    expect(result.status, result.body).toBe(200);
    expect(result.body).toContain('fake reply');
    expect(await cursorModels()).toEqual(['grok-4.7-high']);
    await vi.waitFor(() => expect(log).toMatch(/unsupported_effort_dropped.*provider=cursor.*effort=max/), { timeout: 2000 });
  }, 10000);
});
