import * as React from 'react';
import type { ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useReviewList } from '@/components/reviews/useReviewList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { ReturnedResults } from './ReturnedResults';
import { readReviewReference } from './useFinishedReviews';

/**
 * The Reviews among what a Task brought back, as rows by name: a Review has no picture to show. The Home says which of
 * the returned entries are Reviews this reader may open. Each opens with its Task, so a change can be asked for there.
 */
export function ReturnedReviews({ results, task, scope }: Readonly<{
    results: readonly Readonly<{ artifactId: string }>[];
    task?: TaskResourceAddressV1;
    scope: ServerAccountScope;
}>) {
    const router = useRouter();
    const request = React.useMemo((): ReviewListRequestV1 => {
        const reviewIds = [...new Set(results.map(({ artifactId }) => artifactId))].sort();
        return { reviewIds, limit: reviewIds.length, includeRoundEvidence: true };
    }, [results]);
    const { items, error, refresh } = useReviewList(request, { scope });
    const rows = React.useMemo(() => request.reviewIds!.flatMap(reviewId => items?.find(row => row.reviewId === reviewId) ?? []).map(row => ({
        key: row.reviewId,
        testID: `returned-review:${row.reviewId}`,
        reference: readReviewReference(row),
        onOpen: () => {
            router.push(reviewViewRoute(row.reviewId, { serverId: scope.serverId, task }) as never);
            return true;
        },
    })), [items, request, router, scope.serverId, task]);
    if (rows.length > 0) return <ReturnedResults items={rows} serverId={scope.serverId} layout="cards" pictures="small" />;
    // A Home without Reviews has none to miss.
    return error === null || error.kind === 'unsupported' ? null : <SurfaceStateCard testID="returned-reviews-failed" size="line" kind="error"
        title={t('sessionWork.allResults.failedTitle')} action={{ label: t('common.retry'), onPress: () => { void refresh(); } }} />;
}
