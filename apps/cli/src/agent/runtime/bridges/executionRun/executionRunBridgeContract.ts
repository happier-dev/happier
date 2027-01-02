import type {
  ExecutionRunListRequest,
  ExecutionRunListResponse,
  ExecutionRunInputTurnV1,
  ExecutionRunPublicState,
  ExecutionRunResultContractV1,
  SessionInputCausalPermissionAuthorityV1,
} from '@happier-dev/protocol';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

/** The local Session runner's activity view for the daemon replacement gate. */
export const RUNNER_REPLACEMENT_RUN_LIST_REQUEST = { forRunnerReplacement: true } as const satisfies ExecutionRunListRequest;

export type ExecutionRunHostDisposeReason = Extract<
  import('@happier-dev/agent-session-host/runtimeTurnOperations').RuntimeTurnDisposeReason, 'session_closed' | 'host_shutdown'
>;

export type ExecutionRunObservedInputTurn = Readonly<{
  occurrenceId: string;
  turn: ExecutionRunInputTurnV1;
}>;

export type ExecutionRunInputTurnWaitResult = ExecutionRunObservedInputTurn
  | Readonly<{ refusedCode: string }>
  | Readonly<{ unavailable: true }>
  | null;

export type ExecutionRunHistoryDeleteResult =
  | Readonly<{ success: true }>
  | Readonly<{ ok: false; errorCode: 'session_absent' | 'session_active'; error: string }>;

