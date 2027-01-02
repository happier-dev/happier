import type {
    RuntimeSteerCandidate,
    RuntimeTurnOperations,
    RuntimeTurnPromptMeta,
} from './runtimeTurnOperations.js';
import type { AgentSessionModelsSource, AgentSessionModesSource, AgentSessionRealtimeConversation, AgentSessionRuntimeAuthControl } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
    HostProviderInputOutcomeEvidence,
} from './providerInputOutcome.js';
import type { AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionRollbackRpcParams, SessionRollbackRpcResult, SessionWorkStateItemV1 } from '@happier-dev/protocol';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionSchemaV1';
import type { ManagedSessionHookRequestV1, ManagedSessionHookResultV1 } from '@happier-dev/protocol/sessions/external/hookManagementV1';
import type { SessionCloudTranscriptObservationResultV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import type { SessionUsageLimitRecoveryResumePromptModeV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import type { NativeRealtimeInputAdmissionV1, RuntimeTurnAdmissionInput } from './runtimeTurnAdmissionWitness.js';

export type PluginRuntimePromptAcceptedHandler = (info: Readonly<{
    localIds?: readonly string[];
    userMessageSeq: number | null;
    userMessageSeqs?: readonly number[];
    deliveryBlockedReason?: string;
}>) => void;

export type PluginRuntimePromptDeliveryOutcome = HostProviderInputOutcomeEvidence;

export type PluginRuntimeClearTerminalComposer = (
    request: Readonly<{ sessionId: string; expectedStateAtMs?: number }>,
) => Promise<unknown> | unknown;

export type PluginRuntimeInterruptPendingInputAndRun = NonNullable<
    (request: Readonly<{ sessionId: string; localId: string; expectedStateAtMs?: number }>) => Promise<unknown> | unknown
>;

export type PluginRuntimeInFlightConfigApplyOutcome = Readonly<
    | { status: 'applied' }
    | { status: 'scheduled_in_turn' }
    | { status: 'unsupported'; reason?: string | undefined }
    | { status: 'failed'; reason?: string | undefined }
>;

export type PluginRuntimeApplyConfigDeltaInFlight = (
    delta: Readonly<{ permissionMode: string }>,
) => Promise<PluginRuntimeInFlightConfigApplyOutcome>;

/**
 * Whose limits apply to a turn the Agent starts by itself, given the person who started the work behind it.
 * Without a `person` it is the Session's own Account. `null` can't be told, and such a turn gets nobody's rights.
 */
export type SelfStartedTurnLimit = (startedBy: ActionRequestAttributionV1 | undefined, goalSetterAccountId?: string) =>
    Readonly<{ person: ActionRequestAttributionV1 | undefined }> | null;

/** Whose a turn is that no message started, and what it may start. Without a `person` it is the Session's own Account. */
type TurnWithoutMessage = Readonly<{
    person?: ActionRequestAttributionV1;
}> & Pick<RuntimeTurnAdmissionInput, 'agentStartCaller' | 'causalPermissionAuthority' | 'callerPermissionMode'>;
/** Somebody typed it in the Agent's own terminal. */
export type TurnTypedInTerminal = (turnId: string) => TurnWithoutMessage;
/** The Agent began it without a cause the host knows. `null` can't be told, and such a turn gets nobody's rights. */
export type TurnWithoutCause = (
    turnId: string,
    event: Extract<AgentSessionRuntimeEvent, { kind: 'turn-start' }>,
) => TurnWithoutMessage | null | Promise<TurnWithoutMessage | null>;
/**
 * Whether only the Session's own Account can be behind work that names no starter. The signal aborts once somebody
 * else's work arrives; `null` means that such work was there or that it can't be known.
 */
export type OnlyOwnerWorked = () => AbortSignal | null | Promise<AbortSignal | null>;
/** A signal shows the question to the owner, who must answer it. `null` leaves it to the turn's own admission. */
export type UnattributedApproval = AbortSignal | 'refuse' | null;

type CommittedSessionGoalEditV1 =
    import('@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge').CommittedSessionGoalEditV1;

export type NativeSessionGoalEdit = Readonly<{
    edit: import('@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc').AdmittedSessionGoalEditV1;
    onCommitted: (result: CommittedSessionGoalEditV1) => void;
    readCommitted: () => CommittedSessionGoalEditV1 | undefined;
}>;

export type NativeSessionGoalOptions = Readonly<{
    status?: string;
    tokenBudget?: number | null;
    setter?: Readonly<{ accountId: string; objective?: string }>;
    /** The control is accepted and applies when the running turn ends. The Agent may be calling from inside that turn. */
    onWaitsForTurn?: () => void;
    /** Return a typed refusal at the write boundary after any incumbent turn settles. */
    checkCurrentGoal?: () => string | undefined;
    /** Origin of a guarded Goal request from an Agent turn. */
    callingTurn?: Readonly<{ sessionId: string; turnId: string }>;
    goalEdit?: NativeSessionGoalEdit;
    /** Finish saved this Goal. End its native counterpart while the Agent still has that Goal. */
    keepsFinishedGoal?: Readonly<Pick<SessionWorkStateItemV1, 'id' | 'title' | 'createdAt' | 'vendorRef'>>;
}>;

export type NativeSessionConfigOptionsSnapshot = Pick<
    Extract<AgentSessionRuntimeEvent, { kind: 'config-options' }>, 'configOptions' | 'modelConfigOptionId'
>;

export type NativeSessionOperations = RuntimeTurnOperations & Readonly<{
    runtimeAuth?: AgentSessionRuntimeAuthControl;
    /** The admitted native facet, withdrawn when this Session incarnation retires. */
    readAgentSessionRealtimeConversation?: () => AgentSessionRealtimeConversation | null;
    /** Host-only person Start admission; never an Agent SDK capability. */
    admitAgentSessionRealtimeInput?: (input: Readonly<{
        conversation: AgentSessionRealtimeConversation;
        admission: NativeRealtimeInputAdmissionV1;
        agentStartCaller: import('@happier-dev/protocol').AgentStartSessionCallerV1;
        signal: AbortSignal;
    }>) => Readonly<{ signal: AbortSignal; dispose(): void }> | null;
    /** null proves native custody; undefined means the applied identity is unavailable. */
    readAppliedTeamCredentialModel?: () => import('@happier-dev/protocol').TeamCredentialProviderModelSelectionV1 | null | undefined;
    /** Called once after this runtime opened, never used to infer subsequent auth state. */
    openedWithoutConnectedServices?: () => boolean;
    models?: AgentSessionModelsSource;
    modes?: AgentSessionModesSource;
    readConfigOptions?: () => NativeSessionConfigOptionsSnapshot | null;
    supportsInFlightSteer?: () => boolean;
    isTurnInFlight?: () => boolean;
    readActiveTurnId: () => string | null;
    /** Call onRequest after matching the target. A false result skips a duplicate request. */
    cancelTurnById: (
        turnId: string,
        onRequest?: () => boolean,
        options?: Readonly<{ preserveWaitingWork?: boolean }>,
    ) => Promise<false | 'requested' | 'cancelled_before_start'>;
    /** Declared new-turn delivery and canonical live/idle admission state. */
    canStartNewTurn?: () => boolean;
    /** Whether the running turn takes steering now; with a message, whether it takes that one. */
    canSteerPrompt?: (message?: RuntimeSteerCandidate) => boolean;
    canInterruptForPendingInput?: () => boolean;
    notifyPromptQueuedDuringTurn?: () => void;
    steerPrompt?: (message: string, options?: RuntimeTurnPromptMeta) => Promise<void>;
    /** The mode the running turn works in, which may differ from the Session's present one; null when unknown. */
    readRunningPermissionMode?: () => AgentPermissionIntentV1 | null;
    applyConfigDeltaInFlight?: PluginRuntimeApplyConfigDeltaInFlight;
    setOnPromptDeliveryOutcome: (
        handler: ((outcome: PluginRuntimePromptDeliveryOutcome) => void) | null,
    ) => void;
    setSelfStartedTurnLimit?: (limit: SelfStartedTurnLimit | null, typedInTerminal?: TurnTypedInTerminal, withoutCause?: TurnWithoutCause,
        onlyOwnerWorked?: OnlyOwnerWorked) => void;
    setOnPromptTerminallyRejectedBeforeProvider?: (handler: PluginRuntimePromptAcceptedHandler | null) => void;
    clearTerminalComposer?: PluginRuntimeClearTerminalComposer;
    interruptPendingInputAndRun?: PluginRuntimeInterruptPendingInputAndRun;
    rollbackConversation?: (request: SessionRollbackRpcParams) => Promise<SessionRollbackRpcResult>;
    controlNativeSubagent?: AgentSessionRuntime['controlNativeSubagent'];
    manageSessionHooks?: (request: ManagedSessionHookRequestV1, options?: Readonly<{ signal?: AbortSignal }>) => Promise<ManagedSessionHookResultV1>;
    observeCloudTranscript?: (signal?: AbortSignal) => Promise<SessionCloudTranscriptObservationResultV1>;
    /** Go on with a Turn whose sending process ended. Present only when the host reads this vendor by itself. */
    takeUpCloudTurn?: AgentSessionRuntime['takeUpCloudTurn'];
    refreshGoal?: () => unknown;
    refreshSkills?: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionRuntime['refreshSkills'];
    setGoal?: (objective: string | undefined, options?: NativeSessionGoalOptions) => unknown;
    clearGoal?: (options?: Pick<NativeSessionGoalOptions, 'onWaitsForTurn' | 'keepsFinishedGoal'>) => unknown;
    listVendorPlugins?: (options?: Readonly<{ cwd?: string }>) => Promise<unknown>;
    listSkills?: (options?: Readonly<{ cwd?: string }>) => Promise<unknown>;
    checkUsageLimitRecoveryNow?: (request: Readonly<{ sessionId: string; agentId?: string; resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1 }>) => Promise<unknown> | unknown;
    consumeUsageLimitResetCredit?: (request: Readonly<{ sessionId: string; agentId?: string; issueFingerprint?: string; resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1 }>) => Promise<unknown> | unknown;
}>;
