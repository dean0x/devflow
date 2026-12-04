/**
 * D-ROUTING-PROVIDERS: This closed table owns provider policy and user labels.
 * It mirrors the runtime provider ids, except Anthropic passthrough. Together
 * stays in the table for parity but is never admitted.
 */
export const ROUTING_PROVIDERS = {
  codex: { label: 'Codex', activation: 'always', catalog: 'rows', qualifier: null, paid: 'subscription', signIn: 'codex login' },
  kimi: { label: 'Kimi', activation: 'block', catalog: 'rows', qualifier: null, paid: 'subscription', signIn: 'kimi login' },
  gemini: { label: 'Gemini', activation: 'block', catalog: 'rows', qualifier: null, paid: 'subscription', signIn: 'agy' },
  cursor: { label: 'Cursor', activation: 'block', catalog: 'pool', qualifier: 'cursor:', paid: 'pool', signIn: 'agent login' },
  together: { label: 'Together', activation: 'never', catalog: 'none', qualifier: null, paid: 'unclassified', signIn: null },
} as const;

export type RoutingProviderId = keyof typeof ROUTING_PROVIDERS;

export function isRoutingProviderId(id: string): id is RoutingProviderId {
  return Object.hasOwn(ROUTING_PROVIDERS, id);
}

/** A provider that is on only when the routing config has its block. */
type OptInProviderId = {
  [K in RoutingProviderId]: (typeof ROUTING_PROVIDERS)[K]['activation'] extends 'block' ? K : never;
}[RoutingProviderId];

function isOptInProviderId(id: RoutingProviderId): id is OptInProviderId {
  return ROUTING_PROVIDERS[id].activation === 'block';
}

/** The relay reads the routing config only at start, so a changed config needs a restart. */
export const RELAY_RESTART_STEP = 'Run devflow proxy --disable, then devflow proxy --enable.';

/**
 * D-PROVIDER-SETUP-HINT: The picker footer and `proxy --status` print these
 * lines, so the two cannot drift. They name each opt-in provider that is off,
 * in table order, and the steps that turn one on. Text only: devflow writes no
 * provider block. Empty when every opt-in provider is on.
 */
export function providerSetupLines(enabled: ReadonlySet<RoutingProviderId>): readonly string[] {
  const off = Object.keys(ROUTING_PROVIDERS)
    .filter(isRoutingProviderId)
    .filter(isOptInProviderId)
    .filter(id => !enabled.has(id));
  if (off.length === 0) return [];

  const labels = off.map(id => ROUTING_PROVIDERS[id].label);
  const signIns = off.map(id => `${ROUTING_PROVIDERS[id].signIn} (${ROUTING_PROVIDERS[id].label})`);
  const blocks = off.map(id => `"${id}": {}`);
  return [
    `Providers off: ${labels.join(', ')}. To turn one on:`,
    `1. Sign in: ${signIns.join(', ')}.`,
    '2. Edit ~/.devflow/proxy-routing.json (create it if missing; keep valid JSON).',
    `   Under "providers", add its block: ${blocks.join(', ')}`,
    `3. ${RELAY_RESTART_STEP}`,
  ];
}

export const CURSOR_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

type QualifiedModel = { provider: RoutingProviderId; id: string };
type QualifiedModelError =
  | { kind: 'unqualified' }
  | { kind: 'unknown-provider' }
  | { kind: 'invalid-id' }
  | { kind: 'bare-only'; provider: RoutingProviderId; id: string };

type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

/**
 * D-QUALIFIED-MODEL: Split a model name here only. The exact table id must
 * allow a qualifier. The Cursor id grammar keeps the whole name a plain YAML
 * scalar. A bare-only error carries a scalar-safe id for the CLI hint.
 */
export function parseQualifiedModel(name: string): Result<QualifiedModel, QualifiedModelError> {
  const separator = name.indexOf(':');
  if (separator === -1) return { ok: false, error: { kind: 'unqualified' } };

  const provider = name.slice(0, separator);
  if (!isRoutingProviderId(provider)) return { ok: false, error: { kind: 'unknown-provider' } };
  const row = ROUTING_PROVIDERS[provider];
  if (row.activation === 'never') return { ok: false, error: { kind: 'unknown-provider' } };

  const id = name.slice(separator + 1);
  if (!CURSOR_MODEL_ID_RE.test(id)) return { ok: false, error: { kind: 'invalid-id' } };
  if (row.qualifier === null) return { ok: false, error: { kind: 'bare-only', provider, id } };
  return { ok: true, value: { provider, id } };
}

/**
 * D-MODEL-STRING-PROVIDER: The model string carries the provider. Bare names
 * keep their existing policy. A qualified name counts as paid unless its
 * provider policy and, for Cursor, the known pool prove otherwise.
 */
export function isPaidModelName(model: string, pool: readonly string[] | null): boolean {
  const parsed = parseQualifiedModel(model);
  if (!parsed.ok) return parsed.error.kind !== 'unqualified';

  const { provider, id } = parsed.value;
  const { paid } = ROUTING_PROVIDERS[provider];
  if (paid === 'subscription') return false;
  return paid !== 'pool' || pool?.includes(id) !== true;
}
