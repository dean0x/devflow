import { isValidAgentModelName } from './agent-frontmatter.js';
import type { DoctorProviderRow, DoctorResult } from './doctor-json.js';
import { isDormantExternalModel } from './external-models.js';
import { providerOfEntry, type ExternalModelCatalog } from './model-discovery.js';
import { PROVIDER_STATE_MAX_AGE_MS, MAX_NOTICE_AGENTS, MAX_NOTICE_ITEMS, readProviderState, type ProviderStateRead } from './provider-state-file.js';
import { INSTALLED_LABEL, type ProviderSignInState } from './provider-sign-in.js';
import { readOverride, savedOffWithoutKey, withBlockOff, type OverrideRead } from './proxy-providers-override.js';
import { isProxyEnabled, readRoutingBase, readRoutingProviders } from './proxy-state.js';
import type { FallbackMap, FallbackValue } from './routing-owned.js';
import { ACCESS_WORDS, FALLBACK_RANK, isOptInProviderId, isRoutingProviderId, ROUTING_PROVIDERS, type OptInProviderId,
  type ProviderMode, type RoutingProviderId } from './routing-providers.js';

const providerIds = Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId);
export function fallbackRuleWarning(snapshot: ProviderStateRead): string | undefined {
  if (snapshot.kind === 'valid' && snapshot.value.ruleChangesSkipped) {
    return 'Warning: Devflow skipped fallback rules. Affected agents stay on Claude.';
  }
  return undefined;
}
export type LiveRelayClass = 'absent' | 'capable' | 'identity' | 'old' | 'foreign' | 'unreadable';
export type ProviderContext =
  | { readonly kind: 'reader'; readonly snapshot: ProviderStateRead; readonly relayOn?: ReadonlySet<RoutingProviderId> }
  | { readonly kind: 'picker'; readonly snapshot: ProviderStateRead; readonly result?: DoctorResult; readonly relayCapable: boolean;
    readonly relayOn?: ReadonlySet<RoutingProviderId> }
  | { readonly kind: 'refresh' | 'explicit'; readonly result: DoctorResult | null; readonly relay: LiveRelayClass };
type SignInEvidence =
  | { readonly kind: 'ok' | 'problem' | 'not_checked'; readonly validRow: true }
  | { readonly kind: 'unknown'; readonly validRow: boolean };
export type Evidence = SignInEvidence | { readonly kind: 'norun' } |
  { readonly kind: 'nodata'; readonly segment: 'hidden' | 'checking' | 'stale' };
type EvidenceDetail = Evidence & { readonly state: ProviderSignInState; readonly ageMs: number | null };

function classifyEvidence(row: Omit<DoctorProviderRow, 'valid'> | undefined, now: number, ageMs: number | null): EvidenceDetail {
  if (row === undefined) return { kind: 'unknown', validRow: false, state: 'unknown', ageMs }; // E3
  let { state } = row;
  if (state === 'signed_in' && !row.renewable && row.expiresAt !== null && Date.parse(row.expiresAt) <= now) state = 'expired'; // E4
  switch (state) {
    case 'expired':
    case 'signed_out': return { kind: 'problem', validRow: true, state, ageMs }; // E5
    case 'installed':
    case 'signed_in': return { kind: 'ok', validRow: true, state, ageMs }; // E6
    case 'unknown': return { kind: 'unknown', validRow: true, state, ageMs }; // E7
    case 'not_checked': return { kind: 'not_checked', validRow: true, state, ageMs }; // E8
  }
}

