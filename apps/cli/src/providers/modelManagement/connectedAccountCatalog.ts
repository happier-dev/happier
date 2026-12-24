import { readConnectedServiceCredentialKindRefusal, type ConnectedServiceCredentialKindRecovery } from '@happier-dev/protocol/connect/connectedServiceCredentialKind';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { resolveProviderBindingCompatibilityFromSourceFactsV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import type { AgentProviderRequirementsV1, ProviderBrokerApplicationBindingV1, ProviderSettingsV1, TeamCredentialResourceCatalogEntryV1, ConnectedAccountPurposeDeclarationV1, ConnectedServiceBindingsV2, QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol';
import type { PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { DaemonProviderModelProjectionGroupV1, DaemonProviderModelProjectionRequestV1 } from '@happier-dev/protocol/rpc/providers';

import type { ConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { preserveConnectedAccountSourceHealthFailure } from '@/daemon/connectedServices/purposeBindings/sourceHealth';
import { projectApplicationEndpoint } from '@happier-dev/protocol/providers/catalog/brokerApplicationProjectionV1';
import type { ProviderContributionRegistryView } from '@/providers/registry';
import type { ResolvedProviderContribution } from '@/plugins/projection/registry/types';
import { isCpxBrokerApplication } from '@/providers/broker/teamCredentialBrokerSourceOwner';
import { resolveProviderConnectionBrokerDownstreamUrl } from '@/providers/broker/providerConnectionBrokerApplication';
import type { createPurposeTargetResolver } from '@happier-dev/cli-common/connectedAccounts';
import { resolveProviderBrokerLocalCredential } from '@/providers/broker/providerBrokerPrivateProtocol';
import { hasProviderExperimentalConfirmation, resolveProviderCompatibilityConfirmation } from '@/providers/catalog/compatibility';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot } from '@/daemon/connectedServices/requestAuth/firstPartyConnectedAccountRequestAuthAdapter';
import { getProviderExperimentalConfirmationCatalogSourceKeyV1 } from '@happier-dev/protocol/providers/settings/v1';
import { projectProviderModelSourceStateV1, type ProviderModelBindingSourceV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import { projectProviderModelReasoningForAgent } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { observedConnectedAccountDescriptors, type ObserveConnectedAccountModels } from './connectedAccountModelObservation';
import type { ProviderBrokerSourceApplicationBindingV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import type { ProviderSourceModelCatalog } from './sourceCatalog';
import type { ProviderRuntimeModelProjectionReader } from '@/providers/spawn/runtimeCatalog';
import { createProviderErrorV1, providerErrorFromRpcFailure, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { ProviderOperationAbandonedError } from '@/providers/operationLifetime';

export type ResolveManagedProviderPurposeBindingIntentSelection = ConnectedAccountPurposeBindingOwner['resolveBindingIntentSelection'];
export type ReadConnectedPoolBrokerSelection = ReturnType<typeof createPurposeTargetResolver>['readBrokerSelection'];
/** What the shared account active in one of the person's own pools offers these applications; null while an own account is active. */
export type ReadPoolTeamModels = (input: Readonly<{
  target: Extract<NonNullable<DaemonProviderModelProjectionRequestV1['connectedAccountTarget']>, { kind: 'group' }>;
  applications: readonly ProviderBrokerApplicationBindingV1[];
  signal?: AbortSignal;
}>) => Promise<TeamCredentialResourceCatalogEntryV1['providerModels'] | null>;

/** Project the effective Session choice through the shared purpose-binding writer. */
export function readProviderConnectedAccountSessionBindings(input: Readonly<{
  registry: ProviderContributionRegistryView;
  connectedServices: ConnectedServiceBindingsV2 | null;
  purpose?: QualifiedConnectedAccountPurposeV1;
}>) {
  const { connectedServices, purpose } = input;
  if (!connectedServices) return [];
  return [...input.registry.providersByContributionKey.values()].flatMap(provider => {
    const declarations = provider.connectedAccountDeclarations?.connectedAccounts;
    if (!declarations?.length) return [];
    const matching = purpose ? declarations.filter(declaration =>
      qualifiedPurposeKey({ consumer: provider.identity, purpose: declaration.purpose }) === qualifiedPurposeKey(purpose)) : declarations;
    if (!matching.length) return [];
    return projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot({
      consumer: provider.identity, declarations: matching, bindings: connectedServices,
    }).bindings.map(binding => ({ provider, binding }));
  });
}

/** One source reader for catalog projection and source-any readiness. No Agent
 * registration, personal Gateway, credential read or compatibility is involved. */
type ConnectedAccountCatalogDeclarationQuery = Readonly<{
  registry: ProviderContributionRegistryView;
  target: NonNullable<DaemonProviderModelProjectionRequestV1['connectedAccountTarget']>;
  protocols?: readonly string[];
  endpointTemplateId?: string;
  provider?: ResolvedProviderContribution;
  purpose?: string;
}>;

function readConnectedAccountCatalogDeclarations(input: ConnectedAccountCatalogDeclarationQuery) {
  const providers = input.provider ? [input.provider] : input.registry.providersByContributionKey.values();
  const service = input.target.kind === 'account' ? input.target.account.service : input.target.service;
  return [...providers].flatMap(provider => {
    const declarations = provider.connectedAccountDeclarations;
    if (!declarations) return [];
    return declarations.connectedAccounts.flatMap(family => {
      if ((input.purpose !== undefined && family.purpose !== input.purpose)
        || family.service.pluginId !== service.pluginId || family.service.localId !== service.localId) return [];
      const endpoints = provider.definition.endpointTemplates.filter(endpoint =>
        family.endpointTemplateIds?.includes(endpoint.id)
        && (!input.protocols || input.protocols.includes(endpoint.protocol))
        && (!input.endpointTemplateId || input.endpointTemplateId === endpoint.id));
      return endpoints.length === 0 ? [] : [{ provider, family, endpoints, requestAuthUses: declarations.requestAuthUses }];
    });
  });
}

export async function readConnectedAccountCatalogSources(input: ConnectedAccountCatalogDeclarationQuery & Readonly<{
  resolveSelection: ResolveManagedProviderPurposeBindingIntentSelection;
  signal?: AbortSignal;
}>) {
  const signal = input.signal ?? new AbortController().signal;
  const candidates = readConnectedAccountCatalogDeclarations(input);
  const resolved = await Promise.allSettled(candidates.map(async ({ provider, family, endpoints, requestAuthUses }) => {
    const selection = await input.resolveSelection({ purpose: { consumer: provider.identity, purpose: family.purpose },
      target: input.target, serviceRefs: [family.service], signal }).catch(preserveConnectedAccountSourceHealthFailure);
    if (!selection || signal.aborted) return null;
    const profile = selection.resolved.observation?.profiles.find(profile =>
      profile.ref.accountId === selection.resolved.account.accountId);
    return { selection, provider, family, endpoints, requestAuthUses,
      refusal: readConnectedServiceCredentialKindRefusal(profile?.kind, family.credentialKinds, 'provider') };
  }));
  const sources = [];
  let credentialKindRecovery: ConnectedServiceCredentialKindRecovery | undefined;
  for (const result of resolved) {
    if (result.status === 'rejected') throw result.reason;
    if (!result.value) continue;
    const { refusal, endpoints, ...source } = result.value;
    if (refusal) {
      if (refusal !== 'unsupported_kind') credentialKindRecovery ??= refusal;
      continue;
    }
    for (const endpoint of endpoints) {
      sources.push({ ...source, endpoint });
    }
  }
  if (!sources.length && credentialKindRecovery && !signal.aborted) {
    throw createProviderErrorV1(CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired, {
      connectedAccountTarget: input.target, credentialKindRecovery,
    });
  }
  return sources;
}

export type ConnectedAccountCatalogSource = Awaited<ReturnType<typeof readConnectedAccountCatalogSources>>[number];

/** A projection of the exact source's native observation or unverified declarations. The
 * connection-shaped wire envelope is read-only: its identity never creates a
 * Provider connection, binding or grant. Confirmations name its exact source. */
type ConnectedAccountCatalogInput = Readonly<{
  request: Omit<DaemonProviderModelProjectionRequestV1, 'agentTargetKey' | 'application' | 'currentSelection'> & Readonly<{
    agentTargetKey?: string;
    application?: ProviderBrokerSourceApplicationBindingV1;
  }>;
  registry: ProviderContributionRegistryView;
  support?: AgentProviderRequirementsV1;
  adapterVersion?: number;
  providerSettings: ProviderSettingsV1;
  resolveSelection: ResolveManagedProviderPurposeBindingIntentSelection;
  observeModels?: ObserveConnectedAccountModels;
  readBrokerSelection?: ReadConnectedPoolBrokerSelection;
  readPoolTeamModels?: (target: Parameters<ReadPoolTeamModels>[0]['target'], signal: AbortSignal) => ReturnType<ReadPoolTeamModels>;
  catalogCustodianMachineId?: string;
  readModelProjection?: ProviderRuntimeModelProjectionReader;
  provider?: ResolvedProviderContribution;
  purpose?: string;
  agentPurpose?: ConnectedAccountPurposeDeclarationV1;
  sessionPurpose?: QualifiedConnectedAccountPurposeV1;
  endpointTemplateId?: string;
  signal?: AbortSignal;
}>;

function connectedAccountCatalogConnectionId(
  application: ProviderBrokerSourceApplicationBindingV1,
  target: NonNullable<DaemonProviderModelProjectionRequestV1['connectedAccountTarget']>,
) {
  return ProviderConnectionIdSchema.parse(`connected-source:${computeCanonicalDomainSeparatedDigest(
    'happier.connected-source-model-projection.v1', [JSON.stringify(application), JSON.stringify(target)],
  )}`);
}

type BorrowedConnectedAccountCatalogSource = Omit<ConnectedAccountCatalogSource, 'selection'> & Readonly<{
  selection: null;
}>;

type ConnectedAccountSourceGroup = Omit<DaemonProviderModelProjectionGroupV1, 'rows'> & Readonly<{
  application: ProviderBrokerSourceApplicationBindingV1;
  source: ConnectedAccountCatalogSource | BorrowedConnectedAccountCatalogSource;
  borrowedEndpointUrl?: string;
  rows: ProviderSourceModelCatalog['rows'];
}>;

async function readConnectedAccountModelCatalogFromSource(input: Omit<ConnectedAccountCatalogInput, 'support' | 'adapterVersion' | 'providerSettings'>): Promise<Readonly<{
  groups: ConnectedAccountSourceGroup[];
  error?: ProviderErrorV1;
  isCurrent(): Promise<boolean>;
}>> {
  const target = input.request.connectedAccountTarget;
  if (!target) throw new TypeError('Connected Account catalog requires an exact target');
  const signal = input.signal ?? new AbortController().signal;
  if (input.request.application && !input.provider && !isCpxBrokerApplication(input.registry, input.request.application)) {
    return { groups: [], error: createProviderErrorV1('provider_incompatible_with_agent'), isCurrent: async () => !signal.aborted };
  }
  const groups: ConnectedAccountSourceGroup[] = [];
  const selections = new Set<NonNullable<Awaited<ReturnType<ResolveManagedProviderPurposeBindingIntentSelection>>>>();
  const observations = new Map<NonNullable<Awaited<ReturnType<ResolveManagedProviderPurposeBindingIntentSelection>>>,
    ReturnType<typeof observedConnectedAccountDescriptors>>();
  const declarations = {
    registry: input.registry, target,
    protocols: input.request.application ? [input.request.application.protocol] : undefined,
    endpointTemplateId: input.request.application?.endpointTemplateId ?? input.endpointTemplateId,
    provider: input.provider, purpose: input.purpose,
  };
  const readBrokerSelection = input.readBrokerSelection;
  const readPool = target.kind === 'group' && input.request.application && readBrokerSelection
    ? () => readBrokerSelection(target, signal) : undefined;
  const active = await readPool?.();
  // A borrowed slot can advertise only the pool's declared application. The
  // worker's later R1 open decides its entitlement and actual model support.
  const borrowed = active && 'borrowedMemberKey' in active ? active : null;
  const ownSources = borrowed ? []
    : await readConnectedAccountCatalogSources({ ...declarations, resolveSelection: input.resolveSelection, signal });
  // The person's own list: with a shared account active, the pool offers what that share offers.
  const poolTeamModels = !borrowed && !ownSources.length && target.kind === 'group'
    ? await input.readPoolTeamModels?.(target, signal) : null;
  const sources = borrowed || poolTeamModels
    ? readConnectedAccountCatalogDeclarations(declarations).flatMap(({ endpoints, ...source }) =>
        endpoints.map(endpoint => ({ ...source, endpoint, selection: null })))
    : ownSources;
  for (const source of sources) {
      const { provider, endpoint, family, selection } = source;
      const protocol = endpoint.protocol;
      const application = projectApplicationEndpoint({
        endpointTemplates: provider.definition.endpointTemplates,
        implementationIdentity: provider.identity,
        agentTargetKey: input.request.agentTargetKey,
        protocol,
        endpointTemplateId: endpoint.id,
      });
      if (!application || (input.request.application && !pluginJsonValuesEqual(application, input.request.application))) continue;
      const borrowedEndpointUrl = borrowed ? resolveProviderConnectionBrokerDownstreamUrl(input.registry, application) : null;
      if (borrowed && !borrowedEndpointUrl) continue;
      if (selection) selections.add(selection);
      const connectionId = connectedAccountCatalogConnectionId(application, target);
      if (selection && !observations.has(selection)) {
        let observed: ReturnType<typeof observedConnectedAccountDescriptors> = null;
        if (input.observeModels && !input.catalogCustodianMachineId) {
          observed = observedConnectedAccountDescriptors(await input.observeModels({
            account: selection.resolved.account, machineId: input.request.machineId, source: { ...source, selection },
            currentOnly: input.request.refreshPolicy === 'current_only',
            acquireIfMissing: input.request.sourceCatalog === true && !input.request.forceRefresh,
            refresh: input.request.forceRefresh === true, signal,
          }));
        } else if (family.catalogObservation && input.readModelProjection && input.request.agentTargetKey) {
          // Launch and guest discovery both use the admitted source-only port.
          // On the controller, observe the member already resolved on the guest.
          const observationTarget = input.catalogCustodianMachineId
            ? { kind: 'account' as const, account: selection.resolved.account } : target;
          const projection = await input.readModelProjection({ machineId: input.catalogCustodianMachineId ?? input.request.machineId,
            agentTargetKey: input.request.agentTargetKey, connectedAccountTarget: observationTarget,
            // `application` was projected from this same request key.
            application: { ...application, agentTargetKey: input.request.agentTargetKey }, sourceCatalog: true, refreshPolicy: input.request.refreshPolicy,
            ...(input.purpose && observationTarget.kind === 'account'
              ? { connectedAccountSourcePurpose: { consumer: provider.identity, purpose: family.purpose } } : {}),
            forceRefresh: input.request.forceRefresh }, signal);
          if (projection.status === 'error') return { groups: [], error: { ...projection.error,
            machineId: input.request.machineId, connectedAccountTarget: target }, isCurrent: async () => !signal.aborted };
          const observationId = observationTarget === target ? connectionId : connectedAccountCatalogConnectionId(application, observationTarget);
          const group = projection.groups.find(group => group.connectionId === observationId && group.catalogObserved);
          if (group) observed = { descriptors: group.rows.map(row => row.descriptor),
            stale: group.rows.some(row => row.catalog.stale) };
        }
        if (signal.aborted || !await selection.isCurrent(signal)) continue;
        if (!observed && family.catalogObservation) return { groups: [],
          error: createProviderErrorV1('provider_catalog_unavailable', {
            machineId: input.request.machineId, connectedAccountTarget: target,
          }),
          isCurrent: async () => !signal.aborted };
        observations.set(selection, observed);
      }
      const observed = selection ? observations.get(selection) ?? null : poolTeamModels ? {
        descriptors: poolTeamModels.filter(model => model.availability === 'available'
          && pluginJsonValuesEqual(model.application, application)).map(model => model.descriptor),
        stale: false,
      } : null;
      if (poolTeamModels && !observed?.descriptors.length) continue;
      // The registry has already admitted these Provider declarations.
      const sourceFacts: ProviderModelBindingSourceV1 = { endpoint: {
        id: endpoint.id, protocol: endpoint.protocol, capabilities: endpoint.capabilities,
        ...(endpoint.modelIdPattern !== undefined ? { modelIdPattern: endpoint.modelIdPattern } : {}),
      }, ...(provider.definition.credential ? { credential: provider.definition.credential } : {}),
        compatibilityOverrides: provider.definition.compatibilityOverrides,
      };
      const confirmationSource = { connectionId, catalogSourceKey: getProviderExperimentalConfirmationCatalogSourceKeyV1({
        connectionId, connectedAccountTarget: target,
      }) };
      const rows: ProviderSourceModelCatalog['rows'] = (observed?.descriptors ?? family.staticModels ?? []).map(descriptor => {
          const compatibility = projectProviderModelSourceStateV1(sourceFacts, descriptor);
          return {
            descriptor,
            application, sourceFacts, confirmationSource,
            ...(selection ? { gatewaySlots: [selection.binding] } : poolTeamModels
              ? { gatewaySlots: [{ purpose: { consumer: provider.identity, purpose: family.purpose }, target }] } : {}),
            sources: { manual: false, static: !observed, probe: Boolean(observed) },
            confidence: observed ? 'probe' : borrowed ? 'verified_static' : 'account_unverified',
            compatibility: { ...compatibility, confirmed: false },
            endpointHealth: 'not_checked', catalog: { stale: observed?.stale ?? false }, loadState: 'unknown', visibility: 'visible',
          };
        });
      const sourceRevision = computeCanonicalDomainSeparatedDigest('happier.connected-source-model-catalog.v1', [
        JSON.stringify({ implementationIdentity: application.implementationIdentity, endpointTemplateId: application.endpointTemplateId,
          protocol: application.protocol }), JSON.stringify(target), JSON.stringify(rows.map(row => ({
          descriptor: row.descriptor, catalog: row.catalog, compatibilityFingerprint: row.compatibility.compatibilityFingerprint,
          sources: row.sources,
          selectedProtocol: row.compatibility.result.status === 'incompatible' ? null : row.compatibility.result.selectedProtocol,
        }))),
        JSON.stringify(selection ? { account: selection.resolved.account, group: selection.resolved.group ?? null } : borrowed),
        ('sourceRegistryVersion' in provider.definition.catalog ? provider.definition.catalog.sourceRegistryVersion : undefined)
          ?? 'unversioned-provider-catalog',
        input.registry.providerActivationOccurrenceIdsByPluginId?.get(provider.identity.pluginId) ?? 'no-provider-activation-occurrence',
      ]);
      groups.push({
        application, source,
        ...(borrowedEndpointUrl ? { borrowedEndpointUrl } : {}),
        connectionId, connectedAccountTarget: target, catalogObserved: observed !== null, providerName: provider.definition.name,
        connectionName: selection?.resolved.displayName ?? provider.definition.name,
        connectionRole: 'named', connectionDisplayNameMode: 'automatic', connectionRevision: 0, sourceRevision,
        modelLoadAction: 'descriptor_absent', modelLoadPreflightPolicy: null, authorization: { authorized: true },
        manualModelPolicy: 'catalog-only', supportsFreeformModelIds: false,
        suppressedConnectedServiceIds: [],
        rows,
      });
  }
  return { groups, isCurrent: async () => {
    if (signal.aborted) return false;
    if (borrowed) {
      const current = await readPool?.();
      return !signal.aborted && Boolean(current && 'borrowedMemberKey' in current
        && current.borrowedMemberKey === borrowed.borrowedMemberKey);
    }
    return (await Promise.all([...selections].map(selection => selection.isCurrent(signal)))).every(Boolean) && !signal.aborted;
  } };
}

/** Catalog failures retain the actual Account or Pool, never a synthetic model-group id. */
export async function readConnectedAccountModelCatalog(
  input: Parameters<typeof readConnectedAccountModelCatalogFromSource>[0],
): ReturnType<typeof readConnectedAccountModelCatalogFromSource> {
  const context = { machineId: input.request.machineId, connectedAccountTarget: input.request.connectedAccountTarget };
  try {
    const result = await readConnectedAccountModelCatalogFromSource(input);
    return result.error ? { ...result, error: providerErrorFromRpcFailure(result.error, context) } : result;
  } catch (error) {
    if (error instanceof ProviderOperationAbandonedError || error instanceof Error && error.name === 'AbortError') throw error;
    const failure = providerErrorFromRpcFailure(error, context);
    if (failure.credentialKindRecovery) return { groups: [], error: failure, isCurrent: async () => false };
    throw failure;
  }
}

/** Worker presentation wraps the same source observation with its exact ref. */
export async function projectConnectedAccountCatalog(input: ConnectedAccountCatalogInput & Readonly<{
  request: Omit<DaemonProviderModelProjectionRequestV1, 'currentSelection'> & Readonly<{
    currentSelection?: PersonalSessionModelRef;
  }>;
}>) {
  const source = await readConnectedAccountModelCatalog(input);
  const groups = source.groups.flatMap(group => {
    // A custom native upstream cannot turn gateway compatibility declarations
    // into account membership. Only the source owner's observation admits rows.
    if (input.agentPurpose && !group.catalogObserved) return [];
    if (input.support && !input.support.acceptsProtocols.includes(group.application.protocol)) return [];
    const brokerCredential = input.support ? resolveProviderBrokerLocalCredential(group.application.protocol, input.support) : undefined;
    if (brokerCredential?.ok === false) return [];
    const rows = group.rows.flatMap(row => {
      const facts = row.sourceFacts;
      const compatibility = input.support && input.adapterVersion && facts
        ? resolveProviderBindingCompatibilityFromSourceFactsV1({ agentTargetKey: input.request.agentTargetKey,
          agent: input.support, adapterVersion: input.adapterVersion, endpoints: [facts.endpoint],
          credential: brokerCredential?.credential ?? facts.credential, compatibilityOverrides: facts.compatibilityOverrides, model: row.descriptor })
        : row.compatibility;
      return [{ ...row, descriptor: input.support
        ? projectProviderModelReasoningForAgent(row.descriptor, input.support, group.application.protocol) : row.descriptor,
        application: { ...row.application, agentTargetKey: input.request.agentTargetKey },
        ref: input.sessionPurpose ? {
          source: 'connected_account' as const, purpose: input.sessionPurpose,
          endpointTemplateId: group.source.endpoint.id, agentTargetKey: input.request.agentTargetKey, modelId: row.descriptor.id,
        } : { agentTargetKey: input.request.agentTargetKey, providerConnectionId: input.agentPurpose ? null : group.connectionId,
          modelId: input.agentPurpose ? (input.agentPurpose.nativeModelIdPrefix ?? '') + row.descriptor.id : row.descriptor.id },
        compatibility: input.agentPurpose || input.sessionPurpose ? resolveProviderCompatibilityConfirmation({ compatibility,
          declaredManagedModel: group.catalogObserved === true
            || group.source.family.staticModels?.some(model => model.id === row.descriptor.id) === true,
          providerSettings: input.providerSettings, confirmationSource: row.confirmationSource!,
          agentTargetKey: input.request.agentTargetKey, modelId: row.descriptor.id,
        }) : { ...compatibility, confirmed: !input.request.sourceCatalog && compatibility.result.status === 'experimental'
          ? hasProviderExperimentalConfirmation({ providerSettings: input.providerSettings, connectionId: group.connectionId,
            connectedAccountTarget: input.request.connectedAccountTarget, agentTargetKey: input.request.agentTargetKey, modelId: row.descriptor.id,
            compatibilityFingerprint: compatibility.compatibilityFingerprint, confirmationScope: compatibility.result.confirmationScope })
          : !input.request.sourceCatalog && compatibility.result.status === 'verified' },
      }];
    });
    const { application: _sourceApplication, source: _source, borrowedEndpointUrl: _borrowedEndpointUrl, ...presentation } = group;
    return [{ ...presentation, rows, suppressedConnectedServiceIds: input.support?.authIsolation.suppressConnectedServiceIds ?? [] }];
  });
  const current = input.request.currentSelection;
  if (!source.error && current && 'source' in current && current.source === 'connected_account'
    && input.sessionPurpose && qualifiedPurposeKey(input.sessionPurpose) === qualifiedPurposeKey(current.purpose)
    && source.groups.some(group => group.source.endpoint.id === current.endpointTemplateId)
    && !groups.some(group => group.rows.some(row => 'source' in row.ref && row.ref.source === 'connected_account'
      && row.ref.endpointTemplateId === current.endpointTemplateId
      && (row.ref.modelId === current.modelId || row.descriptor.aliases?.includes(current.modelId))))) {
    return { ...source, groups, error: createProviderErrorV1('provider_model_not_found', {
      machineId: input.request.machineId, connectedAccountTarget: input.request.connectedAccountTarget,
    }) };
  }
  if (!source.error && current && 'providerConnectionId' in current && current.providerConnectionId
    && groups.some(group => group.connectionId === current.providerConnectionId)
    && !groups.some(group => group.connectionId === current.providerConnectionId
      && group.rows.some(row => row.ref.modelId === current.modelId || row.descriptor.id === current.modelId
        || row.descriptor.aliases?.includes(current.modelId)))) {
    return { ...source, groups, error: createProviderErrorV1('provider_model_not_found', {
      machineId: input.request.machineId, connectedAccountTarget: input.request.connectedAccountTarget,
    }) };
  }
  if (!input.agentPurpose) return { ...source, groups };
  // An Agent selection consumes one endpoint. Keep declaration order
  // among equally admitted rows, as launch does, without duplicating model refs.
  const selected = new Map<string, (typeof groups)[number]['rows'][number]>();
  for (const group of groups) {
    for (const row of group.rows) {
      const previous = selected.get(row.ref.modelId);
      if (!previous || !previous.compatibility.confirmed && row.compatibility.confirmed
        || previous.compatibility.result.status === 'incompatible' && row.compatibility.result.status !== 'incompatible') {
        selected.set(row.ref.modelId, row);
      }
    }
  }
  return { ...source, groups: selected.size === 0 ? groups.slice(0, 1) : groups.flatMap(group => {
    const rows = group.rows.filter(row => selected.get(row.ref.modelId) === row);
    return rows.length ? [{ ...group, rows }] : [];
  }) };
}
