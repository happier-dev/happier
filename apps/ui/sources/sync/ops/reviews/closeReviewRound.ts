import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ReviewRunReferenceV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** Ends a round nothing works on any more as stopped, through the Review record's own settlement. */
export async function closeReviewRound(scope: ServerAccountScope, round: Readonly<{ reviewId: string; roundOrdinal: number;
    runs: readonly ReviewRunReferenceV1[] }>): Promise<ActionExecuteResult> {
    const [{ captureLazyActionAccountContext }, { createReviewRecordPortV1 }, { normalizeActionExecutorThrownError }] = await Promise.all([
        import('@/sync/ops/actions/actionAccountContext'), import('@happier-dev/protocol/reviews/reviewArtifactV1'),
        import('@happier-dev/protocol/actions/executor/resultProjection')]);
    try {
        const account = await captureLazyActionAccountContext(scope.serverId);
        try {
            account.assertCurrent();
            if (account.accountId !== scope.accountId) {
                return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
            }
            return { ok: true, result: await createReviewRecordPortV1(account.homeHubArtifactTransport).settle({ ...round,
                outcome: 'cancelled', finishedAt: Date.now() }) };
        } finally { account.dispose(); }
    } catch (error) {
        return { ok: false, ...normalizeActionExecutorThrownError(error) };
    }
}
