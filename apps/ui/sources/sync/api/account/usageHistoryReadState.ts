import { isLastingCoverageReason, readUsageHistoryHttpFailure, type UsageHistoryHttpResponsePhase } from '@happier-dev/protocol/usage/usageHistoryRead';
import { readUsageAuthorityRefusalCode } from '@happier-dev/protocol/usage/projectUsageQueryDelivery';
import type { UsageHistoryReadState } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { SessionPartsHttpError, SessionPartsInvalidResponseError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionBatchForAuthority';
import { isTransientConnectivityError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { isBlockedSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';

export class UsageHistoryResponseHttpError extends SessionPartsHttpError {
    readonly failure: ReturnType<typeof readUsageHistoryHttpFailure>;

    constructor(status: number, body: unknown, readonly phase: UsageHistoryHttpResponsePhase) {
        const failure = readUsageHistoryHttpFailure(status, body, { phase });
        super(status, body, failure.updateRequired);
        this.failure = failure;
    }
}

/** Preserve the Session reader's content-free cause; never expose its body or message. */
export function readUsageHistoryFailure(error: unknown): Readonly<{
    errorCode: string; retryable: boolean; bodyErrorCode?: string; errorName?: string; httpStatus?: number;
}> {
    const httpStatus = error && typeof error === 'object' && 'httpStatus' in error && typeof error.httpStatus === 'number'
        ? error.httpStatus : error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
    // A settled content availability (envelope pending/needing repair) is the Session's typed reason.
    const code = error && typeof error === 'object' && 'contentAvailability' in error
        && isBlockedSessionContentAvailability(error.contentAvailability)
        ? error.contentAvailability
        : error && typeof error === 'object' && 'errorCode' in error && typeof error.errorCode === 'string' ? error.errorCode
        : error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    const httpFailure = error instanceof UsageHistoryResponseHttpError ? error.failure
        : httpStatus === undefined ? undefined : readUsageHistoryHttpFailure(httpStatus,
            error instanceof SessionPartsHttpError ? error.body : undefined,
            { code: error instanceof SessionPartsHttpError && error.updateRequired ? 'update_required' : code });
    const errorCode = httpFailure?.errorCode ?? code
        ?? (isTransientConnectivityError(error) ? 'network_error' : 'usage_session_evidence_read_failed');
    const retryable = httpFailure?.retryable ?? !isLastingCoverageReason(errorCode);
    return { errorCode, retryable,
        ...(httpFailure?.bodyErrorCode !== undefined ? { bodyErrorCode: httpFailure.bodyErrorCode } : {}),
        ...(error instanceof Error ? { errorName: error instanceof SessionPartsInvalidResponseError ? 'SessionPartsInvalidResponseError' : error.name } : {}),
        ...(httpStatus !== undefined ? { httpStatus } : {}) };
}

/** One recovery decision for the visible history control and its mounted command. */
export function getUsageHistoryReadOperation(state: UsageHistoryReadState | null): 'read' | 'retry' | 'cancel' | null {
    if (!state) return null;
    if (state.status === 'reading') return 'cancel';
    if (state.progress.failed > 0 || state.status === 'partial' && state.errorCode
        && readUsageHistoryFailure({ errorCode: state.errorCode }).retryable) return 'retry';
    if (readUsageAuthorityRefusalCode(state.errorCode)) return null;
    return state.progress.notRead > 0 ? 'read' : null;
}
