/**
 * Proxy state persistence and routing config helpers for the Devflow external
 * model routing feature.
 *
 * Pure core-layer module — no Claude Code adapter concerns.
 * Never call process.exit() inside finally-guarded scopes; all
 *   fallible operations return Result instead of throwing.
 *
 * State file: ~/.devflow/proxy.json
 * Routing config: ~/.devflow/proxy-routing.json (written by proxy CLI command)
 *
 * NOTE: the internal routing runtime package name ("subswitch") must NEVER appear
 * in user-visible strings or error messages. User-facing vocabulary:
 * "external model routing" / "Devflow proxy".
 */

import { createRequire } from 'module';
import { dirname, join, resolve } from 'path';
import { lstatSync, opendirSync, promises as fs, realpathSync, unlinkSync } from 'fs';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isValidAgentModelName } from './agent-frontmatter.js';
import { modelCacheDir } from './cache.js';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import { readOverride, type UnreadableReason } from './proxy-providers-override.js';
import { displayRuleSource, FALLBACK_SOURCE_PREFIX, isOwnedRedirectRule, MAX_ROUTING_RULES,
  removeRulesForProvider, retireOwnedRedirects, userRuleTargets, type RedirectRule } from './fallback-rules.js';
import { getPackageRoot } from './paths.js';
import { readFileBytes } from './read-file-bytes.js';
import { ancestorDirs, checkTrustedPath, readOwnFileSync, type OwnFileRead, type TrustedPathDeps } from './read-own-file.js';
import type { ProxyUpdateLock } from './proxy-update-lock.js';
import { readOwned, releaseOwned, restoreAfterFailure, type LiveFallbacks, type OwnedWriteError } from './routing-owned.js';
import { FALLBACK_RANK, HINT_NOT_ENABLED, OLD_NOT_ENABLED_HINTS, isOptInProviderId, isRoutingProviderId, ROUTING_PROVIDERS,
  type OptInProviderId, type RoutingProviderId } from './routing-providers.js';

// ---------------------------------------------------------------------------
// Result type (local; matches codebase pattern of per-module definitions)
// ---------------------------------------------------------------------------

export type Result<T, E = string> =
  | { ok: true; value: T }
  | { ok: false; error: E };

function Ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

function Err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

// ---------------------------------------------------------------------------
// Proxy state schema
// ---------------------------------------------------------------------------

/** Default port for the Devflow proxy. */
export const DEFAULT_PROXY_PORT = 4141;

/**
 * Whether devflow can start and stop the relay on this system.
 *
 * D-ROUTING-NOT-ON-WINDOWS: devflow stops a relay only when it can prove that the process is its own,
 * and it has no such proof on Windows. A relay started there could not be stopped again, so
 * `devflow proxy --enable` and `devflow init --proxy` refuse to start one.
 */
export function routingRunsHere(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32';
}

export const ROUTING_NOT_ON_WINDOWS = 'External model routing does not work on Windows. Routing stays off.';
const MAX_PROXY_FILE_BYTES = 1024 * 1024;
const ROUTING_FILE_POLICY = { maxBytes: MAX_PROXY_FILE_BYTES, mode: 'any' } as const;

/**
 * State persisted to ~/.devflow/proxy.json.
 * Tolerant-parsed: missing or invalid fields receive safe defaults on read.
 */
export interface ProxyState {
  readonly version: 1;
  readonly enabled: boolean;
  readonly port: number;
  /** Absolute path to the routing runtime bin JS file, or null if not resolved. */
  readonly binPath: string | null;
  /** Absolute path to the routing config file, or null if not written yet. */
  readonly configPath: string | null;
  readonly nodePath: string | null;
  readonly cliPath: string | null;
  /** ISO timestamp of last state resolution, or null. */
  readonly resolvedAt: string | null;
  /** Devflow version at time of last state write, or null. */
  readonly devflowVersion: string | null;
}

// ---------------------------------------------------------------------------
// Read / write
// ---------------------------------------------------------------------------

const PROXY_STATE_PARSE_ERROR = 'Cannot parse the Devflow proxy state file.';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read proxy state from ~/.devflow/proxy.json.
 * Require a JSON object and use defaults for missing or invalid fields.
 * Return a default disabled state when the file is missing.
 */
export async function readProxyState(devflowDir: string, requireManagedPort = false): Promise<Result<ProxyState, string>> {
  const statePath = join(devflowDir, 'proxy.json');
  const readManagedState = () => {
    const file = readOwnFileSync(statePath, ROUTING_FILE_POLICY);
    return file.kind === 'ok' ? file.bytes : file.kind;
  };
  const bytes = requireManagedPort ? readManagedState() : await readFileBytes(statePath, MAX_PROXY_FILE_BYTES);
  if (bytes === 'absent') {
    return Ok({ version: 1, enabled: false, port: DEFAULT_PROXY_PORT,
      binPath: null, configPath: null, nodePath: null, cliPath: null, resolvedAt: null, devflowVersion: null });
  }
  if (typeof bytes === 'string') return Err('Cannot read the Devflow proxy state file.');
  try {
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const data: unknown = JSON.parse(content);
    if (!isPlainObject(data)) return Err(PROXY_STATE_PARSE_ERROR);

    if (requireManagedPort && (typeof data.port !== 'number' || !Number.isInteger(data.port) || data.port < 1 || data.port > 65535)) {
      return Err(PROXY_STATE_PARSE_ERROR);
    }
    // Tolerant parse: provide safe defaults for missing/invalid fields.
    const { nodePath, cliPath } = data;
    const hasEntries = typeof nodePath === 'string' && ancestorDirs(nodePath) !== null &&
      typeof cliPath === 'string' && cliPath.endsWith('/dist/cli.js') && ancestorDirs(cliPath) !== null;
    const state: ProxyState = {
      version: 1,
      enabled: typeof data.enabled === 'boolean' ? data.enabled : false,
      port: typeof data.port === 'number' && data.port > 0 ? data.port : DEFAULT_PROXY_PORT,
      binPath: typeof data.binPath === 'string' ? data.binPath : null,
      configPath: typeof data.configPath === 'string' ? data.configPath : null,
      nodePath: hasEntries ? nodePath : null,
      cliPath: hasEntries ? cliPath : null,
      resolvedAt: typeof data.resolvedAt === 'string' ? data.resolvedAt : null,
      devflowVersion: typeof data.devflowVersion === 'string' ? data.devflowVersion : null,
    };
    return Ok(state);
  } catch {
    return Err(PROXY_STATE_PARSE_ERROR);
  }
}

/**
 * D-PROVIDER-OPT-IN: A provider with block activation needs its own object
 * in the routing config. Do not check its sign-in state. Of its contents, only
 * an `enabled: false` that `offKey` admits counts: that block is turned off.
 * An unreadable or invalid config keeps only the always-on provider.
 */
export async function readRoutingProviders(devflowDir: string): Promise<{
  enabled: ReadonlySet<RoutingProviderId>;
  turnedOff: ReadonlySet<RoutingProviderId>;
}> {
  return routingProviderFlags(await readProviderBlocks(devflowDir));
}

/** The provider blocks of the routing config. An absent or unreadable config has none. */
async function readProviderBlocks(devflowDir: string): Promise<Record<string, unknown>> {
  const bytes = await readFileBytes(join(devflowDir, 'proxy-routing.json'), MAX_PROXY_FILE_BYTES);
  const config = typeof bytes === 'string' ? {} : (decodeRoutingObject(bytes)?.config ?? {});
  return Object.hasOwn(config, 'providers') && isPlainObject(config.providers) ? config.providers : {};
}

