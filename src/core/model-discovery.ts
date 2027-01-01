/**
 * @file model-discovery.ts
 *
 * Discovers routable external models from the routing runtime.
 * The only impure piece of the external-model-routing design.
 *
 * Pure core-layer module — no adapter imports.
 * Catalog commands run from devflow's private cache folder.
 * discoverExternalModels never throws or rejects — every
 *   failure path returns { known: false }.
 * Real-binary tests (T1–T4) live in tests/, never in
 *   tests/integration/ which is excluded from npm test by vitest.config.ts.
 *
 * Branding constraint: the routing runtime package name ("subswitch") must
 * NEVER appear in user-visible strings, CLI output, or error messages. It is
 * permitted in logs (proxy.log), code comments, and env var names.
 */

import * as fs from 'node:fs';
import { promises as fsAsync } from 'node:fs';
import * as path from 'node:path';
import { spawn as cpSpawn } from 'node:child_process';
import { EFFORT_LEVELS, MODEL_NAME_RE, type EffortLevel } from './agent-frontmatter.js';
import { readOwnFileSync } from './read-own-file.js';
import { MISSING_FOLDER, preparePrivateFolder } from './private-folder.js';
import { CLAUDE_MODEL_ALIASES, isClaudeModelName } from './external-models.js';
import { modelCacheDir, writeCache, parseRawEnvelope, MAX_TTL_MS } from './cache.js';
import { resolveProxyBin, RUNTIME_VERSION_RE } from './proxy-state.js';
import { openProxyLog, scrubChildEnv } from './proxy-log.js';
import {
  QUALIFIED_MODEL_ID_RE,
  checkModelLinePair,
  isRoutingProviderId,
  type ModelLineEntry,
  parseQualifiedModel,
  ROUTING_PROVIDERS,
  type RoutingProviderId,
} from './routing-providers.js';

// ---------------------------------------------------------------------------
// Result type (local pattern, mirrors proxy-state.ts)
// ---------------------------------------------------------------------------

export type Result<T, E = string> = { ok: true; value: T } | { ok: false; error: E };

function Ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

function Err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** TTL for live discovery results. 24 h is the effective invalidator; version
 *  changes are the REAL invalidator since the model registry ships in the
 *  routing runtime package, so it cannot change without the version changing. */
const CACHE_TTL_MS = 24 * 60 * 60 * 1_000;

/**
 * Maximum number of discovery cache entries to retain.
 * Oldest entries beyond this limit are pruned after each successful live write
 * so the cache directory has a fixed upper bound.
 */
const CACHE_PRUNE_KEEP = 3;
// A normal catalog has three entries. Do not hold the update lock for an unlimited directory walk.
const MAX_CACHE_SCAN_ENTRIES = 128;

/** The pinned schema 4 catalog uses less than 32 KiB with no user config. */
const STDOUT_CAP = 262_144;
const MAX_CATALOG_ROWS = 1_024;

/**
 * Discovery spawn timeout (ms). A child that does not close its stdout pipe
 * within this window receives SIGTERM followed by a SIGKILL escalation after
 * SIGKILL_GRACE_MS. Zero retries — the stale cache is the retry.
 *
 * The window must outlast a cold start on a loaded machine: the first exec of
 * node with the routing runtime took 1.0-5.4 s in measurement while the OS vetted
 * the new process. A shorter window reports an installed runtime as unknown. The
 * test harness bounds (tests/model-discovery.test.ts) use a wider margin than this
 * measured range.
 *
 * Exported so tests can derive timing bounds without mirroring the literal.
 */
export const SPAWN_TIMEOUT_MS = 6_000;

/**
 * Grace period (ms) between SIGTERM and SIGKILL escalation. Unreffed so the
 * timer never prevents the Node.js event loop from exiting on its own.
 *
 * Exported so tests can derive timing bounds without mirroring the literal.
 */
export const SIGKILL_GRACE_MS = 2_000;

/**
 * Maximum bytes written per log failure message. Prevents a single log write
 * from growing proxy.log unexpectedly. Discovery runs while the relay is up
 * so rotateProxyLogIfLarge MUST NOT be called here (PRE-SPAWN ONLY invariant).
 */
const LOG_WRITE_CAP = 2_048;

/** A JSON string can double the byte count of raw JSON. Leave room for the envelope. */
const MAX_ENTRY_BYTES = 2 * STDOUT_CAP + 1_024;

