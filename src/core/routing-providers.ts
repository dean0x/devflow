import { isDormantExternalModel } from './external-models.js';
import { INSTALLED_LABEL } from './provider-sign-in.js';
import { compareRelayVersions, PINNED_RELAY_VERSION } from './relay-facts.js';

/**
 * D-ROUTING-PROVIDERS: This closed table owns provider policy and user labels.
 * Gemini and Cursor are retired: Devflow does not offer either. Keep Gemini for its
 * label, saved data and the HUD quota. Keep Cursor, because saved files can name it,
 * and an unknown ID makes a whole file invalid. Keep Together for
 * parity with the relay. Devflow does not offer it. The fallback
 * column follows the relay's credential policy, except for Together's metered opt-in.
 * `authFallback` marks a provider whose model can be the source of a sign-in
 * fallback. The relay refuses the whole config for any other source.
 * `evidence` names what proves that the user can use a provider: a `sign-in`
 * report, the `program` alone, or both. Without that proof Devflow does not offer
 * the provider. A `quiet` provider gets no notice, and shows no line until the
 * user has it or names it.
 * `access` picks the words for what the user holds: a sign-in or an API key.
 * `signIn` is the command that signs in. A provider with no command has its
 * whole instruction in `step`.
 * `offKey` says what `enabled: false` in a provider block means to Devflow.
 * `write`: the relay keeps the provider on with no block, so off writes the key.
 * `read`: off removes the block, and a block with the key counts as off.
 * `none`: Devflow does not look at the key.
 */
export const ROUTING_PROVIDERS = {
  codex: { label: 'Codex', activation: 'always', catalog: 'rows', qualifier: 'codex:', signIn: 'codex login', access: 'sign-in', step: null, fallback: true, authFallback: true, billing: 'subscription', evidence: 'sign-in', quiet: false, offKey: 'none' },
  kimi: { label: 'Kimi', activation: 'block', catalog: 'rows', qualifier: 'kimi:', signIn: 'kimi login', access: 'sign-in', step: null, fallback: true, authFallback: true, billing: 'subscription', evidence: 'sign-in', quiet: false, offKey: 'none' },
  gemini: { label: 'Gemini', activation: 'never', catalog: 'rows', qualifier: 'gemini:', signIn: null, access: 'sign-in', step: null, fallback: false, authFallback: false, billing: 'subscription', evidence: 'sign-in', quiet: false, offKey: 'none' },
  cursor: { label: 'Cursor', activation: 'never', catalog: 'rows', qualifier: 'cursor:', signIn: null, access: 'sign-in', step: null, fallback: false, authFallback: false, billing: 'subscription', evidence: 'sign-in', quiet: true, offKey: 'none' },
  grok: { label: 'Grok', activation: 'block', catalog: 'rows', qualifier: 'grok:', signIn: null, access: 'sign-in', step: 'Start `grok` and sign in, then open a new session.', fallback: false, authFallback: false, billing: 'subscription', evidence: 'program', quiet: true, offKey: 'write' },
  agy: { label: 'Antigravity', activation: 'block', catalog: 'rows', qualifier: 'agy:', signIn: null, access: 'sign-in', step: 'Sign in to the Antigravity CLI, then open a new session.', fallback: false, authFallback: false, billing: 'subscription', evidence: 'program', quiet: true, offKey: 'write' },
  devin: { label: 'Devin', activation: 'block', catalog: 'rows', qualifier: 'devin:', signIn: 'devin auth login', access: 'sign-in', step: null, fallback: false, authFallback: false, claudeFamilies: 'qualified', billing: 'subscription', evidence: 'program-and-sign-in', quiet: true, offKey: 'write' },
  zai: { label: 'GLM', activation: 'block', catalog: 'rows', qualifier: 'zai:', signIn: null, access: 'key', step: 'Add a GLM API key to the macOS Keychain.', fallback: false, authFallback: false, billing: 'subscription', evidence: 'sign-in', quiet: true, offKey: 'read' },
  together: { label: 'Together', activation: 'never', catalog: 'none', qualifier: null, signIn: null, access: 'sign-in', step: null, fallback: false, authFallback: false, evidence: 'sign-in', quiet: false, offKey: 'none' },
} as const;

