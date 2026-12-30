import { createHash } from 'node:crypto';
import { INPUT_STOPPED_BEFORE_READ, INPUT_STOPPED_DELIVERY_UNCERTAIN, isPendingTerminalTeamRefusal, PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import {
    normalizePendingRequestedActionV1,
    resolvePendingPriorityInvocation,
    type PendingForegroundState,
    type PendingRequestedActionV1,
} from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { doesUsageLimitWaitHoldMessagesV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import type { PendingProviderAction } from '@happier-dev/protocol/sessions/pending/pendingProviderAction';
import { isComposerAttachmentResolutionIssue, isPersonMustActStartRefusal, SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { PendingDeliveryFailureV1Schema } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { isPreDispatchInputRejectionCodeV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { isDirectAutonomousExchangeRootReceipt } from '@/app/session/messages/readAutonomousExchangeSourceRoot';
import { readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';

export type PendingClaimForegroundState = PendingForegroundState;
export type PendingClaimDeliveryTiming = 'after_foreground_ready' | 'after_runtime_idle';
export type { PendingProviderAction } from '@happier-dev/protocol/sessions/pending/pendingProviderAction';

/** A definitive pre-claim Run refusal stays visible without fencing fresh input after recovery. */
export function isUnclaimedUnavailableExecutionRunInput(targetExecutionRunId: string | null, row: Readonly<{
    deliveryState: string | null;
    deliveryBlockedReason: string | null;
    providerAction: string | null;
}>): boolean {
    return targetExecutionRunId !== null
        && row.deliveryState === 'blocked'
        && row.deliveryBlockedReason === 'session_input_target_unavailable'
        && row.providerAction === null;
}

/**
 * Refused before the Agent took it: the mode, the Agent's setup or its Account didn't allow this message.
 * Under "Not sent" the refusal stands in the reason, or in the cause of the failed start.
 */
export function isRefusedPendingInput(row: Readonly<{
    status: string; deliveryState: string | null; deliveryBlockedReason: string | null;
    discardedReason: string | null; deliveryFailure: unknown;
}>): boolean {
    if (row.status === 'discarded') {
        if (row.discardedReason !== 'resume_failed') return isPreDispatchInputRejectionCodeV1(row.discardedReason);
        const cause = PendingDeliveryFailureV1Schema.safeParse(row.deliveryFailure).data?.errorDetail;
        return cause?.kind === 'launch_error' && isPersonMustActStartRefusal(cause.code);
    }
    if (row.deliveryState !== 'blocked') return false;
    if (row.deliveryBlockedReason === 'provider_unavailable_before_acceptance') {
        return SessionRuntimeIssueV1Schema.safeParse(row.deliveryFailure).data?.failureCause?.code === 'provider_model_not_found';
    }
    return row.deliveryBlockedReason === 'provider_rejected_before_acceptance' || row.deliveryBlockedReason === 'runtime_config_blocked';
}

export function derivePendingSendAsNewLocalId(sessionId: string, localId: string): string {
    const digest = createHash("sha256")
        .update(`happier.pending.send-as-new.v1\0${sessionId}\0${localId}`, "utf8")
        .digest("hex");
    return `send-as-new-${digest}`;
}

/** Stored beside the requested action: a person sent this refused message again, so it goes with the Session's current permission mode. */
export function wasRefusedInputSentAgain(storedRequestedAction: unknown): boolean {
    return typeof storedRequestedAction === 'object' && storedRequestedAction !== null
        && 'sentAgainAfterRefusal' in storedRequestedAction && storedRequestedAction.sentAgainAfterRefusal === true;
}

/** The host refused this input for a Run before its Agent saw it: the refusal is final and stays visible. */
function isRunInputRefusedBeforeDispatch(row: Readonly<{
    deliveryState: string | null; deliveryBlockedReason: string | null; deliveryFailure: unknown;
}>): boolean {
    const failure = row.deliveryFailure;
    return row.deliveryState === 'blocked' && row.deliveryBlockedReason === 'provider_rejected_before_acceptance'
        && typeof failure === 'object' && failure !== null && 'code' in failure && isPreDispatchInputRejectionCodeV1(failure.code);
}

/**
 * Stopped inputs, definitive attachment refusals and blocked background inputs stay visible without fencing later input.
 * Other blocked messages hold the queue until the person resends or dismisses them.
 * A check-in hold has its own release in `selectFifoCandidate`.
 */
export function isUnavailablePendingProviderPredecessor(targetExecutionRunId: string | null, row: Readonly<{
    deliveryState: string | null;
    deliveryBlockedReason: string | null;
    providerAction: string | null;
    inputAdmissionReceipt: unknown;
    autonomousExchangeCause: string | null;
    deliveryFailure: unknown;
}>): boolean {
    if (row.deliveryState !== 'blocked') return false;
    const failure = row.deliveryFailure;
    if (typeof failure === 'object' && failure !== null && 'code' in failure
        && ((row.deliveryBlockedReason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE && failure.code === INPUT_STOPPED_BEFORE_READ)
            || (row.deliveryBlockedReason === 'delivery_outcome_uncertain' && failure.code === INPUT_STOPPED_DELIVERY_UNCERTAIN))) return true;
    if (targetExecutionRunId !== null) return isUnclaimedUnavailableExecutionRunInput(targetExecutionRunId, row)
        || isRunInputRefusedBeforeDispatch(row);
    if (row.deliveryBlockedReason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE
        && typeof failure === 'object' && failure !== null && 'source' in failure && failure.source === 'dependency_failure') {
        const issue = SessionRuntimeIssueV1Schema.safeParse(failure).data;
        if (issue?.failureCause?.retryable === false && isComposerAttachmentResolutionIssue(issue)) return true;
    }
    if (row.deliveryBlockedReason === 'author_must_resend') return true;
    if (row.deliveryBlockedReason === 'autonomous_check_in') return false;
    return row.autonomousExchangeCause !== null
        || readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.followDeliveryV1 !== undefined;
}

type PendingInvocationCandidate = Readonly<{
    localId: string;
    createdAt?: Date;
    position: number;
    requestedAction: PendingRequestedActionV1 | unknown;
    messageRole?: string | null;
    inputAdmissionReceipt?: unknown;
    deliveryState?: string | null;
    deliveryBlockedReason?: string | null;
    providerAction?: string | null;
}>;

export type PendingProviderInvocationSelection =
    | Readonly<{ localId: string; providerAction: PendingProviderAction }>
    | Readonly<{
        deferredReason:
            | 'no_pending'
            | 'waiting_for_foreground_turn'
            | 'waiting_for_runtime_activity'
            | 'runtime_activity_unknown'
            | 'waiting_for_quota_reset'
            | 'waiting_for_predecessor';
      }>;

function compareRows(left: PendingInvocationCandidate, right: PendingInvocationCandidate): number {
    return left.position - right.position || left.localId.localeCompare(right.localId);
}

function isAutonomousCheckInHold(row: PendingInvocationCandidate): boolean {
    return row.deliveryState === 'blocked' && row.deliveryBlockedReason === 'autonomous_check_in';
}

export function holdsPendingQueuePosition(row: PendingInvocationCandidate): boolean {
    return row.deliveryState === 'blocked'
        && !isPendingTerminalTeamRefusal(row.deliveryState, row.deliveryBlockedReason)
        && !isAutonomousCheckInHold(row);
}

function orderedPendingCandidates(rows: readonly PendingInvocationCandidate[]): PendingInvocationCandidate[] {
    // A final Team refusal stays visible for the original input without fencing fresh input after regrant.
    return rows.filter(row => !isPendingTerminalTeamRefusal(row.deliveryState, row.deliveryBlockedReason)).sort(compareRows);
}

export function pendingFifoNeedsSuccessors(rows: readonly PendingInvocationCandidate[]): boolean {
    const [head] = orderedPendingCandidates(rows);
    return !head || isAutonomousCheckInHold(head);
}

function selectFifoCandidate(ordered: readonly PendingInvocationCandidate[]): PendingInvocationCandidate {
    const head = ordered[0]!;
    if (!isAutonomousCheckInHold(head)) return head;

    // Person intervention can start a fresh exchange while the previous
    // autonomous original stays under its own check-in controls.
    for (const row of ordered) {
        if (isAutonomousCheckInHold(row)) continue;
        if (row.deliveryState != null) break;
        if (row.messageRole !== 'user') continue;
        const receipt = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt);
        if (receipt?.issuer === 'authenticatedAccount' && isDirectAutonomousExchangeRootReceipt(receipt, row.localId)) return row;
    }
    return head;
}

const explicitPriorityActions = [
    { v: 1, kind: 'send_now' }, { v: 1, kind: 'steer_now' },
] as const satisfies readonly PendingRequestedActionV1[];
const steeringPolicyAction = { v: 1, kind: 'steer_if_active' } as const satisfies PendingRequestedActionV1;
export const RETURNED_CONDITIONAL_STEER_REASON = 'conditional_steer_unavailable';
const priorityActions = [
    ...explicitPriorityActions, steeringPolicyAction, { v: 2, kind: 'recover_execution_run' },
] as const satisfies readonly PendingRequestedActionV1[];

export function readExactPendingProviderActions(
    foregroundState: PendingClaimForegroundState,
    explicitActionsOnly = false,
    allowConditionalSteerPriority = false,
) {
    const actions = (explicitActionsOnly ? explicitPriorityActions : priorityActions).flatMap(action => {
        if (action.kind === steeringPolicyAction.kind && !allowConditionalSteerPriority) return [];
        const providerAction = resolvePendingPriorityInvocation(action.kind, foregroundState, false);
        return providerAction ? [{ action, providerAction }] : [];
    });
    return !explicitActionsOnly && foregroundState === 'ready'
        ? [...actions, { action: steeringPolicyAction, providerAction: 'send' as const, returnedSteer: true as const }]
        : actions;
}

export function readBackgroundSteeringInvocation(
    foregroundState: PendingClaimForegroundState,
    deliveryTiming: PendingClaimDeliveryTiming,
    readRuntimeActivity: () => 'idle' | 'active' | 'unknown',
) {
    if (foregroundState !== 'ready' || deliveryTiming !== 'after_runtime_idle') return null;
    const providerAction = resolvePendingPriorityInvocation(
        steeringPolicyAction.kind, foregroundState, readRuntimeActivity() === 'active',
    );
    return providerAction ? { action: steeringPolicyAction, providerAction } : null;
}

function selectExactAction(row: PendingInvocationCandidate, actions: ReturnType<typeof readExactPendingProviderActions>) {
    if (row.deliveryState !== null && row.deliveryState !== undefined) return null;
    let action: PendingRequestedActionV1;
    try {
        action = normalizePendingRequestedActionV1(row.requestedAction, 'stored');
    } catch {
        return null;
    }
    const exact = actions.find(candidate => candidate.action.kind === action.kind
        && (!('returnedSteer' in candidate) || row.deliveryBlockedReason === RETURNED_CONDITIONAL_STEER_REASON));
    return exact ? { localId: row.localId, providerAction: exact.providerAction } : null;
}

/** A steer can pipeline only behind delivering steers whose claims the current runner holds. */
export function readPendingSteerCustody(
    rows: readonly Readonly<{ localId: string; deliveryState?: string | null; providerAction?: string | null }>[],
    foregroundState: PendingClaimForegroundState,
    custodyLocalIds: readonly string[],
): Readonly<{ steerPipelineOpen: boolean; heldSteerLocalIds: readonly string[] }> {
    if (foregroundState !== 'active_steerable' || custodyLocalIds.length === 0) {
        return { steerPipelineOpen: false, heldSteerLocalIds: [] };
    }
    const custody = new Set(custodyLocalIds);
    const unresolved = rows.filter(row => row.deliveryState === 'delivering');
    const heldSteerLocalIds = unresolved.filter(row => row.providerAction === 'steer' && custody.has(row.localId))
        .map(row => row.localId);
    return { steerPipelineOpen: heldSteerLocalIds.length > 0 && heldSteerLocalIds.length === unresolved.length, heldSteerLocalIds };
}

export function readPendingQuotaWait(
    wait: Readonly<{ armed: boolean; dueAtMs: bigint | number | null }> | null | undefined,
    issue: SessionRuntimeIssueV1 | null,
): Readonly<{ retryAfter: Date | null }> | null {
    if (doesUsageLimitWaitHoldMessagesV1(wait)) return { retryAfter: null };
    const limit = issue?.usageLimit;
    if (wait?.armed && issue?.source === 'usage_limit' && limit?.quotaScope === 'account'
        && limit.resetAtMs === null && limit.connectedService?.groupId === null
        && limit.connectedService.profileId !== null) {
        return { retryAfter: new Date(issue.occurredAt) };
    }
    return null;
}

function isNewPersonInput(row: PendingInvocationCandidate, retryAfter: Date): boolean {
    if (!row.createdAt || row.createdAt <= retryAfter || row.deliveryState != null || row.deliveryBlockedReason
        || row.messageRole !== 'user') return false;
    const receipt = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt);
    if (receipt?.issuer !== 'authenticatedAccount' || receipt.verifiedPresentUser !== true
        || receipt.sentByEmbedVisitor || receipt.nextTurnNote || receipt.eventKind || receipt.followDeliveryV1) return false;
    try {
        const action = normalizePendingRequestedActionV1(row.requestedAction, 'stored');
        return action.kind === 'enqueue' || action.kind === 'steer_if_active';
    } catch {
        return false;
    }
}

export type PendingExplicitActionsOnlyReason = 'waiting_for_quota_reset' | 'waiting_for_predecessor';

export function selectPendingProviderInvocation(params: Readonly<{
    rows: readonly PendingInvocationCandidate[];
    foregroundState: PendingClaimForegroundState;
    deliveryTiming: PendingClaimDeliveryTiming;
    readRuntimeActivity: () => 'idle' | 'active' | 'unknown';
    steerPipelineOpen?: boolean;
    /** Set while only what a person or a reset sends now goes to the Agent: why the rest waits. */
    explicitActionsOnly?: PendingExplicitActionsOnlyReason;
    quotaRetryAfter?: Date;
    allowConditionalSteerPriority?: boolean;
    allowBackgroundSteering?: boolean;
    waitingSendNowLocalIds?: ReadonlySet<string>;
    sendAsNewHeadLocalId?: string;
    canSteerWaitingInput?: (candidate: PendingInvocationCandidate) => boolean;
}>): PendingProviderInvocationSelection {
    const ordered = orderedPendingCandidates(params.rows);
    if (ordered.length === 0) {
        return { deferredReason: params.explicitActionsOnly ?? 'no_pending' };
    }
    const steerPipelineOpen = params.steerPipelineOpen === true;
    if (ordered[0]!.deliveryState === 'delivering' && !steerPipelineOpen) {
        return { deferredReason: 'waiting_for_predecessor' };
    }

    // A person's blocked input also holds later conditional steers.
    // An explicit action can target its own localId past a blocked predecessor.
    let actions = readExactPendingProviderActions(
        params.foregroundState, params.explicitActionsOnly !== undefined, params.allowConditionalSteerPriority,
    );
    let waitingForReturnedSteer = false;
    let returnedSteer: ReturnType<typeof selectExactAction> = null;
    for (const row of ordered) {
        if (holdsPendingQueuePosition(row)) {
            actions = actions.filter(({ action }) => action.kind !== steeringPolicyAction.kind);
            continue;
        }
        const exactAction = selectExactAction(row, actions);
        if (!exactAction) continue;
        if (exactAction.providerAction === 'interrupt_and_send' && params.waitingSendNowLocalIds?.has(row.localId)) continue;
        if (steerPipelineOpen && exactAction.providerAction !== 'steer') break;
        // The Agent already refused this steer before taking it. Wait for the next turn
        // boundary and keep later conditional steers behind it.
        if (row.deliveryBlockedReason === RETURNED_CONDITIONAL_STEER_REASON) {
            if (exactAction.providerAction === 'steer') {
                waitingForReturnedSteer = true;
                actions = readExactPendingProviderActions(params.foregroundState, true);
                continue;
            }
            if (params.foregroundState === 'ready') {
                // A returned steer waits behind a fresh priority action, including a recovery continuation.
                returnedSteer ??= exactAction;
                continue;
            }
        }
        return exactAction;
    }
    if (returnedSteer && ordered[0]?.localId !== params.sendAsNewHeadLocalId) return returnedSteer;
    if (!params.allowConditionalSteerPriority && !params.explicitActionsOnly && params.foregroundState === 'active_steerable') {
        // A conditional steer is an ordinary Session send. Only its way into
        // the Agent changes while the foreground turn can take it.
        const head = ordered.find(row => !isAutonomousCheckInHold(row)
            && (!steerPipelineOpen || row.deliveryState !== 'delivering'));
        if (head?.deliveryBlockedReason === RETURNED_CONDITIONAL_STEER_REASON) {
            waitingForReturnedSteer = true;
        } else if (head && !holdsPendingQueuePosition(head)) {
            const steer = selectExactAction(head, [{ action: steeringPolicyAction, providerAction: 'steer' }]);
            if (steer) return steer;
        }
    }
    if (params.canSteerWaitingInput && params.foregroundState === 'active_steerable'
        && !steerPipelineOpen && params.explicitActionsOnly !== 'waiting_for_quota_reset' && !waitingForReturnedSteer) {
        // Wait for earlier steering to settle so a returned input still holds the front.
        const head = ordered[0];
        if (head && head.deliveryState == null && !head.deliveryBlockedReason
            && normalizePendingRequestedActionV1(head.requestedAction, 'stored').kind === 'enqueue'
            && params.canSteerWaitingInput(head)) {
            return { localId: head.localId, providerAction: 'steer' };
        }
    }
    let activity: 'idle' | 'active' | 'unknown' | undefined;
    const readRuntimeActivity = () => activity ??= params.readRuntimeActivity();
    const quotaRetryAfter = params.quotaRetryAfter;
    // A new human send can reopen ordinary admission for an untimed hold.
    const reopensQuotaWait = quotaRetryAfter && params.foregroundState === 'ready'
        && ordered.some(row => isNewPersonInput(row, quotaRetryAfter))
        && (params.deliveryTiming === 'after_foreground_ready' || readRuntimeActivity() === 'idle');
    if (params.explicitActionsOnly && !reopensQuotaWait) return { deferredReason: params.explicitActionsOnly };
    if (waitingForReturnedSteer) return { deferredReason: 'waiting_for_foreground_turn' };
    if (steerPipelineOpen) return { deferredReason: 'waiting_for_predecessor' };

    const backgroundSteering = !reopensQuotaWait && params.allowBackgroundSteering !== false
        ? readBackgroundSteeringInvocation(params.foregroundState, params.deliveryTiming, readRuntimeActivity)
        : null;
    if (backgroundSteering) {
        for (const row of ordered) {
            if (holdsPendingQueuePosition(row)) break;
            const exactAction = selectExactAction(row, [backgroundSteering]);
            if (exactAction) return exactAction;
        }
    }

    const candidate = selectFifoCandidate(ordered);
    if (candidate.deliveryState !== null && candidate.deliveryState !== undefined) {
        return { deferredReason: 'waiting_for_predecessor' };
    }
    const action = normalizePendingRequestedActionV1(candidate.requestedAction, 'stored');
    if (action.kind === 'reset_start') return { deferredReason: 'waiting_for_quota_reset' };

    if (params.foregroundState !== 'ready') {
        return { deferredReason: 'waiting_for_foreground_turn' };
    }
    const runtimeActivity = params.deliveryTiming === 'after_runtime_idle'
        ? readRuntimeActivity()
        : 'idle';
    if (runtimeActivity !== 'idle') {
        return {
            deferredReason: runtimeActivity === 'active'
                ? 'waiting_for_runtime_activity'
                : 'runtime_activity_unknown',
        };
    }
    return { localId: candidate.localId, providerAction: 'send' };
}
