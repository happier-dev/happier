import * as React from 'react';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1, type ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { useBooleanSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useActiveGatedExternalStore } from '@/utils/react/activeGatedExternalStore';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    useServerCredentialAccountScopeStates,
    type ServerCredentialAccountScopeBinding,
    type ServerCredentialAccountScopeResolution,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { loadMoreReviews, observeReviewList, refreshReviewList } from '@/sync/engine/reviews/list';
import { MY_WORK_DISCUSSION_LIST_SCOPE, type DiscussionRepositoryListSnapshot } from '@/sync/ops/discussions/discussionRepository';
import { getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { getReviewListSnapshot, reviewListKey, subscribeReviewList, type ReviewListSnapshot } from '@/sync/store/domains/reviews/list';

const REVIEW_QUERY = Object.freeze({ scope: 'myWork', limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 } as const);

type MyWorkSource<Kind, Snapshot> = Readonly<{
    kind: Kind;
    binding: ServerCredentialAccountScopeBinding;
    read: () => Snapshot;
    subscribe: (listener: () => void) => () => void;
    observe: () => () => void;
    retry: () => Promise<unknown>;
    loadMore: () => Promise<unknown>;
}>;
type DiscussionSource = MyWorkSource<'discussions', DiscussionRepositoryListSnapshot>;
type ReviewSource = MyWorkSource<'reviews', ReviewListSnapshot>;
export type MyWorkUnboundHome = Exclude<ServerCredentialAccountScopeResolution, { kind: 'bound' }>;

const NO_UNBOUND_HOMES: ReadonlyMap<string, MyWorkUnboundHome> = new Map();

type SourceState<Kind, Snapshot> = Readonly<{ kind: Kind; source: MyWorkSource<Kind, Snapshot>; snapshot: Snapshot }>;
export type MyWorkSourceState = SourceState<'discussions', DiscussionRepositoryListSnapshot> | SourceState<'reviews', ReviewListSnapshot>;

export type QualifiedMyWorkReview = Readonly<{
    serverId: string;
    workflowRunId: string | null;
    openedTitle?: string | null;
    item: ReviewListResponseV1['items'][number];
    scope: ServerAccountScope;
}>;

function discussionSource(binding: ServerCredentialAccountScopeBinding): DiscussionSource {
    const repository = getDiscussionRepository({
        scope: binding.scope,
        accountLifetime: binding,
        address: { serverId: binding.serverId },
        client: createDiscussionClient({ scope: binding.scope, availability: 'available' }),
    });
    const demand = MY_WORK_DISCUSSION_LIST_SCOPE;
    const read = () => repository.getListSnapshot(demand).lists.active;
    const retry = () => repository.refreshList('active', undefined, demand);
    return {
        kind: 'discussions', binding, read, subscribe: repository.subscribe, retry,
        loadMore: () => repository.loadMoreList('active', undefined, demand),
        observe() {
            const release = repository.mount(demand);
            if (read().status === 'idle') fireAndForget(retry(), { tag: 'myWork.discussions' });
            return release;
        },
    };
}

function reviewSource(binding: ServerCredentialAccountScopeBinding): ReviewSource {
    const scope = binding.scope;
    const key = reviewListKey(scope, REVIEW_QUERY);
    return {
        kind: 'reviews', binding, read: () => getReviewListSnapshot(key),
        subscribe: listener => subscribeReviewList(key, listener),
        observe: () => observeReviewList(scope, REVIEW_QUERY),
        retry: () => refreshReviewList(scope, REVIEW_QUERY),
        loadMore: () => loadMoreReviews(scope, REVIEW_QUERY),
    };
}

function useSelectedSources<Kind, Snapshot>(
    bindings: readonly ServerCredentialAccountScopeBinding[],
    enabled: boolean,
    active: boolean,
    createSource: (binding: ServerCredentialAccountScopeBinding) => MyWorkSource<Kind, Snapshot>,
) {
    const sources = React.useMemo(() => enabled ? bindings.map(createSource) : [], [bindings, createSource, enabled]);
    const store = React.useMemo(() => {
        let held: readonly SourceState<Kind, Snapshot>[] = [];
        return {
            read() {
                const next: SourceState<Kind, Snapshot>[] = [];
                for (const source of sources) {
                    if (!source.binding.isCurrent()) continue;
                    const previous = held[next.length];
                    const snapshot = source.read();
                    next.push(previous?.source === source && previous.snapshot === snapshot
                        ? previous : { kind: source.kind, source, snapshot });
                }
                if (held.length !== next.length || next.some((entry, index) => entry !== held[index])) held = next;
                return held;
            },
            subscribe(listener: () => void) {
                const releases = sources.map(source => source.subscribe(listener));
                return () => { for (const release of releases) release(); };
            },
        };
    }, [sources]);
    const gate = useBooleanSignal(active);
    const snapshots = useActiveGatedExternalStore(gate, store.subscribe, store.read);
    React.useEffect(() => {
        if (!active) return;
        const releases = sources.filter(source => source.binding.isCurrent())
            .map(source => source.observe());
        return () => { for (const release of releases) release(); };
    }, [active, sources]);
    return snapshots;
}

/** My work borrows each selected kind's existing Home list, with summary-only Discussion demand. */
export function useMyWorkSources(serverIds: readonly string[], input: Readonly<{
    active: boolean;
    discussions: boolean;
    reviews: boolean;
}>) {
    const { active, discussions, reviews } = input;
    const homes = useServerCredentialAccountScopeStates(serverIds);
    const { bindings, unboundHomes } = React.useMemo(() => {
        const bindings: ServerCredentialAccountScopeBinding[] = [];
        const unboundHomes = new Map<string, MyWorkUnboundHome>();
        for (const [serverId, { binding, resolution }] of homes) {
            if (binding?.isCurrent()) {
                bindings.push(binding);
            } else {
                unboundHomes.set(serverId, resolution.kind === 'bound' ? { kind: 'resolving' } : resolution);
            }
        }
        return { bindings, unboundHomes };
    }, [homes]);
    const discussionStates = useSelectedSources(bindings, discussions, active, discussionSource);
    const reviewStates = useSelectedSources(bindings, reviews, active, reviewSource);
    const reviewRows = React.useMemo(() => reviewStates.flatMap(({ source: { binding }, snapshot }): QualifiedMyWorkReview[] =>
        (snapshot.items ?? []).map(item => ({ item, workflowRunId: item.workflowRunId ?? null,
            serverId: binding.serverId, scope: binding.scope, openedTitle: snapshot.openedTitles?.get(item.reviewId) }))), [reviewStates]);
    const snapshots = React.useMemo(() => [...discussionStates, ...reviewStates], [discussionStates, reviewStates]);
    return { snapshots, reviewRows, unboundHomes: discussions || reviews ? unboundHomes : NO_UNBOUND_HOMES };
}
