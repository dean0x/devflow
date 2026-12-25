import { spawn } from 'node:child_process';
import { accessSync, constants, lstatSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { peekDoctorMarker } from './doctor-json.js';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import { logProxyDiagnostic, scrubChildEnv } from './proxy-log.js';
import { readProxyState, readRoutingBase, resolveProxyBin, sameRoutingEntry } from './proxy-state.js';
import { peekProxySpawnLock, peekProxyUpdateLock, withProxySpawnLock, type ProxyUpdateLock } from './proxy-update-lock.js';
import { ancestorDirs, checkTrustedPath, readOwnFileSync, type OwnFileRead } from './read-own-file.js';
import { compareRelayVersions, PINNED_RELAY_VERSION } from './relay-facts.js';
import { ownsRoutingConfig, relayRestartDecision, verifyRelayIdentity, type InstalledRelay, type RelayProbe, type RelayRestartDecision,
  type RelayUpgradeAttempt } from './relay-identity.js';
import { parseRelayPid, proveOwnedRelay, realResolveListeningPid, RELAY_PID_POLICY, relayStartRecord } from './relay-ownership.js';
import { buildRelayHoldText, OLD_RELAY_NOTICE, RELAY_FAILED_PREFIX } from './routing-providers.js';

export const RELAY_UPGRADE_FILE = 'proxy-relay-upgrade.json';
export const RELAY_UPGRADE_DEADLINE_MS = 4_000;
// Allow for a cold Node start and the relay's two identify checks before its wait.
const RESTART_START_MARGIN_MS = 12_000;
/** @D-RELAY-SKEW-RESTART Cover CLI startup, the documented 35 s wait and Devflow's verification. */
export const RELAY_UPGRADE_RESERVATION_AGE_MS = RESTART_START_MARGIN_MS + 35_000 + RELAY_UPGRADE_DEADLINE_MS;
const POLL_MS = 100;
const OUTPUT_CAP = 1024;
export const RECORD_POLICY = { maxBytes: 512, mode: 'exact-0600' } as const;
/** @D-RELAY-COLD-SWAP One attempt may wait this long for an idle relay. */
export const RELAY_COLD_WAIT_MAX_MS = 10 * 60_000;
/** A claim older than the wait plus a margin has no live waiter. It counts as busy at its own time. */
export const RELAY_COLD_WAITING_AGE_MS = RELAY_COLD_WAIT_MAX_MS + 2 * 60_000;
/** A machine that is never idle tries again at most once in this time. */
export const RELAY_COLD_RETRY_MS = 60 * 60_000;

export type BoundRelay = { readonly pid: number; readonly nonce: string; readonly version: string };
export type Target = { readonly port: number; readonly binPath: string; readonly configPath: string; readonly version: string };
type UpgradeState = 'reserved' | 'done' | 'failed' | 'waiting' | 'busy';
export type RelayUpgradeState = UpgradeState;
const COLD_SWAP_REASONS = ['lsof-unavailable', 'stop-failed', 'start-failed', 'owner-changed', 'config-invalid', 'config-unchecked', 'pid-unsaved'] as const;
export type ColdSwapReason = (typeof COLD_SWAP_REASONS)[number];
type ConfigFailure = Extract<ColdSwapReason, 'config-invalid' | 'config-unchecked'>;
type ConfigCheck = boolean | 'unavailable';
type UpgradeRecord = {
  readonly pair: { readonly running: string; readonly installed: string };
  readonly state: UpgradeState;
  readonly at: number;
  readonly reason?: ColdSwapReason;
};
export type UpgradeOutcome = 'none' | 'hint' | 'done' | 'already_current' | 'failed';

export const RELAY_WAIT_NOTICE = 'The relay update waits for an idle moment.';
const COLD_SWAP_REASON_TEXT: Readonly<Record<ColdSwapReason, string>> = {
  'lsof-unavailable': 'Devflow cannot count the open requests',
  'stop-failed': 'the old relay did not stop',
  'start-failed': 'the new relay did not start',
  'owner-changed': 'the relay changed during the update',
  'config-invalid': 'the relay config is not valid',
  'config-unchecked': 'Devflow cannot check the relay config',
  'pid-unsaved': 'Devflow cannot save the new relay PID',
};

export function relayFailedReason(reason: ColdSwapReason): string {
  return `${RELAY_FAILED_PREFIX}${COLD_SWAP_REASON_TEXT[reason]}.`;
}

export function relayFailedNotice(reason: ColdSwapReason): string {
  return `${relayFailedReason(reason)} Run devflow proxy --status.`;
}

function isColdSwapReason(value: unknown): value is ColdSwapReason {
  return COLD_SWAP_REASONS.some(reason => reason === value);
}

export function isConfigReason(reason: ColdSwapReason | undefined): reason is ConfigFailure {
  return reason === 'config-invalid' || reason === 'config-unchecked';
}

export function configCheckReason(check: Exclude<ConfigCheck, true>): ConfigFailure {
  return check === false ? 'config-invalid' : 'config-unchecked';
}

/** Two rejected reads can confirm only that the check is still unavailable. */
export function sameUpgradeConfig(base: OwnFileRead, live: OwnFileRead): boolean {
  return base.kind === 'rejected' ? live.kind === 'rejected' : sameRoutingEntry(base, live);
}

type RestartOutput = { readonly code: number | null; readonly stdout: string };

type HandoverDeps = Pick<RelayUpgradeDeps, 'identify' | 'listeningPid' | 'readFile' | 'writeFile' | 'runRestart' | 'now' | 'sleep' | 'log'>;
export interface RelayUpgradeDeps {
  readonly readState: typeof readProxyState;
  readonly resolveBin: typeof resolveProxyBin;
  readonly identify: (port: number, budgetMs?: number) => Promise<RelayProbe>;
  readonly proveOwner: typeof proveOwnedRelay;
  readonly listeningPid: typeof realResolveListeningPid;
  readonly takeSpawnLock: typeof withProxySpawnLock<UpgradeOutcome>;
  readonly doctorFree: (dir: string) => boolean;
  readonly abandonedSpawnLock: (dir: string) => boolean;
  readonly readFile: typeof readOwnFileSync;
  readonly readConfig: typeof readRoutingBase;
  readonly validConfig: (target: Target, bytes: Buffer) => Promise<ConfigCheck>;
  readonly removeRecord: (path: string, stillHeld: () => boolean) => Promise<boolean>;
  readonly writeFile: (path: string, text: string, mode: { exactMode: number }, stillHeld: () => boolean) => Promise<boolean>;
  readonly runRestart?: (target: Target) => Promise<RestartOutput>;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: typeof logProxyDiagnostic;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseRecord(entry: OwnFileRead, now = Date.now()): UpgradeRecord | 'absent' | 'invalid' {
  if (entry.kind === 'absent') return 'absent';
  if (entry.kind !== 'ok') return 'invalid';
  try {
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entry.bytes));
    if (!object(data) || !object(data.pair)) return 'invalid';
    const { pair: { running, installed }, state, at, reason } = data;
    if (typeof running !== 'string' || typeof installed !== 'string' || compareRelayVersions(running, installed) === null ||
        typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0 || at > now ||
        (state !== 'reserved' && state !== 'done' && state !== 'failed' && state !== 'waiting' && state !== 'busy')) return 'invalid';
    if (reason !== undefined && (state !== 'failed' || !isColdSwapReason(reason))) return 'invalid';
    const aged = (state === 'reserved' && now - at > RELAY_UPGRADE_RESERVATION_AGE_MS) ? 'failed'
      : (state === 'waiting' && now - at > RELAY_COLD_WAITING_AGE_MS) ? 'busy' : state;
    return { pair: { running, installed }, at, state: aged, ...(reason === undefined ? {} : { reason }) };
  } catch {
    return 'invalid';
  }
}