/** @D-PROVIDER-DECISION-ORDER E1–E8. Keep bad-row provenance separate from a reported unknown. */
export function normalizeEvidence(id: RoutingProviderId, context: ProviderContext, now: number): EvidenceDetail {
  if (context.kind !== 'reader' && context.result?.versionOk === true) {
    const row = context.result.providers[id];
    return classifyEvidence(row.valid ? row : undefined, now, null);
  }
  if (!('snapshot' in context)) return { kind: 'norun', state: 'unknown', ageMs: null }; // E1
  const { snapshot } = context;
  if (snapshot.kind !== 'valid') return { kind: 'nodata', state: 'unknown', ageMs: null, segment: 'hidden' }; // E2
  const row = snapshot.value.providers.find(provider => provider.id === id);
  const { resultAt, providers } = snapshot.value;
  const ageMs = resultAt === null ? null : now - resultAt;
  const classified = classifyEvidence(row, now, row === undefined ? null : ageMs);
  const pending = snapshot.value.checkStatus === 'pending';
  if ((!pending || providers.length > 0) && ageMs !== null && ageMs >= 0 && ageMs < PROVIDER_STATE_MAX_AGE_MS) return classified;
  return { kind: 'nodata', state: classified.state, ageMs: row === undefined ? null : ageMs,
    segment: pending && providers.length === 0 ? 'checking' : 'stale' };
}

export type ModeDecision = Readonly<{ mode: ProviderMode; source: 'config' | 'stored' | 'default' | 'unreadable' | 'policy' }>;

/** @D-PROVIDER-DECISION-ORDER M1–M6. Block presence does not change the default mode. */
export function decideMode(id: RoutingProviderId, override: OverrideRead): ModeDecision {
  if (ROUTING_PROVIDERS[id].activation === 'never') return { mode: 'never', source: 'policy' };
  if (override.kind !== 'absent' && override.blockOff?.has(id)) return { mode: 'off', source: 'config' };
  if (override.kind === 'unreadable') return { mode: 'unknown', source: 'unreadable' };
  if (override.kind === 'valid' && id !== 'together' && Object.hasOwn(override.map, id)) {
    const mode = override.map[id];
    if (mode !== undefined) return { mode, source: 'stored' };
  }
  return { mode: 'auto', source: 'default' };
}

/** @D-PROVIDER-AUTO-STICKY X1–X9. A proposal can add a block, but cannot replace or remove one. */
export function decideAdd(id: RoutingProviderId, block: boolean, mode: ProviderMode, evidence: Evidence): OptInProviderId | null {
  if (!isOptInProviderId(id) || block || (mode !== 'on' && mode !== 'auto')) return null;
  return evidence.kind === 'ok' && evidence.validRow ? id : null;
}

export type RelayDelivery = { readonly kind: 'none' } |
  { readonly kind: 'propose'; readonly addBlocks: readonly OptInProviderId[] };

/** @D-PROVIDER-DECISION-ORDER D1, D3. The gate applies to all hot keys, not only the adds. */
export function decideDelivery(relay: LiveRelayClass, addBlocks: readonly OptInProviderId[]): RelayDelivery {
  return relay === 'capable' || relay === 'absent' ? { kind: 'propose', addBlocks } : { kind: 'none' };
}

export type FrontmatterGate = 'default' | 'keep' | 'external';
type ProviderOutputs = Readonly<{
  usable: boolean;
  gate: FrontmatterGate;
  segment: 'hidden' | 'problem' | 'name' | 'unknown' | 'checking' | 'stale';
}>;
const hidden = { usable: false, segment: 'hidden' } as const;

/** @D-PROVIDER-DECISION-ORDER O1–O8. Use the committed block, not an eligible add. */
export function decideOutputs(mode: ProviderMode, active: boolean, evidence: Evidence, relayCapable = false): ProviderOutputs {
  if (mode === 'off' || mode === 'never' || !active) return { ...hidden, gate: 'default' };
  if (mode === 'unknown') return { ...hidden, gate: 'keep', segment: 'unknown' };
  switch (evidence.kind) {
    case 'problem': return { ...hidden, gate: 'keep', segment: 'problem' };
    case 'ok': return { usable: relayCapable, gate: relayCapable ? 'external' : 'keep', segment: 'name' };
    case 'unknown':
    case 'not_checked': return { ...hidden, gate: 'keep', segment: 'unknown' };
    case 'nodata': return { ...hidden, gate: 'keep', segment: evidence.segment };
    case 'norun': return { ...hidden, gate: 'keep' };
  }
}

