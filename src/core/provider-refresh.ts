import { randomBytes } from 'node:crypto';
import { rmSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { agentOnlyMapping, isGoneFromRelay, loadShippedAgentDefaults, needsModelList, readAgentMapping, readUserRoutes, readInstalledFallbackSources, readInstalledFallbackUses,
  reapplyAgentMappingLocked, resetCursorRouteFilesLocked, type AgentMapping, type AgentMappingFile } from './agent-models.js';
import type { AgentSourceDirs } from './assets.js';
import { modelCacheDir } from './cache.js';
import { cleanupDoctorMarker, peekDoctorMarker, runDoctorJson, type DoctorResult } from './doctor-json.js';
import { authorizedNamedSources, deriveFallbackRules, displayRuleSource, FALLBACK_SOURCE_PREFIX, gateNamedSources, parseLiveRedirectSources,
  retireOwnedRedirects } from './fallback-rules.js';
import { discoverClaudeModels, discoverExternalModels, getClaudeModelsCached, getExternalModelsCached, isCatalogOfRelay,
  providerOfEntry, providerOfName, type ClaudeFallbackCatalog, type ExternalModelCatalog } from './model-discovery.js';
import { buildAuthFallbacks, buildNoticeItems, buildProviderView, decideMode,
  type FrontmatterGate, type NoticeItem } from './provider-fallback.js';
import { isRefreshThrottled, PROVIDER_NOTICE_CLAIM_DIR, PROVIDER_STATE_FILE, readProviderState, writeProviderState,
  type ProviderNotice, type ProviderState, type ProviderStatePublication } from './provider-state-file.js';
import { logProxyDiagnostic } from './proxy-log.js';
import { OVERRIDE_FILE, readOverride, withBlockOff, type OverrideRead } from './proxy-providers-override.js';
import { applySavedOffKeys, commitCandidate, discardCandidate, inspectRoutingBase, isProxyEnabled, pruneAbandonedRoutingCandidates,
  readProxyState, readRoutingBase, resolveProxyBin, routingCandidateEntry, sameRoutingEntry, writeRoutingConfigHot, type HotChange } from './proxy-state.js';
import { proxyUpdateLockMessage, withProxyUpdateLock, type LockOptions, type ProxyUpdateLock } from './proxy-update-lock.js';
import type { OwnFileRead } from './read-own-file.js';
import { RELAY_HOLD_FILE } from './relay-hold-file.js';
import { classifyLiveRelay, verifyRelayIdentity, type RelayIdentity, type RelayIdentityError } from './relay-identity.js';
import { claimOwned, planFallbacks, readOwned, releaseOwned, restoreAfterFailure, ROUTING_OWNED_FILE,
  type FallbackPlan, type OwnedRead } from './routing-owned.js';
import { HINT_NOT_ENABLED, isRoutingProviderId, isSavedCursorChoice, ROUTE_RESET_FAILED, ROUTING_PROVIDERS, type OptInProviderId,
  type RoutingProviderId } from './routing-providers.js';

const providerIds = Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId);
const alwaysOn: ReadonlySet<RoutingProviderId> = new Set(['codex']);
const noAdds: readonly OptInProviderId[] = [];
export interface ProviderRefreshOptions {
  readonly ifStale?: boolean;
  /** The relay update. It runs only after the agent files name no removed route. */
  readonly beforeRefresh?: (handle: ProxyUpdateLock) => Promise<unknown>;
  /** Validated install root for the frontmatter writer, not the routing runtime. */
  readonly claudeDir?: string;
  /** How long the refresh waits for the update lock. The default does not wait. */
  readonly lockWait?: LockOptions;
}
export interface ProviderRefreshEffects {
  readonly added: readonly OptInProviderId[];
  readonly fellBack: number;
  readonly restored: number;
  readonly agentApplyFailed: boolean;
  readonly unprovedAgents: readonly { readonly name: string; readonly hasDefault: boolean }[];
}
export interface LockedProviderRefreshOptions extends ProviderRefreshOptions {
  readonly doctorResult?: DoctorResult;
  /** The live config that enable supplied to its doctor. */
  readonly doctorBase?: OwnFileRead;
  readonly routingRepaired?: boolean;
  readonly context?: 'refresh' | 'explicit';
  readonly warmExternalCatalog?: boolean;
  readonly explicitOff?: Exclude<RoutingProviderId, 'together'>;
  readonly explicitOn?: boolean;
  readonly stageChange?: typeof writeRoutingConfigHot;
  readonly onRestartRequired?: () => void;
  /** The check refused the routing config, so a running relay keeps the last one that it accepted. */
  readonly onConfigRefused?: () => void;
  readonly onEffects?: (effects: ProviderRefreshEffects) => void;
}
export interface ProviderRefreshDeps {
  readonly resolveBin?: typeof resolveProxyBin;
  readonly runDoctor?: typeof runDoctorJson;
  readonly verifyIdentity?: (port: number, budgetMs?: number) => Promise<Listener>;
  readonly readCatalog?: typeof getExternalModelsCached;
  readonly readClaudeCatalog?: typeof getClaudeModelsCached;
  readonly discoverCatalog?: typeof discoverExternalModels;
  readonly discoverClaudeCatalog?: typeof discoverClaudeModels;
  readonly healthClock?: HealthClock;
  readonly agentSourceDirs?: AgentSourceDirs;
  readonly log?: typeof logProxyDiagnostic;
}
export type ProviderRefreshOutcome = 'disabled' | 'busy' | 'unknown' | 'fresh' | 'ok' | 'pending' | 'failed';
type Diagnostic = (message: string) => Promise<void>;
type Check = (configPath: string) => ReturnType<typeof runDoctorJson>;