export function attemptFor(record: ReturnType<typeof parseRecord>, running: string | null | undefined,
  installed: string | undefined, now = Date.now()): RelayUpgradeAttempt {
  if (record === 'invalid') return 'failed';
  if (record === 'absent' || record.pair.installed !== installed) return 'none';
  if (record.state === 'waiting' || record.state === 'busy') {
    if (record.pair.running !== running) return 'none';
    return record.state === 'busy' && now - record.at >= RELAY_COLD_RETRY_MS ? 'none' : record.state;
  }
  if (record.pair.running === running || (record.state !== 'done' && running === installed)) {
    return record.state;
  }
  return 'none';
}

/** A failed config check lets a later refresh check the same pair one more time. */
export function retryConfigReason(record: ReturnType<typeof parseRecord>, running: string | null | undefined,
  installed: string | undefined): ConfigFailure | undefined {
  if (typeof record !== 'object' || record.pair.running !== running || record.pair.installed !== installed) return undefined;
  return isConfigReason(record.reason) ? record.reason : undefined;
}

export function readRelayUpgradeAttempt(dir: string, probe: RelayProbe, installed?: InstalledRelay,
  now = Date.now()): ReturnType<typeof attemptFor> {
  const record = parseRecord(readOwnFileSync(join(dir, RELAY_UPGRADE_FILE), RECORD_POLICY), now);
  return attemptFor(record, probe.ok ? probe.value.version : undefined, installed?.version, now);
}

