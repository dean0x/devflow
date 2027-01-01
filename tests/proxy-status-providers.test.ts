import { modelCatalog, modelRow } from './fixtures/model-catalog.js';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import * as p from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeManifest } from './helpers.js';

vi.mock('net', async (importOriginal) => {
  const net = await importOriginal<typeof import('node:net')>();
  return {
    ...net,
    createConnection: vi.fn(() => {
      const socket = new net.Socket();
      queueMicrotask(() => socket.destroy(new Error('Fixture: port closed')));
      return socket;
    }),
  };
});

vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  note: vi.fn(),
  log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn(), message: vi.fn() })),
}));

let home: string;
let previousExitCode: typeof process.exitCode;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  home = mkdtempSync(join(tmpdir(), 'proxy-status-providers-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'));
  previousExitCode = process.exitCode;
  process.exitCode = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = previousExitCode;
  rmSync(home, { recursive: true, force: true });
});

function seedFile(relative: string, contents: string) {
  const file = join(home, relative);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, contents, { mode: 0o600 });
}

async function statusInfo(providers: Record<string, unknown> | null): Promise<string[]> {
  if (!existsSync(join(home, '.devflow/manifest.json'))) {
    seedFile('.devflow/manifest.json', JSON.stringify(makeManifest()));
  }
  if (!existsSync(join(home, '.devflow/proxy.json'))) {
    seedFile('.devflow/proxy.json', JSON.stringify({ enabled: true, port: 49200 }));
  }
  if (providers !== null) seedFile('.devflow/proxy-routing.json', JSON.stringify({ port: 4141, providers }));
  const { proxyCommand } = await import('../src/cli/commands/proxy.js');
  await proxyCommand.parseAsync(['--status'], { from: 'user' });
  return vi.mocked(p.log.info).mock.calls.map(([message]) => String(message));
}

it.each(['win32', 'linux'] as const)('reports proxy status on %s with the saved switches on', async platform => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
  const manifest = makeManifest();
  seedFile('.devflow/manifest.json', JSON.stringify({ ...manifest, features: { ...manifest.features, proxy: true } }));
  seedFile('.devflow/proxy-providers.json', '{"version":1,"providers":{"kimi":"off"}}');
  seedFile('.devflow/proxy-provider-state.json', JSON.stringify({ schema: 1, resultAt: Date.now(),
    checkStatus: 'pending', pendingSince: Date.now(), providers: [] }));
  seedFile('.devflow/agent-models.json', '{"version":1,"agents":{}}');
  const identity = await import('../src/core/relay-identity.js');
  vi.spyOn(identity, 'verifyRelayIdentity').mockResolvedValue({ ok: false, error: 'absent' });

  const lines = (await statusInfo({})).map(stripVTControlCharacters);
  const notes = vi.mocked(p.note).mock.calls.flat().map(String);
  const warnings = vi.mocked(p.log.warn).mock.calls.flat().map(String);
  expect(lines[0]).toBe(platform === 'win32'
    ? 'External model routing does not work on Windows. Routing stays off.'
    : 'Feature: enabled (port 49200)');
  expect(lines).toContain('Provider check: pending.');
  expect(lines).toContain('Process: down');
  const output = [...lines, ...notes, ...warnings].join('\n');
  if (platform === 'win32') {
    expect(output).not.toMatch(/\benabled\b|--enable|--on|use devflow agents to configure/);
    expect(lines).toContain('External-mapped agents: none');
  } else {
    expect(output).toContain('Kimi is turned off. To turn it on, run devflow proxy --provider kimi --on.');
    expect(output).toContain('devflow proxy --enable');
    expect(lines).toContain('External-mapped agents: none — use devflow agents to configure');
  }
  expect(process.exitCode).toBe(0);
});