/** Says that the config has a block of this provider that turns it off, also for a provider Devflow does not offer. */
export async function providerBlockSaysOff(devflowDir: string, id: RoutingProviderId): Promise<boolean> {
  const block = (await readProviderBlocks(devflowDir))[id];
  return isPlainObject(block) && hasOffSwitch(block);
}

function hasOffSwitch(block: Record<string, unknown>): boolean {
  return Object.hasOwn(block, 'enabled') && block.enabled === false;
}

function routingProviderFlags(providers: Record<string, unknown>) {
  const enabled = new Set<RoutingProviderId>();
  const turnedOff = new Set<RoutingProviderId>();
  for (const id of Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId)) {
    const { activation, offKey } = ROUTING_PROVIDERS[id];
    if (activation === 'always') enabled.add(id);
    if (activation !== 'block' || !Object.hasOwn(providers, id)) continue;
    const block = providers[id];
    if (!isPlainObject(block)) continue;
    (offKey !== 'none' && hasOffSwitch(block) ? turnedOff : enabled).add(id);
  }
  return { enabled, turnedOff };
}

/**
 * Atomically write proxy state to ~/.devflow/proxy.json.
 * Creates the parent directory if needed.
 */
export async function writeProxyState(
  devflowDir: string,
  state: ProxyState,
): Promise<Result<void, string>> {
  const statePath = join(devflowDir, 'proxy.json');
  try {
    await fs.mkdir(devflowDir, { recursive: true, mode: 0o700 });
    await writeFileAtomicExclusive(statePath, JSON.stringify(state, null, 2) + '\n', { exactMode: 0o600 });
    return Ok(undefined);
  } catch (err: unknown) {
    return Err(`Failed to write proxy state: ${(err as Error).message}`);
  }
}

export type RoutingConfigWriteError =
  | 'invalid-port' | 'lock-lost' | 'linked-config' | 'unreadable-config' | 'invalid-config' | 'live-changed' | 'write-failed';

export function routingConfigWriteMessage(error: RoutingConfigWriteError): string {
  switch (error) {
    case 'invalid-port': return 'The routing port is invalid. No change was made.';
    case 'lock-lost': return 'Devflow no longer holds the update lock.';
    case 'linked-config': return 'Replace the routing-config link with a regular file.';
    case 'unreadable-config': return 'Cannot read the routing config. No change was made.';
    case 'invalid-config': return 'Cannot parse the routing config. No change was made.';
    case 'live-changed': return 'The routing config changed during the update. No change was made.';
    case 'write-failed': return 'Cannot write the routing config.';
  }
}

function decodeRoutingObject(bytes: Buffer): { source: string; config: Record<string, unknown> } | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? { source: text, config: parsed } : null;
  } catch {
    return null;
  }
}

export function sameRoutingEntry(base: OwnFileRead, live: OwnFileRead): boolean {
  if (base.kind === 'absent') return live.kind === 'absent';
  return base.kind === 'ok' && live.kind === 'ok' &&
    base.identity.dev === live.identity.dev && base.identity.ino === live.identity.ino && base.bytes.equals(live.bytes);
}

/**
 * @D-ROUTING-WRITER Full setup writes only the machine config under its update lock.
 * @D-NO-LINK-WRITE A link can satisfy the request with equal bytes, but never receives a write.
 */
export async function writeRoutingConfig(
  handle: ProxyUpdateLock, devflowDir: string, port: number,
): Promise<Result<{ configPath: string; changed: boolean }, RoutingConfigWriteError>> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Err('invalid-port');
  if (handle.devflowDir !== resolve(devflowDir) || !handle.stillHeld()) return Err('lock-lost');
  const configPath = join(handle.devflowDir, 'proxy-routing.json');
  const base = readOwnFileSync(configPath, ROUTING_FILE_POLICY);
  const opts = { preserveFallbackMembers: true } as const;
  if (base.kind === 'rejected') {
    if (base.reason !== 'link') return Err('unreadable-config');
    const target = await readFileBytes(configPath, MAX_PROXY_FILE_BYTES);
    if (typeof target === 'string') return Err('linked-config');
    const existing = decodeRoutingObject(target);
    if (existing === null || !target.equals(Buffer.from(buildRoutingConfigJson(port, existing.source, opts)))) {
      return Err('linked-config');
    }
    return handle.stillHeld() ? Ok({ configPath, changed: false }) : Err('lock-lost');
  }

  const existing = base.kind === 'ok' ? decodeRoutingObject(base.bytes) : undefined;
  if (existing === null) return Err('invalid-config');
  const next = buildRoutingConfigJson(port, existing?.source, opts);
  if (base.kind === 'ok' && base.bytes.equals(Buffer.from(next))) return Ok({ configPath, changed: false });

  const result = await writeRoutingBytes(handle, configPath, next, base);
  return result.ok ? Ok({ configPath, changed: true }) : result;
}

async function writeRoutingBytes(
  handle: ProxyUpdateLock, configPath: string, next: string, base: OwnFileRead,
): Promise<Result<void, RoutingConfigWriteError>> {
  let refused: RoutingConfigWriteError = 'live-changed';
  try {
    const written = await writeFileAtomicExclusive(configPath, next, { exactMode: 0o600 }, () => {
      if (!handle.stillHeld()) {
        refused = 'lock-lost';
        return false;
      }
      return sameRoutingEntry(base, readOwnFileSync(configPath, ROUTING_FILE_POLICY));
    });
    return written ? Ok(undefined) : Err(refused);
  } catch {
    return Err('write-failed');
  }
}

const ROUTING_CONFIG = 'proxy-routing.json';
export const ROUTING_CANDIDATE_PREFIX = `${ROUTING_CONFIG}.candidate-`;
const CANDIDATE_RANDOM_BYTES = 8;
const CANDIDATE_SUFFIX = new RegExp(`^([1-9][0-9]{0,9})-[a-f0-9]{${CANDIDATE_RANDOM_BYTES * 2}}$`);
const MAX_CANDIDATE_SCAN_ENTRIES = 256;
const CANDIDATE_POLICY = { ...ROUTING_FILE_POLICY, mode: 'exact-0600' } as const;

/** Match only a basename that the candidate writer can produce. */
export function routingCandidatePid(name: string): number | null {
  if (!name.startsWith(ROUTING_CANDIDATE_PREFIX)) return null;
  const suffix = name.slice(ROUTING_CANDIDATE_PREFIX.length);
  const match = CANDIDATE_SUFFIX.exec(suffix);
  if (match === null || match[0] !== suffix) return null;
  const pid = Number(match[1]);
  return pid <= 0x7fff_ffff ? pid : null;
}

function candidateOwnerIsDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === 'ESRCH';
  }
}

/** Remove abandoned candidates under the update lock. A scan error does not block refresh. */
export function pruneAbandonedRoutingCandidates(handle: ProxyUpdateLock): void {
  if (!handle.stillHeld()) return;
  try {
    const dir = opendirSync(handle.devflowDir);
    try {
      for (let i = 0; i < MAX_CANDIDATE_SCAN_ENTRIES; i++) {
        const entry = dir.readSync();
        if (entry === null) return;
        if (!entry.isFile()) continue;
        const pid = routingCandidatePid(entry.name);
        if (pid === null || !candidateOwnerIsDead(pid)) continue;
        const candidate = join(handle.devflowDir, entry.name);
        try {
          if (!lstatSync(candidate).isFile()) continue;
          if (!handle.stillHeld()) return;
          unlinkSync(candidate);
        } catch { /* Keep an entry that cannot be verified or removed. */ }
      }
    } finally {
      dir.closeSync();
    }
  } catch { /* A directory scan is best effort. */ }
}

