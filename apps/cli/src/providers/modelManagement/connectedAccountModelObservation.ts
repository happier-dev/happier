import { randomUUID } from 'node:crypto';
import { AgentModelsProbeObservationSchema } from '@happier-dev/protocol/capabilities';
import { getConnectedAccountModelObservationConfidence } from '@happier-dev/protocol/rpc/providers';
import { AgentModelOptionSchema, ProviderModelDescriptorV1Schema } from '@happier-dev/protocol/models/descriptor';
import type { QualifiedConnectedAccountPurposeV1, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { qualifiedConnectedAccountPreferenceServiceKey } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import type { QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-key';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

import type { CapabilitiesInvokeRequest } from '@/capabilities/types';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { resolveAgentCatalogObservationSource, type AgentProviderCatalogObservationResult, type AgentProviderCatalogObservationService } from '@/providers/probe/agentCatalogObservation';
import type { ProviderContributionRegistryView } from '@/providers/registry';
import type { ResolveContributedProviderCatalogParsers } from '@/providers/probe/runtimeServices';
import type { CatalogObservationSource } from './connectedAccountCatalog';
import type { ProviderSourceModelCatalog } from './sourceCatalog';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { ManagedProviderSourceModelCatalog } from '@/plugins/runtime/invocation/services/managedServicesAdapter';

export type ObserveConnectedAccountModels = (input: Readonly<{
  account: QualifiedConnectedAccountRef;
  machineId: string;
  source: CatalogObservationSource;
  exactAccount?: boolean;
  currentOnly: boolean;
  acquireIfMissing?: boolean;
  refresh: boolean;
  signal: AbortSignal;
}>) => Promise<AgentProviderCatalogObservationResult | null>;

export type ObserveConnectedAccountSourceModels = AgentProviderCatalogObservationService['observe'];

export type InvokeConnectedAccountNativeModels = (
  request: CapabilitiesInvokeRequest, signal: AbortSignal,
) => Promise<unknown>;

/** The service declares its exact source. HTTP sources use the shared Provider
 * observation owner; native sources retain the existing Machine capability. */
export function createConnectedAccountModelObserver(input: Readonly<{
  registry: ProviderContributionRegistryView;
  invoke?: InvokeConnectedAccountNativeModels;
  observe?: ObserveConnectedAccountSourceModels;
  resolveContributedCatalogParsers?: ResolveContributedProviderCatalogParsers;
}>): ObserveConnectedAccountModels {
  return async ({ account, machineId, source, exactAccount, currentOnly, acquireIfMissing, refresh, signal }) => {
    const declared = source.family.catalogObservation;
    if (!declared) return null;
    if ('provider' in declared) {
      if (!input.observe) return null;
      const provider = input.registry.providersByContributionKey.get(buildQualifiedPluginContributionKey(declared.provider))?.definition;
      if (!provider) return null;
      const catalogSource = resolveAgentCatalogObservationSource(provider);
      if (!catalogSource) return null;
      const { probe } = catalogSource;
      const endpoint = provider.endpointTemplates.find(endpoint => endpoint.id === probe.endpointTemplateId);
      if (typeof endpoint?.baseUrl !== 'string') return null;
      const origin = new URL(endpoint.baseUrl).origin;
      const use = source.requestAuthUses.find(use => use.purpose === source.family.purpose
        && use.materialization.kind === 'httpHeaders' && use.materialization.origin === origin);
      if (!use) return null;
      const purpose = { consumer: source.provider.identity, purpose: source.family.purpose };
      const observation = await input.observe({ machineId, operationId: randomUUID(), consumer: source.provider.identity,
        purpose, binding: exactAccount
          ? { purpose, target: { kind: 'account', account } } : source.selection.binding,
        requestAuthUse: { purpose, materialization: use.materialization },
        provider, trigger: refresh ? 'manual_refresh' : 'picker_open', currentOnly, acquireIfMissing,
        ...(input.resolveContributedCatalogParsers ? {
          resolveContributedCatalogParsers: () => input.resolveContributedCatalogParsers!(declared.provider),
        } : {}),
        isCurrent: () => !signal.aborted, signal });
      // An HTTP source's static result is its fallback when account observation is absent.
      return observation.source === 'dynamic' ? observation : null;
    }
    if (!input.invoke) return null;
    const agentId = readAgentRoutingIdForContributionIdentity(
      indexAgentRoutingIdsByContributionIdentity([...(input.registry.agentDefinitionsById?.values() ?? [])]),
      declared.agent,
    );
    if (!agentId) return null;
    const serviceKey = qualifiedConnectedAccountPreferenceServiceKey(account.service);
    const response = await input.invoke({ id: `cli.${agentId}`, method: 'probeModels', params: {
      connectedServices: { v: 2, bindingsByServiceId: {
        [serviceKey]: { source: 'connected', profileId: account.accountId },
      } }, currentOnly, bypassCache: refresh && !currentOnly,
    } }, signal);
    signal.throwIfAborted();
    if (!response || typeof response !== 'object' || !('ok' in response) || response.ok !== true || !('result' in response)) return null;
    const parsed = AgentModelsProbeObservationSchema.safeParse(response.result);
    if (!parsed.success || !parsed.data.agentId || !areSameAgentRoutingIdentityV1(agentId, parsed.data.agentId)) return null;
    const observation = parsed.data;
    const confidence = getConnectedAccountModelObservationConfidence(observation.source);
    if (confidence !== 'probe' && confidence !== 'verified_static') return null;
    const ids = new Set<string>();
    const models = observation.availableModels.filter(model => model.id !== 'default'
      && (!declared.modelIdPrefix || model.id.startsWith(declared.modelIdPrefix))).map(model => {
      const { modelOptions, ...facts } = model;
      // Native probes also describe controls that the Provider catalog cannot represent.
      const options = modelOptions?.flatMap(option => {
        const parsed = AgentModelOptionSchema.safeParse(Object.fromEntries(
          Object.entries(option).filter(([key]) => Object.hasOwn(AgentModelOptionSchema.shape, key)),
        ));
        return parsed.success ? [parsed.data] : [];
      });
      const descriptor = ProviderModelDescriptorV1Schema.parse(Object.fromEntries(
        Object.entries({ ...facts,
          id: declared.modelIdPrefix ? model.id.slice(declared.modelIdPrefix.length) : model.id,
          ...(options?.length ? { modelOptions: options } : {}),
        }).filter(([key]) => Object.hasOwn(ProviderModelDescriptorV1Schema.shape, key)),
      ));
      if (ids.has(descriptor.id)) throw new TypeError('Duplicate observed source model id');
      ids.add(descriptor.id);
      return descriptor;
    });
    return { source: confidence === 'probe' ? 'dynamic' : 'static', models,
      stale: observation.refreshError === true || observation.spawnFailure !== undefined,
      ...(observation.observedAt === undefined ? {} : { observedAt: observation.observedAt }),
      ...(observation.refreshError === undefined ? {} : { refreshError: observation.refreshError }) };
  };
}

/** Exact-membership consumers take observations. Presentation can also use native candidates. */
export function projectConnectedAccountObservation(
  observation: AgentProviderCatalogObservationResult | null,
  includeNativeCandidates = false,
): Readonly<{ rows: readonly Pick<ProviderSourceModelCatalog['rows'][number], 'descriptor' | 'catalog'>[]; candidate: boolean; refreshFailure?: ProviderErrorV1 }> | null {
  if (!observation || (observation.source === 'static' && !includeNativeCandidates)) return null;
  const { stale, observedAt, staleAt } = observation;
  const catalog = { stale, ...(observedAt === undefined ? {} : { observedAt }),
    ...(staleAt === undefined ? {} : { staleAt }) };
  return { rows: observation.models.map(descriptor => ({ descriptor, catalog })), candidate: observation.source === 'static',
    ...(observation.refreshFailure ? { refreshFailure: observation.refreshFailure } : {}) };
}

export type ManagedConnectedAccountCatalogObservation = Readonly<{
  purpose: QualifiedConnectedAccountPurposeV1;
  sourceRevision?: string;
  catalogObserved?: boolean;
  rows: readonly Pick<ProviderSourceModelCatalog['rows'][number], 'descriptor' | 'sources' | 'confidence'>[];
}>;

/** Match only bound purposes whose declaration owns a dynamic model list. */
export function readManagedObservedCatalogPurposes(
  registry: ProviderContributionRegistryView,
  purposeBindings: QualifiedConnectedAccountPurposeBindingsV1,
) {
  return purposeBindings.bindings.flatMap(binding => {
    if (binding.target.kind !== 'account' && binding.target.kind !== 'group') return [];
    const provider = registry.providersByContributionKey.get(buildQualifiedPluginContributionKey(binding.purpose.consumer));
    const family = provider?.connectedAccountDeclarations?.connectedAccounts.find(
      declaration => declaration.purpose === binding.purpose.purpose && declaration.catalogObservation !== undefined,
    );
    const endpointTemplateId = family?.endpointTemplateIds?.[0];
    return provider && family && endpointTemplateId
      ? [{ provider, family, purpose: binding.purpose, target: binding.target, endpointTemplateId }]
      : [];
  });
}

/** Project admitted source rows into the managed SDK membership contract. */
export function projectManagedConnectedAccountModelCatalogs(
  observations: readonly ManagedConnectedAccountCatalogObservation[],
): ManagedProviderSourceModelCatalog[] {
  return observations.flatMap(({ purpose, sourceRevision, catalogObserved, rows }) =>
    sourceRevision && (catalogObserved ?? rows.length > 0) && rows.every(row =>
      isObservedConnectedAccountCatalogRow(row))
      ? [{ purpose, sourceRevision, models: rows.map(({ descriptor: { id, name } }) => ({ id, name })) }]
      : []);
}

export function isObservedConnectedAccountCatalogRow(row: ManagedConnectedAccountCatalogObservation['rows'][number]): boolean {
  return row.sources.probe && !row.sources.static && row.confidence === 'probe';
}
