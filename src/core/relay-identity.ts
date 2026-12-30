import * as net from 'net';
import { join } from 'path';
import * as http from 'http';
import * as https from 'https';
import { compareRelayVersions, isDoctorVersionOk, PINNED_RELAY_VERSION } from './doctor-json.js';
import type { LiveRelayClass } from './provider-fallback.js';
import { proxyBaseUrl, type Result } from './proxy-state.js';
import { OLD_RELAY_NOTICE } from './routing-providers.js';

const PROBE_TIMEOUT_MS = 2_000;
const BODY_CAP_BYTES = 64 * 1024;
export type RelayIdentityError = 'absent' | 'foreign' | 'unreadable';
export type RelayIdentity = {
  readonly version: string | null;
  readonly relayClass: 'capable' | 'identity' | 'old' | 'unreadable';
  readonly pid?: number;
  readonly nonce?: string;
  readonly health?: Readonly<Record<string, unknown>>;
};
/** D-PROVIDER-AUTHORITY: Identity alone does not permit new external use. */
export function classifyRelayVersion(version: string | null, hasIdentity: boolean, pinned: string = PINNED_RELAY_VERSION): RelayIdentity['relayClass'] {
  if (!isDoctorVersionOk(version)) return 'old';
  const order = compareRelayVersions(version, pinned);
  if (!hasIdentity || order === null) return 'unreadable';
  return order < 0 ? 'identity' : 'capable';
}

interface RelaySkewInput {
  readonly runningVersion: unknown;
  readonly installedVersion: unknown;
  readonly drainCapable: boolean;
  readonly hasAttemptRecord: boolean;
  readonly matchesInstalledPath: boolean;
}

/** D-RELAY-SKEW: Only an older relay with drain support can qualify for replacement. */
export function decideRelaySkew(input: RelaySkewInput): 'none' | 'hint' | 'restart' {
  if (!isDoctorVersionOk(input.runningVersion)) return 'hint';
  const order = compareRelayVersions(input.runningVersion, input.installedVersion);
  if (order === null) return 'hint';
  if (order >= 0) return 'none';
  return input.drainCapable && !input.hasAttemptRecord && input.matchesInstalledPath ? 'restart' : 'hint';
}

/** A cold start can use the installed relay only when the saved path matches it. */
export function classifyLiveRelay(
  probe: Result<RelayIdentity, RelayIdentityError>, savedBinPath: string | null, installedBinPath: string | undefined,
): LiveRelayClass {
  if (probe.ok) return probe.value.relayClass;
  if (probe.error !== 'absent') return probe.error;
  return savedBinPath === installedBinPath ? 'absent' : 'unreadable';
}

export type RelayProbe = Result<RelayIdentity, RelayIdentityError>;
export type InstalledRelay = Readonly<{ binPath: string; version?: string }>;

/** @D-RELAY-SKEW-RESTART Use the published version floor, not an undocumented health field. */
export function supportsRelayHandover(version: unknown): boolean {
  const order = compareRelayVersions(version, '0.15.0');
  return order !== null && order >= 0;
}

export type ColdSwapRelay = Readonly<{ pid: number; nonce: string; version: string }>;

/** The relay runs on the routing config that Devflow owns. A swap starts the new relay with this file. */
export function ownsRoutingConfig(devflowDir: string, configPath: string | null): boolean {
  return configPath !== null && configPath === join(devflowDir, 'proxy-routing.json');
}

/**
 * @D-RELAY-COLD-SWAP The one rule for a swap of an old relay. The decision and the idle wait both use it.
 * A relay below the handover floor cannot hand over. It qualifies for a stop-and-start swap only when its health
 * proves PID and nonce, its saved path is the installed one, it runs on the config that Devflow owns and the
 * installed relay is newer. Any other old relay keeps the manual hint.
 */
