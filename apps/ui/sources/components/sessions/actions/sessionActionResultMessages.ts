import type { SessionBulkActionExecutionResult } from './sessionBulkActionTypes';

export type SessionBulkActionResultSummary = Readonly<{
    kind: 'success' | 'partial' | 'failed' | 'skipped' | 'cancelled' | 'pending' | 'unconfirmed' | 'empty';
    targetCount: number;
    succeededCount: number;
    failedCount: number;
    skippedCount: number;
    cancelledCount: number;
    pendingCount: number;
    unconfirmedCount: number;
}>;

export function buildSessionBulkActionResultSummary(
    result: SessionBulkActionExecutionResult,
): SessionBulkActionResultSummary {
    const succeededCount = result.succeeded.length;
    const failedCount = result.failed.length;
    const skippedCount = result.skipped.length;
    const cancelledCount = result.cancelled.length;
    const pendingCount = result.pending.length;
    const unconfirmedCount = result.unconfirmed.length;
    const unresolvedCount = failedCount + skippedCount + cancelledCount + pendingCount + unconfirmedCount;

    let kind: SessionBulkActionResultSummary['kind'];
    if (result.targetCount === 0) {
        kind = 'empty';
    } else if (succeededCount > 0 && unresolvedCount === 0) {
        kind = 'success';
    } else if (succeededCount > 0) {
        kind = 'partial';
    } else if (cancelledCount > 0) {
        kind = 'cancelled';
    } else if (failedCount > 0) {
        kind = 'failed';
    } else if (unconfirmedCount > 0) {
        kind = 'unconfirmed';
    } else if (pendingCount > 0) {
        kind = 'pending';
    } else {
        kind = 'skipped';
    }

    return {
        kind,
        targetCount: result.targetCount,
        succeededCount,
        failedCount,
        skippedCount,
        cancelledCount,
        pendingCount,
        unconfirmedCount,
    };
}
