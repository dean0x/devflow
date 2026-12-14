import { PINNED_RELAY_VERSION } from '../../src/core/doctor-json.js';
import { parseModelsJson } from '../../src/core/model-discovery.js';
import type { RoutingProviderId } from '../../src/core/routing-providers.js';

export function modelRow(provider: RoutingProviderId, name: string, overrides: {
  readonly [key: string]: unknown;
} = {}) {
  return {
    provider, family: name, bareName: name, routedName: `${provider}:${name}`, modelLine: name,
    resolvedId: name, efforts: [], contextWindow: null, billing: 'subscription',
    picker: true, routable: true, retired: false, ...overrides,
  };
}

export function modelPayload(rows: readonly unknown[]) {
  return { kind: 'models', schemaVersion: 4, client: 'claude-code', subswitchVersion: PINNED_RELAY_VERSION, families: rows };
}

export function modelCatalog(rows: readonly unknown[]) {
  const parsed = parseModelsJson(JSON.stringify(modelPayload(rows)));
  if (!parsed.ok) throw new Error(`Invalid catalog fixture: ${parsed.error}`);
  return { known: true, source: 'cache', ...parsed.value } as const;
}
