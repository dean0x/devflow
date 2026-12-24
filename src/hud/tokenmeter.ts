import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute } from 'node:path';
import { hudCacheDir, readCache, writeCache } from '../core/cache.js';
import { readTokenmeterBin } from '../core/tokenmeter-bin-state.js';
import { LIMIT_PROVIDER_ORDER, LIMIT_PROVIDER_SPECS, MAX_LIMIT_ROWS, MAX_LIMIT_WINDOWS, limitPoolIndex } from '../core/routing-providers.js';
import type { CodexUsage, CodexWindow, LimitProviderId, LimitWindowKind, ProviderLimit, ProviderLimitWindow } from './types.js';

const CACHE_KEY = 'tokenmeter-hud';
const DEADLINE_MS = 700;
const MAX_OUTPUT_BYTES = 16 * 1024;
const MAX_FUTURE_MS = 300_000;
const STALE_AFTER_MS = 600_000;
const REFRESH_AFTER_MS = 60_000;
const CACHE_MS = 30_000;
const NEAR_STALE_CACHE_MS = 5_000;
const MAX_PATH_BYTES = 64 * 1024;
const MAX_PATH_ENTRIES = 256;
const HOUR_MS = 3_600_000;
const RESET_SLACK_MS = 300_000;
const MAX_RESET_AHEAD_MS: Readonly<Record<LimitWindowKind, number>> = {
  five_hour: 5 * HOUR_MS + RESET_SLACK_MS,
  week: 8 * 24 * HOUR_MS,
  month: 31 * 24 * HOUR_MS + RESET_SLACK_MS,
};

// Match the usage tool's Codex child env, plus its v1 data directory inputs.
const ENV_KEYS = [
  'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TOKENMETER_DATA_DIR', 'XDG_STATE_HOME', 'CODEX_HOME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
] as const;

interface SampledWindow extends ProviderLimitWindow {
  /** Sample time in epoch milliseconds, also stored in the cache. */
  readonly sampledAt: number;
}

interface SampledLimit extends ProviderLimit {
  readonly windows: readonly SampledWindow[];
}

interface TokenmeterReading {
  readonly codex: CodexUsage | null;
  readonly limits: readonly SampledLimit[];
  /** The tool did not answer in time, so the quotas are not known. */
  readonly timedOut?: true;
}

interface GatherOptions {
  readonly waitForCache?: boolean;
  readonly deadlineMs?: number;
}

const EMPTY_READING: TokenmeterReading = { codex: null, limits: [] };
const TIMED_OUT_READING: TokenmeterReading = { ...EMPTY_READING, timedOut: true };

function filteredPath(raw: string, uid: number | undefined): string {
  if (uid === undefined || Buffer.byteLength(raw) > MAX_PATH_BYTES) return '';
  const entries = raw.split(delimiter);
  if (entries.length > MAX_PATH_ENTRIES) return '';
  return [...new Set(entries.filter(isAbsolute))].filter((entry) => {
    try {
      const stat = statSync(entry);
      return stat.isDirectory() && (stat.uid === 0 || stat.uid === uid) && (stat.mode & 0o022) === 0;
    } catch {
      return false;
    }
  }).join(delimiter);
}

function childEnv(parent: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const path = filteredPath(parent.PATH ?? '', process.getuid?.());
  if (path) env.PATH = path;
  for (const key of ENV_KEYS) {
    const value = parent[key];
    if (value) env[key] = value;
  }
  return env;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEpochTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isReadingTime(value: unknown, now: number): value is number {
  return isEpochTime(value) && value <= now + MAX_FUTURE_MS;
}

function isPercent(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 100;
}

function isSupportedLength(value: unknown): value is 300 | 10080 {
  return value === 300 || value === 10080;
}

/**
 * D-CODEX-WINDOW-BY-MINUTES: Identify Codex windows by length.
 * Keep only 300- and 10080-minute windows. Skip other lengths without discarding supported windows.
 */
function parseUsage(value: unknown, now: number): CodexUsage | null {
  if (!isRecord(value)) return null;
  const { at, limit_reached: reached, windows: rawWindows } = value;
  if (!isReadingTime(at, now) || typeof reached !== 'boolean' || !Array.isArray(rawWindows)) return null;

  const windows: CodexWindow[] = [];
  // Stdout's byte cap also bounds the number of windows. Drop new window lengths.
  for (const raw of rawWindows) {
    if (!isRecord(raw)) return null;
    const minutes = raw.window_minutes;
    if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes <= 0) return null;
    if (!isSupportedLength(minutes)) continue;
    const { pct, resets_at: resetsAt, at: observedAt } = raw;
    if (!isPercent(pct) || !isEpochTime(resetsAt) || !isReadingTime(observedAt, now)) return null;
    if (windows.some((window) => window.minutes === minutes)) return null;
    windows.push({ minutes, usedPercent: pct, resetsAt: Math.floor(resetsAt / 1000) });
  }
  if (windows.length === 0) return null;
  return { windows: windows.sort((a, b) => a.minutes - b.minutes), limitReached: reached ? 'reached' : null, observedAt: at };
}

