import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { openProxyLog, scrubChildEnv } from './proxy-log.js';
import { isCanonicalUtc, isDoctorSignInState, type DoctorSignInState, type ProviderSignInState } from './provider-sign-in.js';
export { isCanonicalUtc, type DoctorSignInState } from './provider-sign-in.js';
import type { Result } from './proxy-state.js';
import type { ProxyUpdateLock } from './proxy-update-lock.js';
import { readOwnFileSync } from './read-own-file.js';
import { compareRelayVersions } from './relay-facts.js';
import { isRoutingProviderId, ROUTING_PROVIDERS, type RoutingProviderId } from './routing-providers.js';
export { compareRelayVersions, PINNED_RELAY_VERSION } from './relay-facts.js';
export const DOCTOR_JSON_ARGV = ['doctor', '--json'] as const;
export const DOCTOR_POLL_DEADLINE_MS = 30_000;
export const DOCTOR_POLL_INTERVAL_MS = 100;
export const DOCTOR_MARKER_NAME = '.proxy-doctor.json';
export const DOCTOR_UNKNOWN_MESSAGE = 'The routing check state is unknown. Make sure no routing check process remains. ' +
  `Then delete ~/.devflow/${DOCTOR_MARKER_NAME}. Run the command again.`;
const STDOUT_CAP = 16 * 1024;
const STDERR_CAP = 2 * 1024;
const MARKER_POLICY = { maxBytes: 1024, mode: 'private' } as const;
export type DoctorProviderRow = {
  readonly valid: boolean;
  readonly state: ProviderSignInState;
  readonly expiresAt: string | null;
  readonly renewable: boolean;
};
export type DoctorResult = {
  readonly versionOk: boolean;
  readonly version?: string;
  readonly providers: Readonly<Record<RoutingProviderId, DoctorProviderRow>>;
};
export type DoctorError = 'invalid-json' | 'config-error' | 'exit-failed' | 'overflow' | 'busy' | 'unknown' | 'marker-io' | 'lock-lost' | 'spawn-failed' | 'deadline';
const BAD_ROW: DoctorProviderRow = Object.freeze({ valid: false, state: 'unknown', expiresAt: null, renewable: false });

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function decode(bytes: Buffer): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) as unknown;
}

/** @D-DOCTOR-JSON-CONTRACT The same strict version floor serves doctor and relay health. */
export function isDoctorVersionOk(version: unknown): boolean {
  const order = compareRelayVersions(version, '0.14.0');
  return order !== null && order >= 0;
}

/**
 * D-PROVIDER-PROOF: Fold the `program` field into the state here, the one place that reads relay rows.
 * Only the exact value `found` counts. A sign-in state without its program is not proof.
 */
function provenState(id: RoutingProviderId, state: DoctorSignInState, program: unknown): ProviderSignInState {
  const found = program === 'found';
  switch (ROUTING_PROVIDERS[id].evidence) {
    case 'program': return found ? 'installed' : 'not_checked';
    case 'program-and-sign-in': return state === 'signed_in' && !found ? 'not_checked' : state;
    case 'sign-in': return state;
  }
}

function parseRow(id: RoutingProviderId, row: Record<string, unknown>): DoctorProviderRow {
  const { state, expiresAt, renewable, program } = row;
  if (!isDoctorSignInState(state) || typeof renewable !== 'boolean' || (expiresAt !== null && !isCanonicalUtc(expiresAt))) return BAD_ROW;
  return { valid: true, state: provenState(id, state, program), expiresAt, renewable };
}

/** @D-DOCTOR-JSON-CONTRACT Parse one bounded object. A bad row is not sign-in evidence. */
export function parseDoctorJson(bytes: Buffer, exitCode: number | null): Result<DoctorResult, DoctorError> {
  // D-FALLBACK-REFRESH: Only the config-error exit can authorize a retirement repair.
  if (exitCode !== 0) return { ok: false, error: exitCode === 2 ? 'config-error' : 'exit-failed' };
  if (bytes.length > STDOUT_CAP) return { ok: false, error: 'overflow' };
  let value: unknown;
  try { value = decode(bytes); } catch { return { ok: false, error: 'invalid-json' }; }
  if (!object(value) || value.schema !== 1 || !Array.isArray(value.providers) || value.providers.length > 16) {
    return { ok: false, error: 'invalid-json' };
  }

  const providers = Object.fromEntries(Object.keys(ROUTING_PROVIDERS).map(id => [id, BAD_ROW])) as Record<RoutingProviderId, DoctorProviderRow>;
  const seen = new Set<RoutingProviderId>();
  for (const row of value.providers as unknown[]) {
    if (!object(row) || !Object.hasOwn(row, 'id') || typeof row.id !== 'string' || !isRoutingProviderId(row.id)) continue;
    providers[row.id] = seen.has(row.id) ? BAD_ROW : parseRow(row.id, row);
    seen.add(row.id);
  }
  const version = typeof value.version === 'string' ? value.version : undefined;
  return { ok: true, value: { providers, versionOk: isDoctorVersionOk(version), version } };
}

