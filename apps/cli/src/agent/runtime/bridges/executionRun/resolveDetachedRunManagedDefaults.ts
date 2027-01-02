import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { getBuiltInApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { isPlainRestrictedReviewNewRoundBindingV1, isScopedReviewStartBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { loadManagedSessionDefaultsContextV1, SCOPED_RUN_DEFAULTS_UNAVAILABLE } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { isNativeAutomaticModelSelectionInputV1 } from '@happier-dev/protocol/providers/selection/v1';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2, resolveBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { createPersonalSessionModelSelection, isSessionModelRefSourceBound, projectSessionModelRefToExecutionModelSelection, readSessionModelRefProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import type { ManagedAgentSandboxContext } from '@happier-dev/protocol/teams/managedDefaults';
import { readBackgroundRunAccountsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext, readRunRequesterAuthorization, readScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createCliManagedSessionDefaultsContextLoader } from '@/session/creation/cliManagedSessionDefaultsContext';
import { resolveSessionSpawnManagedDefaults } from '@/session/creation/resolveSessionSpawnManagedDefaults';
import { createAgentPluginAccountSettingsReader } from '@/session/creation/admitAgentAccountSettings';
import { createRequesterPluginSettingsSource } from '@/daemon/sessionEncryption/requesterPluginSettings';
import { withSessionNativeSandbox } from '@/session/shared/sessionCreationCorrespondence';
import { createSpawnConnectedServicesTeamResourceCatalogResolver,
  requireSessionSpawnConnectedServicesPurposeCatalog, withSessionSpawnConnectedServicesDefaultContext } from '@/session/services/spawnConnectedServicesDefaults';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { prepareSessionTeamCredentialLaunch } from '@/daemon/startup/prepareSessionTeamCredentialLaunch';
import type { ExecutionRunManagerStartParams } from './executionRunTypes';
import { createExecutionRunCodedError } from './errors';
import { resolveScopedSessionCredentialRefusal } from '@/daemon/spawn/scopedSessionLaunch';
import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistryTypes';
import { hasConnectedExecutionRunBinding } from './runtime/connectedServicesEnv';
import { assertExecutionRunAgentDefaultChoice } from './runtime/openInputs';
import { resolveExecutionRunRuntimeBackendId } from './backendTargets';
import { isScopedDetachedRunAuthorization } from './requesterScope';

function readManagedSpawnSelections(params: ExecutionRunManagerStartParams) {
  const selectionTarget = params.runnerAgentTarget ?? params.backendTarget;
  assertExecutionRunAgentDefaultChoice(params);
  const agentTarget = parseBackendTargetKeyV2(resolveBackendTargetKeyV2(selectionTarget));
  if (agentTarget.kind !== 'agent') throw createExecutionRunCodedError('target_unavailable', 'Agent target is unavailable');
  const agentId = resolveExecutionRunRuntimeBackendId(selectionTarget);
  let explicitModel: SessionModelSelection | undefined;
  if (params.teamCredentialModel) {
    const { kind: _kind, ...ref } = params.teamCredentialModel;
    explicitModel = { v: 2, updatedAt: 0, ref: { source: 'team_resource', ...ref } };
  } else if (params.modelSelection) {
    explicitModel = createPersonalSessionModelSelection(params.modelSelection, 0);
  } else if (params.modelId) {
    explicitModel = { v: 1, updatedAt: 0, ref: {
      agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId: null, modelId: params.modelId,
    } };
  }
  const spawnSelections = {
    agentTarget,
    ...(params.projectContext ? { projectContext: params.projectContext } : {}),
    ...(params.approvalProfileId === undefined ? {} : { approvalProfileId: params.approvalProfileId }),
    permissionMode: parseAgentPermissionIntentV1Alias(params.permissionMode) ?? undefined,
    ...(explicitModel ? { modelSelection: explicitModel } : {}),
    connectedServicesDefaultServiceIds: params.connectedServicesDefaultServiceIds,
    configuration: withSessionNativeSandbox(params.modelSelection === null || params.teamCredentialModel ? {
      mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0, selectionSource: 'explicit' },
      permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
    } : undefined, params.nativeSandbox),
  } as const;
  return { agentId, agentTarget, spawnSelections };
}

/** A Run adapts its launch vocabulary; Session creation owns defaults and purpose selection. */
export async function resolveDetachedRunManagedDefaults(params: ExecutionRunManagerStartParams, host: Readonly<{
  machineId: string | null;
  sessionProjectKey?: string | null;
  usesBackgroundTaskRunner?: boolean;
  agentSandbox?: Pick<ManagedAgentSandboxContext, 'machineIsolation' | 'machineIsolationPolicy' | 'nativeSandboxAvailable'>;
  engineRegistry?: Pick<ResolvedCliEngineRegistry, 'contributions'>;
}>) {
  const { retainedProjectContext } = params;
  const defaultsUnavailable = () => createExecutionRunCodedError(
    SCOPED_RUN_DEFAULTS_UNAVAILABLE.errorCode, SCOPED_RUN_DEFAULTS_UNAVAILABLE.error,
  );
  const ingressAuthorization = readRunRequesterAuthorization(params.projectLaunchContext?.ingress);
  const authorization = params.requesterExecutionAuthorization ?? ingressAuthorization;

  if (params.sessionId === null && authorization && isScopedDetachedRunAuthorization(authorization)) {
    if (retainedProjectContext) return null;
    const { agentId, agentTarget, spawnSelections } = readManagedSpawnSelections(params);
    const signIns = readScopedRunSignIns(authorization);
    const connectedServices = readBackgroundRunAccountsV1({
      agentTargetKey: buildBackendTargetKeyV2(agentTarget), connectedServices: params.connectedServices,
      connectedServicesDefaultServiceIds: params.connectedServicesDefaultServiceIds,
    }, signIns);
    // Reviews use their own admitted runner rather than the detached Run's requester choices.
    if (isScopedReviewStartBindingV1(authorization.binding) || isPlainRestrictedReviewNewRoundBindingV1(authorization.binding)) {
      return { scoped: true as const, connectedServices,
        leveledSettingsContext: { policyDefaults: getOrganizationPolicySessionDefaults(configuration.organizationPolicy) } };
    }
    if (!signIns?.managedDefaults) throw defaultsUnavailable();
    const resolved = await resolveSessionSpawnManagedDefaults({
      ...spawnSelections, executionTarget: { serverId: authorization.binding.serverIdentityId, machineId: authorization.binding.machineId },
      connectedServices: connectedServices ?? null,
    }, {
      agentId, accountSettings: null, capturedContext: signIns.managedDefaults, deferAgentAccountSettings: true,
      organizationPolicy: configuration.organizationPolicy, ...host.agentSandbox,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    const model = resolved.resolvedModelSelection
      ? projectSessionModelRefToExecutionModelSelection(resolved.resolvedModelSelection.ref)
      : undefined;
    const providerId = model?.modelSelection && readSessionModelRefProviderConnectionId(model.modelSelection);
    if ((resolved.approvalProfileId && !getBuiltInApprovalProfileV1(resolved.approvalProfileId))
      || (model?.teamCredentialModel && !params.teamCredentialModel)
      || (providerId && (!params.modelSelection || readSessionModelRefProviderConnectionId(params.modelSelection) !== providerId))) {
      throw defaultsUnavailable();
    }
    return { ...resolved, childSelection: undefined, modelSelection: model?.modelSelection,
      teamCredentialModel: model?.teamCredentialModel };
  }
  const bootstrap = params.projectLaunchContext?.requester?.bootstrap;
  const requester = readRequesterAccountActionContext(params.sessionId === null ? ingressAuthorization : authorization);
  const transport = params.sessionId === null ? requester : readRequesterAccountActionTransportContext(authorization);
  const credentials = bootstrap?.credentials ?? transport?.credentials ?? params.promptCredentials;
  const scope = credentials?.requesterSessionCredentialScope;
  const serverId = bootstrap?.attribution.serverId ?? scope?.serverId ?? params.requesterWorkAttributionV1?.serverId
    ?? transport?.authorization.binding.serverIdentityId;
  const serverHttpBaseUrl = bootstrap?.serverHttpBaseUrl ?? transport?.serverHttpBaseUrl ?? scope?.serverHttpBaseUrl;
  const machineId = host.machineId ?? bootstrap?.attribution.machineId ?? params.requesterWorkAttributionV1?.machineId;
  if (!credentials || !serverId || !serverHttpBaseUrl) {
    if (!retainedProjectContext && (params.projectContext || host.sessionProjectKey)) throw defaultsUnavailable();
    return null;
  }
  const requesterHome = bootstrap?.homeServerIdentityId && bootstrap.readHomeSessionDefaults
    ? { homeId: bootstrap.homeServerIdentityId, read: bootstrap.readHomeSessionDefaults,
        isCurrent: () => bootstrap.isCurrent(params.signal) }
    : requester?.credentials.token === credentials.token && requester.serverHttpBaseUrl === serverHttpBaseUrl
      && requester.readHomeSessionDefaults
      ? { homeId: requester.authorization.binding.serverIdentityId, read: requester.readHomeSessionDefaults,
          isCurrent: requester.isCurrent }
      : undefined;
  const loader = createCliManagedSessionDefaultsContextLoader({ credentials, serverId, serverHttpBaseUrl, requesterHome,
    ...(transport && params.sessionId !== null ? {
      serverIdentityId: transport.authorization.binding.serverIdentityId,
      context: { externalActionExecutionAuthorization: authorization },
    } : {}),
    ...(params.signal ? { signal: params.signal } : {}) });
  if (retainedProjectContext) {
    // A fresh round can read current recovery settings without reselecting its runner.
    const { context } = await loadManagedSessionDefaultsContextV1({
      ...retainedProjectContext, policyDefaults: getOrganizationPolicySessionDefaults(configuration.organizationPolicy),
    }, loader);
    return { leveledSettingsContext: context, connectedServices: undefined };
  }
  if (!machineId) {
    if (params.projectContext || host.sessionProjectKey) throw defaultsUnavailable();
    return null;
  }
  const { agentId, agentTarget, spawnSelections } = readManagedSpawnSelections(params);
  const accountSettingsContext = bootstrap?.accountSettingsContext ?? requester?.accountSettingsContext;
  const operationContext = bootstrap?.savedSecretOperationContext ?? requester?.savedSecretOperationContext;
  // The person's own device names the account of a Run on another person's computer, which can't look up their default.
  const connectedServices = readBackgroundRunAccountsV1({ agentTargetKey: buildBackendTargetKeyV2(agentTarget),
    connectedServices: params.connectedServices, connectedServicesDefaultServiceIds: params.connectedServicesDefaultServiceIds }, transport?.runSignIns);
  const projectContext = spawnSelections.projectContext ?? (host.sessionProjectKey
    ? { projectRef: { serverId, projectKey: host.sessionProjectKey } } : undefined);
  const home = createAccountServerActionDeps({ credentials, token: credentials.token, serverId, serverHttpBaseUrl });
  const accountId = readAccountIdFromToken(credentials.token);
  const admitsBrokeredPurpose = params.sessionId === null && !operationContext?.settingsWithheld;
  return runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
    const resolved = await resolveSessionSpawnManagedDefaults({
      ...spawnSelections, projectContext, executionTarget: { serverId, machineId },
      ...(connectedServices !== undefined ? { connectedServices } : {}),
    }, {
      agentId, deferAgentAccountSettings: true, requesterSettingsWithheld: operationContext?.settingsWithheld,
      deferBrokeredPurposeDefaults: admitsBrokeredPurpose,
      ...(operationContext && !operationContext.settingsWithheld ? { readPluginAccountSettings: createAgentPluginAccountSettingsReader(
        createRequesterPluginSettingsSource({ bootstrap: { credentials, serverHttpBaseUrl, savedSecretOperationContext: operationContext },
          isCurrent: () => operationContext.isCurrent(params.signal), signal: params.signal }), params.signal) } : {}),
      // Another person's encrypted Settings and accounts stay closed here; their own device named what this Run uses.
      accountSettings: operationContext?.settingsWithheld ? null : accountSettingsContext?.rawSettings ?? accountSettingsContext?.settings ?? params.accountSettings,
      rawAccountSettings: operationContext?.settingsWithheld ? undefined
        : accountSettingsContext?.rawSettings ?? (params.sessionId === null ? undefined : params.accountSettings ?? undefined),
      purposeCatalog: accountSettingsContext?.connectedPurposeCatalog,
      ...(!operationContext?.settingsWithheld && !(params.modelSelection && 'source' in params.modelSelection) ? { readPurposeCatalog: () => operationContext
        ? requireSessionSpawnConnectedServicesPurposeCatalog({ credentials, operationContext, signal: params.signal })
        : withSessionSpawnConnectedServicesDefaultContext({ credentials, signal: params.signal }, context => context.purposeCatalog),
      } : {}),
      organizationPolicy: configuration.organizationPolicy,
      ...host.agentSandbox,
      readPersonalDefaults: loader.readPersonalDefaults, readSource: loader.readSource,
      readTeam: loader.readTeam, readHome: loader.readHome,
      ...(accountId && home.homeDomainAction ? { resolveTeamCredentialResourceCatalog:
        createSpawnConnectedServicesTeamResourceCatalogResolver({ homeDomainAction: home.homeDomainAction, serverId, accountId }) } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    });
    let modelSelection = host.usesBackgroundTaskRunner ? spawnSelections.modelSelection : resolved.resolvedModelSelection;
    let admittedConnectedServices = resolved.connectedServices;
    if (admitsBrokeredPurpose && Object.values(resolved.connectedServices.bindingsByServiceId).some(
      binding => binding.source === 'team_resource' && binding.deliveryMode === 'brokered',
    )) {
      // Session admission turns the chosen service into a current, exact model for Run preparation and retention.
      const modelForAdmission = modelSelection && (isSessionModelRefSourceBound(modelSelection.ref)
        || !isNativeAutomaticModelSelectionInputV1(modelSelection.ref)) ? modelSelection : undefined;
      const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
      const { options } = await prepareSessionTeamCredentialLaunch({
        options: { directory: params.cwd ?? process.cwd(), connectedServices: resolved.connectedServices,
          teamCredentialBindings: host.usesBackgroundTaskRunner
            ? resolved.teamCredentialBindings?.filter(binding => binding.slot.kind !== 'provider_model')
            : resolved.teamCredentialBindings,
          modelSelection: modelForAdmission },
        agentId, agentTargetKey: buildBackendTargetKeyV2(agentTarget), executionMachineId: machineId,
        lease, homeDomainAction: home.homeDomainAction, privateLabelOpen: home.privateLabelOpen, signal: params.signal,
      }).finally(() => lease.release());
      modelSelection = options.modelSelection ?? modelSelection;
      admittedConnectedServices = ConnectedServiceBindingsV2Schema.parse(options.connectedServices);
    }
    const model = modelSelection ? projectSessionModelRefToExecutionModelSelection(modelSelection.ref) : undefined;
    // The guest's own default can't be looked up here, so a start that names no sign-in for its Agent says so.
    if (operationContext?.settingsWithheld && host.engineRegistry
      && !(resolved.connectedServices && hasConnectedExecutionRunBinding(resolved.connectedServices))) {
      const { contributions } = host.engineRegistry;
      // An Agent the person set up themselves is addressed by its own id; its declaration is the shared one.
      const declaredAgentId = readAgentRoutingIdForContributionIdentity(
        indexAgentRoutingIdsByContributionIdentity([...contributions.agentDefinitionsById.values()]), agentTarget.identity) ?? agentId;
      // Whether an Agent signs in by itself or has a home of its own, only its running plugin says.
      const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
      const refusal = await resolveScopedSessionCredentialRefusal({ agentId: declaredAgentId, registry: lease.registry,
        connectedServices: undefined, teamCredentialBindings: undefined, environmentVariables: {},
        suppliedProvider: model?.teamCredentialModel !== undefined
          || Boolean(model?.modelSelection && readSessionModelRefProviderConnectionId(model.modelSelection)), grantedSecrets: params.secretReferenceOverlay, startsSession: true })
        .finally(() => lease.release());
      if (refusal) throw createExecutionRunCodedError(refusal.errorCode, refusal.errorMessage);
    }
    return { ...resolved, connectedServices: admittedConnectedServices, childSelection: undefined, modelSelection: model?.modelSelection,
      teamCredentialModel: model?.teamCredentialModel };
  });
}
