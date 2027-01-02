import { modelCatalog, modelRow } from './fixtures/model-catalog.js';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { directProviderState, loadConfig } from 'subswitch/dist/config.js';
import * as p from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROUTING_PROVIDERS } from '../src/core/routing-providers.js';
import { agentsCommand } from '../src/cli/commands/agents.js';
import { proxyCommand } from '../src/cli/commands/proxy.js';
import * as doctor from '../src/core/doctor-json.js';
import { readOverride } from '../src/core/proxy-providers-override.js';
import * as atomic from '../src/core/fs-atomic.js';
import * as models from '../src/core/model-discovery.js';
import * as proxy from '../src/core/proxy-state.js';
import * as identity from '../src/core/relay-identity.js';
import { readProviderState } from '../src/core/provider-state-file.js';
import { refreshLocked, refreshProviderState } from '../src/core/provider-refresh.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';

vi.mock('@clack/prompts', async importOriginal => ({ ...await importOriginal<typeof p>(), confirm: vi.fn() }));
const { bindPid } = vi.hoisted(() => ({ bindPid: vi.fn<() => { stdout: string; code: number }>() }));
vi.mock('child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: () => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
  const result = bindPid();
  queueMicrotask(() => {
    child.stdout.emit('data', Buffer.from(result.stdout));
    child.emit('close', result.code);
  });
  return child;
} }));

let home: string;
const originalExitCode = process.exitCode;
const routing = '.devflow/proxy-routing.json';
const override = '.devflow/proxy-providers.json';
const owned = '.devflow/proxy-routing-owned.json';
const snapshot = '.devflow/proxy-provider-state.json';
const mapping = '.devflow/agent-models.json';
const agent = '.claude/agents/devflow/explore.md';
const unconfirmed = 'Saved. Devflow cannot confirm that the running relay uses this change.';
const sonnet = { claudeModel: 'sonnet' };
const port = 49_200;

function seed(file: string, content: string | object): void {
  const path = join(home, file);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content), { mode: 0o600 });
}
const bytes = (file: string) => readFileSync(join(home, file), 'utf8');
const json = (file: string): unknown => JSON.parse(bytes(file));
const output = () => [p.log.info, p.log.success, p.log.warn, p.log.error].flatMap(fn => vi.mocked(fn).mock.calls.flat()).join('\n');

async function run(...args: string[]) {
  for (const option of proxyCommand.options) proxyCommand.setOptionValue(option.attributeName(), undefined);
  process.exitCode = 0;
  await proxyCommand.parseAsync(['--provider', ...args], { from: 'user' });
}

function pin(model: string): void {
  seed(mapping, { version: 1, agents: { explore: { model } } });
  seed(agent, `---\nname: Explore\nmodel: ${model}\neffort: high\n---\n\nbody\n`);
}

function availableDoctor(states: Record<string, string>) {
  return doctor.parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: '0.14.0', providers:
    Object.entries(states).map(([id, state]) => ({ id, state, expiresAt: null, renewable: false })) })), 0);
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'proxy-provider-command-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'));
  seed('.claude/settings.json', {});
  seed('.devflow/proxy.json', { enabled: true, port, binPath: '/fixture/relay.js' });
  vi.spyOn(proxy, 'resolveProxyBin').mockResolvedValue({ ok: true, value: { binPath: '/fixture/relay.js', npxWarning: false } });
  vi.spyOn(identity, 'verifyRelayIdentity').mockResolvedValue({ ok: false, error: 'absent' });
  vi.spyOn(doctor, 'runDoctorJson').mockResolvedValue(availableDoctor({ codex: 'signed_in', kimi: 'signed_in' }));
  vi.spyOn(models, 'getExternalModelsCached').mockReturnValue(modelCatalog([modelRow('kimi', 'kimi-fixture'), modelRow('codex', 'gpt-fixture')]));
  for (const level of ['info', 'success', 'warn', 'error'] as const) vi.spyOn(p.log, level).mockImplementation(() => {});
});

