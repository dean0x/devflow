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
import { MODEL_NAME_RE } from './agent-frontmatter.js';
import { readOwnFileSync } from './read-own-file.js';
import { MISSING_FOLDER, preparePrivateFolder } from './private-folder.js';
import { CLAUDE_MODEL_ALIASES } from './external-models.js';
import { modelCacheDir, writeCache, parseRawEnvelope, MAX_TTL_MS } from './cache.js';
import { resolveProxyBin, RUNTIME_VERSION_RE } from './proxy-state.js';
import { openProxyLog, scrubChildEnv } from './proxy-log.js';
import {
  QUALIFIED_MODEL_ID_RE,
  isRoutingProviderId,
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

/**
 * Maximum bytes buffered from the discovery command's stdout.
 * The live payload is ~1 KB; 256× headroom caps a malformed or hostile
 * response without allowing unbounded allocation. Exceeding this cap causes
 * the result to be treated as a spawn failure.
 */
const STDOUT_CAP = 262_144;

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

/**
 * Maximum bytes for a single cache-entry read in the discovery scanner.
 * The live payload is ~1 KB; 64 KB is 64× headroom. Entries exceeding this
 * cap are treated as corrupt and skipped. Enforced via parseDiscoveryFileContent,
 * the shared helper used by all three enumeration sites.
 */
const MAX_ENTRY_BYTES = 65_536;

/** The exact argv passed to the routing runtime for model discovery.
 *  Must be ['models', '--json'], always, unconditionally.
 *
 *  SAFETY: the routing runtime's CLI dispatch is `positionals[0] ?? "serve"`,
 *  so an empty positional list would default to starting a relay. The argv
 *  constant pins this and T6 asserts it via injectable deps. */
const DISCOVERY_ARGV: readonly ['models', '--json'] = ['models', '--json'];

/** D-CLAUDE-CATALOG: Use the registered Claude rows from the Codex catalog. */
const CLAUDE_DISCOVERY_ARGV = ['models', '--json', '--client', 'codex'] as const;
const CLAUDE_MODEL_FAMILIES: ReadonlySet<string> = new Set(CLAUDE_MODEL_ALIASES);

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * A single routable external model with its aliases.
 * Aliases are already deduplicated and validated (MODEL_NAME_RE, no CLAUDE_MODEL_ALIASES
 * collision, no alias-equals-canonical-id).
 */
export interface ExternalModel {
  /** Canonical routing-runtime model ID, e.g. 'gpt-6.2-sol'. */
  readonly id: string;
  readonly provider: RoutingProviderId;
  /** Short-form aliases in registry order, e.g. ['sol']. May be empty. */
  readonly aliases: readonly string[];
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

interface ParsedClaudeCatalog {
  readonly ids: ReadonlySet<string>;
  readonly aliasToId: ReadonlyMap<string, string>;
}

export type ClaudeModelsCatalog = ModelCatalog<ParsedClaudeCatalog>;
export type ClaudeFallbackCatalog = ({ readonly known: true } & ParsedClaudeCatalog) | { readonly known: false };

export function isClaudeCatalogId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('claude-') && value.length > 'claude-'.length && MODEL_NAME_RE.test(value);
}

/** Resolve a valid qualifier or a bare name in the catalog. */
export function providerOfName(catalog: ExternalModelCatalog, name: string): RoutingProviderId | null {
  const qualified = parseQualifiedModel(name);
  if (qualified.ok) return qualified.value.provider;
  if (qualified.error.kind !== 'unqualified' || !catalog.known || !catalog.aliasToId.has(name)) return null;
  return catalog.models.find(({ id, aliases }) => id === name || aliases.includes(name))?.provider ?? null;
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

  /**
   * Spawn the routing runtime and collect stdout.
   * The production implementation:
   *  - Caps stdout at STDOUT_CAP bytes (overflow → failure, not error).
   *  - Enforces SPAWN_TIMEOUT_MS; sends SIGTERM then SIGKILL after SIGKILL_GRACE_MS.
   *  - Routes stderr to proxy.log (via openProxyLog fd, not bare appendFile).
   *  - Never throws — all OS errors resolve to exitCode: -1.
   *
   * argv is always DISCOVERY_ARGV (['models', '--json']). T6 asserts this.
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
  readonly models: readonly ExternalModel[];
  /** Map each selectable alias or canonical id to its canonical id. */
  readonly aliasToId: ReadonlyMap<string, string>;
  /** Unique names: aliases in registry order, then canonical ids. */
  readonly selectableNames: readonly string[];
  /** Unqualified Cursor ids in the base pool, or null when the policy is unknown. */
  readonly cursorPool: readonly string[] | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCursorPool(cursor: unknown): readonly string[] | null {
  if (!isRecord(cursor) || cursor.qualifier !== ROUTING_PROVIDERS.cursor.qualifier) return null;
  if (!Array.isArray(cursor.basePool)) return null;
  const ids = new Set<string>();
  for (const id of cursor.basePool as unknown[]) {
    if (typeof id === 'string' && QUALIFIED_MODEL_ID_RE.test(id)) ids.add(id);
  }
  return [...ids];
}

// ---------------------------------------------------------------------------
// parseModelsJson — pure, tolerant, never throws
// ---------------------------------------------------------------------------

/**
 * Parse and validate a raw `models --json` payload.
 *
 * Hard-gates (return Err immediately):
 *  - Non-JSON or non-object root
 *  - schemaVersion !== 1 (integer 1; the string "1" also fails)
 *  - kind !== 'models'
 *  - models is not an array
 *  - Zero rows survive row-level filtering
 *
 * Tolerant (drop the offending row, not the payload):
 *  - Missing or wrong-typed required fields on a row
 *  - Provider does not supply rows or declares passthrough routing
 *  - routable !== true or retired !== false
 *  - id fails MODEL_NAME_RE
 *
 * Drop invalid, reserved or duplicate aliases. Read the Cursor pool separately.
 * Pure function: no I/O, no state, never throws.
 */
export function parseModelsJson(raw: string): Result<ParsedCatalog, string> {
  // --- Parse JSON ---
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return Err('invalid JSON');
  }

  if (!isRecord(parsed)) return Err('root is not an object');
  if (parsed.schemaVersion !== 1) return Err('unexpected schemaVersion');
  if (parsed.kind !== 'models') return Err('unexpected kind');
  if (!Array.isArray(parsed.models)) return Err('models is not an array');

  const passthroughProviders = new Set<string>();
  if (Array.isArray(parsed.providers)) {
    for (const provider of parsed.providers as unknown[]) {
      if (isRecord(provider) && typeof provider.id === 'string' && provider.routing === 'passthrough') {
        passthroughProviders.add(provider.id);
      }
    }
  }

  // --- First pass: collect canonical ids of qualifying rows ---
  // Pre-collecting canonical ids allows the alias-dedup check ("drop alias
  // that equals a canonical id") to cover ALL models in the payload, not just
  // models processed before the current one.
  const canonicalIds = new Set<string>();
  const qualifyingRows: { id: string; provider: RoutingProviderId; rawAliases: readonly unknown[] }[] = [];

  for (const row of parsed.models as unknown[]) {
    if (!isRecord(row)) continue;
    const { id, provider, routable, retired, aliases } = row;
    if (typeof id !== 'string' || !MODEL_NAME_RE.test(id)) continue;
    if (typeof provider !== 'string' || !isRoutingProviderId(provider)) continue;
    if (ROUTING_PROVIDERS[provider].catalog !== 'rows' || passthroughProviders.has(provider)) continue;
    if (routable !== true || retired !== false) continue;
    canonicalIds.add(id);
    qualifyingRows.push({ id, provider, rawAliases: Array.isArray(aliases) ? aliases : [] });
  }
  if (qualifyingRows.length === 0) return Err('zero rows survived filtering');

  // Claim each alias once, in registry order across all providers.
  const claudeAliases = new Set<string>(CLAUDE_MODEL_ALIASES);
  const aliasToId = new Map<string, string>();
  const models: ExternalModel[] = [];
  for (const { id, provider, rawAliases } of qualifyingRows) {
    const aliases: string[] = [];
    for (const alias of rawAliases) {
      if (!isRecord(alias) || typeof alias.name !== 'string') continue;
      const { name } = alias;
      if (!MODEL_NAME_RE.test(name) || canonicalIds.has(name) || claudeAliases.has(name) || aliasToId.has(name)) continue;
      aliases.push(name);
      aliasToId.set(name, id);
    }
    models.push({ id, provider, aliases });
  }

  // Place canonical ids after aliases. Set order preserves registry order.
  for (const id of canonicalIds) {
    if (!claudeAliases.has(id)) aliasToId.set(id, id);
  }

  return Ok({
    models,
    aliasToId,
    selectableNames: [...aliasToId.keys()],
    cursorPool: parseCursorPool(parsed.cursor),
  });
}

/** D-CLAUDE-CATALOG: Resolve only built-in family aliases from registered rows. */
export function parseClaudeModelsJson(raw: string): Result<ParsedClaudeCatalog> {
  if (Buffer.byteLength(raw) > STDOUT_CAP) return Err('catalog is too large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return Err('invalid JSON');
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 2 || parsed.kind !== 'models' || parsed.client !== 'codex'
      || !Array.isArray(parsed.models)) return Err('unexpected Claude catalog');

  const ids = new Set<string>();
  const aliasToId = new Map<string, string>();
  for (const row of parsed.models as readonly unknown[]) {
    if (!isRecord(row) || row.provider !== 'claude' || row.registered !== true || !isClaudeCatalogId(row.id)) continue;
    ids.add(row.id);
    if (!Array.isArray(row.aliases)) continue;
    for (const alias of row.aliases as readonly unknown[]) {
      if (typeof alias === 'string' && CLAUDE_MODEL_FAMILIES.has(alias) && !aliasToId.has(alias)) aliasToId.set(alias, row.id);
    }
  }
  return ids.size === 0 ? Err('zero rows survived filtering') : Ok({ ids, aliasToId });
}

type DiscoverySpec<T> = Readonly<{
  prefix: string;
  argv: readonly string[];
  parse: (raw: string) => Result<T>;
  allowOtherVersions: boolean;
}>;

const EXTERNAL_SPEC = {
  prefix: 'external-models-v1-', argv: DISCOVERY_ARGV, parse: parseModelsJson, allowOtherVersions: true,
} satisfies DiscoverySpec<ParsedCatalog>;
/** D-CLAUDE-CATALOG: Another relay version cannot prove a Claude id is still registered. */
const CLAUDE_SPEC = {
  prefix: 'claude-models-v1-', argv: CLAUDE_DISCOVERY_ARGV, parse: parseClaudeModelsJson, allowOtherVersions: false,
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

function cacheEntries(cacheDir: string, prefix: string): string[] {
  const dir = fs.opendirSync(cacheDir);
  try {
    const matches: string[] = [];
    for (let index = 0; index <= MAX_CACHE_SCAN_ENTRIES; index++) {
      const entry = dir.readSync();
      if (entry === null) return matches;
      if (index === MAX_CACHE_SCAN_ENTRIES) break;
      if (entry.isFile() && entry.name.startsWith(prefix)) matches.push(entry.name);
    }
    return [];
  } finally {
    dir.closeSync();
  }
}

function newestEntry<T>(cacheDir: string, spec: DiscoverySpec<T>, key?: string): CacheEntry | null {
  if (key !== undefined) return readDiscoveryEntry(cacheDir, `${key}.json`);
  let best: CacheEntry | null = null;
  for (const filename of cacheEntries(cacheDir, spec.prefix)) {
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
async function pruneOldEntries(cacheDir: string, prefix: string, logPath: string): Promise<void> {
  try {
    const folders = prepareModelCacheFolder(cacheDir);
    if (!folders.ok) {
      await reportCacheFolderError(logPath, folders.error);
      return;
    }
    const candidates: { filename: string; timestamp: number }[] = [];
    for (const filename of cacheEntries(cacheDir, prefix)) {
      if (filename.includes('.json.tmp.')) {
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
          let stdout = '';
          let overflowed = false;

          proc.stdout?.on('data', (chunk: Buffer) => {
            if (overflowed || resolved) return;
            stdout += chunk.toString('utf-8');
            if (stdout.length > STDOUT_CAP) {
              overflowed = true;
              stdout = '';
              // Trigger SIGTERM; the timeout handler fires after SPAWN_TIMEOUT_MS
              // and will schedule SIGKILL. This avoids duplicating the escalation
              // logic here.
              try { proc.kill(); } catch { /* already dead */ }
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
                resolve({ exitCode: code ?? 1, stdout, timedOut: false });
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
    if (current !== null && isFresh(current)) {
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
          await pruneOldEntries(cacheDir, spec.prefix, logPath);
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

/** Read the latest external catalog without a process or a version check. */
export function getExternalModelsCached(cacheDir: string, version?: string): ExternalModelCatalog {
  return cachedModels(EXTERNAL_SPEC, cacheDir, version);
}

/** D-CLAUDE-CATALOG: Refresh can require an exact version. Cache-only callers need no binary. */
export function getClaudeModelsCached(cacheDir: string, version?: string): ClaudeModelsCatalog {
  return cachedModels(CLAUDE_SPEC, cacheDir, version);
}