import type {
  ExecutionRunActionParams,
  ExecutionRunActionResult,
  ExecutionRunManagerStartParams,
  ExecutionRunRequestedBy,
  ExecutionRunReviewRoundCustody,
  ExecutionRunStartResult,
  ExecutionRunState,
  SavedDelegatedRunTask,
} from './executionRunTypes';
import type { ExecutionRunUserTranscriptDirective } from '@happier-dev/protocol';
import type { ExecutionRunEnsureFailureDetails } from './ensureExecutionRun';
import type { ExecutionRunParentSessionPermissionResponseTarget } from '@/agent/executionRuns/policy/executionRunPermissionInteractionPolicy';
import type { RuntimePermissionResponseOutcome } from './executionRunHostRuntime';
import type { ExecutionRunPermissionRequestStore } from './executionRunPermissionResponseTarget';
import type { stopExecutionRun } from './executionRunStop';
import type { RequesterWorkAttributionV1 } from '@happier-dev/protocol/machines/requesterWorkAttributionV1';
import type { ExecutionRunPermissionRespondInputSchema } from '@happier-dev/protocol/actions/specs/executionRuns';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { UsageLimitRecoveryAdmissionV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { DetachedWorkProof } from '@/daemon/agentIsolation/verifiedExternalActionRequester';

import type { ExecutionRunGetResponse } from '@happier-dev/protocol/execution/runs/responseSchemas';

export type ExecutionRunIngressStartParams = Omit<ExecutionRunManagerStartParams, 'backendTarget' | 'usageLimitRecoveryPreference'> &
  Partial<Pick<ExecutionRunManagerStartParams, 'backendTarget'>>
  & Readonly<{ /** Saved Secrets the Run's Preset names; the start adds them to its overlay. */ presetSecretReferences?: Readonly<Record<string, string>> }>;
type RequestedBy = Readonly<{ requestedBy: ExecutionRunRequestedBy }>;
export type ExecutionRunRequestedStartParams = ExecutionRunIngressStartParams & RequestedBy;
export type ExecutionRunStartCaller = Pick<ActionExecutorContext,
  'callerInputConstraints' | 'externalActionCredential' | 'admittedWorkflowStepStart'> & Readonly<{
    /** Null identifies a parent that was admitted before a preference was carried. */
    parentUsageLimitRecoveryPreference?: UsageLimitRecoveryAdmissionV1 | null;
    /** The direct agent caller is the exact Session hosting this attached Run. */
    directLeadSessionCaller?: true;
    saveAndTakeTask?: (runId: string) => Promise<void | SavedDelegatedRunTask>;
    appliedSessionSelection?: Extract<import('./runtime/openInputs').ExecutionRunAppliedParentSelection, { status: 'applied' }>;
    heldCrewStart?: import('@happier-dev/protocol/sessions/crews/crewRowStartAvailabilityV1').RetainedCrewRunSetupV1;
    heldStartEnvironment?: import('@happier-dev/protocol/workflows/workflowRunSignInsV1').RunStartEnvironmentV1;
    heldWorkflowPreset?: import('@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1').RestrictedStartLaunchProfileV1;
  }>;

type WithoutRunId<Input> = Input extends unknown ? Omit<Input, 'runId'> : never;
export type ExecutionRunPermissionCompletionInput = WithoutRunId<ReturnType<typeof ExecutionRunPermissionRespondInputSchema.parse>>;

export type ExecutionRunPermissionResponseBridgeResult =
  | Readonly<{ ok: true; delivery: RuntimePermissionResponseOutcome }>
  | Readonly<{
      ok: false;
      errorCode?: string;
      error?: string;
      delivery?: RuntimePermissionResponseOutcome;
    }>;

/**
 * Canonical live execution-run host-bridge surface. This is the concrete owner that superseded
 * the plan-only `AgentExecutionRunRuntimeBridge` noun.
 */
export interface ExecutionRunHostBridgeContract {
  waitForOutput(runId: string, observation: import('@happier-dev/protocol/reviews/reviewNarration').ExecutionRunOutputObservation, signal?: AbortSignal): Promise<void>;
  recoverRetainedRuns(): Promise<void>;
  /** Waits for the host's current recovery pass without starting a new scan. */
  waitForRetainedRunRecovery(): Promise<void>;
  get(runId: string): ExecutionRunState | null;
  getForRequest(runId: string, scopeSessionId: string | null, requester: RequesterWorkAttributionV1 | undefined, options: Readonly<{
    refreshRetained?: boolean;
    /** A protected attached observation needs the Run's own Account. Null has no requester proof. */
    protectedObservationAccountId?: string | null;
    scopedWorkProof: DetachedWorkProof | null | undefined;
  }>): Promise<ExecutionRunState | null>;
  readAdmittedDetachedTranscript(
    run: ExecutionRunState,
    requester: RequesterWorkAttributionV1 | undefined,
    beforeSeq?: number,
  ): Promise<ExecutionRunGetResponse['transcript']>;
  deleteForRequest(runId: string, requester: RequesterWorkAttributionV1 | undefined, scopedWorkProof: DetachedWorkProof | null | undefined): Promise<ExecutionRunHistoryDeleteResult>;
  hasAttachedRun(runId: string): boolean;
  projectPublicState(run: ExecutionRunState): ExecutionRunPublicState;
  readUsageLimitRecoveryTarget(runId: string, requesterAccountId: string): ExecutionRunGetResponse['usageLimitRecoveryTarget'];
  projectDetachedRunOffers(run: ExecutionRunState, attention: ExecutionRunPublicState['attention']): Pick<ExecutionRunGetResponse, 'permissionOffers' | 'questionOffers'>;
  getRunningCount(): number;
  getStructuredMeta(runId: string): { kind: string; payload: unknown } | null;
  projectReviewFindings(run: ExecutionRunState): Promise<import('@happier-dev/protocol/messages/structured/reviewFindingsV2').ReviewFindingsV2 | null>;
  getLatestToolResult(runId: string): unknown | null;
  waitForTerminal(runId: string, options?: Readonly<{ signal?: AbortSignal }>): Promise<void>;
  observeRunWait?(runId: string, waiter: import('@happier-dev/protocol/sessions/relations/startedByV1').StartedByV1 | undefined): () => void;
  waitForRunStateChange(runId: string, signal?: AbortSignal): Promise<void>;
  hasWaitingRunInput?(runId: string, signal: AbortSignal): Promise<boolean>;
  waitForInputTurn(
    runId: string,
    localInputId: string,
    signal?: AbortSignal,
    onAttention?: (waiting: boolean) => Promise<void>,
  ): Promise<ExecutionRunInputTurnWaitResult>;
  rebindWorkflowInputPermissionRequestStore(runId: string, params: Readonly<{
    workflowRunId: string;
    localInputId: string;
    store: ExecutionRunPermissionRequestStore;
    canSend?: () => boolean;
  }>): boolean | Promise<boolean>;
  getPublic(runId: string): ExecutionRunPublicState | null;
  listPublic(): readonly ExecutionRunPublicState[];
  listPublicForRequest(
    request: ExecutionRunListRequest,
    scopeSessionId: string | null,
    requester: RequesterWorkAttributionV1 | undefined,
    /** A protected attached observation lists only the Runs of this Account. Null has no requester proof. */
    protectedObservationAccountId: string | null | undefined,
    scopedWorkProof: DetachedWorkProof | null | undefined,
    requesterAccountId?: string,
    around?: import('./projectExecutionRunAround').ExecutionRunAroundRequest,
  ): (ExecutionRunListResponse & { around?: import('@happier-dev/protocol/sessions/awareness/aroundV1').ExecutionRunAroundProjectionV1 }) | null;
  getDepthByRunId(runId: string): number | null;
  getDepthByCallId(callId: string, scopeSessionId?: string | null): number | null;
  readAppliedRunSelection?(sessionId: string, signal?: AbortSignal): ReturnType<
    import('./runtime/openInputs').ExecutionRunAppliedParentSelectionReader>;
  start(params: ExecutionRunRequestedStartParams, startCaller?: ExecutionRunStartCaller): Promise<ExecutionRunStartResult>;
  send(
    runId: string,
    params: RequestedBy & Readonly<{
      message: string;
      inputActor?: import('@happier-dev/protocol/actions/actionActorV1').ActionActorV1;
      resume?: boolean;
      delivery?: unknown;
      localInputId?: string;
      actionRequestId?: string;
      resultContract?: ExecutionRunResultContractV1;
      structuredInput?: import('@happier-dev/protocol').HappierStructuredInputV1;
      causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
      effectiveCallerPermissionMode?: string;
      senderLimits?: import('./executionRunHostRuntime').ExecutionRunNativeInputContext['senderLimits'];
      signal?: AbortSignal;
      /** State admitted for this call by the request scope reader. */
      admittedRun?: ExecutionRunState;
      /** Host-private exact-input interaction target; never an RPC field. */
      permissionRequestStore?: ExecutionRunPermissionRequestStore;
    }>,
  ): Promise<{ ok: boolean; errorCode?: string; error?: string; details?: ExecutionRunEnsureFailureDetails; failureCause?: ActionFailureCauseV1 }>;
  ensure(
    runId: string,
    params: Readonly<{ actionInvocation?: ExecutionRunState['actionInvocation']; executionAuthorization?: ExecutionRunState['executionAuthorization'];
      resume?: boolean; signal?: AbortSignal; causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
      /** State admitted for this call by the request scope reader. */
      admittedRun?: ExecutionRunState;
      projectLaunchContext?: import('@/agent/runtime/registry/engineRegistryTypes').ExecutionRunProjectLaunchContext; }>,
  ): Promise<{ ok: boolean; actionInvocation?: ExecutionRunState['actionInvocation']; errorCode?: string; error?: string; details?: ExecutionRunEnsureFailureDetails }>;
  ensureOrStart(params: Readonly<{
    runId?: string | null;
    start?: ExecutionRunManagerStartParams;
    resume?: boolean;
    causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  }>): Promise<
    | { ok: true; runId: string; created: false }
    | (ExecutionRunStartResult & { ok: true; created: true })
    | { ok: false; errorCode?: string; error: string; details?: ExecutionRunEnsureFailureDetails }
  >;
  startTurnStream(
    runId: string,
    params: Readonly<{
      message: string;
      displayMessage?: string;
      images?: readonly import('@happier-dev/protocol/execution/runs/streaming').ExecutionRunVoiceTurnImage[];
      speechSegmentTargetChars?: number;
      resume?: boolean;
      userTranscript?: ExecutionRunUserTranscriptDirective;
      causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
    }> & RequestedBy,
  ): Promise<{ ok: true; streamId: string } | { ok: false; errorCode: string; error: string }>;
  readTurnStream(
    runId: string,
    params: Readonly<{ streamId: string; cursor: number; maxEvents?: number; waitForEvents?: boolean; signal?: AbortSignal }>,
  ): Promise<
    | ({ ok: true } & Omit<import('@/agent/voice/agent/voiceAgentTypes').VoiceAgentTurnStreamReadResult, 'terminalEvent'>)
    | { ok: false; errorCode: string; error: string }
  >;
  cancelTurnStream(
    runId: string,
    params: Readonly<{ streamId: string }>,
  ): Promise<{ ok: true } | { ok: false; errorCode: string; error: string }>;
  commitUserTranscript?(
    runId: string,
    params: Readonly<{ text: string; displayText?: string; localId: string }>,
  ): Promise<{ ok: true } | { ok: false; errorCode: string; error: string }>;
  stop(runId: string, admittedRun?: ExecutionRunState, options?: Readonly<{ stoppedByPerson: boolean }>): ReturnType<typeof stopExecutionRun>;
  cancelCurrentTurn(runId: string, params: Readonly<{ occurrenceId: string; turnId: string; stoppedByPerson?: boolean }>): Promise<import('@happier-dev/protocol').ExecutionRunCancelTurnResponse>;
  dispose?(reason?: ExecutionRunHostDisposeReason, endOpenRuns?: true): Promise<void>;
  respondToPermissionRequest(
    runId: string,
    params: Readonly<{
      requestId: string;
      approved: boolean;
      response?: import('@/agent/permissions/BasePermissionHandler').PermissionResult;
      responseTarget?: ExecutionRunParentSessionPermissionResponseTarget | null;
    }>,
  ): Promise<ExecutionRunPermissionResponseBridgeResult>;
  completePermissionRequest(
    runId: string,
    params: ExecutionRunPermissionCompletionInput,
    actor?: import('@happier-dev/protocol/sessions/permissions/v1').SessionPermissionAccountUserDecisionActorV1,
  ): Promise<Readonly<{ ok: true } | { ok: false; errorCode: string; error: string }>>;
  applyAction(
    runId: string,
    params: ExecutionRunActionParams,
    opts: RequestedBy & Readonly<{
      causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
      effectiveCallerPermissionMode?: string;
      readNativeOfferedModel?: ExecutionRunManagerStartParams['readNativeOfferedModel'];
      reviewRoundCapture?: Parameters<import('@/agent/executionRuns/profiles/review/reviewComments').ReviewRunCommentService['prepareNewRound']>[1];
      reviewRoundCustody?: ExecutionRunReviewRoundCustody;
      /** The settings this Action was admitted with. A Run it starts takes them instead of opening the Account's again. */
      accountSettings?: ExecutionRunManagerStartParams['accountSettings'];
      projectLaunchContext?: import('@/agent/runtime/registry/engineRegistryTypes').ExecutionRunProjectLaunchContext;
      agentStartContext?: import('@happier-dev/protocol/account/settings/admitAgentStartV1').AgentStartContextV1;
      resolveAccountSettingsSnapshot?: import('@/settings/accountSettings/activeAccountSettingsSnapshot').AccountSettingsSnapshotResolver;
    }>,
  ): Promise<ExecutionRunActionResult>;
}

/** Ingress can project an admitted record, but cannot read the host's unscoped store. */
export type ExecutionRunRequestBridgeContract<T extends ExecutionRunHostBridgeContract = ExecutionRunHostBridgeContract> = Omit<T,
  'get' | 'getPublic' | 'listPublic' | 'getStructuredMeta' | 'getLatestToolResult' | 'getDepthByRunId' | 'getDepthByCallId'>;
