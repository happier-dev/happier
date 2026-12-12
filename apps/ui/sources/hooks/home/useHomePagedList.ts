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
}>;

const EMPTY: PagedState<never, never> = Object.freeze({
    rows: Object.freeze([]),
    pageData: undefined,
    status: 'loading' as const,
    failure: null,
    readAt: null,
    cursor: null,
});

/**
 * One keyset-paged Home read: the first page on open, Load more from the Home's cursor, Reload from the top.
 *
 * A new `key` or a new Account credential starts over (null reads nothing). Answers for a superseded key, a
 * superseded reload or a credential that is no longer current are dropped. `retained` rows (an earlier visit's answer) show while the
 * first read runs; `observe` hears each answer and each withdrawal so their owner can keep them.
 */
export function useHomePagedList<Row, PageData = undefined>(input: Readonly<{
    key: string | null;
    read: (cursor: string | null) => Promise<HomeGovernanceQueryOutcome<HomePage<Row, PageData>>>;
    lifetime?: ServerAccountScopeLifetime | null;
    retained?: readonly Row[];
    observe?: (rows: readonly Row[] | null) => void;
}>): HomePagedList<Row, PageData> {
    const { key, retained } = input;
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

    const load = React.useCallback((mode: 'reset' | 'refresh' | 'more') => {
        if (!current) return;
        const previous = latest.current;
        if (mode === 'more' && (previous.cursor === null || previous.status === 'loading_more')) return;
        const cursor = mode === 'more' ? previous.cursor : null;
        const run = mode === 'more' ? generation.current : (generation.current += 1);
        // A reload starts from the top, so nothing continues the old pages while it runs.
        publish(mode === 'reset' ? seedRef.current
            : mode === 'refresh' ? { ...previous, cursor: null, status: previous.rows.length > 0 ? 'refreshing' : 'loading' }
                : { ...previous, status: 'loading_more' });

        const observe = observeRef.current;
        void readRef.current(cursor).then((outcome) => {
            if (run !== generation.current || (lifetime && !lifetime.isCurrent())) return;
            if (outcome.kind === 'failed') {
                const withdrawn = isAuthoritativeScopedSnapshotRefusalKind(outcome.failure.kind);
                if (withdrawn) observe?.(null);
                publish({ ...(withdrawn ? EMPTY : latest.current), status: 'ready', failure: outcome.failure });
                return;
            }
            const rows = mode === 'more' ? [...previous.rows, ...outcome.value.items] : outcome.value.items;
            observe?.(rows);
            const pageData = mode === 'more' ? previous.pageData : outcome.value.pageData;
            publish({ rows, pageData, status: 'ready', failure: null, readAt: Date.now(), cursor: outcome.value.nextCursor });
        });
    }, [current, lifetime, publish]);

    React.useEffect(() => {
        load('reset');
        return () => { generation.current += 1; };
    }, [load]);

    const loadMore = React.useCallback(() => { load('more'); }, [load]);
    const reload = React.useCallback(() => { load('refresh'); }, [load]);

    return React.useMemo(() => Object.freeze({
        rows: state.rows,
        pageData: state.pageData,
        status: state.status,
        failure: state.failure,
        readAt: state.readAt,
        hasMore: state.cursor !== null,
        loadMore,
        reload,
    }), [state, loadMore, reload]);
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