function isLimitProviderId(value: unknown): value is LimitProviderId {
  return typeof value === 'string' && LIMIT_PROVIDER_ORDER.includes(value);
}

/** D-LIMIT-RESET-HORIZON: Check the reset against its sample on both reads. */
function isWindowReset(seconds: unknown, kind: LimitWindowKind, sampledAt: number): seconds is number {
  if (typeof seconds !== 'number') return false;
  const ms = Math.round(seconds * 1000);
  return isEpochTime(ms) && ms / 1000 === seconds && ms > sampledAt && ms - sampledAt <= MAX_RESET_AHEAD_MS[kind];
}

/** D-LIMIT-CACHE: Admit only bounded candidates from the closed provider table. */
function checkProviderLimit(value: unknown, now: number): SampledLimit | null {
  if (!isRecord(value)) return null;
  const { id, observedAt, windows: rawWindows } = value;
  if (!isLimitProviderId(id) || !isReadingTime(observedAt, now)) return null;
  if (!Array.isArray(rawWindows) || rawWindows.length < 1 || rawWindows.length > MAX_LIMIT_WINDOWS) return null;

  const spec = LIMIT_PROVIDER_SPECS[id];
  const { kinds, pools } = spec;
  const windows: SampledWindow[] = [];
  let previousKind = 0;
  for (const raw of rawWindows) {
    if (!isRecord(raw)) return null;
    const { usedPercent, resetsAt, limited, sampledAt } = raw;
    const kind = kinds.find(candidate => candidate === raw.kind);
    if (kind === undefined || !isPercent(usedPercent) || typeof limited !== 'boolean') return null;
    const pool = pools[limitPoolIndex(spec, raw.pool, kind)];
    if (pool === undefined) return null;
    const rank = kinds.indexOf(kind);
    if (rank < previousKind || windows.some(window => window.kind === kind && window.pool === pool.id)) return null;
    if (!isReadingTime(sampledAt, now) || !isWindowReset(resetsAt, kind, sampledAt)) return null;
    windows.push({ kind, pool: pool.id, usedPercent, resetsAt, limited, sampledAt });
    previousKind = rank;
  }
  return { id, observedAt, windows };
}

/** Skip extensions before checking supported window data. */
function parseProviderLimit(id: LimitProviderId, row: Record<string, unknown>, now: number): SampledLimit | null {
  const { state, last_good_at: observedAt, windows: rawWindows } = row;
  if (state !== 'known' || !Array.isArray(rawWindows) || rawWindows.length < 1 || rawWindows.length > MAX_LIMIT_WINDOWS) return null;

  const spec = LIMIT_PROVIDER_SPECS[id];
  const { kinds, pools } = spec;
  const windows = [];
  for (const raw of rawWindows) {
    if (!isRecord(raw)) return null;
    const { pool, window, unit } = raw;
    if (typeof pool !== 'string' || typeof window !== 'string' || typeof unit !== 'string') return null;
    const kind = kinds.find(candidate => candidate === window);
    if (kind === undefined || (unit !== 'percent' && unit !== 'usd')) continue;
    const poolSpec = pools[limitPoolIndex(spec, pool, kind)];
    if (poolSpec === undefined || (poolSpec.unit !== undefined && poolSpec.unit !== unit)) continue;

    const { at: sampledAt, resets_at: resetMs, pct: usedPercent, over: limited } = raw;
    if (!isEpochTime(resetMs)) return null;
    windows.push({ kind, pool, usedPercent, resetsAt: resetMs / 1000, limited, sampledAt });
  }

  // Keep all pool candidates so a cache hit can choose the next pool after a reset.
  windows.sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind));
  const checked = checkProviderLimit({ id, observedAt, windows }, now);
  if (checked === null) return null;
  const live = checked.windows.filter(window => Math.round(window.resetsAt * 1000) > now);
  return live.length === 0 ? null : { ...checked, windows: live };
}

/** D-LIMIT-CODEX-LEGACY: The provider list never supplies Codex quota. */
function parseLimits(value: unknown, now: number): readonly SampledLimit[] {
  if (!Array.isArray(value) || value.length > MAX_LIMIT_ROWS) return [];
  const rows = new Map<string, SampledLimit | null>();
  for (const raw of value) {
    if (!isRecord(raw) || !isLimitProviderId(raw.id)) continue;
    rows.set(raw.id, rows.has(raw.id) ? null : parseProviderLimit(raw.id, raw, now));
  }
  return LIMIT_PROVIDER_ORDER.flatMap(id => rows.get(id) ?? []);
}