/** Identify a version hold from a verified relay response, not a failed probe. */
export function isVersionHold(probe: RelayProbe): boolean {
  if (!probe.ok) return false;
  const { relayClass, version } = probe.value;
  if (relayClass === 'old' || relayClass === 'identity') return true;
  if (relayClass !== 'unreadable') return false;
  const order = compareRelayVersions(version, PINNED_RELAY_VERSION);
  return order !== null && order < 0;
}

/** @D-RELAY-COLD-SWAP One owner for the decision and its text. The picker, session start and status all read it. */
export function describeRelayUpgrade(dir: string, probe: RelayProbe, saved: { readonly binPath: string | null; readonly configPath: string | null },
  installed: InstalledRelay | undefined, now = Date.now(), heldCount?: number): {
  readonly decision: RelayRestartDecision; readonly notice: string | undefined;
  readonly parts?: readonly string[]; readonly reason?: ColdSwapReason;
} {
  const record = parseRecord(readOwnFileSync(join(dir, RELAY_UPGRADE_FILE), RECORD_POLICY), now);
  const running = probe.ok ? probe.value.version : undefined;
  const attempt = attemptFor(record, running, installed?.version, now);
  const decision = relayRestartDecision(probe, saved.binPath, installed, attempt, ownsRoutingConfig(dir, saved.configPath));
  const reason = attempt === 'failed' && typeof record === 'object' ? record.reason : undefined;
  if (heldCount !== undefined && decision !== 'none' && isVersionHold(probe)) {
    const order = compareRelayVersions(installed?.version, PINNED_RELAY_VERSION);
    const held = buildRelayHoldText({ count: heldCount, running, commands: order !== null && order >= 0 });
    if (held !== null) {
      const parts = reason === undefined ? held.parts : [relayFailedReason(reason), ...held.parts];
      return { decision, notice: parts.join(' '), parts, ...(reason === undefined ? {} : { reason }) };
    }
  }
  switch (decision) {
    case 'hint': return reason === undefined ? { decision, notice: OLD_RELAY_NOTICE } : { decision, notice: relayFailedNotice(reason), reason };
    case 'restart': return { decision, notice: OLD_RELAY_NOTICE };
    case 'cold':
    case 'wait': return { decision, notice: RELAY_WAIT_NOTICE };
    case 'none': return { decision, notice: undefined };
  }
}

/**
 * @D-RELAY-COLD-SWAP Status reads the record alone. It must not resolve the installed relay, because that starts a process.
 * The record names the installed version of its own pair, so the pair check uses that version.
 */
