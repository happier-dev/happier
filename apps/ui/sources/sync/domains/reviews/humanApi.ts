import { createReviewHumanActionExecutorV1, type ReviewHumanResourceV1 } from '@happier-dev/protocol/reviews/reviewHumanTransportV1';
import type { ReviewHumanActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import type { ReviewHumanStateV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readReviewJsonResponse } from '@/sync/api/reviews/readReviewJsonResponse';

/** The admitted Artifact codec owns mode/key handling for every Review human reader and writer. */
export async function readReviewHumanResource(account: Pick<LazyActionAccountContext, 'resolveReviewResourceContext'>,
    reviewId: string, signal?: AbortSignal): Promise<ReviewHumanResourceV1> {
    return account.resolveReviewResourceContext(reviewId, signal);
}

/** Uses the captured answering Account's HTTP authority and existing Artifact content codec. */
export function createReviewHumanHttpActionExecutor(account: Pick<LazyActionAccountContext,
    'accountId' | 'request' | 'resolveReviewResourceContext' | 'assertCurrent'>, openedState?: ReviewHumanStateV1) {
    return async (args: Readonly<{ actionId: ReviewHumanActionIdV1; input: unknown; signal?: AbortSignal }>) => {
        account.assertCurrent();
        const execute = createReviewHumanActionExecutorV1({ accountId: account.accountId, openedState,
            request: async (method, path, body) => {
                const response = await account.request(path, { method, signal: args.signal,
                    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
                return readReviewJsonResponse(response, 'action_failed');
            },
            resolveResource: reviewId => readReviewHumanResource(account, reviewId, args.signal),
        });
        return execute(args.actionId, args.input);
    };
}