/** The words of each kind of access. An API key has no sign-in, so no line of its provider names one. */
export const ACCESS_WORDS = {
  'sign-in': { noun: 'sign-in', held: 'signed in', missing: 'signed out', check: 'confirms sign-in' },
  key: { noun: 'key', held: 'key found', missing: 'no key', check: 'finds the key' },
} as const;

export const CLAUDE_PROVIDER_LABEL = 'Claude';

export type RoutingProviderId = keyof typeof ROUTING_PROVIDERS;

export type LimitProviderId = Extract<RoutingProviderId, 'gemini' | 'kimi'>;
export type LimitWindowKind = 'five_hour' | 'week' | 'month';
export type LimitPool = 'gemini' | 'claude_gpt' | 'main' | 'code' | 'other';

export const MAX_LIMIT_ROWS = 8;
export const MAX_LIMIT_WINDOWS = 8;

interface LimitProviderSpec {
  readonly kinds: readonly LimitWindowKind[];
  /** List the primary pool first, then the other pools in tie-break order. */
  readonly pools: readonly LimitPool[];
}

/** Closed sets for each provider. List window kinds from shortest to longest. */
export const LIMIT_PROVIDER_SPECS: Readonly<Record<LimitProviderId, LimitProviderSpec>> = {
  gemini: { kinds: ['five_hour', 'week'], pools: ['gemini', 'claude_gpt', 'other'] },
  kimi: { kinds: ['five_hour', 'week', 'month'], pools: ['main', 'code', 'other'] },
};

/** Read, cache, and show quota rows in table order. */
export const LIMIT_PROVIDER_ORDER: readonly string[] = Object.keys(LIMIT_PROVIDER_SPECS);

export function limitPoolIndex(spec: LimitProviderSpec, pool: unknown): number {
  return spec.pools.findIndex(entry => entry === pool);
}

export function isRoutingProviderId(id: string): id is RoutingProviderId {
  return Object.hasOwn(ROUTING_PROVIDERS, id);
}

/** A provider that is on only when the routing config has its block. */
export type OptInProviderId = {
  [K in RoutingProviderId]: (typeof ROUTING_PROVIDERS)[K]['activation'] extends 'block' ? K : never;
}[RoutingProviderId];

export function isOptInProviderId(id: RoutingProviderId): id is OptInProviderId {
  return ROUTING_PROVIDERS[id].activation === 'block';
}

/** @D-FALLBACK-RANK Use only these shipped defaults as fallback targets. */
export const FALLBACK_RANK = ['opus', 'sonnet', 'haiku'] as const;
export const OLD_NOT_ENABLED_HINTS = [
  'Run `devflow proxy --provider {id} --on`.',
  'Devflow enables this provider after a check confirms sign-in.',
  'Devflow adds a provider only if it supports it and a check confirms sign-in.',
] as const;
export const HINT_NOT_ENABLED = 'Devflow adds a provider only if it supports it and a check passes.';
export const OLD_RELAY_NOTICE = 'Restart external model routing: devflow proxy --disable, then devflow proxy --enable.';
/** The text that opens every message about a failed relay swap. The renderer wraps after the reason. */
export const RELAY_FAILED_PREFIX = 'The relay update failed: ';
export const RELAY_HOLD_PREFIX = 'External agents held: ';

const RELAY_RESTART_COMMANDS = OLD_RELAY_NOTICE.slice(OLD_RELAY_NOTICE.indexOf(': ') + 2);

type RelayHoldText = Readonly<{ parts: readonly string[]; full: string; compact: string }>;

/** Show only checked relay data. Use one command pair on each surface. */
export function buildRelayHoldText({ count, running, commands }: Readonly<{
  count: unknown;
  running: unknown;
  commands: boolean;
}>): RelayHoldText | null {
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 999) return null;

  const held = count === 999 ? '999 or more' : String(count);
  const order = compareRelayVersions(running, PINNED_RELAY_VERSION);
  const showVersion = typeof running === 'string' && order !== null && order < 0;
  const live = showVersion ? running : 'older relay';
  const versions = `${live}; need ${PINNED_RELAY_VERSION} or newer`;
  const countLine = `${RELAY_HOLD_PREFIX}${held} (${showVersion ? 'relay ' : ''}${versions}).`;
  const summary = `${held} held: ${versions}.`;
  if (!commands) return { parts: [countLine], full: summary, compact: summary };

  return {
    parts: [
      countLine,
      'This step affects all Claude Code sessions on this computer.',
      'Replies in progress stop.',
      'New requests fail until the second command succeeds.',
      'If devflow did not start the relay, stop it first.',
      OLD_RELAY_NOTICE,
    ],
    full: `${summary} All sessions: ${RELAY_RESTART_COMMANDS}`,
    compact: `${held} held: see devflow agents.`,
  };
}

