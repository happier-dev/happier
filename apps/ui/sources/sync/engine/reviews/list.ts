import type { ReviewListRequestV1, ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readReviewList, type ReviewListReadResult } from '@/sync/api/reviews/list';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { subscribeAccountCatalogInvalidation } from '@/sync/engine/settings/accountCatalogInvalidation';
import { homeAccountChangeAffectsArtifactKinds, homeAccountChangeAffectsResourceSpaceMembership, reviewChangeMayAffectSelection } from '@/sync/runtime/orchestration/changesPlanner';
import { applyReviewListFailure, applyReviewListPage, beginReviewListLoad, getReviewListSnapshot,
    invalidateReviewList, retireReviewList, reviewListKey, settleReviewListContinuation } from '@/sync/store/domains/reviews/list';

type Target = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope; input: ReviewListRequestV1 }>;
const kinds = Object.freeze([REVIEW_ARTIFACT_KIND_V1]);
function targetFor(scope: ServerAccountScope, input: ReviewListRequestV1): Target {
    return { key: reviewListKey(scope, input), serverId: scope.serverId, scope, input };
}

/** My Work's searchable titles come from the captured Artifact reader on each admitted Home. */
type OpenedTitles = ReadonlyMap<string, string | null>;
async function openMyWorkPageTitles(target: Target, page: ReviewListResponseV1, signal: AbortSignal,
    onReadyTitles: (titles: OpenedTitles) => void) {
    if (target.input.scope !== 'myWork' || page.items.length === 0) return undefined;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    try {
        const account = await captureLazyActionAccountContext(target.serverId, signal, undefined, target.scope);
        try {
            return await account.readArtifactTitles(page.items.map(row => row.reviewId), signal, onReadyTitles);
        } finally { account.dispose(); }
    } catch {
        // The metadata page remains usable if its owned Artifact read can't open titles.
        return new Map(page.items.map(({ reviewId }) => [reviewId, null] as const));
    }
}

/** All of this Run's Reviews belong to one observed snapshot, including earlier pages. */
async function readObservedReviewList({ scope, input }: Target, signal: AbortSignal): Promise<ReviewListReadResult> {
    const first = await readReviewList(scope, input, signal);
    if (!input.originRunId || input.cursor || first.kind === 'failed' || !first.value.cursor || signal.aborted) return first;

    const items = [...first.value.items];
    let cursor: string | null = first.value.cursor;
    while (cursor && !signal.aborted) {
        const next: ReviewListReadResult = await readReviewList(scope, { ...input, cursor }, signal);
        if (next.kind === 'failed') return next;
        items.push(...next.value.items);
        cursor = next.value.cursor;
    }
    return { kind: 'completed', value: { items, cursor } };
}

const loader = createScopedSnapshotLoader<Target>({
    subscribeRetainedInvalidation: (target, handlers) => subscribeAccountCatalogInvalidation(target, {
        ...handlers, retire: () => { retireReviewList(target.key); handlers.retire(); },
    }),
    load: async (target, context) => {
        beginReviewListLoad(target.key);
        const result = await readObservedReviewList(target, context.signal);
        if (context.signal.aborted) return;
        if (result.kind !== 'completed') {
            applyReviewListFailure(target.key, result.failure);
            return;
        }
        const publish = (titles: OpenedTitles | undefined, titlesPending = false) => {
            if (!context.signal.aborted) applyReviewListPage(target.key, result.value, false, context.isCurrent(), titles, titlesPending);
        };
        publish(await openMyWorkPageTitles(target, result.value, context.signal, titles => publish(titles, true)));
    },
    shouldLoadOnObserve: target => getReviewListSnapshot(target.key).stale,
    invalidateServer: () => {},
    invalidateTarget: target => invalidateReviewList(target.key),
    matchesWake: event => homeAccountChangeAffectsArtifactKinds(event, kinds)
        || Boolean(event.resourceSpaceMembershipSpaceIds?.length)
        || (event.changeKinds?.includes('account') === true && event.entityIds?.includes('session-organization') === true),
    prepareWake: (event, target) => (homeAccountChangeAffectsArtifactKinds(event, kinds)
        && reviewChangeMayAffectSelection(event, target.input))
        || homeAccountChangeAffectsResourceSpaceMembership(event, target.input.spaceId),
    onCredentialMutation: (_event, target) => { retireReviewList(target.key); return true; },
});
const continuations = new Map<string, Promise<void>>();

export function observeReviewList(scope: ServerAccountScope, input: ReviewListRequestV1): () => void {
    return loader.observe(targetFor(scope, input));
}
export function refreshReviewList(scope: ServerAccountScope, input: ReviewListRequestV1): Promise<void> {
    return loader.refresh(targetFor(scope, input));
}
/** One explicit candidate page; sparse local matches never trigger another page. */
export function loadMoreReviews(scope: ServerAccountScope, input: ReviewListRequestV1): Promise<void> {
    const target = targetFor(scope, input);
    const existing = continuations.get(target.key);
    if (existing) return existing;
    const snapshot = getReviewListSnapshot(target.key);
    const cursor = snapshot.cursor;
    if (!cursor || snapshot.status === 'refreshing' || snapshot.status === 'loading') return Promise.resolve();
    const pending = loader.readContinuation(target, async signal => {
        beginReviewListLoad(target.key, true);
        const result = await readReviewList(scope, { ...input, cursor }, signal);
        const canPublish = () => !signal.aborted && getReviewListSnapshot(target.key).cursor === cursor;
        if (!canPublish()) return;
        if (result.kind !== 'completed') {
            applyReviewListFailure(target.key, result.failure);
            return;
        }
        const publish = (titles: OpenedTitles | undefined, titlesPending = false) => {
            if (canPublish()) applyReviewListPage(target.key, result.value, true, true, titles, titlesPending);
        };
        publish(await openMyWorkPageTitles(target, result.value, signal, titles => publish(titles, true)));
    }).finally(() => {
        continuations.delete(target.key);
        settleReviewListContinuation(target.key, cursor);
    });
    continuations.set(target.key, pending);
    return pending;
}
