import { readForeignRetainedSessionTranscriptTargetV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createExternalActionDaemonDispatchResponse, ExternalActionDaemonDispatchRequestSchema, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, prepareExternalActionResponseEnvelopeV1, readExternalSessionCloudActionScopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecuteResult, ExternalActionDaemonDispatchRequest, ExternalActionDaemonDispatchResultV1 } from '@happier-dev/protocol';
import type { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { isSocketRpcActionApiServerOriginAuthorizationContext } from '@happier-dev/protocol/socketRpc';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import type {
  ExternalActionExecutor,
  ResolveExternalActionTarget,
  ResolveExternalActionEncryption,
  VerifyExternalActionExecutionAuthorization,
  PrepareExternalActionRequesterAccountContext,
} from '@/daemon/externalActions/executeExternalAction';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { UNAVAILABLE_ON_SOMEONE_ELSES_COMPUTER_MESSAGE } from '@/api/externalActionExecutionAuthorization';
import { externalActionShutdownRefusal } from '@/daemon/externalActions/response';
import { traceExternalActionStage } from '@/daemon/externalActions/externalActionPhase';
import type { ExternalActionTargetRefusalCode, ExternalActionTargetRefusalPhase } from '@happier-dev/protocol/actions/externalActionHttpError';
import { isGuestApiTokenActionCustody, isGuestApiTokenLocalHistoryRead, isRetainedSessionAccountActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { isManagedControllerCodecActionV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { isDeploymentRolloutActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { REVIEW_START_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { RestrictedMachineCredentialScopeV1 } from '@happier-dev/protocol/auth/authToken';
import { isDelegatedPresetStartV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { matchesInstalledRestrictedActionScope, matchesInstalledRestrictedSpawnScope, matchesInstalledScopedDetachedRun, matchesInstalledRestrictedWorkflowStartScope } from '@/auth/restrictedMachineCredentialScope';

/** Receiving custody is host-private and never replaces the approved origin. */
export type ExternalActionApprovalReplay = ReturnType<typeof createActionExecutor>['replayApprovedApprovalRequest'];

export type ExternalActionRpcRegistrationOptions = Readonly<{
  machineId: string;
  /** Set only by a receiver that executes inside exactly one Session. */
  sessionId?: string;
  currentServerId: string;
  currentServerHttpBaseUrl?: string;
  resolveAccountId: (signal?: AbortSignal) => Promise<string | null>;
  isFinalShutdown?: () => boolean;
  resolveInstallationId: () => string | null;
  resolveRestrictedMachineScope?: () => RestrictedMachineCredentialScopeV1 | null | undefined;
  verifyExecutionAuthorization: VerifyExternalActionExecutionAuthorization;
  resolveTarget: ResolveExternalActionTarget;
  executor: ExternalActionExecutor & Partial<Pick<ReturnType<typeof createActionExecutor>,
    'continueConfidentialApprovalRequest'>> & Readonly<{ replayApprovedApprovalRequest?: ExternalActionApprovalReplay }>;
  resolveEncryption?: ResolveExternalActionEncryption;
  receivingCustody: Parameters<typeof executeExternalAction>[0]['receivingCustody'];
  prepareRequesterAccountContext?: PrepareExternalActionRequesterAccountContext;
  openRetainedSession?: Parameters<typeof executeExternalAction>[0]['openRetainedSession'];
  invokeResource?: Parameters<typeof executeExternalAction>[0]['invokeResource'];
  approvalAcknowledgement?: Parameters<typeof executeExternalAction>[0]['approvalAcknowledgement'];
  externalActionMachineRequestPrivateKey?: string | Uint8Array;
  acquirePluginRuntimeRegistryLease?: Parameters<typeof executeExternalAction>[0]['acquirePluginRuntimeRegistryLease'];
  resolvePluginExecutionOriginContext?: Parameters<typeof executeExternalAction>[0]['resolvePluginExecutionOriginContext'];
  resolveAccountPluginExecutionSelection?: Parameters<typeof executeExternalAction>[0]['resolveAccountPluginExecutionSelection'];
}>;

/** Shared Action-owner dependencies; transport adapters add only identity facts. */
export type ExternalActionIngressOwner = Readonly<Pick<
  ExternalActionRpcRegistrationOptions,
  | 'currentServerId'
  | 'currentServerHttpBaseUrl'
  | 'isFinalShutdown'
  | 'prepareRequesterAccountContext'
  | 'openRetainedSession'
  | 'resolveTarget'
  | 'executor'
  | 'resolveEncryption'
  | 'receivingCustody'
  | 'externalActionMachineRequestPrivateKey'
  | 'acquirePluginRuntimeRegistryLease'
  | 'resolvePluginExecutionOriginContext'
  | 'resolveAccountPluginExecutionSelection'
  | 'invokeResource'
  | 'approvalAcknowledgement'
> & {
  screenApprovalReplayPage?: (
    input: Parameters<ReturnType<typeof import('@/session/actions/approvals/artifactStore').createCliApprovalsArtifactStore>['screenApprovalReplayPage']>[0]
      & Readonly<{ serverIdentityId: string }>,
  ) => Promise<PromiseSettledResult<boolean>[]>;
  createSessionApprovalExecutor?: (
    runtime: import('@/daemon/sessionEncryption/requesterSessionCredentials').RequesterSessionRuntimeContext,
    isCurrent: () => Promise<boolean>,
  ) => import('./_actionDispatchAdapter').RpcActionExecutor;
}>;

function forbidden() {
  return {
    error: RPC_ERROR_MESSAGES.FORBIDDEN,
    errorCode: RPC_ERROR_CODES.FORBIDDEN,
  };
}

type ExternalActionDaemonRelayResponse = Extract<
  ExternalActionDaemonDispatchResultV1,
  Readonly<{ kind: 'response' }>
>;

type ExternalActionDaemonRelayAdmissionResult = ExternalActionDaemonRelayResponse | Readonly<{
  kind: 'invalid_request';
  errorCode: ExternalActionTargetRefusalCode;
  requestId: string;
  phase: ExternalActionTargetRefusalPhase;
}>;

function response(
  request: ExternalActionDaemonDispatchRequest,
  execution: ActionExecuteResult,
): ExternalActionDaemonRelayResponse {
  return createExternalActionDaemonDispatchResponse(
    prepareExternalActionResponseEnvelopeV1({
      v: 1,
      actionId: request.actionId,
      ...(request.envelope.requestId === undefined ? {} : { requestId: request.envelope.requestId }),
      execution,
    }),
  );
}

function refuseTarget(request: ExternalActionDaemonDispatchRequest, phase: ExternalActionTargetRefusalPhase): ExternalActionDaemonRelayAdmissionResult {
  const errorCode = phase === 'target_requester_context' ? 'requester_account_context_unavailable' : 'target_not_local';
  if (request.envelope.v === 2) {
    return {
      kind: 'invalid_request',
      errorCode,
      requestId: request.envelope.requestId,
      phase,
    };
  }
  return response(request, {
    ok: false,
    errorCode,
    error: phase === 'target_requester_context' ? UNAVAILABLE_ON_SOMEONE_ELSES_COMPUTER_MESSAGE : errorCode,
    details: { phase },
  });
}

export function registerExternalActionRpcHandler(
  rpc: RpcHandlerRegistrar,
  options: ExternalActionRpcRegistrationOptions,
): void {
  const startsInFlight = new Map<string, Readonly<{ execution: ReturnType<typeof executeExternalAction>; caller?: AbortSignal }>>();
  const register = (method: typeof EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 | typeof RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW) =>
    rpc.registerHandler(method, async (raw, context) => {
    const sender = method === RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW ? context?.sendHostResourceWatchFrame : undefined;
    if (method === RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW && !sender) return forbidden();
    // RpcHandlerManager also rejects this before dispatch. Keep the assertion
    // at the receiver so an in-process registrar cannot bypass the closed
    // server-origin transport contract.
    if (!isSocketRpcActionApiServerOriginAuthorizationContext(context?.authorization)) {
      return forbidden();
    }
    const parsed = ExternalActionDaemonDispatchRequestSchema.safeParse(raw);
    if (!parsed.success) return forbidden();
    const request = parsed.data;
    const trace = (stage: string) => traceExternalActionStage(request.actionId, request.envelope.requestId, stage, context?.transportRequestId);
    trace('rpc.received');
    if (
      request.placement.machineId !== options.machineId
      || request.placement.target.machineId !== options.machineId
    ) {
      return refuseTarget(request, 'target_placement');
    }
    if (!request.executionAuthorization || !options.externalActionMachineRequestPrivateKey) {
      return forbidden();
    }

    // Birth recovery observes an earlier invocation. Only refuse new Action work here.
    if (method === EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 && !request.observeSessionBirth && options.isFinalShutdown?.()) {
      return externalActionShutdownRefusal(request.envelope.requestId);
    }

    const signal = context?.signal;
    let accountId: string | null;
    try {
      trace('rpc.account_resolution.begin');
      accountId = await options.resolveAccountId(signal);
    } catch {
      accountId = null;
    }
    trace('rpc.account_resolution.end');
    const installationId = options.resolveInstallationId();
    const binding = request.executionAuthorization.binding;
    const restrictedMachineScope = options.resolveRestrictedMachineScope?.();
    const installedScopedDetachedRun = options.sessionId === undefined
      && matchesInstalledScopedDetachedRun(restrictedMachineScope, request.executionAuthorization);
    const installedRestrictedSpawn = options.sessionId === undefined && matchesInstalledRestrictedSpawnScope(
      restrictedMachineScope, request.executionAuthorization,
    );
    // Home admitted a member's start with a Team Preset; it brings its own one-use codec, never the member's sign-in.
    const delegatedPresetStart = options.sessionId === undefined && isDelegatedPresetStartV1(binding);
    const installedRestrictedWorkflowStart = options.sessionId === undefined
      && matchesInstalledRestrictedWorkflowStartScope(restrictedMachineScope, request.executionAuthorization);
    const requiresInstalledSpawn = binding.restrictedSessionSpawnCodec === true
      || (!delegatedPresetStart && (binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 || binding.actionId === REVIEW_START_ACTION_ID_V1)
        && binding.restrictedTarget === true);
    const machineAdmission = context?.machineAdmission;
    const tokenAdmission = 'credentialId' in binding && machineAdmission !== undefined
      && machineAdmission.actorAccountId === binding.accountId
      && machineAdmission.custodianAccountId === binding.custodianAccountId
      && machineAdmission.machineId === binding.machineId
      && machineAdmission.installationId === binding.installationId;
    // A Home-admitted Local History PAT read uses the executor's requester
    // metadata projection. It does not open the requester's Account Settings.
    const tokenLocalHistoryRead = tokenAdmission && isGuestApiTokenLocalHistoryRead(binding);
    const retainedGuestTranscript = options.sessionId === undefined
      && 'authentication' in request.principal && request.principal.authority === 'present_user'
      && !readExternalSessionCloudActionScopeV1(request.actionId, request.envelope)
      && readForeignRetainedSessionTranscriptTargetV1(binding) !== undefined;
    const guestApiToken = tokenAdmission && options.prepareRequesterAccountContext !== undefined && isGuestApiTokenActionCustody(binding);
    const refusedTargetPhase = signal?.aborted ? 'target_cancelled'
      : accountId !== binding.custodianAccountId ? 'target_custodian'
      : installationId !== binding.installationId ? 'target_installation'
      // A Restricted computer takes only the starts that bring no sign-in, its own person's included, and what follows one up.
      : binding.restrictedWorkflowStart && !installedRestrictedWorkflowStart
        || requiresInstalledSpawn && !installedRestrictedSpawn || restrictedMachineScope !== undefined
        && !matchesInstalledRestrictedActionScope(restrictedMachineScope, request.executionAuthorization) ? 'target_requester_context'
      // Shared Account effects need requester-owned dependency ports. Managed
      // effects instead open their exact invocation-only controller codec in
      // the execution owner below; they must not require requester Account keys.
      : (accountId !== request.principal.accountId
        && !installedRestrictedSpawn && !installedRestrictedWorkflowStart && !installedScopedDetachedRun
        && !delegatedPresetStart
        && !tokenLocalHistoryRead && !retainedGuestTranscript
        && !guestApiToken
        && !isManagedControllerCodecActionV1(request.executionAuthorization.binding)
        && request.executionAuthorization.binding.restrictedReviewStartCodec !== true
        && (!options.prepareRequesterAccountContext || !request.executionAuthorization.requesterAccountContext
          && !isRetainedSessionAccountActionCustody(request.executionAuthorization.binding))) ? 'target_requester_context' : null;
    if (refusedTargetPhase) {
      return refuseTarget(request, refusedTargetPhase);
    }

    const execute = () => executeExternalAction({
      actionId: request.actionId,
      envelope: request.envelope,
      principal: request.principal,
      currentMachineId: options.machineId,
      ...(options.sessionId === undefined ? {} : { currentSessionId: options.sessionId }),
      currentServerId: options.currentServerId,
      // Admitted above: both equal the binding's custodian/installation.
      currentAccountId: accountId ?? undefined,
      currentServerHttpBaseUrl: options.currentServerHttpBaseUrl,
      prepareRequesterAccountContext: options.prepareRequesterAccountContext,
      openRetainedSession: options.openRetainedSession,
      currentInstallationId: installationId ?? undefined,
      ...(options.resolveRestrictedMachineScope && restrictedMachineScope === undefined ? { receivingFullMachine: true } : {}),
      // HTTP-port reconstruction reuses this ingress's admitted root. Keep
      // installation retirement local; fresh effect admission stays below.
      isInstallationCurrent: () => options.resolveInstallationId() === installationId,
      verifyExecutionAuthorization: async (input) => {
        if (options.resolveInstallationId() !== installationId) return false;
        const current = await options.verifyExecutionAuthorization(input);
        return current && options.resolveInstallationId() === installationId;
      },
      resolveEncryption: options.resolveEncryption,
      receivingCustody: options.receivingCustody,
      resolveTarget: options.resolveTarget,
      executor: options.executor,
      approvalAcknowledgement: options.approvalAcknowledgement,
      ...(request.observeSessionBirth ? { observeSessionBirth: true } : {}),
      invokeResource: options.invokeResource,
      ...(sender ? { sendHostResourceWatchFrame: sender } : {}),
      ...(context?.bindActionContinuation ? { bindActionContinuation: context.bindActionContinuation } : {}),
      ...(context?.sendHandoffRecapFrame ? { sendHandoffRecapFrame: context.sendHandoffRecapFrame } : {}),
      acquirePluginRuntimeRegistryLease: options.acquirePluginRuntimeRegistryLease,
      resolvePluginExecutionOriginContext: options.resolvePluginExecutionOriginContext,
      resolveAccountPluginExecutionSelection: options.resolveAccountPluginExecutionSelection,
      executionAuthorization: request.executionAuthorization,
      sessionCollectorSource: request.sessionCollectorSource,
      externalActionMachineRequestPrivateKey: options.externalActionMachineRequestPrivateKey,
      transportRequestId: context?.transportRequestId,
      ...(context?.machineAdmission ? { machineAdmission: context.machineAdmission } : {}),
      ...(context?.ownerShareUnlisted ? { ownerShareUnlisted: true } : {}),
      ...(signal ? { signal } : {}),
    });
    // After a lost reply the App sends the identical rollout or Review start again, often while the first is still
    // preparing. The repeat waits for that one and takes its answer; a second preparation would collide with it.
    // If the first caller of a Review start had left, that start may have been stopped halfway, so the repeat then
    // asks for itself: what was started is returned, what was stopped starts.
    const isReviewStart = request.actionId === REVIEW_START_ACTION_ID_V1;
    const repeatKey = isReviewStart || isDeploymentRolloutActionIdV1(request.actionId)
      ? JSON.stringify([binding.accountId, request.actionId, binding.requestId, binding.requestEnvelopeDigest,
        ...(isReviewStart ? [request.principal] : [])]) : null;
    let running = repeatKey === null ? undefined : startsInFlight.get(repeatKey);
    while (repeatKey !== null && running) {
      await running.execution.catch(() => undefined);
      if (!isReviewStart || !running.caller?.aborted) break;
      running = startsInFlight.get(repeatKey);
    }
    if (!running) {
      running = { execution: execute().finally(() => { if (repeatKey !== null) startsInFlight.delete(repeatKey); }), caller: signal };
      if (repeatKey !== null) startsInFlight.set(repeatKey, running);
    }
    const result = await running.execution;
    trace('rpc.completed');
    if (result.kind === 'invalid_request') return result;
    return createExternalActionDaemonDispatchResponse(result.prepared);
  });
  register(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1);
  if (options.invokeResource) register(RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW);
}
