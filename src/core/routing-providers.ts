/**
 * D-ROUTING-PROVIDERS: This closed table owns provider policy and user labels.
 * It mirrors the runtime provider ids, except Anthropic passthrough. Together
 * stays in the table for parity but is never admitted.
 */
export const ROUTING_PROVIDERS = {
  codex: { label: 'Codex', activation: 'always', catalog: 'rows', qualifier: null, paid: 'subscription' },
  kimi: { label: 'Kimi', activation: 'block', catalog: 'rows', qualifier: null, paid: 'subscription' },
  gemini: { label: 'Gemini', activation: 'block', catalog: 'rows', qualifier: null, paid: 'subscription' },
  cursor: { label: 'Cursor', activation: 'block', catalog: 'pool', qualifier: 'cursor:', paid: 'pool' },
  together: { label: 'Together', activation: 'never', catalog: 'none', qualifier: null, paid: 'unclassified' },
} as const;

export type RoutingProviderId = keyof typeof ROUTING_PROVIDERS;

export function isRoutingProviderId(id: string): id is RoutingProviderId {
  return Object.hasOwn(ROUTING_PROVIDERS, id);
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