const candidateBrand = Symbol('routing candidate');
export type RoutingCandidate = Readonly<{
  kind: 'candidate'; path: string; [candidateBrand]: Extract<OwnFileRead, { kind: 'ok' }>;
}>;
export function routingCandidateEntry(candidate: RoutingCandidate): OwnFileRead {
  return candidate[candidateBrand];
}

export type HotChange = Readonly<{
  addBlocks: readonly OptInProviderId[];
  authFallbacks: LiveFallbacks;
  hints?: Readonly<{ notEnabled: typeof HINT_NOT_ENABLED }>;
  devflowRedirects?: Readonly<Record<string, RedirectRule>>;
}>;
export type CandidateCommitError = 'live-changed' | 'premise-changed' | 'not-held' | 'candidate-changed' | 'write-failed';
export type HotWriteError = RoutingConfigWriteError | 'invalid-hot-change';
export type HotWriteOutcome = RoutingCandidate | { readonly kind: 'unchanged' };
type BlockRemoval = {
  readonly remove: OptInProviderId | 'codex'; readonly add?: never; readonly turnOn?: never; readonly storedOff?: true;
};
type BlockTurnOn = { readonly turnOn: OptInProviderId; readonly add?: never; readonly remove?: never };
export type ExplicitBlockChange = { readonly add: OptInProviderId; readonly remove?: never; readonly turnOn?: never } |
  BlockRemoval | BlockTurnOn;
type UserRuleConflict = `Your routing rule ${string} uses ${string}. Remove or disable that rule, then run the command again.`;
export type ExplicitBlockError = HotWriteError | OwnedWriteError | 'restore-failed' | UserRuleConflict;
const unchanged = { kind: 'unchanged' } as const;

/** @D-ROUTING-HOT-WRITE Read the live entry without following links. Read again after a failed commit. */
export function readRoutingBase(devflowDir: string): OwnFileRead {
  return readOwnFileSync(join(devflowDir, ROUTING_CONFIG), ROUTING_FILE_POLICY);
}

function decodeRoutingBase(base: OwnFileRead): Result<NonNullable<ReturnType<typeof decodeRoutingObject>>, HotWriteError> {
  if (base.kind === 'rejected') return Err(base.reason === 'link' ? 'linked-config' : 'unreadable-config');
  if (base.kind === 'absent') return Ok({ source: '{}', config: {} });
  const document = decodeRoutingObject(base.bytes);
  return document === null ? Err('invalid-config') : Ok(document);
}

function parseRoutingBase(base: OwnFileRead): Result<string, HotWriteError> {
  const parsed = decodeRoutingBase(base);
  return parsed.ok ? Ok(parsed.value.source) : parsed;
}

/** Read decisions from the same no-follow bytes that a hot edit would replace. */
export function inspectRoutingBase(base: OwnFileRead): Result<{
  enabled: ReadonlySet<RoutingProviderId>; turnedOff: ReadonlySet<RoutingProviderId>;
  authFallbacks: LiveFallbacks; modelRedirects?: unknown;
  providerAliases: ReadonlySet<string>; codexIngressAliases: ReadonlySet<string>; routes: ReadonlySet<string>;
}, HotWriteError> {
  const parsed = decodeRoutingBase(base);
  if (!parsed.ok) return parsed;
  const providers = Object.hasOwn(parsed.value.config, 'providers') ? parsed.value.config.providers : {};
  const fallbacks = Object.hasOwn(parsed.value.config, 'authFallbacks') ? parsed.value.config.authFallbacks : {};
  if (!isPlainObject(providers) || !isPlainObject(fallbacks)) return Err('invalid-config');
  if (Object.entries(providers).some(([id, value]) => isRoutingProviderId(id) && isOptInProviderId(id) && !isPlainObject(value))) return Err('invalid-config');
  const config = parsed.value.config;
  const ingress = isPlainObject(config.codexIngress) ? config.codexIngress.claude : undefined;
  const keys = (value: unknown) => isPlainObject(value) ? Object.keys(value) : [];
  // D-FALLBACK-REFRESH: Use the loader's collision domains from the exact candidate base.
  return Ok({ ...routingProviderFlags(providers), authFallbacks: fallbacks,
    providerAliases: new Set(Object.values(providers).flatMap(block => isPlainObject(block) ? keys(block.aliases) : [])),
    codexIngressAliases: new Set(isPlainObject(ingress) ? keys(ingress.aliases) : []),
    routes: new Set(keys(config.routes)),
    ...(Object.hasOwn(config, 'modelRedirects') ? { modelRedirects: config.modelRedirects } : {}),
  });
}

/** Read the redirect value from the same bounded reader used for writes. */
export function readRoutingRules(devflowDir: string, base = readRoutingBase(devflowDir)): Result<unknown, HotWriteError> {
  const parsed = decodeRoutingBase(base);
  if (!parsed.ok) return parsed;
  const config = parsed.value.config;
  return Ok(Object.hasOwn(config, 'modelRedirects') ? config.modelRedirects : undefined);
}

/** Keep the source spans of every unchanged member, even when its value cannot round-trip. */
function patchObject(source: string, patch: ReadonlyMap<string, string | undefined>): string {
  if (patch.size === 0) return source;
  const kept = objectMembers(source).filter(([key]) => !patch.has(key)).map(([, member]) => member);
  for (const [key, value] of patch) {
    if (value !== undefined) kept.push(`${JSON.stringify(key)}: ${value}`);
  }
  return `{${kept.length > 0 ? `\n${kept.join(',\n')}\n` : ''}}`;
}

function memberObject(source: string, key: string): { source: string; values: Record<string, unknown> } | null {
  const member = objectMembers(source).filter(([name]) => name === key).at(-1);
  const text = member === undefined ? '{}' : member[2];
  const values: unknown = JSON.parse(text);
  return isPlainObject(values) ? { source: text, values } : null;
}

async function stageCandidate(
  handle: ProxyUpdateLock, base: OwnFileRead, source: string, next: string,
): Promise<Result<HotWriteOutcome, HotWriteError>> {
  if (!handle.stillHeld()) return Err('lock-lost');
  if (!sameRoutingEntry(base, readRoutingBase(handle.devflowDir))) return Err('live-changed');
  if (next === source) return Ok(unchanged);
  if (Buffer.byteLength(next) > MAX_PROXY_FILE_BYTES) return Err('invalid-hot-change');
  const path = join(handle.devflowDir, `${ROUTING_CANDIDATE_PREFIX}${process.pid}-${randomBytes(CANDIDATE_RANDOM_BYTES).toString('hex')}`);
  let created = false;
  let staged = false;
  try {
    const file = await fs.open(path, 'wx', 0o600);
    created = true;
    try {
      await file.chmod(0o600);
      await file.writeFile(next, 'utf8');
    } finally {
      await file.close();
    }
    if (!handle.stillHeld()) return Err('lock-lost');
    const entry = readOwnFileSync(path, CANDIDATE_POLICY);
    if (entry.kind !== 'ok' || !entry.bytes.equals(Buffer.from(next))) return Err('write-failed');
    staged = true;
    return Ok({ kind: 'candidate', path, [candidateBrand]: entry });
  } catch {
    return Err('write-failed');
  } finally {
    if (created && !staged) await fs.unlink(path).catch(() => undefined);
  }
}

