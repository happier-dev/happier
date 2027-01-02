import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { withStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';
import { EXECUTION_RUN_ACTION_ACTION_ID_V1, EXECUTION_RUN_CANCEL_TURN_ACTION_ID_V1, EXECUTION_RUN_STREAM_CANCEL_ACTION_ID_V1, EXECUTION_RUN_STREAM_READ_ACTION_ID_V1, EXECUTION_RUN_STREAM_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { projectRetainedRunWaitSnapshot } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import { readExecutionRunInputRefusal } from '@/agent/runtime/bridges/executionRun/resolveExecutionRunLifecycle';
import type { ExecutionRunActionTransportOptions } from './types';
import type { CliActionDepsParams, CurrentMachineControlIdentity, ExecutionRunProtocolV2Requirement, ResolvedSessionTransport } from './types';
import { executionRunAuthorityCeiling } from './machineTransport';
import { projectInheritedRunProfile, withoutInheritedProfile } from './runStartApprovalProfile';
import { resolveLocalSessionRpcRoute, type LocalSessionRpcActionContext } from '@/session/transport/rpc/localSessionRpcChannel';
import { EXECUTION_RUN_ENSURE_ACTION_ID_V1, EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_LIST_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, EXECUTION_RUN_STOP_ACTION_ID_V1, EXECUTION_RUN_WAIT_ACTION_ID_V1, isKeptRunContinuationActionIdV1, isReviewRunStartActionIdV1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SIDE_QUESTION_PROMOTE_ACTION_ID, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { randomBytes, randomUUID } from 'node:crypto';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import { ExecutionRunGetResponseAnswerSchema, withExecutionRunStartFailureDetails, ExecutionRunGetResponseSchema, ExecutionRunGetRequestSchema, ExecutionRunWaitResultSchema, type ExecutionRunStartTargetUnavailableReason } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { deriveScopedWorkProofKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { checkGuestSessionInstallationRecipientV1, loadInstallationRecipientV1, projectGuestInstallationRefusalV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { prepareSessionRunStartWorkKeySealerV1, type sealSessionRunStartWorkKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { isApiTokenGrantActionAllowedV1, isApiTokenGrantRestrictedV1, type ApiTokenGrantDenialReasonV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { canUseLocalRuntimeAccount, hasOriginalRuntimeAccountAuthorities } from '@/daemon/lifecycle/requesterWorkAttribution';
import { resolveHostRequesterAgentExecutionIdentity, selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { resolveTokenStartContext } from '../tokenStartContext';
import { EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1, isCrewRowRunActionV1 } from '@happier-dev/protocol/actions/actionIds';
import { readRestrictedReviewTurnBindingV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { readReviewRunRequestV1, ReviewRoundBindingV1Schema, takeNamedReviewV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { deriveAdmittedDetachedReviewIdV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { isHomeAdmittedPresentUserHostInvocation, isPresentUserHostInvocation, isTypedTerminalCommand } from '@happier-dev/protocol/actions/invocationAuthority';
import { readDetachedExecutionRunResumeIdV1, isAdmittedReviewStartBindingV1, isSessionWithoutRequesterSignInCauseV1, refuseActionOnSessionWithoutRequesterSignInV1, SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { isOriginalAccountActionCustody, isOriginalOwnAccountActionCustody, isProvenLimitedTokenReview, readProvenLimitedApiToken } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext, readRequesterReviewKey, readScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readRetainedVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { readWorkflowRunLaunchProfileV1, usesManagedControllerExternalActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readCliActionBoundSessionId } from '../cliActionBoundSession';
import type { SessionResumeRequestV1 } from '@happier-dev/protocol/sessions/control/sessionResumeRequestV1';
import { hasResourceContentRoot } from '@/api/encryption/resourceDataKey';
import type { cancelExecutionRunStream, ensureExecutionRun, ensureOrStartExecutionRun, executeExecutionRunAction, getExecutionRun, listExecutionRuns, readExecutionRunStream, startExecutionRun, startExecutionRunStream, stopExecutionRun, waitForExecutionRun } from '@/session/services/executionRuns';
import type { normalizeExecutionRunWaitTimeoutMs } from '@/session/services/executionRunWaitTiming';
import { readEncryptedSessionSharedMetadata, readSessionPresentationContentFromMaterial, type tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import type { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import type { callExactMachineRpc, callMachineRpc, readMachineRpcRequestDisposition } from '@/session/transport/rpc/machineRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { deriveExecutionRunIdFromActionRequestId, describeExecutionRunTransportNextStep, isAttachedExecutionRunStartV1, startsRunOnAgentDefaultAccountV1, startsSessionRunOnPersonsAccountV1 } from '@happier-dev/protocol/execution/runs/runPrimitives';
import type { ExecutionRunStartRequest } from '@happier-dev/protocol/execution/runs/startRequest';
import { readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { isSessionMachineNotSharedV1, readSessionAccessProjectionRoleV1, refuseSessionMachineNotSharedV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SESSION_MODEL_CHOICE_BY_OWNER_MESSAGE_V1, SESSION_MODEL_CHOICE_BY_OWNER_V1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { SessionSharedAgentPresentationV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createPersonalSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { describeWorkflowStepProviderRefusalV1, listWorkflowRunLentAccountsV1, readBackgroundRunAccountsV1, selectRunStartEnvironmentV1, selectWorkflowStepProviderV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { isScopedDetachedRunBindingV1, isScopedReviewStartBindingV1, startsEncryptedForeignRunV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { projectExecutionRunMachineAdmissionFailure, readExecutionRunMissingMethodRefusal } from '@happier-dev/protocol/execution/runs/protocolSupport';
import { describeExecutionRunProtocolV2 } from './preflight';
import { readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { buildExecutionRunCallOptions } from '@happier-dev/protocol/actions/executor/executionRuns';
import { readActionFailureEnvelope, readConfirmedRpcForbiddenFailure, readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { createActionExecuteFailureError, parseActionExecuteFailure, projectActionFailureCauseV1, type ActionExecuteResult, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { CliMachineActionCall, CliMachineActionServerScopeCurrent, CliOriginalAccountMachineActionDispatch } from './machineTransport';

import type { InactiveSessionResumeResult } from '@/session/services/requestInactiveSessionResume';


const DETACHED_EXECUTION_RUN_CALLER_LIFECYCLE_METHODS = new Set<string>([
  SESSION_RPC_METHODS.EXECUTION_RUN_START,
  SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
  SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START,
  SESSION_RPC_METHODS.EXECUTION_RUN_SEND,
  SESSION_RPC_METHODS.EXECUTION_RUN_ACTION,
  SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START,
  SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2,
  SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL,
  SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
  SESSION_RPC_METHODS.EXECUTION_RUN_WAIT,
]);
/** Ensuring a Run nobody named is the start itself, with everything its caller carries. */
export async function ensureOrStartThroughStart(start: NonNullable<ActionExecutorDeps['executionRunStart']>,
  ...[sessionId, request, opts]: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>): Promise<unknown> {
  const started = await start(sessionId, request, opts);
  if (!started || typeof started !== 'object' || 'ok' in started && started.ok !== true) return started;
  return 'data' in started && started.data && typeof started.data === 'object'
    ? { ...started, data: { ...started.data, created: true } } : { ...started, created: true };
}

export type CliExecutionRunActionDeps = Pick<ActionExecutorDeps, "refuseAttachedAgentRunModel" | "executionRunCheckProtocolV2" | "executionRunStart" | "executionRunList" | "executionRunGet" | "detachedExecutionRunSend" | "detachedSessionDelete" | "executionRunEnsure" | "executionRunEnsureOrStart" | "executionRunStreamStart" | "executionRunStreamRead" | "executionRunStreamCancel" | "executionRunCancelTurn" | "executionRunStop" | "executionRunAction" | "executionRunPermissionRespond" | "executionRunWait"> & Required<Pick<ActionExecutorDeps, 'executionRunStart' | 'executionRunList' | 'executionRunGet' | 'detachedExecutionRunSend' | 'executionRunWait'>>;
export type CliExecutionRunHost = Readonly<{
  sessionRpcAuthority: import('@/session/transport/cliActionTransport').CliSessionActionTransport['sessionRpcAuthority'];
  readActionAutomationPort?: () => ActionExecutorDeps['actionAutomations'];
  resolveTransportForSession: (idOrPrefix: string, signal?: AbortSignal, caller?: Readonly<{ context: ActionExecutorContext; actionId: ActionId }>, expectedSessionAddress?: ActionExecutorContext['expectedSessionAddress']) => Promise<ResolvedSessionTransport | Readonly<{
    ok: false;
    code: string;
    candidates?: string[];
  }>>;
  readCurrentMachineControlIdentity: () => Promise<CurrentMachineControlIdentity>;
  readTransportSessionOwnerMetadata: (transport: ResolvedSessionTransport) => ReturnType<typeof tryDecryptSessionOwnerMetadataView>;
  resumeInactiveSessionTransport: (input: Readonly<{
    transport: ResolvedSessionTransport;
    localId: string;
    effectActionId: 'execution.run.start' | 'session.open' | 'session.user_action.answer';
    context?: ActionExecutorContext;
    signal?: AbortSignal;
    waitForReady?: boolean;
    approvedNewDirectoryCreation?: boolean;
    resumeRequest?: SessionResumeRequestV1;
  }>) => Promise<InactiveSessionResumeResult>;
  callMachineAction: CliMachineActionCall;
  dispatchOriginalAccountMachineAction: CliOriginalAccountMachineActionDispatch;
  isMachineActionServerScopeCurrent: CliMachineActionServerScopeCurrent;
  normalizeStringValue: (value: unknown) => string | null;
  isExecutionRunActionAbort: (error: unknown, signal?: AbortSignal) => boolean;
  readApprovalProfile: NonNullable<ActionExecutorDeps['readApprovalProfile']>;
  readReviewRecord: (reviewId: string, context: ActionExecutorContext) => Promise<ReviewArtifactV1 | null | undefined>;
  executionRunActionFailure: (code: string, message?: string, details?: unknown) => Readonly<{ ok: false; errorCode: string; error: string; details?: unknown }>;
}>;
export type CliExecutionRunFamily = Readonly<{
  actionDeps: CliExecutionRunActionDeps;
  callDetachedExecutionRunRpc: (sessionId: string | null, method: string, request: unknown, opts?: ExecutionRunActionTransportOptions) => Promise<unknown>;
  readExecutionRunTransportMachineId: (transport: ResolvedSessionTransport) => string | null;
  reopenRunForTerminalMessage: (sessionId: string, runId: string, context: ActionExecutorContext) => Promise<ActionExecuteResult | null>;
}>;
export function createCliExecutionRunActionDeps(params: CliActionDepsParams, host: CliExecutionRunHost): CliExecutionRunFamily {
  const { resolveTransportForSession, readCurrentMachineControlIdentity, readTransportSessionOwnerMetadata, resumeInactiveSessionTransport, callMachineAction, isMachineActionServerScopeCurrent, normalizeStringValue, isExecutionRunActionAbort, executionRunActionFailure } = host;
  const sessionRpcAuthority = (effectActionId: ActionId, opts?: ExecutionRunActionTransportOptions) => host.sessionRpcAuthority(
    effectActionId, opts ? { ...opts, surface: opts.surface ?? 'rpc', callerPermissionMode: opts.effectiveCallerPermissionMode } : undefined,
  );

  type ExecutionRunMachineTarget =
    | Readonly<{ ok: true; machineId: string }>
    | Readonly<{ ok: false; errorCode: 'execution_run_target_not_selected' | 'execution_run_target_unavailable' }>;

  const readExecutionRunTransportMachineId = (transport: ResolvedSessionTransport): string | null => {
    const metadata = readTransportSessionOwnerMetadata(transport);
    return normalizeStringValue(transport.rawSession.machineId)
      ?? normalizeStringValue(metadata?.machineId);
  };

  /**
   * Scope selection is authoritative before this point. This only resolves the
   * already-selected Session's daemon (or the caller's current device outside
   * a Session); it never scans, falls back, or accepts a machine id from Action
   * input.
   */
  const resolveExecutionRunMachineTarget = async (
    sessionId: string | null,
    opts?: ExecutionRunActionTransportOptions,
  ): Promise<ExecutionRunMachineTarget> => {
    const preflightMachineId = normalizeStringValue(opts?.exactMachineId);
    if (preflightMachineId) return { ok: true, machineId: preflightMachineId };

    // A bound host admits this target before Action dispatch. It is neither
    // mutable Action input nor a fallback candidate: V2 capability preflight
    // must interrogate this exact daemon before the resulting exactMachineId
    // pins every later control.
    const admittedMachineId = normalizeStringValue(opts?.targetMachineId);
    if (admittedMachineId) return { ok: true, machineId: admittedMachineId };

    const originSessionId = normalizeStringValue(opts?.originSessionId);
    const ownSessionId = readCliActionBoundSessionId(params.sessionId);
    const targetSessionId = sessionId ?? originSessionId ?? ownSessionId;

    if (targetSessionId) {
      const transport = await resolveTransportForSession(targetSessionId, opts?.signal);
      if (!transport.ok) return { ok: false, errorCode: 'execution_run_target_unavailable' };
      const machineId = readExecutionRunTransportMachineId(transport);
      return machineId
        ? { ok: true, machineId }
        : { ok: false, errorCode: 'execution_run_target_unavailable' };
    }

    const local = await readCurrentMachineControlIdentity();
    return local.machineId
      ? { ok: true, machineId: local.machineId }
      : { ok: false, errorCode: 'execution_run_target_not_selected' };
  };

  const requiresDirectExecutionRunTransport = (opts?: ExecutionRunActionTransportOptions) =>
    opts?.workDepth !== undefined || opts?.startedCrewRow !== undefined
      || opts?.workspaceWrites !== undefined || opts?.workflowTriggerAsk || opts?.permissionRequestStore !== undefined
      || opts?.workflowObservationSink !== undefined || opts?.workflowRunId !== undefined
      || opts?.runtimeAccountContext?.actionRequestAttributionV1 !== undefined
      || opts?.requesterWorkAttributionV1 !== undefined || opts?.causalPermissionAuthority !== undefined
      || opts?.effectiveCallerPermissionMode !== undefined || opts?.reviewVerification !== undefined;

  /** The admitting host reads the profile with its requester's access. The receiver may hold another Account's. */
  const refuseUnresolvedApprovalProfile = async (profileId: string | null | undefined, opts?: ExecutionRunActionTransportOptions) => {
    if (!profileId) return null;
    const context = opts?.runtimeAccountContext;
    const refuse = (code: string, message: string, failureCause?: ActionFailureCauseV1) => ({
      ...executionRunActionFailure(code, message, withExecutionRunStartFailureDetails(undefined, 'noRunCreated')),
      ...(failureCause ? { failureCause } : {}),
    });
    try {
      const bound = context?.approvalProfile?.resolution.requestedId === profileId ? context.approvalProfile
        : await host.readApprovalProfile(profileId, { ...context, ...(opts?.signal ? { signal: opts.signal } : {}) });
      return bound.resolution.status === 'available' ? null
        : refuse('approval_profile_unavailable', `The approval profile "${profileId}" chosen for this Run no longer exists or isn't shared with you. Choose another profile.`);
    } catch (error) {
      if (isExecutionRunActionAbort(error, opts?.signal)) return refuse('cancelled', 'cancelled');
      return refuse('approval_context_unavailable', `The approval profile "${profileId}" chosen for this Run couldn't be read. Try again.`,
        projectActionFailureCauseV1(error, 'action.approval_profile.read'));
    }
  };

  const projectExecutionRunContext = (opts?: ExecutionRunActionTransportOptions): LocalSessionRpcActionContext => ({
      ...(opts?.admittedHostWorkflowRequester ? { admittedHostWorkflowRequester: opts.admittedHostWorkflowRequester } : {}),
      ...(opts?.surface ? { surface: opts.surface } : {}),
      ...(opts?.authority ? { authority: opts.authority } : {}),
      ...(opts?.actionCaller ? { actionCaller: opts.actionCaller } : {}),
      ...(opts?.actionRequestId ? { actionRequestId: opts.actionRequestId } : {}),
      // The person who asked for this work: the Run and everything it starts keep them.
      ...(opts?.runtimeAccountContext?.actionRequestAttributionV1
        ? { actionRequestAttributionV1: opts.runtimeAccountContext.actionRequestAttributionV1 } : {}),
      ...(opts?.workDepth === undefined ? {} : {
        surface: 'agent' as const,
        authority: 'account_automation' as const,
        agentStartWorkDepth: opts.workDepth,
        agentStartContext: opts.agentStartContext,
        sessionAgentSpawnPolicyV1: opts.sessionAgentSpawnPolicyV1,
        callerPermissionMode: opts.agentStartContext?.callerPermissionCeiling,
      }),
      // Retained sends have no start depth, but still carry their
      // admitted authority and current narrowed permission mode.
      ...(opts?.workDepth !== undefined || opts?.causalPermissionAuthority !== undefined
        ? { causalPermissionAuthority: opts.causalPermissionAuthority } : {}),
      ...(opts?.effectiveCallerPermissionMode !== undefined
        ? { callerPermissionMode: opts.effectiveCallerPermissionMode } : {}),
      ...(opts?.workspaceWrites === undefined ? {} : { agentStartWorkspaceWrites: opts.workspaceWrites }),
      ...(opts?.workflowTriggerAsk ? { workflowTriggerAsk: opts.workflowTriggerAsk } : {}),
      ...projectInheritedRunProfile(opts),
      ...(opts?.executionRunLaunchOrigin ? { executionRunLaunchOrigin: opts.executionRunLaunchOrigin } : {}),
      ...(opts?.startedCrewRow ? { startedCrewRunRow: opts.startedCrewRow, startedCrewRunRole: opts.startedCrewRole } : {}),
      ...(opts?.workflowRunId ? { executionRunWorkflowRunId: opts.workflowRunId } : {}),
      ...(opts?.workflowScope ? { executionRunWorkflowScope: opts.workflowScope } : {}),
      ...(opts?.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: opts.requesterWorkAttributionV1 } : {}),
      // The attribution above is projected from this authenticated root; the
      // receiving Run admits the requester from the root itself.
      ...(opts?.runtimeAccountContext?.authenticatedLocalRootCustody
        ? { authenticatedLocalRootCustody: opts.runtimeAccountContext.authenticatedLocalRootCustody } : {}),
  });

  /** The daemon admitted this person's own request for exactly this Session on this computer. A request that carries a Run's content names the computer; the admitted target names the Session. */
  const isAdmittedForSessionHere = (sessionId: string, opts?: ExecutionRunActionTransportOptions): boolean => {
    const authorization = opts?.externalActionExecutionAuthorization;
    const binding = authorization?.binding;
    const target = opts?.externalActionTarget;
    return binding !== undefined && isOriginalAccountActionCustody(binding)
      && target?.kind === 'session' && target.sessionId === sessionId
      && binding.machineId === params.machineActionDirectTargetTransport?.machineId
      && binding.installationId === params.externalActionMachineInstallationId
      && readRequesterAccountActionTransportContext(authorization)?.credentials.token === params.token;
  };

  const readAdmittedAttachedReviewAuthorization = (sessionId: string, opts?: ExecutionRunActionTransportOptions) => {
    const authorization = readRetainedVerifiedExternalActionRequester(opts?.externalActionExecutionAuthorization)?.authorization;
    if (!authorization) return undefined;
    const { binding, requesterHttpProjection } = authorization;
    if (requesterHttpProjection?.admittedSessionId !== sessionId
      || binding.machineId !== params.machineActionDirectTargetTransport?.machineId
      || binding.installationId !== params.externalActionMachineInstallationId) return undefined;
    if (isAdmittedReviewStartBindingV1(binding) || readRestrictedReviewTurnBindingV1(binding)?.target.sessionId === sessionId) {
      return { authorization, requesterHttpProjection };
    }
    const runtime = opts?.runtimeAccountContext;
    if (runtime && isHomeAdmittedPresentUserHostInvocation(runtime, REVIEW_START_ACTION_ID_V1)
      && isOriginalOwnAccountActionCustody(binding) && binding.accountId === readAccountIdFromToken(params.token)) {
      return { authorization, own: true as const };
    }
    return undefined;
  };

  const readAdmittedAttachedReview = (sessionId: string, method: string, request: unknown,
    opts?: ExecutionRunActionTransportOptions): LocalSessionRpcActionContext | undefined => {
    const admitted = readAdmittedAttachedReviewAuthorization(sessionId, opts);
    if (!admitted) return undefined;
    const { authorization } = admitted;
    const { binding } = authorization;
    const continued = readRestrictedReviewTurnBindingV1(binding);
    if (continued) {
      const turn = method === SESSION_RPC_METHODS.EXECUTION_RUN_ACTION
        ? readReviewRunRequestV1(EXECUTION_RUN_ACTION_ACTION_ID_V1, request) : null;
      if (!turn || turn.kind !== continued.kind || !turn.runId) return undefined;
    } else if (method !== SESSION_RPC_METHODS.EXECUTION_RUN_START || readRecord(request).intent !== 'review') {
      return undefined;
    }
    if (admitted.own) {
      // The signed initial round gives the Session's Run owner the same start key on replay.
      const round = ReviewRoundBindingV1Schema.safeParse(readRecord(readRecord(request).intentInput).reviewRound);
      if (!round.success || round.data.roundOrdinal !== 1 || round.data.reviewId !== opts?.actionRequestId) return undefined;
      return { ...projectExecutionRunContext(opts), bypassApprovals: true,
        admittedSessionRunStarter: { sessionId, accountId: binding.accountId } };
    }
    const { requesterHttpProjection } = admitted;
    const { v, token, requesterAccountContext } = authorization;
    const reviewerId = readRecord(readRecord(request).intentInput).reviewReviewerId;
    return {
      ...projectExecutionRunContext(opts), bypassApprovals: true,
      ...(binding.restrictedTarget ? {
        actionRequestId: typeof reviewerId === 'string' ? `${binding.requestId}:review:${reviewerId}` : binding.requestId,
      } : {}),
      admittedSessionRunStarter: { sessionId, accountId: binding.accountId,
        guestWorkKey: readRetainedVerifiedExternalActionRequester(authorization)?.guestWorkKey },
      admittedReview: { authorization: { v, token, binding,
        ...(binding.restrictedReviewStartCodec && requesterAccountContext ? { requesterAccountContext } : {}) },
        serverId: requesterHttpProjection.serverId, serverHttpBaseUrl: requesterHttpProjection.serverHttpBaseUrl },
    };
  };

  const readAdmittedGuestReviewRound = (sessionId: string, request: unknown,
    opts?: ExecutionRunActionTransportOptions): LocalSessionRpcActionContext | undefined => {
    const verified = readRetainedVerifiedExternalActionRequester(opts?.runtimeAccountContext?.externalActionExecutionAuthorization);
    const round = verified?.admittedReviewRound;
    if (!verified || !round) return undefined;
    const { binding } = verified.authorization;
    const { actionId, runId } = readRecord(request);
    if (actionId !== REVIEW_NEW_ROUND_ACTION_ID_V1 || round.sessionId !== sessionId || round.runId !== runId
      || binding.machineId !== params.machineActionDirectTargetTransport?.machineId
      || binding.installationId !== params.externalActionMachineInstallationId) return undefined;
    return { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
      actionRequestId: binding.requestId, admittedReviewRound: round };
  };

  const admitExecutionRunContext = async (
    opts?: ExecutionRunActionTransportOptions,
    sessionId?: string,
    launchProfileId?: string | null,
  ): Promise<LocalSessionRpcActionContext | null> => {
    const context = opts?.runtimeAccountContext;
    const direct = params.machineActionDirectTargetTransport;
    const workflowRunId = opts?.workflowRunId;
    if (sessionId && workflowRunId && direct && direct.workflowRunId === workflowRunId) {
      const { requesterSessionBootstrap: requester, ...authority } = context ?? {};
      const admission = authority.machineAdmission;
      if (!requester || requester.credentials.token !== params.token || admission?.machineId !== direct.machineId
        || !hasOriginalRuntimeAccountAuthorities(authority, admission.actorAccountId) || opts?.signal?.aborted) return null;
      // The claimed coordinator holds the requester's sign-in. Qualify it while
      // the claim is still in-process; the Session consumes this launch result.
      const identity = resolveHostRequesterAgentExecutionIdentity(selectHostRequesterExecutionIdentity({
        actionContext: context,
        hostHomeServerIdentityId: requester.homeServerIdentityId ?? null,
      }));
      const heldRun = requester.credentials.heldWorkflowRun;
      const launchPreset = heldRun?.runId === workflowRunId && launchProfileId
        ? readWorkflowRunLaunchProfileV1(heldRun.birth, launchProfileId) : undefined;
      return {
        ...projectExecutionRunContext({ ...opts, admittedHostWorkflowRequester: undefined }),
        ...(launchPreset ? { admittedWorkflowRunLaunchPreset: launchPreset } : {}),
        admittedWorkflowRunNativeRequester: identity.kind === 'isolated' ? identity : null,
      };
    }
    const binding = opts?.externalActionExecutionAuthorization?.binding;
    const addressedCrewRun = sessionId && opts?.startedCrewRow && opts.authority === 'present_user'
      && binding && isCrewRowRunActionV1(binding.actionId) && isAdmittedForSessionHere(sessionId, opts);
    const permitted = addressedCrewRun || await canUseLocalRuntimeAccount(opts?.runtimeAccountContext
      ?? { ...opts, serverId: opts?.serverId ?? params.serverId }, readAccountIdFromToken(params.token), params.serverId);
    return permitted ? projectExecutionRunContext(opts) : null;
  };

  /** An attached Run's next turn keeps the person who asked. Another person's turn never goes on without them. */
  const resolveExecutionRunTurnContext = async (sessionId: string, method: string, opts?: ExecutionRunActionTransportOptions) => {
    const context = opts?.runtimeAccountContext;
    const actionRequestAttributionV1 = context?.actionRequestAttributionV1;
    if (!actionRequestAttributionV1) return { ok: true as const, localActionContext: undefined };
    // This turn is already decided here, like a Start.
    const localActionContext: LocalSessionRpcActionContext = { actionRequestAttributionV1, bypassApprovals: true,
      ...(opts?.authority ? { authority: opts.authority } : {}),
      ...(opts?.actionRequestId ? { actionRequestId: opts.actionRequestId } : {}),
      // What this turn was admitted for goes along, never what the Run's first turn was.
      ...(opts?.causalPermissionAuthority !== undefined ? { causalPermissionAuthority: opts.causalPermissionAuthority } : {}),
      ...(opts?.effectiveCallerPermissionMode !== undefined ? { callerPermissionMode: opts.effectiveCallerPermissionMode } : {}) };
    if (await canUseLocalRuntimeAccount(context, readAccountIdFromToken(params.token), params.serverId)
      && resolveLocalSessionRpcRoute({ sessionId, method, token: params.token, ...executionRunAuthorityCeiling(opts), localActionContext })) {
      return { ok: true as const, localActionContext };
    }
    return isUnapprovedWorkForAnotherPersonV1(context) ? executionRunActionFailure('execution_run_target_unavailable',
      'Only the computer this Session runs on can continue this Run for the person who asked.') : { ok: true as const, localActionContext: undefined };
  };

  const isPersonRunRequest = (actionId: ActionId, opts?: ExecutionRunActionTransportOptions) => {
    const runtime = opts?.runtimeAccountContext;
    return runtime && !runtime.actionRequestAttributionV1 && opts?.workDepth === undefined
      && (isHomeAdmittedPresentUserHostInvocation(runtime, actionId) || isTypedTerminalCommand(runtime, actionId));
  };

  const isAdmittedGuestRunStart = (opts?: ExecutionRunActionTransportOptions) => {
    const binding = opts?.externalActionExecutionAuthorization?.binding;
    const runtime = opts?.runtimeAccountContext;
    return binding && !binding.restrictedTarget && startsEncryptedForeignRunV1(binding)
      && runtime && !runtime.actionRequestAttributionV1 && opts?.workDepth === undefined
      && isHomeAdmittedPresentUserHostInvocation(runtime, EXECUTION_RUN_START_ACTION_ID_V1);
  };

  const readAdmittedResumeContext = (sessionId: string, opts?: ExecutionRunActionTransportOptions) => {
    const binding = opts?.externalActionExecutionAuthorization?.binding;
    return binding && !binding.restrictedTarget && isKeptRunContinuationActionIdV1(binding.actionId)
      && isPersonRunRequest(binding.actionId, opts)
      && isAdmittedForSessionHere(sessionId, opts)
      ? { ...projectExecutionRunContext(opts), bypassApprovals: true as const,
        ...(binding.actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1
          ? { admittedSessionRunStarter: { sessionId, accountId: binding.accountId } } : {}) } : undefined;
  };

  /** An admitted Review is started with this computer's Account, from which the Home hides the guest's Session. */
  const isHiddenGuestSession = (code: string): code is 'encryption_material_unavailable' | 'session_not_found' => code === 'encryption_material_unavailable' || code === 'session_not_found';

  /** An encrypted guest's Session opens only in its own process here, so what the daemon admitted to start in it goes straight there. */
  const readOwnProcessContext = async (code: string, sessionId: string, method: string, request: unknown, opts?: ExecutionRunActionTransportOptions) => {
    const review = readAdmittedAttachedReview(sessionId, method, request, opts);
    if (!isHiddenGuestSession(code) || (!review && code !== 'encryption_material_unavailable')) return null;
    if (!review && !isAdmittedForSessionHere(sessionId, opts)) return null;
    const binding = opts?.externalActionExecutionAuthorization?.binding;
    const guestWorkKey = method === SESSION_RPC_METHODS.EXECUTION_RUN_START
      ? readRetainedVerifiedExternalActionRequester(opts?.externalActionExecutionAuthorization)?.guestWorkKey : undefined;
    // The local Session already handles this terminal start. Keep the work
    // key opened for that exact request on the same private start handoff.
    const terminalStartWithWorkKey = guestWorkKey && binding && !binding.restrictedTarget && !binding.sessionActionSource
      && startsEncryptedForeignRunV1(binding) && opts?.runtimeAccountContext
      && isTypedTerminalCommand(opts.runtimeAccountContext, EXECUTION_RUN_START_ACTION_ID_V1)
      && !opts.runtimeAccountContext.actionRequestAttributionV1 && opts.workDepth === undefined;
    const waitsForAdmittedStart = method === SESSION_RPC_METHODS.EXECUTION_RUN_WAIT
      && binding?.actionId === EXECUTION_RUN_START_ACTION_ID_V1;
    const admitted: LocalSessionRpcActionContext | undefined = review ?? (binding && isKeptRunContinuationActionIdV1(binding.actionId)
      ? readAdmittedResumeContext(sessionId, opts) : {
        ...projectExecutionRunContext(opts),
        ...((method === SESSION_RPC_METHODS.EXECUTION_RUN_START || waitsForAdmittedStart)
          && binding && (isAdmittedGuestRunStart(opts) || terminalStartWithWorkKey)
          ? { admittedSessionRunStarter: { sessionId, accountId: binding.accountId, guestWorkKey } } : {}),
      });
    const route = admitted && resolveLocalSessionRpcRoute({ sessionId, method, request, token: params.token,
      ...executionRunAuthorityCeiling(opts), localActionContext: admitted });
    if (!route) return null;
    const { SessionRpcTransportUnavailableError } = await import('@/session/services/resolveSessionTransportContext');
    return { token: params.token, sessionId, mode: 'deferred' as const,
      hostPid: route.hostPid,
      resolveEncryption: async () => { throw new SessionRpcTransportUnavailableError(code); },
      ...executionRunAuthorityCeiling(opts), localActionContext: { ...admitted, bypassApprovals: true },
      ...(opts?.signal ? { signal: opts.signal } : {}) };
  };

  /** Without that process, only a message from the guest opens their Session again. */
  const refuseWithoutTransport = (code: string, sessionId: string, opts?: ExecutionRunActionTransportOptions, review?: LocalSessionRpcActionContext) =>
    (review ? isHiddenGuestSession(code) : code === 'encryption_material_unavailable' && isAdmittedForSessionHere(sessionId, opts))
      ? { ok: false as const, code: 'requester_session_custody_unavailable', message: SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1,
        failureCause: { ...refuseActionOnSessionWithoutRequesterSignInV1().failureCause, errorCode: 'requester_session_custody_unavailable' } }
      : { ok: false as const, code };

  const startAdmittedAttachedReview = async <T>(
    sessionId: string, hostPid: number, review: LocalSessionRpcActionContext, request: ExecutionRunStartRequest,
    opts: ExecutionRunActionTransportOptions | undefined, start: (request: ExecutionRunStartRequest) => Promise<T>,
  ): Promise<T> => {
    const binding = review.admittedReview?.authorization.binding;
    if (!binding?.restrictedTarget || !review.actionRequestId) return await start(request);
    const authorization = readRetainedVerifiedExternalActionRequester(opts?.externalActionExecutionAuthorization)?.authorization;
    const signIns = readScopedRunSignIns(authorization);
    const agentTargetKey = readBackendTargetKeyV2(request.runnerAgentTarget ?? request.backendTarget);
    const connectedServices = request.connectedServices === undefined ? undefined
      : ConnectedServiceBindingsV2IngressSchema.parse(request.connectedServices);
    const accounts = agentTargetKey ? readBackgroundRunAccountsV1({
      agentTargetKey, connectedServices, connectedServicesDefaultServiceIds: request.connectedServicesDefaultServiceIds,
    }, signIns) : connectedServices;
    const choices = accounts ? listWorkflowRunLentAccountsV1([accounts]) : [];
    const model = request.modelSelection && createPersonalSessionModelSelection(request.modelSelection, 0);
    const namedProvider = model && selectWorkflowStepProviderV1(signIns, model, { machineId: binding.machineId, own: false });
    if (namedProvider?.ok === false) throw createActionExecuteFailureError({
      ok: false, errorCode: namedProvider.code, error: describeWorkflowStepProviderRefusalV1(namedProvider),
      details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
    });
    const { withPendingRunProvider, withPendingRunReviewSignIns } = await import('@/daemon/connectedServices/runs/pendingRunTeamAccount');
    const scope = { sessionId, hostPid, requestId: review.actionRequestId, requesterAccountId: binding.accountId };
    const startRun = () => start({ ...request, connectedServices: accounts ?? null });
    const startWithProvider = model && namedProvider?.ok ? async () => {
      const { withRunProviderCredentials } = await import('@/daemon/workflows/heldWorkflowStepSession');
      return await withPendingRunProvider({
        ...scope, agentTargetKey: model.ref.agentTargetKey, modelId: model.ref.modelId,
        provider: withRunProviderCredentials(namedProvider),
      }, startRun);
    } : startRun;
    return await withPendingRunReviewSignIns({
      ...scope, reviewId: deriveAdmittedDetachedReviewIdV1(binding),
      signIns: signIns && { defaultsByAgentTargetKey: {}, teamConnectedAccount: signIns.teamConnectedAccount,
        accounts: signIns.accounts.filter(({ account }) => choices.some(choice => sameQualifiedConnectedAccountRef(account, choice))) },
    }, startWithProvider);
  };

  /** The guest's own Session process gets only what this admitted request brought. */
  const withRequesterRunStartHandover = async <T>(sessionId: string, opts: ExecutionRunActionTransportOptions | undefined,
    run: () => Promise<T>, start?: ExecutionRunStartRequest, resume?: true, hostPid?: number): Promise<T> => {
    const requester = readRequesterAccountActionTransportContext(opts?.externalActionExecutionAuthorization
      ?? opts?.runtimeAccountContext?.externalActionExecutionAuthorization);
    if (!requester) return await run();
    const binding = requester.authorization.binding;
    const environments = requester.runSignIns?.startEnvironments;
    const canLend = startsEncryptedForeignRunV1(binding) && isAdmittedForSessionHere(sessionId, opts)
      && !binding.sessionActionSource && !binding.workflowActionOrigin;
    const startEnvironment = canLend && start && isPersonRunRequest(EXECUTION_RUN_START_ACTION_ID_V1, opts)
      ? selectRunStartEnvironmentV1(environments, {
        profileId: start.launchProfileId, secretReferenceOverlay: start.secretReferenceOverlay,
      })
      : canLend && resume && readAdmittedResumeContext(sessionId, opts) && Array.isArray(environments) && environments.length === 1 ? environments[0] : undefined;
    const model = hostPid && canLend && start?.modelSelection && isAdmittedGuestRunStart(opts)
      ? createPersonalSessionModelSelection(start.modelSelection, 0) : undefined;
    const namedProvider = model && selectWorkflowStepProviderV1(requester.runSignIns, model, { machineId: binding.machineId, own: false });
    if (namedProvider?.ok === false) throw createActionExecuteFailureError({
      ok: false, errorCode: namedProvider.code, error: describeWorkflowStepProviderRefusalV1(namedProvider),
      details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
    });
    const target = opts?.externalActionTarget;
    const machineTargetedHere = target?.kind === 'machine' && target.machineId === binding.machineId
      && binding.machineId === params.machineActionDirectTargetTransport?.machineId
      && binding.installationId === params.externalActionMachineInstallationId && requester.credentials.token === params.token;
    const teamConnectedAccount = start && binding.requesterRunTeamCredential?.selection.parentSessionId === sessionId
      && (machineTargetedHere || isAdmittedForSessionHere(sessionId, opts)) && isPersonRunRequest(EXECUTION_RUN_START_ACTION_ID_V1, opts)
      ? requester.runSignIns?.teamConnectedAccount : undefined;
    const expiresAt = binding.requesterRunTeamCredential?.expiresAt;
    const startWithTeamAccount = teamConnectedAccount && expiresAt !== undefined && opts?.actionRequestId
      ? async () => (await import('@/daemon/connectedServices/runs/pendingRunTeamAccount')).withPendingRunTeamAccount({
        requestId: opts.actionRequestId!, requesterAccountId: binding.accountId, expiresAt, account: teamConnectedAccount }, run)
      : run;
    const startRun = namedProvider?.ok && model && hostPid
      ? async () => {
        const { withPendingRunProvider } = await import('@/daemon/connectedServices/runs/pendingRunTeamAccount');
        const { withRunProviderCredentials } = await import('@/daemon/workflows/heldWorkflowStepSession');
        return await withPendingRunProvider({ requestId: binding.requestId, sessionId, hostPid,
          requesterAccountId: binding.accountId, agentTargetKey: model.ref.agentTargetKey, modelId: model.ref.modelId,
          provider: withRunProviderCredentials(namedProvider) }, startWithTeamAccount);
      }
      : startWithTeamAccount;
    if (!requester.reviewRunKey && !startEnvironment) return await startRun();
    if (!params.serverId || !opts?.actionRequestId) throw new Error('requester_session_custody_unavailable');
    const { withRunStartHandoverForSession } = await import('@/daemon/sessionEncryption/reviewRunKeyHandover');
    return await withRunStartHandoverForSession({ serverId: params.serverId, sessionId, requestId: opts.actionRequestId,
      requesterAccountId: binding.accountId, reviewRunKey: requester.reviewRunKey, startEnvironment }, startRun);
  };

  /** The Session's process ended with the Run, or the Session was stopped. Resuming a Run or starting a Review's next one starts it, as a message does. */
  const startRunSession = async (transport: Parameters<typeof resumeInactiveSessionTransport>[0]['transport'],
    actionId: 'execution.run.ensure' | 'execution.run.action', opts?: ExecutionRunActionTransportOptions) => {
    const resumed = await resumeInactiveSessionTransport({
      transport,
      localId: `${actionId}:${randomUUID()}`,
      effectActionId: 'execution.run.start',
      ...(opts?.authority ? { executionAuthority: opts.authority } : {}),
      ...(opts?.signal ? { signal: opts.signal } : {}),
      waitForReady: true,
    });
    return resumed.ok ? null : { ok: false as const, code: resumed.code, message: resumed.message,
      ...(resumed.failureCause ? { failureCause: resumed.failureCause } : {}) };
  };

  /** Only a signed request can carry a Discussion's key or the person's account to somebody else's computer. Null: this request needs none. */
  const sendRunWithItsContent = async (actionId: ActionId, machineId: string | null,
    sessionId: string | null, request: object, opts?: ExecutionRunActionTransportOptions, detachedWorkObservation?: { includeHistory: boolean }) => {
    // Launch provenance belongs to the receiving computer.
    const { launchOrigin: _launchOrigin, ...input } = { launchOrigin: undefined, ...request,
      ...(actionId === SESSION_DELETE_ACTION_ID_V1 ? {} : { sessionId }) };
    const context = opts?.runtimeAccountContext;
    const review = readReviewRunRequestV1(actionId, input);
    const carriesReview = review?.kind === 'follow_up' ? takeNamedReviewV1(actionId, input).reviewDiscussionId : review;
    const carriesDetachedWork = sessionId === null && params.credentials
      && hasResourceContentRoot(params.credentials.encryption);
    const plainDetachedRun = sessionId === null && params.credentials?.encryption === null
      && (actionId === EXECUTION_RUN_START_ACTION_ID_V1
        || context && isPresentUserHostInvocation(context) && readDetachedExecutionRunResumeIdV1(actionId, input));
    if (!context || !machineId || machineId === params.machineActionDirectTargetTransport?.machineId
      || !carriesDetachedWork && !plainDetachedRun && !carriesReview && !startsSessionRunOnPersonsAccountV1(actionId, input)
        && !(isAttachedExecutionRunStartV1(actionId, input) && context.surface === 'cli' && isPresentUserHostInvocation(context))) return null;
    const sent = await host.dispatchOriginalAccountMachineAction({ actionId, machineId, input, context,
      foreignTargetOnly: 'run_content', detachedWorkObservation, ...(opts?.signal ? { signal: opts.signal } : {}) });
    if (!sent) return null;
    if (sent.ok) {
      if (actionId === EXECUTION_RUN_START_ACTION_ID_V1) opts?.onStartMachine?.(machineId);
      return { result: sent.result };
    }
    // A Restricted computer can receive an inherited start on the Session channel.
    // The signed route has proved there was no effect and the Run needs no Account material.
    if (sent.effectAttempted === false && isSessionWithoutRequesterSignInCauseV1(sent.failureCause)
      && isAttachedExecutionRunStartV1(actionId, input) && 'intent' in input
      && (input.intent === 'delegate' || input.intent === 'agent')
      && !startsSessionRunOnPersonsAccountV1(actionId, input)) return null;
    const refusal = projectExecutionRunMachineAdmissionFailure(sent);
    if (actionId !== 'execution.run.start') return { result: refusal };
    return { result: { ...refusal, details: withExecutionRunStartFailureDetails(sent.details,
      sent.effectAttempted === false ? 'noRunCreated' : 'outcomeUnknown') } };
  };

  /**
   * A guest's Session holds nothing of their Account but what its start brought. The accounts and own Agent their device sent
   * are kept for the Session's Runs, and the default among the accounts is named here.
   */
  const withSignInsBroughtAlong = (sessionId: string, request: ExecutionRunStartRequest, opts: ExecutionRunActionTransportOptions | undefined): ExecutionRunStartRequest => {
    const asksForAgentDefault = startsRunOnAgentDefaultAccountV1(EXECUTION_RUN_START_ACTION_ID_V1, request);
    const heldWorkflow = params.credentials?.heldWorkflowRun;
    if (heldWorkflow && heldWorkflow.runId === opts?.workflowRunId && request.intent === 'agent'
      && request.connectedServices === undefined && !request.connectedServicesDefaultServiceIds?.length && !asksForAgentDefault) {
      // An attached Workflow start without an account choice brings none in its launch facts.
      return { ...request, connectedServices: null };
    }
    const requester = readRequesterAccountActionTransportContext(opts?.externalActionExecutionAuthorization
      ?? opts?.runtimeAccountContext?.externalActionExecutionAuthorization);
    const { childSelection: _childSelection, ...start } = request;
    const agentTargetKey = readBackendTargetKeyV2(start.runnerAgentTarget ?? start.backendTarget);
    if (!requester?.runSignIns || !agentTargetKey || !startsSessionRunOnPersonsAccountV1('execution.run.start', { ...request, sessionId })) return request;
    params.machineActionDirectTargetTransport?.keepRunSignIns?.(sessionId, requester.authorization.binding.accountId, requester.runSignIns);
    // An own Agent alone brings no account, so the request stays as it was asked.
    if (start.connectedServices === undefined && !start.connectedServicesDefaultServiceIds?.length && !asksForAgentDefault) return request;
    const accounts = readBackgroundRunAccountsV1({ agentTargetKey, connectedServicesDefaultServiceIds: start.connectedServicesDefaultServiceIds,
      ...(start.connectedServices === undefined ? {} : { connectedServices: ConnectedServiceBindingsV2IngressSchema.parse(start.connectedServices) }) }, requester.runSignIns);
    return { ...start, ...(asksForAgentDefault ? { modelSelection: null } : {}),
      connectedServices: start.connectedServicesDefaultServiceIds?.length ? accounts : accounts ?? null };
  };

  /** The named Review helps the sending device choose the key. */
  const withoutNamedReview = <T extends Readonly<{ actionId: string; input?: unknown }>>(request: T): T => {
    const { input } = takeNamedReviewV1('execution.run.action', request);
    return input === request ? request : { ...request, input: readRecord(input).input };
  };

  const callDetachedExecutionRunRpc = async (
    sessionId: string | null,
    method: string,
    request: unknown,
    opts?: ExecutionRunActionTransportOptions,
    /** The request as the person's device wrote it; only the signed road reads the Review it names. */
    authored: object = readRecord(request),
    detachedWorkObservation?: { includeHistory: boolean },
  ): Promise<unknown> => {
    const isStart = method === SESSION_RPC_METHODS.EXECUTION_RUN_START;
    const isSend = method === SESSION_RPC_METHODS.EXECUTION_RUN_SEND;
    const requesterActionId = method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST ? EXECUTION_RUN_LIST_ACTION_ID_V1
      : method === SESSION_RPC_METHODS.EXECUTION_RUN_GET ? EXECUTION_RUN_GET_ACTION_ID_V1
      : method === SESSION_RPC_METHODS.EXECUTION_RUN_WAIT ? EXECUTION_RUN_WAIT_ACTION_ID_V1
      : method === RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND ? EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1
      : method === SESSION_RPC_METHODS.EXECUTION_RUN_ACTION ? EXECUTION_RUN_ACTION_ACTION_ID_V1
      : method === SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1 ? EXECUTION_RUN_CANCEL_TURN_ACTION_ID_V1
      : method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START ? EXECUTION_RUN_STREAM_START_ACTION_ID_V1
      : method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ ? EXECUTION_RUN_STREAM_READ_ACTION_ID_V1
      : method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL ? EXECUTION_RUN_STREAM_CANCEL_ACTION_ID_V1
      : method === SESSION_RPC_METHODS.EXECUTION_RUN_SEND ? EXECUTION_RUN_SEND_ACTION_ID_V1
      : method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP ? EXECUTION_RUN_STOP_ACTION_ID_V1
      : method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE ? EXECUTION_RUN_ENSURE_ACTION_ID_V1 : undefined;
    const isPassiveRead = method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST
      || method === SESSION_RPC_METHODS.EXECUTION_RUN_GET || method === SESSION_RPC_METHODS.EXECUTION_RUN_WAIT;
    const failure = (code: string, runCreation: 'noRunCreated' | 'outcomeUnknown', message?: string,
      failureCause?: ActionFailureCauseV1, reason?: ExecutionRunStartTargetUnavailableReason | ApiTokenGrantDenialReasonV1) => ({
      ok: false as const,
      code,
      ...(message ? { message } : {}),
      ...(failureCause ? { failureCause } : {}),
      ...(isStart
        ? { details: withExecutionRunStartFailureDetails(reason ? { reason } : undefined, runCreation) }
        : {}),
    });
    const direct = params.machineActionDirectTargetTransport;
    const directBackgroundRun = sessionId === null;
    const around = method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST && opts?.runtimeAccountContext?.sessionAroundRunOptions;
    if (around && opts?.runtimeAccountContext) {
      // The Run's own host has the admitted invocation and its requester. Wire requests cannot carry this observation.
      const caller = opts.runtimeAccountContext;
      const runId = caller?.runtimeRunId;
      if (!direct || !directBackgroundRun || !runId || direct.machineId !== caller?.admittedMachineTarget?.machineId
        && direct.machineId !== opts.targetMachineId) {
        return failure('execution_run_target_unavailable', 'noRunCreated');
      }
      return await direct.invoke(method, request, { signal: opts.signal, localActionContext: {
        surface: caller.surface, authority: caller.authority, actionCaller: caller.actionCaller,
        runtimeRunId: runId, actionRequestAttributionV1: caller.actionRequestAttributionV1,
        requesterWorkAttributionV1: opts.requesterWorkAttributionV1,
        externalActionExecutionAuthorization: caller.externalActionExecutionAuthorization,
        executionRunWorkflowRunId: caller.executionRunWorkflowRunId,
        admittedHostWorkflowRequester: caller.admittedHostWorkflowRequester,
        sessionAroundRunOptions: around,
      } });
    }
    const verifiedAuthorization = directBackgroundRun
      ? readRetainedVerifiedExternalActionRequester(opts?.externalActionExecutionAuthorization)?.authorization
      : undefined;
    const verifiedBinding = verifiedAuthorization?.binding;
    const scopedReview = verifiedBinding && isScopedReviewStartBindingV1(verifiedBinding);
    const managedDetachedRequester = verifiedBinding?.target.kind === 'machine'
      && verifiedBinding.target.machineId === verifiedBinding.machineId
      && verifiedBinding.actionId === requesterActionId
      && usesManagedControllerExternalActionCodecV1(verifiedBinding);
    const scopedRequester = verifiedBinding && (isScopedDetachedRunBindingV1(verifiedBinding) || scopedReview || managedDetachedRequester);
    if (scopedRequester && (verifiedBinding.machineId !== direct?.machineId
      || verifiedBinding.installationId !== params.externalActionMachineInstallationId)) {
      return failure('execution_run_target_unavailable', 'noRunCreated', undefined, undefined, 'direct_machine_mismatch');
    }
    const reviewRound = scopedReview && isStart && readRecord(request).intent === 'review'
      ? ReviewRoundBindingV1Schema.safeParse(readRecord(readRecord(request).intentInput).reviewRound) : undefined;
    const reviewAdmitted = scopedReview && reviewRound?.success && reviewRound.data.roundOrdinal === 1
      && reviewRound.data.reviewId === deriveAdmittedDetachedReviewIdV1(verifiedBinding)
      && (verifiedBinding.accountEncryptionMode === 'plain' || readRequesterReviewKey(verifiedAuthorization)?.runSignIns);
    const admittedScopedRequester = scopedRequester && (!scopedReview || reviewAdmitted) ? verifiedAuthorization : undefined;
    const credentials = params.credentials;
    if (!credentials && !admittedScopedRequester) return failure('not_authenticated', 'noRunCreated');
    const encryptionUnavailable = credentials?.encryptionUnavailable;
    // A limited token's proven call gets no Account keys. This computer's own sign-in carries its Run.
    const root = opts?.externalActionExecutionAuthorization;
    const provenSignIn = directBackgroundRun && readProvenLimitedApiToken(root)
      ? params.installedCredentials : undefined;
    if (encryptionUnavailable && !provenSignIn && !admittedScopedRequester) return failure(encryptionUnavailable.errorCode, 'noRunCreated');
    // A limited token's rules bind the Run also when the call goes on without the token.
    const limitedGrant = opts?.externalActionCredential && isApiTokenGrantRestrictedV1(opts.externalActionCredential.grant)
      ? opts.externalActionCredential.grant : undefined;
    const target = await resolveExecutionRunMachineTarget(sessionId, opts);
    if (!target.ok) return failure(target.errorCode, 'noRunCreated', describeExecutionRunTransportNextStep(target.errorCode));
    if (admittedScopedRequester && direct?.machineId !== target.machineId) {
      return failure('execution_run_target_unavailable', 'noRunCreated', undefined, undefined, 'direct_machine_mismatch');
    }
    const isAction = method === SESSION_RPC_METHODS.EXECUTION_RUN_ACTION;
    const ensuredRunId = method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
      ? normalizeStringValue(readRecord(request).runId) : null;
    const signedActionId = isStart ? EXECUTION_RUN_START_ACTION_ID_V1 : isAction ? EXECUTION_RUN_ACTION_ACTION_ID_V1
      : sessionId !== null ? undefined : requesterActionId ?? (ensuredRunId ? EXECUTION_RUN_ENSURE_ACTION_ID_V1 : undefined);
    const signed = signedActionId ? await sendRunWithItsContent(signedActionId, target.machineId, sessionId, authored, opts, detachedWorkObservation) : null;
    if (signed) {
      const result = signed.result;
      if (ensuredRunId && result && typeof result === 'object' && (!('ok' in result) || result.ok === true)) {
        return { ...result, runId: ensuredRunId, created: false };
      }
      return result;
    }
    let ownAdmission: ActionExecutorContext['machineAdmission'];
    let ownRequester: Awaited<ReturnType<NonNullable<NonNullable<typeof direct>['acquireInstalledRequester']>>> = null;
    if (credentials && !admittedScopedRequester && opts?.runtimeAccountContext && direct?.machineId === target.machineId) {
      try {
        const carried = await resolveTokenStartContext(opts.runtimeAccountContext, { machineId: target.machineId,
          installation: params.externalActionMachineInstallationId && params.externalActionMachineRequestPrivateKey ? {
            installationId: params.externalActionMachineInstallationId, privateKey: params.externalActionMachineRequestPrivateKey } : undefined,
          serverHttpBaseUrl: resolveServerHttpBaseUrl(), credentials: provenSignIn ?? credentials, directBackgroundRun,
          ...(opts.signal ? { signal: opts.signal } : {}) });
        if (!carried.ok) {
          return { ok: false as const, code: carried.errorCode, message: carried.error,
            details: isStart ? withExecutionRunStartFailureDetails(carried.details, 'noRunCreated') : carried.details };
        }
        if (carried.context !== opts.runtimeAccountContext) {
          const { externalActionExecutionAuthorization: _root, externalActionCredential: _token, externalActionTarget: _target,
            reviewedChildActionContext: _reviewed, ...own } = opts;
          // Without the token, this computer saves into the Review a start names. A limited token's own start names only its
          // own, and a Workflow's step only the round that its Workflow prepared.
          const binding = _root?.binding;
          if (isStart && binding && 'credentialId' in binding && isApiTokenGrantRestrictedV1(binding.grant)) {
            const { reviewRound, findings } = readRecord(readRecord(request).intentInput);
            if (reviewRound !== undefined) {
              const named = ReviewRoundBindingV1Schema.safeParse(reviewRound).data;
              const ownStart = binding.actionId === REVIEW_START_ACTION_ID_V1 && named?.roundOrdinal === 1
                && named.reviewId === deriveAdmittedDetachedReviewIdV1(binding);
              const workflowRunId = opts.actionCaller?.kind === 'workflowRun' ? opts.actionCaller.runId : undefined;
              const preparedByWorkflow = !ownStart && named && workflowRunId !== undefined
                && (await host.readReviewRecord(named.reviewId, opts))?.rounds.find(round => round.ordinal === named.roundOrdinal)?.runs
                  .some(run => run.kind === 'workflow' && run.runId === workflowRunId);
              if (!ownStart && !preparedByWorkflow) return failure('review_not_found', 'noRunCreated');
            }
            // An answer about a finding is saved as a reply to it.
            if (Array.isArray(findings) && findings.some(finding => readRecord(readRecord(finding).comment).reviewId !== undefined)
              && !isApiTokenGrantActionAllowedV1(binding.grant, 'reviews.comments.reply')) {
              return failure('credential_scope_denied', 'noRunCreated');
            }
          }
          const sealedReview = isStart && directBackgroundRun && readRecord(request).intent === 'review'
            && isProvenLimitedTokenReview(_root, REVIEW_START_ACTION_ID_V1)
            ? deriveAdmittedDetachedReviewIdV1(_root.binding) : undefined;
          opts = { ...own, actionCaller: carried.context.actionCaller, runtimeAccountContext: carried.context,
            ...(sealedReview ? { actionRequestId: sealedReview } : {}) };
          // The computer decides whose background Run this is, as it does for the person's own app.
          ownAdmission = sessionId === null ? carried.context.machineAdmission : undefined;
          // No Session's sign-in stands behind a background Run, so this computer's own Account is prepared for its work.
          if (ownAdmission && !isPassiveRead) ownRequester = await direct.acquireInstalledRequester?.(ownAdmission) ?? null;
        }
      } catch (error) {
        // Home couldn't say whether the token is still valid, so nothing started.
        if (isExecutionRunActionAbort(error, opts.signal)) return failure('cancelled', 'noRunCreated');
        return failure('execution_run_target_unavailable', 'noRunCreated', undefined,
          projectActionFailureCauseV1(error, method), 'local_account_admission_unavailable');
      }
    }
    // The token's rules didn't let this computer carry the call, so the refusal of the Account's keys stands.
    if (encryptionUnavailable && opts?.externalActionExecutionAuthorization && !admittedScopedRequester) {
      return failure(encryptionUnavailable.errorCode, 'noRunCreated');
    }
    let result: unknown;
    try {
      if (requiresDirectExecutionRunTransport(opts) && direct?.machineId !== target.machineId) {
        return failure('execution_run_target_unavailable', 'noRunCreated', undefined, undefined,
          direct ? 'direct_machine_mismatch' : 'direct_machine_transport_unavailable');
      }
      if (direct?.machineId === target.machineId) {
        // The installed receiver already holds the requester’s private Account
        // custody for a signed Action or a claimed Workflow Run.
        const requester = readRequesterAccountActionContext(opts?.externalActionExecutionAuthorization);
        const binding = requester?.authorization.binding;
        const hasRequesterCustody = binding?.machineId === direct.machineId
          && binding.installationId === params.externalActionMachineInstallationId;
        const hasWorkflowCustody = opts?.workflowRunId && direct.workflowRunId === opts.workflowRunId;
        // Carry the verified requester for these admitted Run calls. A native permission reply also reads its Run.
        const oauthAuthorization = requesterActionId && opts?.externalActionCredential?.grant.oauth
          ? readRetainedVerifiedExternalActionRequester(opts.externalActionExecutionAuthorization)?.authorization
          : undefined;
        const oauthBinding = oauthAuthorization?.binding;
        const admittedOAuthRequester = oauthBinding && oauthBinding.machineId === direct.machineId
          && oauthBinding.installationId === params.externalActionMachineInstallationId
          && (oauthBinding.actionId === requesterActionId
            || (requesterActionId === EXECUTION_RUN_GET_ACTION_ID_V1 && oauthBinding.actionId === EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1))
          ? oauthAuthorization : undefined;
        const admittedRequesterAuthorization = admittedScopedRequester ?? admittedOAuthRequester;
        const localActionContext = hasRequesterCustody || hasWorkflowCustody || admittedRequesterAuthorization
          ? projectExecutionRunContext(opts) : await admitExecutionRunContext(opts);
        // A Workflow caller's contextual Session is its accepted origin; it travels with that Run's identity.
        const workflowOriginSessionId = isStart && sessionId === null && opts?.workflowRunId
          ? normalizeStringValue(opts.originSessionId) : null;
        if (!localActionContext) {
          const token = opts?.externalActionCredential;
          return token && token.accountId === readAccountIdFromToken(params.token) && isApiTokenGrantRestrictedV1(token.grant)
            ? failure('credential_scope_denied', 'noRunCreated',
              token.grant.create ? "This API token may only create Sessions with one Agent. That rule doesn't cover background Runs. "
                + 'Let the token create Sessions with any Agent, or use a full-access token.'
                : isStart ? "This limited API token can't start a background Run on your own computer. Use a full-access token."
                : "This limited API token can't use background Runs on your own computer. Use a full-access token.", undefined, 'run_agent_start_not_granted')
            : failure('execution_run_target_unavailable', 'noRunCreated', undefined, undefined, 'local_account_admission_unavailable');
        }
        const actionAutomationPort = host.readActionAutomationPort?.();
        const grant = opts?.externalActionCredential?.grant ?? limitedGrant;
        const callerInputConstraints = opts?.callerInputConstraints
          ?? (grant && { models: grant.models, permissionModes: grant.permissionModes });
        result = await direct.invoke(method, withoutInheritedProfile(request, opts), {
          ...(opts?.signal ? { signal: opts.signal } : {}),
          ...(ownAdmission ? { rpcContext: { callerAuthority: 'account_automation', machineAdmission: ownAdmission,
            ...(ownRequester ? { requesterSessionBootstrap: ownRequester.bootstrap,
              verifyMachineAdmissionCurrent: ownRequester.bootstrap.isCurrent } : {}) } } : admittedRequesterAuthorization
            ? { rpcContext: { callerInputAuthorization: admittedRequesterAuthorization } } : params.requesterSessionBootstrap
            ? { rpcContext: { requesterSessionBootstrap: params.requesterSessionBootstrap } }
            : {}),
          localActionContext: {
            ...localActionContext,
            ...(directBackgroundRun && opts?.runtimeAccountContext?.runtimeRunId
              ? { runtimeRunId: opts.runtimeAccountContext.runtimeRunId } : {}),
            // What the caller's token allows holds for the Run too, also when its Workflow asks.
            ...(callerInputConstraints ? { callerInputConstraints } : {}),
            // The admitting host already decided this one call, by an Ask where its profile wants one.
            bypassApprovals: true,
            // Private requester ports stay on this in-process dispatch only.
            ...(opts?.reviewVerification ? { reviewVerification: opts.reviewVerification } : {}),
            ...(opts?.reviewedChildActionContext ? { reviewedChildActionContext: opts.reviewedChildActionContext } : {}),
            ...(actionAutomationPort ? { actionAutomationPort } : {}),
            ...(opts?.externalActionExecutionAuthorization
              ? { externalActionExecutionAuthorization: opts.externalActionExecutionAuthorization } : {}),
            ...(opts?.externalActionTarget ? { externalActionTarget: opts.externalActionTarget } : {}),
            ...(hasRequesterCustody && opts?.runtimeAccountContext?.signExternalActionApprovalInput
              ? { signExternalActionApprovalInput: opts.runtimeAccountContext.signExternalActionApprovalInput } : {}),
            ...(opts?.permissionRequestStore === undefined ? {} : { executionRunPermissionRequestStore: opts.permissionRequestStore }),
            ...(opts?.workflowObservationSink === undefined ? {} : { executionRunWorkflowObservationSink: opts.workflowObservationSink }),
            ...(opts?.runtimeAccountContext?.admittedWorkflowStepStart
              ? { admittedWorkflowStepStart: opts.runtimeAccountContext.admittedWorkflowStepStart } : {}),
            ...(opts?.runtimeAccountContext?.workflowRoleReferences
              ? { workflowRoleReferences: opts.runtimeAccountContext.workflowRoleReferences } : {}),
            ...(workflowOriginSessionId ? { executionRunWorkflowOriginSessionId: workflowOriginSessionId } : {}),
          },
          ...(opts?.permissionRequestStore === undefined
            ? {}
            : { executionRunPermissionRequestStore: opts.permissionRequestStore }),
          ...(opts?.workflowObservationSink === undefined
            ? {}
            : { executionRunWorkflowObservationSink: opts.workflowObservationSink }),
          ...(opts?.workflowRunId ? { executionRunWorkflowRunId: opts.workflowRunId } : {}),
          ...(opts?.workflowScope ? { executionRunWorkflowScope: opts.workflowScope } : {}),
        });
      } else if (method === SESSION_RPC_METHODS.EXECUTION_RUN_ACTION
        && request !== null && typeof request === 'object' && 'actionId' in request
        && typeof request.actionId === 'string' && isReviewRunStartActionIdV1(request.actionId)) {
        result = await callMachineAction({ machineId: target.machineId, method,
          request: { ...request, sessionId }, effectActionId: 'execution.run.action',
          context: { ...opts, surface: opts?.surface ?? 'cli', callerPermissionMode: opts?.effectiveCallerPermissionMode },
          authority: opts?.authority, serverId: opts?.serverId ?? undefined, timeoutMs: null,
          ...(opts?.signal ? { signal: opts.signal } : {}),
        });
      } else {
        const getRequest = method === SESSION_RPC_METHODS.EXECUTION_RUN_GET
          ? ExecutionRunGetRequestSchema.safeParse(request)
          : null;
        if (!credentials) return failure('not_authenticated', 'noRunCreated');
        const { callMachineRpc } = await import("@/session/transport/rpc/machineRpc");
        result = await callMachineRpc({
          credentials,
          machineId: target.machineId,
          method,
          request,
          ...executionRunAuthorityCeiling(opts),
          ...(DETACHED_EXECUTION_RUN_CALLER_LIFECYCLE_METHODS.has(method)
            || getRequest?.success && Boolean(getRequest.data.waitForInputId || getRequest.data.waitForOutput)
            || method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ
              && request !== null && typeof request === 'object' && 'waitForEvents' in request && request.waitForEvents === true
            ? { timeoutMs: null }
            : {}),
          ...(opts?.signal ? { signal: opts.signal } : {}),
        });
        const actionId = isStart ? EXECUTION_RUN_START_ACTION_ID_V1 : requesterActionId;
        const schema = actionId && getActionSpec(actionId).outputSchema;
        const parsed = schema && answerReader(schema).safeParse(result);
        if (parsed?.success) result = parsed.data;
      }
    } catch (error) {
      const unsupported = isPassiveRead ? readExecutionRunMissingMethodRefusal(error) : null;
      if (unsupported) return unsupported;
      const refusal = readActionFailureEnvelope(error);
      if (refusal && !isStart) return projectExecutionRunMachineAdmissionFailure(refusal);
      const { readMachineRpcRequestDisposition } = await import("@/session/transport/rpc/machineRpc");
      const requestDisposition = readMachineRpcRequestDisposition(error);
      const confirmed = isStart && requestDisposition === 'notSent'
        ? readConfirmedRpcForbiddenFailure(error, requestDisposition) : null;
      if (confirmed) {
        return projectExecutionRunMachineAdmissionFailure({
          ...confirmed, details: withExecutionRunStartFailureDetails(confirmed.details, 'noRunCreated'),
        });
      }
      if (refusal) return projectExecutionRunMachineAdmissionFailure(refusal);
      if (readRpcErrorCode(error) === RPC_ERROR_CODES.FORBIDDEN) {
        return projectExecutionRunMachineAdmissionFailure({ ok: false, ...normalizeActionExecutorThrownError(error, method) });
      }
      const runCreation = requestDisposition === 'notSent'
        ? 'noRunCreated'
        : 'outcomeUnknown';
      if (
        isSend
        && requestDisposition !== 'notSent'
      ) {
        return failure(
          'execution_run_send_outcome_unknown',
          'outcomeUnknown',
          'The execution-run input may have been accepted before its response failed',
          projectActionFailureCauseV1(error, method),
        );
      }
      if (isExecutionRunActionAbort(error, opts?.signal)) {
        return failure('cancelled', runCreation);
      }
      // Start and Send keep the transport's code-only cause under the outer disposition.
      return failure('execution_run_target_unavailable', runCreation, undefined,
        isStart || isSend ? projectActionFailureCauseV1(error, method) : undefined);
    } finally {
      // A started Run holds its requester until it ends.
      await ownRequester?.release().catch(() => undefined);
    }
    // A received refusal is not a lost acknowledgement. Keep it outside the
    // transport uncertainty handler and ahead of any successful Run schema.
    if (isStart) {
      const forbidden = readConfirmedRpcForbiddenFailure(result, 'handlerReply');
      if (forbidden) return projectExecutionRunMachineAdmissionFailure({
        ...forbidden, details: withExecutionRunStartFailureDetails(forbidden.details, 'noRunCreated'),
      });
    }
    const refusal = readActionFailureEnvelope(result) ?? readConfirmedRpcForbiddenFailure(result, 'handlerReply');
    if (refusal) {
      const projected = projectExecutionRunMachineAdmissionFailure(refusal);
      if (projected !== refusal) return projected;
    }
    return (isPassiveRead ? readExecutionRunMissingMethodRefusal(result) : null) ?? readMachineActionRpcResult(result);
  };

  const readExecutionRunProtocolV2 = async (
    sessionId: string | null,
    requirement: ExecutionRunProtocolV2Requirement,
    opts?: ExecutionRunActionTransportOptions,
  ): Promise<
    | Readonly<{ ok: true; exactMachineId: string }>
    | Readonly<{ ok: false; errorCode: string; error: string }>
  > => {
    if (!params.credentials) {
      return executionRunActionFailure('not_authenticated');
    }
    if (opts?.signal?.aborted) {
      return executionRunActionFailure('cancelled');
    }
    // An admitted attached Review or selected Resume already has the Session's receiving Machine.
    // Capability discovery uses that target without opening the guest Session.
    const admittedMachineId = sessionId ? readAdmittedAttachedReviewAuthorization(sessionId, opts)?.authorization.binding.machineId
      ?? (readAdmittedResumeContext(sessionId, opts) ? opts?.externalActionExecutionAuthorization?.binding.machineId : undefined)
      : undefined;
    const target = admittedMachineId ? { ok: true as const, machineId: admittedMachineId }
      : await resolveExecutionRunMachineTarget(sessionId, opts);
    if (!target.ok) return executionRunActionFailure(target.errorCode, describeExecutionRunTransportNextStep(target.errorCode));
    return await describeExecutionRunProtocolV2(callMachineAction, target.machineId, requirement, opts);
  };
  const admittedRunReader = (opts?: ExecutionRunActionTransportOptions) => {
    const requesterAccountId = opts?.runtimeAccountContext?.externalActionExecutionAuthorization?.binding.accountId;
    return requesterAccountId === undefined ? {} : { requesterAccountId };
  };
  const admittedRetainedRunScope = (sessionId: string, opts?: ExecutionRunActionTransportOptions) => {
    const context = opts?.runtimeAccountContext;
    const authorization = context?.verifiedExternalActionRequester?.authorization;
    const binding = authorization?.binding;
    if (context?.externalActionTarget?.kind !== 'machine' || binding?.target?.kind !== 'machine'
      || context.externalActionTarget.machineId !== binding.target.machineId
      || binding.machineId !== binding.target.machineId || binding.accountId === binding.custodianAccountId) return null;
    const ingress = readRetainedVerifiedExternalActionRequester(authorization);
    return { sessionId, requesterAccountId: binding.accountId, signal: opts?.signal,
      scopedWorkProof: ingress?.scopedWorkProof ?? null, allowKeyless: binding.accountEncryptionMode === 'plain' };
  };
  const dispatchInactiveRunRead = async (
    actionId: typeof EXECUTION_RUN_GET_ACTION_ID_V1 | typeof EXECUTION_RUN_LIST_ACTION_ID_V1 | typeof EXECUTION_RUN_WAIT_ACTION_ID_V1,
    transport: ResolvedSessionTransport,
    request: object,
    opts?: ExecutionRunActionTransportOptions,
  ): Promise<ActionExecuteResult | null> => {
    if (transport.rawSession.active !== false || !opts?.runtimeAccountContext) return null;
    const machineId = readExecutionRunTransportMachineId(transport);
    if (!machineId) return null;
    return await host.dispatchOriginalAccountMachineAction({ actionId, machineId,
      input: { ...request, sessionId: transport.sessionId }, context: opts.runtimeAccountContext, signal: opts.signal });
  };

  const resumeForeignRun = async (transport: ResolvedSessionTransport, runId: string,
    operation: 'input' | 'resume', opts?: ExecutionRunActionTransportOptions) => {
    // Recipients reopen through the Session, including when its computer is shared.
    if (readSessionAccessProjectionRoleV1(transport.rawSession) === 'recipient') return null;
    const context = opts?.runtimeAccountContext;
    const machineId = readExecutionRunTransportMachineId(transport);
    if (!machineId || !context || context.surface !== 'cli' || !isPresentUserHostInvocation(context)
      || context.actionRequestAttributionV1
      || machineId === params.machineActionDirectTargetTransport?.machineId) return null;
    const read = await dispatchInactiveRunRead(EXECUTION_RUN_GET_ACTION_ID_V1, transport, { runId }, { ...opts,
      runtimeAccountContext: { ...context, actionRequestId: randomUUID() } });
    if (!read) return read;
    if (!read.ok) {
      if (read.errorCode !== 'target_unavailable' || !params.credentials
        || MachineAvailabilityDiagnosticV1Schema.safeParse(read.details).data?.reason !== 'machine_offline') return read;
      // The Home already decided availability. The Machine row supplies the name for the message.
      const { describeOfflineSessionMachine, formatOfflineSessionResumeMessage } = await import('@/api/machine/resolveCurrentAccountMachineTarget');
      const offline = await describeOfflineSessionMachine({ credentials: params.credentials, machineId,
        serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), signal: opts?.signal, reportedOffline: true });
      opts?.signal?.throwIfAborted();
      return offline ? { ...read, errorCode: 'machine_offline', error: formatOfflineSessionResumeMessage(offline) } : read;
    }
    const kept = ExecutionRunGetResponseAnswerSchema.safeParse(read.result);
    if (!kept.success) return executionRunActionFailure('execution_run_not_found', 'Run not found.');
    if (operation === 'input') {
      const refusal = readExecutionRunInputRefusal(kept.data.run);
      if (refusal) return executionRunActionFailure(refusal);
    }
    if (kept.data.run.lifecycle?.state === 'recoverable_with_input') {
      return executionRunActionFailure('execution_run_input_required', 'This Run needs input to resume.');
    }
    if (kept.data.run.lifecycle?.state !== 'recoverable') {
      return executionRunActionFailure('execution_run_not_running', 'This Run can no longer resume. Start a new Run.');
    }
    return await host.dispatchOriginalAccountMachineAction({
      actionId: EXECUTION_RUN_ENSURE_ACTION_ID_V1, machineId,
      input: { sessionId: transport.sessionId, runId, resume: true }, context,
      foreignTargetOnly: 'run_content', runResumeReceipt: kept.data.startEnvironmentReceipt, signal: opts?.signal,
      withMachineDelivery: async (_authorization, deliver) => {
        const failure = await startRunSession(transport, EXECUTION_RUN_ENSURE_ACTION_ID_V1, opts);
        return failure ? { ...executionRunActionFailure(failure.code, failure.message ?? failure.code),
          effectAttempted: false,
          ...(failure.failureCause ? { failureCause: failure.failureCause } : {}) } : await deliver();
      },
    });
  };

  const actionDeps: CliExecutionRunActionDeps = {
    detachedSessionDelete: async ({ input, context }) => {
      const signed = await sendRunWithItsContent(SESSION_DELETE_ACTION_ID_V1, input.machineId, null, input, {
        runtimeAccountContext: context, signal: context.signal,
      });
      if (signed) return signed.result;
      return readMachineActionRpcResult(await callMachineAction({
        machineId: input.machineId, method: SESSION_RPC_METHODS.SESSION_DELETE, request: input,
        effectActionId: SESSION_DELETE_ACTION_ID_V1, exactMachine: true, context,
        ...(context.authority ? { authority: context.authority } : {}),
        ...(context.serverId ? { serverId: context.serverId } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
        ...(context.actionRequestId ? { requestId: context.actionRequestId } : {}),
      }));
    },
    refuseAttachedAgentRunModel: async (sessionId, modelId, context) => {
      const session = await resolveTransportForSession(sessionId, context.signal, { context, actionId: EXECUTION_RUN_START_ACTION_ID_V1 });
      if (!session.ok || readSessionAccessProjectionRoleV1(session.rawSession) !== 'recipient') return null;
      const { rawSession } = session;
      const presentation = session.presentation ?? (session.mode === 'plain'
        ? readSessionPresentationContentFromMaterial({ rawSession, material: { mode: 'plain' } })
        : readEncryptedSessionSharedMetadata({ rawSession, ctx: session.ctx }));
      const selected = SessionSharedAgentPresentationV1Schema.safeParse(presentation.metadata?.agentPresentation);
      return selected.success && selected.data.modelId && selected.data.modelId !== modelId
        ? executionRunActionFailure(SESSION_MODEL_CHOICE_BY_OWNER_V1, SESSION_MODEL_CHOICE_BY_OWNER_MESSAGE_V1) : null;
    },
    executionRunCheckProtocolV2: async (sessionId, requirement, opts) => {
      if (
        !requirement.detachedScope
        && !requirement.startAndWait
        && !requirement.exactInputResults
        && !requirement.runScopedAgentBindings
        && !requirement.secretReferenceOverlay
      ) {
        return { ok: true };
      }
      return await readExecutionRunProtocolV2(sessionId, requirement, opts);
    },
    executionRunStart: async (sessionId, request, opts) => {
      const profileFailure = await refuseUnresolvedApprovalProfile(request.approvalProfileId, opts);
      if (profileFailure) return profileFailure;
      if (sessionId === null) {
        return await callDetachedExecutionRunRpc(
          sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_START,
          request,
          opts,
        );
      }
      const review = readAdmittedAttachedReview(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_START, request, opts);
      const localActionContext = review ?? (requiresDirectExecutionRunTransport(opts) ? await admitExecutionRunContext(opts, sessionId, request.launchProfileId) : undefined);
      const unavailable = (reason: ExecutionRunStartTargetUnavailableReason) => ({
        ok: false as const,
        code: 'execution_run_target_unavailable',
        details: withExecutionRunStartFailureDetails({ reason }, 'noRunCreated'),
      });
      // The signed requester can already start in their own Session process.
      // Keep that route available when the request also has local launch context.
      if (localActionContext === null && !isAdmittedGuestRunStart(opts)) {
        return unavailable('local_account_admission_unavailable');
      }
      // Only the exact local daemon can carry an already-admitted start; public Session RPC cannot
      // retain these facts. Refuse what no Resume can fix before it, and check the Session's own
      // local route after it: a stopped Session has no host to route to until Resume spawns one.
      if (localActionContext && !params.machineActionDirectTargetTransport) return unavailable('direct_machine_transport_unavailable');
      if (localActionContext !== undefined) {
        if (opts?.permissionRequestStore !== undefined) return unavailable('permission_request_store_unsupported');
        if (opts?.workflowObservationSink !== undefined) return unavailable('workflow_observation_sink_unsupported');
      }
      const rpcAuthority = localActionContext ? executionRunAuthorityCeiling(opts) : sessionRpcAuthority('execution.run.start', opts);
      let transport: Awaited<ReturnType<typeof resolveTransportForSession>>;
      try {
        transport = await resolveTransportForSession(sessionId, opts?.signal);
      } catch (error) {
        // Fresh transport preparation has not attempted resume or Start. Its
        // failure is positive evidence that this invocation created no Run.
        if (isExecutionRunActionAbort(error, opts?.signal)) {
          return { ok: false, code: 'cancelled', details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
        }
        const refusal = parseActionExecuteFailure(error);
        if (refusal) {
          return {
            ok: false,
            code: refusal.errorCode,
            message: refusal.error,
            ...(refusal.failureCause ? { failureCause: refusal.failureCause } : {}),
            details: withExecutionRunStartFailureDetails(refusal.details, 'noRunCreated'),
          };
        }
        return unavailable('session_transport_resolution_failed');
      }
      if (!transport.ok) {
        const ownProcess = await readOwnProcessContext(transport.code, sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_START, request, opts);
        if (ownProcess) {
          const { startExecutionRun } = await import("@/session/services/executionRuns");
          const start = (input: ExecutionRunStartRequest) => startExecutionRun({ ...ownProcess,
            request: withoutInheritedProfile(input, opts) });
          const started = review ? await startAdmittedAttachedReview(sessionId, ownProcess.hostPid, review, request, opts, start)
            : await withRequesterRunStartHandover(sessionId, opts, () => start(withSignInsBroughtAlong(sessionId, request, opts)),
              request, undefined, ownProcess.hostPid);
          const machineId = params.machineActionDirectTargetTransport?.machineId;
          if (started.ok && machineId) opts?.onStartMachine?.(machineId);
          return started;
        }
        if (localActionContext === null) return unavailable('local_account_admission_unavailable');
        return {
          ...refuseWithoutTransport(transport.code, sessionId, opts, review),
          ...(transport.candidates ? { candidates: transport.candidates } : {}),
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
        };
      }
      if (localActionContext === null) return unavailable('local_account_admission_unavailable');
      const machineId = readExecutionRunTransportMachineId(transport);
      const role = readSessionAccessProjectionRoleV1(transport.rawSession);
      const usesSessionSelection = role === 'recipient' && (request.intent === 'delegate' || request.intent === 'agent');
      if (!usesSessionSelection && isSessionMachineNotSharedV1({ role, machineId })) {
        const refusal = refuseSessionMachineNotSharedV1();
        return { ok: false, code: refusal.errorCode, message: refusal.error,
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
      }
      if (localActionContext && machineId !== params.machineActionDirectTargetTransport?.machineId) {
        return { ok: false, code: 'target_not_local',
          details: withExecutionRunStartFailureDetails({ phase: 'target_session_locality' }, 'noRunCreated') };
      }
      const admittedMachineId = normalizeStringValue(opts?.exactMachineId);
      if (admittedMachineId && machineId !== admittedMachineId) {
        return unavailable('admitted_machine_mismatch');
      }
      if (!review && (request.intent === 'review' || !usesSessionSelection && transport.rawSession.active === true)) {
        const signed = await sendRunWithItsContent('execution.run.start', machineId, transport.sessionId, request, opts);
        if (signed) return signed.result;
      }
      let sealGuestWorkHandoff: ((request: ExecutionRunStartRequest) => ReturnType<typeof sealSessionRunStartWorkKeyV1>) | undefined;
      if (!localActionContext && !('externalAction' in rpcAuthority && rpcAuthority.externalAction) && role === 'owner' && machineId
        && transport.rawSession.encryptionMode === 'e2ee' && transport.accountEncryptionCurrentness?.mode === 'e2ee'
        && opts?.surface === 'cli'
        && isPresentUserHostInvocation(opts) && params.credentials) {
        const { readExternalActionInstalledMachineResult, readOwnContentRoot, readOwnInstalledExecutorKeyPin } =
          await import('@/api/externalActionExecutionAuthorization');
        const serverHttpBaseUrl = normalizeServerHttpBaseUrl(params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl());
        const unreachable = () => ({ ok: false as const, code: 'server_unreachable',
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') });
        const installed = await readExternalActionInstalledMachineResult({
          serverHttpBaseUrl, machineId,
          headers: { Authorization: `Bearer ${params.token}`, [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: '1' },
          signal: opts.signal,
        }).catch(() => null);
        opts.signal?.throwIfAborted();
        if (!installed || (!installed.ok && installed.details.status >= 500)) return unreachable();
        if (installed.ok && installed.machine.accessClass === 'full') {
          const { machine } = installed;
          const custodianAccountId = machine.access?.custodian.accountId;
          const accountId = readAccountIdFromToken(params.token);
          if (accountId && custodianAccountId && custodianAccountId !== accountId) {
            const own = readOwnContentRoot(params.credentials);
            const homeId = transport.homeServerIdentityId;
            if (!own || own.accountId !== accountId || !homeId) return unavailable('local_account_admission_unavailable');
            const scope = { homeId, accountId, sessionId: transport.sessionId, machineId, installationId: machine.installationId };
            const { installationMlDsa65PublicKey, installationXWingPublicKey, installationBinding, custodianRecipient } = machine;
            if (!installationMlDsa65PublicKey || !installationXWingPublicKey) return unavailable('local_account_admission_unavailable');
            const checked = await checkGuestSessionInstallationRecipientV1({
              binding: { ...scope, serverIdentityId: homeId, custodianAccountId },
              installation: { installationId: machine.installationId, accessClass: 'full', installationMlDsa65PublicKey,
                installationXWingPublicKey, installationBinding, custodianRecipient },
            });
            if (!checked.ok) {
              if (checked.reason === 'admission_unavailable') return unavailable('local_account_admission_unavailable');
              const refusal = projectGuestInstallationRefusalV1(checked.reason);
              return { ok: false, code: refusal.errorCode ?? 'execution_run_target_unavailable', message: refusal.error,
                failureCause: refusal.failureCause, details: withExecutionRunStartFailureDetails(refusal.details, 'noRunCreated') };
            }
            const recipient = await loadInstallationRecipientV1(checked.verified);
            const executorKeyPin = await readOwnInstalledExecutorKeyPin(machine, params.credentials, 'e2ee');
            opts.signal?.throwIfAborted();
            const seal = prepareSessionRunStartWorkKeySealerV1({ ...scope, ...recipient, executorKeyPin, randomBytes });
            sealGuestWorkHandoff = request => {
              const guestWorkKey = deriveScopedWorkProofKeyV1(own.contentRoot, scope);
              try {
                return seal({ request, requestId: randomUUID(), guestWorkKey });
              } finally {
                guestWorkKey.fill(0);
              }
            };
          }
        }
      }
      const resumed = await resumeInactiveSessionTransport({
        transport,
        localId: `execution.run.start:${randomUUID()}`,
        effectActionId: 'execution.run.start',
        ...(opts?.authority ? { executionAuthority: opts.authority } : {}),
        ...(opts?.signal ? { signal: opts.signal } : {}),
        waitForReady: true,
      });
      if (!resumed.ok) {
        if (opts?.workflowRunId && resumed.code === 'held_by_person') {
          return {
            ok: false,
            code: resumed.code,
            message: 'A person stopped this Session. Open the Session and choose Resume.',
            details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
            ...(resumed.failureCause ? { failureCause: resumed.failureCause } : {}),
          };
        }
        return {
          ...unavailable('session_resume_failed'),
          message: resumed.message,
          ...(resumed.failureCause ? { failureCause: resumed.failureCause } : {}),
        };
      }
      const localRoute = localActionContext && resolveLocalSessionRpcRoute({ sessionId, method: SESSION_RPC_METHODS.EXECUTION_RUN_START,
        request, token: params.token, ...executionRunAuthorityCeiling(opts), localActionContext });
      if (localActionContext && !localRoute) return unavailable('local_session_rpc_unavailable');
      // A stopped Session is ready before the Run uses its saved sign-ins.
      if (!usesSessionSelection && review?.admittedReview?.authorization.binding.restrictedTarget !== true) {
        if (request.intent !== 'review' && transport.rawSession.active !== true) {
          const signed = await sendRunWithItsContent('execution.run.start', machineId, transport.sessionId, request, opts);
          if (signed) return signed.result;
        }
        request = withSignInsBroughtAlong(transport.sessionId, request, opts);
      }
      const handoff = sealGuestWorkHandoff?.(request);
      const { startExecutionRun } = await import("@/session/services/executionRuns");
      const start = (input: ExecutionRunStartRequest) => startExecutionRun({
        ...transport,
        token: params.token,
        sessionId: transport.sessionId,
        ...rpcAuthority,
        // This Start is already decided here; its profile goes on deciding inside the Run.
        localActionContext: localActionContext && { ...localActionContext, bypassApprovals: true },
        request: localActionContext ? withoutInheritedProfile(input, opts) : handoff ? { ...input, guestWorkKeyHandoff: handoff } : input,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
      const started = review && localRoute ? await startAdmittedAttachedReview(transport.sessionId, localRoute.hostPid, review, request, opts, start)
        : await withRequesterRunStartHandover(transport.sessionId, opts, () => start(request), request);
      if (started.ok && machineId) opts?.onStartMachine?.(machineId);
      return started;
    },
    executionRunList: async (sessionId, request, opts) => {
      if (sessionId === null) {
        return await callDetachedExecutionRunRpc(
          sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_LIST,
          request,
          opts,
        );
      }
      const scope = admittedRetainedRunScope(sessionId, opts);
      if (scope) return await (await import('@/session/services/executionRuns')).listRetainedAttachedExecutionRuns({ ...scope, request });
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      if (!transport.ok) {
        return { ok: false, code: transport.code, ...(transport.candidates ? { candidates: transport.candidates } : {}) };
      }
      const retained = await dispatchInactiveRunRead(EXECUTION_RUN_LIST_ACTION_ID_V1, transport, request, opts);
      if (retained) return retained.ok ? { ok: true, data: retained.result } : retained;
      const { listExecutionRuns } = await import("@/session/services/executionRuns");
      return await listExecutionRuns({
        ...transport,
        token: params.token,
        sessionId: transport.sessionId,
        ...executionRunAuthorityCeiling(opts),
        ...admittedRunReader(opts),
        request,
        skipLiveRpc: transport.rawSession.active === false,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
    executionRunGet: async (sessionId, request, opts) => {
      if (sessionId === null) {
        return await callDetachedExecutionRunRpc(
          sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_GET,
          request,
          opts,
        );
      }
      const scope = admittedRetainedRunScope(sessionId, opts);
      if (scope) return await (await import('@/session/services/executionRuns')).readRetainedAttachedExecutionRun({ ...scope, request });
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      if (!transport.ok) {
        return { ok: false, code: transport.code, ...(transport.candidates ? { candidates: transport.candidates } : {}) };
      }
      const retained = await dispatchInactiveRunRead(EXECUTION_RUN_GET_ACTION_ID_V1, transport, request, opts);
      if (retained) return retained.ok ? { ok: true, data: retained.result } : retained;
      const { getExecutionRun } = await import("@/session/services/executionRuns");
      return await getExecutionRun({
        ...transport,
        token: params.token,
        sessionId: transport.sessionId,
        ...executionRunAuthorityCeiling(opts),
        ...admittedRunReader(opts),
        request,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
    detachedExecutionRunSend: async (sessionId, request, opts) => {
      if (sessionId === null) return await callDetachedExecutionRunRpc(
        sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_SEND, { ...request, sessionId }, opts,
      );
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      const input = { ...request, sessionId };
      const ownProcess = !transport.ok && request.resume === true
        ? await readOwnProcessContext(transport.code, sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_SEND, input, opts) : null;
      const { sendExecutionRunMessage } = await import('@/session/services/executionRuns');
      if (ownProcess) return await withRequesterRunStartHandover(sessionId, opts,
        () => sendExecutionRunMessage({ ...ownProcess, request: input }), undefined, true);
      if (!transport.ok) return refuseWithoutTransport(transport.code, sessionId, opts);

      // Preserve the request ID even when this daemon can resolve a public transport for the Session.
      const admittedTurn = request.resume === true ? readAdmittedResumeContext(transport.sessionId, opts) : undefined;
      const localRoute = admittedTurn && resolveLocalSessionRpcRoute({
        sessionId: transport.sessionId, method: SESSION_RPC_METHODS.EXECUTION_RUN_SEND, request: input, token: params.token,
        ...executionRunAuthorityCeiling(opts), localActionContext: admittedTurn,
      });
      const turn = localRoute ? { ok: true as const, localActionContext: admittedTurn }
        : await resolveExecutionRunTurnContext(transport.sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_SEND, opts);
      if (!turn.ok) return turn;
      return await withRequesterRunStartHandover(transport.sessionId, opts, () => sendExecutionRunMessage({
        ...transport, token: params.token, sessionId: transport.sessionId, localActionContext: turn.localActionContext,
        ...(turn.localActionContext ? executionRunAuthorityCeiling(opts) : sessionRpcAuthority('execution.run.send', opts)),
        request: { ...input, sessionId: transport.sessionId }, ...(opts?.signal ? { signal: opts.signal } : {}),
      }), undefined, request.resume === true ? true : undefined);
    },
    executionRunEnsure: async (sessionId, request, opts) => {
      if (sessionId === null) {
        return await callDetachedExecutionRunRpc(
          sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
          request,
          opts,
        );
      }
      const rpcAuthority = sessionRpcAuthority('execution.run.ensure', opts);
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      const { ensureExecutionRun } = await import("@/session/services/executionRuns");
      const ownProcess = !transport.ok && request.resume === true
        ? await readOwnProcessContext(transport.code, sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, request, opts) : null;
      if (ownProcess) return await withRequesterRunStartHandover(sessionId, opts,
        () => ensureExecutionRun({ ...ownProcess, request }), undefined, true);
      if (!transport.ok) {
        return { ok: false, code: transport.code, ...(transport.candidates ? { details: transport.candidates } : {}) };
      }
      const admitted = request.resume === true ? readAdmittedResumeContext(transport.sessionId, opts) : undefined;
      if (admitted && resolveLocalSessionRpcRoute({ sessionId: transport.sessionId, method: SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
        request, token: params.token, ...executionRunAuthorityCeiling(opts), localActionContext: admitted })) {
        return await withRequesterRunStartHandover(transport.sessionId, opts, () => ensureExecutionRun({
          ...transport, token: params.token, ...executionRunAuthorityCeiling(opts), localActionContext: admitted, request, signal: opts?.signal,
        }), undefined, true);
      }
      if (request.resume === true) {
        const resumed = await resumeForeignRun(transport, request.runId, 'resume', opts);
        if (resumed) return resumed.ok ? { ok: true, data: resumed.result } : resumed;
        const refused = await startRunSession(transport, 'execution.run.ensure', opts);
        if (refused) return refused;
      }
      return await ensureExecutionRun({
        ...transport,
        token: params.token,
        sessionId: transport.sessionId,
        ...rpcAuthority,
        request,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
    executionRunEnsureOrStart: async (sessionId, request, opts) => {
      if (sessionId === null) {
        if (!request.runId && (params.machineActionDirectTargetTransport
          || params.credentials && hasResourceContentRoot(params.credentials.encryption))) {
          return await ensureOrStartThroughStart(actionDeps.executionRunStart, sessionId, request.start, opts);
        }
        return await callDetachedExecutionRunRpc(
          sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START,
          request,
          opts,
        );
      }
      if (!request.runId && requiresDirectExecutionRunTransport(opts) && (params.machineActionDirectTargetTransport
        || isUnapprovedWorkForAnotherPersonV1(opts?.runtimeAccountContext))) {
        return await ensureOrStartThroughStart(actionDeps.executionRunStart, sessionId, request.start, opts);
      }
      const rpcAuthority = sessionRpcAuthority('execution.run.ensure_or_start', opts);
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      if (!transport.ok) {
        return { ok: false, code: transport.code, ...(transport.candidates ? { details: transport.candidates } : {}) };
      }
      const { ensureOrStartExecutionRun } = await import("@/session/services/executionRuns");
      return await ensureOrStartExecutionRun({
        ...transport,
        token: params.token,
        sessionId: transport.sessionId,
        ...rpcAuthority,
        // Home's own admission names the person here; a named Run keeps the one it was started for.
        localActionContext: undefined,
        request,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
    executionRunStreamStart: async (sessionId, request, opts) => {
      if (sessionId === null) {
        return await callDetachedExecutionRunRpc(
          sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START,
          request,
          opts,
        );
      }
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      if (!transport.ok) {
        return { ok: false, code: transport.code, ...(transport.candidates ? { details: transport.candidates } : {}) };
      }
      const turn = await resolveExecutionRunTurnContext(transport.sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START, opts);
      if (!turn.ok) return turn;
      const { startExecutionRunStream } = await import("@/session/services/executionRuns");
      return await startExecutionRunStream({
        ...transport,
        token: params.token,
        sessionId: transport.sessionId,
        ...executionRunAuthorityCeiling(opts),
        localActionContext: turn.localActionContext,
        request,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
    executionRunStreamRead: async (sessionId, request, opts) => {
      if (sessionId === null) {
        return await callDetachedExecutionRunRpc(
          sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ,
          request,
          opts,
        );
      }
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      if (!transport.ok) {
        return { ok: false, code: transport.code, ...(transport.candidates ? { details: transport.candidates } : {}) };
      }
      const { readExecutionRunStream } = await import("@/session/services/executionRuns");
      return await readExecutionRunStream({
        ...transport,
        token: params.token,
        sessionId: transport.sessionId,
        ...executionRunAuthorityCeiling(opts),
        request,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
    executionRunStreamCancel: async (sessionId, request, opts) => {
      if (sessionId === null) {
        return await callDetachedExecutionRunRpc(
          sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL,
          request,
          opts,
        );
      }
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      if (!transport.ok) {
        return { ok: false, code: transport.code, ...(transport.candidates ? { details: transport.candidates } : {}) };
      }
      const { cancelExecutionRunStream } = await import("@/session/services/executionRuns");
      return await cancelExecutionRunStream({
        ...transport,
        token: params.token,
        sessionId: transport.sessionId,
        ...executionRunAuthorityCeiling(opts),
        request,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
    executionRunCancelTurn: async (sessionId, request, opts) => {
      const { sideQuestion, ...turn } = request;
      if (sessionId === null) {
        return await callDetachedExecutionRunRpc(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1, turn, opts);
      }
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      if (!transport.ok) return { ok: false, code: transport.code };
      const { callSessionRpc } = await import("@/session/transport/rpc/sessionRpc");
      return await callSessionRpc({
        ...transport, token: params.token, sessionId: transport.sessionId,
        method: SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1, request: turn,
        ...(sideQuestion === true ? sessionRpcAuthority('execution.run.cancel_turn', opts) : executionRunAuthorityCeiling(opts)),
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
    executionRunStop: async (sessionId, request, opts) => {
      if (sessionId === null) {
        return await callDetachedExecutionRunRpc(
          sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
          request,
          opts,
        );
      }
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      if (!transport.ok) {
        return { ok: false, code: transport.code, ...(transport.candidates ? { candidates: transport.candidates } : {}) };
      }
      const { stopExecutionRun } = await import("@/session/services/executionRuns");
      return await stopExecutionRun({
        ...transport,
        token: params.token,
        sessionId: transport.sessionId,
        ...(request.sideQuestion === true ? sessionRpcAuthority('execution.run.stop', opts) : executionRunAuthorityCeiling(opts)),
        request,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
    executionRunAction: async (sessionId, request, opts) => {
      if (sessionId === null) {
        return await callDetachedExecutionRunRpc(
          sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_ACTION,
          withoutNamedReview(request),
          opts,
          request,
        );
      }
      const binding = opts?.externalActionExecutionAuthorization?.binding;
      const continued = binding && readRestrictedReviewTurnBindingV1(binding);
      if (binding && continued) {
        const ownProcess = await readOwnProcessContext('encryption_material_unavailable', sessionId,
          SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, request, opts);
        if (!ownProcess) return refuseWithoutTransport('encryption_material_unavailable', sessionId, opts,
          readAdmittedAttachedReview(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, request, opts));
        const authorization = readRetainedVerifiedExternalActionRequester(opts?.externalActionExecutionAuthorization)?.authorization;
        const signIns = readRequesterReviewKey(authorization)?.runSignIns;
        if (!signIns) throw createActionExecuteFailureError(refuseActionOnSessionWithoutRequesterSignInV1());
        const runId = continued.kind === 'follow_up' ? request.runId
          : deriveExecutionRunIdFromActionRequestId(binding.requestId);
        const [{ executeExecutionRunAction }, { withPendingRunReviewTurn }] = await Promise.all([
          import('@/session/services/executionRuns'), import('@/daemon/connectedServices/runs/pendingRunTeamAccount'),
        ]);
        return await withPendingRunReviewTurn({
          sessionId, hostPid: ownProcess.hostPid, requesterAccountId: binding.accountId, runId, signIns,
        }, () => executeExecutionRunAction({ ...ownProcess, request: withoutNamedReview(request) }));
      }
      const admittedRound = readAdmittedGuestReviewRound(sessionId, request, opts);
      if (admittedRound) {
        const { executeExecutionRunAction } = await import('@/session/services/executionRuns');
        const { SessionRpcTransportUnavailableError } = await import('@/session/services/resolveSessionTransportContext');
        return await executeExecutionRunAction({ token: params.token, sessionId, mode: 'deferred',
          resolveEncryption: async () => { throw new SessionRpcTransportUnavailableError('encryption_material_unavailable'); },
          localActionContext: admittedRound, ...executionRunAuthorityCeiling(admittedRound),
          request: withoutNamedReview(request), ...(opts?.signal ? { signal: opts.signal } : {}) });
      }
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      if (!transport.ok) {
        const ownProcess = await readOwnProcessContext(transport.code, sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, request, opts);
        if (ownProcess) {
          const { executeExecutionRunAction } = await import("@/session/services/executionRuns");
          return await withRequesterRunStartHandover(sessionId, opts, () => executeExecutionRunAction({ ...ownProcess, request: withoutNamedReview(request) }));
        }
        return { ...refuseWithoutTransport(transport.code, sessionId, opts), ...(transport.candidates ? { candidates: transport.candidates } : {}) };
      }
      if (isReviewRunStartActionIdV1(request.actionId)) {
        const refused = await startRunSession(transport, 'execution.run.action', opts);
        if (refused) return refused;
      }
      const signed = await sendRunWithItsContent('execution.run.action', readExecutionRunTransportMachineId(transport), transport.sessionId, request, opts);
      if (signed) return signed.result;
      const turn = await resolveExecutionRunTurnContext(transport.sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, opts);
      if (!turn.ok) return turn;
      const { executeExecutionRunAction } = await import("@/session/services/executionRuns");
      return await withRequesterRunStartHandover(transport.sessionId, opts, () => executeExecutionRunAction({
        ...transport,
        token: params.token,
        sessionId: transport.sessionId,
        localActionContext: turn.localActionContext,
        ...(!turn.localActionContext && request.actionId === SIDE_QUESTION_PROMOTE_ACTION_ID
          ? sessionRpcAuthority('execution.run.action', opts) : executionRunAuthorityCeiling(opts)),
        request: withoutNamedReview(request),
        ...(opts?.signal ? { signal: opts.signal } : {}),
      }));
    },
    executionRunPermissionRespond: async (request, context) => {
      if (!await isMachineActionServerScopeCurrent({ serverId: context.serverId, machineId: context.executionRunTargetMachineId, context, signal: context.signal })) {
        return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
      }
      // Signed answers use the same requester's native transport as the other detached Run calls.
      const binding = context.externalActionExecutionAuthorization?.binding;
      if (context.externalActionCredential || binding && isScopedDetachedRunBindingV1(binding)
        || params.credentials && hasResourceContentRoot(params.credentials.encryption)) {
        return await callDetachedExecutionRunRpc(null, RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND, request,
          buildExecutionRunCallOptions(context.authority, context.serverId ?? null, context.signal, context.defaultSessionId,
            context.executionRunTargetMachineId, undefined, undefined, context));
      }
      const target = await resolveExecutionRunMachineTarget(null, {
        targetMachineId: context.executionRunTargetMachineId,
        originSessionId: context.defaultSessionId,
        serverId: context.serverId,
        signal: context.signal,
      });
      if (!target.ok) return { ok: false, errorCode: target.errorCode, error: describeExecutionRunTransportNextStep(target.errorCode) ?? target.errorCode };
      const direct = params.machineActionDirectTargetTransport;
      if (direct?.machineId === target.machineId) {
        return readMachineActionRpcResult(await direct.invoke(RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND, request, {
          ...(context.signal ? { signal: context.signal } : {}),
          localActionContext: { ...context,
            executionRunTargetMachineId: context.executionRunTargetMachineId ?? undefined },
        }));
      }
      const signed = await sendRunWithItsContent(EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1, target.machineId, null, request, {
        runtimeAccountContext: context, signal: context.signal,
      });
      if (signed) return readMachineActionRpcResult(signed.result);
      if (!params.credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      const { callExactMachineRpc } = await import("@/session/transport/rpc/machineRpc");
      return readMachineActionRpcResult(await callExactMachineRpc({
        credentials: params.credentials,
        machineId: target.machineId,
        serverUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
        method: RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND,
        request,
        ...executionRunAuthorityCeiling(context),
        ...(context.signal ? { signal: context.signal } : {}),
      }));
    },
    executionRunWait: async (sessionId, request, opts) => {
      if (sessionId === null) {
        if (!params.credentials) return { ok: false, code: 'not_authenticated' };
        const target = await resolveExecutionRunMachineTarget(sessionId, opts);
        if (!target.ok) return { ok: false, code: target.errorCode, message: describeExecutionRunTransportNextStep(target.errorCode) };
        const [{ waitForExecutionRun }, { normalizeExecutionRunWaitTimeoutMs }] = await Promise.all([import("@/session/services/executionRuns"), import("@/session/services/executionRunWaitTiming")]);
        const credentials = params.credentials;
        const detachedWorkObservation = { includeHistory: false };
        return await withStoredCredentialRecoveryHistory(credentials, () => waitForExecutionRun({ credentials, machineId: target.machineId,
          serverUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
          ...executionRunAuthorityCeiling(opts), runId: request.runId,
          timeoutMs: normalizeExecutionRunWaitTimeoutMs(request.timeoutSeconds),
          ...(request.condition ? { condition: request.condition } : {}),
          ...(request.after ? { after: ExecutionRunGetResponseSchema.parse(request.after) } : {}),
          ...(opts?.onSnapshot ? { onSnapshot: opts.onSnapshot } : {}),
          ...(opts?.signal ? { signal: opts.signal } : {}),
          ...(params.machineActionDirectTargetTransport?.machineId === target.machineId || requiresDirectExecutionRunTransport(opts)
            || hasResourceContentRoot(credentials.encryption)
            ? { invokeWait: (request: unknown, signal?: AbortSignal) =>
            callDetachedExecutionRunRpc(null, SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, request,
              { ...opts, exactMachineId: target.machineId, ...(signal ? { signal } : {}) }, readRecord(request), detachedWorkObservation) } : {}),
        }));
      }
      const scope = admittedRetainedRunScope(sessionId, opts);
      if (scope) {
        const { readRetainedAttachedExecutionRun } = await import('@/session/services/executionRuns');
        const retained = await readRetainedAttachedExecutionRun({ ...scope, request: { runId: request.runId, includeStructured: true } });
        if (!retained.ok) return retained;
        return projectRetainedRunWaitSnapshot(retained.data, request) ?? executionRunActionFailure('execution_run_target_unavailable');
      }
      const transport = await resolveTransportForSession(sessionId, opts?.signal);
      let waitTransport;
      if (!transport.ok) {
        const ownProcess = opts?.externalActionExecutionAuthorization?.binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1
          ? await readOwnProcessContext(transport.code, sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, request, opts) : null;
        if (!ownProcess) {
          return { ok: false, code: transport.code, ...(transport.candidates ? { candidates: transport.candidates } : {}) };
        }
        waitTransport = ownProcess;
      } else {
        if (!opts?.onSnapshot) {
          const retained = await dispatchInactiveRunRead(EXECUTION_RUN_WAIT_ACTION_ID_V1, transport, request, opts);
          if (retained) return retained.ok ? ExecutionRunWaitResultSchema.parse(retained.result) : retained;
        }
        waitTransport = transport;
      }
      const [{ waitForExecutionRun }, { normalizeExecutionRunWaitTimeoutMs }] = await Promise.all([import("@/session/services/executionRuns"), import("@/session/services/executionRunWaitTiming")]);
      return await waitForExecutionRun({
        ...waitTransport,
        token: params.token,
        ...executionRunAuthorityCeiling(opts),
        ...admittedRunReader(opts),
        runId: request.runId,
        timeoutMs: normalizeExecutionRunWaitTimeoutMs(request.timeoutSeconds),
        ...(request.condition ? { condition: request.condition } : {}),
        ...(request.after ? { after: ExecutionRunGetResponseSchema.parse(request.after) } : {}),
        ...(opts?.onSnapshot ? { onSnapshot: opts.onSnapshot } : {}),
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
  };
  return { actionDeps, callDetachedExecutionRunRpc, readExecutionRunTransportMachineId,
    reopenRunForTerminalMessage: async (sessionId, runId, context) => {
      const transport = await resolveTransportForSession(sessionId, context.signal);
      if (!transport.ok || transport.rawSession.active !== false) return null;
      return await resumeForeignRun(transport, runId, 'input', buildExecutionRunCallOptions(
        context.authority, context.serverId ?? params.serverId ?? null, context.signal, undefined, undefined, undefined, undefined,
        { ...context, actionRequestId: randomUUID() },
      ));
    },
  };
}