/** `relayOn` says that a saved off is not in the config, so a relay keeps the provider on. */
export type ProviderViewRow = ModeDecision & ProviderOutputs & Readonly<{ active: boolean; evidence: EvidenceDetail; relayOn?: true }>;
type AccessWords = (typeof ACCESS_WORDS)[keyof typeof ACCESS_WORDS];
export type ProviderSignInLabel = AccessWords['held' | 'missing'] | `${AccessWords['noun']} ${'expired' | 'unknown' | 'stale'}` |
  typeof INSTALLED_LABEL;

/** D-PROVIDER-AUTHORITY: Show the evidence, even when the saved route cannot be offered. */
export function providerSignInLabel(id: RoutingProviderId, evidence: EvidenceDetail): ProviderSignInLabel {
  const { noun, held, missing } = ACCESS_WORDS[ROUTING_PROVIDERS[id].access];
  switch (evidence.kind) {
    case 'ok': return evidence.state === 'installed' ? INSTALLED_LABEL : held;
    case 'problem': return evidence.state === 'expired' ? `${noun} expired` : missing;
    case 'nodata': return evidence.segment === 'stale' ? `${noun} stale` : `${noun} unknown`;
    case 'unknown':
    case 'not_checked':
    case 'norun': return `${noun} unknown`;
  }
}
export interface ProviderView {
  readonly phase: 'disabled' | 'pending' | 'ready';
  readonly providers: Readonly<Record<RoutingProviderId, ProviderViewRow>>;
  readonly usable: ReadonlySet<RoutingProviderId>;
  readonly authorized: ReadonlySet<RoutingProviderId>;
  readonly delivery: RelayDelivery;
}

function isActive(id: RoutingProviderId, blocks: ReadonlySet<RoutingProviderId>): boolean {
  const { activation } = ROUTING_PROVIDERS[id];
  return activation === 'always' || (activation === 'block' && blocks.has(id));
}

/** D-PROVIDER-AUTHORITY: Apply the same proof to existing and prospective picker blocks. */
function pickerCapable(context: Extract<ProviderContext, { kind: 'picker' }>): boolean {
  const { relayCapable, result, snapshot } = context;
  return relayCapable && (result?.versionOk === true || (snapshot.kind === 'valid' && snapshot.value.relayCapable === true));
}

/** @D-PROVIDER-DECISION-ORDER P1/P2, M, R, X, D, O. A reader never proposes a routing change. */
export function buildProviderView(
  proxyEnabled: boolean, override: OverrideRead, committedBlocks: ReadonlySet<RoutingProviderId>, context: ProviderContext, now: number,
): ProviderView {
  const phase = !proxyEnabled ? 'disabled' : context.kind === 'refresh' && context.result?.versionOk !== true ? 'pending' : 'ready';
  const inputs = providerIds.map(id => ({ id, mode: decideMode(id, override), evidence: normalizeEvidence(id, context, now) }));
  const writer = context.kind === 'refresh' || context.kind === 'explicit';
  const adds = phase === 'ready' && writer ? inputs.flatMap(({ id, mode, evidence }) => {
    const added = decideAdd(id, committedBlocks.has(id), mode.mode, evidence);
    return added === null ? [] : [added];
  }) : [];
  const delivery = phase === 'ready' && writer && context.result?.versionOk === true
    ? decideDelivery(context.relay, adds) : { kind: 'none' } as const;
  /** D-PROVIDER-AUTHORITY: Only fresh sign-in and a capable relay permit new use. */
  let relayCapable = delivery.kind === 'propose';
  if (context.kind === 'reader') relayCapable = context.snapshot.kind === 'valid' && context.snapshot.value.relayCapable === true;
  if (context.kind === 'picker') relayCapable = pickerCapable(context);
  const authorized = new Set<RoutingProviderId>();
  const providers = Object.fromEntries(inputs.map(({ id, mode, evidence }): [RoutingProviderId, ProviderViewRow] => {
    const active = proxyEnabled && isActive(id, committedBlocks);
    const output = decideOutputs(mode.mode, active, evidence, relayCapable);
    if (output.usable) authorized.add(id);
    const relayOn = 'relayOn' in context && context.relayOn?.has(id) === true;
    return [id, { ...mode, ...output, active, evidence, ...(relayOn ? { relayOn } : {}) }];
  })) as Record<RoutingProviderId, ProviderViewRow>; // inputs contains every table id.
  return { phase, delivery, providers, authorized, usable: authorized };
}