/** @D-REFRESH-RUNNER Check state once without waiting for other writers. */
export async function refreshProviderState(devflowDir: string, opts: ProviderRefreshOptions, deps: ProviderRefreshDeps = {}): Promise<ProviderRefreshOutcome> {
  if (!(await isProxyEnabled(devflowDir))) return 'disabled';
  const locked = await withProxyUpdateLock(devflowDir, opts.lockWait ?? { wait: 'none' }, async handle => {
    if (opts.beforeRefresh !== undefined) {
      if (await resetRemovedRoute(handle, opts.claudeDir, deps, ' The relay stays.')) await opts.beforeRefresh(handle);
    } else if (opts.claudeDir !== undefined) await resetRemovedRoute(handle, opts.claudeDir, deps);
    return refreshLocked(handle, opts, deps);
  });
  if (locked.ok) return locked.value;
  if (locked.error === 'busy') return 'busy';
  const message = locked.error === 'refused' ? proxyUpdateLockMessage(locked, 'diagnostic') : `Update lock: ${locked.error}.`;
  await (deps.log ?? logProxyDiagnostic)(devflowDir, `[provider refresh] ${message}`);
  return 'failed';
}

/**
 * D-CURSOR-ROUTE-GONE: Reset under the update lock and before a relay starts. A refresh after the start can stop
 * early, and the new relay reads the old names as Grok. A failure writes one line. `effect` ends that line.
 */
export async function resetRemovedRoute(handle: ProxyUpdateLock, claudeDir: string | undefined,
  deps: Pick<ProviderRefreshDeps, 'agentSourceDirs' | 'log'>, effect = ''): Promise<boolean> {
  const reset = claudeDir === undefined || !isAbsolute(claudeDir)
    ? { ok: false as const, error: 'The install folder is unknown.' }
    : await resetCursorRouteFilesLocked(handle, { installDir: join(claudeDir, 'agents', 'devflow'), agentSourceDirs: deps.agentSourceDirs });
  if (!reset.ok) {
    await (deps.log ?? logProxyDiagnostic)(handle.devflowDir, `[agent reset] ${ROUTE_RESET_FAILED} ${reset.error}${effect}`);
  }
  return reset.ok;
}

function makeCheck(handle: ProxyUpdateLock, deps: ProviderRefreshDeps) {
  // Resolve lazily: enable can supply its live result and need no candidate.
  let runtime: ReturnType<typeof resolveProxyBin> | undefined;
  const resolveBin = () => runtime ??= (deps.resolveBin ?? resolveProxyBin)();
  const check: Check = async configPath => {
    const resolved = await resolveBin();
    if (!resolved.ok) return { ok: false, error: 'spawn-failed' };
    return (deps.runDoctor ?? runDoctorJson)(handle, { binPath: resolved.value.binPath, configPath, devflowDir: handle.devflowDir });
  };
  return { check, resolveBin };
}

type Listener = { readonly ok: true; readonly value: RelayIdentity } | { readonly ok: false; readonly error: RelayIdentityError };
type Identify = (budgetMs?: number) => Promise<Listener>;
type HealthClock = { readonly now: () => number; readonly sleep: (ms: number) => Promise<void> };
const healthClock: HealthClock = { now: () => performance.now(), sleep: ms => delay(ms) };
const HEALTH_CHECKS = 10;
const HEALTH_INTERVAL_MS = 150;
const HEALTH_POLL_MS = HEALTH_CHECKS * HEALTH_INTERVAL_MS;
const HEALTH_READ_MS = 2_000;
const noSources: ReadonlyMap<string, string> = new Map();
const noRules = {};

type Routing = Extract<ReturnType<typeof inspectRoutingBase>, { ok: true }>['value'];

