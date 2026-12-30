import type { classifyUsageHomeHttpFailure } from '@happier-dev/protocol/usage/usageHomeHttpFailure';
import { HappyError } from '@/utils/errors/errors';
import { isUsageWorkReadFailureCode, readUsageAuthorityRefusalCode, USAGE_COACH_PREFERENCES_READ_SOURCE, USAGE_PERSONAL_QUOTA_REAUTH_ERROR_CODE, type UsageQuerySourceState } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';

type CoverageStatus = Pick<UsageQuerySourceState, 'source' | 'status' | 'errorCode' | 'unreadSessions'>;

export function usagePageReadFamily(source: string): string {
    if (source === USAGE_COACH_PREFERENCES_READ_SOURCE) return 'how_you_work';
    return source.startsWith('quota:') ? 'quota' : source;
}

function hasRetryableUnreadWork(state: CoverageStatus): boolean {
    return (state.unreadSessions?.failed ?? 0) > 0 || (state.unreadSessions?.timed_out ?? 0) > 0;
}

export function isUsageCoverageFailure(source: CoverageStatus): boolean {
    return source.status === 'error' || source.source === 'work' && (isUsageWorkReadFailureCode(source.errorCode)
        || source.status === 'stale' && hasRetryableUnreadWork(source))
        || source.status === 'stale' && source.errorCode !== undefined && usagePageReadFamily(source.source) === 'quota'
        || source.source === USAGE_COACH_PREFERENCES_READ_SOURCE && source.status === 'pending' && source.errorCode !== undefined;
}

export function needsNewerServer(gap: Pick<UsageQuerySourceState, 'status' | 'updateRequired'>): boolean {
    return (gap.status === 'error' || gap.status === 'unsupported') && gap.updateRequired?.component === 'server';
}

export function isUsageQuotaOwnershipUnproven(state: UsageQuerySourceState): boolean {
    return usagePageReadFamily(state.source) === 'quota' && state.errorCode === 'ownership_unproven';
}

export function isUsageQuotaReconnectRequired(state: UsageQuerySourceState): boolean {
    return usagePageReadFamily(state.source) === 'quota' && state.errorCode === USAGE_PERSONAL_QUOTA_REAUTH_ERROR_CODE;
}

/** Typed scope denials keep their cause and require a scope or authority change. */
export function usageScopeRefusalCode(state: CoverageStatus) {
    if (!isUsageCoverageFailure(state)) return null;
    return state.errorCode === 'not_found' ? state.errorCode : readUsageAuthorityRefusalCode(state.errorCode);
}

export function canRetryUsageCoverageFailure(state: UsageQuerySourceState): boolean {
    if (needsNewerServer(state) || isUsageQuotaReconnectRequired(state)) return false;
    // An explicit reread can reestablish quota ownership using the same credential material.
    if (isUsageQuotaOwnershipUnproven(state)) return true;
    if (state.source === 'work' && (state.status === 'partial' || state.unreadSessions !== undefined)) {
        const settled = state.status === 'partial' || state.status === 'error' || state.status === 'stale';
        return settled && hasRetryableUnreadWork(state);
    }
    return !usageScopeRefusalCode(state) && isUsageCoverageFailure(state);
}

export function createUsageHomeHttpReadError(status: number, classification: ReturnType<typeof classifyUsageHomeHttpFailure>,
    message: string, fallbackCode?: string) {
    const { refusal, errorCode, kind, retryable } = classification;
    const failure = new HappyError(refusal?.error ?? message, retryable, {
        status, kind,
        code: refusal?.errorCode ?? errorCode ?? fallbackCode,
        details: refusal?.details,
        failureCause: refusal?.failureCause,
        requestId: refusal?.requestId,
        effectAttempted: refusal?.effectAttempted,
    });
    return Object.assign(failure, refusal, { retryable });
}