export function coldSwapCandidate(
  probe: RelayProbe, savedBinPath: string | null, installed: InstalledRelay | undefined, configOwned: boolean,
): ColdSwapRelay | undefined {
  if (!configOwned || !probe.ok || savedBinPath === null || savedBinPath !== installed?.binPath) return undefined;
  const { version, pid, nonce } = probe.value;
  if (typeof version !== 'string' || pid === undefined || nonce === undefined) return undefined;
  if (!isDoctorVersionOk(version) || supportsRelayHandover(version)) return undefined;
  const order = compareRelayVersions(version, installed.version);
  return order !== null && order < 0 ? { pid, nonce, version } : undefined;
}

export type RelayRestartDecision = ReturnType<typeof decideRelaySkew> | 'cold' | 'wait';
export type RelayUpgradeAttempt = 'none' | 'reserved' | 'done' | 'failed' | 'waiting' | 'busy';

export function relayRestartDecision(
  probe: RelayProbe, savedBinPath: string | null, installed: InstalledRelay | undefined,
  attempt: RelayUpgradeAttempt = 'none', configOwned = true,
): RelayRestartDecision {
  const relay = classifyLiveRelay(probe, savedBinPath, installed?.binPath);
  if (relay === 'absent') return 'none';
  if (!probe.ok || attempt === 'failed') return 'hint';
  // D-RELAY-SKEW-RESTART: A current reservation can still succeed. Do not offer a manual stop.
  if (attempt === 'reserved') return 'none';
  if (coldSwapCandidate(probe, savedBinPath, installed, configOwned) !== undefined) {
    if (attempt === 'none') return 'cold';
    if (attempt === 'waiting' || attempt === 'busy') return 'wait';
  }
  const { version, pid, nonce, relayClass } = probe.value;
  const skew = decideRelaySkew({ runningVersion: version, installedVersion: installed?.version,
    drainCapable: pid !== undefined && nonce !== undefined && supportsRelayHandover(version),
    hasAttemptRecord: attempt !== 'none', matchesInstalledPath: savedBinPath === installed?.binPath });
  if (skew === 'restart' && !configOwned) return 'hint';
  return skew === 'none' && relayClass !== 'capable' ? 'hint' : skew;
}

export function relayRestartHint(
  probe: RelayProbe, savedBinPath: string | null, installed: InstalledRelay | undefined,
  attempt?: 'none' | 'done' | 'failed',
): string | undefined {
  return relayRestartDecision(probe, savedBinPath, installed, attempt) === 'hint' ? OLD_RELAY_NOTICE : undefined;
}

type TcpState = 'connected' | 'absent' | 'unreadable';
export interface RelayIdentityDeps {
  readonly probeTcp: (port: number, timeoutMs: number) => Promise<TcpState>;
  readonly httpGet: (url: string, timeoutMs: number) => Promise<Result<string>>;
}

