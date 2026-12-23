import type { ProviderCatalogProbeModelV1 } from '@happier-dev/protocol';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { indexManagedProviderFamilyModelFacts } from '@/providers/registry/sourceFacts';
import type { ProviderManagedCatalogSource } from './catalog';

/** Model-list membership is observed; missing model facts belong to the declared upstream family. */
export function projectManagedProviderModelFacts(
  source: ProviderManagedCatalogSource,
  models: readonly ProviderCatalogProbeModelV1[],
): readonly ProviderCatalogProbeModelV1[] {
  const facts = indexManagedProviderFamilyModelFacts(source.implementationIdentity, source.managedRuntime);
  return models.map(model => {
    if (!model.connectedAccountPurposes?.length) return model;
    const declared = facts.read(model.id, new Set(model.connectedAccountPurposes.map(qualifiedPurposeKey)));
    if (!declared) return model;
    const options = new Map<string, NonNullable<ProviderCatalogProbeModelV1['modelOptions']>[number]>(declared.modelOptions?.map(option => [option.id, option]));
    for (const option of model.modelOptions ?? []) options.set(option.id, option);
    return {
      ...model,
      ...(model.contextWindowTokens === undefined && declared.contextWindowTokens !== undefined
        ? { contextWindowTokens: declared.contextWindowTokens } : {}),
      ...(declared.capabilities ? { capabilities: { ...declared.capabilities, ...model.capabilities } } : {}),
      ...(options.size ? { modelOptions: [...options.values()] } : {}),
    };
  });
}
