import { randomBytes } from 'node:crypto';
import { rmSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { agentOnlyMapping, loadShippedAgentDefaults, readAgentMapping, reapplyAgentMappingLocked,
  type AgentMappingFile } from './agent-models.js';
import type { AgentSourceDirs } from './assets.js';
import { modelCacheDir } from './cache.js';
import { cleanupDoctorMarker, peekDoctorMarker, runDoctorJson, type DoctorResult } from './doctor-json.js';
import { getExternalModelsCached, providerOfName, type ExternalModelCatalog } from './model-discovery.js';
import { buildAuthFallbacks, buildNoticeItems, buildProviderView, decideMode, normalizeEvidence, type LiveRelayClass,
  type FrontmatterGate, type NoticeItem } from './provider-fallback.js';
import { isRefreshThrottled, PROVIDER_NOTICE_CLAIM_DIR, PROVIDER_STATE_FILE, readProviderState, writeProviderState,
  type ProviderNotice, type ProviderState, type ProviderStatePublication } from './provider-state-file.js';
import { logProxyDiagnostic } from './proxy-log.js';
import { OVERRIDE_FILE, readOverride, type OverrideRead } from './proxy-providers-override.js';
import { commitCandidate, discardCandidate, inspectRoutingBase, isProxyEnabled, pruneAbandonedRoutingCandidates,
  readProxyState, readRoutingBase, resolveProxyBin, sameRoutingEntry, writeRoutingConfigHot, type HotChange } from './proxy-state.js';
import { withProxyUpdateLock, type ProxyUpdateLock } from './proxy-update-lock.js';
import type { OwnFileRead } from './read-own-file.js';
import { verifyRelayIdentity } from './relay-identity.js';
import { claimOwned, planFallbacks, readOwned, releaseOwned, restoreAfterFailure, ROUTING_OWNED_FILE,
  type FallbackPlan, type OwnedRead } from './routing-owned.js';
import { HINT_NOT_ENABLED, isRoutingProviderId, ROUTING_PROVIDERS, type OptInProviderId,
  type RoutingProviderId } from './routing-providers.js';

const providerIds = Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId);
const alwaysOn: ReadonlySet<RoutingProviderId> = new Set(['codex']);
const noAdds: readonly OptInProviderId[] = [];
export interface ProviderRefreshOptions {
  readonly ifStale?: boolean;
  /** Validated install root for the frontmatter writer, not the routing runtime. */
  readonly claudeDir?: string;
}
export interface ProviderRefreshEffects {
  readonly added: readonly OptInProviderId[];
  readonly fellBack: number;
  readonly restored: number;
  readonly agentApplyFailed: boolean;
}
export interface LockedProviderRefreshOptions extends ProviderRefreshOptions {
  readonly doctorResult?: DoctorResult;
  /** The live config that enable supplied to its doctor. */
  readonly doctorBase?: OwnFileRead;
  readonly context?: 'refresh' | 'explicit';
  readonly explicitOff?: Exclude<RoutingProviderId, 'together'>;
  readonly stageChange?: typeof writeRoutingConfigHot;
  readonly onEffects?: (effects: ProviderRefreshEffects) => void;
}
export interface ProviderRefreshDeps {
  readonly resolveBin?: typeof resolveProxyBin;
  readonly runDoctor?: typeof runDoctorJson;
  readonly verifyIdentity?: typeof verifyRelayIdentity;
  readonly readCatalog?: typeof getExternalModelsCached;
  readonly agentSourceDirs?: AgentSourceDirs;
  readonly log?: typeof logProxyDiagnostic;
}
export type ProviderRefreshOutcome = 'disabled' | 'busy' | 'unknown' | 'fresh' | 'ok' | 'pending' | 'failed';
type Diagnostic = (message: string) => Promise<void>;
type Check = (configPath: string) => ReturnType<typeof runDoctorJson>;

/** @D-REFRESH-RUNNER Check state once without waiting for other writers. */
export async function refreshProviderState(devflowDir: string, opts: ProviderRefreshOptions, deps: ProviderRefreshDeps = {}): Promise<ProviderRefreshOutcome> {
  if (!(await isProxyEnabled(devflowDir))) return 'disabled';
  const locked = await withProxyUpdateLock(devflowDir, { wait: 'none' }, handle => refreshLocked(handle, opts, deps));
  if (locked.ok) return locked.value;
  if (locked.error === 'busy') return 'busy';
  await (deps.log ?? logProxyDiagnostic)(devflowDir, `[provider refresh] Update lock: ${locked.error}.`);
  return 'failed';
}