it.each([true, false])('reports a live relay on Windows without advice to enable (PID file: %s)', async recorded => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  const identity = await import('../src/core/relay-identity.js');
  vi.spyOn(identity, 'verifyRelayIdentity').mockResolvedValue({ ok: true,
    value: { relayClass: 'capable', version: '0.15.0', pid: process.pid, nonce: 'a'.repeat(32),
      health: { providers: [{ id: 'agy', state: 'on' }] } } });
  if (recorded) seedFile('.devflow/proxy.pid', String(process.pid));
  seedFile('.devflow/proxy-providers.json', '{"version":1,"providers":{"agy":"off"}}');
  seedFile('.devflow/proxy-relay-upgrade.json', JSON.stringify({ pair: { running: '0.15.0', installed: '0.16.0' },
    state: 'failed', at: Date.now(), reason: 'config-invalid' }));

  const lines = await statusInfo(null);
  const warnings = vi.mocked(p.log.warn).mock.calls.flat().map(String);
  const notes = vi.mocked(p.note).mock.calls.flat().map(String);
  const output = stripVTControlCharacters([...lines, ...warnings, ...notes].join('\n'));
  expect(output).toContain(recorded ? `Process: running (pid ${process.pid})` : 'A relay answers on port 49200.');
  expect(warnings).toContain('The relay update failed: the relay config is not valid.');
  expect(output).toContain('Antigravity is saved as off, but it is still on in the relay.');
  expect(output).toContain('devflow proxy --disable');
  expect(output).not.toMatch(/Feature state drift|\benabled\b|--enable|--provider agy --off/);
});

