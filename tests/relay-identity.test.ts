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
    ['0.14.0', 'identity'], ['0.14.1', 'identity'], ['0.15.0', 'identity'], ['0.15.1', 'capable'], ['1.0.0', 'capable'],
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

it('omits the restart line for an absent relay with the installed path', () => {
  expect(identity.relayRestartHint({ ok: false, error: 'absent' }, '/fixture', {
    binPath: '/fixture', version: '0.14.0',
  })).toBeUndefined();
});

it.each([
  ['missing version', {}], ['wrong version type', { version: 15 }],
  ['unparsable version', { version: '0.15' }], ['0.14.x', { version: '0.14.9' }],
])('shows a hint, never restart, for health with %s', async (_label, fields) => {
  const running = await probe({ name: 'subswitch', pid, nonce, ...fields });
  expect(identity.relayRestartDecision(running, '/fixture', { binPath: '/fixture', version: '0.16.0' })).toBe('hint');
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