/** One added block for each provider of the table that needs a block. */
const MAX_ADDED_BLOCKS = Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId).filter(isOptInProviderId).length;

/** D-HOT-FENCE-REDIRECTS: The proposal contains owned keys only. User rules come from the locked base. */
function validHotChange(change: HotChange): boolean {
  return isPlainObject(change) && Object.keys(change).every(key =>
    key === 'addBlocks' || key === 'authFallbacks' || key === 'hints' || key === 'devflowRedirects') &&
    (change.devflowRedirects === undefined || (isPlainObject(change.devflowRedirects) &&
      Object.keys(change.devflowRedirects).length <= MAX_ROUTING_RULES &&
      Object.entries(change.devflowRedirects).every(([key, value]) => isOwnedRedirectRule(key, value)))) &&
    Array.isArray(change.addBlocks) && change.addBlocks.length <= MAX_ADDED_BLOCKS &&
    change.addBlocks.every(id => isRoutingProviderId(id) && isOptInProviderId(id)) &&
    isPlainObject(change.authFallbacks) && (change.hints === undefined || (isPlainObject(change.hints) &&
    Object.keys(change.hints).length === 1 && change.hints.notEnabled === HINT_NOT_ENABLED));
}

function providerPatch(source: string, ids: readonly OptInProviderId[]): string | null {
  if (ids.length === 0) return source;
  const providers = memberObject(source, 'providers');
  if (providers === null) return null;
  const adds = new Map(ids.filter(id => !Object.hasOwn(providers.values, id)).map(id => [id, '{}']));
  return adds.size === 0 ? source : patchObject(source, new Map([['providers', patchObject(providers.source, adds)]]));
}

/**
 * @D-PROVIDER-OFF-KEY The one edit of the `enabled` key of a provider block. Off
 * adds the block if it is absent. On removes only `enabled: false`, then the
 * block if that left it empty.
 * @returns the patch of the config, empty if the key needs no change, or null if
 * `providers` or the block is not an object.
 */
function offKeyPatch(source: string, id: OptInProviderId, off: boolean): ReadonlyMap<string, string> | null {
  const providers = memberObject(source, 'providers');
  if (providers === null) return null;
  const block = memberObject(providers.source, id);
  if (block === null) return null;
  if (hasOffSwitch(block.values) === off) return new Map();
  const next = patchObject(block.source, new Map([['enabled', off ? 'false' : undefined]]));
  return new Map([['providers', patchObject(providers.source, new Map([[id, next === '{}' ? undefined : next]]))]]);
}

function fallbackPatch(source: string, next: LiveFallbacks): string | null {
  const live = memberObject(source, 'authFallbacks');
  if (live === null) return null;
  const patch = new Map<string, string | undefined>();
  for (const key of Object.keys(live.values)) {
    if (!Object.hasOwn(next, key)) patch.set(key, undefined);
  }
  for (const [key, value] of Object.entries(next)) {
    if (Object.hasOwn(live.values, key) && isDeepStrictEqual(live.values[key], value)) continue;
    if (!isValidAgentModelName(key) || !isPlainObject(value) || Object.keys(value).length !== 1 ||
        !Object.hasOwn(value, 'claudeModel') || !FALLBACK_RANK.some(alias => alias === value.claudeModel)) return null;
    patch.set(key, JSON.stringify(value));
  }
  if (patch.size === 0) return source;
  return Object.keys(next).length > 64 ? null :
    patchObject(source, new Map([['authFallbacks', patchObject(live.source, patch)]]));
}

/** D-ROUTING-REDIRECTS-CARRY: Reuse the writer's member spans for user values and key order. */
function redirectPatch(live: { source: string; values: Record<string, unknown> },
  owned: Readonly<Record<string, RedirectRule>>): ReadonlyMap<string, string | undefined> {
  const existing = Object.fromEntries(Object.entries(live.values).filter(([key]) => key.startsWith(FALLBACK_SOURCE_PREFIX)));
  if (isDeepStrictEqual(existing, { ...owned })) return new Map();

  const patch = new Map<string, string | undefined>();
  for (const key of Object.keys(existing)) {
    if (!Object.hasOwn(owned, key)) patch.set(key, undefined);
  }
  for (const key of Object.keys(owned).sort()) patch.set(key, JSON.stringify(owned[key]));
  const next = patchObject(live.source, patch);
  return new Map([['modelRedirects', next === '{}' ? undefined : next]]);
}

/** @D-ROUTING-HOT-WRITE Only stage hot keys. Leave the live entry for the candidate check. */
export async function writeRoutingConfigHot(
  handle: ProxyUpdateLock, change: HotChange, base: OwnFileRead,
): Promise<Result<HotWriteOutcome, HotWriteError>> {
  if (!handle.stillHeld()) return Err('lock-lost');
  if (!validHotChange(change)) return Err('invalid-hot-change');
  const parsed = parseRoutingBase(base);
  if (!parsed.ok) return parsed;
  const withProviders = providerPatch(parsed.value, change.addBlocks);
  if (withProviders === null) return Err('invalid-config');
  const withFallbacks = fallbackPatch(withProviders, change.authFallbacks);
  if (withFallbacks === null) return Err('invalid-hot-change');
  const hints = change.hints === undefined ? null : memberObject(withFallbacks, 'hints');
  const withHints = change.hints !== undefined && hints !== null &&
    (!Object.hasOwn(hints.values, 'notEnabled') || OLD_NOT_ENABLED_HINTS.some(hint => hint === hints.values.notEnabled))
    ? patchObject(withFallbacks, new Map([['hints', patchObject(hints.source, new Map([
      ['notEnabled', JSON.stringify(change.hints.notEnabled)],
    ]))]])) : withFallbacks;
  const redirects = change.devflowRedirects === undefined ? null : memberObject(parsed.value, 'modelRedirects');
  const next = redirects === null || change.devflowRedirects === undefined ? withHints
    : patchObject(withHints, redirectPatch(redirects, change.devflowRedirects));
  return stageCandidate(handle, base, parsed.value, next);
}

/** @D-ROUTING-HOT-WRITE Discard a staged candidate if the doctor's result does not authorize a commit. */
export async function discardCandidate(candidate: RoutingCandidate): Promise<Result<void, 'write-failed'>> {
  try {
    await fs.unlink(candidate.path);
    return Ok(undefined);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? Ok(undefined) : Err('write-failed');
  }
}

/** @D-ROUTING-HOT-WRITE Call only with a valid candidate doctor result. Check the live entry last. */
export async function commitCandidate(
  handle: ProxyUpdateLock, candidate: RoutingCandidate, base: OwnFileRead, recheck: () => boolean | Promise<boolean>,
): Promise<Result<void, CandidateCommitError>> {
  if (dirname(candidate.path) !== handle.devflowDir) return Err('candidate-changed');
  let committed = false;
  try {
    if (!handle.stillHeld()) return Err('not-held');
    try {
      if (!await recheck()) return Err('premise-changed');
    } catch {
      return Err('premise-changed');
    }
    if (!sameRoutingEntry(candidate[candidateBrand], readOwnFileSync(candidate.path, CANDIDATE_POLICY))) return Err('candidate-changed');
    if (!handle.stillHeld()) return Err('not-held');
    if (!sameRoutingEntry(base, readRoutingBase(handle.devflowDir))) return Err('live-changed');
    await fs.rename(candidate.path, join(handle.devflowDir, ROUTING_CONFIG));
    committed = true;
    return Ok(undefined);
  } catch {
    return Err('write-failed');
  } finally {
    if (!committed) await discardCandidate(candidate);
  }
}

