import { readTeamCredentialDeliveryReadinessV1 } from '@happier-dev/protocol/teams/credentials/readinessV1';
import { resolveRetainedTeamProviderBindingRevisionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { buildMachineAgentInventoryKey } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readSystemSessionMetadataFromMetadata } from '@happier-dev/protocol/sessions/metadata/systemSessionV1';
import { projectSessionObservedControlsV1, readSessionOwnAutomaticFixRoundsV1, readSessionOwnLeveledSettingV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectSessionSummaryV1 } from '@happier-dev/protocol/sessions/control/contract';
import { composeSessionReadinessV1, isSessionReadinessNativeSelectionV1,
  type SessionCredentialReadinessV1 } from '@happier-dev/protocol/sessions/control/sessionReadinessV1';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { projectAgentProviderBrokerApplications } from '@happier-dev/protocol/providers/catalog/brokerApplicationProjectionV1';
import { findAccountProviderConnectionForAgentV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { parseProviderContributionIdentityV1 } from '@happier-dev/protocol/providers/contribution-identity';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { resolveAgentExecutionTargetFromSessionMetadata, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { resolveAmbientProviderConnectionForModelIntent, resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { readAcpConfiguredBackendV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { holdsAccountE2eeMaterial, isLegacyAuthCredentials } from '@/auth/storage/tokenStorage';
import { readMachineAgentsForScope, refreshMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { discoverEntitledTeamCredentialResources } from '@/sync/ops/teams/teamCredentialOperations';
import { buildSessionReadinessViewModel } from '@/components/sessions/model/sessionReadinessViewModel';
import { findCurrentTeamCredentialProviderModel } from '@/components/sessions/teamCredentials/teamCredentialProviderModelCurrentness';
import { resolveSessionModelSelectionDisposition } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import { getSessionRunnerRuntimeStatusSnapshot } from '@/sync/ops/sessionRunnerRestart';
import { providerDeclarationContext, readAccountAgentProviderRequirements, readAccountAgentQualifiedConnectedAccounts,
  readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { areTeamResourceConnectedServiceSelectionsEqual } from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { resolveProjectedConnectedAccountServiceKeys } from '@/sync/domains/connectedServices/qualifiedConnectedAccountServiceOptions';
import { getProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import { readTeamCredentialResourceCatalogs } from '@/sync/store/teams/teamsSnapshots';
import { resolveSessionActionDefaultBackend, resolveSessionActionDefaultTargetKey } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionAcceptedWorkspaceContext } from '@/sync/domains/session/sessionAcceptedWorkspace';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { projectProtocolSessionAwareness, type ProtocolSessionAwarenessResult } from '@/sync/domains/session/awareness/sessionAwareness';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveDisplayIdentityForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotForAuthority, SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import type { LazyActionAccountContext } from './actionAccountContext';
import { readControllerConnectedAccountReadiness } from '@/sync/ops/connectedAccounts/readControllerConnectedAccountReadiness';
import { readAgentSessionCompactionAvailability, readAgentSessionRollbackModes } from '@/agents/backendCatalog/currentAgentCapabilities';
import { findSessionStatusPendingRequestIndex, listPendingRequests, projectSessionStatusPendingRequestsV1 } from '@happier-dev/session-core/pending';
import { readPendingRequestFactsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';

type SessionStatusGet = NonNullable<ActionExecutorDeps['sessionStatusGet']>;

/** Shared Session Status operation for the Action and an already scoped picker read. */
export async function readUiSessionStatus(
  account: LazyActionAccountContext | null | undefined,
  { sessionId, pendingRequest, readiness, includeAcceptedWorkspace, operation, credentialPurpose, credentialTeamSelection, serverId, signal, context }: Parameters<SessionStatusGet>[0],
  options?: Readonly<{
    refreshReadiness?: boolean;
    readAdmittedInventory?: boolean;
    /** Local readiness callers do not present turn-dependent status or pending requests. */
    includeTurns?: false;
  }>,
): ReturnType<SessionStatusGet> {
    if (!account) return { ok: false, code: 'not_authenticated' };
    account.assertCurrent();
    signal?.throwIfAborted();
    // The Action context names the Home by its profile id; the captured Account scope by its portable id.
    if (serverId && !areServerProfileIdentifiersEquivalent(serverId, account.serverId)) return { ok: false, code: 'server_scope_mismatch' };
    let session: Awaited<ReturnType<typeof readSessionSnapshotForAuthority>>['session'];
    try {
      ({ session } = await runWithServerRequestAuthorityForServerAccountScope({ scope: account.accountLifetime.scope,
        activeRequest: account.request }, authority => readSessionSnapshotForAuthority({ authority, sessionId,
          includeTurns: options?.includeTurns ?? true, includeHelpersOut: options?.includeTurns === false ? undefined : true, isCurrent: account.accountLifetime.isCurrent, signal })));
    } catch (error) {
      // The Home answered that this Session does not exist: a definite answer, unlike an unreachable Home.
      if (error instanceof SessionSnapshotReadError && error.httpStatus === 404) return { ok: false, code: 'session_not_found' };
      throw error;
    }
    account.assertCurrent();
    signal?.throwIfAborted();
    const access = session.access;
    const invocation = access ? { v: 1 as const, level: access.level, sources: access.sources ?? [], capabilities: access.capabilities,
      ...(access.audienceContext !== undefined ? { audienceContext: access.audienceContext } : {}),
      ...(access.primaryTeamId !== undefined ? { primaryTeamId: access.primaryTeamId } : {}) } : null;
    const metadata = readSessionOwnerMetadataView(session);
    if (invocation?.level === 'owner') {
      context?.captureReviewSessionStartSettings?.(readSessionOwnLeveledSettingV1(metadata, 'automaticFixRounds'));
      if (metadata !== null) context?.captureSessionAutomaticFixRounds?.(readSessionOwnAutomaticFixRoundsV1(metadata));
    } else if (invocation) {
      // Somebody else's Session: the ordinary rounds, without the owner's private choice.
      context?.captureSessionAutomaticFixRounds?.(readSessionOwnAutomaticFixRoundsV1(null));
    }
    const observedControls = invocation?.level === 'owner' ? projectSessionObservedControlsV1(metadata) : undefined;
    const presentationMetadata = metadata ?? session.metadata;
    const system = presentationMetadata ? readSystemSessionMetadataFromMetadata({ metadata: presentationMetadata }) : null;
    const summary = projectSessionSummaryV1({ row: { ...session, ...(invocation ? { effectiveAccess: invocation } : {}) },
      metadata: presentationMetadata, permissionMode: resolvePermissionIntentFromSessionMetadata(presentationMetadata)?.intent,
      ...(system ? { systemPurpose: system.key ?? null } : {}),
      encryption: isLegacyAuthCredentials(account.credentials) ? { type: 'legacy' }
        : holdsAccountE2eeMaterial(account.credentials) ? { type: 'dataKey' } : null });
    const workspaceContext = includeAcceptedWorkspace === true ? readSessionAcceptedWorkspaceContext(session,
      account.accountLifetime.scope, await createUiProjectAccountRowsClient(account).read(signal)) : undefined;
    const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(metadata);
    const pending = listPendingRequests(readPendingRequestFactsFromSession(session), []);
    const pendingRequests = projectSessionStatusPendingRequestsV1(pending);
    const selectedRequestIndex = pendingRequest ? findSessionStatusPendingRequestIndex(pending, pendingRequest) : -1;
    const triggeringPendingRequest = pendingRequests[selectedRequestIndex];
    const selectedRequest = pendingRequest?.readQuestionCreatedAt ? pending[selectedRequestIndex] : undefined;
    const selectedPendingQuestionCreatedAt = selectedRequest?.kind === 'user_action' ? selectedRequest.createdAt : null;
    const awareness: ProtocolSessionAwarenessResult = projectProtocolSessionAwareness(session, Date.now());
    const capabilityQuery = { agentId: resolveAgentIdFromSessionMetadata(metadata), metadata };
    const rollbackModes = readAgentSessionRollbackModes(capabilityQuery);
    const result = { ok: true as const, session: summary, awareness,
      compaction: readAgentSessionCompactionAvailability(capabilityQuery),
      ...(rollbackModes ? { rollbackModes } : {}),
      ...(observedControls ? { observedControls } : {}),
      pendingRequests,
      ...(triggeringPendingRequest ? { triggeringPendingRequest } : {}),
      ...(selectedPendingQuestionCreatedAt !== null ? { selectedPendingQuestionCreatedAt } : {}),
      agentState: session.agentState ? { controlledByUser: session.agentState.controlledByUser === true, pendingRequestsCount: pending.length } : null,
      ...(agentTarget ? { agentTarget } : {}),
      ...workspaceContext };
    if (readiness !== true) return result;
    // Diagnostics keep stable attribution when control admission correctly refuses an offline Machine.
    const target = resolveDisplayIdentityForSessionFromState({ state: storage.getState(),
      serverId: account.serverId, sessionId, metadata, preferProvidedMetadata: true });
    const selectedMachineId = target.machineId || null;
    const agentId = resolveAgentIdFromSessionMetadata(metadata);
    const definitionId = readAcpConfiguredBackendV1FromMetadata(metadata)?.backendId;
    if (!options?.readAdmittedInventory && selectedMachineId && agentId && invocation?.capabilities.submitAgentInput) {
      try {
        await refreshMachineAgents({ serverId: account.serverId, machineId: selectedMachineId,
          accountLifetime: account.accountLifetime, agentId, ...(definitionId ? { definitionId } : {}),
          ...(options?.refreshReadiness ? { force: true } : {}), ...(signal ? { signal } : {}) });
      } catch { signal?.throwIfAborted(); }
      account.assertCurrent();
      signal?.throwIfAborted();
    }
    const inventory = selectedMachineId ? readMachineAgentsForScope(account.accountLifetime, selectedMachineId) : null;
    const selectionKey = agentId ? buildMachineAgentInventoryKey({ agentId, definitionId }) : null;
    const agent = inventory?.agents.find(agent => buildMachineAgentInventoryKey(agent) === selectionKey) ?? null;
    const targetKey = resolveSessionActionDefaultTargetKey(resolveSessionActionDefaultBackend({ session }));
    const provider = targetKey ? resolveAmbientProviderConnectionForModelIntent({ metadata, agentTargetKey: targetKey, sessionActive: session.active }) : null;
    const machine = selectedMachineId ? resolveServerScopedMachine(storage.getState(), account.serverId, selectedMachineId) : null;
    let runnerProcessIdentity: Parameters<typeof resolveSessionModelSelectionDisposition>[0]['currentRunnerProcessIdentity'] = null;
    if (session.active && metadata?.sessionModelsV1?.activeSelectionV1 && selectedMachineId && agentId && targetKey
      && inventory?.status === 'ready') {
      const runtime = await getSessionRunnerRuntimeStatusSnapshot({ sessionId, machineId: selectedMachineId,
        serverId: account.serverId, ...(signal ? { signal } : {}) });
      account.assertCurrent();
      signal?.throwIfAborted();
      runnerProcessIdentity = runtime?.state.machineId === selectedMachineId ? runtime.runnerProcessIdentity : null;
    }
    const disposition = agentId && targetKey ? resolveSessionModelSelectionDisposition({ agentId, agentTargetKey: targetKey,
      metadata, sessionActive: session.active, currentRunnerProcessIdentity: runnerProcessIdentity }) : null;
    const effectiveRoute = disposition?.contextRouteSelection ?? null;
    let teamRoute = effectiveRoute && 'source' in effectiveRoute && effectiveRoute.source === 'team_resource'
      ? { kind: 'team_credential_provider_model' as const, resourceId: effectiveRoute.resourceId, teamId: effectiveRoute.teamId,
        expectedResourceRevision: effectiveRoute.expectedResourceRevision, deliveryMode: effectiveRoute.deliveryMode,
        agentTargetKey: effectiveRoute.agentTargetKey, modelId: effectiveRoute.modelId,
        ...(effectiveRoute.nativeDelivery ? { nativeDelivery: effectiveRoute.nativeDelivery } : {}) }
      : null;
    const acceptedTeamProviderBinding = session.acceptedTeamCredentialBinding?.slot.kind === 'provider_model'
      && session.acceptedTeamCredentialBinding.resourceId !== null
      ? session.acceptedTeamCredentialBinding : null;
    const acceptedTeamId = acceptedTeamProviderBinding?.teamId;
    if (!teamRoute && acceptedTeamProviderBinding && acceptedTeamId !== undefined && disposition?.contextSelection) {
      teamRoute = { kind: 'team_credential_provider_model', resourceId: acceptedTeamProviderBinding.resourceId,
        teamId: acceptedTeamId,
        expectedResourceRevision: acceptedTeamProviderBinding.expectedResourceRevision,
        deliveryMode: acceptedTeamProviderBinding.deliveryMode,
        agentTargetKey: disposition.contextSelection.agentTargetKey,
        modelId: disposition.contextSelection.modelId,
        ...(acceptedTeamProviderBinding.nativeDelivery ? { nativeDelivery: acceptedTeamProviderBinding.nativeDelivery } : {}) };
    }
    const acceptedRevision = teamRoute
      ? resolveRetainedTeamProviderBindingRevisionV1(teamRoute, acceptedTeamProviderBinding,
        { requireExactRevision: session.active })
      : null;
    const acceptedRouteBinding = acceptedRevision === null ? null : acceptedTeamProviderBinding;
    if (teamRoute && acceptedRevision !== null) {
      // Home already projected the accepted revision. Use it for the catalog
      // lookup while preserving the retained model and the running route.
      teamRoute.expectedResourceRevision = acceptedRevision;
    }
    const routeProviderConnectionId = effectiveRoute
      ? 'providerConnectionId' in effectiveRoute ? effectiveRoute.providerConnectionId
        : effectiveRoute.source === 'native' ? null : undefined
      : provider?.status === 'resolved' ? provider.providerConnectionId : undefined;
    const native = !teamRoute && !acceptedTeamProviderBinding && isSessionReadinessNativeSelectionV1({ metadata,
      providerConnectionId: routeProviderConnectionId });
    const credentialBindings = agentId ? readSessionConnectedServiceBindings({ metadata, agentId }) : null;
    const teamBindings = Object.entries(credentialBindings?.bindingsByServiceId ?? {})
      .flatMap(([serviceId, binding]) => binding.source === 'team_resource' ? [{ serviceId, binding }] : []);
    let credential: SessionCredentialReadinessV1 = acceptedTeamProviderBinding && acceptedTeamId !== undefined
      ? { kind: 'team', teamId: acceptedTeamId,
        resourceId: acceptedTeamProviderBinding.resourceId, readiness: null, recoveryAction: null }
      : { kind: operation === 'credential' ? 'unknown' : 'not_required' };
    let selection: Parameters<typeof buildSessionReadinessViewModel>[0]['selection'] = native || credentialBindings
      ? { credentialBindings } : null;
    const readProjection = async (machineId: string): Promise<PluginProjectionV2 | null> => {
      let projection: PluginProjectionV2 | null = null;
      try {
        projection = (await loadDaemonMergedProjectionInputs({ machineId, serverId: account.serverId,
          accountLifetime: account.accountLifetime, sections: DAEMON_AGENT_CATALOG_SECTIONS, ...(signal ? { signal } : {}) }))?.pluginProjectionV2 ?? null;
      } catch { signal?.throwIfAborted(); }
      account.assertCurrent();
      return projection;
    };
    if ((teamRoute || acceptedTeamProviderBinding || teamBindings.length > 0) && selectedMachineId) {
      const projection = await readProjection(selectedMachineId);
      const projectedAgent = projection?.agentsById[agentId ?? ''];
      const acceptedConnectedServiceIds = resolveProjectedConnectedAccountServiceKeys(projectedAgent?.connectedAccounts ?? []);
      const acceptedServiceIds = new Set([
        ...(agent?.signIn.connectedServices.map(service => service.serviceId) ?? []),
        ...acceptedConnectedServiceIds,
      ]);
      const relevantTeamBindings = teamBindings.filter(({ serviceId }) => acceptedServiceIds.size === 0 || acceptedServiceIds.has(serviceId));
      const resourceIds = new Set(relevantTeamBindings.map(({ binding }) => binding.resourceId));
      if (teamRoute) resourceIds.add(teamRoute.resourceId);
      if (acceptedTeamProviderBinding) resourceIds.add(acceptedTeamProviderBinding.resourceId);
      const candidateTeamIds = new Set([
        ...(teamRoute ? [teamRoute.teamId] : []),
        ...(acceptedTeamProviderBinding ? [acceptedTeamProviderBinding.teamId] : []),
        ...(invocation?.primaryTeamId ? [invocation.primaryTeamId] : []),
        ...(invocation?.audienceContext ? [invocation.audienceContext.teamId] : []),
        ...(invocation?.sources.flatMap(source => 'teamId' in source ? [source.teamId] : []) ?? []),
        ...readTeamCredentialResourceCatalogs(account.accountLifetime.scope)
          .filter(resource => resourceIds.has(resource.id)).map(resource => resource.teamId),
      ].filter(teamId => typeof teamId === 'string'));
      const resources: TeamCredentialResourceCatalogEntryV1[] = [];
      let resourcesCurrent = candidateTeamIds.size > 0;
      if (resourceIds.size > 0) {
        const requestedTeamIds = [...candidateTeamIds];
        const requestedResourceIds = [...resourceIds];
        const missing = new Set(resourceIds);
        const resourcesByAudience = new Map<string | null, TeamCredentialResourceCatalogEntryV1[]>();
        const failedTeams = new Set<string>();
        let cursor: string | undefined;
        let includeAccountShares: true | undefined = true;
        try {
          do {
            const outcome = await discoverEntitledTeamCredentialResources({ scope: account.accountLifetime.scope,
              teamIds: requestedTeamIds, resourceIds: requestedResourceIds, includeAccountShares, cursor, signal,
              shouldContinue: account.accountLifetime.isCurrent });
            account.assertCurrent();
            if (outcome.kind !== 'succeeded') { resourcesCurrent = false; break; }
            includeAccountShares = outcome.includeAccountShares;
            if (!cursor && includeAccountShares) resourcesCurrent = true;
            for (const { teamId } of outcome.value.failures) {
              if (teamId !== null) failedTeams.add(teamId);
            }
            for (const resource of outcome.value.resources) {
              if (!resourceIds.has(resource.id) || (resource.teamId !== null && !candidateTeamIds.has(resource.teamId))) continue;
              const audienceResources = resourcesByAudience.get(resource.teamId) ?? [];
              audienceResources.push(resource);
              resourcesByAudience.set(resource.teamId, audienceResources);
              missing.delete(resource.id);
            }
            cursor = outcome.value.nextCursor ?? undefined;
          } while (cursor && missing.size > 0);
        } catch { signal?.throwIfAborted(); resourcesCurrent = false; }
        // Preserve the established candidate order. A failure from a later Team
        // cannot change readiness once the earlier Teams have supplied every binding.
        const unresolved = new Set(resourceIds);
        for (const teamId of [...requestedTeamIds, null]) {
          if (teamId !== null && failedTeams.has(teamId)) resourcesCurrent = false;
          for (const resource of resourcesByAudience.get(teamId) ?? []) {
            resources.push(resource);
            unresolved.delete(resource.id);
          }
          if (unresolved.size === 0) break;
        }
      }
      const routeResources: TeamCredentialResourceCatalogEntryV1[] = [];
      if (teamRoute && !acceptedRouteBinding) {
        const declarationContext = providerDeclarationContext(selectedMachineId, projection);
        const requirements = readAccountAgentProviderRequirements(teamRoute.agentTargetKey, declarationContext);
        const providers = readAccountProviderDeclarations(declarationContext).flatMap(declaration => {
          const parsed = parseProviderContributionIdentityV1(declaration.contributionKey);
          return parsed ? [{ identity: parsed.identity, definition: declaration.definition }] : [];
        });
        const applications = requirements ? projectAgentProviderBrokerApplications({ providers,
          agentTargetKey: teamRoute.agentTargetKey, acceptedProtocols: requirements.acceptsProtocols }) : [];
        if (applications.length > 0) {
          const route = teamRoute;
          let cursor: string | undefined;
          let includeAccountShares: true | undefined = route.teamId === null ? true : undefined;
          try {
            do {
              const outcome = await discoverEntitledTeamCredentialResources({ scope: account.accountLifetime.scope,
                teamIds: route.teamId === null ? [] : [route.teamId], resourceIds: [route.resourceId], applications, includeAccountShares, cursor, signal,
                shouldContinue: account.accountLifetime.isCurrent });
              account.assertCurrent();
              if (outcome.kind !== 'succeeded') break;
              includeAccountShares = outcome.includeAccountShares;
              routeResources.push(...(outcome.value.applicationPages ?? []).flatMap(page =>
                page.resources.filter(resource => resource.id === route.resourceId && resource.teamId === route.teamId)));
              cursor = outcome.value.nextCursor ?? undefined;
            } while (cursor && !routeResources.some(resource => findCurrentTeamCredentialProviderModel(resource, route) !== null));
          } catch { signal?.throwIfAborted(); }
        }
      }
      if (!teamRoute && !acceptedTeamProviderBinding && !disposition?.proposedSelectionV2 && disposition?.contextSelection) {
        const inferredRoutes = resources.flatMap(resource => relevantTeamBindings.flatMap(({ binding }) => (
          resource.id === binding.resourceId && resource.connectedServiceSelections.some(selection =>
            areTeamResourceConnectedServiceSelectionsEqual(selection, binding))
            ? resource.providerModels.filter(candidate => candidate.selection.deliveryMode === binding.deliveryMode
              && candidate.selection.agentTargetKey === disposition.contextSelection?.agentTargetKey
              && candidate.selection.modelId === disposition.contextSelection?.modelId).map(candidate => candidate.selection)
            : []
        )));
        const uniqueRoutes = [...new Map(inferredRoutes.map(route => [JSON.stringify(route), route])).values()];
        teamRoute = uniqueRoutes.length === 1 ? uniqueRoutes[0]! : null;
      }
      const acceptedRouteResource = acceptedRouteBinding
        ? resources.find(resource => resource.id === acceptedRouteBinding.resourceId
          && resource.teamId === acceptedRouteBinding.teamId
          && resource.resourceRevision === acceptedRouteBinding.expectedResourceRevision) ?? null
        : null;
      const projectedRouteResource = teamRoute ? [...routeResources, ...resources].find(resource =>
        findCurrentTeamCredentialProviderModel(resource, teamRoute!) !== null) ?? null : null;
      const routeResource = acceptedRouteResource ?? projectedRouteResource;
      const fallbackBinding = relevantTeamBindings.length === 1 ? relevantTeamBindings[0]!.binding : null;
      const fallbackResource = fallbackBinding ? resources.find(resource => resource.id === fallbackBinding.resourceId
        && resource.connectedServiceSelections.some(selection =>
          areTeamResourceConnectedServiceSelectionsEqual(selection, fallbackBinding))) ?? null : null;
      const fallbackTeamId = candidateTeamIds.size === 1 ? [...candidateTeamIds][0] : undefined;
      const credentialIdentity = teamRoute ? { teamId: teamRoute.teamId, resourceId: teamRoute.resourceId }
        : acceptedTeamProviderBinding && acceptedTeamId !== undefined ? { teamId: acceptedTeamId, resourceId: acceptedTeamProviderBinding.resourceId }
        : fallbackResource ? { teamId: fallbackResource.teamId, resourceId: fallbackResource.id }
        : fallbackBinding && fallbackTeamId ? { teamId: fallbackTeamId, resourceId: fallbackBinding.resourceId } : null;
      let providerRoute: NonNullable<Parameters<typeof buildSessionReadinessViewModel>[0]['selection']>['providerRoute'] = null;
      if (teamRoute) {
        const currentModel = projectedRouteResource ? findCurrentTeamCredentialProviderModel(projectedRouteResource, teamRoute) : null;
        const requirements = readAccountAgentProviderRequirements(teamRoute.agentTargetKey,
          providerDeclarationContext(selectedMachineId, projection));
        const routeCurrent = acceptedRouteResource !== null || currentModel?.availability === 'available';
        const routeReadiness = routeResource
          ? readTeamCredentialDeliveryReadinessV1(routeResource.readiness, teamRoute.deliveryMode) : null;
        credential = { kind: 'team', ...credentialIdentity!,
          readiness: routeCurrent ? routeReadiness : null,
          recoveryAction: routeCurrent ? routeResource?.recoveryAction ?? null : null };
        providerRoute = {
          ready: Boolean(requirements && routeCurrent
            && routeReadiness?.kind === 'available'),
          suppressedConnectedServiceIds: requirements?.authIsolation.suppressConnectedServiceIds ?? [],
          acceptedConnectedServiceIds,
        };
      } else if (credentialIdentity) {
        credential = { kind: 'team', ...credentialIdentity, readiness: null, recoveryAction: null };
      } else if (relevantTeamBindings.length > 0) {
        credential = { kind: 'unknown' };
      }
      selection = { credentialBindings, teamCredentialResources: resources,
        credentialBindingsReady: resourcesCurrent && (relevantTeamBindings.length === 0 || credentialIdentity !== null),
        ...(providerRoute ? { providerRoute } : {}) };
    } else if (routeProviderConnectionId && targetKey && selectedMachineId) {
      const context = providerDeclarationContext(selectedMachineId, await readProjection(selectedMachineId));
      const requirements = readAccountAgentProviderRequirements(targetKey, context);
      // A stopped Session can use the saved connection only if the Account catalog still allows it here.
      const saved = session.active ? null : getProviderCatalogSnapshot(account.accountLifetime.scope)?.catalog;
      const routeReady = requirements !== null && (saved?.status !== 'ready' || findAccountProviderConnectionForAgentV1({
        catalog: { ...saved.catalog, connections: saved.catalog.connections.filter(connection => connection.id === routeProviderConnectionId) },
        definitions: readAccountProviderDeclarations({ kind: 'account', projection: context.projection }),
        machineId: selectedMachineId, machineIsShared: machine?.isShared === true, agentTargetKey: targetKey, agent: requirements,
      }) !== null);
      selection = { credentialBindings, providerRoute: { ready: routeReady,
        suppressedConnectedServiceIds: requirements?.authIsolation.suppressConnectedServiceIds ?? [],
        acceptedConnectedServiceIds: resolveProjectedConnectedAccountServiceKeys(readAccountAgentQualifiedConnectedAccounts(targetKey, context) ?? []) } };
    }
    const model = buildSessionReadinessViewModel({ configured: true, operation, credential,
      credentialRequiredForConversation: Boolean(teamRoute || acceptedTeamProviderBinding || teamBindings.length > 0), machine: { scope: account.accountLifetime.scope,
      selectedMachineId, machine, requireExactSpawnReadiness: true,
      keyAvailable: inventory?.status === 'ready' ? true : 'unknown', rpcAvailable: inventory?.status === 'ready' ? true : 'unknown' },
      agent, selection,
      inventory: inventory ?? { status: 'idle', lastCheckedAt: null }, invocation,
      mayRepairAgent: machine?.access?.role === 'manage' && machine.access.accessState === 'ready' });
    if (operation === 'credential' && credentialPurpose && selectedMachineId
      && (invocation?.level === 'owner' || credentialTeamSelection && invocation?.capabilities.submitAgentInput === true)
      && model.readiness.machine?.status === 'ready') {
      try {
        const credential = await readControllerConnectedAccountReadiness({
          account, machineId: selectedMachineId, machineAccess: machine?.access ?? null,
          purpose: credentialPurpose, credentialTeamSelection, signal,
        });
        if (credential) return { ...result, readiness: composeSessionReadinessV1({ ...model.readiness, credential }) };
      } catch { signal?.throwIfAborted(); account.assertCurrent(); }
    }
    return { ...result, readiness: model.readiness };
}
