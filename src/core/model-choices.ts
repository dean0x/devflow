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
}

const PROVIDER_ORDER = Object.keys(ROUTING_PROVIDERS).filter(isRoutingProviderId);

/** D-MODEL-CHOICES: Follow provider table order and preserve relay order within each provider. */
export function buildModelChoices(catalog: ExternalModelCatalog): readonly ModelChoice[] {
  if (!catalog.known) return [];
  const choices: ModelChoice[] = [];
  for (const provider of PROVIDER_ORDER) {
    for (const [name, row] of catalog.families.get(provider) ?? []) {
      choices.push({
        provider, name, modelLine: row.modelLine, kind: row.family === null ? 'model' : 'family',
        efforts: row.efforts, billing: row.billing, targetId: row.resolvedId,
      });
    }
  }
  return choices;
}