function makeCheck(handle: ProxyUpdateLock, deps: ProviderRefreshDeps): Check {
  // Resolve lazily: enable can supply its live result and need no candidate.
  let runtime: ReturnType<typeof resolveProxyBin> | undefined;
  return async configPath => {
    runtime ??= (deps.resolveBin ?? resolveProxyBin)();
    const resolved = await runtime;
    if (!resolved.ok) return { ok: false, error: 'spawn-failed' };
    return (deps.runDoctor ?? runDoctorJson)(handle, { binPath: resolved.value.binPath, configPath, devflowDir: handle.devflowDir });
  };
}

async function relayClass(port: number, verify: typeof verifyRelayIdentity): Promise<LiveRelayClass> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'unreadable';
  const listener = await verify(port);
  return listener.ok ? listener.value.relayClass : listener.error;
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
  preserveNotice: boolean,
): ProviderStatePublication {
  const active = (id: RoutingProviderId) => routing.has(id) && decideMode(id, override).mode !== 'off';
  return { schema: 1, resultAt: prior?.resultAt ?? null, checkStatus: 'pending', pendingSince: Date.now(),
    providers: prior?.providers.map(row => ({ ...row, active: active(row.id) })) ?? [],
    notice: preserveNotice ? prior?.notice ?? null : null };
}

type CommitOutcome =
  | { kind: 'committed'; result: DoctorResult }
  | { kind: 'unchanged' }
  | { kind: 'failed'; fresh: OwnFileRead; pending: boolean };

/** @D-REFRESH-COMMIT Release only old values before the edit. Claim only after the live rename. */
async function deliverChange(
  handle: ProxyUpdateLock, base: OwnFileRead, addBlocks: HotChange['addBlocks'], plan: FallbackPlan, owned: OwnedRead,
  check: Check, recheck: () => Promise<boolean>, log: Diagnostic, stage: typeof writeRoutingConfigHot,
): Promise<CommitOutcome> {
  const released = await releaseOwned(handle, plan.release);
  const fail = async (reason: string, pending = false): Promise<CommitOutcome> => {
    const fresh = readRoutingBase(handle.devflowDir);
    const routing = inspectRoutingBase(fresh);
    const restored = released.ok && plan.release.length > 0 && owned.kind === 'valid' && routing.ok
      ? await restoreAfterFailure(handle, plan.release, owned.map, routing.value.authFallbacks) : null;
    await log(`Cannot update the routing config: ${reason}.${restored?.ok === false ? ` Cannot restore ownership: ${restored.error}.` : ''}`);
    return { kind: 'failed', fresh, pending: pending || !routing.ok || !sameRoutingEntry(base, fresh) };
  };
  if (!released.ok) return fail(released.error);
  const staged = await stage(handle, { addBlocks, authFallbacks: plan.next, hints: { notEnabled: HINT_NOT_ENABLED } }, base);
  if (!staged.ok) return fail(staged.error);
  if (staged.value.kind === 'unchanged') return staged.value;

  const candidate = staged.value;
  const checked = await check(candidate.path);
  if (!checked.ok || !checked.value.versionOk) {
    const discarded = await discardCandidate(candidate);
    const reason = checked.ok ? 'candidate version' : checked.error;
    const unavailable = !checked.ok && checked.error !== 'invalid-json' && checked.error !== 'exit-failed';
    return fail(discarded.ok ? reason : `${reason}; cannot discard candidate`, unavailable);
  }
  const committed = await commitCandidate(handle, candidate, base, recheck);
  if (!committed.ok) return fail(committed.error);
  const claimed = await claimOwned(handle, plan.claim);
  if (!claimed.ok) await log(`Cannot record committed routing values: ${claimed.error}.`);
  return { kind: 'committed', result: checked.value };
}

