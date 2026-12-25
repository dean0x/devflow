import { join } from 'node:path';
import { sameRoutingEntry } from './proxy-state.js';
import { proxySwapWaitOptions, withProxySpawnLock, withProxyUpdateLock, type ProxyUpdateLock } from './proxy-update-lock.js';
import type { OwnFileRead } from './read-own-file.js';
import { coldSwapCandidate, ownsRoutingConfig, type ColdSwapRelay } from './relay-identity.js';
import { parseRelayPid, realCountRelayConnections, RELAY_PID_POLICY, relayStartRecord, type ConnectionCount } from './relay-ownership.js';
import {
  attemptFor, configCheckReason, parseRecord, RECORD_POLICY, RELAY_COLD_WAIT_MAX_MS, RELAY_COLD_WAITING_AGE_MS, RELAY_UPGRADE_DEADLINE_MS,
  RELAY_UPGRADE_FILE, realDeps, relayUpgradeRecordText, retryConfigReason, sameUpgradeConfig,
  type ColdSwapReason, type RelayUpgradeDeps, type RelayUpgradeState, type Target,
} from './relay-upgrade.js';

/**
 * @D-RELAY-COLD-SWAP A relay below 0.15.0 has no handover and no in-flight count. Its stop cuts open streams.
 * So Devflow swaps it only in an idle moment, in two phases:
 *   A. No update lock. Claim the attempt, then poll the relay's inbound connections until three polls in a row show none.
 *   B. Under the update and spawn locks. Recheck everything, stop the proved PID, start the installed relay, verify it.
 * Any doubt before the stop leaves the old relay up. After a failed config check, a later refresh checks again before it waits.
 */
const IDLE_POLL_MS = 5_000;
const IDLE_POLLS_REQUIRED = 3;
const MAX_IDLE_POLLS = RELAY_COLD_WAIT_MAX_MS / IDLE_POLL_MS + IDLE_POLLS_REQUIRED + 1;
const STOP_POLL_MS = 250;
const TERM_POLLS = 32;
const KILL_POLLS = 8;
const START_ATTEMPTS = 2;
const VERIFY_POLL_MS = 100;

export type StartResult = { readonly ok: true; readonly pid?: number } | { readonly ok: false };
export type ColdSwapOutcome = 'done' | 'failed' | 'busy' | 'skipped';
export interface ColdSwapClaim {
  readonly relay: ColdSwapRelay;
  readonly target: Target;
  /** The exact bytes of the waiting record. Only a record with these bytes is this attempt's claim. */
  readonly record: string;
  readonly at: number;
  /** The config that a retry checked before its wait. The swap accepts only this file and does not check it again. */
  readonly checkedConfig?: OwnFileRead;
}

export interface ColdSwapDeps extends Pick<RelayUpgradeDeps, 'readState' | 'resolveBin' | 'identify' | 'proveOwner' | 'listeningPid' |
  'doctorFree' | 'readFile' | 'readConfig' | 'validConfig' | 'removeRecord' | 'writeFile' | 'now' | 'sleep' | 'log'> {
  readonly takeUpdateLock: typeof withProxyUpdateLock;
  readonly takeSpawnLock: typeof withProxySpawnLock<ColdSwapOutcome>;
  readonly wallNow: () => number;
  readonly countConnections: (pid: number, port: number) => Promise<ConnectionCount>;
  readonly signal: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => void;
  readonly isAlive: (pid: number) => boolean;
  /** Start the installed relay on the target port. The CLI layer owns the launcher. */
  readonly startRelay: (target: Target) => Promise<StartResult>;
}

export function realColdSwapDeps(startRelay: ColdSwapDeps['startRelay']): ColdSwapDeps {
  return {
    readState: realDeps.readState, resolveBin: realDeps.resolveBin, identify: realDeps.identify, proveOwner: realDeps.proveOwner,
    listeningPid: realDeps.listeningPid, doctorFree: realDeps.doctorFree, readFile: realDeps.readFile, readConfig: realDeps.readConfig,
    validConfig: realDeps.validConfig, removeRecord: realDeps.removeRecord, writeFile: realDeps.writeFile,
    now: realDeps.now, sleep: realDeps.sleep, log: realDeps.log,
    takeUpdateLock: withProxyUpdateLock, takeSpawnLock: withProxySpawnLock, wallNow: Date.now,
    countConnections: (pid, port) => realCountRelayConnections(pid, port),
    signal: (pid, signal) => { try { process.kill(pid, signal); } catch { /* The process is gone, or it is not ours to signal. */ } },
    isAlive: pid => {
      try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
    },
    startRelay,
  };
}

