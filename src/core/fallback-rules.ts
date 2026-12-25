import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isValidModelName } from './agent-frontmatter.js';
import { CLAUDE_MODEL_ALIASES } from './external-models.js';
import { buildModelChoices, type ModelChoice } from './model-choices.js';
import { isClaudeCatalogId, providerOfEntry, type ClaudeFallbackCatalog, type ExternalModelCatalog } from './model-discovery.js';
import type { LiveRelayClass, ProviderViewRow } from './provider-fallback.js';
import {
  isOptInProviderId, isRoutingProviderId, parseQualifiedModel, providerSetupLine, ROUTING_PROVIDERS,
  type ProviderMode, type RoutingProviderId,
} from './routing-providers.js';

/** D-FALLBACK-OWNED-PREFIX: Devflow owns this prefix within the relay's ModelRedirectKeySchema. */
export const FALLBACK_SOURCE_PREFIX = 'devflow-';
/** Relay src/config.ts: MAX_MODEL_REDIRECTS. */
export const MAX_ROUTING_RULES = 16;
/** Relay src/config.ts: MAX_MODEL_FALLBACKS. */
export const MAX_FALLBACKS = 3;
/** Relay src/config.ts: MODEL_FALLBACK_TRIGGERS. */
export const FALLBACK_TRIGGERS = ['limit', 'overload', 'server_error'] as const;
/** Relay src/models.ts: ANTHROPIC_NAME_RE. */
export const RESERVED_SOURCE_RE = /^(?:inherit|sonnet|opus|haiku|claude-)|^(?:fable|best)(?:$|\[)/i;
/** Relay src/config.ts: ModelRedirectKeySchema. */
export const FALLBACK_SOURCE_RE = /^[a-z0-9][a-z0-9._[\]-]{0,127}$/;

const MAX_NAME_LENGTH = 64; // The agent model name limit also applies to generated sources.
const HASH_LENGTH = 8;
const MODEL_SEGMENT_LENGTH = MAX_NAME_LENGTH - FALLBACK_SOURCE_PREFIX.length - 1 - HASH_LENGTH;
const CLAUDE_PREFIX = 'claude-';
const MAX_LIST_LENGTH = MAX_FALLBACKS * 137; // Up to 128 ID chars, seven prefix chars, and a comma and space.
const CLAUDE_ALIASES: ReadonlySet<string> = new Set(CLAUDE_MODEL_ALIASES);
const CAPABLE_LABELS = Object.values(ROUTING_PROVIDERS).filter(row => row.fallback).map(row => row.label).join(', ');

type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const err = (error: string): Result<never> => ({ ok: false, error });

type JsonRecord = Readonly<Record<string, unknown>>;
function isRecord(value: unknown): value is JsonRecord {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function sortedEntries<T>(rows: ReadonlyMap<string, T>): [string, T][] {
  return [...rows].sort(([a], [b]) => {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  });
}

function isOwnedSource(source: string): boolean {
  return source.startsWith(FALLBACK_SOURCE_PREFIX);
}

function isNamedSource(source: string): boolean {
  return isOwnedSource(source) && FALLBACK_SOURCE_RE.test(source) && isValidModelName(source) && !RESERVED_SOURCE_RE.test(source);
}

/** D-FALLBACK-CAPABILITY: Read capability and labels only from the provider table. */
function capabilityError(provider: RoutingProviderId): string | undefined {
  const row = ROUTING_PROVIDERS[provider];
  if (row.activation === 'never') return `${row.label} is not available.`;
  if (!row.fallback) return `The Devflow proxy cannot use ${row.label} as a fallback. Available providers: ${CAPABLE_LABELS}.`;
  return undefined;
}

/** D-FALLBACK-RULES: Accept one to three distinct bare or routed names in the given order. */
function checkFallbackNames(names: readonly unknown[]): Result<readonly string[]> {
  if (names.length < 1 || names.length > MAX_FALLBACKS) return err(`Set 1 to ${MAX_FALLBACKS} fallback models.`);
  const checked = new Set<string>();
  for (const name of names) {
    if (typeof name !== 'string') return err('Use bare or routed model names for fallbacks.');
    if (!isValidModelName(name)) {
      const qualified = parseQualifiedModel(name);
      if (!qualified.ok) return err('Use bare or routed model names for fallbacks.');
      const reason = capabilityError(qualified.value.provider);
      if (reason !== undefined) return err(reason);
    }
    if (checked.has(name)) return err('Use each fallback model only once.');
    checked.add(name);
  }
  return ok([...checked]);
}

export function parseStoredFallbacks(raw: unknown): Result<readonly string[]> {
  return Array.isArray(raw) ? checkFallbackNames(raw) : err('Use a list of fallback models.');
}

export function parseFallbackList(raw: string): Result<readonly string[]> {
  if (raw.length > MAX_LIST_LENGTH) return err('The fallback list is too long.');
  return checkFallbackNames(raw.split(',').map(name => name.trim()));
}

export type FallbackTrigger = (typeof FALLBACK_TRIGGERS)[number];

/** D-FALLBACK-RULES: A trigger set must include limit. Use table order for its rule body. */
function checkTriggers(values: readonly unknown[]): Result<readonly FallbackTrigger[]> {
  if (values.length > FALLBACK_TRIGGERS.length) return err('Set at most three fallback triggers.');
  const triggers = FALLBACK_TRIGGERS.filter(trigger => values.includes(trigger));
  if (triggers.length !== values.length || !triggers.includes('limit')) {
    return err('Set limit and, if necessary, overload or server_error. Do not repeat a trigger.');
  }
  return ok(triggers);
}

export function parseStoredTriggers(raw: unknown): Result<readonly FallbackTrigger[]> {
  return Array.isArray(raw) ? checkTriggers(raw) : err('Use a list of fallback triggers.');
}

export function parseTriggers(raw: string): Result<readonly FallbackTrigger[]> {
  if (raw.length > MAX_LIST_LENGTH) return err('The trigger list is too long.');
  return checkTriggers(raw.split(',').map(trigger => trigger.trim()));
}

type ResolvedTarget = Readonly<{ provider: RoutingProviderId; target: string }>;
type FallbackChoices = readonly ModelChoice[] | null;

function fallbackChoices(catalog: ExternalModelCatalog): FallbackChoices {
  return catalog.known ? buildModelChoices(catalog, 'routable') : null;
}

function resolveTargets(names: readonly string[], choices: FallbackChoices): Result<readonly ResolvedTarget[] | null> {
  const checked = checkFallbackNames(names);
  if (!checked.ok) return checked;
  if (choices === null) return ok(null);
  const seen = new Set<string>();
  const targets: ResolvedTarget[] = [];
  for (const name of checked.value) {
    const qualified = parseQualifiedModel(name);
    const row = qualified.ok
      ? choices.find(choice => choice.provider === qualified.value.provider
        && (choice.routedName === name || choice.name === qualified.value.id || choice.targetId === qualified.value.id))
      : choices.find(choice => choice.modelLine === name);
    if (row === undefined) return err(`Fallback model ${name} is not available.`);
    const reason = capabilityError(row.provider);
    if (reason !== undefined) return err(reason);
    const canonical = `${row.provider}:${row.targetId}`;
    if (seen.has(canonical)) return err('Use each fallback model only once, also when it has an alias.');
    seen.add(canonical);
    targets.push({ provider: row.provider, target: qualified.ok ? name : row.routedName });
  }
  return ok(targets);
}

export function fallbackTargetsAuthorized(names: readonly string[], choices: readonly ModelChoice[], authorized: ReadonlySet<RoutingProviderId>): boolean {
  const result = resolveTargets(names, choices);
  return result.ok && result.value !== null && result.value.every(({ provider }) => authorized.has(provider));
}

type TargetView = {
  readonly providers: Readonly<Partial<Record<RoutingProviderId, Pick<ProviderViewRow, 'active' | 'mode' | 'evidence'> & { readonly usable?: boolean }>>>;
};

export function validateFallbackTargets(names: readonly string[], catalog: ExternalModelCatalog, providerView?: TargetView): Result<{
  readonly targets: readonly string[] | null;
  readonly warnings: readonly string[];
}> {
  const result = resolveTargets(names, fallbackChoices(catalog));
  if (!result.ok) return result;
  if (result.value === null) return ok({ targets: null, warnings: ['Fallback catalog unavailable. Devflow will check the models later.'] });
  const warnings = new Set<string>();
  for (const { provider } of result.value) {
    const row = providerView === undefined ? undefined : own(providerView.providers, provider);
    if (row === undefined || row.usable) continue;
    const line = providerSetupLine(provider, row.active, row);
    if (line !== null) warnings.add(line);
  }
  return ok({ targets: result.value.map(({ target }) => target), warnings: [...warnings] });
}

export type { ClaudeFallbackCatalog } from './model-discovery.js';

/** D-FALLBACK-RULES: Resolve a Claude alias or exact catalog ID. Never resolve inherit. */
export function validateFallbackPrimary(model: string | undefined, claudeCatalog: ClaudeFallbackCatalog): Result<{
  readonly claudeModel: string | null;
  readonly warnings: readonly string[];
}> {
  if (model === undefined || (!CLAUDE_ALIASES.has(model) && !isClaudeCatalogId(model))) {
    return err('Set a Claude model as the primary model for a fallback.');
  }
  if (!claudeCatalog.known) return ok({ claudeModel: null, warnings: ['Claude catalog unavailable. Devflow will check the primary model later.'] });
  const id = CLAUDE_ALIASES.has(model) ? claudeCatalog.aliasToId.get(model) : model;
  if (!isClaudeCatalogId(id) || !claudeCatalog.ids.has(id)) return err(`Claude model ${model} is not available.`);
  return ok({ claudeModel: id, warnings: [] });
}

type RuleBody = Readonly<{
  primary: 'anthropic';
  claudeModel: string;
  fallbacks: readonly { readonly target: string }[];
  triggers?: readonly FallbackTrigger[];
}>;
export type RedirectRule = RuleBody & { readonly enabled?: boolean };

/** D-FALLBACK-RULES: Read only managed primary rules. Retirement keeps the Claude rewrite. */
function readOwnedRule(source: string, value: unknown): RedirectRule | undefined {
  if (!isNamedSource(source) || !isRecord(value)) return undefined;
  const { primary, claudeModel, fallbacks, triggers, enabled } = value;
  if (primary !== 'anthropic' || !isClaudeCatalogId(claudeModel) || !Array.isArray(fallbacks)
      || fallbacks.length < 1 || fallbacks.length > MAX_FALLBACKS
      || (enabled !== undefined && typeof enabled !== 'boolean')) return undefined;
  const targets: { target: string }[] = [];
  for (const entry of fallbacks as readonly unknown[]) {
    if (!isRecord(entry) || typeof entry.target !== 'string') return undefined;
    targets.push({ target: entry.target });
  }
  const body: RuleBody = { primary, claudeModel, fallbacks: targets };
  let rule: RedirectRule = body;
  if (triggers !== undefined) {
    if (!Array.isArray(triggers)) return undefined;
    const parsed = checkTriggers(triggers);
    if (!parsed.ok) return undefined;
    rule = { ...body, triggers: parsed.value };
  }
  return enabled === undefined ? rule : { ...rule, enabled };
}

export interface DeriveFallbackRulesInput {
  readonly agentNames: readonly string[];
  readonly mapping: Readonly<Record<string, Readonly<{ model?: string; provider?: unknown; fallback?: readonly string[]; triggers?: readonly FallbackTrigger[] }>>>;
  readonly shippedDefaults: Readonly<Record<string, Readonly<{ model: string }>>>;
  readonly externalCatalog: ExternalModelCatalog;
  readonly relayVersion?: string | null;
  readonly claudeCatalog: ClaudeFallbackCatalog;
  readonly proposedBlocks: ReadonlySet<RoutingProviderId>;
  readonly authorized: ReadonlySet<RoutingProviderId>;
  readonly installedAgentSources?: ReadonlyMap<string, string>;
  readonly providerModes: Readonly<Partial<Record<RoutingProviderId, ProviderMode>>>;
  readonly existingRedirects?: unknown;
  /** Sources still named in installed agent files, not just the new mapping. */
  readonly installedSources: ReadonlySet<string>;
  readonly providerAliases?: ReadonlySet<string>;
  readonly codexIngressAliases?: ReadonlySet<string>;
  readonly routes?: ReadonlySet<string>;
}

/** D-FALLBACK-CAPABILITY: A known eligible mode and an active proposed provider are both necessary. */
function targetIsEligible(input: DeriveFallbackRulesInput, provider: RoutingProviderId): boolean {
  return input.authorized.has(provider) && targetCanStay(input, provider);
}

function targetCanStay(input: DeriveFallbackRulesInput, provider: RoutingProviderId): boolean {
  const mode = own(input.providerModes, provider);
  const { activation } = ROUTING_PROVIDERS[provider];
  return (mode === 'on' || mode === 'auto') && (activation === 'always' || input.proposedBlocks.has(provider));
}

const CATALOGS_UNAVAILABLE = 'Fallback requires both model catalogs.';

type FallbackEntry = DeriveFallbackRulesInput['mapping'][string];
type FallbackInput = readonly [string | undefined, readonly string[], readonly FallbackTrigger[] | undefined];

/** D-FALLBACK-SAVE: Compare the effective primary and the exact ordered rule inputs, not effort. */
export function fallbackRuleInput(entry: FallbackEntry | undefined, shippedModel: string | undefined,
  catalog: ClaudeFallbackCatalog, externalCatalog: ExternalModelCatalog = { known: false }, relayVersion?: string | null): FallbackInput | undefined {
  if (entry?.fallback === undefined) return undefined;
  const pair = providerOfEntry(externalCatalog, entry, relayVersion);
  if (pair.kind === 'mismatch' || pair.kind === 'unproven') return undefined;
  const model = entry.model === 'default' ? shippedModel : (entry.model ?? shippedModel);
  const primary = catalog.known && model !== undefined ? catalog.aliasToId.get(model) ?? model : model;
  return [primary, entry.fallback, entry.triggers];
}

function resolveRule(claudeCatalog: ClaudeFallbackCatalog, choices: FallbackChoices,
  [model, names, triggers]: FallbackInput): Result<{ body: RuleBody; targets: readonly ResolvedTarget[] } | null> {
  const primary = validateFallbackPrimary(model, claudeCatalog);
  if (!primary.ok) return primary;
  const targets = resolveTargets(names, choices);
  if (!targets.ok) return targets;
  if (primary.value.claudeModel === null || targets.value === null) return ok(null);
  const body: RuleBody = { primary: 'anthropic', claudeModel: primary.value.claudeModel, fallbacks: targets.value.map(({ target }) => ({ target })) };
  if (triggers === undefined) return ok({ body, targets: targets.value });
  const checked = checkTriggers(triggers);
  return checked.ok ? ok({ body: { ...body, triggers: checked.value }, targets: targets.value }) : checked;
}

/** D-FALLBACK-RULES: Use a fixed field order for the body and keep the full hash suffix. */
function nameRule(body: RuleBody, canonical: string): string {
  const model = body.claudeModel.slice(CLAUDE_PREFIX.length).toLowerCase().slice(0, MODEL_SEGMENT_LENGTH);
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, HASH_LENGTH);
  return `${FALLBACK_SOURCE_PREFIX}${model}-${hash}`;
}

function hasRouteCollision(input: DeriveFallbackRulesInput, source: string): boolean {
  const { externalCatalog, claudeCatalog, providerAliases, codexIngressAliases, routes } = input;
  return providerAliases?.has(source) === true || codexIngressAliases?.has(source) === true || routes?.has(source) === true
    || (externalCatalog.known && externalCatalog.bareLines.has(source))
    || (claudeCatalog.known && (claudeCatalog.ids.has(source) || claudeCatalog.aliasToId.has(source)));
}

/** D-FALLBACK-LIVE-GATE: Compare the complete body. Only the enable flag can differ. */
function matchesStoredBody(value: unknown, body: RuleBody): value is RuleBody & { readonly enabled?: boolean } {
  if (!isRecord(value)) return false;
  const { enabled, ...fields }: Record<string, unknown> = value;
  if (fields.triggers !== undefined) {
    if (!Array.isArray(fields.triggers)) return false;
    const triggers = checkTriggers(fields.triggers);
    if (!triggers.ok) return false;
    fields.triggers = triggers.value;
  }
  return (enabled === undefined || typeof enabled === 'boolean') && isDeepStrictEqual(fields, body);
}

/** D-FALLBACK-USER-RULES: Keep the stored field and trigger order when a managed rule retires. */
function retireRule(stored: unknown, rule: RedirectRule): RedirectRule {
  const { enabled: _enabled, ...body } = rule;
  return { ...(matchesStoredBody(stored, body) ? stored : body), enabled: false };
}

function indexExistingRules(existing: JsonRecord | undefined) {
  const userRuleKeys: string[] = [];
  const history = new Map<string, RedirectRule>();
  for (const [source, value] of Object.entries(existing ?? {})) {
    if (!isOwnedSource(source)) userRuleKeys.push(source);
    else {
      const rule = readOwnedRule(source, value);
      if (rule !== undefined) history.set(source, rule);
    }
  }

  return { history, userRuleKeys };
}

function collectProposals(input: DeriveFallbackRulesInput, existing: JsonRecord | undefined) {
  const choices = fallbackChoices(input.externalCatalog);
  const dropped = new Map<string, string>();
  const proposals = new Map<string, { rule: RedirectRule; canonical: string; agents: string[] }>();
  const affectedTargets = new Set<RoutingProviderId>();
  const retainedAgentSources = new Map<string, string>();
  for (const agent of [...new Set(input.agentNames)].sort()) {
    const ruleInput = fallbackRuleInput(own(input.mapping, agent), own(input.shippedDefaults, agent)?.model, input.claudeCatalog, input.externalCatalog, input.relayVersion);
    if (ruleInput === undefined) continue;
    if (existing === undefined && input.existingRedirects !== undefined) {
      dropped.set(agent, 'Routing rules are not an object.');
      continue;
    }
    const resolved = resolveRule(input.claudeCatalog, choices, ruleInput);
    if (!resolved.ok || resolved.value === null) {
      dropped.set(agent, resolved.ok ? CATALOGS_UNAVAILABLE : resolved.error);
      continue;
    }
    const { body, targets } = resolved.value;
    for (const { provider } of targets) affectedTargets.add(provider);
    const canonical = JSON.stringify(body);
    const source = nameRule(body, canonical);
    const prior = proposals.get(source);
    const stored = existing?.[source];
    if (!isNamedSource(source) || hasRouteCollision(input, source)
        || (prior !== undefined && prior.canonical !== canonical)
        || (existing !== undefined && Object.hasOwn(existing, source) && !matchesStoredBody(stored, body))) {
      dropped.set(agent, 'The fallback source collides with another route.');
      continue;
    }
    const inactive = targets.find(({ provider }) => !targetIsEligible(input, provider));
    if (inactive !== undefined) {
      // D-PROVIDER-AUTHORITY: Keep the same enabled rule. Admit no new agent use.
      if (matchesStoredBody(stored, body) && stored.enabled !== false && targets.every(({ provider }) => targetCanStay(input, provider))) {
        if (prior === undefined) proposals.set(source, { rule: stored, canonical, agents: [] });
        if (input.installedAgentSources?.get(agent) === source) {
          retainedAgentSources.set(agent, source);
          continue;
        }
      }
      dropped.set(agent, `${ROUTING_PROVIDERS[inactive.provider].label} is not active for fallback.`);
      continue;
    }
    if (prior === undefined) proposals.set(source, { rule: body, canonical, agents: [agent] });
    else prior.agents.push(agent);
  }

  return { proposals, dropped, affectedTargets, retainedAgentSources };
}

/** D-FALLBACK-USER-RULES: Count own user keys in file order. Return only Devflow's next rules. */
export function deriveFallbackRules(input: DeriveFallbackRulesInput): {
  readonly rules: Readonly<Record<string, RedirectRule>>;
  readonly agentSources: ReadonlyMap<string, string>;
  readonly dropped: ReadonlyMap<string, string>;
  readonly affectedTargets: ReadonlySet<RoutingProviderId>;
  readonly retainedAgentSources: ReadonlyMap<string, string>;
  readonly userRuleKeys: readonly string[];
  readonly mainSessionUserRules: readonly string[];
} {
  const existing = isRecord(input.existingRedirects) ? input.existingRedirects : undefined;
  const { history, userRuleKeys } = indexExistingRules(existing);
  const { proposals, dropped, affectedTargets, retainedAgentSources } = collectProposals(input, existing);
  /** D-FALLBACK-RULES: Retire stale rules. Reuse an unreferenced retired slot only under cap pressure. */
  const next = new Map<string, RedirectRule>();
  const reclaimable: string[] = [];
  for (const [source, rule] of sortedEntries(history)) {
    next.set(source, retireRule(existing?.[source], rule));
    if (rule.enabled === false && !proposals.has(source) && !input.installedSources.has(source)) reclaimable.push(source);
  }
  const agentSources = new Map<string, string>();
  let reclaimIndex = 0;
  for (const [source, { rule, agents }] of proposals) {
    const added = next.has(source) ? 0 : 1;
    const excess = userRuleKeys.length + next.size + added - MAX_ROUTING_RULES;
    if (excess > reclaimable.length - reclaimIndex) {
      for (const agent of agents) dropped.set(agent, `The routing file allows at most ${MAX_ROUTING_RULES} rules.`);
      continue;
    }
    const limit = reclaimIndex + excess;
    for (; reclaimIndex < limit; reclaimIndex += 1) {
      const key = reclaimable[reclaimIndex];
      if (key !== undefined) next.delete(key);
    }
    next.set(source, rule);
    for (const agent of agents) agentSources.set(agent, source);
  }

  return {
    rules: Object.fromEntries(sortedEntries(next)),
    agentSources: new Map(sortedEntries(agentSources)),
    dropped: new Map(sortedEntries(dropped)),
    affectedTargets, retainedAgentSources,
    userRuleKeys,
    mainSessionUserRules: userRuleKeys.filter(key => RESERVED_SOURCE_RE.test(key)),
  };
}

/** D-FALLBACK-CAPACITY: Reserve space even for saved rules that await a catalog or provider. */
export function countFallbackRuleSlots(input: Pick<DeriveFallbackRulesInput,
  'agentNames' | 'mapping' | 'shippedDefaults' | 'externalCatalog' | 'claudeCatalog' | 'existingRedirects' | 'installedSources' | 'relayVersion'>): number {
  const { history, userRuleKeys } = indexExistingRules(isRecord(input.existingRedirects) ? input.existingRedirects : undefined);
  const desired = new Set<string>();
  const choices = fallbackChoices(input.externalCatalog);
  for (const agent of input.agentNames) {
    const choice = fallbackRuleInput(own(input.mapping, agent), own(input.shippedDefaults, agent)?.model, input.claudeCatalog, input.externalCatalog, input.relayVersion);
    if (choice === undefined) continue;
    const resolved = resolveRule(input.claudeCatalog, choices, choice);
    if (!resolved.ok) continue;
    const body = resolved.value?.body;
    desired.add(body === undefined ? JSON.stringify(choice) : nameRule(body, JSON.stringify(body)));
  }
  // An enabled source takes a slot even when the next pass will retire it.
  const kept = [...history].filter(([source, rule]) => !desired.has(source)
    && (rule.enabled !== false || input.installedSources.has(source)));
  return userRuleKeys.length + desired.size + kept.length;
}

export type FallbackRuleState = { kind: 'saved' | 'configured' | 'retired' | 'proxy off' }
  | { kind: 'dropped'; reason: string };

/** D-FALLBACK-LIST: Report file state, not listener state. A cold catalog cannot disprove a save. */
export function describeFallbackRules(input: DeriveFallbackRulesInput): ReadonlyMap<string, FallbackRuleState> {
  const { dropped } = deriveFallbackRules(input);
  const committed = isRecord(input.existingRedirects) ? input.existingRedirects : undefined;
  const states = new Map<string, FallbackRuleState>();
  const choices = fallbackChoices(input.externalCatalog);
  for (const agent of input.agentNames) {
    const choice = fallbackRuleInput(own(input.mapping, agent), own(input.shippedDefaults, agent)?.model, input.claudeCatalog, input.externalCatalog, input.relayVersion);
    if (choice === undefined) continue;
    const resolved = resolveRule(input.claudeCatalog, choices, choice);
    if (committed !== undefined && resolved.ok && resolved.value !== null) {
      const { body } = resolved.value;
      const stored = own(committed, nameRule(body, JSON.stringify(body)));
      if (matchesStoredBody(stored, body)) {
        states.set(agent, { kind: stored.enabled === false ? 'retired' : 'configured' });
        continue;
      }
    }
    const reason = dropped.get(agent);
    states.set(agent, reason === undefined || reason === CATALOGS_UNAVAILABLE ? { kind: 'saved' } : { kind: 'dropped', reason });
  }
  return states;
}

/** D-ROUTING-REDIRECTS-CARRY: Keep a Claude rewrite for every managed rule with a valid shape. */
export function retireOwnedRedirects(redirects: JsonRecord, catalog?: ClaudeFallbackCatalog): Readonly<Record<string, RedirectRule>> {
  const retired = new Map<string, RedirectRule>();
  for (const [source, value] of Object.entries(redirects)) {
    const rule = readOwnedRule(source, value);
    if (rule !== undefined && (!catalog?.known || catalog.ids.has(rule.claudeModel))) retired.set(source, retireRule(value, rule));
  }
  return Object.fromEntries(sortedEntries(retired));
}

/** D-HOT-FENCE-REDIRECTS: Admit only managed rule bodies. The candidate doctor checks resolution. */
export function isOwnedRedirectRule(source: string, value: unknown): value is RedirectRule {
  const rule = readOwnedRule(source, value);
  if (rule === undefined || !isRecord(value) || (value.enabled !== undefined && value.enabled !== false)) return false;
  const { enabled: _enabled, ...body } = rule;
  return matchesStoredBody(value, body);
}

/** D-FALLBACK-USER-RULES: Retire only owned rules. Keep all user entries in place. */
export function removeRulesForProvider(redirects: JsonRecord, providerId: RoutingProviderId): JsonRecord {
  return Object.fromEntries(Object.entries(redirects).map(([source, value]) => {
    const rule = readOwnedRule(source, value);
    if (rule === undefined || rule.enabled === false || !rule.fallbacks.some(({ target }) => target.startsWith(`${providerId}:`))) {
      return [source, value];
    }
    return [source, retireRule(value, rule)];
  }));
}

/** D-FALLBACK-USER-RULES: Escape any invalid name before it reaches the terminal. */
export function displayRuleSource(source: string): string {
  if (FALLBACK_SOURCE_RE.exec(source)?.[0] === source) return source;
  return JSON.stringify(source.slice(0, 128)).replace(/[^\x20-\x7e]/g, char =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** D-FALLBACK-USER-RULES: Targets of disabled user rules do not need a provider block. */
export function userRuleTargets(rule: unknown): readonly string[] {
  if (!isRecord(rule) || rule.enabled === false) return [];
  const fallbacks: readonly unknown[] = Array.isArray(rule.fallbacks) ? rule.fallbacks : [];
  return [rule.target, ...fallbacks.map(entry => isRecord(entry) ? entry.target : undefined)]
    .filter((target): target is string => typeof target === 'string');
}

function routingTargetProvider(target: string): RoutingProviderId | null {
  const separator = target.indexOf(':');
  if (separator < 1 || separator === target.length - 1) return null;
  const id = target.slice(0, separator);
  return isRoutingProviderId(id) ? id : null;
}

function targetsAuthorized(targets: readonly string[], authorized: ReadonlySet<RoutingProviderId>): boolean {
  return targets.length > 0 && targets.every(target => {
    const provider = routingTargetProvider(target);
    return provider !== null && authorized.has(provider);
  });
}

/** D-PROVIDER-AUTHORITY: A sign-in can expire while the relay loads a committed rule. */
export function authorizedNamedSources(sources: ReadonlyMap<string, string>, rules: JsonRecord, authorized: ReadonlySet<RoutingProviderId>): ReadonlyMap<string, string> {
  return new Map([...sources].filter(([, source]) => {
    const rule = readOwnedRule(source, own(rules, source));
    return rule !== undefined && rule.enabled !== false && targetsAuthorized(rule.fallbacks.map(row => row.target), authorized);
  }));
}

/** D-FALLBACK-STATUS: Name file errors that do not need a check by the relay. */
function userRuleProblem(source: string, rule: unknown, configured: ReadonlySet<RoutingProviderId>): string | undefined {
  const reserved = RESERVED_SOURCE_RE.test(source);
  if (!isRecord(rule)) return 'must be an object';
  if (Object.hasOwn(rule, 'target') && !reserved) return 'needs a main-session name';
  if (rule.primary === 'anthropic' && !reserved && !isClaudeCatalogId(rule.claudeModel)) return 'needs a Claude model ID';
  for (const target of userRuleTargets(rule)) {
    const id = routingTargetProvider(target);
    if (id === null) return 'needs a provider-qualified target';
    const { activation, qualifier, label } = ROUTING_PROVIDERS[id];
    if (activation === 'never' && qualifier !== null) return `targets ${label}, which is not available`;
    if (isOptInProviderId(id) && !configured.has(id)) return `needs the ${label} routing block`;
  }
  return undefined;
}

/** D-FALLBACK-STATUS: Use counts from the file and live state only from a verified health body. */
export function describeRoutingRules(
  redirects: unknown, configured: ReadonlySet<RoutingProviderId>, health: unknown, authorized?: ReadonlySet<RoutingProviderId>,
): {
  readonly managed: number;
  readonly user: number;
  readonly hasRules: boolean;
  readonly mainSession: readonly string[];
  readonly warnings: readonly string[];
  readonly state: 'live' | 'awaiting reload' | 'not confirmed';
} {
  let managed = 0;
  let user = 0;
  let invalidManaged = false;
  const mainSession: string[] = [];
  const warnings: string[] = [];
  const expected = new Map<string, string>();
  const countable = (targets: readonly string[]) => authorized === undefined || targetsAuthorized(targets, authorized);
  if (redirects !== undefined && !isRecord(redirects)) warnings.push('Routing rules must be an object.');
  const entries = Object.entries(isRecord(redirects) ? redirects : {});
  for (const [source, value] of entries) {
    if (isOwnedSource(source)) {
      const rule = readOwnedRule(source, value);
      if (rule === undefined) invalidManaged = true;
      else if (rule.enabled !== false) expected.set(source, rule.claudeModel);
      if (authorized === undefined || (rule !== undefined && rule.enabled !== false && countable(rule.fallbacks.map(({ target }) => target)))) {
        managed++;
      }
    } else {
      if (FALLBACK_SOURCE_RE.exec(source)?.[0] !== source) {
        if (authorized === undefined) user++;
        warnings.push(`Your routing rule ${displayRuleSource(source)} has an invalid name.`);
        continue;
      }
      const problem = userRuleProblem(source, value, configured);
      if (problem !== undefined) warnings.push(`Your routing rule ${source} ${problem}.`);
      if (authorized === undefined || (problem === undefined && countable(userRuleTargets(value)))) {
        user++;
        if (RESERVED_SOURCE_RE.test(source)) mainSession.push(source);
      }
    }
  }
  const live = managed === 0 || invalidManaged ? undefined : readLiveRedirectSources(health, true);
  let state: 'live' | 'awaiting reload' | 'not confirmed' = 'not confirmed';
  if (live !== undefined) state = isDeepStrictEqual(live, expected) ? 'live' : 'awaiting reload';
  return { managed, user, hasRules: entries.length > 0, mainSession, warnings, state };
}

/** D-FALLBACK-LIVE-GATE: A missing summary means no rules. Reject malformed summaries. */
function readLiveRedirectSources(body: unknown, strict = false): ReadonlyMap<string, string> | undefined {
  if (!isRecord(body)) return undefined;
  const entries = own(body, 'modelRedirects');
  const live = new Map<string, string>();
  if (entries === undefined) return live;
  if (!Array.isArray(entries) || entries.length > MAX_ROUTING_RULES) return undefined;
  const seen = new Set<string>();
  for (const entry of entries as readonly unknown[]) {
    if (!isRecord(entry) || typeof entry.source !== 'string') {
      if (strict) return undefined;
      continue;
    }
    if (!isOwnedSource(entry.source)) continue;
    if (!isNamedSource(entry.source)) {
      if (strict) return undefined;
      continue;
    }
    if (seen.has(entry.source)) return undefined;
    seen.add(entry.source);
    if (entry.kind === 'primary' && typeof entry.enabled === 'boolean' && isClaudeCatalogId(entry.claudeModel)) {
      if (entry.enabled) live.set(entry.source, entry.claudeModel);
    } else if (strict) return undefined;
  }
  return live;
}

/** D-FALLBACK-LIVE-GATE: Only enabled primary rows can promote an agent. */
export function parseLiveRedirectSources(body: unknown): ReadonlyMap<string, string> {
  return readLiveRedirectSources(body) ?? new Map();
}

/** D-FALLBACK-LIVE-GATE: Use the name only when the verified relay and the committed file agree. */
export function gateNamedSources(input: {
  readonly agentSources: ReadonlyMap<string, string>;
  readonly committedRules: JsonRecord;
  readonly relayClass: LiveRelayClass;
  readonly live: ReadonlyMap<string, string>;
}): ReadonlyMap<string, string> {
  const named = new Map<string, string>();
  if (input.relayClass !== 'capable') return named;
  for (const [agent, source] of input.agentSources) {
    const stored = own(input.committedRules, source);
    const rule = readOwnedRule(source, stored);
    if (rule === undefined || rule.enabled === false || input.live.get(source) !== rule.claudeModel) continue;
    if (matchesStoredBody(stored, rule) && nameRule(rule, JSON.stringify(rule)) === source) named.set(agent, source);
  }
  return named;
}