afterEach(() => {
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it.each([
  { kind: 'bare name', args: ['carbon'] },
  { kind: 'qualified name', args: ['gemini:carbon'] },
  { kind: 'provider flag', args: ['carbon', '--provider', 'gemini'] },
])('agents refuses a new Gemini choice with a $kind', async ({ args }) => {
  pin('sonnet');
  vi.mocked(models.getExternalModelsCached).mockReturnValue(modelCatalog([modelRow('gemini', 'carbon')]));
  vi.mocked(proxy.resolveProxyBin).mockResolvedValue({ ok: true,
    value: { binPath: '/fixture/relay.js', npxWarning: false, version: doctor.PINNED_RELAY_VERSION } });
  const before = [bytes(mapping), bytes(agent)];
  for (const option of agentsCommand.options) agentsCommand.setOptionValue(option.attributeName(), undefined);
  process.exitCode = 0;
  await agentsCommand.parseAsync(['--set', 'explore', '--model', ...args], { from: 'user' });
  expect(process.exitCode).toBe(1);
  expect([bytes(mapping), bytes(agent)]).toEqual(before);
  expect(output()).toMatch(/Unknown model|Provider gemini is not available/);
  expect(doctor.runDoctorJson).not.toHaveBeenCalled();
});

it('keeps the saved Gemini block and matching owned fallback during a normal refresh', async () => {
  const block = '"gemini" : { "custom" : true }';
  const fallbacks = { 'gemini:carbon': sonnet };
  const ownership = JSON.stringify({ version: 1, authFallbacks: fallbacks });
  seed(routing, `{ "providers": { ${block} }, "authFallbacks": ${JSON.stringify(fallbacks)} }\n`);
  const savedMode = '{ "version": 1, "providers": { "gemini": "on", "codex": "off" } }\n';
  seed(owned, ownership);
  seed(override, savedMode);
  seed(mapping, { version: 1, agents: {} });
  const relay = { ok: true, value: { version: doctor.PINNED_RELAY_VERSION, relayClass: 'capable', pid: 1, nonce: 'a'.repeat(32) } } as const;
  expect(await refreshProviderState(join(home, '.devflow'), {}, { verifyIdentity: async () => relay })).toBe('ok');
  expect(json(routing)).toMatchObject({ authFallbacks: fallbacks, hints: { notEnabled: expect.any(String) } });
  expect(bytes(routing)).toContain(block);
  expect(bytes(owned)).toBe(ownership);
  expect(bytes(override)).toBe(savedMode);
});

it('refuses to stage a new Gemini block', async () => {
  const base = '{"providers":{}}\n';
  seed(routing, base);
  const dir = join(home, '.devflow');
  const change = { addBlocks: ['gemini'], authFallbacks: {} };
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, handle =>
    Reflect.apply(proxy.writeRoutingConfigHot, undefined, [handle, change, proxy.readRoutingBase(dir)]));
  expect(result).toEqual({ ok: true, value: { ok: false, error: 'invalid-hot-change' } });
  expect(bytes(routing)).toBe(base);
});

describe('proxy on Windows', () => {
  const limit = 'External model routing does not work on Windows. Routing stays off.';

  it.each(['win32', 'darwin'] as const)('reports the saved Codex mode without a write on %s', async platform => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    const config = '{ "version": 1, "providers": { "codex": "on" } }\n';
    seed(override, config);
    await run('codex');
    const status = 'Codex: mode on (stored), sign-in status unavailable';
    expect(output()).toBe(platform === 'win32' ? `${limit}\n${status}` : status);
    expect(bytes(override)).toBe(config);
    expect(process.exitCode).toBe(0);
  });

  it.each(['--off', '--on', '--auto'])('refuses Codex %s before it changes a file', async mode => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    seed(override, '{ "version": 1, "providers": { "codex": "on" } }\n');
    seed(routing, { providers: { kimi: {} } });
    seed('.devflow/manifest.json', { features: { proxy: true } });
    seed(snapshot, '{}');
    pin('codex:gpt-fixture');
    const files = [override, routing, snapshot, mapping, agent, '.claude/settings.json', '.devflow/proxy.json', '.devflow/manifest.json'];
    const before = files.map(bytes);

    await run('codex', mode);

    expect(files.map(bytes)).toEqual(before);
    expect(process.exitCode).toBe(1);
    expect(output()).toBe(limit);
  });

  it('still clears routing settings on disable', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    seed('.claude/settings.json', { env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` } });
    for (const option of proxyCommand.options) proxyCommand.setOptionValue(option.attributeName(), undefined);
    process.exitCode = 0;

    await proxyCommand.parseAsync(['--disable'], { from: 'user' });

    expect(process.exitCode).toBe(0);
    expect(output()).toContain('External model routing disabled');
    expect(json('.devflow/proxy.json')).toMatchObject({ enabled: false });
    expect(json('.claude/settings.json')).not.toHaveProperty('env.ANTHROPIC_BASE_URL');
  });
});

describe('proxy provider modes', () => {
  it.each([['together', '--on'], ['invalid', '--on'], ['kimi', '--on', '--off'], ['kimi', '--auto', '--status'],
    ['kimi', '--on', '--refresh-state'], ['kimi', '--off', '--port', String(port)]])('refuses invalid flags %j %j %j', async (...args) => {
    await run(...args);
    expect(process.exitCode).toBe(1);
    expect(() => bytes(override)).toThrow(/ENOENT/);
    expect(doctor.runDoctorJson).not.toHaveBeenCalled();
  });

  it('reads the stored mode and cached state without a write or a doctor', async () => {
    seed(override, { version: 1, providers: { kimi: 'off' } });
    seed(snapshot, { schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
      providers: [{ id: 'kimi', state: 'signed_in', expiresAt: null, renewable: false, active: false }] });
    const before = [bytes(override), bytes(snapshot)];
    await run('kimi');
    expect(output()).toMatch(/Kimi:.*mode off \(stored\).*signed in/);
    expect([bytes(override), bytes(snapshot)]).toEqual(before);
    expect(doctor.runDoctorJson).not.toHaveBeenCalled();
  });

  it('saves an off for next enable without touching the block or agent', async () => {
    seed('.devflow/proxy.json', { enabled: false, port });
    seed(routing, '{"providers":{"kimi":{"custom":true}}}');
    pin('kimi-fixture');
    await run('kimi', '--off');
    expect(process.exitCode).toBe(0);
    expect(json(override)).toEqual({ version: 1, providers: { kimi: 'off' } });
    expect(statSync(join(home, override)).mode & 0o777).toBe(0o600);
    expect(output()).toContain('applies when the proxy is enabled');
    expect(bytes(routing)).toBe('{"providers":{"kimi":{"custom":true}}}');
    expect(bytes(agent)).toContain('model: kimi-fixture');
    expect(doctor.runDoctorJson).not.toHaveBeenCalled();
  });

  it('gates on and auto on Code Mode before any write, but still applies off', async () => {
    seed('.claude/settings.json', { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } });
    seed(routing, { providers: { kimi: {} } });
    for (const mode of ['--on', '--auto']) {
      await run('kimi', mode);
      expect(process.exitCode).toBe(1);
      expect(() => bytes(override)).toThrow(/ENOENT/);
    }
    expect(doctor.runDoctorJson).not.toHaveBeenCalled();
    await run('kimi', '--off');
    expect(process.exitCode).toBe(0);
    expect(json(routing)).toEqual({ providers: {} });
  });

  it.each(['invalid', 'link', 'write error'])('keeps config, mapping, and agent after override %s', async kind => {
    seed(routing, { providers: { kimi: {} }, authFallbacks: { 'kimi-fixture': sonnet } });
    pin('kimi-fixture');
    const before = [bytes(routing), bytes(mapping), bytes(agent)];
    if (kind === 'invalid') seed(override, '{');
    else if (kind === 'link') {
      seed('target', '{"version":1,"providers":{}}');
      symlinkSync(join(home, 'target'), join(home, override));
    } else vi.spyOn(atomic, 'writeFileAtomicExclusive').mockRejectedValueOnce(new Error('fixture write failure'));
    await run('kimi', '--off');
    expect(process.exitCode).toBe(1);
    expect([bytes(routing), bytes(mapping), bytes(agent)]).toEqual(before);
    if (kind === 'invalid') expect(bytes(override)).toBe('{');
    if (kind === 'link') expect(bytes('target')).toBe('{"version":1,"providers":{}}');
    expect(doctor.runDoctorJson).not.toHaveBeenCalled();
  });

  it('refuses a held update lock after the bounded wait', async () => {
    const holder = `${process.pid} ${'a'.repeat(32)}`;
    seed('.devflow/.proxy-update.lock/holder', holder);
    await run('kimi', '--off');
    expect(process.exitCode).toBe(1);
    expect(output()).toContain('another devflow proxy update is running');
    expect(bytes('.devflow/.proxy-update.lock/holder')).toBe(holder);
    expect(() => bytes(override)).toThrow(/ENOENT/);
    expect(doctor.runDoctorJson).not.toHaveBeenCalled();
  });
});

describe('explicit provider effects', () => {
  const rule = { primary: 'anthropic', claudeModel: 'claude-sonnet-4-6', fallbacks: [{ target: 'kimi:k2' }] };
  const codexRule = { ...rule, fallbacks: [{ target: 'codex:sol' }] };

  it.each([
    ['kimi', true, { target: 'kimi:k2' }],
    ['kimi', false, rule],
    ['codex', true, { target: 'codex:sol' }],
  ] as const)('refuses %s off before any write (proxy on: %s)', async (id, enabled, userRule) => {
    seed('.devflow/proxy.json', { enabled, port });
    seed(routing, { providers: { kimi: {} }, modelRedirects: { opus: userRule, 'devflow-kimi': rule } });
    seed(override, { version: 1, providers: {} });
    pin('devflow-kimi');
    const files = [routing, override, mapping, agent];
    const before = files.map(bytes);
    await run(id, '--off');
    expect(process.exitCode).toBe(1);
    expect(files.map(bytes)).toEqual(before);
    expect(() => bytes(snapshot)).toThrow(/ENOENT/);
    expect(doctor.runDoctorJson).not.toHaveBeenCalled();
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith(`Your routing rule opus uses ${id === 'kimi' ? 'Kimi' : 'Codex'}. Remove or disable that rule, then run the command again.`);
  });

  it('escapes an invalid user rule name in the off refusal and keeps the config bytes', async () => {
    seed(routing, { providers: { kimi: {} }, modelRedirects: { ['user\n\u009b"é']: rule } });
    seed(override, { version: 1, providers: { kimi: 'on' } });
    const before = [bytes(routing), bytes(override)];
    await run('kimi', '--off');
    expect(process.exitCode).toBe(1);
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith(
      'Your routing rule "user\\n\\u009b\\"\\u00e9" uses Kimi. Remove or disable that rule, then run the command again.',
    );
    expect([bytes(routing), bytes(override)]).toEqual(before);
    expect(doctor.runDoctorJson).not.toHaveBeenCalled();
  });

  it.each([
    ['kimi', rule, codexRule, 2], ['codex', codexRule, rule, 1],
  ] as const)('retires only newly affected rules on %s off with no doctor result', async (id, affected, other, count) => {
    const disabledUserRule = { enabled: false, target: affected.fallbacks[0]?.target };
    const retired = { ...affected, enabled: false };
    const extra = count === 2 ? { 'devflow-extra': affected } : {};
    const redirects = { 'devflow-new': affected, ...extra, 'devflow-already': retired, 'devflow-other': other, opus: disabledUserRule };
    seed(routing, { providers: { kimi: {} }, modelRedirects: redirects });
    seed(mapping, { version: 1, agents: { explore: { model: 'sonnet', fallback: ['sol'] } } });
    seed(agent, '---\nname: Explore\nmodel: devflow-new\neffort: high\n---\n\nbody\n');
    const saved = bytes(mapping);
    vi.mocked(doctor.runDoctorJson).mockImplementation(async () => {
      expect(bytes(agent)).toContain('\nmodel: sonnet\n');
      return { ok: false, error: 'busy' };
    });
    await run(id, '--off');
    expect(process.exitCode).toBe(0);
    expect(json(routing)).toEqual({ providers: id === 'kimi' ? {} : { kimi: {} }, modelRedirects: {
      ...redirects, 'devflow-new': retired, ...(count === 2 ? { 'devflow-extra': retired } : {}),
    } });
    expect(bytes(mapping)).toBe(saved);
    expect(output()).toContain(`Turned off ${count} fallback ${count === 1 ? 'rule' : 'rules'}.`);
  });

  it('names unproved Codex choices and gives a command only for agents with a shipped model', async () => {
    seed(routing, {});
    const custom = '.claude/agents/devflow/custom.md';
    seed(mapping, { version: 1, agents: {
      explore: { model: 'gpt-fixture', provider: 'codex' }, ['custom\n\u009b']: { model: 'unknown-model' },
    } });
    seed(agent, '---\nname: Explore\nmodel: gpt-fixture\nprovider: codex\n---\n');
    seed(custom, '---\nname: Custom\nmodel: unknown-model\n---\n');
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: true,
      value: { relayClass: 'identity', version: '0.14.0', pid: 12, health: {} } });
    vi.spyOn(models, 'discoverExternalModels').mockResolvedValue({ known: false });
    const before = [bytes(agent), bytes(custom), bytes(mapping)];
    await run('codex', '--off');

    expect(process.exitCode).toBe(0);
    expect([bytes(agent), bytes(custom), bytes(mapping)]).toEqual(before);
    expect(output()).toContain('Devflow cannot prove the model provider of these agents: explore. They can still use Codex.');
    expect(output()).toContain('run devflow agents --set explore --model default, then start a new session. This clears the saved model.');
    expect(output()).toContain('Devflow cannot reset these agents: custom??. Check the model in each agent file before you use the agent.');
    expect(output()).not.toMatch(/--set custom|\u009b/);
  });

  it('reports rule retirement without a block removal when that block is absent', async () => {
    seed(routing, { modelRedirects: { 'devflow-new': rule } });
    vi.mocked(doctor.runDoctorJson).mockResolvedValue({ ok: false, error: 'busy' });
    await run('kimi', '--off');
    expect(process.exitCode).toBe(0);
    expect(output()).toContain('Turned off 1 fallback rule.');
    expect(output()).not.toContain('saved routing block removal');
  });

  it.each(['busy', 'invalid-json', 'deadline'] as const)('limits Kimi off to its committed removal and fallback when the doctor gives %s', async error => {
    const config = { providers: { kimi: { custom: true }, gemini: { custom: true } },
      authFallbacks: { 'kimi-fixture': sonnet, 'gpt-fixture': sonnet, 'user-kimi': { claudeModel: 'haiku' } } };
    seed(routing, config);
    seed(owned, { version: 1, authFallbacks: { 'kimi-fixture': sonnet, 'gpt-fixture': sonnet } });
    pin('kimi-fixture');
    const saved = bytes(mapping);
    let agentAtDoctor: string | undefined;
    vi.mocked(doctor.runDoctorJson).mockImplementation(async () => {
      agentAtDoctor ??= bytes(agent);
      return { ok: false, error };
    });
    await run('kimi', '--off');
    expect(doctor.runDoctorJson).toHaveBeenCalled();
    expect(agentAtDoctor).toContain('\nmodel: sonnet\n');
    expect(process.exitCode).toBe(0);
    expect(json(routing)).toEqual({ providers: { gemini: { custom: true } },
      authFallbacks: { 'gpt-fixture': sonnet, 'user-kimi': { claudeModel: 'haiku' } } });
    expect(json(owned)).toEqual({ version: 1, authFallbacks: { 'gpt-fixture': sonnet } });
    expect(bytes(mapping)).toBe(saved);
    expect(bytes(agent)).toContain('model: sonnet');
    expect(json(snapshot)).toMatchObject({ checkStatus: 'pending' });
    expect(output()).toContain('Local fallback: 1 agent changed to the default model.');
    expect(output()).toContain(unconfirmed);
  });

  it('counts each agent that falls back, with a plural noun', async () => {
    seed(routing, { providers: { kimi: {} }, authFallbacks: { 'kimi-fixture': sonnet } });
    seed(owned, { version: 1, authFallbacks: { 'kimi-fixture': sonnet } });
    seed(mapping, { version: 1, agents: { explore: { model: 'kimi-fixture' }, plan: { model: 'kimi-fixture' } } });
    seed(agent, '---\nname: Explore\nmodel: kimi-fixture\neffort: high\n---\n\nbody\n');
    seed('.claude/agents/devflow/plan.md', '---\nname: Plan\nmodel: kimi-fixture\neffort: high\n---\n\nbody\n');
    vi.mocked(doctor.runDoctorJson).mockResolvedValue({ ok: false, error: 'busy' });
    await run('kimi', '--off');
    expect(process.exitCode).toBe(0);
    expect(output()).toContain('Local fallback: 2 agents changed to the default model.');
  });

  it('prints no fallback line when no agent falls back', async () => {
    seed(routing, { providers: { kimi: {} } });
    pin('gpt-fixture');
    vi.mocked(doctor.runDoctorJson).mockResolvedValue({ ok: false, error: 'busy' });
    await run('kimi', '--off');
    expect(process.exitCode).toBe(0);
    expect(output()).toContain('Kimi: saved mode off.');
    expect(output()).not.toContain('Local fallback');
  });

  it.each(['busy', 'valid'] as const)('keeps every config byte on Codex off with a %s doctor', async check => {
    const before = '{ "port": 49200, "providers": {} }\n';
    seed(routing, before);
    pin('gpt-fixture');
    if (check === 'busy') vi.mocked(doctor.runDoctorJson).mockResolvedValue({ ok: false, error: 'busy' });
    await run('codex', '--off');
    expect(process.exitCode).toBe(0);
    expect(bytes(routing)).toBe(before);
    expect(bytes(agent)).toContain('model: sonnet');
    expect(bytes(mapping)).toContain('gpt-fixture');
  });

  it('still applies the saved off and publishes state when the removal fails', async () => {
    seed('target', '{"providers":{"kimi":{}}}');
    symlinkSync(join(home, 'target'), join(home, routing));
    pin('kimi:fixture');
    await run('kimi', '--off');
    expect(process.exitCode).toBe(1);
    expect(json(override)).toEqual({ version: 1, providers: { kimi: 'off' } });
    expect(bytes('target')).toBe('{"providers":{"kimi":{}}}');
    expect(bytes(agent)).toContain('model: sonnet');
    expect(json(snapshot)).toMatchObject({ checkStatus: 'pending' });
  });

  it.each([false, true])('auto removes only the Kimi override with a block present: %s', async present => {
    const block = '"kimi" : { "custom": true }';
    seed(routing, `{"providers":{${present ? block : ''}}}`);
    seed(override, { version: 1, providers: { kimi: 'off', cursor: 'off' } });
    await run('kimi', '--auto');
    expect(process.exitCode).toBe(0);
    expect(json(override)).toEqual({ version: 1, providers: { cursor: 'off' } });
    if (present) expect(bytes(routing)).toContain(block);
    else expect(json(routing)).toMatchObject({ providers: { kimi: {} } });
  });

  it.each(['busy', 'deadline'] as const)('shows the restart line for provider on even when the check returns %s', async error => {
    seed(routing, { port });
    vi.mocked(doctor.runDoctorJson).mockResolvedValue({ ok: false, error });
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: true, value: { version: '0.13.0', relayClass: 'old' } });
    await run('kimi', '--on');
    expect(json(override)).toEqual({ version: 1, providers: { kimi: 'on' } });
    expect(json(routing)).toEqual({ port });
    expect(output().match(/Restart external model routing:/g)).toHaveLength(1);
  });

  it.each([
    ['absent', `{ "port": ${port} }\n`],
    ['existing', `{ "port": ${port}, "providers": { "kimi": { "custom": true } } }\n`],
  ] as const)('saves Kimi on without hot changes or promotion on a 0.14 listener (%s block)', async (_name, base) => {
    seed(routing, base);
    pin('kimi:fixture');
    const installed = '---\nname: Explore\nmodel: sonnet\n---\n';
    seed(agent, installed);
    seed(snapshot, { schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null, relayCapable: true,
      providers: [{ id: 'kimi', state: 'signed_in', expiresAt: null, renewable: false, active: true }] });
    expect(readProviderState(join(home, '.devflow'))).toMatchObject({ kind: 'valid', value: { relayCapable: true } });
    vi.mocked(doctor.runDoctorJson).mockResolvedValue(availableDoctor({ kimi: 'signed_in' }));
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: true,
      value: { version: '0.14.0', relayClass: 'identity', pid: 1, nonce: 'a'.repeat(32) } });

    await run('kimi', '--on');

    expect(json(override)).toEqual({ version: 1, providers: { kimi: 'on' } });
    expect(bytes(routing)).toBe(base);
    expect(doctor.runDoctorJson).toHaveBeenCalledOnce();
    expect(bytes(agent)).toBe(installed);
    expect(output().match(/^Restart external model routing: devflow proxy --disable, then devflow proxy --enable\.$/gm) ?? []).toHaveLength(1);
  });

  it('adds an empty Kimi block when provider on sees a capable relay', async () => {
    seed(routing, { port });
    pin('kimi:fixture');
    vi.mocked(doctor.runDoctorJson).mockResolvedValue(availableDoctor({ kimi: 'signed_in' }));
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: true,
      value: { version: doctor.PINNED_RELAY_VERSION, relayClass: 'capable', pid: 1, nonce: 'a'.repeat(32) } });

    await run('kimi', '--on');

    expect(json(routing)).toHaveProperty('providers.kimi', {});
  });

  it.each([[], ['--on'], ['--off'], ['--auto']])('refuses Gemini with flags %j without a write or a check', async (...flags) => {
    seed(override, { version: 1, providers: { cursor: 'off', gemini: 'on' } });
    seed(routing, '{ "providers" : { "gemini" : { "custom": true } } }\n');
    const before = [bytes(override), bytes(routing)];
    await run('gemini', ...flags);
    expect(process.exitCode).toBe(1);
    expect([bytes(override), bytes(routing)]).toEqual(before);
    expect(doctor.runDoctorJson).not.toHaveBeenCalled();
    expect(output()).not.toMatch(/sign.in|agy/i);
  });

  it.each(['on', 'auto'] as const)('checks a Kimi %s candidate without claiming a reload for an adopted relay', async mode => {
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: true, value: { version: '0.14.0', relayClass: 'capable' } });
    seed(routing, { providers: {} });
    pin('kimi:fixture');
    vi.mocked(doctor.runDoctorJson).mockImplementation(async (_, { configPath }) => {
      if (configPath !== join(home, routing)) {
        expect(JSON.parse(readFileSync(configPath, 'utf8'))).toMatchObject({ providers: { kimi: {} }, authFallbacks: { 'kimi:fixture': sonnet } });
      }
      return availableDoctor({ kimi: 'signed_in' });
    });
    const signal = vi.spyOn(process, 'kill');
    await run('kimi', `--${mode}`);
    expect(process.exitCode).toBe(0);
    expect(doctor.runDoctorJson).toHaveBeenCalledTimes(2);
    expect(json(routing)).toMatchObject({ providers: { kimi: {} } });
    expect(output()).toContain(unconfirmed);
    expect(output()).not.toMatch(/restart|next reload/i);
    expect(signal).not.toHaveBeenCalled();
  });

  it.each([
    ['matching start record', '44000\n', 0, true],
    ['different listener', '44001\n', 0, false],
    ['failed port proof', '44000\n', 1, false],
    ['malformed PID', '44000x\n', 0, false],
  ] as const)('reports the reload only with a proven binding: %s', async (_, stdout, code, confirmed) => {
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: true, value: { version: '0.14.0', relayClass: 'capable' } });
    seed('.devflow/proxy.pid', `44000\n${JSON.stringify(join(home, routing))}\n`);
    seed(routing, { providers: { kimi: {} } });
    bindPid.mockReturnValueOnce({ stdout, code });
    await run('kimi', '--off');
    expect(output().includes('The relay applies this change at its next reload.')).toBe(confirmed);
    expect(output().includes(unconfirmed)).toBe(!confirmed);
  });

  it.each(['capable', 'old'] as const)('removes Kimi and falls back without signaling an unproven %s listener', async relayClass => {
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: true, value: { version: null, relayClass } });
    seed(routing, { providers: { kimi: {} } });
    pin('kimi:fixture');
    const signal = vi.spyOn(process, 'kill');
    await run('kimi', '--off');
    expect(process.exitCode).toBe(0);
    expect(json(routing)).toEqual({ providers: {} });
    expect(bytes(agent)).toContain('model: sonnet');
    expect(output()).toContain(relayClass === 'old' ? 'devflow proxy --disable, then devflow proxy --enable' : unconfirmed);
    expect(output()).not.toContain('next reload');
    if (relayClass === 'capable') expect(output()).not.toMatch(/restart/i);
    expect(signal).not.toHaveBeenCalled();
  });
});

/** The pinned relay loads the written file and says if a direct request gets through. */
function relayState(provider: string): string {
  const loaded = loadConfig({ configPath: join(home, routing) });
  if (!loaded.ok) throw new Error(loaded.error.message);
  return directProviderState(loaded.value.config, provider).kind;
}

/** Each provider has its proof: the program for agy and devin, a signed-in plan key for zai. */
function provenDoctor(): ReturnType<typeof doctor.parseDoctorJson> {
  const row = { expiresAt: null, renewable: false };
  return doctor.parseDoctorJson(Buffer.from(JSON.stringify({ schema: 1, version: doctor.PINNED_RELAY_VERSION, providers: [
    { id: 'agy', state: 'not_checked', program: 'found', ...row }, { id: 'devin', state: 'signed_in', program: 'found', ...row },
    { id: 'zai', state: 'signed_in', ...row },
  ] })), 0);
}

const capable = () => vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: true,
  value: { version: doctor.PINNED_RELAY_VERSION, relayClass: 'capable', pid: 1, nonce: 'a'.repeat(32) } });
const disabled = () => seed('.devflow/proxy.json', { enabled: false, port });
const occurrences = (text: string) => output().split(text).length - 1;
const STILL_OFF = 'saved the route as off in the routing config.';
const REMOVED_OFF = 'removed the off setting from the routing config.';

describe('off, on and auto change the relay config', () => {
  const labels = { agy: 'Antigravity', devin: 'Devin', zai: 'GLM' } as const;
  const kept = '"binaryPath" :   "/opt/a tool"';

  it.each(['agy', 'devin'] as const)('writes the %s off, keeps the other keys, and the relay then refuses it', async id => {
    seed(routing, `{ "port": ${port}, "providers": { "${id}": { ${kept} } } }\n`);
    expect(relayState(id)).toBe('configured');
    await run(id, '--off');
    expect(process.exitCode).toBe(0);
    expect(bytes(routing)).toContain(kept);
    expect(json(routing)).toMatchObject({ providers: { [id]: { enabled: false } } });
    expect(relayState(id)).toBe('off');
    expect(output()).toContain(`${labels[id]}: ${STILL_OFF}`);
    expect(output()).not.toContain('saved routing block removal');

    const after = bytes(routing);
    await run(id, '--off');
    expect(process.exitCode).toBe(0);
    expect(bytes(routing)).toBe(after);
  });

  it.each(['agy', 'devin'] as const)('creates the %s block when the config has no providers', async id => {
    seed(routing, { port });
    expect(relayState(id)).toBe('auto');
    await run(id, '--off');
    expect(json(routing)).toEqual({ port, providers: { [id]: { enabled: false } } });
    expect(relayState(id)).toBe('off');
  });

  it('removes the zai block, and the relay then reports the route off', async () => {
    seed(routing, { port, providers: { zai: {} } });
    expect(relayState('zai')).toBe('configured');
    await run('zai', '--off');
    expect(process.exitCode).toBe(0);
    expect(json(routing)).toEqual({ port, providers: {} });
    expect(relayState('zai')).toBe('off');
    expect(output()).toContain('GLM: saved routing block removal.');
  });

  it.each(['agy', 'devin', 'zai'] as const)('writes the %s off with the proxy disabled when the config exists', async id => {
    disabled();
    seed(routing, { port, providers: { [id]: {} } });
    await run(id, '--off');
    expect(process.exitCode).toBe(0);
    expect(relayState(id)).toBe('off');
    expect(output()).toContain(`${labels[id]}: saved mode off.`);
    expect(output()).not.toMatch(/applies when the proxy is enabled|running relay/);
    // No refresh runs, so the off asks one time whether the relay accepts the written config.
    expect(doctor.runDoctorJson).toHaveBeenCalledOnce();
  });

  it.each([['agy', '--off'], ['devin', '--off'], ['agy', '--on'], ['devin', '--auto'], ['zai', '--off']] as const)(
    'saves only the mode for %s %s with the proxy disabled and no config', async (id, mode) => {
      disabled();
      await run(id, mode);
      expect(process.exitCode).toBe(0);
      expect(() => bytes(routing)).toThrow(/ENOENT/);
      expect(output()).toContain(`${labels[id]}: saved mode ${mode.slice(2)}; applies when the proxy is enabled.`);
    });

  // A running relay keeps its last accepted config while the file is absent, so no line says that the route is off.
  it.each(['agy', 'devin', 'zai'] as const)('saves only the mode for %s with the proxy on and no config', async id => {
    capable();
    await run(id, '--off');
    expect(process.exitCode).toBe(0);
    expect(() => bytes(routing)).toThrow(/ENOENT/);
    expect(json(override)).toMatchObject({ providers: { [id]: 'off' } });
    expect(output()).toContain(`${labels[id]}: saved mode off; applies at the next devflow proxy --enable.`);
    expect(output()).not.toMatch(/turned off|routing off|running relay/);
  });

  it('says that a running relay cannot be confirmed with the proxy disabled', async () => {
    disabled();
    seed(routing, { port });
    capable();
    await run('devin', '--off');
    expect(output()).toContain(unconfirmed);
  });

  it.each(['agy', 'devin', 'zai'] as const)('removes the %s off key on on and auto, also with the proxy disabled', async id => {
    disabled();
    for (const mode of ['--on', '--auto']) {
      seed(routing, `{ "port": ${port}, "providers": { "${id}": { ${kept}, "enabled": false }, "kimi": {} } }\n`);
      await run(id, mode);
      expect(process.exitCode).toBe(0);
      expect(bytes(routing)).toContain(kept);
      expect(json(routing)).toMatchObject({ providers: { [id]: { binaryPath: '/opt/a tool' }, kimi: {} } });
      expect(json(routing)).not.toHaveProperty(`providers.${id}.enabled`);
      expect(output()).toContain(`${labels[id]}: ${REMOVED_OFF}`);
    }
    seed(routing, { port, providers: { [id]: { enabled: false } } });
    await run(id, '--auto');
    expect(json(routing)).toEqual({ port, providers: {} });
    const after = bytes(routing);
    await run(id, '--auto');
    expect(process.exitCode).toBe(0);
    expect(bytes(routing)).toBe(after);
    expect(doctor.runDoctorJson).not.toHaveBeenCalled();
  });

  it.each([['--on'], ['--auto']] as const)('keeps enabled true on %s', async mode => {
    disabled();
    const source = `{ "providers": { "devin": { "enabled": true } } }\n`;
    seed(routing, source);
    await run('devin', mode);
    expect(bytes(routing)).toBe(source);
  });

  it.each([
    ['agy', '--on'], ['agy', '--auto'], ['devin', '--on'], ['devin', '--auto'],
  ] as const)('turns %s back on with %s and adds one block after proof', async (id, mode) => {
    seed(routing, { port, providers: { [id]: { enabled: false } } });
    seed(override, { version: 1, providers: { [id]: 'off' } });
    vi.mocked(doctor.runDoctorJson).mockImplementation(async (_, { configPath }) => {
      // Each check reads a config with no off key left.
      expect(readFileSync(configPath, 'utf8')).not.toContain('false');
      return provenDoctor();
    });
    capable();
    await run(id, mode);
    expect(process.exitCode).toBe(0);
    expect(json(routing)).toMatchObject({ providers: { [id]: {} } });
    expect(json(routing)).not.toHaveProperty(`providers.${id}.enabled`);
    expect(relayState(id)).toBe('configured');
    expect(occurrences(`${labels[id]}: ${REMOVED_OFF}`)).toBe(1);
    expect(occurrences(`${labels[id]}: saved routing block addition.`)).toBe(1);
    expect(output()).not.toContain('saved routing block removal');
  });

  it.each(['link', 'write error', 'changed', 'array block', 'providers null'])(
    'says that the provider is still on when the off write fails: %s', async kind => {
      let source = `{ "port": ${port}, "providers": { "devin": {} } }\n`;
      if (kind === 'array block') source = '{ "providers": { "devin": [] } }\n';
      if (kind === 'providers null') source = '{ "providers": null }\n';
      if (kind === 'link') {
        seed('target', source);
        symlinkSync(join(home, 'target'), join(home, routing));
      } else seed(routing, source);
      const write = atomic.writeFileAtomicExclusive;
      const other = `{ "port": ${port} }\n`;
      vi.spyOn(atomic, 'writeFileAtomicExclusive').mockImplementation(async (file, content, ...rest) => {
        if (file === join(home, routing) && kind === 'write error') throw new Error('fixture write failure');
        if (file === join(home, routing) && kind === 'changed') seed(routing, other);
        return write(file, content, ...rest);
      });
      await run('devin', '--off');
      expect(process.exitCode).toBe(1);
      expect(bytes(kind === 'link' ? 'target' : routing)).toBe(kind === 'changed' ? other : source);
      expect(output()).toContain('Devin is still on. Devflow could not write the routing config (');
      expect(output()).not.toContain(STILL_OFF);
      expect(output()).not.toContain('saved routing block');
      expect(json(override)).toEqual({ version: 1, providers: { devin: 'off' } });
    });

  it.each(['agy', 'devin', 'zai'] as const)('accepts an off for %s that a linked config already holds', async id => {
    const source = `{ "port": ${port}, "providers": { "agy": { "enabled": false }, "devin": { "enabled": false } } }\n`;
    seed('target', source);
    symlinkSync(join(home, 'target'), join(home, routing));
    await run(id, '--off');
    expect(process.exitCode).toBe(0);
    expect(bytes('target')).toBe(source);
    expect(output()).not.toContain('still on');
    expect(json(override)).toEqual({ version: 1, providers: { [id]: 'off' } });
  });

  it('refuses an off through a link when a user rule uses the provider', async () => {
    const source = JSON.stringify({ port, providers: { devin: { enabled: false } }, modelRedirects: { opus: { target: 'devin:model' } } });
    seed('target', source);
    symlinkSync(join(home, 'target'), join(home, routing));
    await run('devin', '--off');
    expect(process.exitCode).toBe(1);
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith('Your routing rule opus uses Devin. ' +
      'Remove or disable that rule, then run the command again. Devin is still off.');
    expect(() => bytes(override)).toThrow(/ENOENT/);
    expect(bytes('target')).toBe(source);
  });

  it.each([
    ['agy', '--on', {}], ['devin', '--auto', { devin: {} }], ['zai', '--on', { zai: {} }], ['zai', '--auto', {}],
  ] as const)('accepts %s %s when a linked config has no off setting to remove', async (id, mode, providers) => {
    const source = `${JSON.stringify({ port, providers })}\n`;
    seed('target', source);
    symlinkSync(join(home, 'target'), join(home, routing));
    await run(id, mode);
    expect(process.exitCode).toBe(0);
    expect(bytes('target')).toBe(source);
    expect(output()).not.toContain('could not write');
  });

  it.each([['off', { devin: { enabled: false } }], ['wrong', { devin: [] }]] as const)(
    'refuses on when the block of a linked config is %s', async (_, providers) => {
      const source = `${JSON.stringify({ port, providers })}\n`;
      seed('target', source);
      symlinkSync(join(home, 'target'), join(home, routing));
      await run('devin', '--on');
      expect(process.exitCode).toBe(1);
      expect(bytes('target')).toBe(source);
      expect(output()).toContain('Devflow could not write the routing config (linked-config).');
    });

  it.each(['agy', 'devin', 'zai'] as const)('keeps the config bytes and says %s is still on with the proxy disabled', async id => {
    disabled();
    const source = `{ "port": ${port}, "providers": { "${id}":   {} } }\n`;
    seed(routing, source);
    refuseConfigWrite();
    await run(id, '--off');
    expect(process.exitCode).toBe(1);
    expect(bytes(routing)).toBe(source);
    expect(output()).toContain(`${labels[id]} is still on. Devflow could not write the routing config (write-failed).`);
  });

  it.each(['agy', 'devin', 'zai'] as const)('says that %s is still on with the proxy disabled and an unreadable config', async id => {
    disabled();
    mkdirSync(join(home, routing), { recursive: true });
    await run(id, '--off');
    expect(process.exitCode).toBe(1);
    expect(output()).toContain(`${labels[id]} is still on.`);
  });

  it.each([['--on', true], ['--auto', false]] as const)('says that the route is still off when %s cannot write (proxy on: %s)',
    async (mode, enabled) => {
      seed('.devflow/proxy.json', { enabled, port });
      const source = `{ "port": ${port}, "providers": { "devin": { "enabled": false } } }\n`;
      seed(routing, source);
      const write = atomic.writeFileAtomicExclusive;
      vi.spyOn(atomic, 'writeFileAtomicExclusive').mockImplementation(async (file, content, ...rest) => {
        if (file === join(home, routing)) throw new Error('fixture write failure');
        return write(file, content, ...rest);
      });
      await run('devin', mode);
      expect(process.exitCode).toBe(1);
      expect(bytes(routing)).toBe(source);
      expect(output()).toContain('Devin is still off. Devflow could not write the routing config (write-failed).');
      expect(output()).not.toContain(REMOVED_OFF);
    });

  it('does not say still off when the failed on leaves no off setting', async () => {
    seed(routing, '{ "providers": { "devin": [] } }\n');
    await run('devin', '--on');
    expect(process.exitCode).toBe(1);
    expect(output()).toContain('Devflow could not write the routing config (invalid-config).');
    expect(output()).not.toContain('still off');
  });

  it.each(['agy', 'devin'] as const)('says that %s is still on when a user rule refuses the off', async id => {
    seed(routing, { modelRedirects: { opus: { target: `${id}:model` } } });
    const before = bytes(routing);
    await run(id, '--off');
    expect(process.exitCode).toBe(1);
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith(`Your routing rule opus uses ${labels[id]}. ` +
      `Remove or disable that rule, then run the command again. ${labels[id]} is still on.`);
    expect(bytes(routing)).toBe(before);
    expect(() => bytes(override)).toThrow(/ENOENT/);
  });

  it.each(['agy', 'devin', 'zai'] as const)('keeps a hand-written %s off through a refresh, and status says off', async id => {
    const block = `"${id}" : { "enabled" : false }`;
    seed(routing, `{ "port": ${port}, "providers": { ${block} } }\n`);
    seed(mapping, { version: 1, agents: {} });
    vi.mocked(doctor.runDoctorJson).mockResolvedValue(provenDoctor());
    capable();
    expect(await refreshProviderState(join(home, '.devflow'), {})).toBe('ok');
    expect(bytes(routing)).toContain(block);
    for (const other of ['agy', 'devin', 'zai'].filter(name => name !== id)) {
      expect(json(routing)).toHaveProperty(`providers.${other}`, {});
    }
    expect(readProviderState(join(home, '.devflow'))).toMatchObject({ kind: 'valid',
      value: { providers: expect.arrayContaining([expect.objectContaining({ id, active: false })]) } });
    await run(id);
    expect(output()).toContain(`${labels[id]}: mode off (config)`);
  });
});

const stillOnInRelay = (id: 'agy' | 'devin' | 'zai', label: string) =>
  `${label} is saved as off, but it is still on in the relay. To turn it off, run devflow proxy --provider ${id} --off again.`;
const RELAY_ON = 'still on in the relay';

/** Refuse each write of the live routing config until the returned spy is restored. */
function refuseConfigWrite() {
  const write = atomic.writeFileAtomicExclusive;
  return vi.spyOn(atomic, 'writeFileAtomicExclusive').mockImplementation(async (file, content, ...rest) => {
    if (file === join(home, routing)) throw new Error('fixture write failure');
    return write(file, content, ...rest);
  });
}
const savedOff = (...ids: string[]) => seed(override, { version: 1, providers: Object.fromEntries(ids.map(id => [id, 'off'])) });
const devflow = () => join(home, '.devflow');

describe('a saved off that the relay does not see', () => {
  beforeEach(() => {
    seed(mapping, { version: 1, agents: {} });
    capable();
    vi.mocked(doctor.runDoctorJson).mockResolvedValue(provenDoctor());
  });

  it('writes the off at the next refresh after a failed off write', async () => {
    seed(routing, { port, providers: { devin: {} } });
    const refused = refuseConfigWrite();
    await run('devin', '--off');
    expect(process.exitCode).toBe(1);
    expect(relayState('devin')).toBe('configured');
    refused.mockRestore();

    expect(await refreshProviderState(devflow(), {})).toBe('ok');
    expect(json(routing)).toHaveProperty('providers.devin', { enabled: false });
    expect(relayState('devin')).toBe('off');
  });

  it('writes only the key providers again, and reads the new base', async () => {
    seed(routing, { port, providers: { zai: {} } });
    savedOff('agy', 'devin', 'zai');
    expect(await refreshProviderState(devflow(), {})).toBe('ok');
    expect(json(routing)).toMatchObject({ providers: { agy: { enabled: false }, devin: { enabled: false }, zai: {} } });
    expect(readProviderState(devflow())).toMatchObject({ kind: 'valid', value: { providers: expect.arrayContaining([
      expect.objectContaining({ id: 'devin', active: false }), expect.objectContaining({ id: 'agy', active: false })]) } });
  });

  it('logs one line and goes on when it cannot write the off', async () => {
    const source = `{ "port": ${port}, "providers": {} }\n`;
    seed(routing, source);
    savedOff('devin');
    refuseConfigWrite();
    const log = vi.fn(async () => {});
    expect(await refreshProviderState(devflow(), {}, { log })).toBe('ok');
    expect(log.mock.calls.filter(call => String(call.at(1)).includes('saved off'))).toEqual([[devflow(),
      '[provider refresh] Cannot write a saved off into the routing config: devin (write-failed).']]);
    expect(doctor.runDoctorJson).toHaveBeenCalled();
    expect(output()).toBe('');
  });

  it('keeps the base that the caller gives', async () => {
    const source = `{ "port": ${port}, "providers": {} }\n`;
    seed(routing, source);
    savedOff('devin');
    const outcome = await withProxyUpdateLock(devflow(), { wait: 'none' }, handle => {
      const doctorResult = provenDoctor();
      if (!doctorResult.ok) throw new Error('Expected a valid fixture');
      return refreshLocked(handle, { doctorBase: proxy.readRoutingBase(devflow()), doctorResult: doctorResult.value, context: 'explicit' });
    });
    expect(outcome).toEqual({ ok: true, value: 'ok' });
    expect(json(routing)).not.toHaveProperty('providers.devin.enabled');
  });

  it('writes nothing while the refresh is throttled', async () => {
    seed(routing, { port, providers: {} });
    expect(await refreshProviderState(devflow(), {})).toBe('ok');
    savedOff('devin');
    const before = bytes(routing);
    expect(await refreshProviderState(devflow(), { ifStale: true })).toBe('fresh');
    expect(bytes(routing)).toBe(before);
  });

  it.each([['agy', 'Antigravity'], ['devin', 'Devin']] as const)('says that %s is still on in the relay', async (id, label) => {
    seed(routing, { port, providers: { [id]: {} } });
    savedOff(id);
    await run(id);
    expect(output()).toContain(`${label}: mode off (stored)`);
    expect(output()).toContain(stillOnInRelay(id, label));
    expect(output()).not.toContain('To turn it on');
  });

  it.each(['the config says off', 'the proxy is disabled', 'there is no config'])(
    'does not say that the relay keeps the provider on when %s', async kind => {
      if (kind !== 'there is no config') seed(routing, { port, providers: { devin: kind === 'the config says off' ? { enabled: false } : {} } });
      if (kind === 'the proxy is disabled') disabled();
      savedOff('devin');
      await run('devin');
      expect(output()).toContain('Devin: mode off');
      expect(output()).not.toContain(RELAY_ON);
    });

  it.each([['says off', { zai: { enabled: false } }], ['has no zai block', {}]])(
    'does not say that the relay keeps GLM on when the config %s', async (_name, providers) => {
      seed(routing, { port, providers });
      savedOff('zai');
      await run('zai');
      expect(output()).toContain('GLM: mode off');
      expect(output()).not.toContain(RELAY_ON);
    });

  it('says that GLM is still on in the relay after a failed off write', async () => {
    seed(routing, { port, providers: { zai: {} } });
    const refused = refuseConfigWrite();
    await run('zai', '--off');
    expect(process.exitCode).toBe(1);
    refused.mockRestore();
    vi.mocked(p.log.warn).mockClear();

    await run('zai');
    expect(p.log.warn).toHaveBeenCalledExactlyOnceWith(stillOnInRelay('zai', 'GLM'));
  });
});

describe('the refusal for a user rule names the present state', () => {
  const refusal = (id: string, label: string, state: string) => `Your routing rule opus uses ${label}. ` +
    `Remove or disable that rule, then run the command again. ${label} is still ${state}.`;

  it.each([
    ['agy', 'Antigravity', { enabled: false }, 'off'], ['devin', 'Devin', { enabled: false }, 'off'],
    ['zai', 'GLM', {}, 'on'], ['zai', 'GLM', { enabled: false }, 'off'], ['zai', 'GLM', undefined, 'off'],
  ] as const)('%s (%s) with the block %j is still %s', async (id, label, block, state) => {
    seed(routing, { providers: block === undefined ? {} : { [id]: block }, modelRedirects: { opus: { target: `${id}:model` } } });
    const before = bytes(routing);
    await run(id, '--off');
    expect(process.exitCode).toBe(1);
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith(refusal(id, label, state));
    expect(bytes(routing)).toBe(before);
  });
});

describe('the Antigravity sign-in step', () => {
  const step = 'If a request fails: Sign in to the Antigravity CLI, then open a new session.';
  const report = (state: string) => seed(snapshot, { schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
    relayCapable: true, providers: [{ id: 'agy', state, expiresAt: null, renewable: false, active: true }] });

  it.each(['win32', 'darwin'] as const)('gives the sign-in step only on a supported platform (%s)', async platform => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    seed(routing, { port, providers: { agy: {} } });
    report('installed');
    await run('agy');
    const status = expect.stringMatching(/^Antigravity: mode auto \(default\), installed, sign-in not checked \(\d+s ago\)$/);
    expect(vi.mocked(p.log.info).mock.calls.flat()).toEqual(platform === 'win32'
      ? ['External model routing does not work on Windows. Routing stays off.', status]
      : [status, step]);
  });

  it.each(['not proven', 'off', 'a change of mode'])('is not shown when the route is %s', async kind => {
    seed(routing, { port, providers: { agy: {} } });
    report(kind === 'not proven' ? 'unknown' : 'installed');
    if (kind === 'off') savedOff('agy');
    await run('agy', ...(kind === 'a change of mode' ? ['--on'] : []));
    expect(output()).not.toContain('If a request fails');
  });
});

// A running relay that refuses a changed config keeps its last good config, so the file alone proves no off.
describe('an off that the running relay does not take', () => {
  const names = { agy: 'Antigravity', devin: 'Devin', zai: 'GLM', kimi: 'Kimi' } as const;
  type Id = keyof typeof names;
  const config = () => join(home, routing);
  const log = () => join(home, '.devflow/logs/proxy.log');
  const again = (id: Id) => `then run devflow proxy --provider ${id} --off again.`;
  const refused = (id: Id) => `${names[id]} is still on. The relay refuses the routing config ${config()}. ` +
    `Repair that file (cause in ${log()}), ${again(id)}`;
  const notTaken = (id: Id) => `${names[id]} is still on. The running relay did not take the change in ${config()}. ` +
    `Check that file and ${log()}, ${again(id)}`;
  const cannotStart = () => `The relay refuses the routing config ${config()}, so it cannot start with that file. ` +
    `Repair that file (cause in ${log()}).`;
  const reportsOff = (id: Id) => `${names[id]}: the running relay reports the route as off.`;
  const NEXT_RELOAD = 'applies this change at its next reload';
  const bad = (id: Id) => `{ "port": ${port}, "unknownKey": true, "providers": { "${id}": {} } }\n`;

  const refuse = () => vi.mocked(doctor.runDoctorJson).mockResolvedValue({ ok: false, error: 'config-error' });
  const relay = (id: Id, state: 'on' | 'off') => ({ ok: true as const, value: {
    version: doctor.PINNED_RELAY_VERSION, relayClass: 'capable' as const, pid: 1, nonce: 'a'.repeat(32),
    health: { providers: [{ id, configured: true, state }] } } });
  const running = (id: Id, state: 'on' | 'off') => vi.mocked(identity.verifyRelayIdentity).mockResolvedValue(relay(id, state));

  function expectStillOn(line: string) {
    expect(process.exitCode).toBe(1);
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith(line);
    for (const success of [STILL_OFF, 'saved routing block', 'Turned off', NEXT_RELOAD, unconfirmed, 'reports the route as off']) {
      expect(output()).not.toContain(success);
    }
  }

  beforeEach(() => {
    seed(mapping, { version: 1, agents: {} });
    // Status looks for the listener of a relay that has no PID record.
    bindPid.mockReturnValue({ stdout: '', code: 1 });
  });
  afterEach(() => { bindPid.mockReset(); });

  it.each(['agy', 'devin'] as const)('says that %s is still on when the relay refuses the config', async id => {
    seed(routing, bad(id));
    refuse();
    running(id, 'on');
    await run(id, '--off');
    expectStillOn(refused(id));
    expect(json(override)).toMatchObject({ providers: { [id]: 'off' } });
    expect(json(routing)).toHaveProperty(`providers.${id}.enabled`, false);
  });

  it.each(['zai', 'kimi'] as const)('says that %s is still on when the relay refuses the block removal', async id => {
    seed(routing, bad(id));
    refuse();
    capable();
    await run(id, '--off');
    expectStillOn(refused(id));
  });

  it.each(['devin', 'zai'] as const)('says that %s is still on with the proxy disabled and a relay that runs', async id => {
    disabled();
    seed(routing, bad(id));
    refuse();
    capable();
    await run(id, '--off');
    expectStillOn(refused(id));
  });

  it('counts a relay with an unreadable health reply as one that can run', async () => {
    seed(routing, bad('devin'));
    refuse();
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: false, error: 'unreadable' });
    await run('devin', '--off');
    expectStillOn(refused('devin'));
  });

  it('says that Devin is still on when an accepted config leaves the live state on', async () => {
    seed(routing, { port, providers: { devin: {} } });
    running('devin', 'on');
    await run('devin', '--off');
    expectStillOn(notTaken('devin'));
  });

  it.each([['--enable', true], ['--disable', false]] as const)(
    'says that Devin is still on with no config and a relay that runs (%s)', async (command, enabled) => {
      seed('.devflow/proxy.json', { enabled, port });
      running('devin', 'on');
      await run('devin', '--off');
      expectStillOn(`Devin is still on. The running relay keeps its last config, because ${config()} does not exist. ` +
        `Run devflow proxy ${command}, ${again('devin')}`);
      expect(() => bytes(routing)).toThrow(/ENOENT/);
    });

  it.each([['on', true], ['disabled', false]] as const)('says plainly that the relay reports the route off (proxy %s)', async (_, enabled) => {
    seed('.devflow/proxy.json', { enabled, port });
    seed(routing, { port, providers: { devin: {} } });
    running('devin', 'off');
    await run('devin', '--off');
    expect(process.exitCode).toBe(0);
    expect(output()).toContain(`Devin: ${STILL_OFF}\n${reportsOff('devin')}`);
    expect(output()).not.toContain(NEXT_RELOAD);
    expect(output()).not.toContain(unconfirmed);
    expect(p.log.warn).not.toHaveBeenCalled();
  });

  it('reads the health again until the relay reports the route off', async () => {
    // With the proxy disabled no refresh reads the health, so each read here is from the off check.
    disabled();
    seed(routing, { port, providers: { devin: {} } });
    running('devin', 'off');
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValueOnce(relay('devin', 'on'))
      .mockResolvedValueOnce({ ok: false, error: 'unreadable' }).mockResolvedValueOnce(relay('devin', 'on'));
    await run('devin', '--off');
    expect(process.exitCode).toBe(0);
    expect(output()).toContain(reportsOff('devin'));
    expect(identity.verifyRelayIdentity).toHaveBeenCalledTimes(4);
  });

  it.each([['on', true], ['disabled', false]] as const)('names the refused config when no relay runs (proxy %s)', async (_, enabled) => {
    seed('.devflow/proxy.json', { enabled, port });
    seed(routing, bad('devin'));
    refuse();
    await run('devin', '--off');
    expect(process.exitCode).toBe(0);
    expect(p.log.warn).toHaveBeenCalledExactlyOnceWith(cannotStart());
    expect(p.log.error).not.toHaveBeenCalled();
  });

  it('names the refused config when the relay already reports the route off', async () => {
    seed(routing, bad('devin'));
    refuse();
    running('devin', 'off');
    await run('devin', '--off');
    expect(process.exitCode).toBe(0);
    expect(output()).toContain(reportsOff('devin'));
    expect(p.log.warn).toHaveBeenCalledExactlyOnceWith(cannotStart());
  });

  const notTakenStatus = (id: 'agy' | 'devin', advice: string) => `${names[id]} is saved as off, but it is still on in the relay. ${advice}`;
  const repair = (id: 'agy' | 'devin') => `The relay did not take ${config()}. Repair that file, ${again(id)}`;

  it.each(['agy', 'devin'] as const)('status and the %s query name the repair when the relay keeps a written off on', async id => {
    seed(routing, { port, providers: { [id]: { enabled: false } } });
    seed(override, { version: 1, providers: { [id]: 'off' } });
    running(id, 'on');
    await run(id);
    expect(p.log.warn).toHaveBeenCalledExactlyOnceWith(notTakenStatus(id, repair(id)));
    vi.mocked(p.log.info).mockClear();
    for (const option of proxyCommand.options) proxyCommand.setOptionValue(option.attributeName(), undefined);
    await proxyCommand.parseAsync(['--status'], { from: 'user' });
    expect(output()).toContain(`${names[id]}: routing on, mode off (config)`);
    expect(output()).toContain(notTakenStatus(id, repair(id)));
    expect(output()).not.toContain(`${names[id]} is turned off`);
  });

  it.each([['--enable', true], ['--disable', false]] as const)(
    'the query keeps a relay that runs on with no config (%s)', async (command, enabled) => {
      seed('.devflow/proxy.json', { enabled, port });
      seed(override, { version: 1, providers: { devin: 'off' } });
      running('devin', 'on');
      await run('devin');
      expect(p.log.warn).toHaveBeenCalledExactlyOnceWith(notTakenStatus('devin',
        `The relay keeps its last config, because ${config()} does not exist. Run devflow proxy ${command}.`));
    });

  it('the query reads no health for a provider that is not off', async () => {
    seed(routing, { port, providers: {} });
    running('devin', 'on');
    await run('devin');
    expect(identity.verifyRelayIdentity).not.toHaveBeenCalled();
    expect(p.log.warn).not.toHaveBeenCalled();
  });
});

describe('a refused off names the file, the cause and the present state', () => {
  const file = () => join(home, override);
  const unreadable = () => `Cannot read the saved provider settings in ${file()} (invalid). No change was made.`;
  const unsaved = () => `Cannot save the provider settings in ${file()} (override-io). No change was made.`;
  const refuseSave = () => {
    const write = atomic.writeFileAtomicExclusive;
    vi.spyOn(atomic, 'writeFileAtomicExclusive').mockImplementation(async (target, content, ...rest) => {
      if (target === file()) throw new Error('fixture write failure');
      return write(target, content, ...rest);
    });
  };

  it.each([
    ['devin', { devin: {} }, 'Devin is still on.'], ['agy', {}, 'Antigravity is still on.'],
    ['devin', { devin: { enabled: false } }, 'Devin is still off.'], ['zai', { zai: {} }, 'GLM is still on.'],
    ['zai', {}, 'GLM is still off.'], ['kimi', { kimi: {} }, 'Kimi is still on.'], ['codex', {}, 'Codex is still on.'],
  ] as const)('%s with the providers %j: %s', async (id, providers, state) => {
    seed(routing, { port, providers });
    seed(override, 'not json');
    await run(id, '--off');
    expect(process.exitCode).toBe(1);
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith(`${unreadable()} ${state}`);
    expect(bytes(override)).toBe('not json');

    rmSync(file());
    vi.mocked(p.log.error).mockClear();
    refuseSave();
    await run(id, '--off');
    expect(process.exitCode).toBe(1);
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith(`${unsaved()} ${state}`);
  });

  it('says that the provider is still on when the running relay says so, against a written off', async () => {
    seed(routing, { port, providers: { devin: { enabled: false } } });
    seed(override, 'not json');
    vi.mocked(identity.verifyRelayIdentity).mockResolvedValue({ ok: true, value: { version: doctor.PINNED_RELAY_VERSION,
      relayClass: 'capable', health: { providers: [{ id: 'devin', state: 'on' }] } } });
    await run('devin', '--off');
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith(`${unreadable()} Devin is still on.`);
  });

  it.each(['--on', '--auto'])('adds no state to a refused %s', async mode => {
    seed(override, 'not json');
    await run('devin', mode);
    expect(p.log.error).toHaveBeenCalledExactlyOnceWith(unreadable());
  });
});

describe('the removed Cursor route', () => {
  const gone = 'External model routing no longer offers Cursor or Composer. To use Grok, install Grok Build, sign in with grok, then choose Grok in devflow agents, or run devflow agents --set <agent> --model grok:grok.';

  it.each([[['cursor']], [['cursor', '--on']], [['cursor', '--off']], [['cursor', '--auto']]])(
    'refuses --provider %j, changes no file and says what to choose', async args => {
      seed(routing, '{"providers":{"cursor":{}}}\n');
      await run(...args);
      expect(process.exitCode).toBe(1);
      expect(output()).toContain(gone);
      expect(bytes(routing)).toBe('{"providers":{"cursor":{}}}\n');
      expect(() => bytes(override)).toThrow(/ENOENT/);
      expect(doctor.runDoctorJson).not.toHaveBeenCalled();
    });

  it.each([
    { kind: 'composer', args: ['--model', 'composer'] },
    { kind: 'a cursor: name', args: ['--model', 'cursor:grok'] },
    { kind: 'the provider flag', args: ['--model', 'grok', '--provider', 'cursor'] },
    { kind: 'the provider flag with a Claude name', args: ['--model', 'opus', '--provider', 'cursor'] },
    { kind: 'the provider flag alone', args: ['--provider', 'cursor'] },
  ])('agents refuses $kind, changes no file and says what to choose', async ({ args }) => {
    pin('sonnet');
    const before = [bytes(mapping), bytes(agent)];
    for (const option of agentsCommand.options) agentsCommand.setOptionValue(option.attributeName(), undefined);
    process.exitCode = 0;
    await agentsCommand.parseAsync(['--set', 'explore', ...args], { from: 'user' });
    expect(process.exitCode).toBe(1);
    expect(output()).toContain(gone);
    expect([bytes(mapping), bytes(agent)]).toEqual(before);
    expect(models.getExternalModelsCached).not.toHaveBeenCalled();
  });

  const fallbackGone = 'External model routing no longer offers Cursor or Composer. A fallback can use Codex or Kimi. Grok cannot be a fallback.';

  it.each(['composer', 'cursor:composer', 'cursor:grok-4.5', 'sol, composer', 'cursor:'])(
    'agents refuses --fallback %j with no cached model list and changes no file', async fallback => {
      pin('sonnet');
      const before = [bytes(mapping), bytes(agent)];
      for (const option of agentsCommand.options) agentsCommand.setOptionValue(option.attributeName(), undefined);
      process.exitCode = 0;
      await agentsCommand.parseAsync(['--set', 'explore', '--fallback', fallback], { from: 'user' });
      expect(process.exitCode).toBe(1);
      expect(p.log.error).toHaveBeenCalledExactlyOnceWith(fallbackGone);
      expect([bytes(mapping), bytes(agent)]).toEqual(before);
      expect(models.getExternalModelsCached).not.toHaveBeenCalled();
    });

  it('names each provider that can be a fallback', () => {
    const able = Object.values(ROUTING_PROVIDERS).filter(row => row.fallback).map(row => row.label);
    expect(fallbackGone).toContain(`can use ${able.join(' or ')}.`);
    expect(ROUTING_PROVIDERS.grok.fallback).toBe(false);
  });

  it.each(['off', 'on'] as const)('reads a saved cursor %s and routing still starts', async mode => {
    const saved = `{ "version": 1, "providers": { "cursor": "${mode}" } }\n`;
    seed(routing, '{ "providers": {} }\n');
    seed(override, saved);
    seed(mapping, { version: 1, agents: {} });
    const dir = join(home, '.devflow');
    expect(readOverride(dir)).toEqual({ kind: 'valid', map: { cursor: mode } });
    const relay = { ok: true, value: { version: doctor.PINNED_RELAY_VERSION, relayClass: 'capable', pid: 1, nonce: 'a'.repeat(32) } } as const;
    expect(await refreshProviderState(dir, {}, { verifyIdentity: async () => relay })).toBe('ok');
    expect(bytes(override)).toBe(saved);
    expect(json(routing)).not.toHaveProperty('providers.cursor');
  });
});

describe('the Grok names', () => {
  /** The rows of the pinned relay: a family name with a bare line, and a version with only the qualified line. */
  const rows = [
    modelRow('grok', 'grok', { resolvedId: 'grok-4.7', billing: 'unknown' }),
    modelRow('grok', 'grok-4.7', { bareName: null, modelLine: 'grok:grok-4.7', billing: 'unknown' }),
  ];

  it.each(['grok:grok', 'grok'])('agents accepts --model %s and saves the Grok pair', async model => {
    pin('sonnet');
    vi.mocked(models.getExternalModelsCached).mockReturnValue(modelCatalog(rows));
    vi.mocked(proxy.resolveProxyBin).mockResolvedValue({ ok: true,
      value: { binPath: '/fixture/relay.js', npxWarning: false, version: doctor.PINNED_RELAY_VERSION } });
    for (const option of agentsCommand.options) agentsCommand.setOptionValue(option.attributeName(), undefined);
    process.exitCode = 0;
    await agentsCommand.parseAsync(['--set', 'explore', '--model', model], { from: 'user' });
    expect(process.exitCode).toBe(0);
    expect(json(mapping)).toMatchObject({ agents: { explore: { model: 'grok', provider: 'grok' } } });
  });
});
