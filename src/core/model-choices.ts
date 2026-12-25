import type { EffortLevel } from './agent-frontmatter.js';
import type { ExternalModelCatalog, ModelBilling } from './model-discovery.js';
import { isRoutingProviderId, ROUTING_PROVIDERS, type RoutingProviderId } from './routing-providers.js';

export interface ModelChoice {
  readonly provider: RoutingProviderId;
  readonly name: string;
  readonly modelLine: string;
  readonly kind: 'family' | 'model';
  readonly efforts: readonly EffortLevel[];
  readonly billing: ModelBilling;
  readonly targetId: string;
  readonly routedName: string;
}

/** Provider table order. The picker shows providers and their choices in this order. */
export const PROVIDER_ORDER: readonly RoutingProviderId[] = Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId);

/** D-MODEL-CHOICES: Follow provider table order and preserve relay order within each provider. */
export function buildModelChoices(catalog: ExternalModelCatalog, scope: 'picker' | 'routable' = 'picker'): readonly ModelChoice[] {
  if (!catalog.known) return [];
  const byProvider = new Map<RoutingProviderId, ModelChoice[]>();
  for (const row of catalog.rows) {
    if (ROUTING_PROVIDERS[row.provider].activation === 'never' || !row.routable || row.retired || (scope === 'picker' && !row.picker)) continue;
    const choices = byProvider.get(row.provider) ?? [];
    choices.push({
      provider: row.provider, name: row.family ?? row.resolvedId, modelLine: row.modelLine,
      kind: row.family === null ? 'model' : 'family', efforts: row.efforts, billing: row.billing,
      targetId: row.resolvedId, routedName: row.routedName,
    });
    byProvider.set(row.provider, choices);
  }
  return PROVIDER_ORDER.flatMap(provider => byProvider.get(provider) ?? []);
}
