import type { AgentMessage } from '@/agent/core/AgentMessage';
import type {
    ActionExecuteResult,
    ExecutionRunError,
    ExecutionRunInteractionV1,
    ExecutionRunResultContractV1,
    SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol';
import type { AgentSessionInput, AgentSessionSendResult, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { CallerInputConstraintsV1 } from '@happier-dev/protocol/auth/callerInputConstraintsV1';
import type { RuntimeTurnPromptMeta } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import type { SessionProviderInputOutcome } from '@happier-dev/agent-session-host/providerInputOutcome';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import type { ToolNormalizationSourceV3 } from '@happier-dev/protocol/tools/v2/meta';
import type { NativePermissionChoicesV1 } from '@happier-dev/protocol/sessions/permissions/nativeChoicesV1';
import type { ExecutionRunVoiceTurnImage } from '@happier-dev/protocol/execution/runs/streaming';

/** The incumbent host admission context; routing never crosses the Agent SDK input boundary. */
export type ExecutionRunInputContext = Omit<RuntimeTurnPromptMeta, 'structuredInput'>;

export type ExecutionRunNativeInputContext = ExecutionRunInputContext & Readonly<{
    /** Turn-local pictures, projected onto the retained Agent's normal attachment input. */
    voiceTurnImages?: readonly ExecutionRunVoiceTurnImage[];
    resultContract?: ExecutionRunResultContractV1;
    /** A new review round using a retained native reviewer brings its own admitted reader. */
    readReviewProjectInstructions?: (signal: AbortSignal) => Promise<readonly string[]>;
    /** Current input's private caller mode; never part of an Agent SDK send. */
    effectiveCallerPermissionMode?: string;
    /** What Home's receipt lets the sender choose. It bounds what the Run's report may do in the Session, not this turn. */
    senderLimits?: Pick<CallerInputConstraintsV1, 'permissionModes'>;
    /** A terminal managed job wakes the bounded Run through its native checkpoint. */
    managedChildJobWake?: true;
}>;

export type ExecutionRunHostInputResult = AgentSessionSendResult & Readonly<{
    /** Host input preparation refused before reaching the Agent. */
    inputResolutionFailed?: true;
}>;

export type ExecutionRunHostRuntimeMessageHandler = (message: AgentMessage) => void;

/** Host-only recovery progress and scope-neutral detached evidence extend the SDK events. */
type DetachedQuietEvidenceEvent<Event = AgentSessionRuntimeEvent> = Event extends AgentSessionRuntimeEvent
    ? Event['kind'] extends 'tool-call' | 'tool-result' | 'file-edit' | 'message-delta' | 'transcript-message-committed'
        ? Omit<Event, 'sessionId' | 'sequence'>
        : never
    : never;

export type ExecutionRunHostRuntimeEvent = AgentSessionRuntimeEvent | DetachedQuietEvidenceEvent
    | Readonly<{
        kind: 'recovery-waiting';
        turnId: string;
        recovery: SessionUsageLimitRecoveryV1;
        reason: NonNullable<import('@happier-dev/protocol').ExecutionRunPublicState['usageLimitRecovery']>['reason'];
        interruptedInput: import('./executionRunTypes').InterruptedExecutionRunInput;
        providerSessionId: string | null;
    }>
    | Readonly<{ kind: 'recovery-released'; turnId: string; checkpoint(write: Promise<void>): void }>
    | Readonly<{ kind: 'recovery-wait-ended'; turnId: string }>
    | Omit<Extract<AgentSessionRuntimeEvent, { kind: 'turn-start' }>, 'sessionId' | 'sequence'>
    | (Omit<Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' }>, 'sessionId' | 'sequence'> & DetachedReportCleanup)
    | (Omit<Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>, 'sessionId' | 'sequence'> & DetachedReportCleanup)
    | (Omit<Extract<AgentSessionRuntimeEvent, { kind: 'turn-cancelled' }>, 'sessionId' | 'sequence'> & DetachedReportCleanup)
    | (Omit<Extract<AgentSessionRuntimeEvent, { kind: 'input-accepted' }>, 'sessionId' | 'sequence'> & Readonly<{
        /** This provider input belongs to the host prompt and has no Session sender. */
        hostPromptInputId?: string;
    }>)
    | Omit<Extract<AgentSessionRuntimeEvent, { kind: 'input-rejected' }>, 'sessionId' | 'sequence'>
    | Omit<Extract<AgentSessionRuntimeEvent, { kind: 'input-custody-unknown' }>, 'sessionId' | 'sequence'>
    | Omit<Extract<AgentSessionRuntimeEvent, { kind: 'config-options' }>, 'sessionId' | 'sequence'>
    | Omit<Extract<AgentSessionRuntimeEvent, { kind: 'runtime-activity-snapshot' }>, 'sessionId' | 'sequence'>
    | Omit<Extract<AgentSessionRuntimeEvent, { kind: 'runtime-ended' }>, 'sessionId' | 'sequence'>;

/** Settlement of report-owned permission requests before publishing its result. */
type DetachedReportCleanup = Readonly<{ reportCleanup?: Promise<void> }>;

export type ExecutionRunRuntimeProvisionOptions = Readonly<{
    initialPrompt?: string;
    resumeRuntimeId?: string;
    captureReplay?: boolean;
    /** The initial input was refused before dispatch because its pool moved. */
    refreshConnectedServices?: true;
}>;

export type ExecutionRunRuntimeProvisionResult = Readonly<{
    runtimeId: string;
}>;

export type ExecutionRunTurnLivenessProbeResult = Readonly<{
    active: boolean;
    reason?: string;
    lastActivityAtMs?: number | null;
    diagnostics?: Readonly<Record<string, unknown>>;
}>;

export type ExecutionRunPermissionCapability = 'responds' | 'inline' | 'static';

export type RuntimePermissionResponseOutcome = Readonly<{ delivered: true; result?: import('@/agent/permissions/BasePermissionHandler').PermissionResult }>
    | Readonly<{
        delivered: false;
        reason: 'no_active_session' | 'unknown_request';
    }>;

export function toRuntimePermissionResponseOutcome(
    result: Awaited<ReturnType<import('@/agent/executionRuns/policy/executionRunPermissionDecision').ExecutionRunPermissionResponder>>,
): RuntimePermissionResponseOutcome {
    return result ? { delivered: true, ...(typeof result === 'object' ? { result } : {}) }
        : { delivered: false, reason: 'unknown_request' };
}

export type ExecutionRunHostRuntime = Readonly<{
    /** Available after Provider admission, without starting an Agent. */
    streamDirectVoiceTurn?: import('@/agent/voice/agent/directVoiceTurn').DirectVoiceTurn;
    /** Picture destination declared by the opened retained Voice Agent Session. */
    voiceImageDestination?: string;
    /** Host-bound Session Action transport; the provider call id is the Action request identity. */
    executeAction?: (actionId: string, input: unknown, actionRequestId: string) => Promise<ActionExecuteResult>;
    /** Actual opened Agent transport, reported by the admitted host composition. */
    toolNormalizationSource?: ToolNormalizationSourceV3;
    /** Host projection from the current permission store, never plugin-authored state. */
    readPendingPermissionRequests?: () => readonly Readonly<{ requestId: string; createdAt?: number; question?: true; holdsBoundedRun?: true; nativeChoices?: NativePermissionChoicesV1 | null }>[];
    permissionCapability?: ExecutionRunPermissionCapability;
    /**
     * Present only when this exact runtime is the retained Agent Session adapter.
     * Capabilities come from the selected generation's declaration and any
     * restrictions reported by the opened runtime.
     */
    interaction?: ExecutionRunInteractionV1;
    /** A requested reopen may report the owner's typed refusal instead of a capability bit. */
    readResumeSupport: (opts?: Readonly<{ captureReplay?: boolean; required?: true }>) => Promise<boolean>;
    /** Prepare this Run's exact host input prefix before profile sizing, without sending input. */
    prepareInputBudget?: () => Promise<number | undefined>;
    /** Published window of this runtime's prepared Provider/Team model; no default. */
    readModelContextWindowTokens?: () => number | undefined;
    /** Authoritative provider thread identity; never the host dispatch runtime id. */
    readProviderSessionId?: () => string | null;
    /** A vendor transcript created for this Run, independent of the ability to resume it. */
    readOwnedVendorSessionId?: () => string | null;
    /** Retained Session owner joins cancellation before proving another turn is admissible. */
    canContinueAfterCancellation?: (timeoutMs?: number | null) => Promise<boolean>;
    provisionRuntime: (opts?: ExecutionRunRuntimeProvisionOptions) => Promise<ExecutionRunRuntimeProvisionResult>;
    deliverInput: (
        runtimeId: string,
        input: AgentSessionInput,
        context?: ExecutionRunNativeInputContext,
    ) => Promise<ExecutionRunHostInputResult>;
    steerInput?: (
        runtimeId: string,
        input: AgentSessionInput,
        context?: ExecutionRunNativeInputContext,
    ) => Promise<ExecutionRunHostInputResult>;
    getRuntimeLifetimeSignal: () => AbortSignal;
    /** Exact native custody evidence, independent of the send command's admission acknowledgement. */
    subscribeProviderInputOutcomes?: (handler: (outcome: SessionProviderInputOutcome) => void) => () => void;
    /** Validated native turn evidence; generic Run status is not exact completion proof. */
    subscribeRuntimeEvents?: (handler: (event: ExecutionRunHostRuntimeEvent) => void) => () => void;
    readActiveTurnAdmissionWitness?: () => AgentInvocationTurnAdmissionWitness | null;
    /** Exact turn cancellation. A false result from onRequest skips a duplicate request. */
    cancelActiveTurn?: (runtimeId: string, turnId: string, onRequest?: () => boolean) => Promise<boolean>;
    cancel: (runtimeId: string) => Promise<void>;
    /** Closes native launch admission and verifies exit of this Run's owned processes. */
    stopOwnedProcesses?: () => Promise<void>;
    /** A borrowed runtime settles its exact turn or retires the lender reopened for it. */
    stopBorrowedTurn?: (inputMayBeActive: boolean) => Promise<void>;
    subscribeMessages: (handler: ExecutionRunHostRuntimeMessageHandler) => () => void;
    respondToPermission?: (requestId: string, approved: boolean, response?: import('@/agent/permissions/BasePermissionHandler').PermissionResult) => Promise<RuntimePermissionResponseOutcome>;
    /** Rejects and durably settles only permission waits owned by this Run occurrence. */
    abortPendingPermissionRequests?: (reason: string) => Promise<void>;
    waitForTurnCompletion?: (timeoutMs?: number | null) => Promise<ExecutionRunError | void>;
    probeTurnLiveness?: (runtimeId: string) => Promise<ExecutionRunTurnLivenessProbeResult>;
    dispose: () => Promise<void>;
}>;

export function isExecutionRunHostRuntime(runtime: unknown): runtime is ExecutionRunHostRuntime {
    return typeof (runtime as ExecutionRunHostRuntime | null | undefined)?.readResumeSupport === 'function'
        && typeof (runtime as ExecutionRunHostRuntime | null | undefined)?.provisionRuntime === 'function'
        && typeof (runtime as ExecutionRunHostRuntime | null | undefined)?.deliverInput === 'function'
        && typeof (runtime as ExecutionRunHostRuntime | null | undefined)?.getRuntimeLifetimeSignal === 'function'
        && typeof (runtime as ExecutionRunHostRuntime | null | undefined)?.cancel === 'function'
        && typeof (runtime as ExecutionRunHostRuntime | null | undefined)?.subscribeMessages === 'function'
        && typeof (runtime as ExecutionRunHostRuntime | null | undefined)?.dispose === 'function';
}

export function requireExecutionRunHostRuntime(
    runtime: unknown,
    errorMessage = 'Execution-run runtime must implement ExecutionRunHostRuntime',
): ExecutionRunHostRuntime {
    if (isExecutionRunHostRuntime(runtime)) {
        return runtime;
    }
    throw new Error(errorMessage);
}