function parseReading(value: unknown, now: number): TokenmeterReading {
  if (!isRecord(value) || value.schema !== 'tokenmeter.v1' || value.ok !== true) return EMPTY_READING;
  const { data } = value;
  if (!isRecord(data) || data.hud !== 1) return EMPTY_READING;
  return { codex: parseUsage(data.codex, now), limits: parseLimits(data.providers, now) };
}

/** An absent Codex reading is null. An invalid cache value is undefined. */
function parseCachedUsage(usage: unknown, now: number): CodexUsage | null | undefined {
  if (usage === null) return null;
  if (!isRecord(usage)) return undefined;
  const { windows: rawWindows, observedAt, limitReached } = usage;
  if (!isReadingTime(observedAt, now) || (limitReached !== null && limitReached !== 'reached')) return undefined;
  if (!Array.isArray(rawWindows) || rawWindows.length < 1 || rawWindows.length > 2) return undefined;

  const windows: CodexWindow[] = [];
  let previousMinutes = 0;
  for (const raw of rawWindows) {
    if (!isRecord(raw)) return undefined;
    const { minutes, usedPercent, resetsAt } = raw;
    if (!isSupportedLength(minutes) || minutes <= previousMinutes || !isPercent(usedPercent)) return undefined;
    if (!isEpochTime(resetsAt) || resetsAt > Math.floor(Number.MAX_SAFE_INTEGER / 1000)) return undefined;
    windows.push({ minutes, usedPercent, resetsAt });
    previousMinutes = minutes;
  }
  return { windows, observedAt, limitReached };
}

function parseCached(value: unknown, now: number): TokenmeterReading | null {
  if (!isRecord(value)) return null;
  const codex = parseCachedUsage(value.usage, now);
  if (codex === undefined) return null;
  if (value.timedOut === true) return TIMED_OUT_READING;
  const { limits: rawLimits } = value;
  if (rawLimits === undefined) return { codex, limits: [] };
  if (!Array.isArray(rawLimits) || rawLimits.length < 1 || rawLimits.length > LIMIT_PROVIDER_ORDER.length) return null;

  const limits: SampledLimit[] = [];
  let previousRank = -1;
  for (const raw of rawLimits) {
    const row = checkProviderLimit(raw, now);
    if (row === null) return null;
    const rank = LIMIT_PROVIDER_ORDER.indexOf(row.id);
    if (rank <= previousRank) return null;
    limits.push(row);
    previousRank = rank;
  }
  return { codex, limits };
}

/** D-TOKENMETER-HUD: Read quota only through the verified local tool. Never pass HUD stdin. */
async function fetchReading(bin: string, now: number, deadlineMs: number): Promise<TokenmeterReading> {
  try {
    const stdout = await new Promise<Buffer | 'timed-out' | null>((resolve) => {
      const child = execFile(process.execPath, [bin, 'hud'], {
        shell: false,
        cwd: homedir(),
        env: childEnv(process.env),
        encoding: 'buffer',
        timeout: deadlineMs,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_OUTPUT_BYTES,
      }, (error, output) => {
        if (!error) resolve(output);
        else resolve(error.killed === true ? 'timed-out' : null);
      });
      child.stdin?.on('error', () => undefined);
      child.stdin?.end();
    });
    if (stdout === 'timed-out') return TIMED_OUT_READING;
    if (stdout === null || stdout.length > MAX_OUTPUT_BYTES) return EMPTY_READING;
    const parsed: unknown = JSON.parse(stdout.toString('utf8'));
    return parseReading(parsed, now);
  } catch {
    return EMPTY_READING;
  }
}

function cacheTtl(usage: CodexUsage | null, now: number): number {
  if (usage === null) return CACHE_MS;
  const age = now - usage.observedAt;
  if (age < REFRESH_AFTER_MS || age >= STALE_AFTER_MS) return CACHE_MS;
  return Math.min(NEAR_STALE_CACHE_MS, STALE_AFTER_MS - age);
}

/** D-TOKENMETER-READING: Gather Codex and provider limits from one cache read or child run. */
export async function gatherTokenmeterReading(
  devflowDir: string,
  now = Date.now(),
  options: GatherOptions = {},
): Promise<TokenmeterReading> {
  const cacheDir = hudCacheDir(devflowDir);
  const cached = readCache(cacheDir, CACHE_KEY, (value) => parseCached(value, now));
  if (cached !== null) return cached;

  const bin = readTokenmeterBin(devflowDir);
  const reading = bin === null ? EMPTY_READING : await fetchReading(bin, now, options.deadlineMs ?? DEADLINE_MS);
  const { codex: usage, limits } = reading;
  // D-LIMIT-CACHE: Keep legacy cache bytes when there are no provider rows.
  const entry = {
    usage,
    ...(limits.length === 0 ? {} : { limits }),
    ...(reading.timedOut ? { timedOut: true } : {}),
  };
  const cacheWrite = writeCache(cacheDir, CACHE_KEY, entry, cacheTtl(usage, now), now);
  if (options.waitForCache !== false) await cacheWrite;
  return reading;
}
