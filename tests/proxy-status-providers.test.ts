import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as p from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { providerSetupLines, type RoutingProviderId } from '../src/core/routing-providers.js';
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
  seedFile('.devflow/manifest.json', JSON.stringify(makeManifest()));
  if (!existsSync(join(home, '.devflow/proxy.json'))) {
    seedFile('.devflow/proxy.json', JSON.stringify({ enabled: true, port: 49200 }));
  }
  if (providers !== null) seedFile('.devflow/proxy-routing.json', JSON.stringify({ port: 4141, providers }));
  const { proxyCommand } = await import('../src/cli/commands/proxy.js');
  await proxyCommand.parseAsync(['--status'], { from: 'user' });
  return vi.mocked(p.log.info).mock.calls.map(([message]) => String(message));
}

function hint(enabled: readonly RoutingProviderId[]): string {
  return providerSetupLines(new Set(enabled)).join('\n');
}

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

describe('proxy --status provider hint (D-PROVIDER-SETUP-HINT)', () => {
  it('shows stored and default modes, even when a block is still present for an off', async () => {
    seedFile('.devflow/proxy.json', JSON.stringify({ enabled: true, port: 49200 }));
    seedFile('.devflow/proxy-providers.json', JSON.stringify({ version: 1, providers: { kimi: 'off', gemini: 'on' } }));
    const output = (await statusInfo({ kimi: {}, cursor: {} })).join('\n');
    expect(output).toContain('Kimi: routing off, mode off (stored)');
    expect(output).toContain('Gemini: routing off, mode on (stored)');
    expect(output).toContain('Cursor: routing on, mode auto (default)');
    expect(output).toContain('Codex: routing on, mode auto (default)');
    expect(output).toContain('devflow proxy --provider kimi --on');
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
    expect(output).toMatch(/Codex: routing on, mode auto \(default\), signed out .*stale/);
    expect(output).toContain('Gemini: routing off, mode auto (default), sign-in status unavailable');
    expect(output).toContain('Provider check: pending');
    expect(readFileSync(file, 'utf8')).toBe(state);
  });

  it('names every opt-in provider and the steps when only Codex is on', async () => {
    const info = await statusInfo({ codex: {} });

    expect(info).toContain(hint(['codex']));
    expect(info.join('\n')).not.toMatch(/proxy-routing\.json|proxy --disable, then|allowPaidModels/);
    expect(process.exitCode).toBe(0);
  });

  it('names the same providers when the routing config does not exist', async () => {
    const info = await statusInfo(null);

    expect(info).toContain(hint(['codex']));
  });

  it('names only the providers that are still off', async () => {
    const info = await statusInfo({ codex: {}, kimi: {} });

    expect(info).toContain(hint(['codex', 'kimi']));
    expect(info.join('\n')).toContain('Gemini turns on at the next routing check');
    expect(info.join('\n')).toContain('Cursor turns on at the next routing check');
    expect(info.join('\n')).not.toContain('Kimi turns on at the next routing check');
  });

  it('prints no provider hint when every opt-in provider is on', async () => {
    const info = await statusInfo({ codex: {}, kimi: {}, gemini: {}, cursor: {} });

    expect(info.join('\n')).not.toContain('turns on at the next routing check');
  });
});