const say = (deps: ColdSwapDeps, dir: string, message: string) => deps.log(dir, `[relay upgrade] ${message}`);
const pairOf = (claim: ColdSwapClaim) => ({ running: claim.relay.version, installed: claim.target.version });

/** Replace the claim under a short update-lock hold, and only while the record still holds the claim's bytes. */
async function settleClaim(dir: string, deps: ColdSwapDeps, claim: ColdSwapClaim, state: RelayUpgradeState, reason?: ColdSwapReason): Promise<boolean> {
  const recordPath = join(dir, RELAY_UPGRADE_FILE);
  const result = await deps.takeUpdateLock(dir, proxySwapWaitOptions(), async handle => {
    const prior = deps.readFile(recordPath, RECORD_POLICY);
    if (prior.kind !== 'ok' || !prior.bytes.equals(Buffer.from(claim.record))) return false;
    return deps.writeFile(recordPath, relayUpgradeRecordText(pairOf(claim), state, deps.wallNow(), reason), { exactMode: 0o600 },
      () => handle.stillHeld() && sameRoutingEntry(prior, deps.readFile(recordPath, RECORD_POLICY)));
  });
  return result.ok && result.value;
}

/**
 * Give the claim back so a later session can try again. The wait for the lock is as long as the swap refresh waits:
 * a claim that is not given back blocks the pair until it ages.
 */
export async function releaseColdSwapClaim(dir: string, claim: ColdSwapClaim, deps: ColdSwapDeps): Promise<void> {
  const recordPath = join(dir, RELAY_UPGRADE_FILE);
  await deps.takeUpdateLock(dir, proxySwapWaitOptions(), async handle => {
    const prior = deps.readFile(recordPath, RECORD_POLICY);
    if (prior.kind !== 'ok' || !prior.bytes.equals(Buffer.from(claim.record))) return;
    await deps.removeRecord(recordPath, () => handle.stillHeld() && sameRoutingEntry(prior, deps.readFile(recordPath, RECORD_POLICY)));
  });
}

/** The relay process is alive, and no other process took its port. An unknown listener does not count as a change. */
async function relayKeepsPort(relay: ColdSwapRelay, port: number, deps: ColdSwapDeps): Promise<boolean> {
  if (!deps.isAlive(relay.pid)) return false;
  const listener = await deps.listeningPid(port);
  return listener === null || listener === relay.pid;
}

/** A relay that is alive but shows no LISTEN entry for its port is not the relay that was checked. */
const countFailureReason = (error: 'lsof-unavailable' | 'no-listener'): ColdSwapReason => error === 'no-listener' ? 'owner-changed' : 'lsof-unavailable';

/**
 * @D-RELAY-COLD-SWAP Phase A. Hold no lock while waiting. Return the claim once the relay stayed idle for three polls.
 * Return undefined when there is nothing to swap, when this pair already has an attempt, or when the wait ended.
 */