type Marker = Readonly<{ v: 1; token: string; ownerPid: number; at: number } & (
  { phase: 'reserved'; childPid: null } | { phase: 'running'; childPid: number }
)>;
type MarkerRead = { kind: 'absent' | 'invalid' } | { kind: 'record'; record: Marker };

function isPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0x7fff_ffff;
}

function readMarker(path: string): MarkerRead {
  const file = readOwnFileSync(path, MARKER_POLICY);
  if (file.kind === 'absent') return { kind: 'absent' };
  if (file.kind !== 'ok') return { kind: 'invalid' };
  try {
    const record = decode(file.bytes);
    if (!object(record) || Object.keys(record).length !== 6) return { kind: 'invalid' };
    const { v, token, phase, ownerPid, childPid, at } = record;
    if (v !== 1 || typeof token !== 'string' || token.length !== 32 || !/^[a-f0-9]+$/.test(token) ||
        !isPid(ownerPid) || typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return { kind: 'invalid' };
    const base = { v, token, ownerPid, at } as const;
    if (phase === 'reserved' && childPid === null) return { kind: 'record', record: { ...base, phase, childPid } };
    if (phase === 'running' && isPid(childPid)) return { kind: 'record', record: { ...base, phase, childPid } };
    return { kind: 'invalid' };
  } catch {
    return { kind: 'invalid' };
  }
}

function probePid(pid: number): void { process.kill(pid, 0); }

function isPidDead(pid: number, probe: (pid: number) => void): boolean {
  try { probe(pid); } catch (err) { return (err as NodeJS.ErrnoException | null)?.code === 'ESRCH'; }
  return false;
}

type MarkerStatus = 'free' | 'busy' | 'unknown';

function markerStatus(marker: MarkerRead, probe: (pid: number) => void): MarkerStatus {
  if (marker.kind === 'absent') return 'free';
  if (marker.kind !== 'record') return 'busy';
  const { record } = marker;
  if (record.phase === 'running') return isPidDead(record.childPid, probe) ? 'free' : 'busy';
  // Owner death does not prove the child stopped. Keep the reservation.
  return isPidDead(record.ownerPid, probe) ? 'unknown' : 'busy';
}

/** @D-DOCTOR-ADMISSION This read-only hint does not grant admission. */
export function peekDoctorMarker(devflowDir: string): MarkerStatus {
  return markerStatus(readMarker(join(devflowDir, DOCTOR_MARKER_NAME)), probePid);
}

function ownsMarker(handle: ProxyUpdateLock, path: string, token: string): boolean {
  if (!handle.stillHeld()) return false;
  const marker = readMarker(path);
  return marker.kind === 'record' && marker.record.token === token;
}

function removeMarker(handle: ProxyUpdateLock, path: string, token: string): boolean {
  if (!ownsMarker(handle, path, token)) return false;
  try { fs.unlinkSync(path); return true; } catch { return false; }
}

function reclaimDeadMarker(handle: ProxyUpdateLock, path: string, record: Marker, probe: (pid: number) => void): boolean {
  if (!handle.stillHeld()) return false;
  const moved = `${path}.stale-${randomBytes(16).toString('hex')}`;
  fs.renameSync(path, moved);
  const check = readMarker(moved);
  if (!handle.stillHeld() || check.kind !== 'record' || check.record.token !== record.token || markerStatus(check, probe) !== 'free') {
    // An exclusive restore cannot overwrite a new entry.
    fs.linkSync(moved, path);
    fs.unlinkSync(moved);
    return false;
  }
  fs.unlinkSync(moved);
  return true;
}

/** @D-DOCTOR-ADMISSION Remove a marker only after the same dead-child proof as admission. */
export function cleanupDoctorMarker(handle: ProxyUpdateLock): 'done' | 'busy' | 'unknown' {
  if (!handle.stillHeld()) return 'busy';
  const path = join(handle.devflowDir, DOCTOR_MARKER_NAME);
  const current = readMarker(path);
  const status = markerStatus(current, probePid);
  if (status !== 'free') return status;
  if (current.kind !== 'record') return 'done';
  try { return reclaimDeadMarker(handle, path, current.record, probePid) ? 'done' : 'busy'; }
  catch { return 'busy'; }
}

/** @D-DOCTOR-ADMISSION Link the reservation exclusively. Replace it atomically with the child PID. */
function publishMarker(path: string, record: Marker, canCommit: () => boolean): boolean {
  const temp = `${path}.new-${record.token}`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  let moved = false;
  try {
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, JSON.stringify(record));
    } finally {
      fs.closeSync(fd);
    }
    if (!canCommit()) return false;
    if (record.phase === 'reserved') {
      fs.linkSync(temp, path);
    } else {
      fs.renameSync(temp, path);
      moved = true;
    }
    return true;
  } finally {
    if (!moved) fs.unlinkSync(temp);
  }
}

