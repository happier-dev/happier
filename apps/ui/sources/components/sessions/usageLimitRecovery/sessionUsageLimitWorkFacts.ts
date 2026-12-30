import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import {
    isDaemonRetryWaitForIssue,
    isPendingUsageLimitRecoveryStatus,
    isSessionUsageLimitRecoveryForIssue,
    type SessionSharedUsageLimitWaitV1,
    type SessionUsageLimitRecoveryDisplayV1,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

type UsageLimitRecord = Pick<SessionUsageLimitRecoveryDisplayV1, 'issueFingerprint' | 'armedAtMs' | 'status' | 'resetAtMs' | 'nextCheckAtMs'>
    & Partial<Pick<SessionUsageLimitRecoveryDisplayV1, 'lastProbeError'>>;

export type SessionUsageLimitWorkFacts = Readonly<{
    state: 'waiting' | 'stopped';
    interruptedAtMs: number;
    resetAtMs: number | null;
    nextCheckAtMs: number | null;
    lastProbeError: string | null;
}>;

/** Match the recorded provider recovery to this interruption, including daemon-owned retry waits. */
export function readMatchingSessionUsageLimitRecovery<T extends Pick<UsageLimitRecord, 'issueFingerprint' | 'armedAtMs'>>(
    issue: SessionRuntimeIssueV1, recovery: T | null | undefined,
): T | null {
    if (!recovery) return null;
    return isSessionUsageLimitRecoveryForIssue(issue, recovery) || isDaemonRetryWaitForIssue(issue, recovery) ? recovery : null;
}

export function readSessionUsageLimitWorkFacts(
    issue: SessionRuntimeIssueV1,
    record: UsageLimitRecord | SessionSharedUsageLimitWaitV1 | null | undefined,
): SessionUsageLimitWorkFacts {
    const recovery = readMatchingSessionUsageLimitRecovery(issue, record);
    const waiting = recovery !== null && isPendingUsageLimitRecoveryStatus(recovery.status);
    return {
        state: waiting ? 'waiting' : 'stopped',
        interruptedAtMs: issue.occurredAt,
        resetAtMs: recovery ? recovery.resetAtMs : issue.usageLimit?.resetAtMs ?? null,
        nextCheckAtMs: waiting ? recovery.nextCheckAtMs : null,
        lastProbeError: recovery && 'lastProbeError' in recovery ? recovery.lastProbeError ?? null : null,
    };
}