export function recordedRelayUpgrade(dir: string, probe: RelayProbe, now = Date.now()):
  { readonly kind: 'waiting' } | { readonly kind: 'failed'; readonly reason: ColdSwapReason } | undefined {
  if (!probe.ok) return undefined;
  const record = parseRecord(readOwnFileSync(join(dir, RELAY_UPGRADE_FILE), RECORD_POLICY), now);
  if (typeof record !== 'object') return undefined;
  const attempt = attemptFor(record, probe.value.version, record.pair.installed, now);
  if (record.pair.running === probe.value.version && (record.state === 'waiting' || record.state === 'busy')) return { kind: 'waiting' };
  return attempt === 'failed' && record.reason !== undefined ? { kind: 'failed', reason: record.reason } : undefined;
}

export function relayUpgradeRecordText(pair: UpgradeRecord['pair'], state: UpgradeState, at: number, reason?: ColdSwapReason): string {
  return `${JSON.stringify({ pair, state, at, ...(reason === undefined ? {} : { reason }) })}\n`;
}

/** @D-RELAY-SKEW-RESTART Probe access without a write. Only the refresh can reserve a handover. */
export function canLaunchRelayUpgrade(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK | constants.X_OK);
  } catch {
    return false;
  }
  return peekProxyUpdateLock(dir) === 'free' && peekDoctorMarker(dir) === 'free' && peekProxySpawnLock(dir) !== 'busy';
}

async function removeRecord(path: string, stillHeld: () => boolean): Promise<boolean> {
  if (!stillHeld()) return false;
  try { unlinkSync(path); return true; } catch { return false; }
}

function ownRecordStat(path: string) {
  try {
    const stat = lstatSync(path);
    return stat.uid === process.getuid?.() && (stat.isFile() || stat.isSymbolicLink()) ? stat : undefined;
  } catch {
    return undefined;
  }
}

export function readGuardedRecord(path: string, readFile: RelayUpgradeDeps['readFile']) {
  // A mode or size rejection has no reader identity. Inspect the entry itself without following links.
  const stat = ownRecordStat(path);
  const entry = readFile(path, RECORD_POLICY);
  const unchanged = () => {
    if (entry.kind !== 'rejected') return sameRoutingEntry(entry, readFile(path, RECORD_POLICY));
    const live = ownRecordStat(path);
    return stat !== undefined && live !== undefined && live.dev === stat.dev && live.ino === stat.ino &&
      live.mode === stat.mode && live.size === stat.size && live.ctimeMs === stat.ctimeMs && live.mtimeMs === stat.mtimeMs;
  };
  return { record: parseRecord(entry), unchanged };
}

async function retireRecoveredRecord(
  dir: string, port: number, version: string, matches: (owner: BoundRelay) => boolean,
  stillCurrent: () => boolean, deps: Pick<RelayUpgradeDeps, 'readFile' | 'proveOwner' | 'removeRecord'>,
): Promise<boolean> {
  if (!stillCurrent()) return false;
  const pidPath = join(dir, 'proxy.pid');
  const pidRecord = deps.readFile(pidPath, RELAY_PID_POLICY);
  if (pidRecord.kind !== 'ok') return false;
  const owner = await deps.proveOwner(pidPath, port);
  if (!owner.ok || owner.value.kind !== 'bound' || owner.value.version !== version ||
      owner.value.pid !== parseRelayPid(pidRecord.bytes) || !matches(owner.value)) return false;
  return deps.removeRecord(join(dir, RELAY_UPGRADE_FILE), () =>
    stillCurrent() && sameRoutingEntry(pidRecord, deps.readFile(pidPath, RELAY_PID_POLICY)));
}

