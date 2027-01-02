import type { ExecutionRunControllerFailureSignal } from './failureSignal';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import type { StreamedTranscriptWriter } from '@/api/session/streamedTranscriptWriter';
import type { VoiceAgentTurnStreamReadResult } from '@/agent/voice/agent/voiceAgentTypes';
import type { ExecutionRunInputTurnV1, ExecutionRunResumeHandle, SessionInputCausalPermissionAuthorityV1, SessionRunPromptReadActionIdV1 } from '@happier-dev/protocol';
import type { DurableProviderInputAcceptanceV1 } from '@happier-dev/agent-session-host/providerInputOutcome';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import type { ExecutionRunPermissionRequestStore } from '@/agent/runtime/bridges/executionRun/executionRunPermissionResponseTarget';
import type { ExecutionRunWorkflowObservationBinding } from '@/agent/runtime/bridges/executionRun/executionRunWorkflowObservation';
import type { ExecutionRunProfileContributionCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import type { ExecutionRunManagerStartParams, ExecutionRunNativeOfferedModelReader, ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';

export type ExecutionRunControllerOccurrenceV1 = Readonly<{
  runId: string;
  sidechainId: string;
  occurrenceId: string;
  runtimeLifetimeSignal: AbortSignal;
  isCurrent: () => boolean;
  readActiveTurnAdmissionWitness: () => AgentInvocationTurnAdmissionWitness | null;
  /** What a Run started by this Run's Agent inherits. */
  readAppliedChildSelection?: () => import('@/agent/runtime/bridges/executionRun/runtime/openInputs').ExecutionRunAppliedParentSelection;
  /** What this Run may not do, and so neither what its Agent starts. */
  readStartLimits?: () => import('@happier-dev/protocol/account/settings/admitAgentStartV1').AgentStartCallerLimitsV1;
}>;

export type PendingVoiceAgentTranscriptTurn = {
  mode: 'legacy_pair' | 'assistant_only';
  user: Readonly<{ text: string; localId: string; meta: Record<string, unknown> }> | null;
  assistant: Readonly<{ text: string; meta: Record<string, unknown> }> | null;
  commitInFlight: Promise<Readonly<{ persisted: boolean; delivered: boolean }>> | null;
};

export type CachedTerminalVoiceAgentTurnRead = Readonly<{
  requestedCursor: number;
  result: VoiceAgentTurnStreamReadResult;
}>;

export type ExecutionRunSendDelivery = NonNullable<import('@happier-dev/protocol').ExecutionRunSendRequest['delivery']>;

export type ExecutionRunLiveIntervention = Readonly<{
  message: string;
  structuredInput?: import('@happier-dev/protocol').HappierStructuredInputV1;
  delivery: ExecutionRunSendDelivery;
  localInputId?: string;
  resultContract?: import('@happier-dev/protocol').ExecutionRunResultContractV1;
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  actionRequestAttributionV1?: import('@happier-dev/protocol/actions/actionRequestAttributionV1').ActionRequestAttributionV1;
  effectiveCallerPermissionMode?: string;
  authorizeProviderEffect?: () => Promise<void>;
  publishInput?: () => Promise<void>;
  resolve: () => void;
  reject: (e: Error) => void;
}>;

/** An input turn with the host's own facts about its answer, which never leave this process. */
export type ExecutionRunHostInputTurn = ExecutionRunInputTurnV1 & Readonly<{
  committedResultLocalId?: string;
  committedPartialResultLocalId?: string;
  /** The answer is stored here, but Home had not acknowledged it when the Run was ended. */
  resultAwaitsHome?: true;
  /** The turn ended and its answer is still being read in the form that was asked for. */
  awaitsResult?: true;
}>;

export type ExecutionRunBackendController = {
  kind: 'backend';
  /** The admitted Workflow's existing private requester, held by this occurrence only. */
  requesterSessionBootstrap?: import('@/daemon/sessionEncryption/requesterSessionCredentials').AdmittedRequesterSessionBootstrap;
  /** The claim's existing private requester, when the enrolled step has no Account sign-in. */
  claimedWorkflowRequester?: NonNullable<ReturnType<typeof import('@/daemon/agentIsolation/verifiedExternalActionRequester').readClaimedWorkflowBootstrap>>;
  /** Share a pending or successful Account preparation for this signed detached start. */
  requesterAccountBootstrap?: Promise<import('@/daemon/sessionEncryption/requesterSessionCredentials').AdmittedRequesterSessionBootstrap | null>;
  /** The canonical resume owner's in-flight preparation, never retained authority. */
  resumeMaterialization?: Readonly<{ isCurrent(): boolean }>;
  /** Same admitted snapshot as this occurrence's executable runtime. */
  profileCatalog?: ExecutionRunProfileContributionCatalog;
  readNativeOfferedModel?: ExecutionRunNativeOfferedModelReader;
  nativeModelRegistry?: ResolvedContributionRegistry;
  /** Stable identity for this exact controller lifetime, including resume replacements. */
  controllerOccurrenceId: string;
  backend: ExecutionRunHostRuntime;
  reviewProgress?: import('@happier-dev/protocol').ExecutionRunPublicState['reviewProgress'];
  recoveryWait?: Readonly<{
    turnId: string;
    visible?: Readonly<{
      display: NonNullable<import('@happier-dev/protocol').ExecutionRunPublicState['usageLimitRecovery']>;
      target?: import('@happier-dev/protocol').ExecutionRunGetResponse['usageLimitRecoveryTarget'];
    }>;
  }>;
  ownedProcessStop?: ReturnType<typeof import('@/processes/terminate/terminateProcessTree').createProcessTreeStopper>;
  backendSupportsResume: boolean;
  /** Runtime-private address used to deliver input and lifecycle controls. */
  runtimeId: string | null;
  buffer: string;
  /** Admitted result contract for the current native turn. */
  turnResultContract?: import('@happier-dev/protocol/execution/runs/resultContract').ExecutionRunProfileResultContract;
  sidechainStreamBuffer: string;
  sidechainStreamKey: string;
  streamWriter: StreamedTranscriptWriter | null;
  cancelled: boolean;
  /** The daemon holds this Run's launch for a person's answer about the Project's setup steps. */
  projectSetupQuestionOpen?: boolean;
  turnCount: number;
  turnEpoch: number;
  turnInFlight: boolean;
  nativeRuntimeActivity?: 'active';
  /** A child borrowing this retained conversation holds this controller's turn until settlement. */
  delegatedTurn?: Readonly<{ admission: Promise<string | null>; settled: Promise<void> }>;
  /** Native evidence for the current and most recently settled input turn, never a history ledger. */
  currentInputTurn?: ExecutionRunHostInputTurn;
  /** A detached provider's report can overlap input admission. It owns its own answer until published. */
  detachedReport?: Readonly<{
    turn: ExecutionRunHostInputTurn;
    output: ReturnType<typeof import('@/agent/runtime/bridges/executionRun/messages/assistantTurnOutput').createAssistantTurnOutput>;
    publication: Promise<void>;
    published: () => void;
  }>;
  /** The live standalone Run's store. Its turn binding owns response dispatch. */
  standalonePermissionRequestStore?: ExecutionRunPermissionRequestStore;
  /** Host-private exact input binding, retained through initial provisioning before a turn exists. */
  currentInputPermissionRequestStore?: Readonly<{
    localInputId: string;
    turnId?: string;
    store: ExecutionRunPermissionRequestStore;
    releaseResponseTarget: () => void;
  }>;
  /** Host-private Workflow persistence route for exactly `currentInputTurn`. */
  workflowObservation?: ExecutionRunWorkflowObservationBinding;
  /** Admitted Workflow Action leaf identity retained only by this live controller. */
  workflowRunId?: string;
  /** Same live admission lifetime as workflowRunId; not a retained authority grant. */
  workflowScope?: ExecutionRunManagerStartParams['workflowScope'];
  /** The first provider-emitted resume identity won over any provisional runtime address. */
  providerResumeIdentityObserved?: boolean;
  lastInputTurn?: ExecutionRunHostInputTurn;
  /** Stable exact-result observation occurrence for this controller lifetime. */
  inputTurnOccurrenceId?: string;
  /**
   * Stable identity and lifetime witness for this exact controller occurrence.
   * Currentness is still decided by the host controller map; this field only
   * projects the occurrence owned by that canonical entry.
   */
  executionRunOccurrence?: ExecutionRunControllerOccurrenceV1;
  /** Descriptive read capabilities from this occurrence's exact admitted tool profile. */
  supportedSessionReadActions?: readonly SessionRunPromptReadActionIdV1[];
  turnCancelReason: 'steer' | 'cancel' | 'stop' | 'timeout' | 'outcome_unknown' | null;
  turnCancelEpoch: number | null;
  /** This exact person's Stop holds terminal reports until the next accepted person input. */
  personStopTurnId?: string | null;
  admittedLiveInterventions: ExecutionRunLiveIntervention[];
  /** One live intervention adopted by the bounded loop and awaiting provider admission. */
  activeLiveIntervention?: ExecutionRunLiveIntervention;
  admittedLiveInterventionsSignal: { promise: Promise<void>; resolve: () => void } | null;
  /** Follow-up preparation for this bounded profile and its live Session input attachment. */
  boundedInput?: {
    prepareNextTurn: import('@/agent/runtime/bridges/executionRun/executionRunTypes').PrepareBoundedExecutionRunInput;
    keepFinishedAnswer(): void;
    attachment?: import('@/agent/runtime/bridges/executionRun/executionRunTypes').RetainedRunSessionInputAttachment;
  };
  lastMarkerWriteAtMs: number;
  /**
   * Lifecycle-bound release for this exact controller occurrence's Session-input
   * attachment (target pending consumer plus occurrence witness registration).
   * Retirement runs with the controller so a superseded or resumed occurrence can
   * never keep claiming, settling, or supplying turn authority.
   */
  releaseSessionInputAttachment?: () => Promise<void>;
  failureSignal?: ExecutionRunControllerFailureSignal;
  pendingHostBarrier?: Promise<void>;
  hasUnsettledSessionInput?: () => boolean;
  wakePendingSessionInput?: () => void;
  settleToolTranscript?: (reason: 'cancelled' | 'failed') => void;
  /** Child job completion is part of bounded settlement. Stop still drains only publication. */
  heldChildJobs?: import('./heldChildJobs').ExecutionRunHeldChildJobs;
  /** The Agent is still taking this direct turn's input; a later message waits for its answer. */
  directTurnAdmission?: Readonly<{ epoch: number; settled: Promise<void> }>;
  /** The existing completion of an admitted direct turn, joined by replacement delivery. */
  directTurnCompletion?: Readonly<{ epoch: number; settled: Promise<void> }>;
  /** Exact retained completion queued by the runtime listener, private to this controller. */
  hostCompletionPublication?: Readonly<{ turnId: string; publication: Promise<void> }>;
  /** Host publication on the current barrier has not settled yet. */
  hostWorkPending?: boolean;
  /** A profile-authored continuation is preparing or awaiting native acceptance. */
  pendingHostInput?: string;
  /** The Run's instructions as the host queued them for this controller. */
  initialHostInput?: string;
  /**
   * Readiness of this admitted long-lived occurrence. Detached sends arriving
   * before a runtime exists wait here so they cannot overtake the initial
   * instruction; Session-owned input remains ordered by canonical Pending.
   */
  provisioningPromise?: Promise<void>;
  /**
   * Durable admission of this occurrence's retained initial Pending input.
   * A direct execution.run.send must not overtake that Session-owned input.
   */
  initialPendingInputAdmission?: Promise<DurableProviderInputAcceptanceV1>;
  /** Initial work admitted by Start still awaits its Pending/native acceptance. */
  initialInputPending?: boolean;
  /** Provider output waits for the existing Pending owner's exact user anchor. */
  pendingInputAcceptance?: Promise<DurableProviderInputAcceptanceV1>;
  /**
   * The answer a one-shot Run ends with, while Home is still asked whether another message waits. The Run's
   * retained record carries `state` meanwhile. Settles once the Run has ended or goes on with another turn.
   */
  finishedAnswer?: Readonly<{
    state: Pick<ExecutionRunState, 'summary' | 'latestToolResult' | 'structuredMeta' | 'finishedAtMs' | 'error'>;
    settled: PromiseWithResolvers<void>;
  }>;
  /** Aborted when Stop or the daemon's end waits only until a finished answer is stored here. */
  homeDeliveryWait?: AbortController;
  stopReportPublication?: () => void;
  terminalMarkerWritePromise?: Promise<void>;
  settlementPromise?: Promise<void>;
  terminalPromise: Promise<void>;
  resolveTerminal: () => void;
};

export type ExecutionRunVoiceAgentController = {
  kind: 'voice_agent';
  /** Shares physical custody across this detached occurrence's chat, commit and replacement runtimes. */
  nativeProcessOwner?: ReturnType<typeof import('@/plugins/runtime/invocation/services/exec').createNativeProcessCustodyForHost>;
  ownedProcessStop?: ExecutionRunBackendController['ownedProcessStop'];
  /** The same resume preparation owner as backend Runs. */
  resumeMaterialization?: Readonly<{ isCurrent(): boolean }>;
  profileCatalog?: ExecutionRunProfileContributionCatalog;
  readNativeOfferedModel?: ExecutionRunNativeOfferedModelReader;
  nativeModelRegistry?: ResolvedContributionRegistry;
  controllerOccurrenceId: string;
  /** Same controller-owned occurrence proof used by backend Runs. */
  executionRunOccurrence?: ExecutionRunControllerOccurrenceV1;
  releaseSessionInputAttachment?: () => Promise<void>;
  voiceAgentId: string;
  cancelled: boolean;
  lastMarkerWriteAtMs: number;
  stopReportPublication?: () => void;
  terminalMarkerWritePromise?: Promise<void>;
  settlementPromise?: Promise<void>;
  terminalPromise: Promise<void>;
  resolveTerminal: () => void;
  transcript: Readonly<{ persistenceMode: 'ephemeral' | 'persistent'; epoch: number }>;
  externalStreamIdByInternal: Map<string, string>;
  internalStreamIdByExternal: Map<string, string>;
  pendingTranscriptTurnByExternalStreamId: Map<string, PendingVoiceAgentTranscriptTurn>;
  terminalReadByExternalStreamId: Map<string, CachedTerminalVoiceAgentTurnRead>;
  readInFlightByExternalStreamId: Map<string, Promise<VoiceAgentTurnStreamReadResult>>;
};

export type ExecutionRunController = ExecutionRunBackendController | ExecutionRunVoiceAgentController;

export function readBackendRuntimeId(ctrl: ExecutionRunController | null): string | null {
  if (!ctrl) return null;
  return ctrl.kind === 'backend' ? ctrl.runtimeId : null;
}

export function readBackendResumableRuntimeId(
  ctrl: ExecutionRunController | null,
  resumeHandle?: ExecutionRunResumeHandle | null,
): string | null {
  if (!ctrl || ctrl.kind !== 'backend' || ctrl.backendSupportsResume !== true) return null;
  // Native checkpoint observations belong to the retained Run. Its live control
  // address can be a host Run id and must never replace that vendor identity.
  if (resumeHandle?.kind === 'provider_session.v1') return resumeHandle.providerSessionId;
  return ctrl.backend.readProviderSessionId?.() ?? null;
}
