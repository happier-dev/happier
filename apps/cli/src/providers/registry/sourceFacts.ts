import { ProviderEndpointTemplateV1Schema } from '@happier-dev/protocol/providers/contributions';
import { providerCatalogProbeRequiresExternalEndpointV1, resolveProviderCatalogProbePathV1 } from '@happier-dev/protocol/providers/catalog/descriptorV1';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { PluginContributionIdentityV1, ProviderConnectedAccountPurposeDeclarationV1, ResolvedProviderManagedRuntimeDeclarationV1 } from '@happier-dev/protocol';

import type { ResolvedProviderConnectionRecord } from './types';

export type ResolvedProviderSourceFacts = Readonly<{
  endpointTemplates: readonly ReturnType<typeof ProviderEndpointTemplateV1Schema.parse>[];
  credential:
    | NonNullable<Extract<ResolvedProviderConnectionRecord['source'], { kind: 'contribution' }>['definition']['credential']>
    | NonNullable<Extract<ResolvedProviderConnectionRecord['source'], { kind: 'custom' }>['template']['credential']>
    | undefined;
  catalog: Extract<ResolvedProviderConnectionRecord['source'], { kind: 'contribution' }>['definition']['catalog']
    | Extract<ResolvedProviderConnectionRecord['source'], { kind: 'custom' }>['template']['catalog'];
  compatibilityOverrides: Extract<ResolvedProviderConnectionRecord['source'], { kind: 'contribution' }>['definition']['compatibilityOverrides'];
  contributionKey: string | null;
}>;

/** Resolve the management destination shared by catalog presentation and load admission. */
export function resolveProviderModelLoadTarget(record: ResolvedProviderConnectionRecord) {
  const source = record.source;
  if (record.deployment.kind !== 'external' || source.kind !== 'contribution'
    || source.definition.kind !== 'local' || !source.definition.modelLoad) return null;

  const { credential, modelLoad: descriptor } = source.definition;
  const endpoint = record.endpoints.find(candidate => candidate.endpointTemplateId === descriptor.endpointTemplateId);
  if (!endpoint) return { status: 'endpoint_unavailable' as const };

  const transports = credential?.transports.filter(transport =>
    transport.protocols.includes(endpoint.protocol) && transport.uses.includes('management')) ?? [];
  if (credential && transports.length !== 1) return { status: 'credential_transport_unavailable' as const };

  return { status: 'available' as const, descriptor, endpoint, credential, selectedTransport: transports[0] ?? null };
}

export function projectProviderModelLoadCapability(record: ResolvedProviderConnectionRecord, enabled: boolean) {
  const target = resolveProviderModelLoadTarget(record);
  if (target?.status !== 'available') {
    return { action: 'descriptor_absent' as const, preflightPolicy: null, canUnload: false };
  }
  return {
    action: enabled ? 'available' as const : 'feature_disabled' as const,
    preflightPolicy: target.descriptor.preflightPolicy,
    canUnload: enabled && target.descriptor.unloadPath !== undefined,
  };
}

/** An overlapping model takes its facts from the first eligible declared family. */
export function indexManagedProviderFamilyModelFacts(
  implementationIdentity: PluginContributionIdentityV1,
  managedRuntime: ResolvedProviderManagedRuntimeDeclarationV1,
  boundPurposes?: ReadonlySet<string>,
) {
  const models = new Map<string, { purposeKey: string; descriptor: NonNullable<ProviderConnectedAccountPurposeDeclarationV1['staticModels']>[number] }[]>();
  for (const family of managedRuntime.connectedAccounts) {
    const purposeKey = qualifiedPurposeKey({ consumer: implementationIdentity, purpose: family.purpose });
    if (boundPurposes && !boundPurposes.has(purposeKey)) continue;
    for (const descriptor of family.staticModels ?? []) {
      const entry = { purposeKey, descriptor };
      const declarations = models.get(descriptor.id);
      if (declarations) declarations.push(entry);
      else models.set(descriptor.id, [entry]);
    }
  }
  const read = (modelId: string, purposes: ReadonlySet<string>) =>
    models.get(modelId)?.find(entry => purposes.has(entry.purposeKey))?.descriptor;
  return { read, modelIds: models.keys() };
}