/** The enable path can retire a failed attempt, but cannot start a handover. */
export async function retireRelayUpgradeAfterEnableLocked(
  handle: ProxyUpdateLock, port: number, installedVersion: string | undefined, spawnedPid: number,
  deps: Pick<RelayUpgradeDeps, 'readFile' | 'proveOwner' | 'removeRecord'> = realDeps,
): Promise<void> {
  if (!handle.stillHeld()) return;
  const { devflowDir } = handle;
  const recordPath = join(devflowDir, RELAY_UPGRADE_FILE);
  const { record, unchanged } = readGuardedRecord(recordPath, deps.readFile);
  const stillCurrent = () => handle.stillHeld() && unchanged();
  if (record === 'invalid') {
    await deps.removeRecord(recordPath, stillCurrent);
  } else if (installedVersion !== undefined && attemptFor(record, installedVersion, installedVersion) === 'failed') {
    await retireRecoveredRecord(devflowDir, port, installedVersion, owner => owner.pid === spawnedPid, stillCurrent, deps);
  }
}

function fileAbsent(path: string): boolean {
  try { lstatSync(path); return false; }
  catch (error) { return error instanceof Error && 'code' in error && error.code === 'ENOENT'; }
}

/**
 * Run the relay's own start check on a config that its loader accepts, with the relay's silent logger.
 * A relay without this check gives the loader result. A throw goes to the caller.
 */
async function passesStartCheck(dist: string, dirs: ReturnType<typeof ancestorDirs>, config: unknown): ReturnType<RelayUpgradeDeps['validConfig']> {
  const [server, logger] = [join(dist, 'server.js'), join(dist, 'logger.js')];
  if (fileAbsent(server) || fileAbsent(logger)) return true;
  if (!checkTrustedPath(server, dirs) || !checkTrustedPath(logger, dirs)) return 'unavailable';
  const api: unknown = await import(pathToFileURL(server).href);
  const loggerApi: unknown = await import(pathToFileURL(logger).href);
  if (!object(api) || typeof api.vetConfig !== 'function' || !object(loggerApi) || !object(loggerApi.noopLogger)) return true;
  const vetted: unknown = api.vetConfig(config, loggerApi.noopLogger);
  return object(vetted) && typeof vetted.ok === 'boolean' ? vetted.ok : 'unavailable';
}

/** Reuse the installed loader and start check on the bounded Devflow config. Do not start a doctor or a relay. */
async function validConfig(target: Target, bytes: Buffer): ReturnType<RelayUpgradeDeps['validConfig']> {
  try {
    const dirs = ancestorDirs(target.binPath);
    const dist = dirname(target.binPath);
    const loader = join(dist, 'config.js');
    if (!checkTrustedPath(target.binPath, dirs) || !checkTrustedPath(loader, dirs)) return 'unavailable';
    const api: unknown = await import(pathToFileURL(loader).href);
    if (!object(api) || typeof api.loadConfig !== 'function') return 'unavailable';
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const input = { configPath: target.configPath, env: scrubChildEnv(), readFile: () => source };
    const sourceModule = join(dist, 'devin-config-source.js');
    let parsed: unknown;
    if (fileAbsent(sourceModule)) {
      parsed = api.loadConfig(input);
    } else {
      if (!checkTrustedPath(sourceModule, dirs)) return 'unavailable';
      const sourceApi: unknown = await import(pathToFileURL(sourceModule).href);
      if (!object(sourceApi) || typeof sourceApi.checkDevinConfigSource !== 'function') return 'unavailable';
      parsed = api.loadConfig({ ...input, checkDevinSource: sourceApi.checkDevinConfigSource });
    }
    if (!object(parsed)) return 'unavailable';
    if (parsed.ok === false && object(parsed.error)) {
      const { reason } = parsed.error;
      return reason === 'schema' || reason === 'parse' || reason === 'size' || reason === 'ollama_alias' ? false : 'unavailable';
    }
    if (parsed.ok !== true || !object(parsed.value) || !object(parsed.value.config) ||
        parsed.value.config.port !== target.port) return 'unavailable';
    return await passesStartCheck(dist, dirs, parsed.value.config);
  } catch {
    return 'unavailable';
  }
}

