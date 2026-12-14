import { DEFAULT_AGENT_ID } from '@happier-dev/protocol/agents/defaultAgent';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readHostAdmittedReviewedChildRoleV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { isAgentCaller } from '@happier-dev/protocol/actions/executor/callerContext';
import { readSessionSpawnConfigurationSource, readSessionSpawnModelChoice } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { loadManagedSessionDefaultsContextV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildManagedSessionDefaultsContext, resolveManagedSessionDefaults } from '@happier-dev/protocol/teams/managedDefaults';
import { listAgentExecutionTargetsV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { resolveSessionModelSelectionInputRefV1 } from '@happier-dev/protocol/providers/model-selection';
import { SessionSpawnNewActionInputV2Schema, admitSessionSpawnNewActionInputV2, type SessionSpawnNewActionAuthoringInputV2,
  captureSessionSpawnMultiProviderPoolV1, couldUseMultiProviderPoolOnSessionSpawnV2, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { resolveCatalogAgentConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { resolveConnectedServicesLaunchAuthWithInventory } from '@happier-dev/protocol/connect/resolveConnectedServicesLaunchAuthV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { readActiveMachineId, readRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readRequesterAccountActionContext, resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { CliActionDepsParams } from '@/session/actions/cliActionDeps/types';
import { canReadPrivateSessionDefaults, createCliManagedSessionDefaultsContextLoader, sessionCreationAccountSettingsContext, sessionCreationPoolAuthoring, type CliSessionCreationDefaults } from './cliManagedSessionDefaultsContext';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createRequesterSettingsUnavailableError } from '@/settings/secrets/savedSecretOperationContext';
import { readSessionSpawnMemberDefaults } from './readSessionSpawnMemberDefaults';
import { readSessionCreationAgentTarget, type ReadMachineAgentProjection } from './resolveSessionCreationAgentTarget';
import { prepareOriginalAccountManagedPresetAcquire } from '@/api/managedPresetOrigination';
import { isManagedPresetAcquireInputV1, type ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedControllerAccessV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

function unavailable(reason: string): never {
  throw createActionExecuteFailureError({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
    details: { reason }, effectAttempted: false });
}

function readDefaultSessionAgentTarget() {
  const identity = readAgentCatalogSnapshot({ agentId: DEFAULT_AGENT_ID }).agentDefinitionsById.get(DEFAULT_AGENT_ID)?.identity;
  return identity ? listAgentExecutionTargetsV1(identity)[0] : undefined;
}

/** Settle authored launch auth with the inventory transport of the original requester. */
export async function resolveSessionSpawnConnectedServices(
  input: Pick<SessionSpawnNewActionAuthoringInputV2, 'connectedServicesAuthIntent'>,
  agentId: string,
  listInventory: NonNullable<ActionExecutorDeps['spawnConnectedServicesList']>,
  supportedServiceIds: readonly string[] = resolveCatalogAgentConnectedAccountServiceIds(agentId),
) {
  const intent = input.connectedServicesAuthIntent;
  if (!intent) return null;
  return resolveConnectedServicesLaunchAuthWithInventory({
    intent,
    supportedServiceIds,
    listInventory: () => listInventory({ agentId, includeUnavailable: false, includeDefaults: false }),
  });
}

/** Authoring omissions settle here before any Machine or Agent is admitted. */
export function createPrepareSessionSpawnInput(params: CliActionDepsParams, home: Readonly<{
  serverId: string; serverHttpBaseUrl: string;
}>, inventory: Readonly<{
  spawnConnectedServicesList: NonNullable<ActionExecutorDeps['spawnConnectedServicesList']>;
  readMachineAgentProjection?: ReadMachineAgentProjection;
}>): NonNullable<ActionExecutorDeps['prepareSessionSpawnNewInput']> {
  return async (rawInput, context) => {
    const input = SessionSpawnNewActionInputV2Schema.parse(rawInput);
    if (context.sessionCreationDefaults) {
      // The signed originating Action can supply prepared placement with
      // no authored Agent. The effect admits the actual mapped pool Agent.
      const agentTarget = input.agentTarget ?? readDefaultSessionAgentTarget();
      if (!agentTarget) return unavailable('agent_contribution_unavailable');
      const capturedPool = context.sessionCreationDefaults.multiProviderPool;
      const preservePoolAuthoring = capturedPool === undefined ? couldUseMultiProviderPoolOnSessionSpawnV2(input) : capturedPool !== null;
      const defaults: CliSessionCreationDefaults = preservePoolAuthoring
        ? { ...context.sessionCreationDefaults, [sessionCreationPoolAuthoring]: input }
        : context.sessionCreationDefaults;
      return { input: projectSessionSpawnNewActionInputV2(admitSessionSpawnNewActionInputV2({ ...input, agentTarget })), defaults };
    }
    if (!params.credentials) return unavailable('requester_account_unavailable');
    const requester = readRequesterAccountActionContext(context.externalActionExecutionAuthorization);
    // Another person's Machine holds the requester's sealed decision, never their Settings.
    // Author from the admitted facts; a bound private source still refuses at its own owner.
    const settingsWithheld = requester !== null && requester.accountSettingsContext === null;
    const custody = settingsWithheld
      ? { credentials: requester.credentials, operation: requester.savedSecretOperationContext }
      : !context.externalActionExecutionAuthorization && !context.externalActionCredential || requester
      ? resolveRequesterSavedSecretActionCustody({ credentials: params.credentials,
        authorization: context.externalActionExecutionAuthorization, operationContext: params.savedSecretOperationContext })
      : { credentials: params.credentials, operation: undefined };
    const requesterServerHttpBaseUrl = custody.operation?.serverHttpBaseUrl ?? home.serverHttpBaseUrl;
    const retained = readSessionSpawnConfigurationSource(input,
      isAgentCaller(context) ? context.defaultSessionId : undefined) !== 'defaults';
    const couldUsePool = couldUseMultiProviderPoolOnSessionSpawnV2(input);
    const needsPrivateMemberSnapshot = !(retained && !couldUsePool) && canReadPrivateSessionDefaults(custody.credentials, context);
    const memberSnapshotPromise = needsPrivateMemberSnapshot && !custody.operation
      ? runWithServerHttpBaseUrl(requesterServerHttpBaseUrl, () => bootstrapAccountSettingsContext({
        credentials: custody.credentials, mode: 'blocking', publication: 'invocation',
        deps: { applySideEffects: () => undefined }, ...(context.signal ? { signal: context.signal } : {}),
      })).then(
        value => ({ ok: true as const, value }),
        error => ({ ok: false as const, error }),
      )
      : null;
    const captured = retained ? { context: buildManagedSessionDefaultsContext({}), unavailableDefaults: undefined }
      : await loadManagedSessionDefaultsContextV1({ ...input.projectContext,
      primaryTeamId: input.primaryTeamId,
      sharedTeamIds: [...new Set(input.initialAccess?.grants.flatMap(({ subject }) =>
        subject.kind === 'account' ? [] : [subject.teamId]))],
      policyDefaults: getOrganizationPolicySessionDefaults(configuration.organizationPolicy),
    }, createCliManagedSessionDefaultsContextLoader({ credentials: custody.credentials,
      serverId: home.serverId, serverHttpBaseUrl: requesterServerHttpBaseUrl, context,
      serverIdentityId: params.serverIdentityId, externalActionMachineInstallationId: params.externalActionMachineInstallationId,
      externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey,
      ...(context.signal ? { signal: context.signal } : {}) }));
    const agentFallback = input.agentTarget ?? readDefaultSessionAgentTarget();
    if (!agentFallback) return unavailable('agent_contribution_unavailable');
    const authoredPlacement = input.sessionPlacement && input.sessionPlacement.kind !== 'managed'
      ? input.sessionPlacement : input.executionTarget
        ? { kind: 'machine' as const, target: input.executionTarget } : undefined;
    const selected = resolveManagedSessionDefaults({ ...captured.context,
      agentTargetKey: buildBackendTargetKeyV2(agentFallback),
      explicitChoices: {
        ...(input.agentTarget ? { defaultAgentTarget: input.agentTarget } : {}),
        ...(authoredPlacement ? { placement: authoredPlacement } : {}),
      },
    });
    const agentTarget = selected.agentTarget.value ?? agentFallback;
    let executionTarget = input.executionTarget;
    let managedPresetAcquisition: ManagedAcquireInputV1 | undefined;
    let managedPresetControllerAccess: ManagedControllerAccessV1 | undefined;
    if (selected.placement.value?.kind === 'machine') executionTarget = selected.placement.value.target;
    else if (selected.placement.value?.kind === 'preset') {
      const placement = selected.placement.value;
      // Preset acquisition still requires the original requester's private custody.
      // Public defaults reads alone never lend the custodian's bearer to this write.
      const presetCustody = resolveRequesterSavedSecretActionCustody({ credentials: params.credentials,
        authorization: context.externalActionExecutionAuthorization, operationContext: params.savedSecretOperationContext });
      const bound = await prepareOriginalAccountManagedPresetAcquire({ input: { selection: {
        kind: 'preset', homeId: placement.homeId, id: placement.presetId } },
        requestId: context.actionRequestId ?? input.creationKey ?? '', credentials: presetCustody.credentials,
        serverHttpBaseUrl: requesterServerHttpBaseUrl, ...(context.signal ? { signal: context.signal } : {}) });
      if (!bound || bound.kind === 'refused') return unavailable(bound?.code ?? 'controller_unavailable');
      if (!isManagedPresetAcquireInputV1(bound.input) || !bound.input.controller) return unavailable('controller_unavailable');
      managedPresetAcquisition = bound.input;
      managedPresetControllerAccess = bound.controllerAccess;
      executionTarget = { serverId: placement.homeId, machineId: bound.input.controller.machineId };
    }
    if (!executionTarget) {
      const machineId = params.explicitMachineId ?? params.sessionSpawnDirectTargetTransport?.machineId
        ?? await readRegisteredMachineId(params.serverId ?? configuration.activeServerId,
          readAccountIdFromToken(custody.credentials.token)) ?? await readActiveMachineId();
      if (!machineId) return unavailable('machine_target_unavailable');
      executionTarget = { serverId: home.serverId, machineId };
    }
    // When multi-provider pool cannot apply, remote Machine agent projection does
    // not depend on memberSnapshot; overlap it with the Account settings fetch.
    const prefetchedAgentPromise = !couldUsePool
      ? readSessionCreationAgentTarget({ agentTarget, executionTarget, context,
          localMachineId: params.sessionSpawnDirectTargetTransport?.machineId ?? params.machineActionDirectTargetTransport?.machineId,
          readMachineAgentProjection: inventory.readMachineAgentProjection,
        })
      : null;
    void prefetchedAgentPromise?.catch(() => undefined);
    // When multi-provider pool cannot apply, connected-services inventory depends
    // only on the resolved Agent target, not on memberSnapshot; overlap it too.
    const prefetchedConnectedServicesPromise = prefetchedAgentPromise && input.connectedServicesAuthIntent
      ? prefetchedAgentPromise.then((agent) => agent
          ? resolveSessionSpawnConnectedServices(
              { connectedServicesAuthIntent: input.connectedServicesAuthIntent },
              agent.agentId,
              (args) => inventory.spawnConnectedServicesList(args, context),
              agent.connectedAccountServiceIds,
            )
          : null)
      : null;
    void prefetchedConnectedServicesPromise?.catch(() => undefined);
    const memberDefaultsUnavailable = settingsWithheld && needsPrivateMemberSnapshot
      ? parseActionExecuteFailure(createRequesterSettingsUnavailableError('requester_account_settings')) : null;
    let memberSnapshot = !needsPrivateMemberSnapshot || settingsWithheld ? null
      : custody.operation ? custody.operation.readSnapshot() : null;
    if (memberSnapshotPromise) {
      const settled = await memberSnapshotPromise;
      if (!settled.ok) throw settled.error;
      memberSnapshot = settled.value;
    }
    if ((!retained || couldUsePool) && custody.operation && !memberSnapshot && !settingsWithheld) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'permission_denied', error: 'permission_denied', effectAttempted: false });
    }
    // The effect admits the actual mapped Agent when authoring can use a pool.
    const multiProviderPool = captureSessionSpawnMultiProviderPoolV1(input, memberSnapshot?.settings);
    if (multiProviderPool === undefined) return unavailable('multi_provider_pool_unavailable');
    const mayUsePool = multiProviderPool !== null;
    const resolvedAgent = mayUsePool
      ? null
      : prefetchedAgentPromise !== null
        ? await prefetchedAgentPromise
        : await readSessionCreationAgentTarget({ agentTarget, executionTarget, context,
            localMachineId: params.sessionSpawnDirectTargetTransport?.machineId ?? params.machineActionDirectTargetTransport?.machineId,
            readMachineAgentProjection: inventory.readMachineAgentProjection,
          });
    if (!mayUsePool && !resolvedAgent) return unavailable('agent_contribution_unavailable');
    const completeContext = buildManagedSessionDefaultsContext({ context: captured.context,
      ...(memberSnapshot && resolvedAgent ? { memberDefaults: readSessionSpawnMemberDefaults(agentTarget, {
        agentId: resolvedAgent.agentId, accountSettings: memberSnapshot.settings,
        purposeCatalog: memberSnapshot.connectedPurposeCatalog,
      }) } : {}),
    });
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const selectedDefaults = resolveManagedSessionDefaults({ ...completeContext,
      agentTargetKey,
    });
    const selectedModel = selectedDefaults.model.value;
    const { modelSelectionInput, connectedServicesAuthIntent, ...authoredInput } = input;
    const modelSelectionRef = modelSelectionInput ? resolveSessionModelSelectionInputRefV1({
      agentTargetKey,
      providerConnectionId: modelSelectionInput.providerConnectionId ?? null,
      modelId: modelSelectionInput.modelId,
    }) : undefined;
    const sessionConfiguration = modelSelectionInput && modelSelectionRef === null ? {
      ...input.configuration,
      mode: input.configuration?.mode ?? { value: null, updatedAtMs: modelSelectionInput.updatedAt },
      permissionIntent: input.configuration?.permissionIntent ?? { value: null, updatedAtMs: modelSelectionInput.updatedAt },
      options: input.configuration?.options ?? {},
      model: { value: null, updatedAtMs: modelSelectionInput.updatedAt, selectionSource: 'explicit' as const },
    } : input.configuration;
    const connectedServices = connectedServicesAuthIntent && resolvedAgent
      ? prefetchedConnectedServicesPromise !== null
        ? await prefetchedConnectedServicesPromise
        : await resolveSessionSpawnConnectedServices({ connectedServicesAuthIntent }, resolvedAgent.agentId,
          args => inventory.spawnConnectedServicesList(args, context), resolvedAgent.connectedAccountServiceIds)
      : null;
    // The reviewed child already names this Machine in executionTarget. Keep
    // its operand intact when defaults only repeat that same explicit choice.
    const retainsReviewedMachineTarget = selected.placement.source === 'explicit' && !input.sessionPlacement
      && readHostAdmittedReviewedChildRoleV1(context, SESSION_SPAWN_NEW_ACTION_ID_V1, input) !== null;
    const exactInput = admitSessionSpawnNewActionInputV2({ ...authoredInput, executionTarget, agentTarget,
      ...(selected.placement.source === 'explicit' && input.sessionPlacement
        ? { sessionPlacement: input.sessionPlacement }
        : selected.placement.value && !retainsReviewedMachineTarget ? { sessionPlacement: selected.placement.value } : {}),
      // A signed Machine request must carry the requester's resolved model
      // choice just as it carries its resolved Agent and placement. Leaving a
      // Team resource model in the private defaults context makes the receiver
      // resolve a different provider/runtime tuple from an explicit request.
      ...(!modelSelectionInput && readSessionSpawnModelChoice(input, agentTarget) === undefined
        && selectedModel
        ? { modelSelection: selectedModel } : {}),
      ...(modelSelectionInput && modelSelectionRef ? { modelSelection: { v: 1, ref: modelSelectionRef, updatedAt: modelSelectionInput.updatedAt } } : {}),
      ...(sessionConfiguration ? { configuration: sessionConfiguration } : {}),
      ...(connectedServices ? { connectedServices } : {}),
    });
    const defaults = { context: completeContext, multiProviderPool,
      ...(selectedDefaults.permissionMode.value ? { defaultPermissionMode: selectedDefaults.permissionMode.value } : {}),
      ...(memberSnapshot ? { [sessionCreationAccountSettingsContext]: memberSnapshot } : {}),
      ...(mayUsePool ? { [sessionCreationPoolAuthoring]: input } : {}),
      ...(captured.unavailableDefaults || memberDefaultsUnavailable ? { unavailableDefaults: [
        ...(captured.unavailableDefaults ?? []), ...(memberDefaultsUnavailable ? [memberDefaultsUnavailable] : []),
      ] } : {}),
      ...(managedPresetAcquisition ? { managedPresetAcquisition } : {}),
      ...(managedPresetControllerAccess ? { managedPresetControllerAccess } : {}),
      authoredChoices: { ...(input.executionTarget ? { executionTarget: input.executionTarget } : {}),
        ...(input.sessionPlacement ? { sessionPlacement: input.sessionPlacement } : {}),
        ...(input.agentTarget ? { agentTarget: input.agentTarget } : {}) } } satisfies CliSessionCreationDefaults;
    return { input: projectSessionSpawnNewActionInputV2(exactInput), defaults };
  };
}