export type ProviderMode = 'off' | 'on' | 'auto' | 'unknown' | 'never';
type SetupRow = Readonly<{
  mode: ProviderMode;
  evidence: { readonly kind: import('./provider-fallback.js').Evidence['kind'] };
  readonly relayOn?: RelayOn;
}>;
type SetupRows = Readonly<Partial<Record<RoutingProviderId, SetupRow>>>;

/** A quiet provider shows no line until it has a routing block, a saved mode or proof. A command that names it counts as the block. */
export function showsProviderLine(id: RoutingProviderId, configured: boolean, row?: SetupRow): boolean {
  return !ROUTING_PROVIDERS[id].quiet || configured || row?.mode === 'on' || row?.mode === 'off' || row?.evidence.kind === 'ok';
}

/**
 * Why a relay keeps a saved off on. `true`: the config does not hold the off, and the off command writes it again.
 * A live check that finds more gives its own advice.
 */
export type RelayOn = true | Readonly<{ advice: string }>;

export function stillOnInRelayLine(id: RoutingProviderId, relayOn: RelayOn = true): string {
  const advice = relayOn === true ? `To turn it off, run devflow proxy --provider ${id} --off again.` : relayOn.advice;
  return `${ROUTING_PROVIDERS[id].label} is saved as off, but it is still on in the relay. ${advice}`;
}

/** @D-PROVIDER-SETUP-HINT Use the first applicable line for a provider. `named` says that the command names the provider. */
export function providerSetupLine(id: RoutingProviderId, enabled: boolean, row?: SetupRow, named = false): string | null {
  const { label, activation, signIn, step, evidence, access } = ROUTING_PROVIDERS[id];
  if (activation === 'never' || !showsProviderLine(id, enabled || named, row)) return null;
  if (row?.mode === 'off') {
    return row.relayOn ? stillOnInRelayLine(id, row.relayOn) : `${label} is turned off. To turn it on, run devflow proxy --provider ${id} --on.`;
  }
  const kind = row?.evidence.kind ?? (enabled ? 'ok' : 'unknown');
  // D-PROVIDER-PROOF: A program proves no sign-in, so a line of its provider claims none. Only a reported problem asks for one.
  const byProgram = evidence === 'program';
  if (kind === 'ok') {
    if (enabled || activation !== 'block') return null;
    return `${label}: ${byProgram ? `${INSTALLED_LABEL}. ` : ''}Devflow adds the routing block at the next check.`;
  }
  if (byProgram && kind !== 'problem') return `${label}: Devflow shows ${label} models after a check finds the program.`;
  const { noun, check } = ACCESS_WORDS[access];
  switch (kind) {
    case 'problem': return `${label}: ${signIn === null ? step ?? `${noun} required.` : `To sign in, run ${signIn}.`}`;
    case 'unknown': return `${label}: ${noun} status unknown. Devflow shows ${label} models after a check ${check}${signIn === null ? '' : `: ${signIn}`}.`;
    case 'norun':
    case 'nodata':
    case 'not_checked': return `${label}: ${noun} status unavailable.`;
  }
}

/** @D-PROVIDER-SETUP-HINT Keep the picker and status lines in table order. */
export function providerSetupLines(enabled: ReadonlySet<RoutingProviderId>, rows?: SetupRows): readonly string[] {
  return Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId).flatMap(id => {
    const line = providerSetupLine(id, enabled.has(id), rows?.[id]);
    return line === null ? [] : [line];
  });
}

export const QUALIFIED_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

type QualifiedModel = { provider: RoutingProviderId; id: string };
type QualifiedModelError =
  | { kind: 'unqualified' }
  | { kind: 'unknown-provider' }
  | { kind: 'invalid-id' };

type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

/**
 * D-QUALIFIED-MODEL: Split a model name here only. Accept the exact qualifier
 * even for saved models on an unavailable provider. This checks syntax, not
 * availability. The ID grammar keeps the name a plain YAML scalar.
 */
