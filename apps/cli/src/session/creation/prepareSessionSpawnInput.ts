import { createSessionStartFolderMissingFailure } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { isFromAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readHostAdmittedReviewedChildRoleV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { isAgentCaller } from '@happier-dev/protocol/actions/executor/callerContext';
import { readSessionSpawnConfigurationSource } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { loadManagedSessionDefaultsContextV1, readWorkspaceProjectLocalCheckoutV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SESSION_MESSAGE_COLLECT_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { buildManagedSessionDefaultsContext, projectLeveledSettingsContextV1, projectStoredAccountLeveledSettingsV1, retainSessionBirthSettingHoldV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { projectDefaultSubagentsListV1 } from '@happier-dev/protocol/sessions/crews/openCrewStartDocumentsV1';
import { ACCOUNT_SETTING_DEFINITIONS } from '@happier-dev/protocol/account/settings/accountSettings';
import { readAccountLocalCheckoutChoiceV1, readProjectLocalCheckoutChoiceV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import { leavesSessionStartToOwnAccountsV1, prepareSessionSpawnStartV1, readSessionStartSetupConnectedAccountsV1, withSessionStartOwnAccountsV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import { readTeamCredentialProviderModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import type { SessionSpawnPresetPlacementV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { SessionSpawnNewMachineActionInputV2Schema, admitSessionSpawnNewActionInputV2, type SessionSpawnNewActionAuthoringInputV2,
  captureSessionSpawnMultiProviderPoolV1, couldUseMultiProviderPoolOnSessionSpawnV2, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { resolveCatalogAgentConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { resolveConnectedServicesLaunchAuthWithInventory } from '@happier-dev/protocol/connect/resolveConnectedServicesLaunchAuthV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { applyDeprecatedSessionStartAliasesForAgent, sessionCreateCliPlanFlag } from '@/cli/sessionStartArgs';
import { hasSessionMcpContext } from '@/mcp/runtime/sessionMcpLocalContext';
import { hasBundledAgentNativeConversationSelector } from '@/plugins/projection/registry/bundledAgentNativeCliOptions';
import { readActiveMachineId, readRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext, resolveRequesterSavedSecretActionCustody, resolveRequesterSessionDefaultsCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readAdmittedSessionStartSettings } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { isOriginalCliActionContext } from '@/session/actions/cliActionDeps/terminalClientActions';
import type { CliActionDepsParams } from '@/session/actions/cliActionDeps/types';
import { canReadPrivateSessionDefaults, createCliManagedSessionDefaultsContextLoader, sessionCreationAccountSettingsContext, sessionCreationAgentTools, sessionCreationLaunchPreset, sessionCreationPoolAuthoring, type CliSessionCreationDefaults } from './cliManagedSessionDefaultsContext';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createRequesterSettingsUnavailableError } from '@/settings/secrets/savedSecretOperationContext';
import { readSessionStartConnectedServiceFacts, readTokenOwnerContext, readUnchosenSessionStartAccounts } from './readSessionStartConnectedServiceFacts';
import { readSessionStartSourceV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';
import { readSessionSpawnMemberDefaults } from './readSessionSpawnMemberDefaults';
import { resolveWorkflowAskSessionConfiguration } from '@/daemon/workflows/sessionStepAsk';
import { readDefaultSessionAgentTarget, readSessionCreationAgentTarget, resolveSessionCreationAgentTarget, type ReadMachineAgentProjection,
  type SessionCreationAgentConnectedAccounts } from './resolveSessionCreationAgentTarget';
import { prepareOriginalAccountManagedPresetAcquire } from '@/api/managedPresetOrigination';
import { isManagedPresetAcquireInputV1, type ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedControllerAccessV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

function unavailable(reason: string): never {
  throw createActionExecuteFailureError({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
    details: { reason }, effectAttempted: false });
}

type ListConnectedServices = NonNullable<ActionExecutorDeps['spawnConnectedServicesList']>;
export type ListSessionSpawnConnectedServices = (
  ...args: [...Parameters<ListConnectedServices>, selectedAgent?: SessionCreationAgentConnectedAccounts]
) => ReturnType<ListConnectedServices>;

/** Settle authored launch auth with the inventory transport of the original requester. */
export async function resolveSessionSpawnConnectedServices(
  input: Pick<SessionSpawnNewActionAuthoringInputV2, 'connectedServicesAuthIntent'>,
  agentId: string,
  listInventory: ListConnectedServices,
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
  spawnConnectedServicesList: ListSessionSpawnConnectedServices;
  readMachineAgentProjection?: ReadMachineAgentProjection;
}>): NonNullable<ActionExecutorDeps['prepareSessionSpawnNewInput']> {
  return async (rawInput, context, requestedDocuments, openProjectStart, openDefaultRoster) => {
    const request = SessionSpawnNewMachineActionInputV2Schema.parse(rawInput);
    const admittedStartSettings = readAdmittedSessionStartSettings(context.externalActionExecutionAuthorization)
      ?? context.admittedSessionBirthSettings;
    const admittedQuietReport = admittedStartSettings?.quietReport ?? params.sessionSpawnBirthContext?.quietReport;
    const admittedSessionMessageCollect = admittedStartSettings?.sessionMessageCollect === undefined
      ? params.sessionSpawnBirthContext?.sessionMessageCollect : admittedStartSettings.sessionMessageCollect;
    const admittedStartSettingsApplied = admittedStartSettings?.startSettingsApplied ?? params.sessionSpawnBirthContext?.startSettingsApplied;
    if (context.sessionCreationDefaults) {
      if (request.fixCheckout) throw createActionExecuteFailureError({ ok: false, effectAttempted: false,
        errorCode: 'session_checkout_choice_unavailable', error: 'session_checkout_choice_unavailable' });
      // The signed originating Action can supply prepared placement with
      // no authored Agent. The effect admits the actual mapped pool Agent.
      const agentTarget = request.agentTarget ?? readDefaultSessionAgentTarget();
      if (!agentTarget) return unavailable('agent_contribution_unavailable');
      const capturedPool = context.sessionCreationDefaults.multiProviderPool;
      const preservePoolAuthoring = capturedPool === undefined ? couldUseMultiProviderPoolOnSessionSpawnV2(request) : capturedPool !== null;
      const defaults: CliSessionCreationDefaults = preservePoolAuthoring || admittedQuietReport || admittedSessionMessageCollect !== undefined || admittedStartSettingsApplied
        ? { ...context.sessionCreationDefaults,
          ...(preservePoolAuthoring ? { [sessionCreationPoolAuthoring]: request } : {}),
          ...(admittedQuietReport ? { quietReport: admittedQuietReport } : {}),
          ...(admittedStartSettingsApplied ? { startSettingsApplied: admittedStartSettingsApplied } : {}),
          ...(admittedSessionMessageCollect !== undefined ? { sessionMessageCollect: admittedSessionMessageCollect } : {}),
          unavailableDefaults: retainSessionBirthSettingHoldV1(
            context.sessionCreationDefaults.unavailableDefaults, admittedQuietReport, admittedSessionMessageCollect,
          ),
        }
        : context.sessionCreationDefaults;
      const triggerAsk = context.workflowTriggerAsk && !context.approvedActionReplay
        ? resolveWorkflowAskSessionConfiguration(resolveSessionCreationAgentTarget(agentTarget) ?? undefined,
            request.agentModeId, request.permissionMode ?? defaults.defaultPermissionMode, request.configuration)
        : undefined;
      return { input: projectSessionSpawnNewActionInputV2(admitSessionSpawnNewActionInputV2({
        ...request, agentTarget, ...triggerAsk,
      })), defaults };
    }
    if (!params.credentials) return unavailable('requester_account_unavailable');
    const requester = readRequesterAccountActionContext(context.externalActionExecutionAuthorization);
    const custody = !context.externalActionExecutionAuthorization && !context.externalActionCredential || requester
      ? resolveRequesterSessionDefaultsCustody({ credentials: params.credentials,
        authorization: context.externalActionExecutionAuthorization, operationContext: params.savedSecretOperationContext })
      : { credentials: params.credentials, operation: undefined, settingsWithheld: false, serverHttpBaseUrl: undefined };
    const { settingsWithheld } = custody;
    const requesterServerHttpBaseUrl = custody.serverHttpBaseUrl ?? home.serverHttpBaseUrl;
    const configurationSource = readSessionSpawnConfigurationSource(
      requestedDocuments?.crewId ? { ...request, crewId: requestedDocuments.crewId } : request,
      isAgentCaller(context) ? context.defaultSessionId : undefined);
    const retained = configurationSource !== 'defaults';
    const retainedCouldUsePool = retained && readSessionStartSetupConnectedAccountsV1(request, requestedDocuments) === undefined
      && couldUseMultiProviderPoolOnSessionSpawnV2(request);
    // A full API token stands for its owner on their own computer, so what the start leaves open is filled as after a click.
    // An encrypted Account's Settings stay closed to it, and an Agent's start keeps to what its Session holds.
    const tokenBinding = context.externalActionExecutionAuthorization?.binding;
    const turn = context.actionRequestAttributionV1;
    const accountId = readAccountIdFromToken(params.credentials.token);
    const anotherAccount = (tokenBinding !== undefined && tokenBinding.accountId !== accountId)
      || isFromAnotherPersonV1(turn, accountId);
    const isLeadAccount = Boolean(accountId) && !anotherAccount;
    const requesterMatchesTurn = turn === undefined || isLeadAccount
      || (tokenBinding !== undefined && tokenBinding.accountId !== accountId && turn.requester?.accountId === tokenBinding.accountId);
    const takesLeadSetup = configurationSource === 'parent';
    const readsLeadDefaults = takesLeadSetup && isLeadAccount && context.defaultSessionId === params.sessionId;
    const policyDefaults = getOrganizationPolicySessionDefaults(configuration.organizationPolicy);
    const tokenOwner = tokenBinding && (!retained || retainedCouldUsePool) && tokenBinding.accountEncryptionMode !== 'e2ee' && !isAgentCaller(context)
      ? await readTokenOwnerContext({ context, credentials: custody.credentials, serverHttpBaseUrl: requesterServerHttpBaseUrl,
        executionMachineId: request.executionTarget?.machineId ?? tokenBinding.machineId,
        externalActionMachineInstallationId: params.externalActionMachineInstallationId,
        externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey }) : null;
    const defaultsReader = tokenOwner ?? context;
    const needsPrivateMemberSnapshot = (!retained || retainedCouldUsePool) && (!takesLeadSetup || requesterMatchesTurn)
      && canReadPrivateSessionDefaults(custody.credentials, defaultsReader);
    const readsOwnWorkSettings = readsLeadDefaults && canReadPrivateSessionDefaults(custody.credentials, defaultsReader);
    const memberSnapshotPromise = (needsPrivateMemberSnapshot || readsOwnWorkSettings) && !custody.operation && !settingsWithheld
      ? runWithServerHttpBaseUrl(requesterServerHttpBaseUrl, () => bootstrapAccountSettingsContext({
        credentials: custody.credentials, mode: 'blocking', publication: 'invocation',
        deps: { applySideEffects: () => undefined }, ...(context.signal ? { signal: context.signal } : {}),
      })).then(
        value => ({ ok: true as const, value }),
        error => ({ ok: false as const, error }),
      )
      : null;
    const defaultsLoader = retained && !(takesLeadSetup && anotherAccount) ? undefined : createCliManagedSessionDefaultsContextLoader({ credentials: custody.credentials,
      serverId: home.serverId, serverHttpBaseUrl: requesterServerHttpBaseUrl, context: defaultsReader,
      serverIdentityId: params.serverIdentityId, externalActionMachineInstallationId: params.externalActionMachineInstallationId,
      externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey,
      ...(context.signal ? { signal: context.signal } : {}) });
    const leadDefaults = readsLeadDefaults ? await params.readCurrentSessionManagedDefaults?.() : undefined;
    const captured = leadDefaults || !defaultsLoader
      ? { context: buildManagedSessionDefaultsContext({ context: leadDefaults, policy: policyDefaults }),
          unavailableDefaults: undefined, source: null, teamName: undefined }
      : await loadManagedSessionDefaultsContextV1(takesLeadSetup ? { policyDefaults } : {
          ...request.projectContext,
          primaryTeamId: request.primaryTeamId,
          sharedTeamIds: [...new Set(request.initialAccess?.grants.flatMap(({ subject }) =>
            subject.kind === 'account' ? [] : [subject.teamId]))],
          policyDefaults,
        }, defaultsLoader);
    const managed = takesLeadSetup ? projectLeveledSettingsContextV1(captured.context) : captured.context;
    const projectStart = retained ? undefined : await openProjectStart?.(captured.context);
    let input = projectStart?.input ?? request;
    const documents = projectStart?.documents ?? requestedDocuments;
    const connectedSetup = readSessionStartSetupConnectedAccountsV1(input, documents);
    const couldUsePool = retained ? retainedCouldUsePool : connectedSetup === undefined && couldUseMultiProviderPoolOnSessionSpawnV2(input);
    const fallback = readDefaultSessionAgentTarget();
    const botSettings = context.agentStartContext?.botSettings;
    const startFacts = { managed,
      ...(botSettings ? { nearerSettings: [{ source: 'bot' as const, settings: botSettings }] } : {}),
      routingFor: () => undefined, deferredRouting: true,
      ...(fallback ? { accountTarget: { target: fallback, key: buildBackendTargetKeyV2(fallback) } } : {}) };
    let selected = prepareSessionSpawnStartV1(input, { ...startFacts, documents });
    if (!selected.ok) throw createActionExecuteFailureError({ ok: false, errorCode: selected.refusal.code,
      error: selected.refusal.code, details: selected.refusal, effectAttempted: false });
    const agentTarget = selected.agentTarget;
    if (!agentTarget) return unavailable('agent_contribution_unavailable');
    const proposedTarget = { target: agentTarget, key: buildBackendTargetKeyV2(agentTarget) };
    let executionTarget = input.executionTarget;
    let managedPresetAcquisition: ManagedAcquireInputV1 | undefined;
    let managedPresetControllerAccess: ManagedControllerAccessV1 | undefined;
    if (selected.placement.value?.kind === 'machine') executionTarget = selected.placement.value.target;
    else if (selected.placement.value?.kind === 'preset') {
      const placement: SessionSpawnPresetPlacementV1 = selected.placement.value;
      // Preset acquisition still requires the original requester's private custody.
      // Public defaults reads alone never lend the custodian's bearer to this write.
      const presetCustody = resolveRequesterSavedSecretActionCustody({ credentials: params.credentials,
        authorization: context.externalActionExecutionAuthorization, operationContext: params.savedSecretOperationContext });
      const bound = await prepareOriginalAccountManagedPresetAcquire({ input: { selection: {
        kind: 'preset', homeId: placement.homeId, id: placement.presetId,
        ...(placement.poolId ? { poolId: placement.poolId } : {}) } },
        requestId: context.actionRequestId ?? input.creationKey ?? '', credentials: presetCustody.credentials,
        serverHttpBaseUrl: requesterServerHttpBaseUrl, ...(context.signal ? { signal: context.signal } : {}) });
      if (!bound || bound.kind === 'refused') return unavailable(bound?.code ?? 'controller_unavailable');
      if (!isManagedPresetAcquireInputV1(bound.input)) return unavailable('controller_unavailable');
      managedPresetAcquisition = bound.input;
      managedPresetControllerAccess = bound.controllerAccess;
      // Without a managing computer the Home makes the new one, or says why not. This caller's own computer asks for it.
      executionTarget = bound.input.controller
        ? { serverId: placement.homeId, machineId: bound.input.controller.machineId } : undefined;
    }
    if (!executionTarget) {
      if (!managedPresetAcquisition && input.discussionParticipant && input.crewId && input.crewRowId) return unavailable('machine_target_unavailable');
      let machineId = params.explicitMachineId ?? params.sessionSpawnDirectTargetTransport?.machineId
        ?? await readRegisteredMachineId(params.serverId ?? configuration.activeServerId,
          readAccountIdFromToken(custody.credentials.token)) ?? await readActiveMachineId();
      if (!machineId && isOriginalCliActionContext(context) && canReadPrivateSessionDefaults(custody.credentials, context)) {
        // A standalone terminal without a local Machine still has its Account's existing selector.
        const { resolveCurrentAccountMachineTarget } = await import('@/api/machine/resolveCurrentAccountMachineTarget');
        const selection = await resolveCurrentAccountMachineTarget({ token: custody.credentials.token, allowSoleInactiveMachine: true,
          serverHttpBaseUrl: requesterServerHttpBaseUrl, ...(context.signal ? { signal: context.signal } : {}) });
        if (selection.kind === 'selection_required') {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'machine_selection_required',
            error: 'Select a Machine with --machine-id.', details: { candidates: selection.candidates.map(candidate => candidate.machineId) },
            effectAttempted: false });
        }
        if (selection.kind === 'unavailable') {
          throw createActionExecuteFailureError({ ok: false, errorCode: selection.code, error: selection.message,
            details: selection.details, effectAttempted: false });
        }
        machineId = selection.target.machineId;
      }
      if (!machineId) return unavailable('machine_target_unavailable');
      // A signed preset is one of this Home, by the Home's own id and not this computer's name for it.
      executionTarget = { serverId: managedPresetAcquisition?.selection.homeId ?? home.serverId, machineId };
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
    const prefetchedAuthIntent = input.connectedServicesAuthIntent;
    const prefetchedConnectedServicesPromise = prefetchedAgentPromise && prefetchedAuthIntent
      ? prefetchedAgentPromise.then((agent) => agent
          ? resolveSessionSpawnConnectedServices(
              { connectedServicesAuthIntent: prefetchedAuthIntent },
              agent.agentId,
              (args) => inventory.spawnConnectedServicesList(args, context, agent),
              agent.connectedAccountServiceIds,
            )
          : null)
      : null;
    void prefetchedConnectedServicesPromise?.catch(() => undefined);
    const memberDefaultsUnavailable = settingsWithheld && needsPrivateMemberSnapshot
      ? parseActionExecuteFailure(createRequesterSettingsUnavailableError('requester_account_settings')) : null;
    let snapshot = (needsPrivateMemberSnapshot || readsOwnWorkSettings) && custody.operation
      ? custody.operation.readSnapshot() : null;
    if (memberSnapshotPromise) {
      const settled = await memberSnapshotPromise;
      if (!settled.ok) throw settled.error;
      // A default can move the start to another computer, where the token doesn't stand for its owner.
      snapshot = tokenOwner && executionTarget.machineId !== tokenBinding?.machineId ? null : settled.value;
    }
    const memberSnapshot = needsPrivateMemberSnapshot ? snapshot : null;
    if ((!retained || couldUsePool) && custody.operation && !memberSnapshot) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'permission_denied', error: 'permission_denied', effectAttempted: false });
    }
    // The effect admits the actual mapped Agent when authoring can use a pool.
    const multiProviderPool = couldUsePool ? captureSessionSpawnMultiProviderPoolV1(input, memberSnapshot?.settings) : null;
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
    if (sessionCreateCliPlanFlag in context) {
      const mode = applyDeprecatedSessionStartAliasesForAgent({
        descriptor: resolvedAgent?.sessionModeDescriptor ?? null,
        permissionMode: request.permissionMode,
        permissionModeUpdatedAt: undefined,
        sessionModeId: request.agentModeId,
        sessionModeUpdatedAt: undefined,
        credentialProvenance: params.credentials.credentialProvenance,
        agentShell: hasSessionMcpContext(),
        hasRequesterSessionCredentialScope: params.credentials.requesterSessionCredentialScope !== undefined,
        resume: resolvedAgent && input.agentArgs
          ? hasBundledAgentNativeConversationSelector(resolvedAgent.agentId, input.agentArgs)
          : false,
      });
      if (mode.permissionMode !== request.permissionMode) {
        input = { ...input, permissionMode: undefined, agentModeId: mode.sessionModeId };
        // Finish with the resolved Agent and the effective authored fields, so inherited
        // permissions and their provenance can settle before the request is signed.
        selected = prepareSessionSpawnStartV1(input, { ...startFacts, documents });
        if (!selected.ok) throw createActionExecuteFailureError({ ok: false, errorCode: selected.refusal.code,
          error: selected.refusal.code, details: selected.refusal, effectAttempted: false });
      }
    }
    // A Session that takes its lead's setup can still use the requester's own work settings.
    const readOwnSettings = () => readRequesterAccountActionTransportContext(context.externalActionExecutionAuthorization)?.readAccountSettings?.(context.signal);
    const rawOwnSettings = (retained && !takesLeadSetup) || memberSnapshot ? undefined
      : snapshot?.rawSettings ?? (requesterMatchesTurn ? await readOwnSettings() ?? undefined : undefined);
    // Retained configuration skips defaults reads. A new Session still takes its
    // own Collect preference from the starting Account's opened Settings.
    const ownWorkSettings = memberSnapshot && resolvedAgent ? undefined : retained && !takesLeadSetup
      ? projectStoredAccountLeveledSettingsV1(
          requesterMatchesTurn ? custody.operation?.readCapturedRawSettings() : undefined, [SESSION_MESSAGE_COLLECT_SETTING_ID],
        )
      : projectStoredAccountLeveledSettingsV1(memberSnapshot?.rawSettings ?? rawOwnSettings);
    const savedProjectCheckout = input.fixCheckout && input.directory?.kind === 'path'
      ? await readWorkspaceProjectLocalCheckoutV1({ ...executionTarget, checkoutRootPath: input.directory.path }, defaultsLoader)
      : undefined;
    context.signal?.throwIfAborted();
    const savedAccountSettings = snapshot?.rawSettings ?? rawOwnSettings;
    const savedAccountCheckout = savedAccountSettings?.newSessionDefaultCheckoutModeV1;
    const accountCheckout = input.fixCheckout && savedAccountCheckout !== undefined
      ? ACCOUNT_SETTING_DEFINITIONS.newSessionDefaultCheckoutModeV1.mutationSchema.safeParse(savedAccountCheckout)
      : undefined;
    const checkoutFacts = input.fixCheckout ? {
      projectCheckout: savedProjectCheckout === null ? null : readProjectLocalCheckoutChoiceV1(savedProjectCheckout),
      accountCheckout: !savedAccountSettings || accountCheckout?.success === false
        ? null : readAccountLocalCheckoutChoiceV1(accountCheckout?.data),
    } : {};
    const completeContext = buildManagedSessionDefaultsContext({
      context: managed,
      creationMachineApprovalProfileId: memberSnapshot?.settings.actionsSettingsV1.machineApprovalProfiles?.[executionTarget.machineId],
      ...(memberSnapshot && resolvedAgent ? { memberDefaults: readSessionSpawnMemberDefaults(agentTarget, {
        agentId: resolvedAgent.agentId, sessionSource: readSessionStartSourceV1(input), accountSettings: memberSnapshot.settings,
        rawAccountSettings: memberSnapshot.rawSettings,
        purposeCatalog: memberSnapshot.connectedPurposeCatalog,
      }) } : ownWorkSettings ? { memberDefaults: { settings: ownWorkSettings } } : {}),
    });
    const accountRead = { overrides: input, agentId: resolvedAgent?.agentId ?? '',
      credentials: custody.credentials, operationContext: custody.operation, purposeCatalog: memberSnapshot?.connectedPurposeCatalog,
      // Only this computer's own Home connection tells when its reads can be asked again.
      homeReadConnection: requesterServerHttpBaseUrl === home.serverHttpBaseUrl ? params.workflowHomeReadConnection : undefined,
      context: tokenOwner && memberSnapshot ? tokenOwner : context, executionMachineId: executionTarget.machineId, serverId: home.serverId, serverHttpBaseUrl: requesterServerHttpBaseUrl,
      serverIdentityId: params.serverIdentityId, externalActionMachineInstallationId: params.externalActionMachineInstallationId,
      externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey };
    const setupConnectedServiceFacts = connectedSetup === undefined || !resolvedAgent ? undefined
      : await readSessionStartConnectedServiceFacts({ ...accountRead, choices: connectedSetup });
    const completion = { ...checkoutFacts, admittedQuietReport, admittedSessionMessageCollect, admittedStartSettingsApplied, member: {
      memberDefaults: completeContext.memberDefaults, memberApprovalProfileSource: completeContext.memberApprovalProfileSource,
    }, selectedTarget: { ...proposedTarget, ...(resolvedAgent ? { routingId: resolvedAgent.agentId } : {}) } };
    let decision = selected.complete({ ...completion, setupConnectedServiceFacts });
    // An Agent's start holds no member defaults of its person, so their saved accounts come in here. A Team's model
    // goes first, and so does an account of the Project, Team or Home. A Preset alone reads none of those three.
    if (decision.ok && resolvedAgent && !memberSnapshot && leavesSessionStartToOwnAccountsV1(input, documents, agentTarget)
      && !decision.managed.connectedServices.some(({ value }) => value)
      && !readTeamCredentialProviderModelSelection({ modelSelection: decision.fields.modelSelection,
        teamCredentialBindings: input.teamCredentialBindings })) {
      const own = await readUnchosenSessionStartAccounts(accountRead);
      const started = own && prepareSessionSpawnStartV1(input, { ...startFacts, documents: withSessionStartOwnAccountsV1(documents, own.choices) });
      if (own && started?.ok) decision = started.complete({ ...completion, setupConnectedServiceFacts: own.facts,
        admittedQuietReport: decision.quietReport, admittedSessionMessageCollect: decision.sessionMessageCollect,
        admittedStartSettingsApplied: decision.startSettingsApplied ?? {},
        admittedInitialWorkStart: { preferences: decision.input.initialInput?.workStartPreferencesV1 } });
    }
    if (!decision.ok) throw createActionExecuteFailureError({ ok: false, errorCode: decision.refusal.code,
      error: decision.refusal.code, details: decision.refusal, effectAttempted: false });
    if (!decision.input.directory) throw createActionExecuteFailureError(createSessionStartFolderMissingFailure());
    const { connectedServicesAuthIntent, sessionPlacement: _effectivePlacement, ...authoredInput } = decision.input;
    const connectedServices = connectedServicesAuthIntent && resolvedAgent
      ? prefetchedConnectedServicesPromise !== null
        ? await prefetchedConnectedServicesPromise
        : await resolveSessionSpawnConnectedServices({ connectedServicesAuthIntent }, resolvedAgent.agentId,
          args => inventory.spawnConnectedServicesList(args, context, resolvedAgent), resolvedAgent.connectedAccountServiceIds)
      : null;
    // The reviewed child already names this Machine in executionTarget. Keep
    // its operand intact when defaults only repeat that same explicit choice.
    const retainsReviewedMachineTarget = selected.placement.source === 'request' && !input.sessionPlacement
      && readHostAdmittedReviewedChildRoleV1(context, SESSION_SPAWN_NEW_ACTION_ID_V1, input) !== null;
    const triggerAsk = context.workflowTriggerAsk && !context.approvedActionReplay
      ? resolveWorkflowAskSessionConfiguration(resolvedAgent ?? undefined, authoredInput.agentModeId,
          authoredInput.permissionMode ?? decision.fields.permissionMode, authoredInput.configuration)
      : undefined;
    const exactInput = admitSessionSpawnNewActionInputV2({ ...authoredInput, ...triggerAsk, executionTarget,
      ...(selected.placement.source === 'request' && input.sessionPlacement
        ? { sessionPlacement: input.sessionPlacement }
        : selected.placement.value && !retainsReviewedMachineTarget ? { sessionPlacement: selected.placement.value } : {}),
      ...(connectedServices ? { connectedServices } : {}),
    });
    const startProvenance = context.sessionStartBaseProvenance
      ? { ...decision.provenance, base: context.sessionStartBaseProvenance }
      : decision.provenance;
    const unavailableDefaults = retainSessionBirthSettingHoldV1(memberDefaultsUnavailable
      ? [...captured.unavailableDefaults ?? [], memberDefaultsUnavailable] : captured.unavailableDefaults,
      decision.quietReport, decision.sessionMessageCollect);
    const defaults = { context: completeContext, multiProviderPool, startProvenance,
      startSettingsApplied: decision.startSettingsApplied ?? {}, quietReport: decision.quietReport, sessionMessageCollect: decision.sessionMessageCollect,
      ...(decision.managed?.nearerSettings.length ? { nearerSettings: decision.managed.nearerSettings } : {}),
      ...(decision.fields.permissionMode ? { defaultPermissionMode: decision.fields.permissionMode } : {}),
      ...(memberSnapshot ? { [sessionCreationAccountSettingsContext]: memberSnapshot } : {}),
      ...(documents?.preset ? { [sessionCreationLaunchPreset]: documents.preset } : {}),
      ...(resolvedAgent ? { [sessionCreationAgentTools]: { agentId: resolvedAgent.agentId, toolDelivery: resolvedAgent.toolDelivery } } : {}),
      ...(mayUsePool ? { [sessionCreationPoolAuthoring]: (documents?.crewId || input.crewRowId)
        && documents?.row?.capabilitySelection !== undefined
        ? { ...input, capabilitySelection: decision.fields.capabilitySelection ?? undefined } : input } : {}),
      ...(unavailableDefaults ? { unavailableDefaults } : {}),
      ...(managedPresetAcquisition ? { managedPresetAcquisition } : {}),
      ...(managedPresetControllerAccess ? { managedPresetControllerAccess } : {}),
      authoredChoices: { ...(input.executionTarget ? { executionTarget: input.executionTarget } : {}),
        ...(input.sessionPlacement ? { sessionPlacement: input.sessionPlacement } : {}),
        ...(input.agentTarget ? { agentTarget: input.agentTarget } : {}) } } satisfies CliSessionCreationDefaults;
    if (!retained) openDefaultRoster?.(async () =>
      projectDefaultSubagentsListV1(decision.managed.subagentsCrewId, () => memberSnapshot?.settings.defaultSubagentsCrewId, {
        // Your own Project defaults need no shared Source, so the Project's own name says which one it was.
        project: captured.source?.name ?? (decision.managed.subagentsCrewId.source === 'personal-project' && request.projectContext?.projectRef
          ? await defaultsLoader?.readProjectTitle?.(request.projectContext.projectRef) : undefined),
        team: captured.teamName,
      }));
    return { input: projectSessionSpawnNewActionInputV2(exactInput), defaults };
  };
}