function realRunRestart(dir: string, target: Target): Promise<RestartOutput> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [target.binPath, 'restart', '--port', String(target.port), '--by', 'devflow'], {
      cwd: dir,
      env: { ...scrubChildEnv(), SUBSWITCH_CONFIG: target.configPath },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    // Cap the retained bytes, but drain stdout and let the command exit on its own.
    const bytes = Buffer.alloc(OUTPUT_CAP);
    let length = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      if (length + chunk.length <= OUTPUT_CAP) chunk.copy(bytes, length);
      length += chunk.length;
    });
    child.once('error', () => resolve({ code: null, stdout: '' }));
    child.once('close', code => resolve({ code, stdout: length > OUTPUT_CAP ? '' : bytes.toString('utf8', 0, length) }));
  });
}

export const realDeps: RelayUpgradeDeps = {
  readState: readProxyState, resolveBin: resolveProxyBin,
  identify: (port, budgetMs) => verifyRelayIdentity(port, undefined, budgetMs ?? 2_000),
  proveOwner: (pidPath, port) => proveOwnedRelay(pidPath, port, realResolveListeningPid, 'listener-only'),
  listeningPid: realResolveListeningPid, takeSpawnLock: withProxySpawnLock,
  doctorFree: dir => peekDoctorMarker(dir) === 'free', abandonedSpawnLock: dir => peekProxySpawnLock(dir) === 'abandoned',
  readFile: readOwnFileSync, readConfig: readRoutingBase, validConfig, removeRecord,
  writeFile: (path, text, mode, guard) => writeFileAtomicExclusive(path, text, mode, guard).catch(() => false),
  now: () => performance.now(), sleep: ms => delay(ms), log: logProxyDiagnostic,
};

function parseRestartOutput(stdout: string, old: BoundRelay, version: string): { pid: number; result: 'done' | 'already_current' } | null {
  if (Buffer.byteLength(stdout) > OUTPUT_CAP || !/^[^\r\n]+\r?\n?$/.test(stdout)) return null;
  try {
    const value: unknown = JSON.parse(stdout);
    if (!object(value)) return null;
    const { pid, result } = value;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid < 1 || pid > 0x7fff_ffff ||
        value.previousPid !== old.pid || value.version !== version) return null;
    if (result === 'done' && pid !== old.pid && value.previousVersion === old.version) return { pid, result };
    if (result === 'already_current' && pid === old.pid && value.previousVersion === version) return { pid, result };
    return null;
  } catch {
    return null;
  }
}

/** Read only. Leave both processes alone if the listener does not converge. */
async function verifyReplacementReadOnly(target: Target, pid: number, old: BoundRelay, deps: HandoverDeps): Promise<boolean> {
  const deadline = deps.now() + RELAY_UPGRADE_DEADLINE_MS;
  const remaining = () => Math.floor(deadline - deps.now());
  for (let poll = 0; poll < RELAY_UPGRADE_DEADLINE_MS / POLL_MS && remaining() > 0; poll++) {
    const probe = await deps.identify(target.port, remaining());
    if (probe.ok && probe.value.pid === pid && probe.value.version === target.version && probe.value.nonce !== undefined &&
        (pid !== old.pid || probe.value.nonce === old.nonce) && remaining() > 0 &&
        await deps.listeningPid(target.port, remaining()) === pid && remaining() > 0) return true;
    if (remaining() > 0) await deps.sleep(Math.min(POLL_MS, remaining()));
  }
  return false;
}

