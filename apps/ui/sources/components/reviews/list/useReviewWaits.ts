import * as React from 'react';
import type { ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import { workflowRunListWindowStoreKey } from '@/sync/store/domains/workflowRuns';

type ReviewRow = ReviewListResponseV1['items'][number];

/**
 * Whether a running Review waits for the person (an approval, an answer), from the attention window the app keeps for
 * its workflow Runs: no read of its own. Only the current round's Run counts; an older Home doesn't name a later
 * round's, and that Review then reads as running.
 */
export function useReviewWaits(scope: ServerAccountScope | null): (item: ReviewRow) => boolean {
    const windowId = scope ? workflowRunListWindowStoreKey('attention', scope) : null;
    const subscription = React.useMemo(
        () => windowId === null ? undefined : ({ workflowRunListWindows: [windowId] as const }),
        [windowId],
    );
    const runIds = useStorage(state => windowId === null ? undefined : state.workflowRunListWindows[windowId]?.runIds, subscription);
    return React.useCallback(item => {
        const runId = item.currentRoundOrdinal === 1 ? item.workflowRunId : item.currentRoundWorkflowRunId;
        return item.state === 'running' && Boolean(runId && runIds?.includes(runId));
    }, [runIds]);
}