/** @D-DOCTOR-ADMISSION Publish a complete reservation exclusively, under the update lock. */
function reserve(handle: ProxyUpdateLock, path: string, probe: (pid: number) => void): Result<Marker, DoctorError> {
  try {
    const current = readMarker(path);
    const status = markerStatus(current, probe);
    if (status !== 'free') return { ok: false, error: status };
    const token = randomBytes(16).toString('hex');
    if (!handle.stillHeld()) return { ok: false, error: 'lock-lost' };
    if (current.kind === 'record' && !reclaimDeadMarker(handle, path, current.record, probe)) {
      return { ok: false, error: 'busy' };
    }
    const record = { v: 1, token, phase: 'reserved', ownerPid: process.pid, childPid: null, at: Date.now() } as const;
    if (!publishMarker(path, record, handle.stillHeld)) return { ok: false, error: 'lock-lost' };
    return { ok: true, value: record };
  } catch (err) {
    return { ok: false, error: (err as NodeJS.ErrnoException | null)?.code === 'EEXIST' ? 'busy' : 'marker-io' };
  }
}

type PollInterval = (ms: number, wake: () => void) => () => void;
export interface DoctorDeps {
  readonly spawn?: typeof spawn;
  readonly probePid?: (pid: number) => void;
  readonly now?: () => number;
  readonly pollInterval?: PollInterval;
  readonly writeLog?: (text: string) => void | Promise<void>;
}

const realPollInterval: PollInterval = (ms, wake) => {
  const timer = setTimeout(wake, ms);
  return () => clearTimeout(timer);
};

async function writeDoctorLog(devflowDir: string, text: string): Promise<void> {
  const log = await openProxyLog(join(devflowDir, 'logs', 'proxy.log'));
  try { await log.writeFile(`${text}\n`); } finally { await log.close(); }
}

/**
 * @D-DOCTOR-POLL-DEADLINE Devflow never kills or wraps a command with a fixed timeout (maintainer rule).
 * A poll deadline that devflow owns is not a command timeout.
 */
type DoctorPaths = { readonly binPath: string; readonly configPath: string; readonly devflowDir: string };

export async function runDoctorJson(
  handle: ProxyUpdateLock,
  paths: DoctorPaths,
  deps: DoctorDeps = {},
): Promise<Result<DoctorResult, DoctorError>> {
  const { configPath, devflowDir } = paths;
  if (handle.devflowDir !== resolve(devflowDir) || !handle.stillHeld()) return { ok: false, error: 'lock-lost' };
  if (dirname(configPath) !== handle.devflowDir) return { ok: false, error: 'marker-io' };
  const markerPath = join(devflowDir, DOCTOR_MARKER_NAME);
  const reservation = reserve(handle, markerPath, deps.probePid ?? probePid);
  if (!reservation.ok) return reservation;
  const { token } = reservation.value;

  return collectDoctor(paths, deps, {
    started: pid => publishMarker(markerPath, { ...reservation.value, phase: 'running', childPid: pid },
      () => ownsMarker(handle, markerPath, token)),
    closed: () => removeMarker(handle, markerPath, token),
    log: deps.writeLog ?? (line => writeDoctorLog(devflowDir, line)),
  });
}