export function parseQualifiedModel(name: string): Result<QualifiedModel, QualifiedModelError> {
  const separator = name.indexOf(':');
  if (separator === -1) return { ok: false, error: { kind: 'unqualified' } };

  const provider = name.slice(0, separator);
  if (!isRoutingProviderId(provider)) return { ok: false, error: { kind: 'unknown-provider' } };
  const row = ROUTING_PROVIDERS[provider];
  if (row.qualifier !== name.slice(0, separator + 1)) {
    return { ok: false, error: { kind: 'unknown-provider' } };
  }

  const id = name.slice(separator + 1);
  if (!QUALIFIED_MODEL_ID_RE.test(id)) return { ok: false, error: { kind: 'invalid-id' } };
  return { ok: true, value: { provider, id } };
}

export interface ModelLineEntry {
  readonly model?: string;
  /** Stored input. Only the pair check can admit a provider. */
  readonly provider?: unknown;
}

/** The steps to a Grok choice. The command needs both the agent and the model. */
export const GROK_CHOICE_STEPS = 'To use Grok, install Grok Build, sign in with grok, then choose Grok in devflow agents, or run devflow agents --set <agent> --model grok:grok.';

/**
 * D-CURSOR-ROUTE-GONE: The relay has no route through the Cursor CLI. Saved files
 * and old commands still name it. A choice of that route never moves to Grok by
 * itself, because the request would go to another company.
 */
export const CURSOR_ROUTE_GONE = `External model routing no longer offers Cursor or Composer. ${GROK_CHOICE_STEPS}`;

/** The same answer for a fallback, where Grok is no replacement. */
export const CURSOR_FALLBACK_GONE = 'External model routing no longer offers Cursor or Composer. A fallback can use Codex or Kimi. Grok cannot be a fallback.';

/** Opens each message about a failed reset of the installed files. */
export const ROUTE_RESET_FAILED = 'Cannot reset the agent files that name the removed Cursor route.';

/** The bare names of the route. A saved choice from before the model and provider pair holds only the name. */
const CURSOR_BARE_NAMES: ReadonlySet<string> = new Set(['composer', 'grok']);

/** Says that a new choice asks for the removed route. A bare `grok` is a Grok name, so it passes. */
export function asksForCursorRoute(model: string | undefined, provider: unknown): boolean {
  return provider === 'cursor' || model?.startsWith('cursor:') === true || model === 'composer';
}

function isOldBareName({ model, provider }: ModelLineEntry): boolean {
  return provider === undefined && CURSOR_BARE_NAMES.has(model ?? '');
}

/** Says that a saved choice is of the removed route. */
export function isSavedCursorChoice(entry: ModelLineEntry): boolean {
  return asksForCursorRoute(entry.model, entry.provider) || isOldBareName(entry);
}

/**
 * Says that an installed model line names the removed route. The relay sees only the model name and reads
 * a bare `grok` as Grok, so only the provider line `grok` makes that name a choice of Grok.
 */
export function namesCursorRoute(installed: ModelLineEntry): boolean {
  return isSavedCursorChoice(installed) || (installed.model === 'grok' && installed.provider !== 'grok');
}

type ModelLinePair = { kind: 'claude' | 'legacy' | 'mismatch' }
  | { kind: 'agreed' | 'bare'; provider: RoutingProviderId };

/** D-MODEL-PROVIDER-PAIR: A qualifier proves ownership. A bare external pair needs catalog proof. */
export function checkModelLinePair(entry: ModelLineEntry): ModelLinePair {
  if (isOldBareName(entry)) return { kind: 'mismatch' };
  const { model, provider } = entry;
  const qualified = parseQualifiedModel(model ?? '');
  if (provider !== undefined &&
      (typeof provider !== 'string' || !isRoutingProviderId(provider) || ROUTING_PROVIDERS[provider].activation === 'never')) {
    return { kind: 'mismatch' };
  }
  if (qualified.ok) {
    return provider === undefined || provider === qualified.value.provider
      ? { kind: 'agreed', provider: qualified.value.provider } : { kind: 'mismatch' };
  }
  if (qualified.error.kind !== 'unqualified') return { kind: 'mismatch' };
  if (model === '' || !isDormantExternalModel(model, false)) {
    return { kind: provider === undefined ? 'claude' : 'mismatch' };
  }
  return provider === undefined ? { kind: 'legacy' } : { kind: 'bare', provider };
}