export interface PickerProviderView extends ProviderView {
  readonly offered: ReadonlySet<RoutingProviderId>;
  readonly configured: ReadonlySet<RoutingProviderId>;
}

/** @D-PROVIDER-DECISION-ORDER Read the current provider view. Never write or run a check. */
export async function readProviderView(devflowDir: string, now = Date.now()): Promise<ProviderView & {
  readonly checkPending: boolean;
  readonly ruleRepairRejected?: true;
  readonly fallbackRuleWarning?: string;
  readonly configured: ReadonlySet<RoutingProviderId>;
  /** Recheck expiry on the same inputs after a listener or catalog wait. */
  readonly at: (time: number) => ProviderView;
  readonly forPicker: (time: number, relayCapable: boolean, result?: DoctorResult) => PickerProviderView;
}> {
  const proxyEnabled = await isProxyEnabled(devflowDir);
  const flags = await readRoutingProviders(devflowDir);
  const { enabled: configured, turnedOff } = flags;
  const snapshot = readProviderState(devflowDir, now);
  const saved = readOverride(devflowDir);
  const override = withBlockOff(saved, turnedOff);
  // D-PROVIDER-OFF-KEY: With the proxy disabled, or with no config, the off is only saved for later.
  const relayOn = proxyEnabled && readRoutingBase(devflowDir).kind !== 'absent' ? savedOffWithoutKey(saved, flags) : undefined;
  const at = (time: number) => buildProviderView(proxyEnabled, override, configured, { kind: 'reader', snapshot, relayOn }, time);
  const forPicker = (time: number, relayCapable: boolean, result?: DoctorResult): PickerProviderView => {
    const context = { kind: 'picker', snapshot, relayCapable, result, relayOn } as const;
    const view = buildProviderView(proxyEnabled, override, configured, context, time);
    const offered = new Set(view.authorized);
    /** D-PROVIDER-AUTHORITY: Eligible adds give picker choices, not promotion or delivery authority. */
    if (proxyEnabled && pickerCapable(context)) {
      for (const id of providerIds) {
        const { mode, evidence } = view.providers[id];
        if (decideAdd(id, configured.has(id), mode, evidence) !== null) offered.add(id);
      }
    }
    return { ...view, configured, offered };
  };
  const state = snapshot.kind === 'valid' ? snapshot.value : undefined;
  const pending = state?.checkStatus === 'pending' ? state : undefined;
  const warning = proxyEnabled ? fallbackRuleWarning(snapshot) : undefined;
  return { ...at(now), at, forPicker, configured, checkPending: pending !== undefined,
    ...(pending?.ruleRepairRejected ? { ruleRepairRejected: true } : {}),
    ...(warning === undefined ? {} : { fallbackRuleWarning: warning }) };
}

export interface AgentFallbackChoice {
  readonly model: string | undefined;
  readonly provider?: unknown;
  readonly shippedDefault: string;
}

/** @D-FALLBACK-OWNER Use proposed blocks for relay keys and committed blocks for agent effects. */
export function buildAuthFallbacks(
  proposedBlocks: ReadonlySet<RoutingProviderId>, choices: readonly AgentFallbackChoice[], catalog: ExternalModelCatalog, override: OverrideRead,
  relayVersion?: string | null,
): FallbackMap {
  const selected = new Map<string, FallbackValue>();
  for (const choice of choices) {
    const { model, shippedDefault } = choice;
    if (model === undefined || !isDormantExternalModel(model, false) || !isValidAgentModelName(model)) continue;
    const pair = providerOfEntry(catalog, choice, relayVersion);
    if (!('provider' in pair) || pair.provider === null || !isActive(pair.provider, proposedBlocks)) continue;
    const provider = pair.provider;
    if (!ROUTING_PROVIDERS[provider].authFallback) continue;
    const { mode } = decideMode(provider, override);
    if (mode !== 'auto' && mode !== 'on') continue;
    const target = FALLBACK_RANK.find(alias => alias === shippedDefault);
    if (target === undefined) continue;
    const prior = selected.get(model);
    if (prior === undefined || FALLBACK_RANK.indexOf(target) < FALLBACK_RANK.indexOf(prior.claudeModel)) {
      selected.set(model, { claudeModel: target });
    }
  }
  return Object.fromEntries(selected);
}

