import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { mergeSessionTeamCredentialBindingIntents, type SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { resolvePurposeTeamCredentialBindingIntents, type PurposeTeamResourceSelectionForSession } from './spawnConnectedServicesDefaults';
import { projectTeamCredentialLaunchReadinessRefusal } from './sessionTeamCredentialReadiness';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn,
  type AgentSpawnPurposeContributions } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { MUSE_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { resolveTeamResourceConnectedServiceSelectionV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey, PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { projectAgentProviderBrokerApplications, resolveManagedProviderBrokerPurpose } from '@/providers/broker/applicationProjection';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import {
  matchesTeamCredentialProviderApplicationV1,
  readDefaultBrokeredPoolModelIdV1,
  type TeamCredentialProviderApplicationQueryV1,
} from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { SessionTeamCredentialLaunchUnavailableError, projectTeamCredentialLaunchFailure } from './sessionTeamCredentialLaunchError';
import { isDirectCredentialResourceWithdrawn } from './sessionTeamCredentialCatalog';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { selectSessionTeamCredentialProviderModel } from '@/providers/broker/sessionTeamCredentialProviderBinding';
import { readSessionModelSelectionProviderConnectionId, sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';

import { describeUnreadableConnectionKeyV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { readSessionTeamCredentialResourceCatalog } from './sessionTeamCredentialCatalog';

export { readSessionTeamCredentialResourceCatalog };
export { SessionTeamCredentialLaunchUnavailableError } from './sessionTeamCredentialLaunchError';
export { readSessionTeamCredentialProviderModels } from './sessionTeamCredentialProviderCatalog';

// These development Agent purposes became Provider-owned in 5a1dbd5f413.
const legacyMetaInferenceConsumers = new Set(['happier.agent.pi/pi', 'happier.agent.opencode/opencode']);

export type NormalizedSessionTeamCredentialLaunch = Readonly<{
  options: SpawnSessionOptions;
  teamModelRow: TeamCredentialResourceCatalogEntryV1['providerModels'][number] | null;
}>;

export async function normalizeSessionTeamCredentialLaunch(input: Readonly<{
  options: SpawnSessionOptions;
  agentId: string;
  agentTargetKey: string;
  executionMachineId?: string;
  contributions: AgentSpawnPurposeContributions & Pick<ResolvedContributionRegistry, 'providersByContributionKey'>;
  applications: readonly TeamCredentialProviderApplicationQueryV1[];
  usesSessionGrants?: boolean;
  /** Only a native pool whose active account is a Team loan may resolve an omitted model. */
  resolveDefaultBrokeredPoolModel?: Readonly<{ preferredModelId?: string }>;
  readCatalog(scope: Pick<Parameters<typeof readSessionTeamCredentialResourceCatalog>[0],
    'teamIds' | 'resourceId' | 'resourceIds' | 'applications' | 'brokerModel'>): Promise<readonly TeamCredentialResourceCatalogEntryV1[]>;
  /** Opens the shared connection's private name for its recipient; null when it cannot be read here. */
  readConnectionName?(resource: TeamCredentialResourceCatalogEntryV1): Promise<string | null>;
}>): Promise<NormalizedSessionTeamCredentialLaunch> {
  const typedModel = input.options.modelSelection?.v === 2 ? input.options.modelSelection : undefined;
  const requestedOptions = typedModel ? { ...input.options, teamCredentialBindings: mergeSessionTeamCredentialBindingIntents({
    explicit: [sessionModelSelectionV2TeamBindingIntent(typedModel)], admitted: input.options.teamCredentialBindings,
  }) } : input.options;
  const fresh = !requestedOptions.existingSessionId && !requestedOptions.resume;
  const legacyMetaBinding = fresh ? requestedOptions.teamCredentialBindings?.find(binding =>
    binding.slot.kind === 'connected_service_purpose'
    && binding.slot.purpose.purpose === 'meta-inference'
    && legacyMetaInferenceConsumers.has(buildQualifiedPluginContributionKey(binding.slot.purpose.consumer))) : undefined;
  const options = legacyMetaBinding ? { ...requestedOptions, teamCredentialBindings:
    requestedOptions.teamCredentialBindings?.filter(binding => binding !== legacyMetaBinding) } : requestedOptions;
  const connectedServices = options.connectedServices == null ? null
    : ConnectedServiceBindingsV2IngressSchema.safeParse(options.connectedServices);
  if (connectedServices && !connectedServices.success) throw new SessionTeamCredentialLaunchUnavailableError('invalid_request', 'connected_services');
  const explicitModelBinding = options.teamCredentialBindings?.find(binding => binding.slot.kind === 'provider_model');
  const explicitTeamModel = explicitModelBinding?.resourceId ? explicitModelBinding.providerModelSelection : undefined;
  const model = explicitTeamModel
    ? { agentTargetKey: explicitTeamModel.agentTargetKey, modelId: explicitTeamModel.modelId, providerConnectionId: null }
    : options.modelSelection ? { ...options.modelSelection.ref,
      providerConnectionId: readSessionModelSelectionProviderConnectionId(options.modelSelection) } : undefined;
  const declarations = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({
    agentId: input.agentId, contributions: input.contributions,
  });
  const selectedPurposes = (declarations?.authorizedPurposes ?? []).flatMap(scope => (
    scope.serviceRefs.flatMap(service => {
      const selection = connectedServices?.data.bindingsByServiceId[buildQualifiedPluginContributionKey(service)];
      return selection?.source === 'team_resource' ? [{ scope, selection }] : [];
    })
  ));
  // Managed Provider purposes need no Agent-native declaration. Match them
  // through the installed worker's application and the entitled Team offer.
  const registry = { providersByContributionKey: input.contributions.providersByContributionKey };
  const declaredServiceIds = new Set((declarations?.authorizedPurposes ?? [])
    .flatMap(scope => scope.serviceRefs.map(buildQualifiedPluginContributionKey)));
  const useImplicitModelSource = fresh && !explicitModelBinding && model?.providerConnectionId == null;
  const managedCandidates = useImplicitModelSource
    ? Object.entries(connectedServices?.data.bindingsByServiceId ?? {}).flatMap(([key, selection]) => {
      if (selection.source !== 'team_resource' || selection.deliveryMode !== 'brokered' || declaredServiceIds.has(key)) return [];
      const service = parseQualifiedPluginContributionKey(key);
      return service ? [{ service, selection }] : [];
    }) : [];
  const legacyModelSource = useImplicitModelSource
    && legacyMetaBinding?.slot.kind === 'connected_service_purpose' && legacyMetaBinding.resourceId !== null
    ? legacyMetaBinding : undefined;
  if (legacyModelSource?.slot.kind === 'connected_service_purpose') {
    const identity = PluginContributionIdentityV1Schema.safeParse(input.contributions.agentDefinitionsById.get(input.agentId)?.identity);
    if (!identity.success || buildQualifiedPluginContributionKey(identity.data)
      !== buildQualifiedPluginContributionKey(legacyModelSource.slot.purpose.consumer)) {
      throw new SessionTeamCredentialLaunchUnavailableError('provider_incompatible_with_agent', 'agent_target');
    }
    if (legacyModelSource.deliveryMode !== 'brokered') {
      throw new SessionTeamCredentialLaunchUnavailableError('team_credential_provider_selection_not_current', 'model_source');
    }
    managedCandidates.push({ service: MUSE_ACCOUNT_SERVICE, selection: {
      source: 'team_resource', resourceId: legacyModelSource.resourceId, deliveryMode: 'brokered',
    } });
  }
  const brokerApplications = input.applications.filter(application => 'implementationIdentity' in application);
  const managedSources = managedCandidates.flatMap(candidate => {
    const applications = brokerApplications.filter(application => resolveManagedProviderBrokerPurpose({
      registry, application, service: candidate.service,
    }) !== null);
    return applications.length > 0 ? [{ ...candidate, applications }] : [];
  });
  if (legacyModelSource && !managedSources.some(({ service, selection }) =>
    selection.resourceId === legacyModelSource.resourceId
    && buildQualifiedPluginContributionKey(service) === buildQualifiedPluginContributionKey(MUSE_ACCOUNT_SERVICE))) {
    throw new SessionTeamCredentialLaunchUnavailableError('provider_incompatible_with_agent', 'agent_requirements');
  }
  if (selectedPurposes.length === 0 && managedSources.length === 0 && (!explicitModelBinding || explicitModelBinding.resourceId === null)) {
    return { options, teamModelRow: null };
  }
  if (model && model.agentTargetKey !== input.agentTargetKey) {
    throw new SessionTeamCredentialLaunchUnavailableError('provider_incompatible_with_agent', 'agent_target');
  }
  // Keep the existing exact Team/offer contract when the binding names every selection.
  const exactResource = explicitModelBinding?.resourceId && explicitModelBinding.teamId
    && selectedPurposes.every(({ selection }) => selection.resourceId === explicitModelBinding.resourceId)
    ? { teamIds: [explicitModelBinding.teamId], resourceId: explicitModelBinding.resourceId } : {};
  const selectedApplication = explicitTeamModel?.application;
  const supportedApplications = explicitModelBinding?.resourceId && explicitModelBinding.deliveryMode === 'direct'
    ? input.applications : brokerApplications;
  const exactApplication = exactResource.resourceId && selectedApplication
    && explicitTeamModel?.executionMachineId === input.executionMachineId
    && supportedApplications.some(application => matchesTeamCredentialProviderApplicationV1(application, selectedApplication))
    ? selectedApplication : undefined;
  const catalogApplications = exactApplication ? [exactApplication] : supportedApplications;
  // A scoped start carries its selected direct model in an installation-bound Session grant.
  if (input.usesSessionGrants && explicitModelBinding?.resourceId && explicitModelBinding.deliveryMode === 'direct') {
    if (catalogApplications.length === 0) {
      throw new SessionTeamCredentialLaunchUnavailableError('provider_incompatible_with_agent', 'agent_requirements');
    }
    return { options, teamModelRow: null };
  }
  const resourceIds = [...new Set([
    ...selectedPurposes.map(({ selection }) => selection.resourceId),
    ...managedSources.map(({ selection }) => selection.resourceId),
    ...(explicitModelBinding?.resourceId ? [explicitModelBinding.resourceId] : []),
  ])];
  const consumer = declarations?.purposes[0]?.consumer;
  const relevanceApplications = consumer ? projectAgentProviderBrokerApplications({
    registry,
    agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: consumer }),
    acceptedProtocols: [...new Set([...registry.providersByContributionKey.values()]
      .flatMap(provider => provider.definition.endpointTemplates.map(endpoint => endpoint.protocol)))],
  }) : [];
  // Direct purpose material follows the Agent's native credential preflight.
  // Broker application support does not turn a Direct selection into a model source.
  const modelSourceResources = new Set(selectedPurposes.flatMap(({ scope, selection }) => (
    selection.deliveryMode === 'brokered'
    && relevanceApplications.some(application => (
      scope.serviceRefs.some(service => resolveManagedProviderBrokerPurpose({
        registry, application, service,
      }) !== null)
    )) ? [selection.resourceId] : []
  )));
  for (const { selection } of managedSources) modelSourceResources.add(selection.resourceId);
  const selectedModelResourceId = explicitModelBinding
    ? explicitModelBinding.resourceId !== null && (explicitModelBinding.deliveryMode === 'brokered' || explicitModelBinding.deliveryMode === 'direct')
      ? explicitModelBinding.resourceId : null
    : fresh && modelSourceResources.size === 1 ? modelSourceResources.values().next().value : undefined;
  const resources = await input.readCatalog({
    ...(exactResource.resourceId ? exactResource : { resourceIds }),
    applications: catalogApplications,
    ...(selectedModelResourceId && model && model.providerConnectionId == null
      ? { brokerModel: { resourceId: selectedModelResourceId, modelId: model.modelId } } : {}),
  }).catch(error => {
    if (error instanceof SessionTeamCredentialBindingRejectedError) throw error;
    throw projectTeamCredentialLaunchFailure(error, 'resource_catalog', 'provider_catalog_unavailable');
  });
  const explicitModelResource = explicitModelBinding?.resourceId
    ? resources.find(candidate => candidate.id === explicitModelBinding.resourceId) : undefined;
  // A fresh brokered launch uses the current offer for the selected Team
  // model. Direct and native delivery still require the selected revision.
  if (model?.providerConnectionId == null && explicitModelBinding && explicitModelBinding.resourceId !== null) {
    if (explicitModelBinding.deliveryMode === 'direct' && (!explicitModelResource
      || (!fresh && isDirectCredentialResourceWithdrawn(explicitModelResource)))) {
      throw new SessionTeamCredentialBindingRejectedError('access_removed');
    }
    if (!explicitModelResource) {
      throw new SessionTeamCredentialLaunchUnavailableError('resource_unavailable', 'resource_selection');
    }
    if ((explicitModelBinding.teamId !== undefined && explicitModelBinding.teamId !== explicitModelResource.teamId)
      || (fresh && explicitModelBinding.expectedResourceRevision !== explicitModelResource.resourceRevision
        && (explicitModelBinding.deliveryMode !== 'brokered'
          || explicitModelBinding.expectedResourceRevision > explicitModelResource.resourceRevision))) {
      throw new SessionTeamCredentialLaunchUnavailableError('resource_changed', 'resource_selection');
    }
  }
  const purposeSelections: PurposeTeamResourceSelectionForSession[] = [];
  const retainedDirectRoutes: SessionTeamCredentialBindingIntentV1[] = [];
  for (const { scope, selection } of selectedPurposes) {
    const resource = resources.find(candidate => candidate.id === selection.resourceId);
    if (!resource) {
      if (selection.deliveryMode === 'direct') throw new SessionTeamCredentialBindingRejectedError('access_removed');
      throw new SessionTeamCredentialLaunchUnavailableError('resource_unavailable', 'resource_selection');
    }
    if (fresh) {
      purposeSelections.push({ purpose: scope.purpose, services: scope.serviceRefs, selection, teamId: resource.teamId });
    } else if (selection.deliveryMode === 'direct') {
      // The Home already admitted this slot. Carry its Team route into the
      // material opener using the resource this launch has already read.
      retainedDirectRoutes.push({ v: 1, slot: { kind: 'connected_service_purpose', purpose: scope.purpose },
        resourceId: resource.id, teamId: resource.teamId, expectedResourceRevision: resource.resourceRevision,
        deliveryMode: 'direct' });
    }
  }
  let teamCredentialBindings = options.teamCredentialBindings;
  if (purposeSelections.length > 0 || retainedDirectRoutes.length > 0) {
    try {
      teamCredentialBindings = mergeSessionTeamCredentialBindingIntents({
        explicit: teamCredentialBindings,
        admitted: fresh ? resolvePurposeTeamCredentialBindingIntents({
          teamResourceSelections: purposeSelections, teamCredentialResourceCatalog: { resources },
        }) : retainedDirectRoutes,
      });
    } catch (error) {
      throw projectTeamCredentialLaunchFailure(error, 'purpose_binding', 'resource_unavailable');
    }
  }
  const normalizedOptions = teamCredentialBindings ? { ...options, teamCredentialBindings } : options;
  // Explicit model-source choices win. Purpose-bound credentials for other
  // integrations cannot replace a native clear or a personal Provider route.
  if (explicitModelBinding?.resourceId === null || model?.providerConnectionId != null) {
    return { options: normalizedOptions, teamModelRow: null };
  }
  if (catalogApplications.length === 0 && (explicitModelBinding?.resourceId || modelSourceResources.size > 0)) {
    throw new SessionTeamCredentialLaunchUnavailableError('provider_incompatible_with_agent', 'agent_requirements');
  }
  if (!explicitModelBinding && (!fresh || modelSourceResources.size === 0)) {
    return { options: normalizedOptions, teamModelRow: null };
  }
  if (!explicitModelBinding && modelSourceResources.size !== 1) throw new SessionTeamCredentialLaunchUnavailableError('invalid_request', 'model_source');
  const resourceId = explicitModelBinding?.resourceId ?? modelSourceResources.values().next().value;
  if (!resourceId) throw new SessionTeamCredentialLaunchUnavailableError('resource_unavailable', 'resource_selection');
  if (!model && !input.resolveDefaultBrokeredPoolModel) {
    throw new SessionTeamCredentialLaunchUnavailableError('team_credential_model_selection_required', 'model_selection');
  }
  const resource = explicitModelResource ?? resources.find(candidate => candidate.id === resourceId);
  if (!resource) throw new SessionTeamCredentialLaunchUnavailableError('resource_unavailable', 'resource_selection');
  const selectedManagedSources = managedSources.filter(({ selection }) => selection.resourceId === resourceId);
  for (const { service, selection } of selectedManagedSources) {
    if (!resolveTeamResourceConnectedServiceSelectionV1({ resource, teamId: legacyModelSource?.teamId ?? resource.teamId,
      selection, services: [service] })) {
      throw new SessionTeamCredentialLaunchUnavailableError('resource_unavailable', 'resource_selection');
    }
  }
  if (legacyModelSource && legacyModelSource.expectedResourceRevision > resource.resourceRevision) {
    throw new SessionTeamCredentialLaunchUnavailableError('resource_changed', 'resource_selection');
  }
  const modelApplications = selectedManagedSources.length > 0
    ? selectedManagedSources.flatMap(({ applications }) => applications) : catalogApplications;
  const applicableRows = resource.providerModels.filter(candidate => (
    candidate.selection.resourceId === resourceId
    && candidate.selection.teamId === resource.teamId
    && candidate.selection.expectedResourceRevision === resource.resourceRevision
    && candidate.selection.agentTargetKey === input.agentTargetKey
    && modelApplications.some(application => matchesTeamCredentialProviderApplicationV1(application, candidate.application))
  ));
  const modelId = model?.modelId ?? (explicitModelBinding?.resourceId && explicitModelBinding.deliveryMode === 'brokered'
    ? readDefaultBrokeredPoolModelIdV1(applicableRows, input.resolveDefaultBrokeredPoolModel?.preferredModelId) : undefined);
  const automatic = modelId === undefined ? null : selectSessionTeamCredentialProviderModel({
    resource, agentTargetKey: input.agentTargetKey, modelId, applications: modelApplications,
  });
  const deliveryMode = explicitModelBinding && explicitModelBinding.resourceId !== null
    ? explicitModelBinding.deliveryMode : legacyModelSource ? 'brokered' : automatic?.selection.deliveryMode ?? 'brokered';
  if (fresh && explicitModelBinding && resource.deliveryPolicy && resource.allowedRoutes
    && automatic && automatic.selection.deliveryMode !== deliveryMode) {
    throw new SessionTeamCredentialLaunchUnavailableError('team_credential_provider_selection_not_current', 'model_source');
  }
  const readinessRefusal = projectTeamCredentialLaunchReadinessRefusal(resource, deliveryMode, 'readiness');
  if (readinessRefusal) {
    const name = readinessRefusal.code === 'provider_secret_unavailable' ? await input.readConnectionName?.(resource) : null;
    throw new SessionTeamCredentialLaunchUnavailableError(readinessRefusal.code, 'readiness',
      readinessRefusal.failureCause ? readinessRefusal : undefined,
      name?.trim() ? describeUnreadableConnectionKeyV1({ name, sharedBy: resource.sourceOwnerDisplayName }) : undefined);
  }
  if (modelId === undefined) throw new SessionTeamCredentialLaunchUnavailableError('team_credential_model_selection_required', 'model_selection');
  const matchingRows = applicableRows.filter(candidate =>
    candidate.selection.deliveryMode === deliveryMode && candidate.selection.modelId === modelId);
  const row = automatic?.selection.deliveryMode === deliveryMode
    ? automatic : matchingRows.find(candidate => candidate.availability === 'available');
  if (!row) {
    const refusal = matchingRows.find(candidate => candidate.deliveryUnavailableReason)?.deliveryUnavailableReason;
    throw new SessionTeamCredentialLaunchUnavailableError(refusal
      ?? (matchingRows.length > 0 ? 'team_credential_provider_selection_not_current' : 'provider_model_not_found'), 'model_catalog');
  }
  // Its sharing rules offer no route by themselves; a model picked from this shared account names one.
  if (!explicitModelBinding && !automatic) throw new SessionTeamCredentialLaunchUnavailableError('team_credential_model_selection_required', 'model_selection');
  if (explicitModelBinding) {
    teamCredentialBindings = teamCredentialBindings?.map(binding => binding.slot.kind === 'provider_model'
      ? { ...binding, teamId: row.selection.teamId, expectedResourceRevision: row.selection.expectedResourceRevision } : binding);
  }
  if (!explicitModelBinding) teamCredentialBindings = mergeSessionTeamCredentialBindingIntents({
    explicit: teamCredentialBindings,
    admitted: [{ v: 1, slot: { kind: 'provider_model' }, resourceId,
      teamId: row.selection.teamId, expectedResourceRevision: row.selection.expectedResourceRevision, deliveryMode }],
  });
  if (fresh) teamCredentialBindings = teamCredentialBindings?.map(binding => {
    if (binding.slot.kind !== 'provider_model' || binding.resourceId === null) return binding;
    const authored = binding.providerModelSelection;
    const sameDirectModel = binding.deliveryMode === 'direct' && authored?.agentTargetKey === row.selection.agentTargetKey
      && authored.modelId === row.selection.modelId;
    return { ...binding, providerModelSelection: { agentTargetKey: row.selection.agentTargetKey, modelId: row.selection.modelId,
      ...(sameDirectModel && authored.reasoning !== undefined ? { reasoning: authored.reasoning } : {}),
      ...(sameDirectModel && authored.requestedReasoningEffort !== undefined ? { requestedReasoningEffort: authored.requestedReasoningEffort } : {}),
      ...(input.executionMachineId ? { application: row.application, executionMachineId: input.executionMachineId } : {}),
      ...(row.nativeSource ? { nativeSource: { sourceRevision: row.sourceRevision, providerTicket: row.nativeSource.providerTicket } } : {}),
    }, ...(row.selection.nativeDelivery ? { nativeDelivery: row.selection.nativeDelivery } : {}) };
  });
  const { kind: _kind, ...teamModelRef } = row.selection;
  return { options: { ...options, teamCredentialBindings,
    modelSelection: { v: 2, updatedAt: options.modelSelection?.updatedAt ?? Date.now(),
      ref: { source: 'team_resource', ...teamModelRef } },
  }, teamModelRow: row };
}