/** Keep the `models` positional: the relay defaults to `serve` with no positional. */
const DISCOVERY_ARGV = ['models', '--json', '--schema-version', '4'] as const;

/** D-CLAUDE-CATALOG: Schema 3 lists the Claude models that Claude Code can use. */
const CLAUDE_DISCOVERY_ARGV = ['models', '--json', '--schema-version', '3', '--client', 'claude-code'] as const;
const CLAUDE_MODEL_FAMILIES: ReadonlySet<string> = new Set(CLAUDE_MODEL_ALIASES);
/** A family and its version. A release date at the end is not a version part. */
const CLAUDE_FAMILY_ID_RE = /^claude-([a-z]+)-(\d{1,2}(?:-\d{1,2})*)(?:-\d{8})?$/;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ExternalModel {
  readonly provider: RoutingProviderId;
  readonly family: string | null;
  readonly resolvedId: string;
  readonly modelLine: string;
  readonly routedName: string;
  readonly efforts: readonly EffortLevel[];
  readonly contextWindow: number | null;
  readonly picker: boolean;
  readonly routable: boolean;
  readonly retired: boolean;
}

/**
 * Result of a model-discovery attempt.
 *
 * { known: false } when the runtime is unavailable, the spawn fails, all
 * cache entries are absent/stale, or the payload contains zero valid rows.
 * This keeps the known vs. unknown distinction explicit — [] would conflate
 * "runtime reports no models" with "could not ask".
 */
type CatalogSource = 'live' | 'cache' | 'stale-cache';
type ModelCatalog<T> = (T & { readonly known: true; readonly source: CatalogSource }) | { readonly known: false };
export type ExternalModelCatalog = ModelCatalog<ParsedCatalog>;

export type EntryProvider = { kind: 'claude' | 'mismatch' | 'unproven' }
  | { kind: 'agreed'; provider: RoutingProviderId }
  | { kind: 'legacy'; provider: RoutingProviderId | null };

/** D-MODEL-PROVIDER-PAIR: A display cache from another relay cannot prove a bare pair. */
export function providerOfEntry(catalog: ExternalModelCatalog, entry: ModelLineEntry, relayVersion?: string | null): EntryProvider {
  const pair = checkModelLinePair(entry);
  switch (pair.kind) {
    case 'bare': {
      const owner = provedBareOwner(catalog, entry.model, relayVersion);
      if (owner === undefined) return { kind: 'unproven' };
      return owner === pair.provider ? { kind: 'agreed', provider: owner } : { kind: 'mismatch' };
    }
    case 'legacy': return { kind: 'legacy', provider: providerOfName(catalog, entry.model ?? '') };
    case 'agreed': return { kind: 'agreed', provider: pair.provider };
    case 'claude': return { kind: 'claude' };
    case 'mismatch': return { kind: 'mismatch' };
  }
}

/**
 * D-SAVED-CHOICE-PROOF: The list of this exact relay version proves which provider owns a bare name, at any age.
 * The names ship in the relay package, so only another version can give a name to another provider.
 */
export function isCatalogOfRelay(catalog: ExternalModelCatalog, relayVersion?: string | null): catalog is ExternalModelCatalog & { known: true } {
  return catalog.known && relayVersion != null && catalog.subswitchVersion === relayVersion;
}

function provedBareOwner(catalog: ExternalModelCatalog, model: string | undefined, relayVersion?: string | null): RoutingProviderId | undefined {
  if (model === undefined || !isCatalogOfRelay(catalog, relayVersion)) return undefined;
  const line = catalog.bareLines.get(model);
  if (line !== undefined) return line.provider;
  // The relay also routes the exact id of a model that it lists by a bare name.
  const owners = new Set([...catalog.bareLines.values()].filter(row => row.resolvedId === model).map(row => row.provider));
  return owners.size === 1 ? [...owners][0] : undefined;
}

interface ParsedClaudeCatalog {
  readonly ids: ReadonlySet<string>;
  readonly aliasToId: ReadonlyMap<string, string>;
}

export type ClaudeModelsCatalog = ModelCatalog<ParsedClaudeCatalog>;
export type ClaudeFallbackCatalog = ({ readonly known: true } & ParsedClaudeCatalog) | { readonly known: false };

export function isClaudeCatalogId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('claude-') && value.length > 'claude-'.length && MODEL_NAME_RE.test(value);
}