/** `switched` says that the block stayed, or left only with its `enabled` key. */
type ExplicitRemovalOutcome = {
  readonly kind: 'unchanged' | 'removed' | 'switched'; readonly warning?: UserRuleConflict; readonly retiredRules?: number;
};

/** D-ROUTING-REDIRECTS-CARRY: Check user rules before an explicit off or a block removal. */
function userRuleConflict(redirects: unknown, id: OptInProviderId | 'codex'): UserRuleConflict | undefined {
  if (!isPlainObject(redirects)) return undefined;
  for (const [source, rule] of Object.entries(redirects)) {
    if (source.startsWith(FALLBACK_SOURCE_PREFIX) || !userRuleTargets(rule).some(target => target.startsWith(`${id}:`))) continue;
    const name = displayRuleSource(source);
    return `Your routing rule ${name} uses ${ROUTING_PROVIDERS[id].label}. Remove or disable that rule, then run the command again.`;
  }
  return undefined;
}

/** The config that the relay sees. It follows a link. A config that Devflow cannot read proves nothing. */
async function followedConfig(devflowDir: string): Promise<Record<string, unknown> | undefined> {
  const bytes = await readFileBytes(join(devflowDir, ROUTING_CONFIG), MAX_PROXY_FILE_BYTES);
  return typeof bytes === 'string' ? undefined : decodeRoutingObject(bytes)?.config;
}

/** D-ROUTING-REDIRECTS-CARRY: Check the user rules that the relay sees, also through a link. */
export async function followedUserRuleConflict(devflowDir: string, id: OptInProviderId | 'codex'): Promise<UserRuleConflict | undefined> {
  return userRuleConflict((await followedConfig(devflowDir))?.modelRedirects, id);
}

/** The provider blocks of that config. */
async function followedProviders(devflowDir: string): Promise<Record<string, unknown> | undefined> {
  const config = await followedConfig(devflowDir);
  if (config === undefined) return undefined;
  const providers = Object.hasOwn(config, 'providers') ? config.providers : {};
  return isPlainObject(providers) ? providers : undefined;
}

/** @D-PROVIDER-OFF-KEY Says that the config already turns the provider off. */
async function configTurnsOff(devflowDir: string, id: OptInProviderId | 'codex'): Promise<boolean> {
  const { offKey } = ROUTING_PROVIDERS[id];
  if (offKey === 'none') return false;
  const providers = await followedProviders(devflowDir);
  if (providers === undefined) return false;
  // With no block, a `read` provider is off. A `write` provider stays on.
  return routingProviderFlags(providers).turnedOff.has(id) || (offKey === 'read' && !Object.hasOwn(providers, id));
}

/** @D-PROVIDER-OFF-KEY Says that the config has no off setting that an on must remove. */
async function configHasNoOff(devflowDir: string, id: OptInProviderId): Promise<boolean> {
  const providers = await followedProviders(devflowDir);
  if (providers === undefined) return false;
  return !Object.hasOwn(providers, id) || routingProviderFlags(providers).enabled.has(id);
}

/** An off that the config already holds needs no write. Keep its user-rule warning. */
async function heldSavedOff(handle: ProxyUpdateLock, id: OptInProviderId | 'codex'): Promise<ExplicitRemovalOutcome | undefined> {
  if (!await configTurnsOff(handle.devflowDir, id)) return undefined;
  const warning = await followedUserRuleConflict(handle.devflowDir, id);
  return warning === undefined ? unchanged : { ...unchanged, warning };
}

/** @D-ROUTING-HOT-WRITE Put an explicit add and its hot keys in the same checked candidate. */
export function applyExplicitBlockChange(
  handle: ProxyUpdateLock, change: { readonly add: OptInProviderId }, base: OwnFileRead, hot?: HotChange,
): Promise<Result<HotWriteOutcome, HotWriteError>>;
export function applyExplicitBlockChange(
  handle: ProxyUpdateLock, change: BlockRemoval | BlockTurnOn, base: OwnFileRead,
): Promise<Result<ExplicitRemovalOutcome, ExplicitBlockError>>;
export async function applyExplicitBlockChange(
  handle: ProxyUpdateLock, change: ExplicitBlockChange, base: OwnFileRead, hot?: HotChange,
): Promise<Result<HotWriteOutcome | ExplicitRemovalOutcome, ExplicitBlockError>> {
  if (!handle.stillHeld()) return Err('lock-lost');
  // Before the parse: the relay follows a linked config, and this writer refuses it.
  if (change.remove !== undefined && change.storedOff === true) {
    const held = await heldSavedOff(handle, change.remove);
    if (held !== undefined) return Ok(held);
  }
  const parsed = parseRoutingBase(base);
  if (!parsed.ok) {
    if (change.turnOn !== undefined && parsed.error === 'linked-config' &&
        await configHasNoOff(handle.devflowDir, change.turnOn)) return Ok(unchanged);
    // An off that a linked config already holds needs no write, so this refusal is no failure.
    const held = change.remove !== undefined && parsed.error === 'linked-config'
      ? await heldSavedOff(handle, change.remove) : undefined;
    return held === undefined ? parsed : Ok(held);
  }
  const source = parsed.value;
  if (change.add !== undefined) {
    const id = change.add;
    if (Object.keys(change).length !== 1 || !isRoutingProviderId(id) || !isOptInProviderId(id)) return Err('invalid-hot-change');
    if (hot !== undefined) {
      if (!hot.addBlocks.includes(id)) return Err('invalid-hot-change');
      return writeRoutingConfigHot(handle, hot, base);
    }
    const next = providerPatch(source, [id]);
    return next === null ? Err('invalid-config') : stageCandidate(handle, base, source, next);
  }

  if (change.turnOn !== undefined) {
    const id = change.turnOn;
    if (Object.keys(change).length !== 1 || !isRoutingProviderId(id) || !isOptInProviderId(id) ||
        ROUTING_PROVIDERS[id].offKey === 'none') return Err('invalid-hot-change');
    if (!sameRoutingEntry(base, readRoutingBase(handle.devflowDir))) return Err('live-changed');
    const restore = offKeyPatch(source, id, false);
    if (restore === null) return Err('invalid-config');
    if (restore.size === 0) return Ok(unchanged);
    const next = patchObject(source, restore);
    const write = await writeRoutingBytes(handle, join(handle.devflowDir, ROUTING_CONFIG), next, base);
    return write.ok ? Ok({ kind: 'switched' }) : write;
  }

  const id = change.remove;
  if (!isRoutingProviderId(id) || (id !== 'codex' && !isOptInProviderId(id)) ||
      !Object.keys(change).every(key => key === 'remove' || (key === 'storedOff' && change.storedOff === true))) return Err('invalid-hot-change');
  if (!sameRoutingEntry(base, readRoutingBase(handle.devflowDir))) return Err('live-changed');
  const redirects = memberObject(source, 'modelRedirects');
  const warning = id === 'codex' && change.storedOff ? undefined : userRuleConflict(redirects?.values, id);
  if (warning !== undefined && change.storedOff !== true) return Err(warning);

  const { offKey } = ROUTING_PROVIDERS[id];
  const providers = memberObject(source, 'providers');
  // The relay keeps its old config if this file is wrong, so the provider would stay on.
  if (offKey !== 'none' && providers === null) return Err('invalid-config');
  const switched = offKey === 'write' && isOptInProviderId(id) ? offKeyPatch(source, id, true) : undefined;
  if (switched === null) return Err('invalid-config');
  const fallbacks = memberObject(source, 'authFallbacks');
  const owned = readOwned(handle.devflowDir);
  const released: string[] = [];
  const patch = new Map<string, string | undefined>();
  let retiredRules = 0;
  if (redirects !== null) {
    const retired = removeRulesForProvider(redirects.values, id);
    const changed = new Map<string, string>();
    for (const [key, value] of Object.entries(retired)) {
      if (value !== redirects.values[key]) changed.set(key, JSON.stringify(value));
    }
    retiredRules = changed.size;
    if (retiredRules > 0) patch.set('modelRedirects', patchObject(redirects.source, changed));
  }
  if (switched !== undefined) {
    // A user rule does not stop this off: the key leaves the block that the rule needs.
    for (const [key, value] of switched) patch.set(key, value);
  } else if (warning === undefined && id !== 'codex' && providers !== null && Object.hasOwn(providers.values, id)) {
    patch.set('providers', patchObject(providers.source, new Map([[id, undefined]])));
  }
  if (warning === undefined && id !== 'codex' && owned.kind === 'valid' && fallbacks !== null && Object.keys(owned.map).length > 0) {
    const { getExternalModelsCached, providerOfName } = await import('./model-discovery.js');
    const catalog = getExternalModelsCached(modelCacheDir(handle.devflowDir));
    const drop = new Map<string, undefined>();
    for (const [key, value] of Object.entries(owned.map)) {
      if (providerOfName(catalog, key) !== id) continue;
      released.push(key);
      if (Object.hasOwn(fallbacks.values, key) && isDeepStrictEqual(fallbacks.values[key], value)) drop.set(key, undefined);
    }
    if (drop.size > 0) patch.set('authFallbacks', patchObject(fallbacks.source, drop));
  }
  if (!sameRoutingEntry(base, readRoutingBase(handle.devflowDir))) return Err('live-changed');
  const next = patchObject(source, patch);
  const release = await releaseOwned(handle, released);
  if (!release.ok) return release;
  if (next === source) return Ok(warning === undefined ? unchanged : { ...unchanged, warning });
  const write = await writeRoutingBytes(handle, join(handle.devflowDir, ROUTING_CONFIG), next, base);
  const changed = switched !== undefined ? (patch.has('providers') ? 'switched' : 'unchanged')
    : (patch.has('providers') || patch.has('authFallbacks') ? 'removed' : 'unchanged');
  if (write.ok) return Ok({ kind: changed,
    ...(warning === undefined ? {} : { warning }), ...(retiredRules > 0 ? { retiredRules } : {}) });
  const fresh = parseRoutingBase(readRoutingBase(handle.devflowDir));
  if (owned.kind === 'valid' && released.length > 0 && fresh.ok) {
    const current = memberObject(fresh.value, 'authFallbacks');
    if (current !== null && !(await restoreAfterFailure(handle, released, owned.map, current.values)).ok) return Err('restore-failed');
  }
  return write;
}