export async function waitForIdleRelay(dir: string, deps: ColdSwapDeps): Promise<ColdSwapClaim | undefined> {
  const state = await deps.readState(dir, true);
  if (!state.ok || !state.value.enabled) return undefined;
  const { port, binPath, configPath } = state.value;
  const [probe, installed] = await Promise.all([deps.identify(port), deps.resolveBin()]);
  const runtime = installed.ok ? installed.value : undefined;
  const relay = coldSwapCandidate(probe, binPath, runtime, ownsRoutingConfig(dir, configPath));
  if (relay === undefined || binPath === null || runtime?.version === undefined || configPath === null) return undefined;
  const target: Target = { port, binPath, configPath, version: runtime.version };
  const recordPath = join(dir, RELAY_UPGRADE_FILE);
  const claimed = await deps.takeUpdateLock(dir, { wait: 'none' }, async (handle): Promise<ColdSwapClaim | undefined> => {
    const prior = deps.readFile(recordPath, RECORD_POLICY);
    const at = deps.wallNow();
    const attempt = parseRecord(prior, at);
    const pair = { running: relay.version, installed: target.version };
    const previousFailure = retryConfigReason(attempt, pair.running, pair.installed);
    let checkedConfig: OwnFileRead | undefined;
    const stillCurrent = () => handle.stillHeld() && sameRoutingEntry(prior, deps.readFile(recordPath, RECORD_POLICY)) &&
      (checkedConfig === undefined || sameUpgradeConfig(checkedConfig, deps.readConfig(dir)));
    if (previousFailure !== undefined) {
      checkedConfig = deps.readConfig(dir);
      const config = checkedConfig.kind === 'ok' ? await deps.validConfig(target, checkedConfig.bytes) : 'unavailable';
      if (config !== true) {
        const reason = configCheckReason(config);
        if (reason !== previousFailure && stillCurrent()) {
          await deps.writeFile(recordPath, relayUpgradeRecordText(pair, 'failed', at, reason), { exactMode: 0o600 }, stillCurrent);
        }
        return undefined;
      }
    } else if (attemptFor(attempt, pair.running, pair.installed, at) !== 'none') return undefined;
    const record = relayUpgradeRecordText(pair, 'waiting', at);
    const saved = await deps.writeFile(recordPath, record, { exactMode: 0o600 }, stillCurrent);
    return saved ? { relay, target, record, at, ...(checkedConfig === undefined ? {} : { checkedConfig }) } : undefined;
  });
  if (!claimed.ok || claimed.value === undefined) return undefined;
  const claim = claimed.value;
  await say(deps, dir, 'Waiting for an idle relay.');

  const started = deps.now();
  let idle = 0;
  for (let poll = 0; poll < MAX_IDLE_POLLS; poll++) {
    const count = await deps.countConnections(relay.pid, port);
    if (!count.ok) {
      if (!await relayKeepsPort(relay, port, deps)) {
        await releaseColdSwapClaim(dir, claim, deps);
        await say(deps, dir, 'The relay changed during the wait.');
        return undefined;
      }
      const reason = countFailureReason(count.error);
      await settleClaim(dir, deps, claim, 'failed', reason);
      await say(deps, dir, reason === 'owner-changed' ? 'The relay does not hold the port. The relay stays.' : 'Cannot count the open requests. The relay stays.');
      return undefined;
    }
    idle = count.value === 0 ? idle + 1 : 0;
    if (idle >= IDLE_POLLS_REQUIRED) return claim;
    if (deps.now() - started >= RELAY_COLD_WAIT_MAX_MS) break;
    await deps.sleep(IDLE_POLL_MS);
  }
  await settleClaim(dir, deps, claim, 'busy');
  await say(deps, dir, 'The relay stayed busy. The next attempt comes in one hour.');
  return undefined;
}

/** The relay that was proved still answers with its PID and nonce, and still holds the port. */
async function isProvedRelay(relay: ColdSwapRelay, port: number, deps: ColdSwapDeps): Promise<boolean> {
  const probe = await deps.identify(port);
  return probe.ok && probe.value.pid === relay.pid && probe.value.nonce === relay.nonce && await deps.listeningPid(port) === relay.pid;
}

/**
 * Signal only the proved PID. Escalate to SIGKILL only while that PID still answers as the proved relay and holds the port.
 * A relay that closed its port has stopped serving, so the stop is complete without a further signal.
 */
async function stopRelay(relay: ColdSwapRelay, port: number, stillHeld: () => boolean, deps: ColdSwapDeps): Promise<boolean> {
  const { pid } = relay;
  const stopped = async (polls: number): Promise<boolean> => {
    for (let poll = 0; poll < polls; poll++) {
      await deps.sleep(STOP_POLL_MS);
      if (!deps.isAlive(pid)) return true;
    }
    return await deps.listeningPid(port) === null;
  };
  if (!stillHeld()) return false;
  deps.signal(pid, 'SIGTERM');
  if (await stopped(TERM_POLLS)) return true;
  if (!stillHeld() || !await isProvedRelay(relay, port, deps)) return false;
  deps.signal(pid, 'SIGKILL');
  return stopped(KILL_POLLS);
}

