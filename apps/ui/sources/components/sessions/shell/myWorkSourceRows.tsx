import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import { HAPPIER_META_COLUMN_STYLE } from '@happier-dev/plugin-ui/presentation';
import {
    compileSessionListFilterV1, type SessionListFilterFactsV1, type SessionListFilterV1,
} from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { readArtifactTitleProjection } from '@/components/artifacts/useArtifactTitleProjections';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { DiscussionRow } from '@/components/discussions/DiscussionRow';
import { buildDiscussionRouteHref } from '@/components/discussions/discussionRoutes';
import { readDiscussionListFailureLine } from '@/components/discussions/discussionListFailureLine';
import { reviewRowFact, ReviewRowFactText } from '@/components/reviews/list/reviewRowFact';
import { useReviewWaits } from '@/components/reviews/list/useReviewWaits';
import { reviewSubjectLabel } from '@/components/reviews/list/reviewSubjectLabel';
import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { useCompactRowIdentityMetrics } from '@/components/ui/lists/collection/CollectionRowContent';
import { Typography } from '@/constants/Typography';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { SessionListQueryPresentation } from '@/sync/domains/session/listing/sessionListIndexPresentation';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { buildSessionListIndexNodeId, joinMyWorkReviewsToRuns, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { createWorkflowRunListRowRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import type { VisibleSessionListPaneState } from '@/hooks/session/useVisibleSessionListPaneState';
import type { WorkflowRunListRow } from '@/sync/store/domains/workflowRuns';
import { useStorage } from '@/sync/domains/state/storageStore';
import { addSessionListSourceKindCounts, type SessionListConditionValueCountRequest, type SessionListConditionValueCounts } from '@/sync/domains/session/listing/sessionListConditionValueCounts';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { compileSessionListTitleSearch } from './sessionListFilters';
import type { SessionListViewFilters } from './search/sessionListViewFilters';
import { SESSION_LIST_GROUP_ROW_PROPS } from './SessionListGroup';
import { SessionListViewEmptyState } from './SessionListViewEmptyState';
import { useSessionRowActivityAge } from './row/SessionRowActivityTime';
import { readWorkKindLabel } from './search/sessionListFilterEditorModel';
import type { SessionListViewFilterController } from './search/useSessionListViewFilterController';
import type { MixedWorkVirtualizedRows, SessionListVirtualizedNode } from './sessionListVirtualizedNodes';
import type { MyWorkSourceState, MyWorkUnboundHome, QualifiedMyWorkReview } from './useMyWorkSources';

type RunRow = Extract<SessionListIndexItem, { type: 'workflow_run' }>;
type ReviewRunHref = ReturnType<typeof createWorkflowRunListRowRoute>;
type ReviewEntry = Readonly<{ review: QualifiedMyWorkReview } & (
    { run: null } | { run: RunRow; runHref: ReviewRunHref }
)>;

const styles = StyleSheet.create((theme) => ({
    // The age's role in this list, as the Session and Discussion rows beside it draw theirs.
    age: { ...Typography.variant('micro'), ...HAPPIER_META_COLUMN_STYLE, color: theme.colors.text.tertiary },
}));

const DiscussionWorkRow = React.memo(function DiscussionWorkRow(props: Readonly<{
    discussion: Extract<MyWorkSourceState, { kind: 'discussions' }>['snapshot']['items'][number];
    scope: ServerAccountScope;
    showKindMark: boolean;
}>) {
    const router = useRouter();
    const href = buildDiscussionRouteHref({ target: { kind: 'discussion',
        address: { serverId: props.scope.serverId }, discussionId: props.discussion.id } });
    const open = React.useCallback(() => router.push(href as never), [href, router]);
    return <DiscussionRow discussion={props.discussion} viewerAccountId={props.scope.accountId} serverId={props.scope.serverId}
        geometry="column" showKindMark={props.showKindMark} attentionReason={null} attentionType={null} href={href} onOpenDiscussion={open} />;
});

const ReviewWorkRow = React.memo(function ReviewWorkRow({ review, runHref, showKindMark }: Readonly<{
    review: QualifiedMyWorkReview;
    runHref: ReviewRunHref | null;
    showKindMark: boolean;
}>) {
    const router = useRouter();
    const { item, scope } = review;
    const waits = useReviewWaits(scope)(item);
    const title = review.openedTitle || t('detailsSurface.review.title');
    const age = useSessionRowActivityAge(item.updatedAt);
    const href = reviewViewRoute(item.reviewId, { serverId: scope.serverId });
    const { markSize, slotSize } = useCompactRowIdentityMetrics();
    return <WorkspaceDestinationRow href={href} entityTitle={title} entityItem={{ kind: 'artifact', scope, artifactId: item.reviewId }}>
        <Item {...SESSION_LIST_GROUP_ROW_PROPS} testID={`my-work-review:${item.reviewId}`} title={title} density="compact" showDivider={false} showChevron={false}
            iconBoxSize={slotSize}
            icon={showKindMark ? <View testID={`my-work-review:${item.reviewId}:kind-mark`}>
                <Icon name="check-square" size={markSize} />
            </View> : undefined}
            subtitle={reviewRowFact(item, waits) ? <ReviewRowFactText item={item} waits={waits} suffix={reviewSubjectLabel(item.subjectKind)} /> : reviewSubjectLabel(item.subjectKind)}
            detail={age} detailStyle={styles.age} detailTestID={`my-work-review:${item.reviewId}:age`}
            onPress={() => router.push(href as never)}
            rightElementOutsidePressable
            rightElement={runHref ? <TextLinkButton label={t('sessionsList.filtersShowRuns')}
                onPress={() => router.push(runHref as never)} /> : undefined}
        />
    </WorkspaceDestinationRow>;
});

/** Whether a mixed source has not yet given its first answer: the list then shows its one loading scene. */
export function isMyWorkFirstAnswerPending(sources: readonly MyWorkSourceState[]): boolean {
    return sources.some(state => sourcePresentation(state).kind === 'initial_loading');
}

function sourcePresentation(state: MyWorkSourceState): SessionListQueryPresentation {
    const snapshot = state.snapshot;
    if (snapshot.status === 'idle' || snapshot.status === 'loading') {
        return snapshot.items?.length ? { kind: 'refreshing', retainedRows: true } : { kind: 'initial_loading' };
    }
    if (snapshot.status === 'refreshing' || snapshot.status === 'loading_more') return { kind: 'refreshing', retainedRows: true };
    if (snapshot.status === 'offline') return { kind: 'partial', unavailableHomes: [{ serverId: state.source.binding.serverId, reason: 'offline' }] };
    if (snapshot.status !== 'ready') return { kind: 'error', retainedRows: Boolean(snapshot.items?.length) };
    if (state.kind === 'discussions') {
        if (state.snapshot.incomplete && !state.snapshot.nextCursor) return { kind: 'partial', unavailableHomes: [] };
        return { kind: 'ready', complete: state.snapshot.nextCursor === null };
    }
    return { kind: 'ready', complete: state.snapshot.cursor === null };
}

const NO_REVIEW_TITLES = Object.freeze([] as const);

export function useMyWorkSourceProjection(input: Readonly<{
    sources: readonly MyWorkSourceState[];
    reviews: readonly QualifiedMyWorkReview[];
    unboundHomes: ReadonlyMap<string, MyWorkUnboundHome>;
    filters: SessionListViewFilters;
    savedFilter?: SessionListFilterV1;
    counts?: SessionListConditionValueCounts;
    countRequest?: SessionListConditionValueCountRequest;
}>) {
    const { sources, reviews, unboundHomes, filters, savedFilter, counts, countRequest } = input;
    const titleScope = React.useMemo(() => reviews.length
        ? { profileScope: true as const, artifacts: reviews.map(review => review.item.reviewId) }
        : { artifacts: NO_REVIEW_TITLES }, [reviews]);
    const titles = useStorage(useShallow(state => reviews.length ? reviews.map(review => {
        const activeTitle = areServerAccountScopesEqual(state.profileScope, review.scope)
            ? readArtifactTitleProjection(state, review.scope, review.item.reviewId)
            : undefined;
        return activeTitle === undefined ? review.openedTitle : activeTitle;
    }) : NO_REVIEW_TITLES), titleScope);
    const matchTitle = React.useMemo(() => compileSessionListTitleSearch(filters.searchQuery), [filters.searchQuery]);

    const matches = React.useMemo(() => {
        const { searchQuery: _searchQuery, ...selection } = filters;
        const matchCondition = compileSessionListFilterV1(selection);
        const matchSaved = savedFilter ? compileSessionListFilterV1(savedFilter) : undefined;
        return (facts: SessionListFilterFactsV1, title: string | null | undefined) =>
            matchTitle(title) && matchCondition(facts) === 'match' && (!matchSaved || matchSaved(facts) === 'match');
    }, [filters, matchTitle, savedFilter]);

    const discussions = React.useMemo(() => sources.flatMap(state => {
        if (state.kind !== 'discussions') return [];
        const { serverId, scope } = state.source.binding;
        const items = state.snapshot.items.filter(item => matches({
            kind: 'discussion', serverId, owner: { serverId, accountId: item.ownerAccountId },
            updatedAt: item.latestMessage.createdAt, attentionRequired: item.unreadMentionCount > 0,
        }, item.title));
        return [{ scope, items }];
    }), [matches, sources]);

    const visibleReviews = React.useMemo(() => reviews.flatMap((review, index) => {
        const openedTitle = titles[index];
        return matches({
            kind: 'review', serverId: review.serverId, updatedAt: review.item.updatedAt,
            attentionRequired: review.item.needsYou.needsYou,
        }, openedTitle) ? [{ ...review, openedTitle }] : [];
    }), [matches, reviews, titles]);

    const conditionValueCounts = React.useMemo(() => {
        if (countRequest?.fieldId !== 'show' || unboundHomes.size > 0) return counts;
        const discussionSources = sources.filter(state => state.kind === 'discussions');
        const reviewSources = sources.filter(state => state.kind === 'reviews');
        return addSessionListSourceKindCounts(countRequest, counts, {
            ...(discussionSources.length && discussionSources.every(({ snapshot }) =>
                snapshot.status === 'ready' && !snapshot.incomplete && snapshot.nextCursor === null)
                ? { discussions: discussions.reduce((total, { items }) => total + items.length, 0) } : {}),
            ...(reviewSources.length && reviewSources.every(({ snapshot }) =>
                snapshot.status === 'ready' && !snapshot.stale && snapshot.cursor === null)
                && (matchTitle(undefined) || titles.every(title => title != null))
                ? { reviews: visibleReviews.length } : {}),
        });
    }, [countRequest, counts, discussions, matchTitle, sources, titles, unboundHomes, visibleReviews]);
    return { discussions, reviews: visibleReviews, conditionValueCounts };
}

export function projectMyWorkReviewLinks(
    index: VisibleSessionListPaneState['visibleSessionListIndex'],
    reviews: readonly QualifiedMyWorkReview[],
    active: VisibleSessionListPaneState['workflowRunWindow'],
    addressed: VisibleSessionListPaneState['addressedWorkflowRunWindows'],
): readonly ReviewEntry[] {
    const joined = joinMyWorkReviewsToRuns(index ?? [], reviews);
    if (!joined.some(({ run }) => run !== null)) return joined.map(({ review }) => ({ review, run: null }));

    const rowsByScope = new Map<string, ReadonlyMap<string, WorkflowRunListRow>>();
    for (const { lifetime, rows } of addressed?.values() ?? []) {
        rowsByScope.set(serverAccountScopeKeySuffix(lifetime.scope), new Map(rows.map(row => [row.id, row])));
    }
    if (active?.accountLifetime) {
        rowsByScope.set(serverAccountScopeKeySuffix(active.accountLifetime.scope), new Map(active.rows.map(row => [row.id, row])));
    }
    return joined.map(({ review, run }) => {
        if (run === null) return { review, run };
        const row = rowsByScope.get(serverAccountScopeKeySuffix(review.scope))?.get(run.runId);
        const runHref = row ? createWorkflowRunListRowRoute(row, run.serverId, review.scope.accountId) : createWorkflowRunRoute(run.runId, run.serverId);
        return { review, run, runHref };
    });
}

export function projectMyWorkSourceEntries(input: Readonly<{
    discussions: ReturnType<typeof useMyWorkSourceProjection>['discussions'];
    reviews: readonly ReviewEntry[];
    showKindMarks: boolean;
}>): MixedWorkVirtualizedRows['entries'] {
    const entries: MixedWorkVirtualizedRows['entries'][number][] = [];
    for (const entry of input.reviews) {
        const { review, run } = entry;
        entries.push({
            node: { kind: 'my_work_source', id: JSON.stringify(['review', review.serverId, review.item.reviewId]),
                sourceRow: <ReviewWorkRow review={review} runHref={entry.run === null ? null : entry.runHref} showKindMark={input.showKindMarks} /> },
            updatedAt: review.item.updatedAt,
            attention: run === null && review.item.needsYou.needsYou,
            replaces: run ? buildSessionListIndexNodeId(run) : undefined,
        });
    }
    for (const { scope, items } of input.discussions) {
        for (const discussion of items) {
            const anchor = discussion.anchor;
            entries.push({
                node: { kind: 'my_work_source', id: JSON.stringify(['discussion', scope.serverId, discussion.id]),
                    sourceRow: <DiscussionWorkRow discussion={discussion} scope={scope} showKindMark={input.showKindMarks} /> },
                updatedAt: discussion.latestMessage.createdAt,
                // A mention is news, not a request: "Needs you" means here what it means in the Inbox.
                attention: false,
                after: anchor?.kind === 'session'
                    ? buildSessionListIndexNodeId({ type: 'session', serverId: scope.serverId, sessionId: anchor.sessionId })
                    : undefined,
            });
        }
    }
    return entries;
}

export function projectMyWorkSourceStatuses(input: Readonly<{
    sources: readonly MyWorkSourceState[];
    unboundHomes: ReadonlyMap<string, MyWorkUnboundHome>;
    controller: Pick<SessionListViewFilterController,
        'filters' | 'defaultFilters' | 'viewContext' | 'includeInactive' | 'resetFilters' | 'setIncludeInactive'>;
    isDataActive: () => boolean;
}>): MixedWorkVirtualizedRows['statuses'] {
    const statuses: SessionListVirtualizedNode[] = [];
    for (const [serverId, resolution] of input.unboundHomes) {
        const id = `my-work-source:home:${serverId}`;
        statuses.push({
            kind: 'my_work_source', id,
            sourceRow: <UnboundSessionHomeScopeCard size="line" resolution={resolution} serverId={serverId} testIDPrefix={id}
                homeLabel={resolveHomeDisplayLabel(getServerProfileById(serverId), serverId)} />,
        });
    }
    for (const state of input.sources) {
        const presentation = sourcePresentation(state);
        const count = state.snapshot.items?.length ?? 0;
        // A kind with nothing to show and nothing to do draws no line: the list's one loading scene, then its one
        // empty scene, speak for it (a first answer still pending is that loading scene, never a skeleton per kind).
        // A line stays only where it names a next step or a change over retained rows.
        if (presentation.kind === 'initial_loading') continue;
        if (presentation.kind === 'ready' && presentation.complete) continue;
        if (presentation.kind === 'refreshing' && count === 0) continue;
        const { binding, retry, loadMore } = state.source;
        const { controller, isDataActive } = input;
        const id = `my-work-source:${state.kind}:${binding.serverId}`;
        const label = [readWorkKindLabel(state.kind, { sessions: '', runs: '' }),
            resolveHomeDisplayLabel(getServerProfileById(binding.serverId), binding.serverId)].join(' · ');
        const status = state.snapshot.status;
        const failure = state.kind === 'reviews' ? state.snapshot.error : null;
        const title = failure
            ? resolveActionExecutionFailureMessage(homeDomainActionFailureFromDomainFailure('reviews.list', failure),
                t('sessionsList.queryRefreshFailedTitle'), { safeToRetry: failure.retryable }) ?? undefined
            : state.kind === 'discussions' && (status === 'locked' || status === 'revoked' || status === 'offline')
                ? readDiscussionListFailureLine(status, state.snapshot.errorCode) : undefined;
        const retryable = failure?.retryable ?? (status === 'locked' || status === 'revoked' ? false : undefined);
        statuses.push({
            kind: 'my_work_source', id,
            sourceRow: <SessionListViewEmptyState source={{ id, label, title, retryable }} presentation={presentation}
                selectedHomeServerIds={[binding.serverId]} filters={controller.filters} defaults={controller.defaultFilters}
                viewContext={controller.viewContext} includeInactive={controller.includeInactive}
                hasHiddenInactiveSessions={false} visibleSessionCount={count}
                onRetry={() => { if (isDataActive() && binding.isCurrent()) fireAndForget(retry(), { tag: 'myWork.retry' }); }}
                onLoadMore={() => { if (isDataActive() && binding.isCurrent()) fireAndForget(loadMore(), { tag: 'myWork.loadMore' }); }}
                onClearFilters={controller.resetFilters} onBrowseAllAccessible={controller.resetFilters}
                onShowInactive={() => controller.setIncludeInactive(true)} />,
        });
    }
    return statuses;
}
