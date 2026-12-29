import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import * as identity from '../src/core/relay-identity.js';

const pid = 42;
const nonce = 'a'.repeat(32);

async function probe(health: object) {
  return identity.verifyRelayIdentity(49152, {
    probeTcp: async () => 'connected',
    httpGet: async () => ({ ok: true, value: JSON.stringify(health) }),
  });
}

describe('relay class', () => {
  it.each([
    ['0.14.0', 'identity'], ['0.14.1', 'identity'], ['0.15.0', 'identity'], ['0.15.1', 'identity'], ['0.17.0', 'identity'], ['0.18.0', 'identity'], ['0.19.0', 'capable'], ['1.0.0', 'capable'],
  ] as const)('classifies the proved listener at version %s as %s', async (version, relayClass) => {
    expect(await probe({ name: 'subswitch', version, pid, nonce })).toMatchObject({
      ok: true, value: { relayClass, version, pid, nonce },
    });
  });

  it.each([
    ['metadata without a PID', { name: 'subswitch', version: '0.14.0', nonce }, 'unreadable'],
    ['metadata without a nonce', { name: 'subswitch', version: '0.14.0', pid }, 'unreadable'],
    ['a noncanonical nonce', { name: 'subswitch', version: '0.14.0', pid, nonce: 'A'.repeat(32) }, 'unreadable'],
    ['a version below the floor', { name: 'subswitch', version: '0.13.9', pid, nonce }, 'old'],
    ['a missing version', { name: 'subswitch', pid, nonce }, 'old'],
  ] as const)('does not grant capability with %s', async (_name, health, relayClass) => {
    expect(await probe(health)).toMatchObject({ ok: true, value: { relayClass } });
  });

  it('rejects a different listener with otherwise valid version and identity fields', async () => {
    expect(await probe({ name: 'not-subswitch', version: '0.14.0', pid, nonce })).toEqual({ ok: false, error: 'foreign' });
  });

  it('classifies a proved listener between the identity floor and a later pin as identity only', () => {
    expect(identity.classifyRelayVersion('0.14.9', true, '0.15.0')).toBe('identity');
  });
});

it('asks the relay to close the health connection, so a probe leaves nothing open for the idle count', async () => {
  const seen: Array<string | undefined> = [];
  const server = createServer((req, res) => { seen.push(req.headers.connection); res.end('{}'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    expect(await identity.realHttpGet(`http://127.0.0.1:${port}/__subswitch/health`, 2_000)).toEqual({ ok: true, value: '{}' });
    expect(seen).toEqual(['close']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it('omits the restart line for an absent relay with the installed path', () => {
  expect(identity.relayRestartHint({ ok: false, error: 'absent' }, '/fixture', {
    binPath: '/fixture', version: '0.14.0',
  })).toBeUndefined();
});

it.each([
  ['missing version', {}], ['wrong version type', { version: 15 }],
  ['unparsable version', { version: '0.15' }], ['a version below the identity floor', { version: '0.13.9' }],
])('shows a hint, never restart, for health with %s', async (_label, fields) => {
  const running = await probe({ name: 'subswitch', pid, nonce, ...fields });
  expect(identity.relayRestartDecision(running, '/fixture', { binPath: '/fixture', version: '0.16.0' })).toBe('hint');
});

describe('cold swap decision', () => {
  const installed = { binPath: '/fixture', version: '0.16.0' };
  const running = (health: object) => probe({ name: 'subswitch', version: '0.14.9', pid, nonce, ...health });

  it('offers a cold swap for a proved relay below the handover floor', async () => {
    const relay = await running({});
    expect(identity.coldSwapCandidate(relay, '/fixture', installed, true)).toEqual({ pid, nonce, version: '0.14.9' });
    expect(identity.relayRestartDecision(relay, '/fixture', installed)).toBe('cold');
  });

  it.each([
    ['no PID', { pid: undefined }],
    ['no nonce', { nonce: undefined }],
    ['a version below the identity floor', { version: '0.13.9' }],
    ['a relay that supports handover', { version: '0.15.0' }],
    ['the installed version', { version: '0.16.0' }],
    ['a newer version', { version: '0.17.0' }],
  ])('keeps no cold swap for health with %s', async (_label, health) => {
    const relay = await running(health);
    expect(identity.coldSwapCandidate(relay, '/fixture', installed, true)).toBeUndefined();
  });

  it.each([
    ['another saved path', '/other', installed],
    ['no saved path', null, installed],
    ['no installed version', '/fixture', { binPath: '/fixture' }],
    ['no installed relay', '/fixture', undefined],
  ] as const)('keeps the plain hint for %s', async (_label, saved, runtime) => {
    const relay = await running({});
    expect(identity.coldSwapCandidate(relay, saved, runtime, true)).toBeUndefined();
    expect(identity.relayRestartDecision(relay, saved, runtime)).toBe('hint');
  });

  it('keeps the plain hint for a relay that runs on a config that Devflow does not own', async () => {
    const relay = await running({});
    expect(identity.coldSwapCandidate(relay, '/fixture', installed, false)).toBeUndefined();
    expect(identity.relayRestartDecision(relay, '/fixture', installed, 'none', false)).toBe('hint');
  });

  it('owns only the routing config in the Devflow folder', () => {
    expect(identity.ownsRoutingConfig('/dir', '/dir/proxy-routing.json')).toBe(true);
    expect(identity.ownsRoutingConfig('/dir', '/other/proxy-routing.json')).toBe(false);
    expect(identity.ownsRoutingConfig('/dir', null)).toBe(false);
  });

  it.each([
    ['none', 'cold'], ['waiting', 'wait'], ['busy', 'wait'], ['reserved', 'none'], ['failed', 'hint'], ['done', 'hint'],
  ] as const)('maps the attempt %s to %s', async (attempt, expected) => {
    const relay = await running({});
    expect(identity.relayRestartDecision(relay, '/fixture', installed, attempt)).toBe(expected);
  });

  it('keeps the handover decision for a relay at the handover floor', async () => {
    const relay = await running({ version: '0.15.0' });
    expect(identity.relayRestartDecision(relay, '/fixture', installed)).toBe('restart');
  });
});

describe('relay skew', () => {
  const eligible = {
    runningVersion: '0.14.9', installedVersion: '0.15.0', drainCapable: true,
    hasAttemptRecord: false, matchesInstalledPath: true,
  };

  it.each([
    ['equal version', { runningVersion: '0.15.0', drainCapable: false, hasAttemptRecord: true }, 'none'],
    ['newer version', { runningVersion: '0.100.0' }, 'none'],
    ['older version with all prerequisites', {}, 'restart'],
    ['version below the floor', { runningVersion: '0.13.9' }, 'hint'],
    ['no documented drain capability', { drainCapable: false }, 'hint'],
    ['attempt record for this version pair', { hasAttemptRecord: true }, 'hint'],
    ['different executable path', { matchesInstalledPath: false }, 'hint'],
    ['noncanonical running version', { runningVersion: '0.14.9-rc.1' }, 'hint'],
    ['missing running version', { runningVersion: null }, 'hint'],
    ['noncanonical installed version', { installedVersion: '0.015.0' }, 'hint'],
  ] as const)('decides skew for %s', (_name, change, expected) => {
    expect(identity.decideRelaySkew({ ...eligible, ...change })).toBe(expected);
  });
});
