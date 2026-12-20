import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyRelayVersion, type InstalledRelay, type RelayProbe } from '../src/core/relay-identity.js';
import {
  RELAY_COLD_RETRY_MS, RELAY_COLD_WAITING_AGE_MS, RELAY_UPGRADE_FILE, RELAY_WAIT_NOTICE,
  describeRelayUpgrade, isVersionHold, readRelayUpgradeAttempt, relayFailedNotice, relayUpgradeRecordText,
  type ColdSwapReason, type RelayUpgradeState,
} from '../src/core/relay-upgrade.js';
import { OLD_RELAY_NOTICE } from '../src/core/routing-providers.js';

const binPath = '/package/dist/cli.js';
const installed = { binPath, version: '0.15.1' };
const relay = (version: string | null, withIdentity = true): RelayProbe => ({ ok: true, value: {
  version, relayClass: classifyRelayVersion(version, withIdentity), ...(withIdentity ? { pid: 321, nonce: 'c'.repeat(32) } : {}),
} });
const pair = { running: '0.14.0', installed: '0.15.1' };

const heldSteps = [
  'This step affects all Claude Code sessions on this computer.',
  'Replies in progress stop.',
  'New requests fail until the second command succeeds.',
  'If devflow did not start the relay, stop it first.',
  'Restart external model routing: devflow proxy --disable, then devflow proxy --enable.',
];

const holdCases: ReadonlyArray<readonly [string, RelayProbe, boolean]> = [
  ['an old relay', relay('0.13.0', false), true],
  ['an old relay with an invalid version', relay('0.14.0 unsafe', false), true],
  ['a relay with identity alone', relay('0.15.0'), true],
  ['a relay below the pin without identity', relay('0.14.0', false), true],
  ['a relay at the pin without identity', relay('0.15.1', false), false],
  ['a capable relay', relay('0.15.1'), false],
  ['an unreadable probe', { ok: false, error: 'unreadable' }, false],
  ['a foreign listener', { ok: false, error: 'foreign' }, false],
  ['an absent listener', { ok: false, error: 'absent' }, false],
];

it.each(holdCases)('classifies the version hold for %s', (_name, probe, expected) => {
  expect(isVersionHold(probe)).toBe(expected);
});