/**
 * D-PROVIDER-AUTHORITY: Picker evidence is transient. Only a writer claims a marker or logs doctor output.
 * The picker peeks at the marker first. The peek does not grant exclusive admission.
 * The picker does not track a child that runs past the poll deadline.
 */
export function readDoctorView(paths: DoctorPaths): Promise<Result<DoctorResult, DoctorError>> {
  return collectDoctor(paths, {});
}

async function collectDoctor(
  { binPath, configPath, devflowDir }: DoctorPaths,
  deps: DoctorDeps,
  writer?: { started: (pid: number) => boolean; closed: () => boolean; log: (text: string) => void | Promise<void> },
): Promise<Result<DoctorResult, DoctorError>> {
  const now = deps.now ?? (() => performance.now());
  const deadline = now() + DOCTOR_POLL_DEADLINE_MS;
  const pollInterval = deps.pollInterval ?? realPollInterval;
  let child: ReturnType<typeof spawn>;
  try {
    child = (deps.spawn ?? spawn)(process.execPath, [binPath, ...DOCTOR_JSON_ARGV], {
      env: { ...scrubChildEnv(), SUBSWITCH_CONFIG: configPath }, cwd: devflowDir, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    writer?.closed();
    return { ok: false, error: 'spawn-failed' };
  }

  // No async yield between spawn and the writer's PID handoff.
  const pid = child.pid;
  let recorded = writer === undefined;
  if (writer !== undefined && isPid(pid)) {
    try { recorded = writer.started(pid); } catch { /* Keep the reservation if the handoff fails. */ }
  }

  const stdout = Buffer.alloc(STDOUT_CAP);
  const stderr = Buffer.alloc(STDERR_CAP);
  let outLength = 0;
  let errLength = 0;
  let overflow = false;
  let exit: number | null | undefined;
  let spawnFailed = false;
  let wake: (() => void) | undefined;
  const onClose = (code: number | null): void => { exit = code; wake?.(); };
  child.once('close', onClose);
  child.once('error', () => { spawnFailed = true; wake?.(); });
  child.stdout?.on('data', (chunk: Buffer) => {
    if (overflow) return;
    overflow = chunk.length > stdout.length - outLength;
    if (!overflow) outLength += chunk.copy(stdout, outLength);
  });
  child.stderr?.on('data', (chunk: Buffer) => { errLength += chunk.copy(stderr, errLength); });
  child.stdout?.on('error', () => { spawnFailed = true; wake?.(); });
  child.stderr?.on('error', () => {});

  const pollOnce = (ms: number): Promise<void> => {
    let cancel: (() => void) | undefined;
    return new Promise<void>(resolve => {
      wake = resolve;
      cancel = pollInterval(ms, resolve);
    }).finally(() => { wake = undefined; cancel?.(); });
  };
  const maxChecks = DOCTOR_POLL_DEADLINE_MS / DOCTOR_POLL_INTERVAL_MS;
  for (let check = 0; check < maxChecks && exit === undefined && !(pid === undefined && spawnFailed); check++) {
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await pollOnce(Math.min(remaining, DOCTOR_POLL_INTERVAL_MS));
  }

  const didNotClose = exit === undefined && !(pid === undefined && spawnFailed);
  if (didNotClose) {
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.unref();
    child.removeListener('close', onClose);
  } else if (writer !== undefined && !writer.closed()) {
    return { ok: false, error: 'marker-io' };
  }

  // Stderr is only a local diagnostic. Do not return it to callers.
  const text = stderr.subarray(0, errLength).toString('utf8').replace(/\p{Cc}|�/gu, '');
  if (writer !== undefined && text.length > 0) {
    try { await writer.log(text); } catch { /* Log unavailable. */ }
  }
  if (didNotClose) return { ok: false, error: 'deadline' };
  if (spawnFailed || pid === undefined) return { ok: false, error: 'spawn-failed' };
  if (!recorded) return { ok: false, error: 'marker-io' };
  if (overflow) return { ok: false, error: 'overflow' };
  return parseDoctorJson(stdout.subarray(0, outLength), exit ?? null);
}