export type NoticeKind = 'turned-on' | 'written-back' | 'fell-back';
export type NoticeItem = Readonly<{ kind: NoticeKind; provider: RoutingProviderId; agents: number }>;
type AgentCounts = Readonly<Partial<Record<RoutingProviderId, number>>>;
export interface NoticeEffects {
  readonly committedAdds: ReadonlySet<OptInProviderId>;
  readonly authorized: ReadonlySet<RoutingProviderId>;
  readonly writtenBack: AgentCounts;
  readonly onDefault: AgentCounts;
  readonly turnedOff: ReadonlySet<RoutingProviderId>;
}
const MAX_NOTICE_BYTES = 1024;

function agentCount(count: number | undefined): number {
  return count !== undefined && Number.isSafeInteger(count) ? Math.max(0, Math.min(count, MAX_NOTICE_AGENTS)) : 0;
}

/** A quiet provider changes with no notice of any kind. A provider that Devflow never offers has none either. */
function announces(id: RoutingProviderId): boolean {
  const { activation, quiet } = ROUTING_PROVIDERS[id];
  return activation !== 'never' && !quiet;
}

/** @D-NOTICE-TEMPLATES Report only committed effects and explicit off defaults. */
export function buildNoticeItems(effects: NoticeEffects): readonly NoticeItem[] {
  const items: NoticeItem[] = [];
  for (const provider of providerIds) {
    if (!announces(provider)) continue;
    if (isOptInProviderId(provider) && effects.committedAdds.has(provider) && effects.authorized.has(provider)) items.push({ kind: 'turned-on', provider, agents: 0 });
    const writtenBack = agentCount(effects.writtenBack[provider]);
    if (writtenBack > 0) items.push({ kind: 'written-back', provider, agents: writtenBack });
    const onDefault = agentCount(effects.onDefault[provider]);
    if (onDefault > 0 && effects.turnedOff.has(provider)) {
      items.push({ kind: 'fell-back', provider, agents: onDefault });
    }
  }
  return items.slice(0, MAX_NOTICE_ITEMS);
}

/** @D-NOTICE-TEMPLATES Format only table values and bounded counts. */
export function renderNotice(items: readonly NoticeItem[]): string {
  const lines: string[] = [];
  let bytes = 0;
  for (const { kind, provider, agents } of items.slice(0, MAX_NOTICE_ITEMS)) {
    if (!isRoutingProviderId(provider) || !announces(provider) || agentCount(agents) !== agents) continue;
    const { label } = ROUTING_PROVIDERS[provider];
    const stop = `To turn it off, run devflow proxy --provider ${provider} --off.`;
    let line: string;
    switch (kind) {
      case 'turned-on': line = `${label} is on. ${stop}`; break;
      case 'written-back': line = `${label}: The saved model is active for ${agents} ${agents === 1 ? 'agent' : 'agents'}. ${stop}`; break;
      case 'fell-back': line = `${label}: ${agents} ${agents === 1 ? 'agent uses its' : 'agents use their'} default model. ${label} is turned off.`; break;
      default: { const unrecognized: never = kind; void unrecognized; continue; }
    }
    bytes += Buffer.byteLength(line) + (lines.length > 0 ? 1 : 0);
    if (bytes > MAX_NOTICE_BYTES) break;
    lines.push(line);
  }
  return lines.join('\n');
}
