import * as React from 'react';
import type { HomeAdministrationEventV1 } from '@happier-dev/protocol/home/governance';

import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import type { HomeGovernanceQueryOutcome } from '@/sync/ops/home/homeGovernanceActionExecution';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { listHomeAudit } from '@/sync/ops/home/homeGovernanceOperations';
import { applyHomeActivityObservation, getHomeActivityObservation, homeActivityQueryKey } from '@/sync/store/home/governance/homeGovernanceSnapshots';

type HomePagedListStatus = 'loading' | 'refreshing' | 'loading_more' | 'ready';

export type HomePagedList<Row, PageData = undefined> = Readonly<{
    rows: readonly Row[];
    pageData: PageData | undefined;
    status: HomePagedListStatus;
    /**
     * The last read's failure, kept until the Home answers again. The rows already shown stay with it,
     * unless the Home refused this Account outright: then they are withdrawn.
     */
    failure: HomeActionFailure | null;
    /** When the rows shown were read; null before the first answer and for rows carried from an earlier visit. */
    readAt: number | null;
    hasMore: boolean;
    loadMore: () => void;
    reload: () => void;
    refresh: () => void;
}>;

export type HomePage<Row, PageData = undefined> = Readonly<{
    items: readonly Row[];
    nextCursor: string | null;
    pageData?: PageData | undefined;
}>;

type PagedState<Row, PageData = undefined> = Readonly<{
    rows: readonly Row[];
    pageData: PageData | undefined;
    status: HomePagedListStatus;
    failure: HomeActionFailure | null;
    readAt: number | null;
    /** The position the Home last handed back; null once it has no further page. */
    cursor: string | null;
    pages: number;
}>;

const EMPTY: PagedState<never, never> = Object.freeze({
    rows: Object.freeze([]),
    pageData: undefined,
    status: 'loading' as const,
    failure: null,
    readAt: null,
    cursor: null,
    pages: 0,
});

/**
 * One keyset-paged Home read: open or reload from the top, load more from the Home's cursor, or refresh the requested range.
 *
 * A new `key` or a new Account credential starts over (null reads nothing). Answers for a superseded key, a
 * superseded reload or a credential that is no longer current are dropped. `retained` rows (an earlier visit's answer) show while the
 * first read runs; `observe` hears each answer and each withdrawal so their owner can keep them.
 */