/** @D-RELAY-SKEW-RESTART Reserve once. The relay CLI checks its own PID and nonce again. */
export async function restartOwnedRelay(dir: string, target: Target, old: BoundRelay, stillHeld: () => boolean,
  deps: HandoverDeps = realDeps): Promise<UpgradeOutcome> {
  const recordPath = join(dir, RELAY_UPGRADE_FILE);
  const pidPath = join(dir, 'proxy.pid');
  const reservation = { pair: { running: old.version, installed: target.version }, at: Date.now() };
  const log = (reason: string) => deps.log(dir, `[relay upgrade] ${reason}`);
  const previous = deps.readFile(recordPath, RECORD_POLICY);
  const pidRecord = deps.readFile(pidPath, RELAY_PID_POLICY);
  if (pidRecord.kind !== 'ok' || parseRelayPid(pidRecord.bytes) !== old.pid) {
    await log('The PID record changed before reservation.');
    return 'hint';
  }
  const recordText = (state: UpgradeState) => `${JSON.stringify({ ...reservation, state })}\n`;
  const write = (state: UpgradeState, prior: OwnFileRead) => deps.writeFile(recordPath,
    recordText(state), { exactMode: 0o600 },
    () => stillHeld() && sameRoutingEntry(prior, deps.readFile(recordPath, RECORD_POLICY)));
  const prior = parseRecord(previous);
  if (attemptFor(prior, old.version, target.version) !== 'none' && retryConfigReason(prior, old.version, target.version) === undefined) return 'hint';
  if (!stillHeld() || !await write('reserved', previous)) {
    await write('failed', previous);
    await log('Cannot reserve a handover.');
    return 'failed';
  }
  const reserved = deps.readFile(recordPath, RECORD_POLICY);
  async function finish(outcome: 'done' | 'already_current' | 'failed', message: string): Promise<UpgradeOutcome> {
    const saved = await write(outcome === 'failed' ? 'failed' : 'done', reserved);
    await log(saved ? message : 'Cannot save the handover result.');
    return saved ? outcome : 'failed';
  }
  if (reserved.kind !== 'ok' || !reserved.bytes.equals(Buffer.from(recordText('reserved')))) {
    await log('Cannot confirm the handover reservation.');
    return 'failed';
  }
  if (!stillHeld() || !sameRoutingEntry(pidRecord, deps.readFile(pidPath, RELAY_PID_POLICY))) {
    return finish('failed', 'The PID record changed before handover.');
  }
  const result = await (deps.runRestart?.(target) ?? realRunRestart(dir, target))
    .catch((): RestartOutput => ({ code: null, stdout: '' }));
  if (result.code !== 0) return finish('failed', result.code === 3 ? 'The relay does not support handover.' : 'Handover did not complete.');
  const reply = parseRestartOutput(result.stdout, old, target.version);
  if (reply === null || !await verifyReplacementReadOnly(target, reply.pid, old, deps)) {
    return finish('failed', 'Cannot verify the relay after handover.');
  }
  if (reply.result === 'done' && !await deps.writeFile(pidPath, relayStartRecord(reply.pid, target.configPath), { exactMode: 0o600 },
    () => stillHeld() && sameRoutingEntry(pidRecord, deps.readFile(pidPath, RELAY_PID_POLICY)))) {
    return finish('failed', 'Cannot save the new relay PID.');
  }
  const savedPid = deps.readFile(pidPath, RELAY_PID_POLICY);
  if (savedPid.kind !== 'ok' || parseRelayPid(savedPid.bytes) !== reply.pid) {
    return finish('failed', 'The PID record does not name the verified relay.');
  }
  return finish(reply.result, reply.result === 'done' ? 'Handover complete.' : 'The relay already runs the installed version.');
}

