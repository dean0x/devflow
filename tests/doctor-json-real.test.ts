import { strict as assert } from 'node:assert';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runPostSpawnVerification } from '../src/cli/commands/proxy.js';
import { isCanonicalUtc, parseDoctorJson, runDoctorJson } from '../src/core/doctor-json.js';
import { refreshLocked } from '../src/core/provider-refresh.js';
import { buildProxyState, readRoutingBase, writeProxyState, writeRoutingConfig, writeRoutingConfigHot } from '../src/core/proxy-state.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { verifyRelayIdentity } from '../src/core/relay-identity.js';
import { HINT_NOT_ENABLED } from '../src/core/routing-providers.js';

const VERSION = '0.15.0';
const BIN = join(import.meta.dirname, '../node_modules/subswitch/dist/cli.js');
const HOST = '127.0.0.1';
const exec = promisify(execFile);
const SIGNED_OUT = { valid: true, state: 'signed_out', expiresAt: null, renewable: false };

async function freeLoopbackPort(): Promise<number> {
  const socket = createServer();
  socket.listen(0, HOST);
  await once(socket, 'listening');
  const address = socket.address();
  socket.close();
  await once(socket, 'close');
  if (address === null || typeof address === 'string') throw new Error('No loopback port');
  return address.port;
}

async function stopRelay(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  try {
    await onceOrDeadline(exited);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await onceOrDeadline(exited);
    }
  }
}

async function onceOrDeadline(exit: Promise<unknown>): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await Promise.race([exit, once(controller.signal, 'abort')]);
  } finally {
    clearTimeout(timer);
  }
}