function object(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownedRules(redirects: unknown): Readonly<Record<string, unknown>> {
  return object(redirects) ? Object.fromEntries(Object.entries(redirects).filter(([key]) => key.startsWith(FALLBACK_SOURCE_PREFIX))) : noRules;
}

export function sameRoutingListener(initial: Listener, current: Listener): boolean {
  if (!initial.ok) return !current.ok && initial.error === current.error;
  return current.ok && initial.value.relayClass === current.value.relayClass &&
    initial.value.version === current.value.version && initial.value.pid === current.value.pid && initial.value.nonce === current.value.nonce;
}

/** D-FALLBACK-LIVE-GATE: One bounded poll after a rule edit. Stop if the listener changes. */
async function confirmNamedSources(identify: Identify, initial: Listener, agentSources: ReadonlyMap<string, string>,
  committedRules: Readonly<Record<string, unknown>>, changed: boolean, clock: HealthClock,
): Promise<ReadonlyMap<string, string>> {
  if (!initial.ok || initial.value.relayClass !== 'capable' || initial.value.nonce === undefined || agentSources.size === 0) return noSources;
  const deadline = clock.now() + (changed ? HEALTH_POLL_MS : HEALTH_READ_MS);
  const checks = changed ? HEALTH_CHECKS : 1;
  for (let i = 0; i < checks; i++) {
    const budget = Math.ceil(deadline - clock.now());
    if (budget <= 0) break;
    const current = await identify(budget);
    if (!current.ok || !sameRoutingListener(initial, current) || clock.now() >= deadline) break;
    const named = gateNamedSources({ agentSources, committedRules, relayClass: current.value.relayClass,
      live: parseLiveRedirectSources(current.value.health) });
    if (!changed || named.size === agentSources.size) return named;
    if (i + 1 < checks) await clock.sleep(Math.min(HEALTH_INTERVAL_MS, Math.max(0, deadline - clock.now())));
  }
  return noSources;
}

async function publish(
  handle: ProxyUpdateLock, state: ProviderStatePublication, log: Diagnostic,
): Promise<'ok' | 'pending' | 'failed'> {
  const written = await writeProviderState(handle, state);
  if (written.ok) return state.checkStatus;
  await log(`Cannot publish provider state: ${written.error}.`);
  return 'failed';
}

function pendingState(
  prior: ProviderState | null, routing: ReadonlySet<RoutingProviderId>, override: OverrideRead,
  preserveNotice: boolean, ruleRepairRejected = false, relayCapable = false,
): ProviderStatePublication {
  const active = (id: RoutingProviderId) => routing.has(id) && decideMode(id, override).mode !== 'off';
  return { schema: 1, resultAt: prior?.resultAt ?? null, checkStatus: 'pending', pendingSince: Date.now(),
    providers: prior?.providers.map(row => ({ ...row, active: active(row.id) })) ?? [],
    notice: preserveNotice ? prior?.notice ?? null : null, ...(ruleRepairRejected ? { ruleRepairRejected: true } : {}),
    ...(prior?.ruleChangesSkipped ? { ruleChangesSkipped: true } : {}),
    ...(relayCapable && prior?.relayCapable ? { relayCapable: true } : {}) };
}

type CommitOutcome =
  | { kind: 'committed'; result: DoctorResult; base: OwnFileRead }
  | { kind: 'unchanged' }
  | { kind: 'authority-changed'; result: DoctorResult }
  | { kind: 'failed'; fresh: OwnFileRead; pending: boolean; candidateConfigError: boolean };

/** @D-REFRESH-COMMIT Release only old values before the edit. Claim only after the live rename. */
async function deliverChange(
  handle: ProxyUpdateLock, base: OwnFileRead, change: HotChange, plan: FallbackPlan, owned: OwnedRead,
  check: Check, recheck: () => Promise<boolean>, log: Diagnostic, stage: typeof writeRoutingConfigHot,
  acceptsEvidence: (result: DoctorResult) => boolean = () => true,
): Promise<CommitOutcome> {
  const released = await releaseOwned(handle, plan.release);
  const fail = async (reason: string, pending = false, candidateConfigError = false): Promise<CommitOutcome> => {
    const fresh = readRoutingBase(handle.devflowDir);
    const routing = inspectRoutingBase(fresh);
    const restored = released.ok && plan.release.length > 0 && owned.kind === 'valid' && routing.ok
      ? await restoreAfterFailure(handle, plan.release, owned.map, routing.value.authFallbacks) : null;
    await log(`Cannot update the routing config: ${reason}.${restored?.ok === false ? ` Cannot restore ownership: ${restored.error}.` : ''}`);
    return { kind: 'failed', fresh, pending: pending || restored?.ok === false || !routing.ok || !sameRoutingEntry(base, fresh), candidateConfigError };
  };
  if (!released.ok) return fail(released.error);
  const staged = await stage(handle, change, base);
  if (!staged.ok) return fail(staged.error);
  if (staged.value.kind === 'unchanged') return staged.value;

  const candidate = staged.value;
  const checked = await check(candidate.path);
  if (!checked.ok || !checked.value.versionOk) {
    const discarded = await discardCandidate(candidate);
    const reason = checked.ok ? 'candidate version' : checked.error;
    const unavailable = !checked.ok && checked.error !== 'invalid-json' && checked.error !== 'exit-failed' && checked.error !== 'config-error';
    return fail(discarded.ok ? reason : `${reason}; cannot discard candidate`, unavailable || !discarded.ok,
      !checked.ok && checked.error === 'config-error');
  }
  let authorityChanged = false;
  const committed = await commitCandidate(handle, candidate, base, async () => {
    if (!await recheck()) return false;
    authorityChanged = !acceptsEvidence(checked.value);
    return !authorityChanged;
  });
  if (!committed.ok) {
    const failed = await fail(authorityChanged ? 'provider sign-in changed' : committed.error);
    if (authorityChanged && failed.kind === 'failed' && !failed.pending) return { kind: 'authority-changed', result: checked.value };
    return failed;
  }
  const claimed = await claimOwned(handle, plan.claim);
  if (!claimed.ok) await log(`Cannot record committed routing values: ${claimed.error}.`);
  return { kind: 'committed', result: checked.value, base: routingCandidateEntry(candidate) };
}

export function hasOwnedRoutingRules(base: OwnFileRead): boolean {
  const routing = inspectRoutingBase(base);
  return routing.ok && Object.keys(ownedRules(routing.value.modelRedirects)).length > 0;
}

/** D-FALLBACK-REFRESH: Recheck retired slots after the candidate check. Never remove a name still in use. */
function guardRuleRemoval(existing: Readonly<Record<string, unknown>>, next: HotChange['devflowRedirects'],
  claudeDir: string | undefined, recheck: () => Promise<boolean>, log: Diagnostic,
  demote?: () => Promise<void>,
): () => Promise<boolean> {
  const removed = new Set(next === undefined ? [] : Object.keys(existing).filter(name => !Object.hasOwn(next, name)));
  if (removed.size === 0) return recheck;
  return async () => {
    if (claudeDir === undefined || !await recheck()) return false;
    const installDir = join(claudeDir, 'agents', 'devflow');
    let uncertain: string | undefined;
    const safeToRemove = () => {
      uncertain = undefined;
      return readInstalledFallbackSources(installDir, removed, entry => {
        uncertain = entry === undefined ? 'the installed agent folder' : `agent file ${displayRuleSource(entry.slice(0, 80))}`;
      }).size === 0;
    };
    if (safeToRemove()) return true;
    if (demote !== undefined) {
      await demote();
      if (!await recheck()) return false;
      if (safeToRemove()) return true;
    }
    if (uncertain !== undefined) await log(`Kept fallback rules because Devflow could not check ${uncertain}.`);
    return false;
  };
}

/** D-FALLBACK-REFRESH: Check one retirement-only candidate. Never infer sign-in from exit 2. */
export async function repairOwnedRouting(handle: ProxyUpdateLock, opts: {
  readonly base: OwnFileRead;
  readonly check: Check;
  readonly recheck: () => Promise<boolean>;
  readonly claudeDir: string | undefined;
  readonly demote: () => Promise<void>;
  readonly resolveBin: typeof resolveProxyBin;
  readonly log: Diagnostic;
}, deps: Pick<ProviderRefreshDeps, 'readClaudeCatalog' | 'discoverClaudeCatalog'> = {}): Promise<CommitOutcome> {
  const { base, check, recheck, resolveBin, log } = opts;
  const routing = inspectRoutingBase(base);
  if (!routing.ok || !object(routing.value.modelRedirects) ||
      Object.keys(ownedRules(routing.value.modelRedirects)).length === 0 ||
      !sameRoutingEntry(base, readRoutingBase(handle.devflowDir))) return { kind: 'unchanged' };

  const runtime = await resolveBin();
  const version = runtime.ok ? runtime.value.version : undefined;
  const cacheDir = modelCacheDir(handle.devflowDir);
  let claude = version === undefined ? { known: false as const } : (deps.readClaudeCatalog ?? getClaudeModelsCached)(cacheDir, version);
  if (!claude.known && version !== undefined) {
    claude = await (deps.discoverClaudeCatalog ?? discoverClaudeModels)(cacheDir, join(handle.devflowDir, 'logs', 'proxy.log'),
      { requiredVersion: version, resolveProxyBin: resolveBin });
  }
  const authFallbacks = routing.value.authFallbacks;
  const devflowRedirects = retireOwnedRedirects(routing.value.modelRedirects, claude);
  const canCommit = guardRuleRemoval(ownedRules(routing.value.modelRedirects), devflowRedirects, opts.claudeDir, recheck, log, opts.demote);
  return deliverChange(handle, base, { addBlocks: noAdds, authFallbacks, devflowRedirects },
    { next: authFallbacks, claim: {}, release: [], dropped: 0 }, { kind: 'absent' }, check, canCommit, log, writeRoutingConfigHot);
}

function nextNotice(prior: ProviderNotice | null | undefined, items: readonly NoticeItem[], now: number): ProviderNotice | null {
  if (items.length === 0) return null;
  if (prior != null && isDeepStrictEqual(prior.items, items)) return prior;
  return { occurrence: `${now.toString(36)}-${randomBytes(8).toString('hex')}`, items };
}

function unprovedOffAgents(choices: Readonly<Record<string, AgentMapping>>, provider: RoutingProviderId,
  catalog: ExternalModelCatalog, version: string | null | undefined, userRoutes: ReadonlySet<string> | undefined): readonly string[] {
  return Object.entries(choices).filter(([, entry]) => {
    if (isGoneFromRelay(entry, catalog, version, userRoutes)) return false;
    const pair = providerOfEntry(catalog, entry, version);
    return (pair.kind === 'unproven' && entry.provider === provider) || (pair.kind === 'legacy' && pair.provider === null);
  }).map(([name]) => name);
}

async function applyAgentEffects(
  handle: ProxyUpdateLock, claudeDir: string, mapping: AgentMappingFile, shippedDefaults: Awaited<ReturnType<typeof loadShippedAgentDefaults>>,
  catalog: ExternalModelCatalog, relayVersion: string | null | undefined, gate: (provider: RoutingProviderId) => FrontmatterGate, log: Diagnostic,
  namedSources: ReadonlyMap<string, string>, retainedAgentSources: ReadonlyMap<string, string>,
) {
  const writtenBack: Partial<Record<RoutingProviderId, number>> = {};
  const onDefault: Partial<Record<RoutingProviderId, number>> = {};
  const providerForAgent = (name: string) => {
    const pair = providerOfEntry(catalog, mapping.agents[name] ?? {}, relayVersion);
    return 'provider' in pair ? pair.provider : null;
  };
  const increment = (target: typeof onDefault, name: string) => {
    const provider = providerForAgent(name);
    if (provider !== null) target[provider] = (target[provider] ?? 0) + 1;
  };
  const reapplied = await reapplyAgentMappingLocked(handle, {
    installDir: join(claudeDir, 'agents', 'devflow'), devflowDir: handle.devflowDir, proxyEnabled: true,
    mapping, shippedDefaults, linkPolicy: 'skip', namedSources, retainedAgentSources,
    catalog, relayVersion,
    agentGate: name => {
      const provider = providerForAgent(name);
      return provider === null ? 'keep' : gate(provider);
    },
  });
  if (reapplied.warnings.length > 0) await log('Some agent files or mapping entries could not be applied.');
  let fellBack = 0;
  let restored = 0;
  for (const name of reapplied.updatedModel) {
    const provider = providerForAgent(name);
    if (provider === null) continue;
    const effect = gate(provider);
    if (effect === 'default') {
      fellBack++;
      increment(onDefault, name);
    }
    if (effect === 'external') {
      restored++;
      increment(writtenBack, name);
    }
  }
  return { writtenBack, onDefault, fellBack, restored,
    agentApplyFailed: reapplied.failed.length > 0 || reapplied.refusedFolders.length > 0 };
}

/** @D-REFRESH-COMMIT Decide under the lock. Apply local effects only from committed routing and applicable evidence. */
export async function refreshLocked(handle: ProxyUpdateLock, opts: LockedProviderRefreshOptions, deps: ProviderRefreshDeps = {}): Promise<ProviderRefreshOutcome> {
  const { devflowDir } = handle;
  const proxy = await readProxyState(devflowDir);
  if (!proxy.ok || !proxy.value.enabled) return 'disabled';
  if (!handle.stillHeld()) return 'failed';
  const previous = readProviderState(devflowDir);
  const prior = previous.kind === 'valid' ? previous.value : null;
  if (opts.ifStale && prior !== null && isRefreshThrottled(prior)) return 'fresh';
  // A doctor can outlive the writer that staged its input.
  if (peekDoctorMarker(devflowDir) === 'free') pruneAbandonedRoutingCandidates(handle);

  const log: Diagnostic = message => (deps.log ?? logProxyDiagnostic)(devflowDir, `[provider refresh] ${message}`);
  // D-PROVIDER-OFF-KEY: A failed off write or a restored config can lose a saved off. Write it before the base read.
  // A caller with its own base needs that base. A caller with its own off has just tried this write and reported it.
  if (opts.doctorBase === undefined && opts.explicitOff === undefined) {
    const offs = await applySavedOffKeys(handle, { keyOnly: true });
    if (!offs.ok) {
      await log(offs.error.kind === 'unreadable-settings'
        ? `Cannot read the saved provider settings in ${join(devflowDir, OVERRIDE_FILE)} (${offs.error.reason}). ` +
          'Devflow did not write the saved offs.'
        : `Cannot write a saved off into the routing config: ${offs.error.providers.map(({ id, error }) => `${id} (${error})`).join(', ')}.`);
    }
  }
  const mapping = await readAgentMapping(devflowDir);
  const cacheDir = modelCacheDir(devflowDir);
  const logPath = join(devflowDir, 'logs', 'proxy.log');
  const readCatalog = deps.readCatalog ?? getExternalModelsCached;
  const readClaude = deps.readClaudeCatalog ?? getClaudeModelsCached;
  const choicesByName = mapping.ok ? agentOnlyMapping(mapping.value) : {};
  const hasFallback = Object.values(choicesByName).some(entry => entry.fallback !== undefined);
  const claudeDir = opts.claudeDir !== undefined && isAbsolute(opts.claudeDir) ? opts.claudeDir : undefined;
  // D-FALLBACK-REFRESH: Keep the plain enable warm-up, but let named rules request each catalog once.
  const warmed = opts.warmExternalCatalog && !hasFallback
    ? await (deps.discoverCatalog ?? discoverExternalModels)(cacheDir, logPath) : undefined;
  let catalog = warmed?.known ? warmed : readCatalog(cacheDir);
  let defaults: ReturnType<typeof loadShippedAgentDefaults> | undefined;
  const getDefaults = () => defaults ??= loadShippedAgentDefaults(deps.agentSourceDirs);
  const base = opts.doctorBase ?? readRoutingBase(devflowDir);
  const routing = inspectRoutingBase(base);
  const override = withBlockOff(readOverride(devflowDir), routing.ok ? routing.value.turnedOff : new Set());
  const identify: Identify = async (budget = HEALTH_READ_MS) => {
    const port = proxy.value.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'unreadable' };
    return deps.verifyIdentity === undefined ? verifyRelayIdentity(port, undefined, budget) : deps.verifyIdentity(port, budget);
  };
  const initialListener: Listener = routing.ok ? await identify() : { ok: false, error: 'unreadable' };
  const { check, resolveBin } = makeCheck(handle, deps);
  const runtime = !initialListener.ok && initialListener.error === 'absent' ? await resolveBin() : undefined;
  const relay = classifyLiveRelay(initialListener, proxy.value.binPath, runtime?.ok ? runtime.value.binPath : undefined);
  // D-RELAY-SKEW: A busy or pending check cannot suppress the foreground notice.
  const restartRequired = relay !== 'capable' && relay !== 'absent';
  if (restartRequired) opts.onRestartRequired?.();
  let currentListener = initialListener;
  let checkedListener = false;
  const pairVersion = () => sameRoutingListener(initialListener, currentListener)
    ? (initialListener.ok ? initialListener.value.version : runtime?.ok ? runtime.value.version : undefined)
    : undefined;
  const exact = pairVersion();
  if (exact != null && (!catalog.known || catalog.subswitchVersion !== exact)) {
    const applicable = readCatalog(cacheDir, exact);
    if (applicable.known) catalog = applicable;
  }
  const off = opts.explicitOff;
  const unproved = () => off === undefined ? [] : unprovedOffAgents(choicesByName, off, catalog, pairVersion(), readUserRoutes(devflowDir));
  // D-SAVED-CHOICE-PROOF: The list of another relay must not hold back a saved choice. Ask once.
  let asked: ExternalModelCatalog | undefined;
  if ((initialListener.ok || relay === 'absent') && exact != null &&
      (unproved().length > 0 || (warmed === undefined && needsModelList(choicesByName, catalog, exact)))) {
    if (!handle.stillHeld()) return 'failed';
    const discovered = asked = await (deps.discoverCatalog ?? discoverExternalModels)(cacheDir, logPath, {
      requiredVersion: exact, resolveProxyBin: resolveBin,
    });
    if (isCatalogOfRelay(discovered, exact)) {
      currentListener = await identify();
      if (pairVersion() === exact) catalog = discovered;
    }
  }
  const unprovedNames = unproved();
  const unprovedDefaults = unprovedNames.length === 0 ? {} : await getDefaults();
  const unprovedAgents = unprovedNames.map(name => ({ name, hasDefault: Object.hasOwn(unprovedDefaults, name) }));
  const applyEffects = async (gate: (id: RoutingProviderId) => FrontmatterGate, added = noAdds, named = noSources, retained = noSources) => {
    if (opts.explicitOn && restartRequired) return { writtenBack: {}, onDefault: {}, fellBack: 0, restored: 0, agentApplyFailed: false };
    const effects = mapping.ok && claudeDir !== undefined
      ? await applyAgentEffects(handle, claudeDir, mapping.value, await getDefaults(), catalog, pairVersion(), gate, log, named, retained)
      : { writtenBack: {}, onDefault: {}, fellBack: 0, restored: 0, agentApplyFailed: !mapping.ok };
    opts.onEffects?.({ added, fellBack: effects.fellBack, restored: effects.restored, agentApplyFailed: effects.agentApplyFailed, unprovedAgents });
    return effects;
  };
  const observeListener: Identify = async budget => {
    currentListener = await identify(budget);
    if (relay === 'absent' && !currentListener.ok && currentListener.error === 'absent') {
      const current = await readProxyState(devflowDir);
      if (!current.ok || !current.value.enabled || current.value.port !== proxy.value.port || current.value.binPath !== proxy.value.binPath) {
        currentListener = { ok: false, error: 'unreadable' };
      }
    }
    checkedListener = true;
    return currentListener;
  };
  const recheck = async () => sameRoutingListener(initialListener, await observeListener());
  const stage = opts.stageChange ?? writeRoutingConfigHot;
  const redirects = routing.ok ? routing.value.modelRedirects : undefined;
  const existingOwned = ownedRules(redirects);
  const ownedNames = new Set(Object.keys(existingOwned));
  const hasOwned = ownedNames.size > 0;
  const derive = (proposedBlocks: ReadonlySet<RoutingProviderId>, authorized: ReadonlySet<RoutingProviderId>, externalCatalog: ExternalModelCatalog,
    claudeCatalog: ClaudeFallbackCatalog, shippedDefaults: Awaited<ReturnType<typeof getDefaults>>) =>
    routing.ok && mapping.ok && (hasFallback || hasOwned) && (redirects === undefined || object(redirects))
      ? deriveFallbackRules({ ...routing.value, agentNames: Object.keys(shippedDefaults), mapping: choicesByName, shippedDefaults,
        externalCatalog, claudeCatalog, relayVersion: pairVersion(), proposedBlocks, authorized, existingRedirects: redirects,
        providerModes: Object.fromEntries(providerIds.map(id => [id, decideMode(id, override).mode])),
        ...(claudeDir === undefined ? { installedSources: ownedNames } : readInstalledFallbackUses(join(claudeDir, 'agents', 'devflow'), ownedNames)),
      }) : undefined;
  // D-FALLBACK-PROVIDER-OFF: Only retain unaffected rules confirmed by the file and this listener.
  let unaffected = noSources;
  let retained = noSources;
  if (opts.explicitOff !== undefined && hasFallback && hasOwned && routing.ok && initialListener.ok &&
      initialListener.value.relayClass === 'capable' && initialListener.value.nonce !== undefined && initialListener.value.version !== null) {
    const version = initialListener.value.version;
    const result = derive(routing.value.enabled, new Set(), readCatalog(cacheDir, version), readClaude(cacheDir, version), await getDefaults());
    if (result !== undefined && sameRoutingEntry(base, readRoutingBase(devflowDir))) {
      retained = result.retainedAgentSources;
      unaffected = gateNamedSources({ agentSources: retained, committedRules: existingOwned,
        relayClass: 'capable', live: parseLiveRedirectSources(initialListener.value.health) });
    }
  }
  const offEffects = opts.explicitOff === undefined ? null :
    await applyEffects(id => id === opts.explicitOff ? 'default' : 'keep', noAdds, unaffected, retained);
  const finishPending = (blocks: ReadonlySet<RoutingProviderId>, preserveNotice: boolean, ruleRepairRejected = false) =>
    publish(handle, pendingState(prior, blocks, override, preserveNotice && opts.explicitOff === undefined, ruleRepairRejected,
      relay === 'capable' || relay === 'absent'), log);
  let demoted = offEffects !== null && unaffected.size === 0;
  const demote = async () => {
    if (demoted || (!hasOwned && !hasFallback)) return;
    await applyEffects(() => 'keep');
    demoted = true;
  };
  if (!routing.ok) {
    await log(`Cannot read the routing config: ${routing.error}.`);
    await demote();
    return finishPending(alwaysOn, true);
  }
  if (redirects !== undefined && !object(redirects)) await log('The routing rules value is not an object. Devflow kept it unchanged.');
  const live = opts.doctorResult === undefined ? await check(join(devflowDir, 'proxy-routing.json')) : { ok: true as const, value: opts.doctorResult };
  // An uncertain process handoff must not replace the snapshot or clear the marker.
  if (!live.ok && live.error === 'busy' && offEffects === null) return 'busy';
  if (!live.ok && live.error === 'unknown') {
    if (offEffects !== null) {
      const published = await finishPending(routing.value.enabled, false);
      if (published === 'failed') return published;
    }
    return 'unknown';
  }
  const checkedBase = readRoutingBase(devflowDir);
  if (!sameRoutingEntry(base, checkedBase)) {
    const fresh = inspectRoutingBase(checkedBase);
    await log('The routing config changed during the live check.');
    await demote();
    return finishPending(fresh.ok ? fresh.value.enabled : alwaysOn, false);
  }
  const configRefused = !live.ok && live.error === 'config-error' && base.kind !== 'absent';
  if (!live.ok && live.error === 'config-error' && hasOwned && (relay === 'capable' || relay === 'absent')) {
    const repair = await repairOwnedRouting(handle, { base, check, recheck, log, resolveBin, claudeDir, demote }, deps);
    // A committed repair passed its own check, so the relay accepts the new file.
    if (configRefused && repair.kind !== 'committed') opts.onConfigRefused?.();
    await demote();
    return finishPending(routing.value.enabled, false, repair.kind === 'failed' && repair.candidateConfigError);
  }
  // A refresh never creates the config: only the full setup writes it, with its port.
  if (!live.ok || !live.value.versionOk || base.kind === 'absent') {
    if (configRefused) opts.onConfigRefused?.();
    return finishPending(routing.value.enabled, true);
  }

  const now = Date.now();
  const context = { kind: opts.context ?? 'refresh', result: live.value, relay } as const;
  const { delivery, providers } = buildProviderView(true, override, routing.value.enabled, context, now);
  let blocks = routing.value.enabled;
  let evidence = live.value;
  let added = noAdds;
  let named = noSources;
  let confirmedRules: Readonly<Record<string, unknown>> = noRules;
  let ruleChangesSkipped = prior?.ruleChangesSkipped;
  let skipPromotion = false;

  // A repair pass reapplies the primary. The next refresh can propose new rules or blocks.
  if (!opts.routingRepaired && opts.explicitOff === undefined && delivery.kind === 'propose') {
    const owned = readOwned(devflowDir);
    const defaults = await getDefaults();
    const proposed = new Set([...blocks, ...delivery.addBlocks]);
    const choices = Object.entries(choicesByName).flatMap(([name, choice]) =>
      Object.hasOwn(defaults, name) ? [{ ...choice, model: choice.model, shippedDefault: defaults[name].model }] : []);
    const version = live.value.version;
    const discover = version !== undefined && hasFallback && (redirects === undefined || object(redirects));
    const claude = discover ? readClaude(cacheDir, version) : { known: false as const };
    const external = discover ? readCatalog(cacheDir, version) : { known: false as const };
    const askExternal = () => asked !== undefined && version === exact ? asked
      : (deps.discoverCatalog ?? discoverExternalModels)(cacheDir, logPath, { requiredVersion: version });
    const [fallbackCatalog, claudeCatalog] = discover ? await Promise.all([
      external.known ? external : askExternal(),
      claude.known ? claude : (deps.discoverClaudeCatalog ?? discoverClaudeModels)(cacheDir, logPath, { requiredVersion: version }),
    ]) : [external, claude];
    if (fallbackCatalog.known) catalog = fallbackCatalog;
    const generated = buildAuthFallbacks(proposed, choices, catalog, override, pairVersion());
    const proposedAuthority = (result: DoctorResult) =>
      buildProviderView(true, override, proposed, { ...context, result }, Date.now()).authorized;
    let authority = proposedAuthority(evidence);
    const deriveWith = (authorized: ReadonlySet<RoutingProviderId>) => derive(proposed, authorized, fallbackCatalog, claudeCatalog, defaults);
    let derived = deriveWith(authority);
    // This rule sees only entries that Devflow owns, so it never drops an entry of the user.
    const plan = planFallbacks(routing.value.authFallbacks, generated, owned, key => {
      if (isSavedCursorChoice({ model: key })) return false;
      const provider = providerOfName(catalog, key);
      if (!mapping.ok || provider === null) return true;
      const { mode } = providers[provider];
      return mode === 'off' || mode === 'unknown' || mode === 'never';
    });
    if (plan.dropped > 0) await log(`Dropped ${plan.dropped} fallback entries at the routing limit.`);
    const providerChange: HotChange = { addBlocks: delivery.addBlocks, authFallbacks: plan.next, hints: { notEnabled: HINT_NOT_ENABLED } };
    let ruleEdit = false;
    let blockAuthorityLost = false;
    const deliver = (withRules: boolean) => {
      const devflowRedirects = withRules && derived !== undefined && !isDeepStrictEqual(derived.rules, existingOwned) ? derived.rules : undefined;
      ruleEdit = devflowRedirects !== undefined;
      const canCommit = guardRuleRemoval(existingOwned, devflowRedirects, claudeDir, recheck, log);
      return deliverChange(handle, base, { ...providerChange, devflowRedirects }, plan, owned, check, canCommit, log, stage, result => {
        const checked = proposedAuthority(result);
        blockAuthorityLost = delivery.addBlocks.some(id => !checked.has(id));
        if (blockAuthorityLost) return false;
        if (!withRules) return true;
        return ![...derived?.affectedTargets ?? []].some(id => checked.has(id) !== authority.has(id));
      });
    };
    let changed = await deliver(true);
    if (changed.kind === 'authority-changed' && !blockAuthorityLost) {
      evidence = changed.result;
      authority = proposedAuthority(evidence);
      derived = deriveWith(authority);
      changed = await deliver(true);
    }
    // D-PROVIDER-AUTHORITY: Rebuild once. A second change permits no new rule or promotion.
    const stableBase = () => handle.stillHeld() && sameRoutingEntry(base, readRoutingBase(devflowDir));
    const retryWithoutRules = stableBase() && (changed.kind === 'authority-changed' && !blockAuthorityLost ||
      ruleEdit && changed.kind === 'failed' && changed.candidateConfigError && !changed.pending);
    if (retryWithoutRules) {
      if (changed.kind === 'authority-changed') {
        evidence = changed.result;
        skipPromotion = true;
        ruleChangesSkipped = true;
      }
      changed = await deliver(false);
    }
    for (const [agent, reason] of derived?.dropped ?? []) await log(`Fallback for ${agent}: ${reason}`);
    if (changed.kind === 'committed' || changed.kind === 'unchanged') {
      if (retryWithoutRules) ruleChangesSkipped = true;
      else if (mapping.ok && (!hasFallback || (derived !== undefined && fallbackCatalog.known && claudeCatalog.known))) {
        ruleChangesSkipped = undefined;
      }
    }
    if (changed.kind === 'committed') {
      blocks = proposed;
      added = delivery.addBlocks;
      evidence = changed.result;
    } else if (changed.kind === 'authority-changed') {
      evidence = changed.result;
      skipPromotion = true;
    } else if (changed.kind === 'failed') {
      const fresh = inspectRoutingBase(changed.fresh);
      blocks = fresh.ok ? fresh.value.enabled : alwaysOn;
      if (changed.pending) {
        await demote();
        return publish(handle, pendingState(prior, blocks, override, false), log);
      }
    }
    if (skipPromotion) derived = deriveWith(new Set());
    else if (retryWithoutRules && (changed.kind === 'committed' || changed.kind === 'unchanged')) {
      derived = deriveWith(proposedAuthority(evidence));
    }
    if (derived !== undefined) retained = derived.retainedAgentSources;
    if (!skipPromotion && (changed.kind === 'committed' || changed.kind === 'unchanged') && derived !== undefined && derived.agentSources.size > 0) {
      const committedBase = changed.kind === 'unchanged' ? base : changed.base;
      const committed = inspectRoutingBase(committedBase);
      if (committed.ok && sameRoutingEntry(committedBase, readRoutingBase(devflowDir))) {
        const agentSources = retryWithoutRules ? new Map([...derived.agentSources].filter(([, source]) =>
          isDeepStrictEqual(existingOwned[source], derived?.rules[source]))) : derived.agentSources;
        confirmedRules = ownedRules(committed.value.modelRedirects);
        named = await confirmNamedSources(observeListener, initialListener, agentSources, confirmedRules,
          !retryWithoutRules && changed.kind === 'committed' && ruleEdit, deps.healthClock ?? healthClock);
        if (!sameRoutingEntry(committedBase, readRoutingBase(devflowDir))) named = noSources;
      }
    }
  } else {
    const fresh = readRoutingBase(devflowDir);
    if (!sameRoutingEntry(base, fresh)) {
      const committed = inspectRoutingBase(fresh);
      return publish(handle, pendingState(prior, committed.ok ? committed.value.enabled : alwaysOn, override, false), log);
    }
    if (!opts.routingRepaired && opts.explicitOff === undefined && hasOwned) {
      const existing = derive(blocks, new Set(), catalog, readClaude(cacheDir, live.value.version), await getDefaults());
      retained = existing?.retainedAgentSources ?? noSources;
    }
  }

  if (!checkedListener && (relay === 'capable' || relay === 'absent')) await recheck();
  const finalRelay = sameRoutingListener(initialListener, currentListener) ? relay : 'unreadable';
  const view = buildProviderView(true, override, blocks, { ...context, result: evidence, relay: finalRelay }, Date.now());
  if (named.size > 0) {
    const allowed = authorizedNamedSources(named, confirmedRules, view.authorized);
    // The writer keeps a source only if the installed model already names it.
    if (allowed.size < named.size) retained = new Map([...retained, ...named]);
    named = allowed;
  }
  const effects = offEffects ?? await applyEffects(id => {
    const { gate } = view.providers[id];
    return gate === 'external' && (skipPromotion || (finalRelay !== 'capable' && finalRelay !== 'absent')) ? 'keep' : gate;
  }, added, named, retained);
  const items = buildNoticeItems({ ...effects, committedAdds: new Set(added), authorized: view.authorized,
    turnedOff: new Set(providerIds.filter(id => view.providers[id].mode === 'off' && (offEffects === null || id === opts.explicitOff))) });
  const resultAt = Date.now();
  return publish(handle, { schema: 1, resultAt, checkStatus: 'ok', pendingSince: null,
    providers: providerIds.map(id => {
      const { expiresAt, renewable } = evidence.providers[id];
      return { id, state: view.providers[id].evidence.state, expiresAt, renewable,
        active: view.providers[id].active && view.providers[id].mode !== 'off' };
    }), ...(view.delivery.kind === 'propose' ? { relayCapable: true } : {}),
    notice: nextNotice(prior?.notice, items, resultAt), ...(ruleChangesSkipped ? { ruleChangesSkipped: true } : {}) }, log);
}

/** @D-PROVIDER-CLEANUP-OWNER Keep owned values until uninstall. Defer all writer artifacts if uninstall cannot clear the marker. */
export function cleanupProviderState(handle: ProxyUpdateLock, devflowDir: string, mode: 'disable' | 'reset' | 'uninstall'): 'done' | 'busy' | 'unknown' {
  if (resolve(devflowDir) !== handle.devflowDir || !handle.stillHeld()) return 'busy';
  const marker = cleanupDoctorMarker(handle);
  if (mode === 'uninstall' && marker !== 'done') return marker;

  const paths = [PROVIDER_STATE_FILE, RELAY_HOLD_FILE];
  if (mode !== 'disable') paths.push(OVERRIDE_FILE, PROVIDER_NOTICE_CLAIM_DIR);
  if (mode === 'uninstall') paths.push(ROUTING_OWNED_FILE);
  let failed = false;
  for (const name of paths) {
    if (!handle.stillHeld()) return 'busy';
    const target = join(handle.devflowDir, name);
    try {
      if (name === PROVIDER_NOTICE_CLAIM_DIR) rmSync(target, { recursive: true, force: true });
      else unlinkSync(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') failed = true;
    }
  }
  return failed ? 'busy' : marker;
}