describe('cold swap record and messages', () => {
  let dir: string;
  const now = 1_800_000_000_000;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'relay-cold-record-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const saved = () => ({ binPath, configPath: join(dir, 'proxy-routing.json') });
  const save = (text: string, mode = 0o600) => writeFileSync(join(dir, RELAY_UPGRADE_FILE), text, { mode });
  const saveState = (state: RelayUpgradeState, at: number, reason?: ColdSwapReason) =>
    save(relayUpgradeRecordText(pair, state, at, reason));

  it('shows the waiting message for an old relay that has no attempt yet', () => {
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), installed, now)).toEqual({ decision: 'cold', notice: RELAY_WAIT_NOTICE });
  });

  it('keeps the plain hint for an old relay without PID and nonce', () => {
    expect(describeRelayUpgrade(dir, relay('0.14.0', false), saved(), installed, now))
      .toEqual({ decision: 'hint', notice: OLD_RELAY_NOTICE });
  });

  it.each([
    ['another config path', join('/elsewhere', 'proxy-routing.json')],
    ['no config path', null],
  ])('keeps the plain hint for a relay with %s', (_name, configPath) => {
    expect(describeRelayUpgrade(dir, relay('0.14.0'), { binPath, configPath }, installed, now))
      .toEqual({ decision: 'hint', notice: OLD_RELAY_NOTICE });
  });

  it.each(['waiting', 'busy'] as const)('shows the waiting message while the record says %s', state => {
    saveState(state, now - 1_000);
    expect(readRelayUpgradeAttempt(dir, relay('0.14.0'), installed, now)).toBe(state);
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), installed, now)).toEqual({ decision: 'wait', notice: RELAY_WAIT_NOTICE });
  });

  it.each([
    ['cold', relay('0.14.0'), '0.14.0', false],
    ['wait', relay('0.14.0'), '0.14.0', true],
    ['restart', relay('0.15.0'), '0.15.0', false],
    ['hint', relay('0.14.0', false), '0.14.0', false],
  ] as const)('shows the held parts and keeps the %s decision', (decision, probe, version, hasWaitRecord) => {
    if (hasWaitRecord) saveState('waiting', now - 1_000);
    const parts = [`External agents held: 2 (relay ${version}; need 0.15.1 or newer).`, ...heldSteps];
    expect(describeRelayUpgrade(dir, probe, saved(), installed, now, 2))
      .toEqual({ decision, notice: parts.join(' '), parts });
  });

  it('puts the failed reason first and omits the status command', () => {
    saveState('failed', now - 1_000, 'stop-failed');
    const parts = ['The relay update failed: the old relay did not stop.',
      'External agents held: 2 (relay 0.14.0; need 0.15.1 or newer).', ...heldSteps];
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), installed, now, 2))
      .toEqual({ decision: 'hint', notice: parts.join(' '), parts, reason: 'stop-failed' });
  });

  const noCommandCases: ReadonlyArray<readonly [string, InstalledRelay | undefined]> = [
    ['no installation', undefined],
    ['no installed version', { binPath }],
    ['an invalid installed version', { binPath, version: '0.15.1 invalid' }],
    ['an installed version below the pin', { binPath, version: '0.15.0' }],
  ];
  it.each(noCommandCases)('omits commands with %s', (_name, runtime) => {
    const notice = 'External agents held: 2 (relay 0.14.0; need 0.15.1 or newer).';
    expect(describeRelayUpgrade(dir, relay('0.14.0', false), saved(), runtime, now, 2))
      .toEqual({ decision: 'hint', notice, parts: [notice] });
  });

  it('uses fixed words for an invalid live version', () => {
    const notice = 'External agents held: 999 or more (older relay; need 0.15.1 or newer).';
    expect(describeRelayUpgrade(dir, relay('0.14.0 unsafe', false), saved(), undefined, now, 999))
      .toEqual({ decision: 'hint', notice, parts: [notice] });
  });

  it.each([0, 1000, 1.5])('keeps the old wait message with a count of %s', count => {
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), installed, now, count))
      .toEqual({ decision: 'cold', notice: RELAY_WAIT_NOTICE });
  });

  it('shows no notice for a current reservation even with a positive count', () => {
    saveState('reserved', now - 1_000);
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), installed, now, 2))
      .toEqual({ decision: 'none', notice: undefined });
  });

  it('keeps the old restart notice when a capable relay has a newer installation', () => {
    expect(describeRelayUpgrade(dir, relay('0.15.1'), saved(), { binPath, version: '0.16.0' }, now, 2))
      .toEqual({ decision: 'restart', notice: OLD_RELAY_NOTICE });
  });

  it('counts a claim older than the wait plus its margin as busy at its own time', () => {
    saveState('waiting', now - RELAY_COLD_WAITING_AGE_MS - 1);
    expect(readRelayUpgradeAttempt(dir, relay('0.14.0'), installed, now)).toBe('busy');
  });

  it('allows a new attempt once a busy record is one hour old, not before', () => {
    saveState('busy', now - RELAY_COLD_RETRY_MS + 1);
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), installed, now).decision).toBe('wait');
    saveState('busy', now - RELAY_COLD_RETRY_MS);
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), installed, now).decision).toBe('cold');
  });

  it('ignores a waiting or busy record once the relay runs another version', () => {
    saveState('busy', now - 1_000);
    expect(readRelayUpgradeAttempt(dir, relay('0.15.1'), installed, now)).toBe('none');
  });

  it.each([
    ['lsof-unavailable', 'The relay update failed: Devflow cannot count the open requests. Run devflow proxy --status.'],
    ['stop-failed', 'The relay update failed: the old relay did not stop. Run devflow proxy --status.'],
    ['start-failed', 'The relay update failed: the new relay did not start. Run devflow proxy --status.'],
    ['owner-changed', 'The relay update failed: the relay changed during the update. Run devflow proxy --status.'],
    ['config-invalid', 'The relay update failed: the relay config is not valid. Run devflow proxy --status.'],
    ['pid-unsaved', 'The relay update failed: Devflow cannot save the new relay PID. Run devflow proxy --status.'],
  ] as const)('names the reason %s in the failed message and blocks a second attempt', (reason, text) => {
    saveState('failed', now - 1_000, reason);
    expect(relayFailedNotice(reason)).toBe(text);
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), installed, now)).toEqual({ decision: 'hint', notice: text, reason });
  });

  it('keeps the manual restart text for a failed record without a reason', () => {
    saveState('failed', now - 1_000);
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), installed, now)).toEqual({ decision: 'hint', notice: OLD_RELAY_NOTICE });
  });

  it.each(['done', 'failed'] as const)('allows no new attempt for a pair that is %s', state => {
    saveState(state, now - 2 * RELAY_COLD_RETRY_MS);
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), installed, now).decision).toBe('hint');
  });

  it('allows a new attempt for a new installed version', () => {
    saveState('failed', now - 1_000, 'stop-failed');
    expect(describeRelayUpgrade(dir, relay('0.14.0'), saved(), { binPath, version: '0.16.0' }, now).decision).toBe('cold');
  });

  it.each([
    ['a reason on a state that is not failed', JSON.stringify({ pair, state: 'busy', at: now - 1, reason: 'stop-failed' })],
    ['an unknown reason', JSON.stringify({ pair, state: 'failed', at: now - 1, reason: 'other' })],
  ])('treats a record with %s as failed', (_name, text) => {
    save(text);
    expect(readRelayUpgradeAttempt(dir, relay('0.14.0'), installed, now)).toBe('failed');
  });

  it('keeps a record from an earlier release readable', () => {
    save(JSON.stringify({ pair: { running: '0.15.0', installed: '0.16.0' }, state: 'done', at: now - 5 }));
    expect(readRelayUpgradeAttempt(dir, relay('0.15.0'), { binPath, version: '0.16.0' }, now)).toBe('done');
  });

  it('keeps every record under the 512 byte limit', () => {
    const longest = relayUpgradeRecordText({ running: '9999.9999.9999', installed: '9999.9999.9999' }, 'failed', now, 'lsof-unavailable');
    expect(Buffer.byteLength(longest)).toBeLessThanOrEqual(512);
  });
});
