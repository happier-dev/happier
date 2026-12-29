import { readExternalActionRequesterPolicy } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { randomUUID } from 'node:crypto';
import { logger } from '@/ui/logger';
import { StoredApprovalRequestSchema, isHistoricalPublishApprovalRequestV2, isUnansweredSessionSecretTargetFailureV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildActionExecuteResultFromRecordedApprovalExecution, createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { APPROVAL_NOT_SUPPORTED_REASONS_V1, createActionExecuteFailureError, createApprovalNotSupportedFailureV1, REQUESTER_READMISSION_REQUIRED_REASON_V1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { hasOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { isReviewAgentRunActionIdV1, SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveBoundSessionSecretRequestTarget } from '@happier-dev/protocol/actions/executor/sessionSecretRequestTarget';
import { decideApprovalRequestTransition, settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { isTargetApproval } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { normalizeActionsSettingsV1, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { isDiscussionInviteActionIdV1 } from '@happier-dev/protocol/discussions/actionIds';
import { isActionEnabledWithSessionMemory, resolveActionSurfaceAvailability } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { resolveRuntimeActionExecutionFamily } from '@happier-dev/protocol/actions/executor/dispatch';
import { parseLocalServiceDomainActionRpcRequest, readLocalServiceControlActionRequest } from '@happier-dev/protocol/actions/specs/localServices';
import type { DaemonLocalServiceLauncherStartRequestV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { ProjectWorkerStatusInputV1Schema } from '@happier-dev/protocol/actions/specs/projectWorkers';
import { PROJECT_FINITE_ACTION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps, ActionId } from '@happier-dev/protocol';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, isDeploymentBackupActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentTemplateInstantiateInputV1Schema, projectDeploymentTemplateInstantiationResultV1 } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';

import { createActionSettingsProvider, type RuntimeActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

import { createCliActionDeps } from './createCliActionDeps';
import { ensureOrStartThroughStart } from './cliActionDeps/executionRuns';
import { readControllerDeploymentDispatch, relaysWorkflowDeploymentBackup } from './controllerDeploymentDispatch';
import { createActionExecutionHookDeps } from './createActionExecutionHookDeps';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { consumeDeferredCliApprovalResult, subscribeCliApprovalChanges, type CliApprovalRequestedHandler } from './approvals/deferredResult';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { readRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { timeWebLatencyPhase } from '@/daemon/externalActions/webLatencyTrace';
import { createLiveCliApprovalOrigin } from './approvals/liveOrigin';
import { carriesNativeConfirmation } from '@/daemon/actionOperations/nativeConfirmation';
import type { ArtifactRequestAuthorizationHeaders } from '@/api/artifacts/accountArtifactStore';
import { createCliApprovalsArtifactStore } from './approvals/artifactStore';
import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext, requesterAccountEncryptionMode } from '@/daemon/sessionEncryption/requesterAccountActionContext';

type MutableActionExecutorDeps = {
  -readonly [Key in keyof ActionExecutorDeps]: ActionExecutorDeps[Key];
};

type ApprovalWaitForDecisionArgs = Parameters<NonNullable<ActionExecutorDeps['approvalsWaitForDecision']>>[0];
type ApprovalResolveBlockingDecisionArgs = Parameters<NonNullable<ActionExecutorDeps['approvalsResolveBlockingDecision']>>[0];
type ApprovalUpdateArgs = Parameters<NonNullable<ActionExecutorDeps['approvalsUpdate']>>[0];
type ApprovalCreateArgs = Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0];

export { consumeDeferredCliApprovalResult } from './approvals/deferredResult';

/**
 * Original CLI admission defers Ask to the receiving Account, which decides with its own policy and the
 * receiver-visible invocation (CLI surface, caller authority). A host-only Ask that Account policy cannot
 * preserve refuses before dispatch rather than creating an unsigned approval. Both answers come from the
 * shared approval router; no caller re-decides either side.
 */
export function isUnpreservableOriginalCliApproval(actionId: ActionId, input: unknown, context: ActionExecutorContext,
  hostSettings: ActionsSettingsV1, provider: Pick<RuntimeActionSettingsProvider, 'getAccountSettings'>): boolean {
  const spec = getActionSpec(actionId);
  const required = (settings: ActionsSettingsV1, routedContext: ActionExecutorContext) =>
    resolveActionApprovalRouting({ actionId, spec, input, settings, context: routedContext }).required;
  if (!required(hostSettings, { ...context, surface: 'cli' })) return false;
  const accountSettings = provider.getAccountSettings?.();
  return !accountSettings || !required(normalizeActionsSettingsV1(accountSettings.actionsSettingsV1),
    { surface: 'cli', authority: context.authority });
}

/** Extra host-local requester custody; never an Action, SDK or transported field. */
export type RecordedApprovalExecutionObservationArgs = Readonly<{
  artifactId: string;
  expectedOrigin: Readonly<{ actionId: string; requestId: string; accountId: string; serverIdentityId: string; machineId: string }>;
  signal: AbortSignal;
  /** The caller already observed settlement and needs only the exact private result. */
  terminalReceipt?: true;
  /** Exact contributed Action hold being reclaimed by its Workflow coordinator. */
  workflowTarget?: Readonly<{ runId: string; qualifiedActionId: string }>;
  /** The containing lifecycle decides whether abort withdraws work or only detaches this waiter. */
  shouldWithdrawOnAbort?(): boolean;
  isCurrent?(): Promise<boolean>;
  authorizationHeaders?: ArtifactRequestAuthorizationHeaders;
  accountEncryptionMode?: 'plain' | 'e2ee';
}>;

export function createCliActionExecutorHarness(
  params: Parameters<typeof createCliActionDeps>[0] & Readonly<{
    /** Host-owned reviewed policy; never resolved from Action input or endpoint environment. */
    actionsSettingsProvider?: RuntimeActionSettingsProvider;
    /** Current host-read Session choice; omission preserves unbound Account rights. */
    sessionMemoryEnabled?: boolean;
    /** Host prompt/notification for an actual wait; decisions still use approval.request.decide. */
    onApprovalRequested?: CliApprovalRequestedHandler;
    observeHostActionExecution?: ActionExecutorDeps['observeActionExecution'];
    /** Runs already hosted by the daemon use its Browser owner in-process. */
    browserRuntimeActionExecute?: ActionExecutorDeps['runtimeActionExecute'];
  }>,
  overrides?: Partial<ActionExecutorDeps>,
): Readonly<{
  deps: ActionExecutorDeps;
  /** Current-process Account Actions consume the same host context as built-in Actions. */
  resolveContext(context?: ActionExecutorContext, actionId?: string): ActionExecutorContext;
  executor: Omit<ReturnType<typeof createActionExecutor>, 'executeAdmittedClientAction'>;
  observeRecordedApprovalExecution(args: RecordedApprovalExecutionObservationArgs): Promise<ActionExecuteResult>;
}> {
  const coordinator = getSharedBlockingApprovalCoordinator();
  const liveOrigin = createLiveCliApprovalOrigin({ token: params.credentials?.token ?? params.token,
    accountId: readAccountIdFromToken(params.credentials?.token ?? params.token),
    serverUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
    decide: (input, context) => runOnCapturedHome(() => executor.execute('approval.request.decide', input, context)),
  });
  const browserSessionId = params.sessionId;
  // Nested widget admission must see this host's final registry/transport
  // bindings, including the committed input-type dependencies installed below.
  const baseDeps = createCliActionDeps(params, () => rawDeps);
  const baseDepsForRuntime = (() => {
    if (!params.actionsSettingsProvider || params.actionsSettingsProvider.getAccountSettings) {
      return baseDeps;
    }
    // A reviewed runtime-only policy has no Account authority. Keep its
    // Session Action dependencies, but do not let the restricted bearer make
    // the Account-private approval Artifact carrier appear available.
    const {
      approvalsList: _approvalsList,
      approvalsCreate: _approvalsCreate,
      approvalsReadContinuation: _approvalsReadContinuation,
      approvalsGet: _approvalsGet,
      approvalsUpdate: _approvalsUpdate,
      ...scopedDeps
    } = baseDeps;
    return scopedDeps;
  })();
  const actionSettingsProvider = params.actionsSettingsProvider ?? createActionSettingsProvider();
  const originationSettingsProvider = params.actionsSettingsProvider ?? createActionSettingsProvider({
    scopeKey: resolveAccountSettingsScopeKeyForToken(params.token),
  });
  // While this computer doesn't know an encrypted person's choices, stand-ins switch off what an Agent does by itself.
  // Their sealed decision already admitted a Workflow step's own Agent, so its start and its later messages use the
  // defaults. Choices their App has sent apply here as on their own computer.
  // A saved start holds what they chose for that start, so it goes before both.
  const armedActionChoices = params.credentials?.heldWorkflowRun?.birth.launchFacts.actionChoices;
  const readHostActionsSettings = (ctx: ActionExecutorContext) => armedActionChoices ? armedActionChoices : ctx.admittedWorkflowStepStart
    && params.savedSecretOperationContext?.settingsWithheld && !readRequesterActionChoices(readAccountIdFromToken(params.token) ?? '')
    ? normalizeActionsSettingsV1(undefined)
    : params.actionsSettingsProvider?.getActionsSettings()
    ?? ctx.actionsSettings ?? actionSettingsProvider.getActionsSettings();
  const hasAcceptedReservationPolicy = (id: string, ctx: ActionExecutorContext) =>
    isDiscussionInviteActionIdV1(id) && ctx.actionCaller?.kind === 'workflowRun'
      && ctx.actionCaller.discussionModelReservation !== undefined && ctx.actionsSettings != null;
  const isActionEnabled: NonNullable<ActionExecutorDeps['isActionEnabled']> = id =>
    isActionEnabledWithSessionMemory(id, params.sessionMemoryEnabled);
  const requiresOriginalCliFiniteAdmission = (id: string, ctx: ActionExecutorContext) =>
    Object.hasOwn(PROJECT_FINITE_ACTION_RPC_METHODS_V1, id)
      && params.credentials && !params.projectAction && !overrides?.projectAction && !params.machineActionDirectTargetTransport
      && (!params.actionsSettingsProvider || params.actionsSettingsProvider.getAccountSettings)
      && ctx.surface === 'cli' && !ctx.externalActionCredential && !ctx.externalActionExecutionAuthorization
      && !ctx.rpcSessionAuthorization && (!ctx.actionCaller || ctx.actionCaller.kind === 'host');
  // The canonical applier combines retained invitation restrictions after the current profile.
  const readActionsSettings = readHostActionsSettings;
  // Original CLI finite admission defers Ask to the receiving signed Machine root; projectAction
  // refuses a host-only Ask that the Account cannot preserve before anything is sent.
  const readApprovalOwner = (id: string, ctx: ActionExecutorContext) =>
    requiresOriginalCliFiniteAdmission(id, ctx) ? 'receiver' as const : 'local' as const;
  const rawDeps: MutableActionExecutorDeps = {
    ...baseDepsForRuntime,
    ...(params.onApprovalRequested?.presentPreparedWorkflowStart ? {
      presentUserActionConfirmation: params.onApprovalRequested.presentPreparedWorkflowStart,
    } : {}),
    projectAction: async args => {
      if (requiresOriginalCliFiniteAdmission(args.actionId, args.context)
        && isUnpreservableOriginalCliApproval(args.actionId, args.input, args.context,
          readHostActionsSettings(args.context), originationSettingsProvider)) {
        return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
      }
      return await baseDepsForRuntime.projectAction!(args);
    },
    approvalsWaitForDecision: async (args: ApprovalWaitForDecisionArgs) => {
      const serverUrl = params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
      const lifetime = rawDeps.hostActionApprovalLifetime;
      const result = await timeWebLatencyPhase('approval.wait', async () => {
        const notificationLifetime = new AbortController();
        const signal = args.signal ? AbortSignal.any([args.signal, notificationLifetime.signal]) : notificationLifetime.signal;
        const observerLifetime = new AbortController();
        const observerSignal = args.signal ? AbortSignal.any([args.signal, observerLifetime.signal]) : observerLifetime.signal;
        const pending = coordinator.waitForDecision({
        artifactId: args.artifactId,
        request: args.request,
        serverId: args.serverId,
        signal: observerSignal,
        subscribeChanges: subscribeCliApprovalChanges({
          // The Artifact store uses Account credentials; the Session transport
          // bearer cannot subscribe to the Account's decision invalidations.
          token: params.credentials?.token ?? params.token,
          serverHttpBaseUrl: serverUrl,
          artifactId: args.artifactId,
        }),
        readRequest: async () => {
          const getApproval = rawDeps.approvalsGet;
          return getApproval ? await runWithServerHttpBaseUrl(serverUrl, () => getApproval({
            artifactId: args.artifactId,
            serverId: args.serverId ?? null,
          })) : null;
        },
        });
        try {
          liveOrigin.waiterReady(args.artifactId);
          // An external decision may settle while this terminal is prompting.
          // End that prompt with the wait; a prompt/decision failure must also
          // release the observer instead of leaving an invisible local waiter.
          const notification = Promise.resolve().then(() => params.onApprovalRequested?.(args.artifactId, signal,
            decision => executor.execute('approval.request.decide', { artifactId: args.artifactId, decision },
              resolveContext({ surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, signal },
                'approval.request.decide'))));
          return await Promise.race([pending, notification.then(result => {
            if (result && !result.ok) throw createActionExecuteFailureError(result);
            return pending;
          })]);
        } catch (error) {
          observerLifetime.abort();
          throw error;
        } finally {
          notificationLifetime.abort();
        }
      }, undefined, () => ({ artifactId: args.artifactId,
        ...(args.request.v === 2 ? { executionRequestId: args.request.executionOriginV1.requestId } : {}),
        ...(lifetime && 'operationId' in lifetime ? { operationId: lifetime.operationId } : {}),
        signalMatchesHostLifetime: Boolean(lifetime && args.signal === lifetime.signal),
        signalAborted: args.signal?.aborted === true,
        liveWaiterCount: coordinator.getLiveWaiterCount(args.artifactId),
      }));
      const decision = { ...result, request: StoredApprovalRequestSchema.parse(result.request) };
      if (result.decision === 'approve' && result.tokenExecution) {
        Object.defineProperty(decision, 'tokenExecution', { value: result.tokenExecution, enumerable: false });
      }
      return decision;
    },
    approvalsResolveBlockingDecision: async (args: ApprovalResolveBlockingDecisionArgs) => {
      let resolved: boolean | undefined;
      return await timeWebLatencyPhase('approval.resolve_blocking', async () => {
        const result = await coordinator.resolveBlockingDecision({
          artifactId: args.artifactId,
          request: args.request,
          decision: args.decision,
          decisionAuthority: args.decisionAuthority,
          ...(args.tokenExecution ? { tokenExecution: args.tokenExecution } : {}),
        });
        resolved = result.resolved;
        return result;
      }, undefined, () => ({ artifactId: args.artifactId,
        ...(args.request.v === 2 ? { executionRequestId: args.request.executionOriginV1.requestId } : {}),
        liveWaiterCount: coordinator.getLiveWaiterCount(args.artifactId),
        ...(resolved === undefined ? {} : { resolved }),
      }));
    },
    isActionEnabled,
    readActionsSettings,
    readApprovalOwner,
    runtimeActionExecute: async args => {
      // Browser and Computer use this host's authenticated daemon IPC. Every other
      // runtime family addresses its Machine through the canonical Machine transport deps.
      const family = resolveRuntimeActionExecutionFamily(args.actionId);
      if (family === 'browser' && params.browserRuntimeActionExecute) return await params.browserRuntimeActionExecute(args);
      if (family !== 'browser' && family !== 'computer'
        && baseDepsForRuntime.runtimeActionExecute) return await baseDepsForRuntime.runtimeActionExecute(args);
      const { createCliBrowserRuntimeActionExecutor } = await import('@/daemon/browser/actions/controlTransport');
      return await createCliBrowserRuntimeActionExecutor({ sessionId: browserSessionId })(args);
    },
    ...createActionExecutionHookDeps(params.observeHostActionExecution),
    ...(overrides ?? {}),
  };
  // An installed backup owner serves its own received roots. A Workflow's backup
  // without one (an approved replay on this daemon) spends the Workflow Home admission.
  const installedBackup = overrides?.deploymentBackupAction;
  const relayedBackup = baseDepsForRuntime.deploymentBackupAction;
  if (installedBackup && relayedBackup) {
    rawDeps.deploymentBackupAction = (actionId, input, context) =>
      relaysWorkflowDeploymentBackup(actionId, context) ? relayedBackup(actionId, input, context) : installedBackup(actionId, input, context);
  }
  const installedRestore = overrides?.deploymentRestore;
  const relayedRestore = baseDepsForRuntime.deploymentRestore;
  if (installedRestore && relayedRestore) {
    rawDeps.deploymentRestore = (input, context) =>
      relaysWorkflowDeploymentBackup(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, context)
        ? relayedRestore(input, context) : installedRestore(input, context);
  }
  const installedRunStart = overrides?.executionRunStart;
  const relayedRunEnsureOrStart = baseDepsForRuntime.executionRunEnsureOrStart;
  if (installedRunStart && relayedRunEnsureOrStart && !overrides?.executionRunEnsureOrStart) {
    rawDeps.executionRunEnsureOrStart = async (sessionId, request, options) => !request.runId && sessionId === params.sessionId
      ? await ensureOrStartThroughStart(installedRunStart, sessionId, request.start, options)
      : await relayedRunEnsureOrStart(sessionId, request, options);
  }
  // A Session host gives its own Run the next turn itself, so the person asking stays with it.
  const continuesHere = (sessionId: string | null, options: Parameters<NonNullable<ActionExecutorDeps['executionRunStreamStart']>>[2]) =>
    sessionId === params.sessionId && options?.runtimeAccountContext?.actionRequestAttributionV1 !== undefined;
  const installedRunSend = overrides?.detachedExecutionRunSend;
  const relayedRunSend = baseDepsForRuntime.detachedExecutionRunSend;
  if (installedRunSend && relayedRunSend) rawDeps.detachedExecutionRunSend = (sessionId, request, options) =>
    (continuesHere(sessionId, options) ? installedRunSend : relayedRunSend)(sessionId, request, options);
  const installedRunStream = overrides?.executionRunStreamStart;
  const relayedRunStream = baseDepsForRuntime.executionRunStreamStart;
  if (installedRunStream && relayedRunStream) rawDeps.executionRunStreamStart = (sessionId, request, options) =>
    (continuesHere(sessionId, options) ? installedRunStream : relayedRunStream)(sessionId, request, options);
  const installedRuntime = overrides?.runtimeActionExecute
    ? baseDeps.bindBrowserRequestRulesWorkspace(overrides.runtimeActionExecute) : undefined;
  if (installedRuntime) rawDeps.runtimeActionExecute = installedRuntime;
  const localMachineId = params.runtimeActionMachineId ?? params.machineActionDirectTargetTransport?.machineId;
  const installedWorker = overrides?.projectWorkerAction;
  if (installedWorker && baseDepsForRuntime.projectWorkerAction) {
    const transport = baseDepsForRuntime.projectWorkerAction;
    rawDeps.projectWorkerAction = async args => {
      // Installed finite workers own Status/retirement only. Sync inspection
      // and Account preferences keep their canonical transports.
      if (args.actionId !== 'projects.worker.status' && args.actionId !== 'projects.worker.copy.retire') {
        return await transport(args);
      }
      if (args.actionId === 'projects.worker.status'
        && localMachineId && ProjectWorkerStatusInputV1Schema.parse(args.input).destination.machineId !== localMachineId) {
        return await transport(args);
      }
      return await installedWorker(args);
    };
  }
  if (installedRuntime && localMachineId && baseDepsForRuntime.runtimeActionExecute) {
    const transport = baseDepsForRuntime.runtimeActionExecute;
    rawDeps.runtimeActionExecute = async args => {
      if (resolveRuntimeActionExecutionFamily(args.actionId) === 'localServices') {
        const control = readLocalServiceControlActionRequest(args.actionId, args.input);
        const domain = parseLocalServiceDomainActionRpcRequest(args.actionId, args.input);
        const start = args.actionId === 'localServices.launcher.start'
          ? args.input as DaemonLocalServiceLauncherStartRequestV1 : undefined;
        const machineId = control?.target.machineId ?? (domain?.success ? domain.data.machineId : undefined)
          ?? start?.machineId;
        if (machineId && machineId !== localMachineId) return await transport(args);
      }
      // The installed owner serves only this Machine's simulators; an addressed
      // other Machine answers (or refuses) through the Machine transport.
      const target = args.context.externalActionTarget;
      if (resolveRuntimeActionExecutionFamily(args.actionId) === 'devices.simulator'
        && target?.kind === 'machine' && target.machineId !== localMachineId) return await transport(args);
      return await installedRuntime(args);
    };
  }
  // A call without the Account's keys still waits on and settles the Ask it created.
  // Every other Ask stays sealed to it.
  const createdApprovalIds = new Set<string>();
  const createdApprovals = params.installedCredentials ? createCliApprovalsArtifactStore({
    credentials: params.installedCredentials, serverId: params.serverId, serverIdentityId: params.serverIdentityId,
    serverHttpBaseUrl: params.serverHttpBaseUrl, resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot,
  }) : null;
  const originalApprovalsGet = rawDeps.approvalsGet;
  if (originalApprovalsGet) {
    rawDeps.approvalsGet = async args => liveOrigin.validateRead(args.artifactId,
      await (createdApprovals && createdApprovalIds.has(args.artifactId) ? createdApprovals.approvalsGet(args) : originalApprovalsGet(args)));
  }
  const accountApprovalsUpdate = rawDeps.approvalsUpdate;
  const originalApprovalsUpdate: typeof accountApprovalsUpdate = accountApprovalsUpdate && (args =>
    createdApprovals && createdApprovalIds.has(args.artifactId) ? createdApprovals.approvalsUpdate(args) : accountApprovalsUpdate(args));
  const originalApprovalsCreate = rawDeps.approvalsCreate;
  const runOnCapturedHome = <T>(run: () => T): T => params.serverHttpBaseUrl
    ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, run)
    : run();
  const missingRequesterApprovalCustody = () => createActionExecuteFailureError({ ok: false,
    errorCode: 'requester_context_unavailable', error: 'requester_context_unavailable', effectAttempted: false });
  const requesterSignInRequiredForApproval = () => createActionExecuteFailureError({
    ...createApprovalNotSupportedFailureV1(APPROVAL_NOT_SUPPORTED_REASONS_V1.requesterSignInRequired), effectAttempted: false });
  const signedAccountApprovalStore = (
    binding: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>['binding'],
    context: ActionExecutorContext | undefined,
    creating: boolean,
  ) => {
    const fullRequester = readRequesterAccountActionContext(context?.externalActionExecutionAuthorization);
    // A guest's Run keeps its questions with the sign-in and the key their device gave it.
    const heldRun = params.credentials?.heldWorkflowRun?.birth.questionKey && params.serverHttpBaseUrl
      && binding.accountId === readAccountIdFromToken(params.credentials.token)
      ? { credentials: params.credentials, authorization: { binding }, serverHttpBaseUrl: params.serverHttpBaseUrl } : undefined;
    const requester = fullRequester ?? readRequesterAccountActionTransportContext(context?.externalActionExecutionAuthorization) ?? heldRun;
    if (!requester) return null;
    const mode = binding.accountEncryptionMode;
    if (creating && mode === 'e2ee' && !hasOwnAccountXWingPublicKey(requester.credentials)) {
      if (requester.credentials.encryption?.type === 'dataKey') {
        const errorCode = 'requester_account_material_unavailable';
        throw createActionExecuteFailureError({ ok: false, errorCode, effectAttempted: false,
          error: 'Request approval again from the requester’s device to refresh its Account credentials.',
          failureCause: { phase: 'approval.artifact_create', errorClass: 'Error', errorCode, httpStatus: null,
            nativeErrorReason: REQUESTER_READMISSION_REQUIRED_REASON_V1 },
        });
      }
      // Token-only requesters cannot seal an Ask on this Machine.
      throw requesterSignInRequiredForApproval();
    }
    const retained = params.requesterSessionBootstrap;
    const store = retained?.readOwnApprovalStore && retained.credentials.token === requester.credentials.token
      && retained.attribution.accountId === binding.accountId && retained.attribution.installationId === binding.installationId
      ? params.decisionApprovalStore : undefined;
    const scopedStore = store ?? createCliApprovalsArtifactStore({
      credentials: requester.credentials, serverId: params.serverId,
      serverIdentityId: requester.authorization.binding.serverIdentityId,
      serverHttpBaseUrl: requester.serverHttpBaseUrl,
      ...(fullRequester ? { operationContext: fullRequester.savedSecretOperationContext } : {}),
      resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot,
      ...(mode ? { getAccountEncryptionMode: async () => mode } : {}),
    });
    return {
      ...scopedStore,
      approvalsCreate: (args: ApprovalCreateArgs) => runWithServerHttpBaseUrl(requester.serverHttpBaseUrl, () => scopedStore.approvalsCreate(args)),
      approvalsReadContinuation: (args: Parameters<typeof scopedStore.approvalsReadContinuation>[0]) =>
        runWithServerHttpBaseUrl(requester.serverHttpBaseUrl, () => scopedStore.approvalsReadContinuation(args)),
      approvalsUpdate: (args: ApprovalUpdateArgs) => runWithServerHttpBaseUrl(requester.serverHttpBaseUrl, () => scopedStore.approvalsUpdate(args)),
    };
  };
  const signedApprovalStoreForRequest = (args: ApprovalCreateArgs | ApprovalUpdateArgs) => {
    const { request } = args;
    // This computer could seal the question to the person, but never read their answer.
    if (!('artifactId' in args) && params.credentials?.heldWorkflowRun && params.credentials.accountXWingPublicKey
      && !params.credentials.heldWorkflowRun.birth.questionKey) throw requesterSignInRequiredForApproval();
    const origin = request.v === 2 && !isHistoricalPublishApprovalRequestV2(request) ? request.executionOriginV1 : null;
    const authorization = origin?.externalActionExecutionAuthorization;
    const binding = authorization?.binding;
    if (binding && 'authentication' in binding && (!('artifactId' in args)
      || args.expectedStatus === 'open' && isUnansweredSessionSecretTargetFailureV1(request))) {
      const store = signedAccountApprovalStore(binding, args.context, !('artifactId' in args));
      // This Machine carries out their request without their sign-in, so it can't save an Ask for them.
      if (!store && binding.accountId !== binding.custodianAccountId) {
        throw 'artifactId' in args ? missingRequesterApprovalCustody() : requesterSignInRequiredForApproval();
      }
      return store;
    }
    const patBinding = binding && 'credentialId' in binding ? binding : null;
    if (patBinding && (!params.credentials || patBinding.accountId !== readAccountIdFromToken(params.credentials.token))) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' });
    }
    // Human review decisions, cancellations, and pre-claim revoked-PAT stale
    // receipts by the owning Account (open -> approved/rejected/canceled,
    // present_user canceling an unclaimed approved request, or pre-claim
    // approved -> failed approval_stale with reason credential_changed when
    // the PAT itself was revoked before any effect) use the incumbent Account
    // store (already verified above to belong to patBinding.accountId).
    // Creation and daemon PAT effect execution/settlement (executing/executed/
    // failed, including post-claim executing -> failed approval_stale) must
    // sign through the PAT external-action carrier and never borrow the
    // installed daemon Account bearer.
    const isPreClaimRevokedPatStale = 'artifactId' in args
      && request.status === 'failed'
      && args.expectedStatus === 'approved'
      && request.v === 2 && request.execution?.ok === false
      && request.execution.effectAttempted === false
      && request.execution.errorCode === 'approval_stale'
      && typeof request.execution.details === 'object' && request.execution.details !== null
      && !Array.isArray(request.execution.details)
      && 'reason' in request.execution.details
      && request.execution.details.reason === 'credential_changed';
    const isAccountReviewDecisionUpdate = 'artifactId' in args
      && (request.status === 'approved' || request.status === 'rejected' || request.status === 'canceled'
        || (request.status === 'failed'
          && request.v === 2 && request.execution?.ok === false
          && request.execution.effectAttempted === false
          && args.context?.authority === 'present_user'
          && request.execution.errorCode === 'approval_canceled')
        || isPreClaimRevokedPatStale);
    if (patBinding && isAccountReviewDecisionUpdate) return null;
    if (patBinding && (!patBinding.accountEncryptionMode || params.serverIdentityId !== patBinding.serverIdentityId
      || !params.externalActionMachineRequestPrivateKey || !params.externalActionMachineInstallationId)) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' });
    }
    return patBinding && params.credentials && authorization
      ? createCliApprovalsArtifactStore({
        credentials: params.installedCredentials ?? params.credentials, serverId: params.serverId,
        serverIdentityId: params.serverIdentityId,
        serverHttpBaseUrl: params.serverHttpBaseUrl,
        resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot,
        getAccountEncryptionMode: async () => patBinding.accountEncryptionMode!,
        approvalAuthorizationHeaders: async request => {
          const signed = resolveExternalActionServerRequestHeaders({
            context: { externalActionExecutionAuthorization: authorization,
              externalActionTarget: patBinding.target },
            effectActionId: patBinding.actionId, method: request.method, path: request.path,
            ...(request.body === undefined ? {} : { body: request.body }),
            daemonToken: params.credentials!.token, serverIdentityId: params.serverIdentityId,
            privateKey: params.externalActionMachineRequestPrivateKey,
            installationId: params.externalActionMachineInstallationId,
          });
          if (!signed.ok) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' });
          }
          return { ...signed.headers, [requesterAccountEncryptionMode]: patBinding.accountEncryptionMode! };
        },
      }) : null;
  };
  const originalReadContinuation = rawDeps.approvalsReadContinuation;
  if (originalReadContinuation) {
    rawDeps.approvalsReadContinuation = async args => {
      const { context } = args;
      if (context.externalActionCredential) return null;
      const binding = context.externalActionExecutionAuthorization?.binding;
      if (binding) {
        if (!('authentication' in binding)) return null;
        const store = signedAccountApprovalStore(binding, context, false);
        if (!store) throw missingRequesterApprovalCustody();
        return store.approvalsReadContinuation(args);
      }
      if (context.surface !== 'cli') return null;
      return runOnCapturedHome(() => originalReadContinuation(args));
    };
  }
  if (originalApprovalsCreate) {
    rawDeps.approvalsCreate = async (args: ApprovalCreateArgs) => {
      const signedApprovalStore = signedApprovalStoreForRequest(args);
      const result = await liveOrigin.publish(args, () => signedApprovalStore
        ? signedApprovalStore.approvalsCreate(args) : originalApprovalsCreate(args));
      createdApprovalIds.add(result.artifactId);
      coordinator.notifyApprovalUpdated({ artifactId: result.artifactId, request: result.request ?? args.request });
      return result;
    };
  }
  if (originalApprovalsUpdate) {
    rawDeps.approvalsUpdate = async (args: ApprovalUpdateArgs) => {
      const retirement = args.expectedStatus === 'open' && isUnansweredSessionSecretTargetFailureV1(args.request);
      // Session retirement can publish outside the originating Action's Home scope.
      const retirementHome = retirement ? params.serverHttpBaseUrl : undefined;
      const notify = (invalidateOnly?: true) => coordinator.notifyApprovalUpdated({ artifactId: args.artifactId,
        request: args.request, ...(invalidateOnly ? { invalidateOnly } : {}) });
      try {
        const signedApprovalStore = signedApprovalStoreForRequest(args);
        const result = signedApprovalStore
          ? await signedApprovalStore.approvalsUpdate(args)
          : await (retirementHome
            ? runWithServerHttpBaseUrl(retirementHome, () => originalApprovalsUpdate(args))
            : originalApprovalsUpdate(args));
        // The exact Session owner has already retired the target. A failed
        // publication cannot keep its local waiter parked on the open Ask.
        if (result?.ok !== false) notify();
        else if (retirement) notify(result.errorCode === 'invalid_transition' || result.errorCode === 'subject_mismatch'
          || result.errorCode === 'version_mismatch' ? true : undefined);
        return result;
      } catch (error) {
        if (retirement) notify();
        throw error;
      }
    };
  }
  const deps = rawDeps as ActionExecutorDeps;
  const executor = createActionExecutor({ ...deps, recordActionOutputDiagnostic: diagnostic => {
    logger.warnLocalFile('[Action] Private failure diagnostic', diagnostic);
    deps.recordActionOutputDiagnostic?.(diagnostic);
  } });
  const runtimeAccountId = params.credentials ? readAccountIdFromToken(params.credentials.token) ?? undefined : undefined;
  // Received RPC dispatch passes its host-built requester context through this harness.
  const resolveContext = (context: (ActionExecutorContext & Pick<RpcActionExecutorContext, 'machineAdmission'>) | undefined,
    actionId?: string) => {
    const accountSettings = !context?.externalActionExecutionAuthorization && context?.surface !== 'rpc'
      ? originationSettingsProvider.getAccountSettings?.() : null;
    // An encrypted guest's settings aren't on this computer. Their choice about costs is then unknown, and the Review asks.
    const requester = actionId && isReviewAgentRunActionIdV1(actionId)
      ? readRequesterAccountActionContext(context?.externalActionExecutionAuthorization) : undefined;
    const paidAutomaticWorkV1 = actionId && isReviewAgentRunActionIdV1(actionId)
      ? context?.externalActionExecutionAuthorization
        ? requester?.accountSettingsContext ? requester.savedSecretOperationContext.readSnapshot()?.settings.paidAutomaticWorkV1 : undefined
        : !context?.runtimeAccountId || context.runtimeAccountId === runtimeAccountId
          ? accountSettings?.paidAutomaticWorkV1 : undefined
      : undefined;
    const receivingRequesterDecision = actionId === 'approval.request.decide' && context?.requesterApprovalDecision;
    return {
      ...(context ?? {}),
      // Placement is captured by this executor, never supplied by its caller.
      ...(localMachineId ? { runtimeActionMachineId: localMachineId } : {}),
      // The requester relay authenticates the person separately. The daemon's
      // credential supplies a default only when no requester Account was admitted.
      ...((context?.surface !== 'rpc' || receivingRequesterDecision) && !context?.machineAdmission && !context?.externalActionExecutionAuthorization
        && context?.runtimeAccountId === undefined && runtimeAccountId ? { runtimeAccountId } : {}),
      // A received Action already represents another origin. Do not recheck the
      // controller's Account preference, including on same-Account reception.
      ...(accountSettings ? { managedMachineCreationEnabled: accountSettings.managedMachineCreationEnabled } : {}),
      ...(paidAutomaticWorkV1 === undefined ? {} : { paidAutomaticWorkV1 }),
      ...(params.serverId ? { serverId: params.serverId } : {}),
      ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
      ...(params.actionsSettingsProvider && !readExternalActionRequesterPolicy(actionId, context)
        ? { actionsSettings: actionId && context && hasAcceptedReservationPolicy(actionId, context)
          // Retain accepted invitation restrictions. The executor binds the
          // current opened Artifact separately at this new Action admission.
          ? context.actionsSettings!
          : params.actionsSettingsProvider.getActionsSettings() }
        : {}),
      ...(params.getCurrentSessionMetadata ? {
        sessionRoleConfiguration: readSessionRolesV1(params.getCurrentSessionMetadata()) ?? undefined,
      } : {}),
    };
  };
  // Every finite Action phase retains the executor's captured Home, including
  // Session resolution/currentness reads and the subsequent RPC transport.
  const consumeDeferredApproval = (result: ActionExecuteResult, context: ActionExecutorContext) =>
    consumeDeferredCliApprovalResult(result, { onApprovalRequested: params.onApprovalRequested,
      token: params.credentials?.token ?? params.token,
      serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
      execute: (actionId, input, actionContext) => runOnCapturedHome(() => executor.execute(actionId, input, actionContext)), context });

  // The installed controller owns preparation and Ask under the signed root.
  // An unsigned local Ask cannot later capture native custody.
  // Preparation returns only a thunk: the coordinator admits it before run().
  const prepareControllerDeploymentDispatch = (actionId: string, input: unknown, context: ActionExecutorContext) => {
    const dispatch = readControllerDeploymentDispatch({ ...params,
      deploymentAction: overrides?.deploymentAction ?? params.deploymentAction,
      deploymentMoveToRepository: overrides?.deploymentMoveToRepository ?? params.deploymentMoveToRepository,
      deploymentTemplateInstantiate: overrides?.deploymentTemplateInstantiate ?? params.deploymentTemplateInstantiate,
      deploymentTelemetrySet: overrides?.deploymentTelemetrySet ?? params.deploymentTelemetrySet,
      deploymentBackupAction: overrides?.deploymentBackupAction,
      deploymentRestore: overrides?.deploymentRestore }, actionId, input, context);
    if (!dispatch) return null;
    let result: Promise<ActionExecuteResult> | undefined;
    return { run: () => result ??= Promise.resolve().then(async (): Promise<ActionExecuteResult> => {
      const parsed = dispatch.actionId === DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1
        ? { actionId: 'deployments.templates.instantiate' as const, result: DeploymentTemplateInstantiateInputV1Schema.safeParse(input) }
        : dispatch.actionId === DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1
        ? { actionId: dispatch.actionId, result: DeploymentActionInputSchemasV1[dispatch.actionId].safeParse(input) }
        : dispatch.actionId === DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1
        ? { actionId: dispatch.actionId, result: DeploymentActionInputSchemasV1[dispatch.actionId].safeParse(input) }
        : dispatch.actionId === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1
        ? { actionId: dispatch.actionId, result: DeploymentActionInputSchemasV1[dispatch.actionId].safeParse(input) }
        : isDeploymentBackupActionIdV1(dispatch.actionId)
        ? { backup: true as const, actionId: dispatch.actionId, result: DeploymentActionInputSchemasV1[dispatch.actionId].safeParse(input) }
        : { actionId: dispatch.actionId, result: DeploymentActionInputSchemasV1[dispatch.actionId].safeParse(input) };
      if (!parsed.result.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      if (dispatch.caller === 'host') {
        // This path bypasses the executor, so it asks the executor's availability owner directly:
        // a saved Off refuses before the Ask check or any controller read.
        const surface = context.surface ?? 'cli';
        if (!resolveActionSurfaceAvailability({ actionId: dispatch.actionId, surface,
          settings: readHostActionsSettings(context), placement: context.placement ?? null,
          sessionMemoryEnabled: params.sessionMemoryEnabled }).available)
          return { ok: false, errorCode: 'action_disabled', error: 'action_disabled' };
        if (surface === 'cli' && isUnpreservableOriginalCliApproval(dispatch.actionId, parsed.result.data, context,
          readHostActionsSettings(context), originationSettingsProvider))
          return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
      }
      const dispatchContext = context.actionRequestId ? context : { ...context, actionRequestId: randomUUID() };
      if (parsed.actionId === DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1) {
        return projectDeploymentTemplateInstantiationResultV1(
          await baseDepsForRuntime.deploymentTemplateInstantiate!(parsed.result.data, dispatchContext));
      }
      if (parsed.actionId === DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1) {
        const result = await baseDepsForRuntime.deploymentMoveToRepository!(parsed.result.data, dispatchContext,
          async () => ({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' }));
        return 'ok' in result ? result : { ok: true, result };
      }
      if (parsed.actionId === DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1) {
        const result = await baseDepsForRuntime.deploymentTelemetrySet!(parsed.result.data, dispatchContext);
        return 'errorCode' in result ? result : { ok: true, result };
      }
      if (parsed.actionId === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1) {
        const result = await baseDepsForRuntime.deploymentRestore!(parsed.result.data, dispatchContext);
        return 'errorCode' in result ? result : { ok: true, result };
      }
      if (parsed.backup) {
        const result = await baseDepsForRuntime.deploymentBackupAction!(parsed.actionId, parsed.result.data, dispatchContext);
        return 'errorCode' in result ? result : { ok: true, result };
      }
      const dispatched = await baseDepsForRuntime.deploymentAction!(parsed.actionId, parsed.result.data, dispatchContext);
      if ('ok' in dispatched && !dispatched.ok) return 'errorCode' in dispatched
        ? dispatched : { ok: false, errorCode: dispatched.error, error: dispatched.error };
      return { ok: true, result: dispatched };
    }) };
  };

  return {
    deps,
    resolveContext,
    observeRecordedApprovalExecution: async args => {
      const failure = (errorCode: string): ActionExecuteResult => ({ ok: false, errorCode, error: errorCode });
      const { credentials } = params;
      if (!credentials || !args.authorizationHeaders
        && readAccountIdFromToken(credentials.token) !== args.expectedOrigin.accountId) return failure('approval_context_unavailable');
      const serverUrl = params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
      const authorizedStore = args.authorizationHeaders ? createCliApprovalsArtifactStore({
        credentials, serverId: params.serverId, serverHttpBaseUrl: serverUrl,
        serverIdentityId: params.serverIdentityId,
        approvalAuthorizationHeaders: args.authorizationHeaders,
        resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot,
        getAccountEncryptionMode: async () => args.accountEncryptionMode ?? 'unknown',
      }) : null;
      const getApproval = authorizedStore?.approvalsGet ?? deps.approvalsGet;
      if (!getApproval) return failure('approval_context_unavailable');
      type DeferredApprovalRequest = NonNullable<Awaited<ReturnType<typeof getApproval>>>;
      const observed: { request: DeferredApprovalRequest | null } = { request: null };
      const matchesExpectedOrigin = (request: DeferredApprovalRequest) => {
        const origin = 'executionOriginV1' in request ? request.executionOriginV1 : undefined;
        return origin && (request.v === 2 || isTargetApproval(request))
          && Object.entries(args.expectedOrigin).every(([key, value]) => Reflect.get(origin, key) === value)
          // A core Machine Action may carry its Machine in the origin alone.
          && (request.v !== 2 || !request.executionOriginV1.target
            || request.executionOriginV1.target.kind === 'machine' && request.executionOriginV1.target.machineId === args.expectedOrigin.machineId);
      };
      const current = async () => !args.signal.aborted
        && (!args.isCurrent || await args.isCurrent()) && !args.signal.aborted;
      const readApproval = () => runWithServerHttpBaseUrl(serverUrl, () => getApproval({
        artifactId: args.artifactId, serverId: params.serverId ?? null,
      }));
      if (args.terminalReceipt) {
        try {
          if (!await current()) return failure(args.signal.aborted ? 'cancelled' : 'approval_stale');
          const request = await readApproval();
          if (args.signal.aborted) return failure('cancelled');
          if (!request) return failure('approval_not_found');
          if (request.v !== 2 || !matchesExpectedOrigin(request)) return failure('approval_stale');
          return buildActionExecuteResultFromRecordedApprovalExecution(request) ?? failure('approval_context_unavailable');
        } catch {
          return failure(args.signal.aborted ? 'cancelled' : 'approval_context_unavailable');
        }
      }
      // Only an Ask whose continuation is a stored request; a live waiter settles its own.
      const isWithdrawable = (request: DeferredApprovalRequest) => request.status === 'open'
        && (isTargetApproval(request) ? request.approvalInputCustody !== 'live_only'
          : request.v === 2 && request.approval?.flow === 'deferred');
      // The transition owner/CAS preserves a decision that won withdrawal.
      const withdraw = async (request: DeferredApprovalRequest): Promise<{ ok: true } | { ok: false; errorCode: string; error: string }> => {
        const updatedAtMs = Math.max(Date.now(), request.updatedAtMs);
        if (isTargetApproval(request)) {
          const store = authorizedStore ?? createCliApprovalsArtifactStore({ credentials,
            serverId: params.serverId, serverIdentityId: params.serverIdentityId, serverHttpBaseUrl: serverUrl,
            resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot });
          return await runWithServerHttpBaseUrl(serverUrl, () => store.targetActionApprovalsUpdate({
            artifactId: args.artifactId, request: { ...request, status: 'canceled', updatedAtMs },
          }));
        }
        const updateApproval = authorizedStore?.approvalsUpdate ?? deps.approvalsUpdate;
        if (request.v !== 2 || !updateApproval) {
          return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
        }
        return await runWithServerHttpBaseUrl(serverUrl, () => updateApproval({
          artifactId: args.artifactId, serverId: params.serverId ?? null,
          request: { ...settleApprovalRequestReplayInputs(request), status: 'canceled', updatedAtMs },
        }));
      };
      const withdrawsOnAbort = () => args.shouldWithdrawOnAbort?.() ?? true;
      const observe = async (): Promise<ActionExecuteResult> => {
        let generation = 0;
        let wake: (() => void) | undefined;
        let feedFailed = false;
        const retirement: { request: typeof observed.request } = { request: null };
        const invalidate = () => { generation++; wake?.(); wake = undefined; };
        const local = coordinator.subscribeApprovalChanges(change => {
          if (change.artifactId !== args.artifactId) return;
          const request = change.request;
          if (!change.invalidateOnly && request.v === 2 && isUnansweredSessionSecretTargetFailureV1(request)) {
            retirement.request = request;
          }
          invalidate();
        });
        const abort = () => invalidate();
        args.signal.addEventListener('abort', abort, { once: true });
        let accountChanges: ReturnType<ReturnType<typeof subscribeCliApprovalChanges>> | undefined;
        try {
          if (!args.authorizationHeaders) accountChanges = subscribeCliApprovalChanges({ token: credentials.token,
            serverHttpBaseUrl: serverUrl, artifactId: args.artifactId })(invalidate,
            () => { feedFailed = true; invalidate(); });
          while (true) {
            const readGeneration = generation;
            // Cancellation before the first read still withdraws this exact child, so it has to be read once.
            if (args.signal.aborted && (observed.request || !withdrawsOnAbort())) return failure('cancelled');
            if (!args.signal.aborted && !await current() && !args.signal.aborted) return failure('approval_stale');
            const prior = observed.request;
            const retired = retirement.request;
            const localResult = prior?.v === 2 && retired?.v === 2
              && decideApprovalRequestTransition(prior, retired, { expectedStatus: 'open' }).ok ? retired : null;
            if (prior) retirement.request = null;
            if (feedFailed && !localResult && !args.signal.aborted) return failure('approval_context_unavailable');
            const request = localResult ?? await readApproval();
            if (!request) return failure(args.signal.aborted ? 'cancelled' : 'approval_not_found');
            if (!matchesExpectedOrigin(request)) {
              return failure(args.signal.aborted ? 'cancelled' : 'approval_stale');
            }
            observed.request = request;
            if (!await current()) return failure(args.signal.aborted ? 'cancelled' : 'approval_stale');
            const result = buildActionExecuteResultFromRecordedApprovalExecution(request);
            if (result) return result;
            if (request.status === 'rejected') return failure('approval_rejected');
            if (request.status === 'canceled') return failure('approval_canceled');
            // A Workflow can subscribe after the local retirement notice. Its
            // daemon still owns the admitted Session instance even if Home is open.
            if (!prior && request.status === 'open' && request.v === 2 && !isHistoricalPublishApprovalRequestV2(request)
              && request.actionId === SECRET_REQUEST_ACTION_ID_V1 && localMachineId === args.expectedOrigin.machineId
              && deps.resolveSessionSecretRequestTarget
              && !resolveBoundSessionSecretRequestTarget(request.executionOriginV1, request.preview, deps.resolveSessionSecretRequestTarget)) {
              return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false };
            }
            // The Workflow held this Account approval while its operand belonged to
            // the original process. Reclaim can withdraw the Ask, never recreate it.
            const workflow = args.workflowTarget;
            if (workflow && request.status === 'open' && isTargetApproval(request)
              && request.approvalInputCustody === 'live_only' && !request.replayPlacement
              && request.executionOriginV1?.caller.kind === 'workflowRun' && request.executionOriginV1.caller.runId === workflow.runId
              && request.qualifiedActionId === workflow.qualifiedActionId
              && coordinator.getLiveWaiterCount(args.artifactId) === 0) {
              const updated = await withdraw(request);
              return updated.ok ? failure('continuation_unavailable') : updated;
            }
            // A returned approval id is the deferred flow. Its observer must not
            // claim another Machine's live blocking decision continuation.
            if (request.v === 2 ? request.approval?.flow !== 'deferred'
              : !isTargetApproval(request) || request.approvalInputCustody === 'live_only')
              return failure('approval_context_unavailable');
            // Ordinary approval changes invalidate the durable read. The exact
            // Session retirement above can also settle its local waiter.
            if (generation === readGeneration && !args.signal.aborted) {
              await new Promise<void>(resolve => {
                wake = resolve;
                if (generation !== readGeneration || args.signal.aborted) invalidate();
              });
            }
          }
        } catch {
          return failure(args.signal.aborted ? 'cancelled' : 'approval_context_unavailable');
        } finally {
          wake = undefined;
          args.signal.removeEventListener('abort', abort);
          local.dispose();
          await accountChanges?.dispose();
        }
      };
      const result = await observe();
      const request = observed.request;
      if (args.signal.aborted && withdrawsOnAbort() && request && isWithdrawable(request)) {
        try {
          const updated = await withdraw(request);
          if (!updated.ok && updated.errorCode !== 'invalid_transition' && updated.errorCode !== 'subject_mismatch') return updated;
        } catch {
          return failure('approval_context_unavailable');
        }
      }
      return result;
    },
    executor: {
      requestApprovalForAdmittedInvocation: args => runOnCapturedHome(() => executor.requestApprovalForAdmittedInvocation({
        ...args, context: resolveContext(args.context, args.actionId),
      })),
      admitContributedSessionReadSet: (declaration, input, context) => runOnCapturedHome(() =>
        executor.admitContributedSessionReadSet(declaration, input, resolveContext(context, 'action.invoke'))),
      readApprovalScope: (actionId, input, context) => runOnCapturedHome(() =>
        executor.readApprovalScope(actionId, input, resolveContext(context, actionId))),
      prepare: (actionId, input, context, options) => runOnCapturedHome(() => {
        const resolved = resolveContext(context, actionId);
        const dispatch = prepareControllerDeploymentDispatch(actionId, input, resolved);
        if (dispatch) return Promise.resolve({ kind: 'ready' as const,
          invocation: { run: async () => consumeDeferredApproval(await dispatch.run(), resolved) } });
        return liveOrigin.prepare(resolved, async () => {
          const prepared = await executor.prepare(actionId, input, resolved, options);
          return prepared.kind === 'ready' ? { ...prepared,
            invocation: { run: async () => consumeDeferredApproval(await prepared.invocation.run(), resolved) } } : prepared;
        });
      }),
      execute: (actionId, input, context) => runOnCapturedHome(() => {
        const resolved = resolveContext(context, actionId);
        const dispatch = prepareControllerDeploymentDispatch(actionId, input, resolved);
        if (dispatch) return dispatch.run().then(result => consumeDeferredApproval(result, resolved));
        return liveOrigin.run(resolved, async () => {
          if (carriesNativeConfirmation(actionId, resolved)) {
            const parsed = getActionSpec(actionId).inputSchema.safeParse(input);
            if (!parsed.success) return await executor.execute(actionId, input, resolved);
            const runActionOperation = resolved.runActionOperation ?? deps.runActionOperation;
            if (!runActionOperation) return { ok: false,
              errorCode: 'admission_unavailable', error: 'admission_unavailable' };
            // Teardown already owns retained replay and starts its operation
            // after admission. Recording the review as an operation failure
            // would replay that failure when the person confirms.
            if (actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1) {
              return await consumeDeferredApproval(await executor.execute(actionId, parsed.data, resolved), resolved);
            }
            // The existing request owner consumes or rejoins this invocation
            // with the same normalized intent used by confirmation and replay.
            return await consumeDeferredApproval(await runActionOperation({ actionId, input: parsed.data, context: resolved,
              execute: owned => executor.execute(actionId, parsed.data, owned) }), resolved);
          }
          return await consumeDeferredApproval(await executor.execute(actionId, input, resolved), resolved);
        });
      }),
      continueConfidentialApprovalRequest: (input, context) => runOnCapturedHome(() => executor.continueConfidentialApprovalRequest(input, resolveContext(context))),
      replayApprovedApprovalRequest: (args, machineIngress) => runOnCapturedHome(() => executor.replayApprovedApprovalRequest(args, machineIngress)),
    },
  };
}
