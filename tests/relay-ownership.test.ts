import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as identity from '../src/core/relay-identity.js';
import { proveOwnedRelay } from '../src/core/relay-ownership.js';

const pid = 42;
const port = 49152;
const nonce = 'a'.repeat(32);
const version = '0.14.0';
const validHealth = { name: 'subswitch', pid, nonce, version };
const pidRecord = `${pid}\n"/fixture/routing.json"\n`;

function healthReply(body: object) {
  const verify = identity.verifyRelayIdentity;
  return vi.spyOn(identity, 'verifyRelayIdentity').mockImplementation(port => verify(port, {
    probeTcp: async () => 'connected',
    httpGet: async () => ({ ok: true, value: JSON.stringify(body) }),
  }));
}

describe('read-only relay ownership proof', () => {
  let dir: string;
  let pidPath: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'devflow-relay-ownership-'));
    pidPath = join(dir, 'proxy.pid');
    await writeFile(pidPath, pidRecord);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it('returns bound identity when the recorded PID, health and socket owner agree', async () => {
    healthReply(validHealth);
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);

    expect(await proveOwnedRelay(pidPath, port, async () => pid)).toEqual({
      ok: true, value: { kind: 'bound', pid, nonce, version },
    });
    expect(signal.mock.calls).toEqual([[pid, 0]]);
    await expect(readFile(pidPath, 'utf8')).resolves.toBe(pidRecord);
    await expect(readdir(dir)).resolves.toEqual(['proxy.pid']);
  });

  it('proves handover ownership from the live listener without process.kill', async () => {
    healthReply(validHealth);
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    expect(await proveOwnedRelay(pidPath, port, async () => pid, 'listener-only')).toEqual({
      ok: true, value: { kind: 'bound', pid, nonce, version },
    });
    expect(signal).not.toHaveBeenCalled();
  });

  it.each([
    ['legacy health', { name: 'subswitch' }],
    ['a different health PID', { ...validHealth, pid: pid + 1 }],
    ['an invalid version', { ...validHealth, version: '0.14.0-rc.1' }],
  ])('proves the port owner but does not bind session fields with %s', async (_name, body) => {
    healthReply(body);
    vi.spyOn(process, 'kill').mockReturnValue(true);
    expect(await proveOwnedRelay(pidPath, port, async () => pid)).toEqual({ ok: true, value: { kind: 'port-owner', pid } });
  });

  it.each([null, pid + 1])('refuses ownership when the socket owner probe returns %s', async listeningPid => {
    healthReply(validHealth);
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    expect(await proveOwnedRelay(pidPath, port, async () => listeningPid)).toEqual({ ok: false, error: 'identity-unconfirmed' });
    expect(signal.mock.calls).toEqual([[pid, 0]]);
    await expect(readFile(pidPath, 'utf8')).resolves.toBe(pidRecord);
  });

  it('refuses a foreign listener even if it reports the recorded PID', async () => {
    healthReply({ ...validHealth, name: 'other' });
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    expect(await proveOwnedRelay(pidPath, port, async () => pid)).toEqual({ ok: false, error: 'identity-unconfirmed' });
    expect(signal.mock.calls).toEqual([[pid, 0]]);
  });

  it('reports a dead PID without removing its file', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => { throw new Error('process is not alive'); });
    expect(await proveOwnedRelay(pidPath, port, async () => pid)).toEqual({ ok: false, error: 'dead-pid' });
    await expect(readFile(pidPath, 'utf8')).resolves.toBe(pidRecord);
  });

  it('reports a missing PID without probing a process', async () => {
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    expect(await proveOwnedRelay(join(dir, 'absent.pid'), port, async () => pid)).toEqual({ ok: false, error: 'no-pid' });
    expect(signal).not.toHaveBeenCalled();
  });
});