type ProviderSourceFactsInput = Pick<ResolvedProviderConnectionRecord, 'source' | 'deployment'> & Readonly<{
  endpoints: readonly Pick<ResolvedProviderConnectionRecord['endpoints'][number], 'endpointTemplateId' | 'normalizedUrl' | 'publicHeaders'>[];
}>;

/** Bound family declarations supply cold model facts until the Gateway observes membership. */
export function resolveProviderSourceCatalog(record: ProviderSourceFactsInput): ResolvedProviderSourceFacts['catalog'] {
  const catalog = record.source.kind === 'contribution' ? record.source.definition.catalog : record.source.template.catalog;
  if (record.deployment.kind !== 'managedLocal') {
    if (!('probes' in catalog) || !catalog.probes.some(providerCatalogProbeRequiresExternalEndpointV1)) return catalog;
    const probes = catalog.probes.flatMap(probe => {
      if (!providerCatalogProbeRequiresExternalEndpointV1(probe)) return [probe];
      const endpoint = record.endpoints.find(endpoint => endpoint.endpointTemplateId === probe.endpointTemplateId);
      if (!endpoint) return [];
      const path = resolveProviderCatalogProbePathV1(probe, endpoint.normalizedUrl, endpoint.publicHeaders);
      return path === null ? [] : [{ ...probe, path, pathBase: undefined, pathWhenPublicHeader: undefined }];
    });
    return { ...catalog, probes };
  }
  const purposes = new Set(record.deployment.purposeBindingIntents.bindings.map(binding => qualifiedPurposeKey(binding.purpose)));
  const facts = indexManagedProviderFamilyModelFacts(record.deployment.implementationIdentity, record.deployment.managedRuntime, purposes);
  const familyModels: NonNullable<ReturnType<typeof facts.read>>[] = [];
  for (const modelId of facts.modelIds) {
    const descriptor = facts.read(modelId, purposes);
    if (descriptor) familyModels.push(descriptor);
  }
  if (familyModels.length === 0) return catalog;
  const staticModels = [...new Map([
    ...familyModels, ...('staticModels' in catalog ? catalog.staticModels : []),
  ].map(model => [model.id, model])).values()];
  return 'probes' in catalog
    ? { ...catalog, source: 'static+probe', staticModels,
        membershipPolicy: catalog.source === 'probe' ? 'probe-authoritative' : catalog.membershipPolicy }
    : { ...catalog, source: 'static', staticModels };
}

/** One normalized, non-secret source-fact projection shared by spawn and catalog compatibility. */
export function resolveProviderSourceFacts(record: ProviderSourceFactsInput): ResolvedProviderSourceFacts {
  const source = record.source;
  const rawEndpoints = source.kind === 'contribution'
    ? source.definition.endpointTemplates
    : source.template.endpointTemplates;
  const credential = source.kind === 'contribution'
    ? source.definition.credential
    : source.template.credential;
  if (record.deployment.kind === 'managedLocal') {
    return {
      endpointTemplates: rawEndpoints.map((template) =>
        ProviderEndpointTemplateV1Schema.parse(template)),
      credential: credential && source.kind === 'contribution'
        && source.definition.managedRuntime?.credentialRequired === true
        ? { ...credential, required: true }
        : credential,
      catalog: resolveProviderSourceCatalog(record),
      compatibilityOverrides: source.kind === 'contribution'
        ? source.definition.compatibilityOverrides
        : undefined,
      contributionKey: source.kind === 'contribution' ? source.contributionKey : null,
    };
  }
  const endpointTemplates = rawEndpoints.flatMap((template) => {
    const endpoint = record.endpoints.find((candidate) => candidate.endpointTemplateId === template.id);
    if (!endpoint) return [];
    return [ProviderEndpointTemplateV1Schema.parse({
      ...template,
      baseUrl: endpoint.normalizedUrl,
      requiresEndpointOverride: undefined,
      localUrlCandidates: undefined,
      publicHeaders: endpoint.publicHeaders,
    })];
  });
  return {
    endpointTemplates,
    credential,
    catalog: resolveProviderSourceCatalog(record),
    compatibilityOverrides: source.kind === 'contribution' ? source.definition.compatibilityOverrides : undefined,
    contributionKey: source.kind === 'contribution' ? source.contributionKey : null,
  };
}