/** Why Devflow cannot say that the config holds each saved off. */
export type SavedOffError =
  | { readonly kind: 'unreadable-settings'; readonly reason: UnreadableReason }
  | { readonly kind: 'still-on'; readonly providers: readonly { readonly id: OptInProviderId; readonly error: ExplicitBlockError }[] };

/**
 * @D-PROVIDER-OFF-KEY Apply each saved off that `offKey` admits. Call it before
 * routing starts: with no key, the relay keeps a `write` provider on. `keyOnly`
 * is for a refresh. It leaves out a provider whose off removes the block: a
 * refresh removes no block. It writes nothing with no config: only the full setup
 * creates that file, with its port.
 * Saved modes that cannot be read are a failure, never an absence of offs.
 * Try each one: a failure for one provider does not leave another one on.
 * @returns the user-rule warnings, or why a saved off is possibly not in effect.
 */
export async function applySavedOffKeys(handle: ProxyUpdateLock, { keyOnly = false }: { readonly keyOnly?: boolean } = {},
): Promise<Result<readonly UserRuleConflict[], SavedOffError>> {
  const override = readOverride(handle.devflowDir);
  const warnings: UserRuleConflict[] = [];
  const failed: { id: OptInProviderId; error: ExplicitBlockError }[] = [];
  if (override.kind === 'unreadable') return Err({ kind: 'unreadable-settings', reason: override.reason });
  if (override.kind === 'absent' || (keyOnly && readRoutingBase(handle.devflowDir).kind === 'absent')) return Ok(warnings);
  for (const id of Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId)) {
    const { offKey } = ROUTING_PROVIDERS[id];
    if (!isOptInProviderId(id) || offKey === 'none' || (keyOnly && offKey !== 'write') || override.map[id] !== 'off') continue;
    const change = await applyExplicitBlockChange(handle, { remove: id, storedOff: true }, readRoutingBase(handle.devflowDir));
    if (!change.ok) failed.push({ id, error: change.error });
    else if (change.value.warning !== undefined) warnings.push(change.value.warning);
  }
  return failed.length > 0 ? Err({ kind: 'still-on', providers: failed }) : Ok(warnings);
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Top-level keys Devflow reads and writes for its default routing setup.
 *
 * @D-EFR-4 For the pinned relay's FileConfigSchema, carry only the keys below and the
 * existing authFallbacks and hints when required. Do not carry explicit subscription
 * routes or native Codex ingress. The anthropic and limits blocks accept partial values.
 */
const ROUTING_CONFIG_ALLOWED_TOP_KEYS = new Set<string>([
  'port', 'logLevel', 'anthropic', 'providers', 'limits', 'modelRedirects',
]);

/**
 * Sub-keys of a preserved `anthropic` / `limits` block that the pinned relay rejects
 * outright — each is a registered LEGACY KEY, and a legacy key is a hard startup
 * error naming its replacement, not a warning. They are stripped when carrying a
 * user's existing config forward so an upgrade cannot leave the relay unable to boot.
 *
 * Every entry was valid under a version devflow previously pinned, which is what makes
 * it reachable in a real user's file:
 *   anthropic.streamIdleTimeoutMs — valid in 0.2.0, removed in 0.3.0 (relay no longer
 *     bounds the stream-idle phase on a connected client).
 *   limits.connectTimeoutMs       — moved to anthropic.connectTimeoutMs in 0.3.0;
 *     stripping it loses nothing (relay default governs).
 *   limits.maxConcurrentRequests  — valid in 0.2.0, removed in 0.3.0 (admission gate
 *     removed).
 *   limits.maxBodyBytes           — valid through 0.3.0, renamed to
 *     limits.maxBufferedBodyBytes in 0.4.0. The old spelling is a registered legacy
 *     key, so leaving it in place would stop the relay from booting.
 *   limits.maxUpstreamSockets     — valid in 0.3.0, moved to anthropic.maxUpstreamSockets
 *     in 0.4.0's providers.* restructure.
 *   limits.streamIdleTimeoutMs    — valid in 0.3.0, moved to
 *     providers.codex.streamIdleTimeoutMs in 0.4.0.
 *   limits.requestTimeoutMs       — valid in 0.3.0, moved to
 *     providers.codex.requestTimeoutMs in 0.4.0.
 *   limits.maxSseEventBytes       — valid in 0.3.0, moved to
 *     providers.codex.maxSseEventBytes in 0.4.0.
 *
 * Include only keys reachable in a config written by a previously pinned devflow
 * version. The top-level filter drops `reasoningCache` and `codex`, including
 * `codex.models`. Check the full relay legacy-key table at each pin change.
 */