/** Resolve a qualifier, then an exact bare owner, then an unambiguous local family. */
export function providerOfName(catalog: ExternalModelCatalog, name: string): RoutingProviderId | null {
  const qualified = parseQualifiedModel(name);
  if (qualified.ok) return qualified.value.provider;
  if (qualified.error.kind !== 'unqualified' || !catalog.known || isClaudeModelName(name)) return null;
  const bare = catalog.bareLines.get(name);
  if (bare !== undefined) return bare.provider;
  let match: RoutingProviderId | null = null;
  for (const [provider, rows] of catalog.families) {
    if (!rows.has(name)) continue;
    if (match !== null) return null;
    match = provider;
  }
  return match;
}

// ---------------------------------------------------------------------------
// Injectable dependencies (for testing without real processes)
// ---------------------------------------------------------------------------

/** Return type of resolveProxyBin — derived rather than duplicated. */
type ResolveProxyBinResult = Awaited<ReturnType<typeof resolveProxyBin>>;

/**
 * Injectable seam for discoverExternalModels.
 * All fields are optional; omit a field to use the production implementation.
 *
 * Exposes the spawn call so tests can:
 *  - Assert exact argv (T6: guards against conditional argv that degenerates
 *    to [] which triggers the relay's default "serve" dispatch).
 *  - Feed stub binaries covering each degradation path (T4).
 *  - Control the bin resolver to test cache pruning independently of the
 *    installed runtime version (T12/AC-P7).
 */
export interface ModelDiscoveryDeps {
  /**
   * Override proxy-bin resolution. Default: real resolveProxyBin() from
   * proxy-state.ts (reads from devflow's own node_modules, never proxy.json).
   */
  resolveProxyBin?(): Promise<ResolveProxyBinResult>;

  /** D-CLAUDE-CATALOG: A named fallback must use the validator's catalog version. */
  readonly requiredVersion?: string;
  /** D-MODEL-CHOICES: Picker open rechecks even a warm catalog. */
  readonly bypassCache?: boolean;

  /**
   * Spawn the routing runtime and collect stdout.
   * The production implementation:
   *  - Caps stdout at STDOUT_CAP bytes (overflow → failure, not error).
   *  - Enforces SPAWN_TIMEOUT_MS; sends SIGTERM then SIGKILL after SIGKILL_GRACE_MS.
   *  - Routes stderr to proxy.log (via openProxyLog fd, not bare appendFile).
   *  - Never throws — all OS errors resolve to exitCode: -1.
   *
   * argv uses the discovery spec for the requested catalog.
   */
  spawnAndCollect?(opts: {
    execPath: string;
    binPath: string;
    argv: readonly string[];
    env: NodeJS.ProcessEnv;
    cwd: string;
  }): Promise<{ exitCode: number; stdout: string; timedOut: boolean }>;
}

// ---------------------------------------------------------------------------
// Parsed-catalog internal type (source is added by callers)
// ---------------------------------------------------------------------------

