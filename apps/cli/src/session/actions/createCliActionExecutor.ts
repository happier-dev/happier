import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { resolveWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { projectContinuedRequesterReviewKey, projectRequesterReviewKey, readRequesterReviewKey, readRequesterWorkspaceSyncRows, readRestrictedProjectCopySourceSeal, readScopedRunSignIns, rebindRequestPluginCollectionQuery, retainRequesterReviewKey, retainRequesterWorkspaceSyncRows, retainScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { openInstalledControllerCodec } from '@/daemon/externalActions/openInstalledControllerCodec';
import { readExternalActionRequesterPolicy } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { needsKnownAccountSettings, UNREAD_ACCOUNT_SETTINGS_FAILURE } from '@/settings/accountSettings/unreadAccountSettings';
import { createSessionFollowActionDeps } from '@/api/sessionFollowActionDeps';
import type { CliActionDepsParams, CliReceivingMachineSetupPlan } from './cliActionDeps/types';
import { createSessionReadStateActionDeps } from '@/api/sessionReadStateActionDeps';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { retainAutomaticPaidActionResultAfterStop } from '@/daemon/workflows/paidWorkAction';
import { awaitCliActionResult } from './awaitCliActionResult';
import {
  DEFAULT_SESSION_TRANSCRIPT_FOLLOW_LEASE_IDLE_TTL_MS,
  createSessionTranscriptFollowLeaseRegistry,
} from '@/api/session/followSessionTranscript';
import {
  executeCliTranscriptAction,
  type CliTranscriptActionExecutorOptions,
} from './executeCliTranscriptAction';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import {
  hasStoredSessionCredentialProvenance,
  type StoredCredentials,
} from '@/persistence';
import { createDaemonPluginActionExecutor, createPluginActionExecutor, isPluginActionExecutionDispatchId, readPluginActionExecutionReference, type PluginActionExecutionRequestOwner } from './createDaemonPluginActionExecutor';
import { createCommittedContributedActionSchemaReader, createCommittedInputTypeDeps } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import type { CliActionExactHomeTarget } from './createCliActionDeps';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createCliTerminalClientActionExecutor } from './cliActionDeps/terminalClientActions';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps, RuntimeActionExecute, ActionId } from '@happier-dev/protocol';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecs';
import { relaysWorkflowDeploymentBackup } from './controllerDeploymentDispatch';
import { relaysWorkflowSetupToOwnMachine } from '@/machines/setup/composeMachineSetup';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type {
  ExternalSessionPluginAdmissionOwner,
} from './externalSessions/pluginExternalSessionAdmissionOwner';
import type { AccountServerActionDeps } from '@/api/accountServerActionDeps';
import { createCliPersonalSavedSecretActionExecute } from '@/settings/secrets/personalSavedSecretActionHost';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { randomUUID } from 'node:crypto';
import { logger } from '@/ui/logger';
import { configuration } from '@/configuration';
import type { ResolveSpawnConnectedServicesTeamResourceCatalog } from '@/session/services/spawnConnectedServicesDefaults';
import { isHomeAdmittedPresentUserHostInvocation, resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { isProjectWorkspaceSyncOpenActionV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { isFilesystemActionId } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isScmRefineSavedSessionScopeV1, readExternalActionBindingAuthority } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { readRestrictedSessionShellTargetV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { readRestrictedWorkflowReviewStartBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { readHostAdmittedBackupReceiverSetupApplyV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { prepareDeploymentSaveApprovalKeyEvidence, prepareNestedApprovalKeyEvidence } from '@/daemon/externalActions/approvalRootKeyEvidence';
import { projectInstalledAccountEncryption } from '@/daemon/externalActions/installedAccountEncryption';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readWorkflowRunRequesterStartV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { executeOriginalAccountRequesterOperation, prepareOriginalAccountPresetAcquire, projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { answerAdmittedManagedAcquireSignIn, awaitAdmittedStartSignIn, readAdmittedManagedAcquire, type AdmittedManagedAcquire } from '@/machines/managed/installationResponse';
import { ManagedMachineActionIdV1Schema, isManagedRetainedControlInvocation } from '@happier-dev/protocol/machines/managed/actionsV1';
import { resolveManagedControlControllerTarget } from '@/daemon/externalActions/reconcileExternalActionTarget';
import { isManagedMetadataControlActionIdV1, MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_LIST_ACTION_ID_V1, MANAGED_RETIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { refreshAccountSettingsForMinimumVersion } from '@/settings/accountSettings/refreshAccountSettingsForMinimumVersion';
import { actionStartTargetUnavailableV1, isAgentStartActionInvocationV1, measureActionStartPhaseV1, openPersonSessionStartV1, prepareSessionStartActionInvocationV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { copyAdmittedStart, readRestrictedSessionBirthCarrier } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { readPressedWorkflowMaterial, retainPressedWorkflowMaterial } from '@/daemon/workflows/restrictedWorkflowRunClaimPlaintext';
import { isManagedControllerCodecRootV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { isSameRetainedVerifiedExternalActionRequester, readRetainedVerifiedExternalActionRequester, retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { createActionExecuteFailureError, parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { actionInputValidationFailure } from '@happier-dev/protocol/actions/executor/actionInputValidation';
import { readAdmittedLimitedTokenReviewWorkflowV1 } from '@happier-dev/protocol/actions/executor/hostRootInputCredentialAction';
import { prepareRunStartPresetV1 } from '@happier-dev/protocol/actions/executor/executionRuns';
import { ExecutionRunStartInputSchema } from '@happier-dev/protocol/actions/specs/executionRuns';
import { publishesReviewDecisionV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { ReviewCommentClaimPublicationDispatchRequestV1Schema, ReviewCommentGetResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { ReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { WORKFLOW_RUN_EDIT_ACTION_ID_V1, ACTION_ID_FAMILIES_V1, ACTION_INVOKE_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, isReviewNewRoundRunActionV1, isReviewRecordWriteActionIdV1, isReviewTriageRunActionV1, isReviewTryItComparisonActionIdV1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { canUseLocalRuntimeReviewAccount } from '@/daemon/lifecycle/requesterWorkAttribution';

type CliActionExecutorParams = Parameters<typeof createCliActionExecutorHarness>[0]
  & CliTranscriptActionExecutorOptions
  & Readonly<{
    runtimeActionExecute?: RuntimeActionExecute;
    /** Daemon-owned finite broker transport retained by Account child execution. */
    executeTeamCredentialBrokerAction?: import('@/plugins/runtime/accountExecutionRuntime').AccountExecutionRuntimeInput['executeTeamCredentialBrokerAction'];
    teamCredentialUsageExport?: ActionExecutorDeps['teamCredentialUsageExport'];
    prepareLocalServiceStartApproval?: ActionExecutorDeps['prepareLocalServiceStartApproval'];
    clientActionExecute?: ActionExecutorDeps['clientActionExecute'];
    /** Standalone terminal Account lifecycle effect; daemons keep reverse client delivery. */
    accountLifecycleAction?: ActionExecutorDeps['accountLifecycleAction'];
    organizationPolicy?: ActionExecutorDeps['organizationPolicy'];
    machineManagedInstallationRespond?: ActionExecutorDeps['machineManagedInstallationRespond'];
    readBrowserCredentialTarget?: ActionExecutorDeps['readBrowserCredentialTarget'];
    confidentialSecretFill?: ActionExecutorDeps['confidentialSecretFill'];
    confidentialActionInputs?: ActionExecutorDeps['confidentialActionInputs'];
    resolveSessionSecretRequestTarget?: ActionExecutorDeps['resolveSessionSecretRequestTarget'];
    /** Bound by the live Session/Run host; private and deferred operations retain Artifact custody. */
    sessionActionConfirmation?: ActionExecutorDeps['sessionActionConfirmation'];
    hostActionApprovalLifetime?: ActionExecutorDeps['hostActionApprovalLifetime'];
    runActionOperation?: ActionExecutorDeps['runActionOperation'];
    /** Current committed contributed Action declarations for catalog discovery. */
    listContributedActionDefinitions?: ActionExecutorDeps['listContributedActionDefinitions'];
    inputTypeDeps?: Pick<ActionExecutorDeps, 'resolveInputType' | 'readInputTypeResource'>;
    externalSessionPluginAdmissionOwner?: ExternalSessionPluginAdmissionOwner;
    /** The committed plugin-runtime owner for the built-in `action.invoke` Action. */
    invokeContributedAction?: ActionExecutorDeps['invokeContributedAction'];
    /** Exact daemon replay for API target-action approvals. */
    targetActionApprovalReplay?: ActionExecutorDeps['targetActionApprovalReplay'];
    approvalRequestOutcomePublication?: ActionExecutorDeps['approvalRequestOutcomePublication'];
    approvalRequestApprovedReplay?: ActionExecutorDeps['approvalRequestApprovedReplay'];
    admitOpenApprovalDecision?: ActionExecutorDeps['admitOpenApprovalDecision'];
    /** Current authority/credential/target proof for durable core Action replay. */
    isApprovalExecutionOriginCurrent?: ActionExecutorDeps['isApprovalExecutionOriginCurrent'];
    prepareApprovalExecutionOriginContext?: ActionExecutorDeps['prepareApprovalExecutionOriginContext'];
    prepareApprovalExecutionAuthorization?: ActionExecutorDeps['prepareApprovalExecutionAuthorization'];
    prepareApprovedApiTokenExecution?: ActionExecutorDeps['prepareApprovedApiTokenExecution'];
    /** The exact daemon external-session RPC owner for host-stamped API requests. */
    hostExternalSessionAction?: ActionExecutorDeps['hostExternalSessionAction'];
    /** Thin adapters to the canonical Account-server-owned auth routes. */
    accountServerActionDeps?: AccountServerActionDeps;
    presentUserActionConfirmation?: ActionExecutorDeps['presentUserActionConfirmation'];
    /** Origin-neutral workflow family handler; absent until its server/session owners are bound. */
    workflowAction?: ActionExecutorDeps['workflowAction'];
    /** Reuses the root placement owner for Machine children of Account composites. */
    routeHostChildAction?: ActionExecutorDeps['routeHostChildAction'];
    deploymentBackupAction?: ActionExecutorDeps['deploymentBackupAction'];
    deploymentRestore?: ActionExecutorDeps['deploymentRestore'];
    projectReadinessRead?: ActionExecutorDeps['projectReadinessRead'];
    managedMachineAction?: ActionExecutorDeps['managedMachineAction'];
    /** `managedMachineAction` runs one policy operation Home already admitted for this daemon, also for a computer without a controller. */
    managedPolicyOperation?: true;
    /** Installed Account custody for a background acquire sign-in after its invocation ends. */
    managedAcquireSignInCustody?: Readonly<{
      credentials: StoredCredentials;
      readExecutorMachine?: import('@/api/externalActionExecutionAuthorization').ReadInstalledMachine;
      signal: AbortSignal;
      isCurrent(): Promise<boolean>;
    }>;
    receivingMachineSetupPlan?: CliReceivingMachineSetupPlan;
    machineReachabilityAction?: ActionExecutorDeps['machineReachabilityAction'];
    /** Receiving daemon's native Stop effect, after requester policy and scope admission. */
    sessionStop?: ActionExecutorDeps['sessionStop'];
    /** Installed exact-target worker Status/retirement producer, overriding only those IDs. */
    projectWorkerAction?: ActionExecutorDeps['projectWorkerAction'];
    /** The canonical prepared filesystem owner installed by the daemon. */
    filesystemActionExecute?: ActionExecutorDeps['filesystemActionExecute'];
    workspaceFilesReplace?: ActionExecutorDeps['workspaceFilesReplace'];
    workspaceFilesReplacePreview?: ActionExecutorDeps['workspaceFilesReplacePreview'];
    workspaceFilesExec?: ActionExecutorDeps['workspaceFilesExec'];
    languageIntelligenceApply?: ActionExecutorDeps['languageIntelligenceApply'];
    skillMachineActionExecute?: ActionExecutorDeps['skillMachineActionExecute'];
    sessionFollowActionDeps?: Pick<ActionExecutorDeps, 'sessionFollowAction' | 'readSessionFollowRules'>;
    sessionTrackedTargetCompatibilityDeps?: Pick<ActionExecutorDeps, 'sessionTargetTrackedSet'>;
    sessionReadStateActionDeps?: Pick<ActionExecutorDeps, 'sessionReadStateAction'>;
    pluginActionExecutionOwner?: 'daemon_control' | 'current_process';
    requestPluginActionExecution?: PluginActionExecutionRequestOwner;
    /** Credentialed capability receiver; captured parent registries omit this. */
    accountPluginActions?: true;
    executeInvokingUiAction?: import('@/plugins/runtime/invocation/actions/executeContributedAction').ClientContributedActionExecutor;
  }>;

export type CliReviewServices = Readonly<{
  records?: ReviewRecordPortV1;
  comments?: ActionExecutorDeps['reviewCommentAction'];
}>;

type PrepareSessionSpawn = NonNullable<ActionExecutorDeps['prepareSessionSpawnNewInput']>;

type CliActionExecutor = ReturnType<typeof createCliActionExecutorHarness>['executor']
  & Pick<ReturnType<typeof createCliActionExecutorHarness>, 'observeRecordedApprovalExecution'>
  & Readonly<{
    prepareExecutionRunStartPreset(input: unknown, context: ActionExecutorContext):
      Promise<Awaited<ReturnType<typeof prepareRunStartPresetV1>> | ActionExecuteFailure>;
    prepareSessionSpawnNewInput?(input: Parameters<PrepareSessionSpawn>[0],
      context: ActionExecutorContext): Promise<Awaited<ReturnType<PrepareSessionSpawn>>
        & Readonly<{ context: ActionExecutorContext }>>;
  }>
  & Readonly<{
    resolveReviewServices?(context?: ActionExecutorContext): Promise<CliReviewServices>;
    quoteBoardDigest?: NonNullable<NonNullable<ActionExecutorDeps['reportsBoardDigest']>['quote']>;
  }>;

export function createCliActionExecutor(params: CliActionExecutorParams): CliActionExecutor {
  return createCliActionHost(params).executor;
}

/** The final credentialed host reuses the core harness and its native ports. */
export function createCliActionHost(params: CliActionExecutorParams):
  Omit<ReturnType<typeof createCliActionExecutorHarness>, 'executor'> & Readonly<{ executor: CliActionExecutor }> {
  const followCredentials = params.credentials;
  const followServerHttpBaseUrl = followCredentials
    ? normalizeServerHttpBaseUrl(params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()) : undefined;
  const { projectWorkerAction: projectWorkerAccountAction, ...accountServerActionPorts } = params.accountServerActionDeps ?? {};
  const nativeManagedMachineAction = params.managedMachineAction;
  const accountManagedMachineAction = accountServerActionPorts.managedMachineAction;
  const hostManagedMachineAction: ActionExecutorDeps['managedMachineAction'] = nativeManagedMachineAction && accountManagedMachineAction
    ? async request => {
      // A receiving daemon supplies transport, not a controller identity for an
      // Account-owned resource. Consume the retained controller selector here.
      // Home owns the enrolled allocation inventory, including the absence of
      // an allocation for a manually enrolled Machine. Preparing retention
      // reads that inventory even when this daemon has no managed controller.
      if (request.actionId === MANAGED_LIST_ACTION_ID_V1 || request.actionId === MANAGED_RETIRE_ACTION_ID_V1) {
        return await accountManagedMachineAction(request);
      }
      if (isManagedMetadataControlActionIdV1(request.actionId) && !params.managedPolicyOperation
        && !request.context.externalActionExecutionAuthorization && resolveActionExecutionPlacementForInput(
          getActionSpec(request.actionId), request.input, request.context.actionCaller, request.context.surface ?? 'cli',
        ) === 'account') return await accountManagedMachineAction(request);
      // Home settles metadata controls whichever host sends them; a signed parent may not look up the controller.
      if (!params.managedPolicyOperation && !isManagedMetadataControlActionIdV1(request.actionId)
        && isManagedRetainedControlInvocation(request.actionId, request.input)) {
        const controller = await resolveManagedControlControllerTarget({ actionId: request.actionId, rawInput: request.input,
          credentials: params.credentials?.token === params.token ? params.credentials : { token: params.token, encryption: null },
          serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
          ...(request.context.externalActionExecutionAuthorization ? { authorization: request.context.externalActionExecutionAuthorization } : {}),
          ...(request.signal ? { signal: request.signal } : {}),
        });
        if (!controller) return await accountManagedMachineAction(request);
      }
      return await nativeManagedMachineAction(request);
    }
    : nativeManagedMachineAction;
  // O-MACH 2026-11-25 01:03Z: a Session Agent's admitted acquire on a delegated Team
  // preset is this Account's own local Action. Its controller holds no custody for this
  // requester, so the effect reaches it through Home's acquire routing and relay as this
  // Account's own invocation; Home admits the delegation at that routing.
  const managedMachineAction: ActionExecutorDeps['managedMachineAction'] = hostManagedMachineAction && params.credentials
    ? async request => {
      const context = request.context;
      const sessionMachineId = context.defaultSessionMachineId;
      const root = context.externalActionExecutionAuthorization?.binding;
      // Not a received foreign root: this Session host's own local Action.
      if (request.actionId === MANAGED_ACQUIRE_ACTION_ID_V1 && context.actionCaller?.kind === 'session'
        && sessionMachineId && (!root || root.machineId === sessionMachineId) && context.actionRequestId) {
        const deliver = await prepareOriginalAccountPresetAcquire({ actionId: request.actionId, input: request.input,
          requestId: context.actionRequestId, credentials: params.credentials!,
          serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
          ...((params.serverIdentityId ?? context.serverIdentityId) ? { serverIdentityId: params.serverIdentityId ?? context.serverIdentityId } : {}),
          ...(context.authority ? { authority: context.authority } : {}),
          // The member's local Session-agent admission and approval already ran on this host;
          // omit the Session caller so the foreign controller executes this Account's own acquire.
          delegatedFromMachineId: sessionMachineId,
          ...(request.signal ? { signal: request.signal } : {}) });
        if (deliver) {
          // The managed effect owner carries a typed failure envelope unchanged.
          const result = await deliver();
          if (result.ok) answerAdmittedAcquireSignIn(context, async () => readAdmittedManagedAcquire(request.input, result.result));
          return result.ok ? result.result : result;
        }
      }
      const result = await hostManagedMachineAction(request);
      if (request.actionId === MANAGED_ACQUIRE_ACTION_ID_V1) answerAdmittedAcquireSignIn(context, async () => readAdmittedManagedAcquire(request.input, result));
      return result;
    }
    : hostManagedMachineAction;
  // Owner ruling 2026-11-26: the approval of this Account's own acquire, or its "allow" setting,
  // covers signing the new guest in. This daemon answers that one question with its own sign-in.
  function answerAdmittedAcquireSignIn(context: ActionExecutorContext, readAdmitted: (custody: Readonly<{
    credentials: StoredCredentials; serverUrl: string; serverIdentityId: string; signal: AbortSignal }>) => Promise<AdmittedManagedAcquire | null>): void {
    const custody = params.managedAcquireSignInCustody;
    const serverId = params.serverId;
    const serverIdentityId = params.serverIdentityId ?? context.serverIdentityId;
    const root = context.externalActionExecutionAuthorization?.binding;
    // A relayed acquire another Account admitted is that Account's to answer, never this daemon's.
    if (!custody || params.credentials?.token !== custody.credentials.token || !serverId || !serverIdentityId
      || root && root.accountId !== readAccountIdFromToken(custody.credentials.token)) return;
    // The invocation may hold a requester-scoped copy. Only the installed daemon lends sign-in material.
    const { credentials, signal, isCurrent } = custody;
    const serverUrl = params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
    void (async () => {
      if (signal.aborted || !await isCurrent() || signal.aborted) return;
      const admitted = await readAdmitted({ credentials, serverUrl, serverIdentityId, signal });
      if (!admitted) return;
      await answerAdmittedManagedAcquireSignIn({ credentials, serverId, serverIdentityId, serverUrl, signal, admitted,
        readOperation: operation => executeOriginalAccountRequesterOperation({ operation, credentials, serverIdentityId,
          serverHttpBaseUrl: serverUrl, requestId: randomUUID(), authority: 'account_automation',
          readExecutorMachine: custody.readExecutorMachine, isCurrent, signal }),
      });
    })().catch(error => {
      if (!signal.aborted) logger.warn('[managed] Following the admitted acquire sign-in failed', error);
    });
  }
  /** The same for a start this Account admitted, whose computer another person's computer makes on the way. */
  const followAdmittedStartSignIn: NonNullable<CliActionDepsParams['followAdmittedStartSignIn']> = (requestId, context) => {
    const start = new AbortController();
    answerAdmittedAcquireSignIn(context, custody => awaitAdmittedStartSignIn({ credentials: custody.credentials,
      serverUrl: custody.serverUrl, homeId: custody.serverIdentityId, requestId, signal: AbortSignal.any([custody.signal, start.signal]) }));
    return () => start.abort();
  };
  const personalSavedSecretActionExecute = params.personalSavedSecretActionExecute ?? (params.credentials && accountServerActionPorts.homeDomainAction
    ? createCliPersonalSavedSecretActionExecute({ credentials: params.credentials, home: accountServerActionPorts.homeDomainAction,
      serverIdentityId: params.serverIdentityId,
      readingMachineId: params.runtimeActionMachineId ?? params.machineActionDirectTargetTransport?.machineId,
      operationContext: params.savedSecretOperationContext, serverHttpBaseUrl: params.serverHttpBaseUrl, isCredentialCurrent: params.isCredentialCurrent }) : undefined);
  const hasBoundMachineAction = (reference: NonNullable<ReturnType<typeof readPluginActionExecutionReference>>) => {
    if (!params.invokeContributedAction) return false;
    const id = formatQualifiedPluginActionId(reference);
    return params.listContributedActionDefinitions?.({ id }).find(candidate => candidate.id === id)?.executionPlacement === 'machine';
  };
  const invokeHostContributedAction: ActionExecutorDeps['invokeContributedAction'] = params.invokeContributedAction
    ?? (params.pluginActionExecutionOwner === 'current_process' ? undefined
      : async (request) => pluginExecutor.invokeContributedAction(request));
  // No Action of a call refused the Account's keys starts a plugin, not even from inside another Action.
  const encryptionUnavailable = params.credentials?.encryptionUnavailable;
  const invokeContributedAction: ActionExecutorDeps['invokeContributedAction'] = encryptionUnavailable
    ? async () => { throw createActionExecuteFailureError(encryptionUnavailable); }
    : params.accountPluginActions
    ? async request => {
        if (request.context.approvedActionReplay && !hasBoundMachineAction(request.action)) {
          const { replayAccountPluginAction, readRoutedAccountPluginActionResult } = await import('./executeAccountPluginAction');
          const replay = readRoutedAccountPluginActionResult(await replayAccountPluginAction(params, request));
          if (replay) return replay;
        }
        return invokeHostContributedAction?.(request)
          ?? { ok: false, errorCode: 'contributed_action_unavailable', error: 'contributed_action_unavailable' };
      }
    : invokeHostContributedAction;
  const actionSettingsProvider = params.actionsSettingsProvider ?? runWithServerHttpBaseUrl(
    params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
    () => createActionSettingsProvider({ scopeKey: params.credentials ? resolveAccountSettingsScopeKey(params.credentials) : null }),
  );
  const runtimeAccountId = readAccountIdFromToken(params.token) ?? undefined;
  const unreadSettingsFailure = (actionId: ActionId, context: ActionExecutorContext) =>
    actionSettingsProvider.areAccountSettingsUnread?.() && !readExternalActionRequesterPolicy(actionId, context)
      && needsKnownAccountSettings(actionId, context) ? UNREAD_ACCOUNT_SETTINGS_FAILURE : null;
  /** A plugin step of a Session posts only that Session's own comments. Home compares the Account alone for a plugin. */
  const sessionPublicationFailure = async (input: unknown, context: RpcActionExecutorContext | undefined) => {
    const binding = context?.externalActionExecutionAuthorization?.binding;
    if (!binding || !('sessionPluginChild' in binding) || !binding.sessionPluginChild) return null;
    const caller = binding.sessionActionOrigin?.caller;
    const claim = ReviewCommentClaimPublicationDispatchRequestV1Schema.safeParse(input);
    // The Action reports invalid input itself. A settlement reports what an admitted claim already posted.
    if (!claim.success || claim.data.settlement) return null;
    const read = harness.deps.reviewCommentAction;
    if (!read) return null;
    try {
      const sessions = await Promise.all(claim.data.entries.map(async ({ happierCommentId: commentId }) =>
        ReviewCommentGetResponseV1Schema.parse(await read({ actionId: 'reviews.comments.get',
          input: { commentId, includeHistory: false }, ...(context?.signal ? { signal: context.signal } : {}) })).comment.sessionId));
      return caller?.kind === 'session' && sessions.every(id => id === caller.sessionId) ? null : { ok: false as const,
        errorCode: 'review_comment_permission_denied', error: 'This comment belongs to another Session.' };
    } catch (error) {
      return { ok: false as const, ...normalizeActionExecutorThrownError(error) };
    }
  };
  const requesterPrivateEffectAuthorityFailure = async (actionId: ActionId, input: unknown, context: RpcActionExecutorContext | undefined) => {
    const runActionId = readRecord(input)?.actionId;
    // Refused before any question: a token's publication of a verdict can't finish, whoever says yes.
    const publication = actionId === ACTION_INVOKE_ACTION_ID_V1 ? readRecord(input)?.input : input;
    if (context?.externalActionCredential && publishesReviewDecisionV1(publication)
      && (actionId === 'reviews.comments.claimPublicationDispatch' || readRecord(publication)?.publicationPlan)) {
      return { ok: false as const, errorCode: 'present_user_required', error: 'present_user_required' };
    }
    const isReviewComment = ACTION_ID_FAMILIES_V1.review_comments.some(id => id === actionId);
    const isPublicationClaim = actionId === 'reviews.comments.claimPublicationDispatch';
    const signedComment = context?.externalActionCredential && context.externalActionExecutionAuthorization?.binding;
    // Home admits either the exact comment Action or the forge publisher's claim on the requester's own Machine.
    const signedReviewComment = signedComment && isReviewComment
      && signedComment.accountId === runtimeAccountId && context.externalActionCredential?.accountId === runtimeAccountId
      && !context.sessionActionOrigin && !('sessionActionOrigin' in signedComment && signedComment.sessionActionOrigin)
      && (isPublicationClaim
        ? signedComment.reviewCommentPublicationSelection && signedComment.custodianAccountId === runtimeAccountId
        : signedComment.actionId === actionId);
    // For a publication claim Home resolves the selected comments to their Review.
    if (signedReviewComment && !isPublicationClaim && typeof readRecord(input)?.reviewId !== 'string') {
      return { ok: false as const, errorCode: 'invalid_parameters', error: 'Name the Review with reviewId.' };
    }
    if (!signedReviewComment && (isReviewComment || actionId === 'review.apply'
      || isReviewTriageRunActionV1(actionId, runActionId)
      // Review record writes spend this executor's Account only without a requester
      // authorization; with one, the transport signs for the requester's own Account.
      || (isReviewRecordWriteActionIdV1(actionId) || isReviewTryItComparisonActionIdV1(actionId)
        || isReviewNewRoundRunActionV1(actionId, runActionId))
        && !context?.externalActionExecutionAuthorization)
      && !await canUseLocalRuntimeReviewAccount(context, runtimeAccountId ?? null, params.serverId, { id: actionId, input })) {
      // The raw comment port spends this executor's Account credentials. Machine
      // placement or requester attribution cannot lend that Account to a guest.
      return { ok: false as const, errorCode: 'review_comment_account_custody_denied',
        error: context?.externalActionCredential
          ? 'A token or connected assistant can’t do this with a Review here. Use the Happier app, or the Happier CLI while signed in.'
          : 'This action cannot use the installed Account’s Review access from this context.' };
    }
    if (isPublicationClaim && !signedReviewComment) {
      const failure = await sessionPublicationFailure(input, context);
      if (failure) return failure;
    }
    const authorization = context?.externalActionExecutionAuthorization;
    const binding = authorization?.binding;
    if (binding && binding.accountId !== runtimeAccountId && binding.accountEncryptionMode === 'e2ee'
      && (actionId === 'template.instantiate'
        || actionId === 'session.spawn_new' && !readRestrictedSessionBirthCarrier(authorization))) {
      // Placement authority does not provide the requester's private Session
      // encryption material. Prepared requester executors carry that Account,
      // and a scoped start brought the one Session key this Machine opened.
      return { ok: false as const, errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable' };
    }
    if (!binding || !('authentication' in binding) || !binding.sessionActionOrigin
      || binding.accountId === runtimeAccountId) return null;
    const effect = getActionSpec(actionId).sideEffectClass;
    if (effect === 'none' || effect === 'read') return null;
    if (context?.externalRequesterPolicy?.admittedSessionCollector && actionId === context.externalRequesterPolicy.actionId) return null;
    if (actionId === REVIEW_START_ACTION_ID_V1 && binding.actionId === actionId
      && readRequesterReviewKey(authorization) && readExternalActionRequesterPolicy(actionId, context)?.approvalRequired === false) return null;
    // Home admitted this exact compute acquire. Agent work needs the source
    // requester's private policy, which controller custody cannot read: only the
    // source host's signed admission stamp carries that decision here.
    if (actionId === 'machines.managed.acquire' && binding.actionId === actionId
      && binding.managedAcquireDelegation === true
      && (!isAgentStartActionInvocationV1(actionId, readRecord(input)) || binding.sessionActionOrigin.agentStartAdmission)
      && readRetainedVerifiedExternalActionRequester(context?.externalActionExecutionAuthorization)) return null;
    // A delegated preset Session spawn rides the same signed source admission.
    if (actionId === 'session.spawn_new' && binding.actionId === actionId
      && binding.sessionPresetAcquisition?.admission?.delegated === true && binding.sessionActionOrigin.agentStartAdmission
      && readRetainedVerifiedExternalActionRequester(context?.externalActionExecutionAuthorization)) return null;
    // Receiving Machine admission grants effect placement, not the requester's
    // private Action policy or approval Artifact writes. The existing Account
    // projection reads facts only; it cannot authorize borrowing custodian policy.
    return { ok: false as const, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
  };
  const filesystemRequesterAuthorityFailure = (actionId: string, context: ActionExecutorContext | undefined) => {
    if (!isFilesystemActionId(actionId)) return null;
    const credentialAccountId = context?.externalActionCredential?.accountId.trim();
    const foreignCredential = context?.externalActionCredential
      && (!credentialAccountId || credentialAccountId !== runtimeAccountId);
    // An API requester credential is just as distinct from the daemon's
    // Account policy as an admitted RPC actor. Surface is not authority proof.
    if (!foreignCredential && context?.surface !== 'rpc') return null;
    const requesterAccountId = context?.runtimeAccountId?.trim() || credentialAccountId;
    if (!foreignCredential && requesterAccountId && runtimeAccountId && requesterAccountId === runtimeAccountId) return null;
    // The incumbent private requester projection only reads Project/Artifact
    // facts. It does not supply requester Action policy or approval writes, so
    // a foreign actor stamp cannot borrow this runtime's Account authority.
    return { ok: false as const, errorCode: 'filesystem_requester_account_authority_unavailable',
      error: 'The requester filesystem policy and approval authority are unavailable' };
  };
  const transcriptFollowLeaseRegistry = params.transcriptFollowLeaseRegistry
    ?? createSessionTranscriptFollowLeaseRegistry({
      idleTtlMs: DEFAULT_SESSION_TRANSCRIPT_FOLLOW_LEASE_IDLE_TTL_MS,
    });
  const resolveTeamCredentialResourceCatalog = params.resolveTeamCredentialResourceCatalog
    ?? (() => {
      if (!runtimeAccountId || !params.accountServerActionDeps?.homeDomainAction) return undefined;
      // Preserve constructor-time Home/Account binding while loading the spawn
      // catalog only when a spawn actually asks for its Team resources.
      const binding = {
        homeDomainAction: params.accountServerActionDeps.homeDomainAction,
        serverId: params.serverId ?? configuration.activeServerId,
        accountId: runtimeAccountId,
      };
      return async (request: Parameters<ResolveSpawnConnectedServicesTeamResourceCatalog>[0]) => {
        const { createSpawnConnectedServicesTeamResourceCatalogResolver } = await import(
          '@/session/services/spawnConnectedServicesDefaults'
        );
        return await createSpawnConnectedServicesTeamResourceCatalogResolver(binding)(request);
      };
    })();
  // The exact Home pair travels to its owners as one value; spreading the two
  // fields separately loses the binding the params type already guarantees.
  const exactHome: CliActionExactHomeTarget =
    params.serverId !== undefined && params.serverHttpBaseUrl !== undefined
      ? { serverId: params.serverId, serverHttpBaseUrl: params.serverHttpBaseUrl }
      : {};
  const runActionOperation = params.runActionOperation;
  const routeContributedChildAction = async (
    request: Parameters<NonNullable<ActionExecutorDeps['routeHostChildAction']>>[0],
    ordinary = false,
  ): Promise<ActionExecuteResult | null> => {
    if (request.actionId !== ACTION_INVOKE_ACTION_ID_V1) return null;
    if (encryptionUnavailable) return ordinary ? null : encryptionUnavailable;
    const { executeAccountPluginAction, readRoutedAccountPluginActionResult } = await import('./executeAccountPluginAction');
    const attempt = await executeAccountPluginAction({ host: params, deps: harness.deps,
      resolveContext: harness.resolveContext,
      actionId: request.actionId, input: request.input, context: request.context });
    if (ordinary && !attempt.matched && attempt.executionPlacement === 'client') return null;
    return readRoutedAccountPluginActionResult(attempt);
  };
  const harness: ReturnType<typeof createCliActionExecutorHarness> = createCliActionExecutorHarness(
    {
      ...params,
      followAdmittedStartSignIn,
      ...(personalSavedSecretActionExecute ? { personalSavedSecretActionExecute } : {}),
      ...(projectWorkerAccountAction ? { projectWorkerAccountAction } : {}),
      actionsSettingsProvider: actionSettingsProvider,
      ...(resolveTeamCredentialResourceCatalog ? { resolveTeamCredentialResourceCatalog } : {}),
    },
    {
      ...(params.sessionActionConfirmation ? { sessionActionConfirmation: params.sessionActionConfirmation } : {}),
      ...(params.teamCredentialUsageExport ? { teamCredentialUsageExport: params.teamCredentialUsageExport } : {}),
      ...(params.machineManagedInstallationRespond ? { machineManagedInstallationRespond: params.machineManagedInstallationRespond } : {}),
      clientActionExecute: createCliTerminalClientActionExecutor(params.clientActionExecute,
        { accountLifecycle: params.accountLifecycleAction !== undefined }),
      ...(params.accountLifecycleAction ? { accountLifecycleAction: params.accountLifecycleAction } : {}),
      ...(params.organizationPolicy ? { organizationPolicy: params.organizationPolicy } : {}),
      ...(params.readBrowserCredentialTarget ? { readBrowserCredentialTarget: params.readBrowserCredentialTarget } : {}),
      ...(params.confidentialSecretFill ? { confidentialSecretFill: params.confidentialSecretFill } : {}),
      ...(params.confidentialActionInputs ? { confidentialActionInputs: params.confidentialActionInputs } : {}),
      ...(params.resolveSessionSecretRequestTarget ? { resolveSessionSecretRequestTarget: params.resolveSessionSecretRequestTarget } : {}),
      ...(params.runtimeActionExecute
        ? { runtimeActionExecute: params.runtimeActionExecute }
        : {}),
      ...(params.prepareLocalServiceStartApproval ? { prepareLocalServiceStartApproval: params.prepareLocalServiceStartApproval } : {}),
      ...(invokeContributedAction
        ? { invokeContributedAction }
        : {}),
      ...(params.targetActionApprovalReplay
        ? { targetActionApprovalReplay: params.targetActionApprovalReplay }
        : {}),
      ...(params.approvalRequestOutcomePublication
        ? { approvalRequestOutcomePublication: params.approvalRequestOutcomePublication }
        : {}),
      ...(params.approvalRequestApprovedReplay
        ? { approvalRequestApprovedReplay: params.approvalRequestApprovedReplay }
        : {}),
      ...(params.admitOpenApprovalDecision
        ? { admitOpenApprovalDecision: params.admitOpenApprovalDecision }
        : {}),
      ...(params.isApprovalExecutionOriginCurrent
        ? { isApprovalExecutionOriginCurrent: params.isApprovalExecutionOriginCurrent }
        : {}),
      ...(params.prepareApprovalExecutionOriginContext
        ? { prepareApprovalExecutionOriginContext: params.prepareApprovalExecutionOriginContext }
        : {}),
      ...(params.prepareApprovalExecutionAuthorization
        ? { prepareApprovalExecutionAuthorization: params.prepareApprovalExecutionAuthorization }
        : {}),
      ...(params.prepareApprovedApiTokenExecution ? { prepareApprovedApiTokenExecution: params.prepareApprovedApiTokenExecution } : {}),
      ...(params.listContributedActionDefinitions
        ? { listContributedActionDefinitions: params.listContributedActionDefinitions,
            readContributedActionSchemas: createCommittedContributedActionSchemaReader(params.listContributedActionDefinitions) }
        : {}),
      ...(params.inputTypeDeps ?? (params.pluginActionExecutionOwner === 'current_process' ? createCommittedInputTypeDeps() : {})),
      ...(params.hostExternalSessionAction
        ? { hostExternalSessionAction: params.hostExternalSessionAction }
        : {}),
      ...accountServerActionPorts,
      readRestrictedReviewDocumentEdition: authorization => readRequesterReviewKey(authorization)?.documentEdition,
      ...(params.presentUserActionConfirmation ? { presentUserActionConfirmation: params.presentUserActionConfirmation } : {}),
      ...(personalSavedSecretActionExecute ? { personalSavedSecretActionExecute } : {}),
      ...(params.projectWorkerAction ? { projectWorkerAction: params.projectWorkerAction } : {}),
      ...(params.workflowAction ? { workflowAction: params.workflowAction } : {}),
      ...(params.deploymentBackupAction ? { deploymentBackupAction: params.deploymentBackupAction } : {}),
      ...(params.deploymentRestore ? { deploymentRestore: params.deploymentRestore } : {}),
      ...(params.projectReadinessRead ? { projectReadinessRead: params.projectReadinessRead } : {}),
      routeHostChildAction: async request => await routeContributedChildAction(request)
        ?? await params.routeHostChildAction?.(request) ?? null,
      executeOrdinaryChildAction: async request => {
        if (request.actionId === WORKFLOW_RUN_EDIT_ACTION_ID_V1 && request.context.surface === 'cli') {
          return await params.routeHostChildAction?.(request) ?? null;
        }
        if (params.pluginActionExecutionOwner !== 'current_process' || !params.invokeContributedAction) return null;
        const reference = readPluginActionExecutionReference(request.actionId, request.input);
        return !reference || hasBoundMachineAction(reference) ? null : routeContributedChildAction(request, true);
      },
      ...(managedMachineAction ? { managedMachineAction } : {}),
      ...(params.machineReachabilityAction ? { machineReachabilityAction: params.machineReachabilityAction } : {}),
      ...(params.sessionStop ? { sessionStop: params.sessionStop } : {}),
      ...(params.hostActionApprovalLifetime ? { hostActionApprovalLifetime: params.hostActionApprovalLifetime } : {}),
      ...(runActionOperation ? { runActionOperation: async (request) => {
        // The signed receiver owns the operation for relayed Workflow backup work and a Setup step on this computer.
        if (relaysWorkflowDeploymentBackup(request.actionId, request.context)
          || relaysWorkflowSetupToOwnMachine(request, params.machineActionDirectTargetTransport?.machineId)) {
          return request.execute(request.context);
        }
        return runActionOperation(request);
      } } : {}),
      ...(params.filesystemActionExecute ? { filesystemActionExecute: async (request) => {
        const denied = filesystemRequesterAuthorityFailure(request.actionId, request.context);
        return denied ?? await params.filesystemActionExecute!(request);
      } } : {}),
      ...(params.skillMachineActionExecute ? { skillMachineActionExecute: params.skillMachineActionExecute } : {}),
      ...(params.workspaceFilesReplace ? { workspaceFilesReplace: params.workspaceFilesReplace } : {}),
      ...(params.workspaceFilesReplacePreview ? { workspaceFilesReplacePreview: params.workspaceFilesReplacePreview } : {}),
      ...(params.workspaceFilesExec ? { workspaceFilesExec: params.workspaceFilesExec } : {}),
      ...(params.languageIntelligenceApply ? { languageIntelligenceApply: params.languageIntelligenceApply } : {}),
      ...(params.sessionFollowActionDeps ?? createSessionFollowActionDeps({
        token: params.token,
        ...(params.credentials ? { credentials: params.credentials } : {}),
        ...(params.isCredentialCurrent ? { isCredentialCurrent: params.isCredentialCurrent } : {}),
        ...exactHome,
        ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
        ...(params.externalActionMachineRequestPrivateKey
          ? { externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey }
          : {}),
        ...(params.externalActionMachineInstallationId
          ? { externalActionMachineInstallationId: params.externalActionMachineInstallationId }
          : {}),
        ...(followCredentials ? {
          prepareSourceKeyAfterSet: async input => {
            const { createSessionFollowSourceKeyPreparationAfterSet } = await import('@/agent/runtime/session/follow/createSessionFollowSourceKeyPreparationAfterSet');
            return createSessionFollowSourceKeyPreparationAfterSet({
              credentials: followCredentials,
              ...(followServerHttpBaseUrl ? { serverHttpBaseUrl: followServerHttpBaseUrl } : {}),
              ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
              ...(params.resolveServerFeaturesSnapshot
                ? { resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot }
                : {}),
              ...(params.externalActionMachineRequestPrivateKey
                ? { externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey }
                : {}),
              ...(params.externalActionMachineInstallationId
                ? { externalActionMachineInstallationId: params.externalActionMachineInstallationId }
                : {}),
            })(input);
          },
        } : {}),
      })),
      ...(params.sessionTrackedTargetCompatibilityDeps ?? {}),
      ...(params.sessionReadStateActionDeps ?? createSessionReadStateActionDeps({
        token: params.token,
        ...exactHome,
        ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
        ...(params.externalActionMachineRequestPrivateKey
          ? { externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey }
          : {}),
        ...(params.externalActionMachineInstallationId
          ? { externalActionMachineInstallationId: params.externalActionMachineInstallationId }
          : {}),
      })),
      sessionTranscriptAction: async ({ actionId, input, context }) => await executeCliTranscriptAction({
        actionId,
        input,
        context,
        defaultSessionId: params.sessionId,
        options: {
          ...params,
          transcriptFollowLeaseRegistry,
        },
      }),
    },
  );
  const base = harness.executor;
  const isDetachedAgentAction = (context?: ActionExecutorContext) =>
    context?.surface === 'agent' && context.runtimeRunId !== undefined;
  const executeInCurrentProcess: NonNullable<Parameters<typeof createDaemonPluginActionExecutor>[0]['executeInCurrentProcess']> =
    async (actionId, input, context) => {
      const readsExactLocalContract = actionId === 'action.spec.get'
        && params.pluginActionExecutionOwner === 'current_process'
        && context?.authority === 'account_automation'
        && context.externalActionTarget?.kind === 'machine'
        && context.externalActionTarget.machineId === context.executionRunTargetMachineId;
      if (readsExactLocalContract || isDetachedAgentAction(context)
        || (context?.surface === 'plugin' && context.actionCaller?.kind === 'plugin')) {
        const reference = readPluginActionExecutionReference(actionId, input);
        if (reference && hasBoundMachineAction(reference)) {
          return { matched: true, result: await base.execute(actionId as ActionId, input, context) };
        }
      }
      const { executeAccountPluginAction } = await import('./executeAccountPluginAction');
      return await executeAccountPluginAction({ host: params, deps: harness.deps,
        resolveContext: harness.resolveContext,
        ...(isDetachedAgentAction(context) ? { detachedAgent: true as const } : {}),
        actionId, input, ...(context ? { context } : {}) });
    };
  // Detached tools and options inherit the addressed Action's placement,
  // including when the bound Machine catalog contains no Account Actions.
  const usesPluginPlacement = (actionId: string, input: unknown, context?: ActionExecutorContext) =>
    params.pluginActionExecutionOwner !== 'current_process'
    || params.accountPluginActions === true
    || ((isDetachedAgentAction(context) || actionId === 'action.options.resolve')
      && readPluginActionExecutionReference(actionId, input) !== null);
  const pluginExecutor = params.pluginActionExecutionOwner === 'current_process'
    ? createPluginActionExecutor({ base, executeInCurrentProcess: async (actionId, input, context) =>
      usesPluginPlacement(actionId, input, context) ? executeInCurrentProcess(actionId, input, context)
        // This registry is the whole catalog here, so the search reads it once.
        : actionId === 'action.spec.search' && context?.surface !== 'plugin' ? { matched: false as const }
        // This bound registry owns caller and placement admission. Returning
        // unmatched would classify its nested plugin call as unbound transport.
        : { matched: true as const, result: await base.execute(actionId as ActionId, input, context) } })
    : createDaemonPluginActionExecutor({ base, executeInCurrentProcess,
      ...(params.requestPluginActionExecution ? { requestPluginActionExecution: params.requestPluginActionExecution } : {}) });
  // A replay opens the same admitted Review key; it never creates another key or borrows Account custody.
  const resolveReviewKey = async (authorization: ActionExecutorContext['externalActionExecutionAuthorization']) => {
    const retained = readRequesterReviewKey(authorization);
    if (retained) return retained;
    const privateKey = params.externalActionMachineRequestPrivateKey;
    if (!authorization?.binding.restrictedReviewStartCodec || !privateKey
      || params.serverIdentityId !== authorization.binding.serverIdentityId
      || params.externalActionMachineInstallationId !== authorization.binding.installationId) return undefined;
    const opened = await openInstalledControllerCodec({ authorization,
      machineId: authorization.binding.machineId, installationId: authorization.binding.installationId,
      serverIdentityId: authorization.binding.serverIdentityId,
      installationPrivateKey: typeof privateKey === 'string' ? decodeBase64(privateKey, 'base64url') : privateKey });
    const birth = opened?.restrictedReviewBirth;
    if (birth) return { ...projectRequesterReviewKey(birth), runSignIns: opened.runSignIns, reviewRoles: opened.reviewRoles };
    return opened?.reviewRunKey && opened.runSignIns && opened.reviewRoles
      ? projectContinuedRequesterReviewKey(opened.reviewRunKey, opened.runSignIns, opened.reviewRoles) : undefined;
  };
  const resolveContext = async (context: RpcActionExecutorContext | undefined, invocation?: Readonly<{ actionId: ActionId; input: unknown }>) => {
    const currentWorkspaceWrites = harness.deps.getCurrentWorkspaceWrites?.();
    const credential = params.credentials && hasStoredSessionCredentialProvenance(params.credentials) ? 'terminal' : 'api_token';
    let surface = context?.surface ?? 'cli';
    // RPC receivers already have the verified caller stamp; an unstamped RPC stays automation.
    // This process's own sign-in says nothing about who called.
    let authority = surface === 'rpc' ? context?.authority ?? 'account_automation'
      : context?.authority === 'account_automation' ? 'account_automation' : resolveInvocationAuthority({
        credential, surface,
      });
    let authorization = context?.externalActionExecutionAuthorization;
    const reviewKey = await resolveReviewKey(authorization);
    const sessionBinding = authorization && 'authentication' in authorization.binding
      && authorization.binding.sessionActionOrigin ? authorization.binding : null;
    const privateKey = params.externalActionMachineRequestPrivateKey;
    const admission = context?.machineAdmission;
    // The verified receiver carrier identifies this copy. The App press admitted it,
    // so the custodian's credential and saved Ask cannot decide for the requester.
    const actionId = invocation?.actionId;
    const restrictedCopyPress = context?.surface === 'ui' && authorization
      && isProjectWorkspaceSyncOpenActionV1(actionId)
      && readRestrictedProjectCopySourceSeal(authorization)
      && readRetainedVerifiedExternalActionRequester(authorization)
      && isHomeAdmittedPresentUserHostInvocation(context, actionId)
      ? { actionId, requestId: authorization.binding.requestId, approvalRequired: false as const }
      : undefined;
    if (restrictedCopyPress) authority = 'present_user';
    const requesterAccount = authorization?.requesterAccountProjection;
    const requesterHttp = authorization?.requesterHttpProjection;
    // Voice Send reaches this receiver with the Session resolved from its signed Machine route.
    const admittedVoiceSend = Boolean(authorization && surface === 'voice'
      && invocation?.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1
      && authorization.binding.actionId === invocation.actionId
      && readRetainedVerifiedExternalActionRequester(authorization));
    const admittedPrivateHostCustody = Boolean(authorization
      && readExternalActionBindingAuthority(authorization.binding) === 'present_user'
      && (surface === 'ui' || admittedVoiceSend) && context?.authority === 'present_user' && context.actionCaller?.kind === 'host'
      && context.causalPermissionAuthority == null
      && requesterAccount && requesterHttp
      && requesterAccount.accountId === runtimeAccountId && requesterAccount.serverId === params.serverId
      && requesterAccount.accountEncryptionMode === authorization.binding.accountEncryptionMode
      && requesterHttp.accountId === runtimeAccountId && requesterHttp.serverId === params.serverId
      && requesterHttp.serverIdentityId === authorization.binding.serverIdentityId
      && requesterHttp.accountEncryptionMode === authorization.binding.accountEncryptionMode
      && normalizeServerHttpBaseUrl(requesterHttp.serverHttpBaseUrl)
        === normalizeServerHttpBaseUrl(params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl())
      && await requesterAccount.isCurrent().catch(() => false)
      && !Boolean(context.signal?.aborted)
      && await requesterHttp.isCurrent().catch(() => false)
      && !Boolean(context.signal?.aborted));
    // Ordinary Account host ingress retains its human cause only at its exact
    // credential-backed receiver, after the incumbent Home verifier checks
    // the installed destination's signed request. A raw origin cannot confer it.
    const admittedReconciledSession = Boolean(authorization
      && (admittedPrivateHostCustody || admittedVoiceSend)
      && authorization.binding.target.kind === 'machine'
      && authorization.binding.target.machineId === authorization.binding.machineId
      && context?.externalActionTarget?.kind === 'session'
      && context.defaultSessionId === context.externalActionTarget.sessionId);
    const ordinaryAccountHostBinding = authorization && 'authentication' in authorization.binding
      && !authorization.binding.sessionActionOrigin
      && (surface === 'ui' || surface === 'voice' && context?.actionCaller?.kind === 'host'
        && readExternalActionBindingAuthority(authorization.binding) === 'present_user')
      && context?.authority === 'present_user'
      && privateKey && params.serverId && params.serverIdentityId === authorization.binding.serverIdentityId
      && runtimeAccountId === authorization.binding.accountId
      && (runtimeAccountId === authorization.binding.custodianAccountId || admittedPrivateHostCustody)
      && params.externalActionMachineInstallationId === authorization.binding.installationId
      && context.actionRequestId === authorization.binding.requestId
      && context.defaultSessionMachineId === authorization.binding.machineId
      && (sameStrictJsonValue(context.externalActionTarget, authorization.binding.target) || admittedReconciledSession)
      ? authorization.binding : null;
    // A managed controller keeps its own Account custody. The verified Home
    // root plus exact installed codec preserves the requester's direct click;
    // neither the custodian credential nor a raw UI label supplies that cause.
    let managedControllerUiBinding: NonNullable<typeof authorization>['binding'] | null = null;
    if (authorization
      && readExternalActionBindingAuthority(authorization.binding) === 'present_user'
      && isManagedControllerCodecRootV1(authorization.binding)
      && authorization.binding.accountId !== authorization.binding.custodianAccountId
      && runtimeAccountId === authorization.binding.custodianAccountId
      && !authorization.binding.sessionActionOrigin && !authorization.binding.workflowActionOrigin
      && surface === 'ui' && context?.authority === 'present_user' && context.actionCaller?.kind === 'host'
      && context.causalPermissionAuthority == null && privateKey && params.serverId
      && params.serverIdentityId === authorization.binding.serverIdentityId
      && params.externalActionMachineInstallationId === authorization.binding.installationId
      && context.actionRequestId === authorization.binding.requestId
      && context.defaultSessionMachineId === authorization.binding.machineId
      && sameStrictJsonValue(context.externalActionTarget, authorization.binding.target)
      && requesterHttp && requesterHttp.accountId === authorization.binding.accountId
      && requesterHttp.serverId === params.serverId && requesterHttp.serverIdentityId === authorization.binding.serverIdentityId
      && requesterHttp.accountEncryptionMode === authorization.binding.accountEncryptionMode
      && normalizeServerHttpBaseUrl(requesterHttp.serverHttpBaseUrl)
        === normalizeServerHttpBaseUrl(params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl())
      && !context.signal?.aborted && await requesterHttp.isCurrent().catch(() => false) && !context.signal?.aborted) {
      try {
        const codec = readRestrictedSessionBirthCarrier(authorization) ?? await openInstalledControllerCodec({ authorization,
          machineId: authorization.binding.machineId, installationId: authorization.binding.installationId,
          serverIdentityId: authorization.binding.serverIdentityId,
          installationPrivateKey: typeof privateKey === 'string' ? decodeBase64(privateKey, 'base64url') : privateKey });
        if (codec?.invocation?.caller.kind === 'host' && codec.invocation.surface === 'ui'
          && codec.invocation.authority === 'present_user') managedControllerUiBinding = authorization.binding;
      } catch { /* A malformed installation key cannot confer a human cause. */ }
    }
    // Only the live registered Machine ingress can install receiver custody.
    // A source factory with the same Home proof does not acquire the foreign key.
    const admittedReceiver = Boolean(sessionBinding && admission && context?.verifyMachineAdmissionCurrent && privateKey && params.serverId
      && params.serverIdentityId === sessionBinding.serverIdentityId
      && admission.machineId === sessionBinding.machineId
      && admission.installationId === sessionBinding.installationId
      && admission.actorAccountId === sessionBinding.accountId
      && admission.custodianAccountId === sessionBinding.custodianAccountId
      && params.externalActionMachineInstallationId === sessionBinding.installationId
      && context?.defaultSessionMachineId === sessionBinding.sessionActionSource?.machineId
      && sameStrictJsonValue(context.externalActionTarget, sessionBinding.target));
    const sameAccountSignedRpcOptions = Boolean(authorization
      && !('grant' in authorization.binding)
      && !authorization.binding.sessionActionOrigin
      && !authorization.binding.workflowActionOrigin
      && authorization.binding.actionId === 'action.options.resolve'
      && (!invocation || invocation.actionId === 'action.options.resolve')
      && surface === 'rpc'
      && admission
      && context?.verifyMachineAdmissionCurrent
      && privateKey && params.serverId
      && params.serverIdentityId === authorization.binding.serverIdentityId
      && runtimeAccountId === authorization.binding.accountId
      && runtimeAccountId === authorization.binding.custodianAccountId
      && admission.actorAccountId === authorization.binding.accountId
      && admission.custodianAccountId === authorization.binding.custodianAccountId
      && admission.machineId === authorization.binding.machineId
      && admission.installationId === authorization.binding.installationId
      && params.externalActionMachineInstallationId === authorization.binding.installationId
      && context.actionRequestId === authorization.binding.requestId
      && sameStrictJsonValue(context.externalActionTarget, authorization.binding.target));
    if (surface === 'rpc' && authorization && authorization.binding.actionId === 'action.options.resolve'
      && !admittedReceiver && !sameAccountSignedRpcOptions && !authorization.requesterHttpProjection) {
      context?.recordActionStartDiagnostic?.({ phase: 'requester_projection', refusalReason: 'requester_projection_unavailable' });
      return null;
    }
    if ((admittedReceiver || ordinaryAccountHostBinding || managedControllerUiBinding || sameAccountSignedRpcOptions || reviewKey) && authorization && privateKey && params.externalActionMachineInstallationId
      && params.serverId && params.serverIdentityId && context?.externalActionTarget) {
      const originalAuthorization = authorization;
      const projectionRequest = { authorization: originalAuthorization,
        serverId: params.serverId, serverIdentityId: params.serverIdentityId,
        serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
        target: context.externalActionTarget, installationId: params.externalActionMachineInstallationId,
        privateKey, isCurrent: context.verifyMachineAdmissionCurrent, ...(context.signal ? { signal: context.signal } : {}) };
      // The ingress already asked the Home about this Review; a replay carries no such proof and asks again.
      const admittedReviewTarget = requesterHttp?.admittedSessionId
        ? { kind: 'session' as const, sessionId: requesterHttp.admittedSessionId } : originalAuthorization.binding.target;
      const admittedReviewHttp = reviewKey && requesterHttp && readRetainedVerifiedExternalActionRequester(originalAuthorization)
        && requesterHttp.serverId === projectionRequest.serverId
        && originalAuthorization.binding.serverIdentityId === projectionRequest.serverIdentityId
        && originalAuthorization.binding.installationId === projectionRequest.installationId
        && normalizeServerHttpBaseUrl(requesterHttp.serverHttpBaseUrl) === normalizeServerHttpBaseUrl(projectionRequest.serverHttpBaseUrl)
        && sameStrictJsonValue(admittedReviewTarget, projectionRequest.target) ? requesterHttp : undefined;
      const projected = await measureActionStartPhaseV1(context, 'requester_projection', async () => {
        // The exact Session Shell already has a verified Home request and installed codec.
        if (managedControllerUiBinding && readRestrictedSessionShellTargetV1(managedControllerUiBinding)) {
          return context.signal?.aborted ? null : originalAuthorization;
        }
        if (!admittedReviewHttp) return projectExternalActionRequesterHttpAuthorization(projectionRequest);
        return await admittedReviewHttp.isCurrent().catch(() => false) && !context.signal?.aborted ? originalAuthorization : null;
      });
      if (!projected) {
        context?.recordActionStartDiagnostic?.({ phase: 'requester_projection', refusalReason: 'requester_projection_unavailable' });
        return null;
      }
      authorization = projected;
      const retainedRequester = ordinaryAccountHostBinding || managedControllerUiBinding
        ? readRetainedVerifiedExternalActionRequester(originalAuthorization) : undefined;
      if (retainedRequester) {
        if (projected.token !== originalAuthorization.token
          || !sameStrictJsonValue(projected.binding, originalAuthorization.binding)) return null;
        authorization = retainVerifiedExternalActionRequester({ ...retainedRequester, authorization: projected });
        if (originalAuthorization.binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1
          || originalAuthorization.binding.restrictedRunResume === true) {
          const runSignIns = readScopedRunSignIns(originalAuthorization);
          if (runSignIns) retainScopedRunSignIns(authorization, runSignIns);
        }
        rebindRequestPluginCollectionQuery(originalAuthorization, authorization);
      }
      copyAdmittedStart(originalAuthorization, authorization);
      const pressedWorkflowMaterial = readPressedWorkflowMaterial(originalAuthorization);
      if (pressedWorkflowMaterial) retainPressedWorkflowMaterial(authorization, pressedWorkflowMaterial);
      const workspaceSyncRows = readRequesterWorkspaceSyncRows(originalAuthorization);
      if (workspaceSyncRows) retainRequesterWorkspaceSyncRows(authorization, workspaceSyncRows);
      if (ordinaryAccountHostBinding || managedControllerUiBinding) authority = 'present_user';
      // Contributed plugin Actions never declare the transport-only 'rpc' surface;
      // a verified same-account signed RPC options lookup resolves CLI-visible options.
      if (sameAccountSignedRpcOptions) surface = 'cli';
    }
    // Home signed who pressed this start on a Machine they may use with Restricted access, and this
    // Machine's ingress verified it. The installed credential is the custodian's and can't answer that.
    if (authorization?.binding.restrictedTarget === true
      && authorization.binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      && invocation?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      && surface === 'ui' && context?.authority === 'present_user' && context.actionCaller?.kind === 'host'
      && readExternalActionBindingAuthority(authorization.binding) === 'present_user'
      && readRetainedVerifiedExternalActionRequester(authorization)) {
      authority = 'present_user';
    }
    const admittedBackupReceiverSetup = invocation
      ? readHostAdmittedBackupReceiverSetupApplyV1({ context, actionId: invocation.actionId, input: invocation.input })
      : null;
    if (admittedBackupReceiverSetup
      && surface === 'ui'
      && params.serverId && params.serverIdentityId === admittedBackupReceiverSetup.binding.serverIdentityId
      && runtimeAccountId === admittedBackupReceiverSetup.requesterAccountId
      && params.externalActionMachineInstallationId === admittedBackupReceiverSetup.receiving.installationId
      && admission
      && admission.machineId === admittedBackupReceiverSetup.receiving.machineId
      && admission.installationId === admittedBackupReceiverSetup.receiving.installationId
      && admission.actorAccountId === admittedBackupReceiverSetup.receiving.actorAccountId
      && admission.role === 'manage'
      && context?.verifyMachineAdmissionCurrent
      && requesterAccount
      && requesterAccount.accountId === runtimeAccountId
      && requesterAccount.serverId === params.serverId
      && requesterAccount.accountEncryptionMode === admittedBackupReceiverSetup.binding.accountEncryptionMode
      && !context.signal?.aborted
      && await requesterAccount.isCurrent().catch(() => false)
      && !context.signal?.aborted
      && await context.verifyMachineAdmissionCurrent().catch(() => false)
      && !context.signal?.aborted) {
      authority = 'present_user';
    }
    const credentials = params.credentials;
    if (ordinaryAccountHostBinding && credentials && !params.actionsSettingsProvider) {
      const managedAction = ManagedMachineActionIdV1Schema.safeParse(ordinaryAccountHostBinding.actionId);
      if (managedAction.success && getActionSpec(managedAction.data).sideEffectClass !== 'read') {
        // The ordinary receiver has this acquiring Account's credential, not a
        // reviewed Session policy. Fetch its persisted policy before Ask-first
        // preparation; retain the refresh owner's existing cache fallback.
        await runWithServerHttpBaseUrl(params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), () =>
          refreshAccountSettingsForMinimumVersion({ credentials, mode: 'blocking', forceRefresh: true }));
      }
    }
    // The original Session issuer and the selected receiver are the same
    // installed controller here. A foreign controller must use its own existing
    // receiver signer, never the originating Session host's private key.
    const canSignOriginalSessionApproval = Boolean(sessionBinding && privateKey
      && params.serverIdentityId === sessionBinding.serverIdentityId
      && runtimeAccountId === sessionBinding.accountId
      && context?.defaultSessionMachineId === sessionBinding.machineId
      && params.externalActionMachineInstallationId === sessionBinding.installationId
      && sessionBinding.sessionActionSource?.machineId === sessionBinding.machineId
      && sessionBinding.sessionActionSource.installationId === sessionBinding.installationId);
    // The accepted Run retains its original Home root. Reuse this installed
    // signer's custody for approval input without admitting the principal again.
    const approvalAuthorization = authorization ?? (context?.actionCaller?.kind === 'workflowRun'
      ? readWorkflowRunRequesterStartV1(context.actionCaller.authorization) : undefined);
    const canSignWorkflowApproval = Boolean(context?.actionCaller?.kind === 'workflowRun' && approvalAuthorization && privateKey
      && params.serverIdentityId === approvalAuthorization.binding.serverIdentityId
      && runtimeAccountId === approvalAuthorization.binding.accountId
      && params.externalActionMachineInstallationId === approvalAuthorization.binding.installationId);
    const signExternalActionApprovalInput: ActionExecutorContext['signExternalActionApprovalInput'] =
      context?.signExternalActionApprovalInput
      ?? ((ordinaryAccountHostBinding || managedControllerUiBinding || canSignOriginalSessionApproval || canSignWorkflowApproval || admittedReceiver && runtimeAccountId === sessionBinding?.accountId)
        && approvalAuthorization && privateKey ? ({ actionId, input, target, authorization: suppliedAuthorization, requesterConfirmation, sessionTargetsV1 }) => {
        if (suppliedAuthorization.token !== approvalAuthorization.token
          || !sameStrictJsonValue(target, approvalAuthorization.binding.target)
            && !isScmRefineSavedSessionScopeV1(approvalAuthorization, { actionId, target, input })) throw new Error('approval_origin_unavailable');
        return signExternalActionApprovalInputV1({ authorizationToken: approvalAuthorization.token,
          actionId, input, target, privateKey, ...(requesterConfirmation ? { requesterConfirmation } : {}),
          ...(sessionTargetsV1 ? { sessionTargetsV1 } : {}) }, signCliMachineInstallationMessage);
      } : undefined);
    if (authorization && reviewKey && !readRequesterReviewKey(authorization)) retainRequesterReviewKey(authorization, reviewKey);
    const requesterPolicy = restrictedCopyPress ?? readExternalActionRequesterPolicy(actionId, context);
    // Requester projection can wrap a verified root. Keep its receipt paired with the authorization used for the effect.
    const previousRequester = context?.verifiedExternalActionRequester;
    const verifiedRequester = authorization && previousRequester && previousRequester.authorization !== authorization
      && isSameRetainedVerifiedExternalActionRequester(previousRequester.authorization, authorization)
      ? { ...previousRequester, ...readRetainedVerifiedExternalActionRequester(authorization) }
      : undefined;
    const originalEnvelope = context?.originalActionEnvelope;
    const prepareChildEvidence: ActionExecutorContext['prepareNestedApprovalKeyEvidence'] =
      canSignOriginalSessionApproval && authorization && credentials && originalEnvelope && !context.prepareNestedApprovalKeyEvidence
        ? root => {
            const encryption = projectInstalledAccountEncryption(credentials);
            return encryption?.accountContentEncryption
              ? prepareNestedApprovalKeyEvidence(authorization, originalEnvelope, encryption.material, false)(root) : undefined;
          }
        : undefined;
    return ({
    ...(context ?? {}),
    ...(restrictedCopyPress ? { externalRequesterPolicy: restrictedCopyPress } : {}),
    ...(authorization ? { externalActionExecutionAuthorization: authorization } : {}),
    ...(verifiedRequester ? { verifiedExternalActionRequester: verifiedRequester } : {}),
    ...((currentWorkspaceWrites || context?.workspaceWrites) ? {
      workspaceWrites: resolveWorkspaceWritesV1(currentWorkspaceWrites, context?.workspaceWrites),
    } : {}),
    surface,
    authority,
    ...(signExternalActionApprovalInput ? { signExternalActionApprovalInput } : {}),
    ...(prepareChildEvidence ? { prepareNestedApprovalKeyEvidence: prepareChildEvidence } : {}),
    ...(canSignOriginalSessionApproval && authorization && credentials && context?.originalActionEnvelope
      ? { prepareDeploymentSaveApprovalKeyEvidence: prepareDeploymentSaveApprovalKeyEvidence(
          authorization, context.originalActionEnvelope, credentials) } : {}),
    // Token-only callers retain this host's existing Account binding. The
    // shared harness stamps credentialed hosts; Session-only MCP has no such credentials.
    ...(!params.credentials && surface !== 'rpc' && !context?.machineAdmission
      && context?.runtimeAccountId === undefined && runtimeAccountId ? { runtimeAccountId } : {}),
    ...(!requesterPolicy ? { actionsSettings: actionSettingsProvider.getActionsSettings() } : {}),
    sessionAgentSpawnPolicyV1: context?.sessionAgentSpawnPolicyV1
      ?? (!requesterPolicy ? actionSettingsProvider.getAccountSettings?.()?.sessionAgentSpawnPolicyV1 : undefined),
    });
  };
  const prepareSessionSpawn = harness.deps.prepareSessionSpawnNewInput;
  return { ...harness, executor: {
    requestApprovalForAdmittedInvocation: async args => {
      const context = await resolveContext(args.context, { actionId: args.actionId, input: args.input });
      if (!context) return actionStartTargetUnavailableV1(args.context, 'cli_context', 'requester_projection_unavailable');
      return await base.requestApprovalForAdmittedInvocation({ ...args, context });
    },
    admitContributedSessionReadSet: base.admitContributedSessionReadSet,
    readApprovalScope: base.readApprovalScope,
    observeRecordedApprovalExecution: harness.observeRecordedApprovalExecution,
    prepareExecutionRunStartPreset: async (input, context) => {
      const parsed = ExecutionRunStartInputSchema.safeParse(input);
      if (!parsed.success) return actionInputValidationFailure(parsed.error);
      try {
        return await prepareRunStartPresetV1(EXECUTION_RUN_START_ACTION_ID_V1, parsed.data, context, harness.deps);
      } catch (error) {
        const refusal = !context.signal?.aborted && parseActionExecuteFailure(error);
        if (!refusal) throw error;
        return refusal;
      }
    },
    prepareSessionSpawnNewInput: prepareSessionSpawn && (async (input, context) => {
      const opened = context.sessionCreationDefaults ? undefined : await openPersonSessionStartV1(input, harness.deps, context);
      if (opened && !opened.ok) throw createActionExecuteFailureError(opened);
      return prepareSessionStartActionInvocationV1(prepareSessionSpawn, input, opened?.context ?? context, harness.deps, opened?.documents);
    }),
    quoteBoardDigest: async (input, context, budget) => {
      const quote = harness.deps.reportsBoardDigest?.quote;
      if (!quote) return { ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' };
      const resolved = await resolveContext(context);
      if (!resolved) return { ok: false, errorCode: 'requester_account_context_unavailable', error: 'requester_account_context_unavailable' };
      return await quote(input, resolved, budget);
    },
    resolveReviewServices: async context => {
      const authorization = context?.externalActionExecutionAuthorization;
      const reviewKey = await resolveReviewKey(authorization);
      const signedWorkflowReview = authorization?.requesterHttpProjection
        && readRestrictedWorkflowReviewStartBindingV1(authorization.binding);
      // The Run a limited token started for its own Review may still close that Review when it fails, as its settle step does otherwise.
      const ownTokenReview = context !== undefined && authorization?.binding.accountId === runtimeAccountId
        && readAdmittedLimitedTokenReviewWorkflowV1(context) !== undefined;
      if (!reviewKey && !signedWorkflowReview && !ownTokenReview
        && !await canUseLocalRuntimeReviewAccount(context, runtimeAccountId ?? null, params.serverId)) return {};
      const resolvedContext = await resolveContext(context);
      if (!resolvedContext) return {};
      const comments = reviewKey || signedWorkflowReview || ownTokenReview ? undefined : harness.deps.reviewCommentAction;
      const invoke = <T>(operation: () => T): T => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, operation) : operation();
      const boundComments: ActionExecutorDeps['reviewCommentAction'] = comments ? Object.assign(
        (request: Parameters<typeof comments>[0]) => invoke(() => comments(request)),
        { createBatch: comments.createBatch && ((...args: Parameters<NonNullable<typeof comments.createBatch>>) =>
          invoke(() => comments.createBatch!(...args))) },
      ) : undefined;
      return {
        ...(harness.deps.reviewRecords ? { records: harness.deps.reviewRecords(resolvedContext) } : {}),
        ...(boundComments ? { comments: boundComments } : {}),
      } satisfies CliReviewServices;
    },
    prepare: async (actionId, input, context, options) => {
      const denied = filesystemRequesterAuthorityFailure(actionId, context)
        ?? await requesterPrivateEffectAuthorityFailure(actionId, input, context);
      if (denied) return { kind: 'settled' as const, result: denied };
      const resolvedContext = await measureActionStartPhaseV1(context, 'cli_context', () => resolveContext(context, { actionId, input }));
      if (!resolvedContext) return { kind: 'settled' as const,
        result: actionStartTargetUnavailableV1(context, 'cli_context', 'requester_projection_unavailable') };
      const unread = unreadSettingsFailure(actionId, resolvedContext);
      if (unread) return { kind: 'settled' as const, result: unread };
      // The committed Machine registry owns prepared Machine dispatch. The
      // Account route is selected here for other qualified Workflow calls.
      const workflowAction = params.pluginActionExecutionOwner === 'current_process' && params.accountPluginActions
        && resolvedContext.actionCaller?.kind === 'workflowRun' ? readPluginActionExecutionReference(actionId, input) : null;
      const localWorkflowAction = workflowAction !== null && hasBoundMachineAction(workflowAction);
      if (isPluginActionExecutionDispatchId(actionId) && usesPluginPlacement(actionId, input, resolvedContext) && !localWorkflowAction) {
        // Preparation must not bypass the placement owner or run an effect.
        // The same admitted invocation settles once when its caller runs it.
        let result: Promise<ActionExecuteResult> | undefined;
        return { kind: 'ready' as const, invocation: { run: () =>
          result ??= awaitCliActionResult(() => pluginExecutor.execute(actionId, input, resolvedContext), context?.signal,
            retainAutomaticPaidActionResultAfterStop(actionId, input, resolvedContext)) } };
      }
      const prepared = await base.prepare(actionId, input, resolvedContext, options);
      // The committed Action owner handles Stop for the Workflow and can return an accepted effect after cancellation.
      if (localWorkflowAction && actionId === ACTION_INVOKE_ACTION_ID_V1) return prepared;
      if (prepared.kind !== 'ready') return prepared;
      return { ...prepared, invocation: { ...prepared.invocation,
        run: () => awaitCliActionResult(() => prepared.invocation.run(), context?.signal, actionId === REVIEW_START_ACTION_ID_V1),
      } };
    },
    execute: async (actionId, input, context) => {
      const denied = filesystemRequesterAuthorityFailure(actionId, context)
        ?? await requesterPrivateEffectAuthorityFailure(actionId, input, context);
      if (denied) return denied;
      const resolvedContext = await measureActionStartPhaseV1(context, 'cli_context', () => resolveContext(context, { actionId, input }));
      if (!resolvedContext) return actionStartTargetUnavailableV1(context, 'cli_context', 'requester_projection_unavailable');
      const unread = unreadSettingsFailure(actionId, resolvedContext);
      if (unread) return unread;
      // An admitted Review settles its own round after its caller leaves, while the requester's custody is still held.
      return await awaitCliActionResult(() => pluginExecutor.execute(actionId, input, resolvedContext), context?.signal,
        actionId === REVIEW_START_ACTION_ID_V1 || retainAutomaticPaidActionResultAfterStop(actionId, input, resolvedContext));
    },
    continueConfidentialApprovalRequest: async (input, context) => {
      const resolvedContext = await measureActionStartPhaseV1(context, 'cli_context', () => resolveContext(context));
      return resolvedContext ? await base.continueConfidentialApprovalRequest(input, resolvedContext)
        : actionStartTargetUnavailableV1(context, 'cli_context', 'requester_projection_unavailable');
    },
    replayApprovedApprovalRequest: async (args, machineIngress) => await base.replayApprovedApprovalRequest({ ...args,
      // These facts come from this actual credentialed Home, not editable
      // Artifact metadata or an RPC caller's claimed Account. The existing
      // admitted callerAuthority remains separate and is not upgraded here.
      currentAccount: runtimeAccountId && params.serverId && params.serverIdentityId ? {
        accountId: runtimeAccountId, serverId: params.serverId, serverIdentityId: params.serverIdentityId,
        actionsSettings: actionSettingsProvider.getActionsSettings(),
      } : undefined,
    }, machineIngress),
  } };
}