const ROUTING_CONFIG_REJECTED_SUBKEYS: Readonly<Record<'anthropic' | 'limits', readonly string[]>> = {
  anthropic: ['streamIdleTimeoutMs'],
  limits: [
    'connectTimeoutMs',
    'maxConcurrentRequests',
    'maxBodyBytes',
    'maxUpstreamSockets',
    'streamIdleTimeoutMs',
    'requestTimeoutMs',
    'maxSseEventBytes',
  ],
};

/** Extract each member and value span from an already parsed JSON object. */
function objectMembers(source: string): readonly [key: string, member: string, value: string][] {
  const members: [string, string, string][] = [];
  let depth = 1;
  let quoted = false;
  let start = source.indexOf('{') + 1;
  let colon = -1;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (quoted && char === '\\') {
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted) {
      if (depth === 1 && ((char === ',' || char === '}') && colon !== -1)) {
        const key: unknown = JSON.parse(source.slice(start, colon));
        if (typeof key === 'string') members.push([key, source.slice(start, i).trim(), source.slice(colon + 1, i).trim()]);
        start = i + 1;
        colon = -1;
      } else if (depth === 1 && char === ':') {
        colon = i;
      }
      if (char === '{' || char === '[') depth++;
      if (char === '}' || char === ']') depth--;
    }
  }
  return members;
}

/** D-ROUTING-REDIRECTS-CARRY: Full setup retires owned rules and carries user values in order. */
function carriedRoutingMembers(source: string, preserveFallbackMembers: boolean, modelRedirects: unknown) {
  let retired = false;
  const members = new Map<string, string>();
  for (const [key, member] of objectMembers(source)) {
    if (key === 'modelRedirects' || (preserveFallbackMembers && (key === 'authFallbacks' || key === 'hints'))) members.set(key, member);
  }
  if (isPlainObject(modelRedirects)) {
    const live = memberObject(source, 'modelRedirects');
    if (live !== null) {
      const patch = redirectPatch(live, retireOwnedRedirects(modelRedirects));
      if (patch.has('modelRedirects')) {
        retired = true;
        const value = patch.get('modelRedirects');
        if (value === undefined) members.delete('modelRedirects');
        else members.set('modelRedirects', `"modelRedirects": ${value}`);
      }
    }
  }
  return { members: [...members.values()], retired };
}

/**
 * Build the routing config JSON for ~/.devflow/proxy-routing.json.
 *
 * Authoritatively sets `port`. Preserves any existing valid `anthropic`,
 * `limits`, `logLevel`, and `providers` blocks from `existingContent`, filtering
 * out unknown top-level keys and every sub-key in ROUTING_CONFIG_REJECTED_SUBKEYS
 * (each one a hard relay startup error). No `anthropic` block is injected when
 * the user has not set one — the relay's own default governs (D-EFR-4).
 *
 * If `existingContent` is missing or malformed, falls back to a port-only config.
 *
 * Pure core-layer function — no I/O.
 * @D-EFR-4: see note above for the strict top-key constraint.
 */
export function buildRoutingConfigJson(
  port: number, existingContent?: string, opts?: { readonly preserveFallbackMembers: boolean },
): string {
  let carried: ReturnType<typeof carriedRoutingMembers> = { members: [], retired: false };
  let rulesBase: Record<string, unknown> | undefined;
  // Parse existing config tolerantly; a malformed file falls back to clean defaults.
  const preserved: Record<string, unknown> = {};
  if (existingContent !== undefined) {
    try {
      const parsed: unknown = JSON.parse(existingContent);
      if (isPlainObject(parsed)) {
        if (Object.hasOwn(parsed, 'modelRedirects')) rulesBase = parsed;
        for (const [k, v] of Object.entries(parsed)) {
          // Only preserve the carried top-level keys; port is always ours.
          if (ROUTING_CONFIG_ALLOWED_TOP_KEYS.has(k) && k !== 'port') {
            preserved[k] = v;
          }
        }
        if (preserved.modelRedirects !== undefined || (opts?.preserveFallbackMembers &&
            (Object.hasOwn(parsed, 'authFallbacks') || Object.hasOwn(parsed, 'hints')))) {
          carried = carriedRoutingMembers(existingContent, opts?.preserveFallbackMembers ?? false, preserved.modelRedirects);
        }
      }
    } catch {
      // Malformed existing config — fall through to clean defaults.
    }
  }

  const config: Record<string, unknown> = { port };

  // Preserve logLevel if present in existing config.
  if (preserved.logLevel !== undefined) {
    config.logLevel = preserved.logLevel;
  }

  // Anthropic block: preserve user settings; strip legacy rejected sub-keys.
  // No default is injected — the relay's own default governs (D-EFR-4).
  if (
    typeof preserved.anthropic === 'object' &&
    preserved.anthropic !== null &&
    !Array.isArray(preserved.anthropic)
  ) {
    const existingAnthropic = { ...(preserved.anthropic as Record<string, unknown>) };
    for (const key of ROUTING_CONFIG_REJECTED_SUBKEYS.anthropic) {
      delete existingAnthropic[key];
    }
    if (Object.keys(existingAnthropic).length > 0) {
      config.anthropic = existingAnthropic;
    }
  }

  // Preserve providers block if present.
  if (preserved.providers !== undefined) {
    config.providers = preserved.providers;
  }

  // Preserve limits block if present, minus the sub-keys the relay hard-errors on
  // (see ROUTING_CONFIG_REJECTED_SUBKEYS).
  if (preserved.limits !== undefined) {
    if (
      typeof preserved.limits === 'object' &&
      preserved.limits !== null &&
      !Array.isArray(preserved.limits)
    ) {
      const limitsObj = { ...(preserved.limits as Record<string, unknown>) };
      for (const key of ROUTING_CONFIG_REJECTED_SUBKEYS.limits) {
        delete limitsObj[key];
      }
      if (Object.keys(limitsObj).length > 0) {
        config.limits = limitsObj;
      }
    } else {
      config.limits = preserved.limits;
    }
  }

  // D-ROUTING-REDIRECTS-CARRY: Keep the original bytes when full setup has no edit to make.
  if (existingContent !== undefined && rulesBase !== undefined && !carried.retired) {
    const entries = Object.entries(config);
    if (Object.keys(rulesBase).length === entries.length + carried.members.length &&
        entries.every(([key, value]) => Object.hasOwn(rulesBase, key) && isDeepStrictEqual(rulesBase[key], value))) return existingContent;
  }
  const json = JSON.stringify(config, null, 2);
  return carried.members.length === 0 ? json + '\n' : `${json.slice(0, -2)},\n  ${carried.members.join(',\n  ')}\n}\n`;
}

type RecordedEntries = Pick<ProxyState, 'nodePath' | 'cliPath'>;
interface RecordEntriesDeps extends TrustedPathDeps {
  readonly node?: string;
  readonly cli?: string;
  readonly realpath?: (file: string) => string;
}