function parseHealth(body: string): Record<string, unknown> | null {
  if (Buffer.byteLength(body) > BODY_CAP_BYTES) return null;
  try {
    const data: unknown = JSON.parse(body);
    if (data !== null && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch { /* The caller distinguishes unreadable responses from an absent listener. */ }
  return null;
}

/** The internal health identity is not user-facing text. */
export function isOurRelayBody(body: string | Record<string, unknown>): boolean {
  const data = typeof body === 'string' ? parseHealth(body) : body;
  return data !== null && Object.hasOwn(data, 'name') && data.name === 'subswitch';
}

export async function realProbeTcp(port: number, timeoutMs: number): Promise<TcpState> {
  return new Promise(resolve => {
    const socket = net.createConnection({ host: '127.0.0.1', port, timeout: timeoutMs });
    const finish = (state: TcpState): void => { socket.destroy(); resolve(state); };
    socket.once('connect', () => finish('connected'));
    socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED' ? 'absent' : 'unreadable'));
    socket.once('timeout', () => finish('unreadable'));
  });
}

/** Bound the wall time and response bytes, including responses that never end. */
export async function realHttpGet(url: string, timeoutMs: number): Promise<Result<string>> {
  const mod = url.startsWith('https://') ? https : http;
  return new Promise(resolve => {
    let settled = false;
    const settle = (r: Result<string>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(wallClock);
      resolve(r);
    };
    const fail = (error: string): void => settle({ ok: false, error });
    const wallClock = setTimeout(() => { req.destroy(); fail('deadline exceeded'); }, timeoutMs);
    wallClock.unref();

    // @D-RELAY-COLD-SWAP A probe must leave no keep-alive connection behind. The idle gate counts open connections.
    const req = mod.get(url, { timeout: timeoutMs, headers: { connection: 'close' } }, res => {
      let bodyBytes = 0;
      let body = '';
      res.on('data', (chunk: Buffer) => {
        bodyBytes += chunk.length;
        if (bodyBytes > BODY_CAP_BYTES) {
          res.destroy();
          req.destroy();
          fail('response too large');
          return;
        }
        body += chunk.toString();
      });
      res.on('end', () => settle({ ok: true, value: body }));
      res.on('error', (err: Error) => fail(err.message));
    });
    req.on('error', (err: Error) => fail(err.message));
    req.on('timeout', () => { req.destroy(); fail('timeout'); });
  });
}

export type LiveRouteState = 'on' | 'off';

/** The health reply gives a live state for a route that is on with no block (Antigravity, Devin). */
export function liveRouteState(health: Readonly<Record<string, unknown>> | undefined, id: string): LiveRouteState | undefined {
  const rows: unknown = health?.providers;
  if (!Array.isArray(rows)) return undefined;
  const row: unknown = rows.find((entry: unknown) =>
    entry !== null && typeof entry === 'object' && 'id' in entry && entry.id === id);
  const state = row !== null && typeof row === 'object' && 'state' in row ? row.state : undefined;
  return state === 'on' || state === 'off' ? state : undefined;
}

/** @D-ENABLE-IDENTITY-PROOF Only a refused TCP connect proves that a port is free. */
export async function verifyRelayIdentity(
  port: number,
  deps: RelayIdentityDeps = { probeTcp: realProbeTcp, httpGet: realHttpGet },
  healthBudgetMs?: number,
): Promise<Result<RelayIdentity, RelayIdentityError>> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'unreadable' };
  try {
    const start = performance.now();
    const budget = healthBudgetMs ?? PROBE_TIMEOUT_MS;
    const listener = await deps.probeTcp(port, budget);
    if (listener !== 'connected') return { ok: false, error: listener };
    const remaining = Math.ceil(budget - (performance.now() - start));
    if (healthBudgetMs !== undefined && remaining <= 0) return { ok: false, error: 'unreadable' };
    const health = await deps.httpGet(`${proxyBaseUrl(port)}/__subswitch/health`, healthBudgetMs === undefined ? budget : remaining);
    const data = health.ok ? parseHealth(health.value) : null;
    if (data === null) return { ok: false, error: 'unreadable' };
    if (!isOurRelayBody(data)) return { ok: false, error: 'foreign' };
    const version = typeof data.version === 'string' ? data.version : null;
    // D-FALLBACK-LIVE-GATE: Bind the redirect rows to the same verified listener response.
    const nonce = typeof data.nonce === 'string' && /^[a-f0-9]{32}$/.test(data.nonce)
      ? data.nonce : undefined;
    const pid = typeof data.pid === 'number' && Number.isInteger(data.pid) && data.pid > 0 && data.pid <= 0x7fff_ffff
      ? data.pid : undefined;
    return { ok: true, value: { version, relayClass: classifyRelayVersion(version, pid !== undefined && nonce !== undefined),
      health: data, ...(pid === undefined ? {} : { pid }), ...(nonce === undefined ? {} : { nonce }) } };
  } catch {
    return { ok: false, error: 'unreadable' };
  }
}
