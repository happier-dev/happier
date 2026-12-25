import * as React from 'react';
import type { ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { getReviewListSnapshot, reviewListKey, subscribeReviewList } from '@/sync/store/domains/reviews/list';
import { loadMoreReviews, observeReviewList, refreshReviewList } from '@/sync/engine/reviews/list';

const noop = () => {};
type ReviewListOptions = Readonly<{ enabled?: boolean; scope?: ServerAccountScope | null }>;

/**
 * Observes one review list while its surface is presented. Presentation is followed by subscription, so a tab
 * switch starts or stops the read without rendering the reader.
 */
function useObservedReviewList(input: ReviewListRequestV1, options?: ReviewListOptions) {
    const active = useActiveServerAccountScopeLifetime();
    const explicit = options?.scope;
    const scope = explicit !== undefined ? explicit : active?.scope ?? null;
    const isCurrent = React.useCallback(() => explicit !== undefined ? explicit !== null : active?.isCurrent() === true,
        [active, explicit]);
    const presentation = useLayoutPresentationSignal();
    const enabled = options?.enabled !== false;
    const key = scope ? reviewListKey(scope, input) : '';
    // The deterministic query key holds a stable request (and scope) even if the caller constructs them inline.
    const request = React.useMemo(() => input, [key]);
    const target = React.useMemo(() => scope, [key]);
    const subscribe = React.useCallback((listener: () => void) => enabled && key
        ? followSignal(presentation, presented => {
            if (!presented) return undefined;
            // What changed while this surface was hidden shows as it comes back.
            listener();
            return subscribeReviewList(key, listener);
        }) : noop, [enabled, key, presentation]);
    React.useEffect(() => {
        if (!enabled || !target) return;
        return followSignal(presentation, presented => presented && isCurrent() ? observeReviewList(target, request) : undefined);
    }, [enabled, isCurrent, presentation, request, target]);
    const admitted = React.useCallback(() => enabled && presentation.get() && isCurrent(), [enabled, isCurrent, presentation]);
    return { key, request, target, subscribe, admitted };
}

/**
 * Shared collection binding; callers own their query and explicit continuation control. The list reads the active
 * Home's Account unless the caller names the exact Account it was opened for (a Team page).
 */
export function useReviewList(input: ReviewListRequestV1, options?: ReviewListOptions) {
    const { key, request, target, subscribe, admitted } = useObservedReviewList(input, options);
    const getSnapshot = React.useCallback(() => getReviewListSnapshot(key), [key]);
    const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const refresh = React.useCallback(async () => {
        if (target && admitted()) await refreshReviewList(target, request);
    }, [admitted, request, target]);
    const loadMore = React.useCallback(async () => {
        if (target && admitted()) await loadMoreReviews(target, request);
    }, [admitted, request, target]);
    return React.useMemo(() => ({ ...snapshot, scope: target, refresh, loadMore }),
        [snapshot, target, refresh, loadMore]);
}

/** Only the list's rows, for a reader that shows no loading or failure state: a refresh with equal rows doesn't render it. */
export function useReviewListItems(input: ReviewListRequestV1, options?: ReviewListOptions) {
    const { key, subscribe } = useObservedReviewList(input, options);
    const getItems = React.useCallback(() => getReviewListSnapshot(key).items, [key]);
    return React.useSyncExternalStore(subscribe, getItems, getItems);
}