/** @D-TRUSTED-ENTRIES Record both canonical entries only if the entire launch path is trusted. */
export function recordTrustedEntries(deps: RecordEntriesDeps = {}): RecordedEntries {
  const none = { nodePath: null, cliPath: null };
  const cli = deps.cli ?? process.argv[1];
  if (cli === undefined) return none;
  try {
    const realpath = deps.realpath ?? realpathSync;
    const nodePath = realpath(deps.node ?? process.execPath);
    const cliPath = realpath(cli);
    const packageRoot = realpath(getPackageRoot());
    if (cliPath !== join(packageRoot, 'dist', 'cli.js')) return none;
    const entry = join(dirname(cliPath), 'provider-session-start.js');
    const cliDirs = ancestorDirs(cliPath);
    return checkTrustedPath(nodePath, ancestorDirs(nodePath), deps) &&
      checkTrustedPath(cliPath, cliDirs, deps) && checkTrustedPath(entry, cliDirs, deps) ? { nodePath, cliPath } : none;
  } catch {
    return none;
  }
}

/**
 * Build a complete ProxyState object with the current timestamp.
 * Pure constructor helper — no I/O.
 */
export function buildProxyState(opts: {
  enabled: boolean;
  port: number;
  binPath: string | null;
  configPath: string | null;
  devflowVersion: string | null;
} & RecordedEntries): ProxyState {
  return {
    version: 1,
    enabled: opts.enabled,
    port: opts.port,
    binPath: opts.binPath,
    configPath: opts.configPath,
    nodePath: opts.nodePath,
    cliPath: opts.cliPath,
    resolvedAt: new Date().toISOString(),
    devflowVersion: opts.devflowVersion,
  };
}

/**
 * Returns the proxy base URL for the given port.
 * Pure function.
 */
export function proxyBaseUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

const OUR_BASE_URL_PATTERN = /^http:\/\/127\.0\.0\.1:\d+$/;

export type ProxyEnvState = 'ours' | 'ours-other-port' | 'foreign' | 'absent';

/** Classify a settings URL. A relay URL on any port counts as a proxy signal. */
export function classifyProxyBaseUrl(url: unknown, port: number): ProxyEnvState {
  if (typeof url !== 'string') return 'absent';
  if (url === proxyBaseUrl(port)) return 'ours';
  if (OUR_BASE_URL_PATTERN.test(url)) return 'ours-other-port';
  return 'foreign';
}

/** Read the proxy env state from settings JSON. Invalid JSON still raises a parse error. */
export function readProxyEnvState(settingsJson: string, port: number): ProxyEnvState {
  const settings = JSON.parse(settingsJson) as Record<string, unknown>;
  const env = settings.env;
  const url = typeof env === 'object' && env !== null && 'ANTHROPIC_BASE_URL' in env
    ? env.ANTHROPIC_BASE_URL
    : undefined;
  return classifyProxyBaseUrl(url, port);
}

// ---------------------------------------------------------------------------
// isProxyEnabled — the primary contract other modules consume
// ---------------------------------------------------------------------------

/**
 * Returns true when ~/.devflow/proxy.json exists on disk — i.e. Devflow has
 * previously managed the proxy on this machine.
 *
 * This is the evidence gate used by init and uninstall before stripping
 * ANTHROPIC_BASE_URL / CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT:
 * we only strip those vars when we can prove Devflow wrote them.
 *
 * D-STRIP-1: gate proxy env stripping on devflow-managed evidence.
 *   readProxyState() returns Ok(defaultState) on ENOENT — it cannot distinguish
 *   "file absent" from "file present with DEFAULT_PROXY_PORT". Callers that need
 *   to differentiate must use proxyJsonExists() rather than checking the result
 *   of readProxyState().
 */
export async function proxyJsonExists(devflowDir: string): Promise<boolean> {
  try {
    await fs.access(join(devflowDir, 'proxy.json'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Check whether the Devflow proxy is currently enabled.
 * Returns false when the proxy state file is missing, unreadable, or malformed.
 * This is the SOLE export that agent-models and cli commands use to check proxy state.
 *
 * @param devflowDir - Path to the ~/.devflow directory (injected for testability).
 */
export async function isProxyEnabled(devflowDir: string): Promise<boolean> {
  const result = await readProxyState(devflowDir);
  if (!result.ok) return false;
  return result.value.enabled;
}

// ---------------------------------------------------------------------------
// resolveProxyBin — locate the routing runtime entry point
// ---------------------------------------------------------------------------

/**
 * Regex for acceptable routing runtime version strings used as cache-key
 * path components. Rejects path-traversal attempts (e.g. '../../etc/x'),
 * excessively long strings, and empty strings.
 *
 * SECURITY: version is used as a path component in cache keys.
 * path.join normalises '..', so an unvalidated version string is an
 * arbitrary-file-overwrite primitive through writeFileAtomicExclusive.
 * This is the second, independent layer; Phase A's path-containment
 * assertion in cache.ts is the first.
 */
export const RUNTIME_VERSION_RE = /^[A-Za-z0-9.+-]{1,32}$/;

/**
 * Resolve the routing runtime binary from devflow's own node_modules.
 *
 * Uses createRequire(import.meta.url).resolve('subswitch/package.json') to find
 * the package, then reads its `bin` field to locate the JS entry point.
 *
 * Returns the absolute path so callers can spawn as `node <path>`.
 * (npm does not guarantee exec bits on installed package binaries.)
 *
 * Returns a Result error whose user-facing message is:
 *   "routing runtime missing — reinstall devflow-kit"
 * when the routing runtime is not found (MODULE_NOT_FOUND). The internal package
 * name MUST NOT appear in user-visible strings per the branding constraint.
 *
 * Includes `npxWarning: true` when the resolved path contains `/_npx/` —
 * npx-cached installs are not guaranteed to persist across machine restarts.
 *
 * Includes `version` when the package.json version passes RUNTIME_VERSION_RE.
 * When validation fails the field is absent — the bin is still usable but
 * callers that need the version for cache keys must treat it as unavailable.
 */
export async function resolveProxyBin(): Promise<Result<{ binPath: string; npxWarning: boolean; version?: string }, string>> {
  // createRequire is the ESM-safe way to resolve CommonJS/package paths.
  const require = createRequire(import.meta.url);
  let pkgJsonPath: string;
  try {
    pkgJsonPath = require.resolve('subswitch/package.json');
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'MODULE_NOT_FOUND') {
      return Err('routing runtime missing — reinstall devflow-kit');
    }
    return Err(`Failed to resolve routing runtime: ${(err as Error).message}`);
  }

  try {
    const pkgJson = JSON.parse(
      await fs.readFile(pkgJsonPath, 'utf-8'),
    ) as Record<string, unknown>;

    const bin = pkgJson.bin;
    let binRelPath: string | undefined;

    if (typeof bin === 'string') {
      binRelPath = bin;
    } else if (typeof bin === 'object' && bin !== null) {
      // bin is a { name: relPath } map — prefer the 'subswitch' key, fall back to first entry.
      const binObj = bin as Record<string, string>;
      binRelPath = binObj['subswitch'] ?? Object.values(binObj)[0];
    }

    if (!binRelPath) {
      return Err('routing runtime missing — reinstall devflow-kit');
    }

    const pkgDir = join(pkgJsonPath, '..');
    const binPath = join(pkgDir, binRelPath);
    const npxWarning = binPath.includes('/_npx/');

    // Validate version for safe use as a cache-key path component (AC-S4).
    const rawVersion = pkgJson.version;
    const version =
      typeof rawVersion === 'string' && RUNTIME_VERSION_RE.test(rawVersion)
        ? rawVersion
        : undefined;

    return Ok({ binPath, npxWarning, version });
  } catch (err: unknown) {
    return Err(`Failed to read routing runtime package info: ${(err as Error).message}`);
  }
}