/** Read only. Return the new PID once identity, version, nonce and listener all agree, within a fixed deadline. */
async function verifyReplacement(target: Target, old: ColdSwapRelay, reported: number | undefined, deps: ColdSwapDeps): Promise<number | undefined> {
  const deadline = deps.now() + RELAY_UPGRADE_DEADLINE_MS;
  const remaining = () => Math.floor(deadline - deps.now());
  for (let poll = 0; poll < RELAY_UPGRADE_DEADLINE_MS / VERIFY_POLL_MS && remaining() > 0; poll++) {
    const probe = await deps.identify(target.port, remaining());
    if (probe.ok) {
      const { pid, nonce, version } = probe.value;
      if (pid !== undefined && nonce !== undefined && version === target.version && pid !== old.pid && nonce !== old.nonce &&
          (reported === undefined || reported === pid) && remaining() > 0 && await deps.listeningPid(target.port, remaining()) === pid) return pid;
    }
    if (remaining() > 0) await deps.sleep(Math.min(VERIFY_POLL_MS, remaining()));
  }
  return undefined;
}

/**
 * @D-RELAY-COLD-SWAP Phase B. The caller holds the update lock. Run inside the spawn lock, so the session-start
 * relay hook cannot start a second relay. Recheck every fact, then stop and start.
 */
export async function runColdSwapLocked(handle: ProxyUpdateLock, claim: ColdSwapClaim, deps: ColdSwapDeps): Promise<ColdSwapOutcome> {
  const dir = handle.devflowDir;
  const locked = await deps.takeSpawnLock(handle, stillHeld => swap(dir, claim, stillHeld, deps));
  if (locked.ok) return locked.value;
  await say(deps, dir, 'Cannot take the spawn lock. The relay stays.');
  await releaseUnderLock(dir, claim, handle, deps);
  return 'skipped';
}

async function releaseUnderLock(dir: string, claim: ColdSwapClaim, handle: ProxyUpdateLock, deps: ColdSwapDeps): Promise<void> {
  const recordPath = join(dir, RELAY_UPGRADE_FILE);
  const prior = deps.readFile(recordPath, RECORD_POLICY);
  if (prior.kind !== 'ok' || !prior.bytes.equals(Buffer.from(claim.record))) return;
  await deps.removeRecord(recordPath, () => handle.stillHeld() && sameRoutingEntry(prior, deps.readFile(recordPath, RECORD_POLICY)));
}