it('warns when the listener accepts a connection but sends no health reply', async () => {
  const net = await vi.importActual<typeof import('node:net')>('net');
  const healthRead = vi.fn();
  const server = createServer(socket => {
    socket.setTimeout(2_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('data', () => {
      healthRead();
      socket.destroy();
    });
  });
  try {
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    seedFile('.devflow/proxy.json', JSON.stringify({ enabled: false, port: address.port }));
    vi.mocked(createConnection).mockImplementationOnce(net.createConnection);

    const info = await statusInfo(null);

    expect(healthRead).toHaveBeenCalledOnce();
    const message = `Process: cannot verify the listener on port ${address.port}`;
    const warnings = vi.mocked(p.log.warn).mock.calls.flat().map(String);
    expect(warnings).toContain(message);
    const processLines = [...info, ...warnings].filter(line => line.startsWith('Process:'));
    expect(processLines).toEqual([message]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it.each([
  ['config-invalid', 'the relay config is not valid'],
  ['config-unchecked', 'Devflow cannot check the relay config'],
] as const)('reports the saved %s reason for the live relay', async (reason, message) => {
  const identity = await import('../src/core/relay-identity.js');
  const probe = vi.spyOn(identity, 'verifyRelayIdentity').mockResolvedValue({ ok: true,
    value: { relayClass: 'capable', version: '0.15.0', pid: 123, nonce: 'a'.repeat(32) } });
  seedFile('.devflow/proxy-relay-upgrade.json', JSON.stringify({ pair: { running: '0.15.0', installed: '0.16.0' },
    state: 'failed', at: Date.now(), reason }));
  try {
    await statusInfo(null);
    const upgradeWarnings = vi.mocked(p.log.warn).mock.calls.flat().map(String)
      .filter(line => line.startsWith('The relay update failed:'));
    expect(upgradeWarnings).toEqual([`The relay update failed: ${message}.`]);
  } finally { probe.mockRestore(); }
});

it.each(['on', 'claimed', 'Codex off', 'routing off'] as const)('shows the picture disclosure only for an available Codex route (%s)', async scenario => {
  const manifest = makeManifest();
  seedFile('.devflow/manifest.json', JSON.stringify({ ...manifest, features: { ...manifest.features, proxy: true } }));
  seedFile('.devflow/proxy.json', JSON.stringify({ enabled: scenario !== 'routing off', port: 49200 }));
  seedFile('.devflow/proxy-provider-state.json', JSON.stringify({ schema: 1, relayCapable: true, resultAt: Date.now(),
    checkStatus: 'ok', pendingSince: null,
    providers: [{ id: 'codex', state: 'signed_in', expiresAt: null, renewable: false, active: true }] }));
  if (scenario === 'Codex off') seedFile('.devflow/proxy-providers.json', '{"version":1,"providers":{"codex":"off"}}');
  const folder = join(home, '.devflow', '.proxy-notice-seen');
  const claim = join(folder, 'codex-pictures-v1');
  if (scenario === 'claimed') mkdirSync(claim, { recursive: true, mode: 0o700 });

  const lines = await statusInfo(null);

  expect(lines.filter(line => line.includes('send pictures to OpenAI'))).toEqual(scenario === 'on' || scenario === 'claimed'
    ? ['Requests that use a Codex model or fallback send pictures to OpenAI.'] : []);
  expect(existsSync(folder)).toBe(scenario === 'claimed');
});

describe('proxy --status provider hint (D-PROVIDER-SETUP-HINT)', () => {
  it('shows stored and default modes, even when a block is still present for an off', async () => {
    seedFile('.devflow/proxy.json', JSON.stringify({ enabled: true, port: 49200 }));
    const modes = '{ "version": 1, "providers": { "kimi": "off", "gemini": "on" } }\n';
    seedFile('.devflow/proxy-providers.json', modes);
    const output = (await statusInfo({ kimi: {}, gemini: {}, cursor: {} })).join('\n');
    expect(output).toContain('Kimi: routing off, mode off (stored), provisioned yes, authorized no');
    expect(output).toContain('Gemini: routing off, mode never (policy), provisioned no, authorized no');
    expect(readFileSync(join(home, '.devflow', 'proxy-providers.json'), 'utf8')).toBe(modes);
    expect(JSON.parse(readFileSync(join(home, '.devflow', 'proxy-routing.json'), 'utf8')).providers).toHaveProperty('gemini', {});
    expect(output).not.toContain('Cursor');
    expect(output).toContain('Codex: routing off, mode auto (default), provisioned not required, authorized no');
    expect(output).toContain('devflow proxy --provider kimi --on');
  });

  it('counts an authorized route but not a mismatched row', async () => {
    seedFile('.devflow/proxy-provider-state.json', JSON.stringify({ schema: 1, relayCapable: true, resultAt: Date.now(),
      checkStatus: 'ok', pendingSince: null,
      providers: [{ id: 'devin', state: 'signed_in', expiresAt: null, renewable: false, active: true }] }));
    seedFile('.devflow/agent-models.json', JSON.stringify({ version: 1, agents: {
      code: { model: 'devin:opus', provider: 'devin' },
      review: { model: 'devin:swe', provider: 'codex', fallback: ['devin:opus'] },
    } }));
    const output = stripVTControlCharacters((await statusInfo({ devin: {} })).join('\n'));
    expect(output).toContain('Devin: routing on');
    expect(output.split('\n').filter(line => line.startsWith('External-mapped agents:')))
      .toEqual(['External-mapped agents: 1']);
  });

  it('shows Kimi off after the provider command saves off and removes its block', async () => {
    await statusInfo({ kimi: {} });
    const { proxyCommand } = await import('../src/cli/commands/proxy.js');
    const runtime = await import('../src/core/proxy-state.js');
    vi.spyOn(runtime, 'resolveProxyBin').mockResolvedValueOnce({ ok: false, error: 'missing runtime' });
    proxyCommand.setOptionValue('status', undefined);
    await proxyCommand.parseAsync(['--provider', 'kimi', '--off'], { from: 'user' });
    expect(process.exitCode).toBe(0);
    proxyCommand.setOptionValue('provider', undefined);
    proxyCommand.setOptionValue('off', undefined);
    vi.mocked(p.log.info).mockClear();
    const output = (await statusInfo(null)).join('\n');
    expect(output).toContain('Kimi: routing off, mode off (stored)');
    vi.restoreAllMocks();
  });

  it('reports an unreadable mode and makes no setup suggestion for that provider', async () => {
    seedFile('.devflow/proxy.json', JSON.stringify({ enabled: true, port: 49200 }));
    seedFile('.devflow/proxy-providers.json', '{');
    const output = (await statusInfo(null)).join('\n');
    expect(output).toContain('Kimi: routing off, mode unknown (unreadable)');
    expect(output).not.toContain('turns on at the next routing check');
  });
  it('does not inspect Codex sign-in outside the routing cache, even during an update', async () => {
    const credentialPath = join(home, '.codex', 'auth.json');
    mkdirSync(credentialPath, { recursive: true });
    const lockHolder = `${process.pid} ${'a'.repeat(32)}`;
    seedFile('.devflow/.proxy-update.lock/holder', lockHolder);
    seedFile('.devflow/.proxy-doctor.json', '{}');
    const output = await statusInfo(null);
    expect(readFileSync(join(home, '.devflow/.proxy-update.lock/holder'), 'utf8')).toBe(lockHolder);
    expect(readFileSync(join(home, '.devflow/.proxy-doctor.json'), 'utf8')).toBe('{}');
    expect(output.join('\n')).not.toContain('Codex auth');
    expect(vi.mocked(p.log.warn).mock.calls.flat().join('\n')).not.toContain('Codex auth');
  });
  it('shows cached provider states and leaves the snapshot unchanged', async () => {
    const state = JSON.stringify({ schema: 1, resultAt: Date.now() - 120_000, checkStatus: 'pending', pendingSince: Date.now(),
      providers: [{ id: 'codex', state: 'signed_out', expiresAt: null, renewable: false, active: true }], });
    seedFile('.devflow/proxy-provider-state.json', state);
    const file = join(home, '.devflow', 'proxy-provider-state.json');
    const output = (await statusInfo(null)).join('\n');
    expect(output).toMatch(/Codex: routing off, mode auto \(default\), provisioned not required, authorized no, signed out \(\d+s ago\)/);
    expect(output).toContain('Gemini: routing off, mode never (policy), provisioned no, authorized no, sign-in status unavailable');
    expect(output).toContain('Provider check: pending');
    expect(readFileSync(file, 'utf8')).toBe(state);
  });

  it.each([{ codex: {} }, null])('does not suggest provider on without stored off', async blocks => {
    const text = (await statusInfo(blocks)).join('\n');
    expect(text).not.toMatch(/^Gemini: (?:sign-in|To sign in)/m);
    expect(text).toContain('Kimi: sign-in status unavailable.');
    expect(text).not.toContain('--on');
  });

  it('shows the sign-in command with unknown or signed-out rows', async () => {
    seedFile('.devflow/proxy-provider-state.json', JSON.stringify({ schema: 1, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
      providers: [
        { id: 'kimi', state: 'unknown', expiresAt: null, renewable: false, active: true },
        { id: 'codex', state: 'signed_out', expiresAt: null, renewable: false, active: false },
      ] }));
    const text = (await statusInfo({ kimi: {} })).join('\n');
    expect(text).toContain('Kimi: sign-in status unknown. Devflow shows Kimi models after a check confirms sign-in: kimi login.');
    expect(text).toContain('Codex: To sign in, run codex login.');
    expect(text).not.toContain('--on');
  });

  it.each([
    ['gemini:gemini-test', ['Your routing rule sonnet targets Gemini, which is not available.']],
    ['together:together-test', []],
  ] as const)('reports warnings for an enabled user rule with target %s', async (target, warnings) => {
    const manifest = makeManifest();
    seedFile('.devflow/manifest.json', JSON.stringify({ ...manifest, features: { ...manifest.features, proxy: true } }));
    seedFile('.devflow/proxy-routing.json', JSON.stringify({ modelRedirects: { sonnet: { enabled: true, target } } }));
    const identity = await import('../src/core/relay-identity.js');
    vi.spyOn(identity, 'verifyRelayIdentity').mockResolvedValueOnce({ ok: false, error: 'absent' });

    await statusInfo(null);

    expect(vi.mocked(p.log.warn).mock.calls.map(([line]) => line)).toEqual(warnings);
  });

  it('prints the fallback warning after provider setup lines', async () => {
    seedFile('.devflow/proxy-provider-state.json', JSON.stringify({ schema: 1, resultAt: Date.now(),
      checkStatus: 'ok', pendingSince: null, ruleChangesSkipped: true,
      providers: [{ id: 'kimi', state: 'not_checked', active: false, expiresAt: null, renewable: false }] }));
    const info = vi.mocked(p.log.info).mockImplementation(() => {});
    const warn = vi.mocked(p.log.warn).mockImplementation(() => {});

    await statusInfo(null);

    const setup = info.mock.calls.findIndex(([line]) => String(line).includes('Kimi: sign-in status unavailable.'));
    const warning = warn.mock.calls.findIndex(([line]) => String(line) ===
      'Warning: Devflow skipped fallback rules. Affected agents stay on Claude.');
    expect(setup).toBeGreaterThanOrEqual(0);
    expect(warning).toBeGreaterThanOrEqual(0);
    expect(info.mock.invocationCallOrder[setup]).toBeLessThan(warn.mock.invocationCallOrder[warning] ?? -1);
  });

  it('excludes a signed-out catalog model and fallback despite a different provider label', async () => {
    const models = await import('../src/core/model-discovery.js');
    const catalog = vi.spyOn(models, 'getExternalModelsCached').mockReturnValue(
      modelCatalog([modelRow('codex', 'sol'), modelRow('kimi', 'kimi-model')]),
    );
    seedFile('.devflow/agent-models.json', JSON.stringify({ version: 1, agents: {
      explore: { model: 'sol' }, review: { provider: 'codex', model: 'kimi-model' },
      code: { fallback: ['kimi-model'] },
    } }));
    seedFile('.devflow/proxy-provider-state.json', JSON.stringify({ schema: 1, relayCapable: true,
      resultAt: Date.now(), checkStatus: 'ok', pendingSince: null, providers: [
        { id: 'codex', state: 'signed_in', active: true, expiresAt: null, renewable: false },
        { id: 'kimi', state: 'signed_out', active: true, expiresAt: null, renewable: false },
      ] }));

    try {
      const output = stripVTControlCharacters((await statusInfo({ kimi: {} })).join('\n'));
      expect(output).toContain('External-mapped agents: 1');
      expect(output).toContain('Codex: routing on, mode auto (default), provisioned not required, authorized yes, signed in');
      expect(output).toContain('Kimi: routing off, mode auto (default), provisioned yes, authorized no, signed out');
      expect(output).not.toContain('Fallbacks:');
    } finally { catalog.mockRestore(); }
  });

  it('counts a Claude fallback only if its target is in the catalog and authorized', async () => {
    const models = await import('../src/core/model-discovery.js');
    const catalog = vi.spyOn(models, 'getExternalModelsCached').mockReturnValue(modelCatalog([modelRow('codex', 'sol')]));
    seedFile('.devflow/agent-models.json', JSON.stringify({ version: 1, agents: {
      code: { model: 'sonnet', fallback: ['codex:sol'] }, docs: { fallback: ['codex:unknown'] },
    } }));
    seedFile('.devflow/proxy-provider-state.json', JSON.stringify({ schema: 1, relayCapable: true, resultAt: Date.now(),
      checkStatus: 'ok', pendingSince: null,
      providers: [{ id: 'codex', state: 'signed_in', active: true, expiresAt: null, renewable: false }] }));

    try {
      const output = stripVTControlCharacters((await statusInfo({})).join('\n'));
      expect(output).toContain('Fallbacks: 1 agent, 0 Devflow rules, 0 user rules.');
    } finally { catalog.mockRestore(); }
  });

  it('prints no provider hint when every opt-in provider is on', async () => {
    const info = await statusInfo({ codex: {}, kimi: {}, grok: {}, agy: {}, devin: {}, zai: {} });

    expect(info.join('\n')).not.toContain('turns on at the next routing check');
  });
});

it('prints no line about Antigravity, Devin or GLM for a user with none of them', async () => {
  const output = (await statusInfo({})).join('\n');
  expect(output).toContain('Kimi: routing off');
  expect(output).not.toMatch(/Antigravity|Devin|GLM/);
});

it('prints the line of a provider that has a routing block', async () => {
  const output = (await statusInfo({ devin: {} })).join('\n');
  expect(output).toContain('Devin: routing off');
  expect(output).not.toMatch(/Antigravity|GLM/);
});

const stateRows = (rows: readonly (readonly [string, string, boolean])[]) => seedFile('.devflow/proxy-provider-state.json',
  JSON.stringify({ schema: 1, relayCapable: true, resultAt: Date.now(), checkStatus: 'ok', pendingSince: null,
    providers: rows.map(([id, state, active]) => ({ id, state, expiresAt: null, renewable: false, active })) }));

it('says installed, sign-in not checked for Antigravity and never signed in', async () => {
  stateRows([['agy', 'installed', true]]);
  const status = stripVTControlCharacters((await statusInfo({ agy: {} })).join('\n'));
  expect(status).toMatch(/^Antigravity: routing on, .*authorized yes, installed, sign-in not checked \(\d+s ago\)$/m);

  const { proxyCommand } = await import('../src/cli/commands/proxy.js');
  proxyCommand.setOptionValue('status', undefined);
  vi.mocked(p.log.info).mockClear();
  await proxyCommand.parseAsync(['--provider', 'agy'], { from: 'user' });
  const shown = vi.mocked(p.log.info).mock.calls.map(([message]) => String(message)).join('\n');
  expect(shown).toMatch(/^Antigravity: mode auto \(default\), installed, sign-in not checked \(\d+s ago\)\n/);
  expect(status).not.toContain('If a request fails');
  expect(`${status}\n${shown}`).not.toContain('signed in');
});

it('says installed, sign-in not checked when Antigravity waits for its routing block', async () => {
  stateRows([['agy', 'installed', false]]);
  const output = (await statusInfo({})).join('\n');
  expect(output).toContain('Antigravity: installed, sign-in not checked. Devflow adds the routing block at the next check.');
  expect(output).not.toContain('signed in');
});

it('prints the same status when a check proved none of Antigravity, Devin and GLM', async () => {
  stateRows([]);
  const without = await statusInfo({});
  vi.mocked(p.log.info).mockClear();
  stateRows([['agy', 'not_checked', false], ['devin', 'signed_out', false], ['zai', 'not_checked', false]]);
  expect((await statusInfo(null)).join('\n')).toBe(without.join('\n'));
});

it.each([
  ['agy', 'Antigravity', 'installed'], ['devin', 'Devin', 'signed_in'], ['zai', 'GLM', 'signed_in'],
] as const)('says that %s is off, not on, when its block sets enabled false', async (id, label, state) => {
  stateRows([[id, state, true]]);
  const output = stripVTControlCharacters((await statusInfo({ [id]: { enabled: false } })).join('\n'));
  expect(output).toMatch(new RegExp(`^${label}: routing off, mode off \\(config\\), provisioned no, authorized no,`, 'm'));
  expect(output).toContain(`${label} is turned off. To turn it on, run devflow proxy --provider ${id} --on.`);
  expect(output).not.toMatch(new RegExp(`${label}: routing on|adds the routing block`));
});

it.each([
  ['no key', [['zai', 'signed_out', true]] as const, /^GLM: routing \w+, .*, no key \(\d+s ago\)$/m, 'GLM: Add a GLM API key to the macOS Keychain.'],
  ['a key', [['zai', 'signed_in', true]] as const, /^GLM: routing on, .*, key found \(\d+s ago\)$/m, null],
  ['no check yet', [] as const, /^GLM: routing off, .*, key status unavailable$/m, 'GLM: key status unknown. Devflow shows GLM models after a check finds the key.'],
])('speaks of a key on each GLM status line with %s', async (_name, rows, statusLine, setupLine) => {
  stateRows(rows);
  const output = stripVTControlCharacters((await statusInfo({ zai: {} })).join('\n'));

  expect(output).toMatch(statusLine);
  if (setupLine !== null) expect(output).toContain(setupLine);
  expect(output.split('\n').filter(line => line.startsWith('GLM')).join('\n')).not.toMatch(/sign|login/i);
});

it('keeps the status of a Kimi block that sets enabled false', async () => {
  const output = (await statusInfo({ kimi: { enabled: false } })).join('\n');
  expect(output).toMatch(/Kimi: routing \w+, mode auto \(default\), provisioned yes/);
});

it.each([['devin', 'Devin'], ['zai', 'GLM']])(
  'says that %s is still on in the relay when the config does not say off', async (id, label) => {
    seedFile('.devflow/proxy-providers.json', `{"version":1,"providers":{"${id}":"off"}}`);
    const lines = await statusInfo({ [id]: {} });
    expect(lines).toContainEqual(expect.stringMatching(
      new RegExp(`^${label}: routing on, mode off \\(stored\\), provisioned yes, authorized no,`)));
    expect(lines.join('\n')).toContain(`${label} is saved as off, but it is still on in the relay. ` +
      `To turn it off, run devflow proxy --provider ${id} --off again.`);
    expect(lines.join('\n')).not.toContain(`${label} is turned off.`);
  });

it.each(['the config says off', 'the proxy is disabled'])('shows Devin as off when %s', async kind => {
  seedFile('.devflow/proxy-providers.json', '{"version":1,"providers":{"devin":"off"}}');
  if (kind === 'the proxy is disabled') seedFile('.devflow/proxy.json', JSON.stringify({ enabled: false, port: 49200 }));
  const lines = await statusInfo({ devin: kind === 'the config says off' ? { enabled: false } : {} });
  expect(lines).toContainEqual(expect.stringMatching(/^Devin: routing off, mode off /));
  expect(lines.join('\n')).toContain('Devin is turned off.');
  expect(lines.join('\n')).not.toContain('still on in the relay');
});
