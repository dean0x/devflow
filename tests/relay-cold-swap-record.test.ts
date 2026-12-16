import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RelayProbe } from '../src/core/relay-identity.js';
import {
  RELAY_COLD_RETRY_MS, RELAY_COLD_WAITING_AGE_MS, RELAY_UPGRADE_FILE, RELAY_WAIT_NOTICE,
  describeRelayUpgrade, readRelayUpgradeAttempt, relayFailedNotice, relayUpgradeRecordText,
  type ColdSwapReason, type RelayUpgradeState,
} from '../src/core/relay-upgrade.js';
import { OLD_RELAY_NOTICE } from '../src/core/routing-providers.js';

const binPath = '/package/dist/cli.js';
const installed = { binPath, version: '0.15.1' };
const relay = (version: string, withIdentity = true): RelayProbe => ({ ok: true, value: {
  version, relayClass: 'identity', ...(withIdentity ? { pid: 321, nonce: 'c'.repeat(32) } : {}),
} });
const pair = { running: '0.14.0', installed: '0.15.1' };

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