async function installFakeCursor(home: string, calls: string, status: 'Logged in' | 'Not logged in' = 'Logged in'): Promise<void> {
  const sample = '00000000-0000-4000-8000-000000000001';
  await writeFile(join(home, 'agent'), `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const [form, action] = process.argv.slice(2);
const target = form === '-p' ? process.argv[process.argv.indexOf('--model') + 1] : form;
appendFileSync(${JSON.stringify(calls)}, target + '\\n');
if (form === 'mcp' && ['list', 'enable'].includes(action)) process.exit(0);
if (form === 'status') { console.log(${JSON.stringify(status)}); process.exit(0); }
if (form !== '-p') process.exit(2);
process.stdin.resume();
for (const event of ${JSON.stringify([
    { type: 'system', subtype: 'init', session_id: sample, apiKeySource: 'login' },
    { type: 'assistant', timestamp_ms: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'fake reply' }] } },
    { type: 'result', subtype: 'success', is_error: false, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  ])}) console.log(JSON.stringify(event));
`, { mode: 0o700 });
}

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('published routing runtime', () => {
  let home: string;
  let configPath: string;
  let relay: ChildProcess | undefined;

  beforeEach(async () => {
    // The relay refuses sign-in paths through links, and macOS TMPDIR is under the /var link.
    home = await realpath(await mkdtemp(join(tmpdir(), 'devflow-relay-real-')));
    configPath = join(home, 'proxy-routing.json');
    await writeFile(configPath, '{}', { mode: 0o600 });
    vi.stubEnv('HOME', home);
  });

  afterEach(async () => {
    try {
      if (relay !== undefined) await stopRelay(relay);
    } finally {
      relay = undefined;
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  });

  function environment(): NodeJS.ProcessEnv {
    return { HOME: home, PATH: `${home}:/usr/bin:/bin`, SUBSWITCH_CONFIG: configPath };
  }

  async function runWithConfig(path: string, ...args: string[]): Promise<string> {
    const { stdout } = await exec(process.execPath, [BIN, ...args], {
      cwd: home, env: { ...environment(), SUBSWITCH_CONFIG: path },
    });
    return stdout;
  }

  function run(...args: string[]): Promise<string> {
    return runWithConfig(configPath, ...args);
  }

  async function startRelay(port: number, onLog?: (chunk: Buffer) => void): Promise<void> {
    relay = spawn(process.execPath, [BIN, 'serve'], {
      cwd: home, env: environment(), stdio: ['ignore', 'ignore', onLog === undefined ? 'ignore' : 'pipe'],
    });
    if (onLog !== undefined) relay.stderr?.on('data', onLog);
    relay.on('error', () => { /* The health check below must still fail. */ });
    await vi.waitFor(async () => {
      expect(relay?.exitCode).toBeNull();
      expect(await verifyRelayIdentity(port)).toEqual({ ok: true, value: { version: VERSION, relayClass: 'capable', pid: relay?.pid, nonce: expect.stringMatching(/^[a-f0-9]{32}$/),
        health: expect.objectContaining({ name: 'subswitch', version: VERSION }) } });
    }, { timeout: 6000 });
  }

  it('parses one schema-1 doctor line without a running relay (TP-88)', async () => {
    const stdout = await run('doctor', '--json');
    expect(stdout).toMatch(/^[^\r\n]+\n$/);
    const report: unknown = JSON.parse(stdout);
    expect(report).toMatchObject({
      schema: 1, version: VERSION, checkedAt: expect.any(String),
      providers: expect.arrayContaining([
        { id: 'codex', enabled: true, state: 'signed_out', expiresAt: null, renewable: false },
        { id: 'gemini', enabled: false, state: expect.any(String), expiresAt: null, renewable: false },
      ]),
    });
    expect(report !== null && typeof report === 'object' && 'checkedAt' in report && isCanonicalUtc(report.checkedAt)).toBe(true);
    const parsed = parseDoctorJson(Buffer.from(stdout), 0);
    expect(parsed).toMatchObject({ ok: true, value: { versionOk: true, providers: { codex: SIGNED_OUT } } });
    if (parsed.ok) expect(Object.values(parsed.value.providers).every(row => row.valid)).toBe(true);
  });

  it('accepts a devflow-built candidate with fallback entries and a hint (TP-77)', async () => {
    const providers = { codex: { aliases: { 'test-alias': 'test-alias-target' } } };
    await writeFile(configPath, JSON.stringify({ providers }));
    const authFallbacks = {
      'gpt-6.2-sol': { claudeModel: 'sonnet' },
      'cursor:composer-2.5': { claudeModel: 'opus' },
      'unlisted-model': { claudeModel: 'haiku' },
      'test-alias-target': { claudeModel: 'sonnet' },
    };
    const hints = { notEnabled: HINT_NOT_ENABLED } as const;

    const result = await withProxyUpdateLock(home, { wait: 'none' }, async handle => {
      const staged = await writeRoutingConfigHot(handle, { addBlocks: ['cursor'], authFallbacks, hints }, readRoutingBase(home));
      assert(staged.ok && staged.value.kind === 'candidate', 'Expected a staged routing config');
      const path = staged.value.path;
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
        providers: { ...providers, cursor: {} }, authFallbacks, hints,
      });
      return runWithConfig(path, 'doctor', '--json');
    });

    assert(result.ok, 'Expected to acquire the routing lock');
    expect(parseDoctorJson(Buffer.from(result.value), 0)).toMatchObject({ ok: true, value: { versionOk: true } });
  });

  it('passes the real post-spawn check with Codex signed out (TP-144)', async () => {
    const port = await freeLoopbackPort();
    await writeFile(configPath, JSON.stringify({ port }));
    await startRelay(port);
    const killProcess = vi.fn();
    const writeDisabledProxyState = vi.fn(async () => ({ ok: true as const, value: undefined }));

    const checked = await withProxyUpdateLock(home, { wait: 'none' }, handle => runPostSpawnVerification(handle, {
      port, binPath: BIN, configPath, logPath: join(home, 'relay.log'), spawnedPid: relay?.pid,
    }, { verifyIdentity: verifyRelayIdentity, runDoctor: runDoctorJson, killProcess, writeDisabledProxyState }));

    expect(checked).toMatchObject({ ok: true, value: { ok: true, value: { versionOk: true, providers: { codex: SIGNED_OUT } } } });
    expect(killProcess).not.toHaveBeenCalled();
    expect(writeDisabledProxyState).not.toHaveBeenCalled();
    const response = await fetch(`http://${HOST}:${port}/__subswitch/health`, { signal: AbortSignal.timeout(2000) });
    expect(await response.json()).toMatchObject({ name: 'subswitch', version: VERSION, pid: relay?.pid });
  }, 15000);

  it('starts the pinned relay after the writer removes all legacy keys (TP-46)', async () => {
    const port = await freeLoopbackPort();
    await writeFile(configPath, JSON.stringify({
      port,
      codex: { models: ['old-model'] },
      reasoningCache: {},
      anthropic: { streamIdleTimeoutMs: 60_000, connectTimeoutMs: 30_000 },
      limits: {
        connectTimeoutMs: 5_000, maxConcurrentRequests: 8, maxBodyBytes: 10_485_760,
        maxUpstreamSockets: 128, streamIdleTimeoutMs: 30_000, requestTimeoutMs: 60_000,
        maxSseEventBytes: 65_536, maxBufferedBodyBytes: 10_485_760,
      },
    }));
    await expect(run('doctor', '--json')).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('config schema') });

    const written = await withProxyUpdateLock(home, { wait: 'none' }, handle => writeRoutingConfig(handle, home, port));
    expect(written).toEqual({ ok: true, value: { ok: true, value: { configPath, changed: true } } });
    await startRelay(port);
  }, 15000);

  it('lists the Cursor base pool in the default schema-1 catalog with paid models off (TP-204)', async () => {
    await writeFile(configPath, '{"providers":{"cursor":{}}}');
    const catalog: unknown = JSON.parse(await run('models', '--json'));
    expect(catalog).toMatchObject({
      kind: 'models', schemaVersion: 1, subswitchVersion: VERSION,
      cursor: { active: true, allowPaidModels: false, basePool: expect.arrayContaining(['composer-2.5']) },
    });
  });

  it('reloads Kimi settings and preserves the sign-in error with a fallback (TP-169)', async () => {
    // The fixture listens only on loopback and records any switch to Claude.
    const switched = vi.fn();
    const upstream = createHttpServer((req, res) => { switched(); req.pipe(res); });
    upstream.listen(0, HOST);
    try {
      await once(upstream, 'listening');
      const address = upstream.address();
      assert(address !== null && typeof address !== 'string');
      const port = await freeLoopbackPort();
      const base = { port, anthropic: { baseUrl: `http://${HOST}:${address.port}` } };
      const model = 'k3.1-pro';
      await writeFile(configPath, JSON.stringify(base));
      expect(await writeProxyState(home, buildProxyState({
        enabled: true, port, binPath: BIN, configPath, devflowVersion: null, nodePath: null, cliPath: null,
      }))).toMatchObject({ ok: true });
      await startRelay(port);

      const request = async (count = false) => {
        const response = await fetch(`http://${HOST}:${port}/v1/messages${count ? '/count_tokens' : ''}`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(2000),
          body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'test' }] }),
        });
        return { status: response.status, body: await response.text() };
      };
      const waitForReply = (status: number, body: RegExp, count = false) => vi.waitFor(async () => {
        const reply = await request(count);
        expect(reply.status, reply.body).toBe(status);
        expect(reply.body).toMatch(body);
      }, { timeout: 4500, interval: 100 });

      // With no block, the global Kimi route uses auto mode.
      await waitForReply(200, /"input_tokens"/, true);
      await waitForReply(401, /Kimi/i);
      const doctor = parseDoctorJson(Buffer.from(await run('doctor', '--json')), 0);
      assert(doctor.ok);
      // Simulate sign-in for both decisions, but let the real doctor validate the candidate config.
      const signedIn = { valid: true, state: 'signed_in', expiresAt: null, renewable: false } as const;
      const withKimiSignIn = (result: typeof doctor.value) => ({
        ...result, providers: { ...result.providers, kimi: signedIn },
      });
      const refreshed = await withProxyUpdateLock(home, { wait: 'none' }, handle => refreshLocked(handle, {
        ifStale: false, doctorResult: withKimiSignIn(doctor.value),
      }, {
        runDoctor: async (lock, paths) => {
          const checked = await runDoctorJson(lock, paths);
          return checked.ok ? { ok: true, value: withKimiSignIn(checked.value) } : checked;
        },
      }));
      expect(refreshed).toEqual({ ok: true, value: 'ok' });
      const added: unknown = JSON.parse(await readFile(configPath, 'utf8'));
      expect(added).toMatchObject({ providers: { kimi: {} }, hints: { notEnabled: HINT_NOT_ENABLED } });
      await waitForReply(200, /"input_tokens"/, true);
      await waitForReply(401, /Kimi/i);

      await writeFile(configPath, JSON.stringify({
        ...base, providers: { kimi: { region: 'mainland-cn' } }, authFallbacks: { [model]: { claudeModel: 'sonnet' } },
      }));
      // The new sign-in command proves reload. A missing sign-in does not qualify for a switch.
      await waitForReply(401, /`kimi login --region mainland-cn`/);
      expect(switched).not.toHaveBeenCalled();

      await writeFile(configPath, JSON.stringify({
        ...base, providers: { kimi: { enabled: false } }, hints: { notEnabled: 'New hint for {id}.' },
      }));
      await waitForReply(400, /New hint for kimi\./, true);
      const health = await fetch(`http://${HOST}:${port}/__subswitch/health`, { signal: AbortSignal.timeout(2000) });
      expect(await health.json()).toMatchObject({ pid: relay?.pid });
    } finally {
      upstream.closeAllConnections();
      await once(upstream.close(), 'close');
    }
  }, 28000);

  async function requestCursor(port: number, model: string, count = false) {
    const response = await fetch(`http://${HOST}:${port}/v1/messages${count ? '/count_tokens' : ''}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(4000),
      body: JSON.stringify({ model: `cursor:${model}`, max_tokens: 16, messages: [{ role: 'user', content: 'test' }] }),
    });
    return { status: response.status, body: await response.text() };
  }

  it('adds, removes, and re-adds Cursor without a relay restart (TP-193)', async () => {
    const port = await freeLoopbackPort();
    const base = { port, hints: { notEnabled: 'Test hint for {id}.' } };
    const enabled = JSON.stringify({ ...base, providers: { cursor: {} } });
    await writeFile(configPath, JSON.stringify({ ...base, providers: { cursor: { enabled: false } } }));
    await startRelay(port);

    async function expectCursorRoute(status: number, configured: boolean) {
      return vi.waitFor(async () => {
        const result = await requestCursor(port, 'composer-2.5', true);
        expect(result.status, result.body).toBe(status);
        const health = await fetch(`http://${HOST}:${port}/__subswitch/health`, { signal: AbortSignal.timeout(2000) });
        expect(await health.json()).toMatchObject({
          pid: relay?.pid, providers: expect.arrayContaining([expect.objectContaining({ id: 'cursor', configured })]),
        });
        return result;
      }, { timeout: 5000, interval: 100 });
    }

    expect((await expectCursorRoute(400, false)).body).toContain('Test hint for cursor.');
    await writeFile(configPath, enabled);
    await expectCursorRoute(200, true);
    // The route remains requestable in auto mode, but health no longer reports a block.
    await writeFile(configPath, JSON.stringify(base));
    await expectCursorRoute(200, false);
    await writeFile(configPath, enabled);
    await expectCursorRoute(200, true);
  }, 30000);

  it('names Cursor and its sign-in command without a switch (TP-25)', async () => {
    const upstreamRequest = vi.fn();
    const upstream = createHttpServer((_req, res) => { upstreamRequest(); res.writeHead(502).end(); });
    upstream.listen(0, HOST);
    try {
      await once(upstream, 'listening');
      const address = upstream.address();
      assert(address !== null && typeof address !== 'string');
      const port = await freeLoopbackPort();
      const calls = join(home, 'cursor-calls');
      const model = 'composer-2.5';
      await installFakeCursor(home, calls, 'Not logged in');
      await writeFile(configPath, JSON.stringify({
        port,
        providers: { cursor: {} },
        anthropic: { baseUrl: `http://${HOST}:${address.port}` },
        authFallbacks: { [`cursor:${model}`]: { claudeModel: 'sonnet' } },
      }));
      await startRelay(port);

      const answer = await requestCursor(port, model);
      expect(answer.status, answer.body).toBe(401);
      const body: unknown = JSON.parse(answer.body);
      expect(body).toMatchObject({ type: 'error', error: {
        type: 'authentication_error', message: expect.stringMatching(/Cursor.*`agent login`/),
      } });
      const cursorCalls = (await readFile(calls, 'utf8')).split('\n');
      expect(cursorCalls).toContain('status');
      expect(cursorCalls).not.toContain(model);
      expect(upstreamRequest).not.toHaveBeenCalled();
    } finally {
      upstream.closeAllConnections();
      await once(upstream.close(), 'close');
    }
  }, 15000);

  it('delivers bare grok to Cursor, refuses the paid family alias, and leaves bare opus on Claude', async () => {
    const calls = join(home, 'cursor-calls');
    await installFakeCursor(home, calls);
    const upstream = createHttpServer((_req, res) => { res.end('fake Claude reply'); });
    upstream.listen(0, HOST);
    try {
      await once(upstream, 'listening');
      const address = upstream.address();
      assert(address !== null && typeof address !== 'string');
      const port = await freeLoopbackPort();
      await writeFile(configPath, JSON.stringify({
        port, providers: { cursor: { allowPaidModels: true } }, anthropic: { baseUrl: `http://${HOST}:${address.port}` },
      }));
      let log = '';
      await startRelay(port, chunk => { log = (log + chunk.toString('utf8')).slice(-8192); });
      for (const [model, status, reply] of [
        ['grok', 200, 'fake reply'], ['cursor:opus', 400, 'select a specific version or CLI ID'], ['opus', 200, 'fake Claude reply'],
      ] as const) {
        const response = await fetch(`http://${HOST}:${port}/v1/messages`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(4000),
          body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'test' }], output_config: { effort: 'max' } }),
        });
        const body = await response.text();
        expect(response.status, `${model}: ${body}`).toBe(status);
        expect(body).toContain(reply);
      }
      const cliModels = (await readFile(calls, 'utf8')).split('\n').filter(call => call && call !== 'mcp' && call !== 'status');
      expect(cliModels).toEqual(['grok-4.7-high']);
      expect(log).toMatch(/unsupported_effort_dropped.*provider=cursor.*effort=max/);
    } finally {
      upstream.closeAllConnections();
      await once(upstream.close(), 'close');
    }
  }, 20000);

  const paidModel = 'claude-opus-5-5-high'; // A verified, paid-only ID in the pinned relay.
  const paidRefusal = 'set providers.cursor.allowPaidModels to true';
  it.each([
    { label: 'refuses a paid Cursor model without a CLI call by default', cursor: {}, status: 400,
      body: paidRefusal, invoked: [] },
    { label: 'refuses a paid Cursor model when the user turns paid models off', cursor: { allowPaidModels: false }, status: 400,
      body: paidRefusal, invoked: [] },
    { label: 'runs a paid Cursor model with the user opt-in', cursor: { allowPaidModels: true }, status: 200,
      body: 'fake reply', invoked: expect.arrayContaining([paidModel]) },
  ])('$label (G4)', async ({ cursor, status, body, invoked }) => {
    const port = await freeLoopbackPort();
    const calls = join(home, 'cursor-calls');
    await installFakeCursor(home, calls);
    await writeFile(calls, '');
    await writeFile(configPath, JSON.stringify({ port, providers: { cursor } }));
    await startRelay(port);

    const answer = await requestCursor(port, paidModel);
    expect(answer.status, answer.body).toBe(status);
    expect(answer.body).toContain(body);
    expect((await readFile(calls, 'utf8')).split('\n').filter(Boolean)).toEqual(invoked);
  }, 15000);
});