/** @D-RELAY-SKEW-RESTART The detached refresh owns handover. Recheck under both locks before reservation. */
export async function runRelayUpgradeLocked(handle: ProxyUpdateLock, deps: RelayUpgradeDeps = realDeps): Promise<UpgradeOutcome> {
  const dir = handle.devflowDir;
  const state = await deps.readState(dir, true);
  if (!state.ok || !state.value.enabled || !handle.stillHeld()) return 'none';
  const { port, binPath, configPath } = state.value;
  const [probe, installed] = await Promise.all([deps.identify(port), deps.resolveBin()]);
  const recordPath = join(dir, RELAY_UPGRADE_FILE);
  const { record, unchanged } = readGuardedRecord(recordPath, deps.readFile);
  const runtime = installed.ok ? installed.value : undefined;
  const running = probe.ok ? probe.value.version : undefined;
  const attempt = attemptFor(record === 'invalid' ? 'absent' : record, running, runtime?.version);
  const previousFailure = retryConfigReason(record, running, runtime?.version);
  const decision = relayRestartDecision(probe, binPath, runtime, previousFailure === undefined ? attempt : 'none', ownsRoutingConfig(dir, configPath));
  // A cold swap runs from its own claim. Without one, this path leaves the relay alone.
  const settled = decision === 'restart' ? undefined : decision === 'cold' || decision === 'wait' ? 'none' : decision;
  const recovery = attempt === 'failed' && probe.ok && probe.value.version === runtime?.version ? probe.value : undefined;
  const retire = record === 'invalid' || (typeof record === 'object' && runtime?.version !== undefined &&
    record.pair.installed !== runtime.version && compareRelayVersions(runtime.version, runtime.version) === 0);
  if (settled !== undefined && recovery === undefined && !retire && !deps.abandonedSpawnLock(dir)) {
    await deps.log(dir, settled === 'hint' ? '[relay upgrade] Manual restart required.' : '[relay upgrade] No handover needed.');
    return settled;
  }
  const base = decision === 'restart' ? deps.readConfig(dir) : undefined;
  const locked = await deps.takeSpawnLock(handle, async stillHeld => {
    const sameRecord = () => stillHeld() && unchanged();
    const [current, bin] = await Promise.all([deps.readState(dir, true), deps.resolveBin()]);
    if (!sameRecord() || !deps.doctorFree(dir) || !current.ok || !current.value.enabled || current.value.port !== port ||
        current.value.binPath !== binPath || current.value.configPath !== configPath || !bin.ok || runtime === undefined ||
        bin.value.binPath !== runtime.binPath || bin.value.version !== runtime.version) return 'hint';
    if (recovery !== undefined && runtime.version !== undefined) {
      const recovered = await retireRecoveredRecord(dir, port, runtime.version,
        owner => owner.pid === recovery.pid && owner.nonce === recovery.nonce, sameRecord, deps);
      return recovered && relayRestartDecision(probe, binPath, runtime) === 'none' ? 'none' : 'hint';
    }
    if (retire && !await deps.removeRecord(recordPath, sameRecord)) return 'hint';
    if (settled !== undefined) return settled;
    if (binPath === null || runtime.version === undefined || configPath !== join(dir, 'proxy-routing.json') || !probe.ok) return 'hint';
    const target = { port, binPath, configPath, version: runtime.version };
    const currentRecord = retire ? () => deps.readFile(recordPath, RECORD_POLICY).kind === 'absent' : unchanged;
    if (base === undefined) return 'hint';
    const stillCurrent = () => stillHeld() && currentRecord() && sameUpgradeConfig(base, deps.readConfig(dir));
    if (!stillCurrent()) return 'hint';
    const config = base.kind === 'ok' ? await deps.validConfig(target, base.bytes) : 'unavailable';
    if (config !== true) {
      const reason = configCheckReason(config);
      if (previousFailure !== reason && probe.value.version !== null && stillCurrent()) {
        const text = relayUpgradeRecordText({ running: probe.value.version, installed: target.version }, 'failed', Date.now(), reason);
        await deps.writeFile(recordPath, text, { exactMode: 0o600 }, stillCurrent);
      }
      return 'hint';
    }
    const owner = await deps.proveOwner(join(dir, 'proxy.pid'), port);
    if (!owner.ok || owner.value.kind !== 'bound' || owner.value.pid !== probe.value.pid || owner.value.nonce !== probe.value.nonce ||
        owner.value.version !== probe.value.version || !stillCurrent()) return 'hint';
    return restartOwnedRelay(dir, target, owner.value, stillHeld, deps);
  });
  if (!locked.ok || locked.value === 'hint') await deps.log(dir, '[relay upgrade] Cannot start handover.');
  return locked.ok ? locked.value : 'hint';
}
