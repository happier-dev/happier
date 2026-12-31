import { deterministicStringify } from '@/utils/deterministicJson';
import { SessionUsageLimitRecoveryV1Schema, isPendingUsageLimitRecoveryStatus } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { readUsageLimitIssueFailureAtMs } from './readUsageLimitIssueFailureAtMs';

type UsageLimitRecoveryIdentity = Pick<
    SessionUsageLimitRecoveryV1,
    'issueFingerprint' | 'armedAtMs' | 'runtimeAuthRecoveryAttemptId'
>;

export { isPendingUsageLimitRecoveryStatus };

export const USER_CANCELLED_USAGE_LIMIT_WAIT = 'usage_limit_recovery_cancelled';

export function keepsQueueAfterCancellation(recovery: SessionUsageLimitRecoveryV1): boolean {
    return recovery.status === 'cancelled' && recovery.lastProbeError === USER_CANCELLED_USAGE_LIMIT_WAIT;
}

/**
 * Canonical lifecycle identity. Legacy/non-runtime records retain tuple identity,
 * while a runtime-auth-linked record can match only the exact immutable attempt.
 */
export function hasSameUsageLimitRecoveryIdentity(
    left: UsageLimitRecoveryIdentity,
    right: UsageLimitRecoveryIdentity,
): boolean {
    if (
        left.issueFingerprint !== right.issueFingerprint
        || left.armedAtMs !== right.armedAtMs
    ) return false;
    if (left.runtimeAuthRecoveryAttemptId || right.runtimeAuthRecoveryAttemptId) {
        return left.runtimeAuthRecoveryAttemptId === right.runtimeAuthRecoveryAttemptId;
    }
    return true;
}

export function mergeUsageLimitRecoveryIntent(
    current: unknown,
    candidate: unknown,
): SessionUsageLimitRecoveryV1 | null {
    const parsedCurrent = SessionUsageLimitRecoveryV1Schema.safeParse(current);
    const parsedCandidate = SessionUsageLimitRecoveryV1Schema.safeParse(candidate);
    if (!parsedCurrent.success) return parsedCandidate.success ? parsedCandidate.data : null;
    if (!parsedCandidate.success) return parsedCurrent.data;

    const left = parsedCurrent.data;
    const right = parsedCandidate.data;
    if (!hasSameUsageLimitRecoveryIdentity(left, right)) {
        if (right.armedAtMs !== left.armedAtMs) return right.armedAtMs > left.armedAtMs ? right : left;
        // A continued turn can refuse on the next pool member within the same retry window.
        if (left.runtimeAuthRecoveryAttemptId && right.runtimeAuthRecoveryAttemptId
            && left.selectedAuth.kind === 'group' && right.selectedAuth.kind === 'group'
            && left.selectedAuth.serviceId === right.selectedAuth.serviceId
            && left.selectedAuth.groupId === right.selectedAuth.groupId) {
            const previousFailureAt = readUsageLimitIssueFailureAtMs(left.issueFingerprint);
            const candidateFailureAt = readUsageLimitIssueFailureAtMs(right.issueFingerprint);
            if (previousFailureAt !== undefined && candidateFailureAt !== undefined
                && candidateFailureAt > previousFailureAt) return right;
        }
        return left;
    }
    const selected = compareUsageLimitRecoveryIntents(left, right) >= 0 ? left : right;
    return {
        ...selected,
        // Scheduler presentation does not own observed reset credits. Preserve
        // them within this exact runtime-auth attempt when its update omits them.
        ...(left.runtimeAuthRecoveryAttemptId && !selected.recoveryCredits && left.recoveryCredits
            ? { recoveryCredits: left.recoveryCredits }
            : {}),
        attemptCount: Math.max(left.attemptCount, right.attemptCount),
        maxAttempts: mergeUsageLimitRecoveryMaxAttempts(left.maxAttempts, right.maxAttempts),
    };
}

/** Whether nothing changed since the answer was authored. */
export function matchesUsageLimitRecoveryPredecessor(
    current: SessionUsageLimitRecoveryV1,
    previousFingerprint: string,
): boolean {
    return deterministicStringify(current) === previousFingerprint;
}

/**
 * Arrival-time merge for an already allocated recovery lifecycle. A distinct
 * lifecycle may replace durable current state only when its creation epoch is
 * strictly newer, or when the same pool's retry window has a newer refusal.
 */
export function mergeUsageLimitRecoverySchedule(
    current: SessionUsageLimitRecoveryV1 | null,
    incoming: SessionUsageLimitRecoveryV1,
    previousFingerprint?: string,
): SessionUsageLimitRecoveryV1 {
    if (!current) return incoming;
    if (previousFingerprint !== undefined && matchesUsageLimitRecoveryPredecessor(current, previousFingerprint)) return incoming;
    return mergeUsageLimitRecoveryIntent(current, incoming) ?? current;
}