function nextNotice(prior: ProviderNotice | null | undefined, items: readonly NoticeItem[], now: number): ProviderNotice | null {
  if (items.length === 0) return null;
  if (prior != null && isDeepStrictEqual(prior.items, items)) return prior;
  return { occurrence: `${now.toString(36)}-${randomBytes(8).toString('hex')}`, items };
}

function previousProblemProviders(prior: ProviderState | null): ReadonlySet<RoutingProviderId> {
  if (prior?.resultAt == null) return new Set();
  const resultAt = prior.resultAt;
  const snapshot = { kind: 'valid', value: { ...prior, checkStatus: 'ok', resultAt, pendingSince: null } } as const;
  return new Set(prior.providers.filter(row => row.active &&
    normalizeEvidence(row.id, { kind: 'reader', snapshot }, resultAt).kind === 'problem').map(row => row.id));
}

async function applyAgentEffects(
  handle: ProxyUpdateLock, claudeDir: string, mapping: AgentMappingFile, shippedDefaults: Awaited<ReturnType<typeof loadShippedAgentDefaults>>,
  catalog: ExternalModelCatalog, gate: (provider: RoutingProviderId) => FrontmatterGate, log: Diagnostic,
) {
  const writtenBack: Partial<Record<RoutingProviderId, number>> = {};
  const onDefault: Partial<Record<RoutingProviderId, number>> = {};
  const providerForAgent = (name: string) => providerOfName(catalog, mapping.agents[name]?.model ?? '');
  const increment = (target: typeof onDefault, name: string) => {
    const provider = providerForAgent(name);
    if (provider !== null) target[provider] = (target[provider] ?? 0) + 1;
  };
  const reapplied = await reapplyAgentMappingLocked(handle, {
    installDir: join(claudeDir, 'agents', 'devflow'), devflowDir: handle.devflowDir, proxyEnabled: true,
    mapping, shippedDefaults, linkPolicy: 'skip',
    agentGate: (_, model) => {
      const provider = providerOfName(catalog, model);
      return provider === null ? 'keep' : gate(provider);
    },
    onDefault: name => increment(onDefault, name),
  });
  if (reapplied.warnings.length > 0) await log('Some agent files or mapping entries could not be applied.');
  let fellBack = 0;
  let restored = 0;
  for (const name of reapplied.updatedModel) {
    const provider = providerForAgent(name);
    if (provider === null) continue;
    const effect = gate(provider);
    if (effect === 'default') fellBack++;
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
  const override = readOverride(devflowDir);
  const mapping = await readAgentMapping(devflowDir);
  const catalog = (deps.readCatalog ?? getExternalModelsCached)(modelCacheDir(devflowDir));
  let defaults: ReturnType<typeof loadShippedAgentDefaults> | undefined;
  const getDefaults = () => defaults ??= loadShippedAgentDefaults(deps.agentSourceDirs);
  const applyEffects = async (gate: (id: RoutingProviderId) => FrontmatterGate, added = noAdds) => {
    const effects = mapping.ok && opts.claudeDir !== undefined && isAbsolute(opts.claudeDir)
      ? await applyAgentEffects(handle, opts.claudeDir, mapping.value, await getDefaults(), catalog, gate, log)
      : { writtenBack: {}, onDefault: {}, fellBack: 0, restored: 0, agentApplyFailed: !mapping.ok };
    opts.onEffects?.({ added, fellBack: effects.fellBack, restored: effects.restored, agentApplyFailed: effects.agentApplyFailed });
    return effects;
  };
  // Apply the saved off before a doctor wait. Neither sign-in evidence nor removal success gates it.
  const offEffects = opts.explicitOff === undefined ? null :
    await applyEffects(id => id === opts.explicitOff ? 'default' : 'keep');
  const finishPending = (blocks: ReadonlySet<RoutingProviderId>, preserveNotice: boolean) =>
    publish(handle, pendingState(prior, blocks, override, preserveNotice && opts.explicitOff === undefined), log);
  const base = opts.doctorBase ?? readRoutingBase(devflowDir);
  const routing = inspectRoutingBase(base);
  if (!routing.ok) {
    await log(`Cannot read the routing config: ${routing.error}.`);
    return finishPending(alwaysOn, true);
  }
  const identify = () => relayClass(proxy.value.port, deps.verifyIdentity ?? verifyRelayIdentity);
  const relay = await identify();
  const check = makeCheck(handle, deps);
  const live = opts.doctorResult === undefined ? await check(join(devflowDir, 'proxy-routing.json')) : { ok: true as const, value: opts.doctorResult };
  // An uncertain process handoff must not replace the snapshot or clear the marker.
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
    return finishPending(fresh.ok ? fresh.value.enabled : alwaysOn, false);
  }
  if (!live.ok || !live.value.versionOk) return finishPending(routing.value.enabled, true);

  const now = Date.now();
  const context = { kind: opts.context ?? 'refresh', result: live.value, relay } as const;
  const { delivery, providers } = buildProviderView(true, override, routing.value.enabled, context, now);
  let blocks = routing.value.enabled;
  let evidence = live.value;
  let added = noAdds;

  if (opts.explicitOff === undefined && delivery.kind === 'propose') {
    const owned = readOwned(devflowDir);
    const defaults = await getDefaults();
    const proposed = new Set([...blocks, ...delivery.addBlocks]);
    const choices = mapping.ok ? Object.entries(agentOnlyMapping(mapping.value)).flatMap(([name, choice]) =>
      Object.hasOwn(defaults, name) ? [{ model: choice.model, shippedDefault: defaults[name].model }] : []) : [];
    const generated = buildAuthFallbacks(proposed, choices, catalog, override);
    const plan = planFallbacks(routing.value.authFallbacks, generated, owned, key => {
      const provider = providerOfName(catalog, key);
      return !mapping.ok || provider === null || providers[provider].mode === 'off' || providers[provider].mode === 'unknown';
    });
    if (plan.dropped > 0) await log(`Dropped ${plan.dropped} fallback entries at the routing limit.`);
    const changed = await deliverChange(handle, base, delivery.addBlocks, plan, owned, check,
      async () => await identify() === relay, log, opts.stageChange ?? writeRoutingConfigHot);
    if (changed.kind === 'committed') {
      blocks = proposed;
      added = delivery.addBlocks;
      const rows = added.map(id => [id, changed.result.providers[id]] as const);
      evidence = { ...evidence, providers: { ...evidence.providers, ...Object.fromEntries(rows) } };
    } else if (changed.kind === 'failed') {
      const fresh = inspectRoutingBase(changed.fresh);
      blocks = fresh.ok ? fresh.value.enabled : alwaysOn;
      if (changed.pending) return publish(handle, pendingState(prior, blocks, override, false), log);
    }
  } else {
    const fresh = readRoutingBase(devflowDir);
    if (!sameRoutingEntry(base, fresh)) {
      const committed = inspectRoutingBase(fresh);
      return publish(handle, pendingState(prior, committed.ok ? committed.value.enabled : alwaysOn, override, false), log);
    }
  }

  const view = buildProviderView(true, override, blocks, { ...context, result: evidence }, Date.now());
  const effects = offEffects ?? await applyEffects(id => view.providers[id].gate, added);
  const currentProblems = new Set(providerIds.filter(id => view.providers[id].segment === 'problem'));
  const previousProblems = previousProblemProviders(prior);
  const items = buildNoticeItems({ ...effects, committedAdds: new Set(added), previousProblems, currentProblems });
  const resultAt = Date.now();
  return publish(handle, { schema: 1, resultAt, checkStatus: 'ok', pendingSince: null,
    providers: providerIds.map(id => {
      const { expiresAt, renewable } = evidence.providers[id];
      return { id, state: view.providers[id].evidence.state, expiresAt, renewable,
        active: view.providers[id].active && view.providers[id].mode !== 'off' };
    }), notice: nextNotice(prior?.notice, items, resultAt) }, log);
}

/** @D-PROVIDER-CLEANUP-OWNER Keep owned values until uninstall. Defer all writer artifacts if uninstall cannot clear the marker. */
export function cleanupProviderState(handle: ProxyUpdateLock, devflowDir: string, mode: 'disable' | 'reset' | 'uninstall'): 'done' | 'busy' | 'unknown' {
  if (resolve(devflowDir) !== handle.devflowDir || !handle.stillHeld()) return 'busy';
  const marker = cleanupDoctorMarker(handle);
  if (mode === 'uninstall' && marker !== 'done') return marker;

  const paths = [PROVIDER_STATE_FILE];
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