export interface ParsedCatalog {
  readonly rows: readonly ExternalModel[];
  readonly bareLines: ReadonlyMap<string, ExternalModel>;
  readonly families: ReadonlyMap<RoutingProviderId, ReadonlyMap<string, ExternalModel>>;
  readonly subswitchVersion: string | null;
  readonly droppedRows: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isReserved(name: string): boolean {
  return name === 'default' || name === 'best' || name === 'inherit' || name.startsWith('claude-');
}

/** D-MODEL-LINE: Validate the relay's exact model line. Never build one from its parts. */
function parseExternalRow(raw: unknown): ExternalModel | null {
  if (!isRecord(raw)) return null;
  const { provider, family, resolvedId, bareName, routedName, modelLine, picker, routable, retired } = raw;
  if (typeof provider !== 'string' || !isRoutingProviderId(provider)) return null;
  const policy = ROUTING_PROVIDERS[provider];
  if (policy.catalog !== 'rows' || typeof resolvedId !== 'string' || !QUALIFIED_MODEL_ID_RE.test(resolvedId)
      || (family !== null && (typeof family !== 'string' || !QUALIFIED_MODEL_ID_RE.test(family)))
      || typeof modelLine !== 'string' || typeof routedName !== 'string'
      || typeof picker !== 'boolean' || typeof routable !== 'boolean' || typeof retired !== 'boolean') return null;

  const name = family ?? resolvedId;
  if (isReserved(name)) return null;
  const routed = parseQualifiedModel(routedName);
  if (!routed.ok || routed.value.provider !== provider || isReserved(routed.value.id)
      || (routed.value.id !== name && routed.value.id !== resolvedId)) return null;
  if (bareName === null) {
    if (modelLine !== routedName || routed.value.id !== name) return null;
  } else if (typeof bareName !== 'string' || !MODEL_NAME_RE.test(bareName)
      || isClaudeModelName(bareName) || isReserved(bareName) || modelLine !== bareName) {
    return null;
  }
  if (isClaudeModelName(name) && !(family !== null && CLAUDE_MODEL_FAMILIES.has(family)
      && 'claudeFamilies' in policy && policy.claudeFamilies === 'qualified' && bareName === null)) return null;

  const { contextWindow } = raw;
  const efforts: readonly unknown[] = Array.isArray(raw.efforts) ? raw.efforts : [];
  return {
    provider, family, resolvedId, modelLine, routedName, picker, routable, retired,
    contextWindow: typeof contextWindow === 'number' && Number.isSafeInteger(contextWindow) && contextWindow > 0 ? contextWindow : null,
    efforts: EFFORT_LEVELS.filter(effort => efforts.includes(effort)),
  };
}

/** D-CATALOG-INDEX: Exact bare ownership and provider-local picker names are separate. */
export function parseModelsJson(raw: string): Result<ParsedCatalog> {
  if (Buffer.byteLength(raw) > STDOUT_CAP) return Err('catalog is too large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return Err('invalid JSON');
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 4 || parsed.kind !== 'models' || parsed.client !== 'claude-code'
      || !Array.isArray(parsed.families) || parsed.families.length > MAX_CATALOG_ROWS) return Err('unexpected model catalog');

  const valid: ExternalModel[] = [];
  const claims = new Map<string, number>();
  const localClaims = new Map<string, number>();
  const idOwners = new Map<string, RoutingProviderId | null>();
  for (const candidate of parsed.families as readonly unknown[]) {
    const row = parseExternalRow(candidate);
    if (row === null) continue;
    valid.push(row);
    claims.set(row.modelLine, (claims.get(row.modelLine) ?? 0) + 1);
    if (row.picker && row.routable && !row.retired) {
      const key = `${row.provider}:${row.family ?? row.resolvedId}`;
      localClaims.set(key, (localClaims.get(key) ?? 0) + 1);
    }
  }
  // A provider with no bare line in the catalog needs its qualifier, so its IDs claim no bare line.
  const bareProviders = new Set(valid.filter(row => row.modelLine !== row.routedName).map(row => row.provider));
  for (const row of valid) {
    if (!bareProviders.has(row.provider)) continue;
    const owner = idOwners.get(row.resolvedId);
    idOwners.set(row.resolvedId, owner === undefined || owner === row.provider ? row.provider : null);
  }

  const rows = valid.filter(row => {
    if (claims.get(row.modelLine) !== 1) return false;
    if ((localClaims.get(`${row.provider}:${row.family ?? row.resolvedId}`) ?? 0) > 1) return false;
    const owner = idOwners.get(row.modelLine);
    return owner === undefined || owner === row.provider;
  });
  if (rows.length === 0) return Err('zero rows survived filtering');
  const bareLines = new Map<string, ExternalModel>();
  const families = new Map<RoutingProviderId, Map<string, ExternalModel>>();
  for (const row of rows) {
    if (MODEL_NAME_RE.test(row.modelLine)) bareLines.set(row.modelLine, row);
    if (!row.picker || !row.routable || row.retired) continue;
    const names = families.get(row.provider) ?? new Map<string, ExternalModel>();
    names.set(row.family ?? row.resolvedId, row);
    families.set(row.provider, names);
  }
  const { subswitchVersion } = parsed;
  return Ok({
    rows, bareLines, families, droppedRows: parsed.families.length - rows.length,
    subswitchVersion: typeof subswitchVersion === 'string' && RUNTIME_VERSION_RE.test(subswitchVersion) ? subswitchVersion : null,
  });
}

/** Compare version parts as numbers. A missing part is lower than each number. */
function compareVersionParts(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? -1) - (right[index] ?? -1);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** D-CLAUDE-CATALOG: A family alias is the ID with the highest version. The list order is not a version order. */
export function parseClaudeModelsJson(raw: string): Result<ParsedClaudeCatalog> {
  if (Buffer.byteLength(raw) > STDOUT_CAP) return Err('catalog is too large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return Err('invalid JSON');
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 3 || parsed.kind !== 'models' || parsed.client !== 'claude-code'
      || !isRecord(parsed.models) || !Array.isArray(parsed.models.claude)) return Err('unexpected Claude catalog');

  const ids = new Set((parsed.models.claude as readonly unknown[]).filter(isClaudeCatalogId));
  if (ids.size === 0) return Err('zero rows survived filtering');
  const newest = new Map<string, { readonly id: string; readonly version: readonly number[] }>();
  for (const id of ids) {
    const [, family, digits] = CLAUDE_FAMILY_ID_RE.exec(id) ?? [];
    if (family === undefined || digits === undefined || !CLAUDE_MODEL_FAMILIES.has(family)) continue;
    const version = digits.split('-').map(Number);
    const best = newest.get(family);
    if (best === undefined || compareVersionParts(version, best.version) > 0) newest.set(family, { id, version });
  }
  return Ok({ ids, aliasToId: new Map([...newest].map(([family, { id }]) => [family, id])) });
}

type DiscoverySpec<T> = Readonly<{
  prefix: string;
  /** The prefix of the older reply form. A live write removes its entries. */
  retiredPrefix: string;
  argv: readonly string[];
  parse: (raw: string) => Result<T>;
  allowOtherVersions: boolean;
}>;

const EXTERNAL_SPEC = {
  prefix: 'external-models-v2-', retiredPrefix: 'external-models-v1-', argv: DISCOVERY_ARGV, parse: parseModelsJson, allowOtherVersions: true,
} satisfies DiscoverySpec<ParsedCatalog>;
/** D-CLAUDE-CATALOG: Another relay version cannot prove that a Claude id is still available. */
const CLAUDE_SPEC = {
  prefix: 'claude-models-v2-', retiredPrefix: 'claude-models-v1-', argv: CLAUDE_DISCOVERY_ARGV, parse: parseClaudeModelsJson,
  allowOtherVersions: false,
} satisfies DiscoverySpec<ParsedClaudeCatalog>;

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

/**
 * Parse raw bytes from a discovery cache file.
 *
 * Single shared helper for all three enumeration sites. Enforces MAX_ENTRY_BYTES
 * to bound memory allocation on corrupt or oversized entries. Pure: no I/O.
 * Callers own the read (sync or async).
 *
 * Returns null when the entry exceeds the size cap, fails JSON/envelope
 * parsing, or contains a non-string data field.
 */
function parseDiscoveryFileContent(
  buf: Buffer,
): { data: string; timestamp: number; ttl: number } | null {
  if (buf.length > MAX_ENTRY_BYTES) return null;
  const envelope = parseRawEnvelope(buf.toString('utf-8'));
  if (envelope === null || typeof envelope.data !== 'string') return null;
  return { data: envelope.data, timestamp: envelope.timestamp, ttl: envelope.ttl };
}

type CacheEntry = NonNullable<ReturnType<typeof parseDiscoveryFileContent>>;

type CacheFolderError = { folder: 'cache' | 'models'; reason: string };

function prepareModelCacheFolder(cacheDir: string, create = false): Result<undefined, CacheFolderError> {
  const parent = path.dirname(cacheDir);
  if (path.resolve(cacheDir) !== cacheDir || parent === path.parse(parent).root) {
    return Err({ folder: 'models', reason: 'its path is not a normalized model cache path' });
  }
  const options = { create, repair: true };
  const cache = preparePrivateFolder(parent, options);
  if (!cache.ok) return Err({ folder: 'cache', reason: cache.error });
  const models = preparePrivateFolder(cacheDir, options);
  return models.ok ? Ok(undefined) : Err({ folder: 'models', reason: models.error });
}

async function reportCacheFolderError(logPath: string, { folder, reason }: CacheFolderError): Promise<{ known: false }> {
  await appendDiscoveryLog(logPath, `[model-discovery] Cannot use ${folder} folder: ${reason}.`);
  return { known: false };
}

function readDiscoveryEntry(cacheDir: string, filename: string): CacheEntry | null {
  const read = readOwnFileSync(path.join(cacheDir, filename), { mode: 'any', maxBytes: MAX_ENTRY_BYTES });
  return read.kind === 'ok' ? parseDiscoveryFileContent(read.bytes) : null;
}

function cacheEntries(cacheDir: string, matchesName: (name: string) => boolean): string[] {
  const dir = fs.opendirSync(cacheDir);
  try {
    const matches: string[] = [];
    for (let index = 0; index <= MAX_CACHE_SCAN_ENTRIES; index++) {
      const entry = dir.readSync();
      if (entry === null) return matches;
      if (index === MAX_CACHE_SCAN_ENTRIES) break;
      if (entry.isFile() && matchesName(entry.name)) matches.push(entry.name);
    }
    return [];
  } finally {
    dir.closeSync();
  }
}

function newestEntry<T>(cacheDir: string, spec: DiscoverySpec<T>, key?: string): CacheEntry | null {
  if (key !== undefined) return readDiscoveryEntry(cacheDir, `${key}.json`);
  let best: CacheEntry | null = null;
  for (const filename of cacheEntries(cacheDir, name => name.startsWith(spec.prefix))) {
    if (!filename.endsWith('.json')) continue;
    const entry = readDiscoveryEntry(cacheDir, filename);
    if (entry !== null && (best === null || entry.timestamp > best.timestamp) && spec.parse(entry.data).ok) best = entry;
  }
  return best;
}

function isFresh(entry: CacheEntry): boolean {
  return Date.now() - entry.timestamp < Math.min(Math.abs(entry.ttl), MAX_TTL_MS);
}

/** Keep at most three cache entries per catalog. */
async function pruneOldEntries(
  cacheDir: string, { prefix, retiredPrefix }: Pick<DiscoverySpec<unknown>, 'prefix' | 'retiredPrefix'>, logPath: string,
): Promise<void> {
  try {
    const folders = prepareModelCacheFolder(cacheDir);
    if (!folders.ok) {
      await reportCacheFolderError(logPath, folders.error);
      return;
    }
    const isRetired = (name: string) => name.startsWith(retiredPrefix);
    const candidates: { filename: string; timestamp: number }[] = [];
    for (const filename of cacheEntries(cacheDir, name => name.startsWith(prefix) || isRetired(name))) {
      if (filename.includes('.json.tmp.') || (isRetired(filename) && filename.endsWith('.json'))) {
        await fsAsync.unlink(path.join(cacheDir, filename)).catch(() => undefined);
      } else if (filename.endsWith('.json')) {
        const entry = readDiscoveryEntry(cacheDir, filename);
        if (entry !== null) candidates.push({ filename, timestamp: entry.timestamp });
      }
    }
    candidates.sort((a, b) => b.timestamp - a.timestamp);
    for (const { filename } of candidates.slice(CACHE_PRUNE_KEEP)) {
      await fsAsync.unlink(path.join(cacheDir, filename)).catch(() => undefined);
    }
  } catch {
    // Discovery still succeeds if the cache cannot be pruned.
  }
}

// ---------------------------------------------------------------------------
// Log helper
// ---------------------------------------------------------------------------

/**
 * Append a failure reason to proxy.log.
 *
 * Uses openProxyLog (not bare appendFile) to preserve the 0600 mode
 * hardening from commit 2120891. Caps writes to LOG_WRITE_CAP bytes.
 * MUST NOT call rotateProxyLogIfLarge — that carries a PRE-SPAWN ONLY
 * invariant; discovery runs while the relay is up.
 * Non-fatal: a log-write failure must never surface to the caller.
 */
export async function appendDiscoveryLog(logPath: string, msg: string): Promise<void> {
  try {
    const handle = await openProxyLog(logPath);
    try {
      // Remove control characters before you add the log line separator.
      // eslint-disable-next-line no-control-regex
      const line = `${msg.replace(/[\x00-\x1f\x7f]/g, ' ')}\n`;
      // Encode first, then slice bytes — slicing the JS string first would
      // slice UTF-16 code units before encoding, allowing up to ~4× the intended
      // byte cap for non-ASCII content.
      await handle.write(Buffer.from(line).subarray(0, LOG_WRITE_CAP));
    } finally {
      await handle.close();
    }
  } catch {
    // Non-fatal
  }
}

// ---------------------------------------------------------------------------
// Real spawn implementation
// ---------------------------------------------------------------------------

type SpawnAndCollect = NonNullable<ModelDiscoveryDeps['spawnAndCollect']>;
type SpawnOutcome = Awaited<ReturnType<SpawnAndCollect>> | { folderError: CacheFolderError };

/**
 * Build the production spawnAndCollect function for a given log path.
 *
 * Spawns `process.execPath [binPath, ...argv]` from devflow's private cache folder.
 * Caps stdout at STDOUT_CAP bytes; enforces
 * SPAWN_TIMEOUT_MS with SIGKILL escalation after SIGKILL_GRACE_MS.
 *
 * The child's stderr goes to proxy.log via logFd so failure reasons are
 * visible without bloating the log with normal-operation output.
 *
 * A rejected cache folder returns its cause without a spawn.
 */
function buildRealSpawnAndCollect(logPath: string): (...args: Parameters<SpawnAndCollect>) => Promise<SpawnOutcome> {
  return async (opts) => {
    let logHandle: Awaited<ReturnType<typeof openProxyLog>> | null = null;
    try {
      logHandle = await openProxyLog(logPath);
    } catch {
      // If proxy.log cannot be opened, spawn without a log fd (stderr → pipe)
    }

    try {
      const folders = prepareModelCacheFolder(opts.cwd);
      if (!folders.ok) return { folderError: folders.error };
      return await new Promise<{ exitCode: number; stdout: string; timedOut: boolean }>(
        (resolve) => {
          const proc = cpSpawn(
            opts.execPath,
            [opts.binPath, ...opts.argv],
            {
              env: opts.env,
              // stderr goes to proxy.log fd; stdout is piped for collection
              stdio: ['ignore', 'pipe', logHandle ? logHandle.fd : 'pipe'],
              cwd: opts.cwd,
            },
          );

          let resolved = false;
          const chunks: Buffer[] = [];
          let bytes = 0;
          let overflowed = false;

          proc.stdout?.on('data', (chunk: Buffer) => {
            if (overflowed || resolved) return;
            bytes += chunk.length;
            if (bytes > STDOUT_CAP) {
              overflowed = true;
              chunks.length = 0;
              // Trigger SIGTERM; the timeout handler fires after SPAWN_TIMEOUT_MS
              // and will schedule SIGKILL. This avoids duplicating the escalation
              // logic here.
              try { proc.kill(); } catch { /* already dead */ }
            } else {
              chunks.push(chunk);
            }
          });

          const timer = setTimeout(() => {
            if (!resolved) {
              resolved = true;
              try { proc.kill(); } catch { /* already dead */ }
              // SIGKILL escalation after grace — unreffed so it does not hold
              // the event loop open if everything else has settled.
              const sigkill = setTimeout(() => {
                try { proc.kill('SIGKILL'); } catch { /* already dead */ }
              }, SIGKILL_GRACE_MS);
              sigkill.unref();
              resolve({ exitCode: 1, stdout: '', timedOut: true });
            }
          }, SPAWN_TIMEOUT_MS);

          proc.on('close', (code) => {
            if (!resolved) {
              resolved = true;
              clearTimeout(timer);
              if (overflowed) {
                resolve({ exitCode: 1, stdout: '', timedOut: false });
              } else {
                resolve({ exitCode: code ?? 1, stdout: Buffer.concat(chunks, bytes).toString('utf-8'), timedOut: false });
              }
            }
          });

          // OS-level spawn failure (EMFILE, ENOMEM, EAGAIN): must be caught or
          // it becomes an uncaught exception. Resolve cleanly with exitCode: -1.
          proc.on('error', () => {
            if (!resolved) {
              resolved = true;
              clearTimeout(timer);
              resolve({ exitCode: -1, stdout: '', timedOut: false });
            }
          });
        },
      );
    } finally {
      if (logHandle) {
        await logHandle.close();
      }
    }
  };
}

async function discoverModels<T>(spec: DiscoverySpec<T>, cacheDir: string, logPath: string,
  deps?: ModelDiscoveryDeps): Promise<ModelCatalog<T>> {
  try {
    // Resolve the installed binary live, never from the saved proxy state.
    const bin = await (deps?.resolveProxyBin ?? resolveProxyBin)();
    if (!bin.ok) return { known: false };
    const { binPath, version } = bin.value;
    if (deps?.requiredVersion !== undefined && version !== deps.requiredVersion) return { known: false };
    const folders = prepareModelCacheFolder(cacheDir, true);
    if (!folders.ok) return reportCacheFolderError(logPath, folders.error);
    const key = cacheKey(spec, version);
    const current = key !== undefined ? readDiscoveryEntry(cacheDir, `${key}.json`) : null;
    if (deps?.bypassCache !== true && current !== null && isFresh(current)) {
      const parsed = spec.parse(current.data);
      if (parsed.ok) return { known: true, ...parsed.value, source: 'cache' };
    }

    // D-EFR-6: The registry must not include user config. Keep the explicit config path unset.
    const env = { ...scrubChildEnv(), NO_COLOR: '1', XDG_CONFIG_HOME: cacheDir };
    const spawn = deps?.spawnAndCollect ?? buildRealSpawnAndCollect(logPath);
    const result = await spawn({ execPath: process.execPath, binPath, argv: spec.argv, env, cwd: cacheDir })
      .catch(() => ({ exitCode: -1, stdout: '', timedOut: false }));
    if ('folderError' in result) return reportCacheFolderError(logPath, result.folderError);
    const afterSpawn = prepareModelCacheFolder(cacheDir);
    if (!afterSpawn.ok) return reportCacheFolderError(logPath, afterSpawn.error);
    if (result.exitCode === 0 && !result.timedOut && result.stdout.length > 0) {
      const parsed = spec.parse(result.stdout);
      if (parsed.ok) {
        if (key !== undefined) {
          await writeCache(cacheDir, key, result.stdout, CACHE_TTL_MS);
          await pruneOldEntries(cacheDir, spec, logPath);
        }
        return { known: true, ...parsed.value, source: 'live' };
      }
      await appendDiscoveryLog(logPath, `[model-discovery] parse failed: ${parsed.error}`);
    } else {
      const reason = result.timedOut ? 'spawn timed out' : `spawn exited ${result.exitCode}`;
      await appendDiscoveryLog(logPath, `[model-discovery] ${reason}`);
    }

    const beforeFallback = prepareModelCacheFolder(cacheDir);
    if (!beforeFallback.ok) return reportCacheFolderError(logPath, beforeFallback.error);
    if (deps?.bypassCache === true && current !== null && isFresh(current)) {
      const parsed = spec.parse(current.data);
      if (parsed.ok) return { known: true, ...parsed.value, source: 'cache' };
    }
    const stale = spec.allowOtherVersions && deps?.requiredVersion === undefined ? newestEntry(cacheDir, spec) : current;
    if (stale !== null) {
      const parsed = spec.parse(stale.data);
      if (parsed.ok) return { known: true, ...parsed.value, source: 'stale-cache' };
    }
  } catch {
    // A failed catalog read must not block agent setup or refresh.
  }
  return { known: false };
}

function cacheKey<T>(spec: DiscoverySpec<T>, version: string | undefined): string | undefined {
  return version !== undefined && RUNTIME_VERSION_RE.test(version) ? `${spec.prefix}${version}` : undefined;
}

function cachedModels<T>(spec: DiscoverySpec<T>, cacheDir: string, version?: string): ModelCatalog<T> {
  try {
    const key = cacheKey(spec, version);
    if (key === undefined && version !== undefined) return { known: false };
    const folders = prepareModelCacheFolder(cacheDir);
    if (!folders.ok) {
      const devflowDir = path.dirname(path.dirname(cacheDir));
      if (folders.error.reason !== MISSING_FOLDER && path.isAbsolute(devflowDir) && modelCacheDir(devflowDir) === cacheDir) {
        void reportCacheFolderError(path.join(devflowDir, 'logs', 'proxy.log'), folders.error);
      }
      return { known: false };
    }
    const entry = newestEntry(cacheDir, spec, key);
    if (entry !== null) {
      const parsed = spec.parse(entry.data);
      if (parsed.ok) return { known: true, ...parsed.value, source: isFresh(entry) ? 'cache' : 'stale-cache' };
    }
  } catch {
    // An unreadable cache is unknown.
  }
  return { known: false };
}

export function discoverExternalModels(cacheDir: string, logPath: string, deps?: ModelDiscoveryDeps): Promise<ExternalModelCatalog> {
  return discoverModels(EXTERNAL_SPEC, cacheDir, logPath, deps);
}

export function discoverClaudeModels(cacheDir: string, logPath: string, deps?: ModelDiscoveryDeps): Promise<ClaudeModelsCatalog> {
  return discoverModels(CLAUDE_SPEC, cacheDir, logPath, deps);
}

/** Read the cache without a process. Only the entry of the exact version can prove a saved bare pair. */
export function getExternalModelsCached(cacheDir: string, version?: string, options?: {
  /** Allow a different version to supply display and legacy names on an exact miss. */
  displayFallback?: boolean;
}): ExternalModelCatalog {
  const catalog = cachedModels(EXTERNAL_SPEC, cacheDir, version);
  return !catalog.known && version !== undefined && options?.displayFallback === true
    ? cachedModels(EXTERNAL_SPEC, cacheDir) : catalog;
}

/** D-CLAUDE-CATALOG: Refresh can require an exact version. Cache-only callers need no binary. */
export function getClaudeModelsCached(cacheDir: string, version?: string): ClaudeModelsCatalog {
  return cachedModels(CLAUDE_SPEC, cacheDir, version);
}