export function mergeUsageLimitRecoveryMaxAttempts(left: number, right: number): number {
    if (left <= 0) return right;
    if (right <= 0) return left;
    return Math.min(left, right);
}

export function mergeUsageLimitRecoveryRearm(
    previous: SessionUsageLimitRecoveryV1 | null,
    next: SessionUsageLimitRecoveryV1,
): SessionUsageLimitRecoveryV1 {
    if (!previous) return next;
    if (previous.issueFingerprint !== next.issueFingerprint) {
        return { ...next, armedAtMs: Math.max(next.armedAtMs, previous.armedAtMs + 1) };
    }
    if (previous.status === 'paused') {
        return {
            ...next,
            armedAtMs: Math.max(next.armedAtMs, previous.armedAtMs + 1),
            maxAttempts: mergeUsageLimitRecoveryMaxAttempts(previous.maxAttempts, next.maxAttempts),
        };
    }
    if (previous.status === 'cancelled' || previous.status === 'exhausted') return previous;
    const nextCheckAtMs = previous.nextCheckAtMs === null
        ? next.nextCheckAtMs
        : next.nextCheckAtMs === null
            ? previous.nextCheckAtMs
            : Math.min(previous.nextCheckAtMs, next.nextCheckAtMs);
    return {
        ...next,
        status: previous.status,
        armedAtMs: previous.armedAtMs,
        attemptCount: previous.attemptCount,
        nextCheckAtMs,
        lastProbeError: previous.lastProbeError,
        maxAttempts: mergeUsageLimitRecoveryMaxAttempts(previous.maxAttempts, next.maxAttempts),
    };
}

export function mergeUsageLimitRecoveryExplicitRearm(
    previous: SessionUsageLimitRecoveryV1 | null,
    next: SessionUsageLimitRecoveryV1,
): SessionUsageLimitRecoveryV1 {
    if (previous?.status !== 'cancelled') return mergeUsageLimitRecoveryRearm(previous, next);
    return {
        ...next,
        armedAtMs: Math.max(next.armedAtMs, previous.armedAtMs + 1),
        maxAttempts: mergeUsageLimitRecoveryMaxAttempts(previous.maxAttempts, next.maxAttempts),
    };
}

const terminalStatuses = new Set<SessionUsageLimitRecoveryV1['status']>(['paused', 'exhausted', 'cancelled']);
const statusTieRank: Record<SessionUsageLimitRecoveryV1['status'], number> = {
    armed: 0,
    checking: 1,
    waiting: 2,
    paused: 3,
    exhausted: 4,
    cancelled: 5,
};

function compareText(left: string, right: string): number {
    return left === right ? 0 : left < right ? -1 : 1;
}

function stringifyIntentContentForTie(intent: SessionUsageLimitRecoveryV1): string {
    return JSON.stringify({
        ...intent,
        attemptCount: 0,
        maxAttempts: 0,
    });
}

function compareUsageLimitRecoveryIntents(
    left: SessionUsageLimitRecoveryV1,
    right: SessionUsageLimitRecoveryV1,
): number {
    if (left.issueFingerprint !== right.issueFingerprint) {
        if (left.armedAtMs !== right.armedAtMs) return left.armedAtMs - right.armedAtMs;
        return compareText(left.issueFingerprint, right.issueFingerprint);
    }
    if (left.armedAtMs !== right.armedAtMs) return left.armedAtMs - right.armedAtMs;
    const leftTerminal = terminalStatuses.has(left.status);
    const rightTerminal = terminalStatuses.has(right.status);
    if (leftTerminal !== rightTerminal) return leftTerminal ? 1 : -1;
    if (!leftTerminal && left.attemptCount !== right.attemptCount) {
        return left.attemptCount - right.attemptCount;
    }
    if (statusTieRank[left.status] !== statusTieRank[right.status]) {
        return statusTieRank[left.status] - statusTieRank[right.status];
    }
    if (left.attemptCount !== right.attemptCount) return left.attemptCount - right.attemptCount;
    // A provider reset snapshot refines an untimed fallback within this lifecycle.
    // Keep that evidence even when its precise reset is earlier than the fallback.
    if ((left.resetAtMs === null) !== (right.resetAtMs === null)) {
        return left.resetAtMs === null ? -1 : 1;
    }
    const leftNextCheck = left.nextCheckAtMs ?? -1;
    const rightNextCheck = right.nextCheckAtMs ?? -1;
    if (leftNextCheck !== rightNextCheck) return leftNextCheck - rightNextCheck;
    return compareText(stringifyIntentContentForTie(left), stringifyIntentContentForTie(right));
}