export function useHomePagedList<Row, PageData = undefined>(input: Readonly<{
    key: string | null;
    read: (cursor: string | null) => Promise<HomeGovernanceQueryOutcome<HomePage<Row, PageData>>>;
    lifetime?: ServerAccountScopeLifetime | null;
    canRefresh?: () => boolean;
    retained?: readonly Row[];
    observe?: (rows: readonly Row[] | null) => void;
}>): HomePagedList<Row, PageData> {
    const { key, retained, canRefresh } = input;
    // The rows follow the Account's credential, not the reader bound to it: a return visit shows them under the
    // Account's own lifetime before its reader binds, and that hand-over is the same credential, so it reads once.
    const lifetime = input.lifetime ? readServerAccountScopeOwnerLifetime(input.lifetime) : input.lifetime;
    // The latest read and observer; `key` alone decides when a read starts over.
    const readRef = React.useRef(input.read);
    readRef.current = input.read;
    const observeRef = React.useRef(input.observe);
    observeRef.current = input.observe;
    const current = key !== null && (lifetime === undefined || lifetime?.isCurrent() === true);
    const seed = React.useMemo<PagedState<Row, PageData>>(() => retained === undefined ? EMPTY
        : { ...EMPTY, rows: retained, status: 'refreshing' }, [retained]);
    const [sequence, setSequence] = React.useState(() => ({ key, lifetime, state: seed }));
    const state = !current ? EMPTY : sequence.key === key && sequence.lifetime === lifetime ? sequence.state : seed;
    // Answers for a superseded key or a superseded reload must not be applied.
    const generation = React.useRef(0);
    // The position the Home last handed back. A continuation has to read it
    // before the request is composed, so it cannot be taken from inside a state
    // updater: React runs those during the next render, by which time the
    // request would already have been sent without a cursor and would have
    // re-read the first page forever.
    const latest = React.useRef(state);
    const seedRef = React.useRef(seed);
    seedRef.current = seed;
    const publish = React.useCallback((next: PagedState<Row, PageData>) => {
        latest.current = next;
        setSequence({ key, lifetime, state: next });
    }, [key, lifetime]);

    const load = React.useCallback((mode: 'reset' | 'reload' | 'refresh' | 'more') => {
        const refreshAllowed = mode === 'refresh' ? canRefresh : undefined;
        if (!current || refreshAllowed?.() === false) return;
        const previous = latest.current;
        const loadingMore = previous.status === 'loading_more';
        if (mode === 'more' && (previous.cursor === null || loadingMore || previous.status === 'refreshing')) return;
        const run = mode === 'more' ? generation.current : (generation.current += 1);
        // Refresh follows fresh cursors for all the pages the person asked to see, including a pending More.
        const pageCount = mode === 'refresh' ? Math.max(1, previous.pages + (loadingMore ? 1 : 0)) : 1;
        const status = mode === 'more' || (mode === 'refresh' && loadingMore) ? 'loading_more'
            : previous.rows.length > 0 ? 'refreshing' : 'loading';
        publish(mode === 'reset' ? seedRef.current : { ...previous, status, cursor: mode === 'reload' ? null : previous.cursor });

        const read = readRef.current;
        const observe = observeRef.current;
        const readPages = async () => {
            const rows = mode === 'more' ? [...previous.rows] : [];
            let cursor = mode === 'more' ? previous.cursor : null;
            let pageData = mode === 'more' ? previous.pageData : undefined;
            let pages = mode === 'more' ? previous.pages : 0;
            for (let index = 0; index < pageCount; index += 1) {
                const outcome = await read(cursor);
                if (run !== generation.current || (lifetime && !lifetime.isCurrent())) return;
                if (outcome.kind === 'failed') {
                    const withdrawn = isAuthoritativeScopedSnapshotRefusalKind(outcome.failure.kind);
                    if (withdrawn) observe?.(null);
                    publish({ ...(withdrawn ? EMPTY : latest.current), status: 'ready', failure: outcome.failure });
                    return;
                }
                // Keep the requested range (including any pending More) for the next visible refresh.
                if (refreshAllowed?.() === false) return;
                if (pages === 0) pageData = outcome.value.pageData;
                for (const row of outcome.value.items) rows.push(row);
                pages += 1;
                cursor = outcome.value.nextCursor;
                if (cursor === null) break;
            }
            observe?.(rows);
            publish({ rows, pageData, pages, status: 'ready', failure: null, readAt: Date.now(), cursor });
        };
        void readPages();
    }, [canRefresh, current, lifetime, publish]);

    React.useEffect(() => {
        load('reset');
        return () => { generation.current += 1; };
    }, [load]);

    const loadMore = React.useCallback(() => { load('more'); }, [load]);
    const reload = React.useCallback(() => { load('reload'); }, [load]);
    const refresh = React.useCallback(() => { load('refresh'); }, [load]);

    return React.useMemo(() => Object.freeze({
        rows: state.rows,
        pageData: state.pageData,
        status: state.status,
        failure: state.failure,
        readAt: state.readAt,
        hasMore: state.cursor !== null,
        loadMore,
        reload,
        refresh,
    }), [state, loadMore, reload, refresh]);
}

/**
 * The administration audit list for one exact Home, Account and optional person.
 *
 * The governance snapshot supplies the last answer while a new read starts.
 * Its rows are withdrawn on authoritative refusal.
 */
export function useHomeAuditList(input: Readonly<{
    scope: ServerAccountScope; targetId?: string; personal?: boolean; enabled: boolean; lifetime: ServerAccountScopeLifetime | null | undefined;
}>): HomePagedList<HomeAdministrationEventV1> {
    const { scope, targetId, personal, enabled, lifetime } = input;
    const key = homeActivityQueryKey(scope, targetId, personal);
    const current = enabled && (lifetime === undefined || lifetime?.isCurrent() === true);
    return useHomePagedList({
        key: enabled ? key : null,
        lifetime,
        retained: current ? getHomeActivityObservation(key) : undefined,
        read: (cursor) => listHomeAudit({
            scope: { serverId: scope.serverId, accountId: scope.accountId }, cursor, ...(targetId ? { targetId } : {}),
        }),
        observe: (rows) => { if (lifetime) applyHomeActivityObservation(key, lifetime, rows); },
    });
}