async function swap(dir: string, claim: ColdSwapClaim, stillHeld: () => boolean, deps: ColdSwapDeps): Promise<ColdSwapOutcome> {
  const { relay, target } = claim;
  const recordPath = join(dir, RELAY_UPGRADE_FILE);
  const pidPath = join(dir, 'proxy.pid');
  const log = (message: string) => say(deps, dir, message);
  let current = deps.readFile(recordPath, RECORD_POLICY);
  const save = async (state: RelayUpgradeState, reason?: ColdSwapReason, configCurrent?: () => boolean): Promise<boolean> => {
    const saved = await deps.writeFile(recordPath, relayUpgradeRecordText(pairOf(claim), state, deps.wallNow(), reason), { exactMode: 0o600 },
      () => stillHeld() && sameRoutingEntry(current, deps.readFile(recordPath, RECORD_POLICY)) && (configCurrent?.() ?? true));
    if (saved) current = deps.readFile(recordPath, RECORD_POLICY);
    return saved;
  };
  const fail = async (reason: ColdSwapReason, message: string): Promise<ColdSwapOutcome> => {
    await save('failed', reason);
    await log(message);
    return 'failed';
  };
  // A change that is not a fault of the relay gives the claim back, so a later session can try again.
  const retryLater = async (message: string): Promise<ColdSwapOutcome> => {
    await deps.removeRecord(recordPath, () => stillHeld() && sameRoutingEntry(current, deps.readFile(recordPath, RECORD_POLICY)));
    await log(message);
    return 'skipped';
  };

  if (current.kind !== 'ok' || !current.bytes.equals(Buffer.from(claim.record)) || deps.wallNow() - claim.at > RELAY_COLD_WAITING_AGE_MS) {
    await log('The claim is gone or too old. The relay stays.');
    return 'skipped';
  }
  const [state, bin] = await Promise.all([deps.readState(dir, true), deps.resolveBin()]);
  if (!stillHeld() || !deps.doctorFree(dir) || !state.ok || !state.value.enabled || state.value.port !== target.port ||
      state.value.binPath !== target.binPath || state.value.configPath !== target.configPath || !bin.ok ||
      bin.value.binPath !== target.binPath || bin.value.version !== target.version) {
    return retryLater('The proxy state or the installed relay changed. The relay stays.');
  }
  const pidRecord = deps.readFile(pidPath, RELAY_PID_POLICY);
  if (pidRecord.kind !== 'ok' || parseRelayPid(pidRecord.bytes) !== relay.pid) return fail('owner-changed', 'The PID record does not name the relay. The relay stays.');
  const base = deps.readConfig(dir);
  if (claim.checkedConfig !== undefined && !sameRoutingEntry(claim.checkedConfig, base)) {
    return retryLater('The config changed during the wait. The relay stays.');
  }
  const config = claim.checkedConfig !== undefined || (base.kind === 'ok' ? await deps.validConfig(target, base.bytes) : 'unavailable');
  const configCurrent = () => sameUpgradeConfig(base, deps.readConfig(dir));
  if (!stillHeld() || !configCurrent()) return retryLater('The config or the locks changed during the check. The relay stays.');
  if (config !== true) {
    if (!await save('failed', configCheckReason(config), configCurrent)) {
      return retryLater('Cannot save the config check result. The relay stays.');
    }
    await log(config === false ? 'The installed relay does not accept the config. The relay stays.' : 'Devflow cannot check the config. The relay stays.');
    return 'failed';
  }
  const owner = await deps.proveOwner(pidPath, target.port);
  if (!owner.ok || owner.value.kind !== 'bound' || owner.value.pid !== relay.pid || owner.value.nonce !== relay.nonce ||
      owner.value.version !== relay.version || await deps.listeningPid(target.port) !== relay.pid) {
    return fail('owner-changed', 'The relay is not the one that was checked. The relay stays.');
  }
  if (!stillHeld() || !sameRoutingEntry(base, deps.readConfig(dir)) || !sameRoutingEntry(pidRecord, deps.readFile(pidPath, RELAY_PID_POLICY))) {
    return retryLater('The config or the PID record changed. The relay stays.');
  }
  const idle = await deps.countConnections(relay.pid, target.port);
  if (!idle.ok) {
    if (!await relayKeepsPort(relay, target.port, deps)) return retryLater('The relay changed during the wait. The relay stays.');
    const reason = countFailureReason(idle.error);
    return fail(reason, reason === 'owner-changed' ? 'The relay does not hold the port. The relay stays.' : 'Cannot count the open requests. The relay stays.');
  }
  if (idle.value > 0) {
    await save('busy');
    await log('The relay is busy again. The relay stays.');
    return 'busy';
  }
  if (!stillHeld() || !await save('reserved')) {
    await log('Cannot reserve the swap. The relay stays.');
    return 'failed';
  }

  // No await may run between the last proof and the signal, so the stop logs after it.
  if (!await stopRelay(relay, target.port, stillHeld, deps)) return fail('stop-failed', 'The old relay did not stop. The PID record stays.');
  await log('The old relay stopped.');
  let started: number | undefined;
  for (let attempt = 0; attempt < START_ATTEMPTS && started === undefined; attempt++) {
    // A second start needs a fresh reservation time, so the record does not age into failed during the retry.
    if (attempt > 0) await save('reserved');
    const result = await deps.startRelay(target);
    started = result.ok ? await verifyReplacement(target, relay, result.pid, deps) : undefined;
    if (started === undefined) await log(`Start ${attempt + 1} of ${START_ATTEMPTS} did not give a verified relay.`);
  }
  // A start can come up after its verify deadline. Look once more, so no relay runs without a PID record.
  started ??= await verifyReplacement(target, relay, undefined, deps);
  if (started === undefined) return fail('start-failed', 'The new relay did not start. The next session starts it.');
  const published = await deps.writeFile(pidPath, relayStartRecord(started, target.configPath), { exactMode: 0o600 },
    () => stillHeld() && sameRoutingEntry(pidRecord, deps.readFile(pidPath, RELAY_PID_POLICY)));
  const saved = deps.readFile(pidPath, RELAY_PID_POLICY);
  if (!published || saved.kind !== 'ok' || parseRelayPid(saved.bytes) !== started) return fail('pid-unsaved', 'Cannot save the new relay PID.');
  if (!await save('done')) {
    await log('Cannot save the swap result.');
    return 'failed';
  }
  await log('Cold swap complete.');
  return 'done';
}
