import { SESSION_LIST_PAGE_DEFAULT_LIMIT, SESSION_LIST_PAGE_MAX_LIMIT, type SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';

import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { normalizeSessionAddress, sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { SessionListFetchResult, fetchAndApplySessions } from '@/sync/engine/sessions/sessionSnapshot';
import type { SessionListPageSource } from '@/sync/engine/sessions/sessionHttpCompat';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { classifySessionListFailure, type SessionListQueryFailureReason } from './sessionListFailure';
export type { SessionListQueryFailureReason } from './sessionListFailure';

import { buildSessionListQueryKey } from './sessionListQueryKey';
import {
    canRowWriteChangeSessionListMembership,
    canSessionListOrdinaryPageAnswerQuery,
    isSessionListQueryRowPlaceable,
    resolveSessionListQueryRowMembership,
    type SessionListRowMembershipFacets,
    type SessionListRowPlacementFacts,
} from './sessionListQuerySelection';
export { canSessionListOrdinaryPageAnswerQuery };
import { isSessionListQueryHomeCoverageComplete, type SessionListHomeObservation } from './sessionListHomeObservation';
import { isAbortError } from '@/sync/http/abortError';

type SessionListQueryMembershipCoverage = 'complete' | 'partial' | 'retained';

/** One strict-query corpus's applied membership as the store holds it. */
export type SessionListQueryMembership = Readonly<{
    serverId: string;
    accountId: string;
    sessionIds: readonly string[];
    /** In-process coverage of this exact applied corpus; warm rows alone have no frontier. */
    coverage?: SessionListQueryMembershipCoverage;
    /**
     * Restored from this device's warm cache; no page has confirmed it in this process. It renders
     * only as retained (never complete coverage), an applied page always replaces it, and it is not
     * written back, so persisted corpora stay the ones this process actually read.
     */
    lastKnown?: true;
}>;

export type SessionListRowPlacement = Readonly<{
    sessionId: string;
    facts: SessionListRowPlacementFacts;
    archiveChanged?: boolean;
}>;

export type CompleteSessionListQueryCoverage = Readonly<{
    sessionIds?: readonly string[];
    save(sessionIds: readonly string[]): Promise<void>;
}>;

export type SessionListQueryHomeState = Readonly<{
    requestedQueryKey: string;
    appliedQueryKey: string | null;
    addresses: readonly SessionAddress[];
    nextCursor: string | null;
    hasNext: boolean;
    attentionNextCursor: string | null;
    attentionHasNext: boolean;
    phase: 'idle' | 'loading' | 'refreshing' | 'ready' | 'offline' | 'error' | 'not_selected';
    freshnessAt: number | null;
    /** Admitted Home currentness; membership/cursor changes retain this projection. */
    homeObservation: SessionListHomeObservation;
    failureReason: SessionListQueryFailureReason | null;
    failureCode: string | null;
    /** The admitted request that failed; retained cursors do not identify that request. */
    failedOperation?: RequestFamily;
    /**
     * Which request adapter produced the applied membership. A released GET
     * adapter cannot answer the strict query's structural selection, so coverage
     * owners must not read `ready` alone as authoritative for a filtered corpus.
     */
    appliedSourceKind: 'query' | 'ordinary' | null;
    /**
     * Historical rows the Home withheld from this applied membership pending their
     * owner's metadata upgrade (released layout 0). Exhausted cursors with a
     * non-zero count are a read-to-the-end corpus that is still not whole.
     */
    metadataUpgradeRequiredCount?: number;
    membershipUnavailableReason?: SessionListFetchResult['membershipUnavailableReason'];
    selectionUnavailable?: boolean;
}>;

const EMPTY_QUERY_HOME_STATE: SessionListQueryHomeState = {
    requestedQueryKey: '',
    appliedQueryKey: null,
    addresses: [],
    nextCursor: null,
    hasNext: false,
    attentionNextCursor: null,
    attentionHasNext: false,
    phase: 'idle',
    freshnessAt: null,
    homeObservation: { phase: 'idle', lastSuccessAt: null },
    failureReason: null,
    failureCode: null,
    appliedSourceKind: null,
};

export function projectUnmountedSessionListQueryHome(requestedQueryKey: string): SessionListQueryHomeState {
    return { ...EMPTY_QUERY_HOME_STATE, requestedQueryKey, phase: 'not_selected' };
}

export type SessionListQueryDiscoveryRefusal = 'identity_conflict' | 'access_denied';

export function projectSessionListQueryDiscoveryRefusal(
    requestedQueryKey: string,
    refusal: SessionListQueryDiscoveryRefusal,
): SessionListQueryHomeState {
    return {
        ...EMPTY_QUERY_HOME_STATE,
        requestedQueryKey,
        phase: 'error',
        homeObservation: { phase: 'error', lastSuccessAt: null },
        failureReason: refusal,
        failureCode: refusal,
    };
}

/**
 * Canonical list membership this page belongs to. Ordinary and archived GET pages
 * and the strict query are request adapters over one per-Home pagination owner, not
 * competing cursor states, so the store keeps labelling each corpus correctly.
 */
export type SessionListPageMembership = 'ordinary' | 'archived' | 'query' | 'rowOnly';

/**
 * Released GET listing for one corpus, used when filtered listing is unavailable on
 * that Home. It is selected up front from the Home's feature decision — it is never
 * a fallback after a strict query request fails.
 */
export type SessionListOrdinaryPageAdapter = Readonly<{
    path: string;
    allowV1Fallback: boolean;
    membership: Exclude<SessionListPageMembership, 'query' | 'rowOnly'>;
}>;

export type SessionListQueryPageRequest = Readonly<{
    source: SessionListPageSource;
    membership: SessionListPageMembership;
    /** Settle summaries from the page alone, or allow exact reads when the predicate requires them. */
    hydration?: 'inline' | 'required';
    /** Client-only selection: null is unreadable; metadata_required demands the existing full owner loader. */
    selectSession?: SessionListPageSelection;
    candidateStartedBy?: Parameters<typeof fetchAndApplySessions>[0]['candidateStartedBy'];
    limit?: number;
    cursor?: string | null;
    attentionCursor?: string | null;
    signal: AbortSignal;
}>;

/**
 * The one mapping from a page's declared hydration to the snapshot producer's demand. A page that
 * declares nothing demands only the rows shown; `required` demands every row's snapshot and awaits it;
 * `inline` settles from the page alone.
 */
export function resolveSessionListQueryPageDemand(hydration: SessionListQueryPageRequest['hydration']): Pick<
    Parameters<typeof fetchAndApplySessions>[0],
    'contentDemand' | 'requiredHydrationSessionIds' | 'awaitSessionListHydration'
> {
    return {
        contentDemand: hydration === 'inline' ? 'list-display' : hydration === 'required' ? 'list-projection' : undefined,
        requiredHydrationSessionIds: hydration ? 'all' : undefined,
        awaitSessionListHydration: hydration !== undefined,
    };
}

export type SessionListPageSelection = (sessionId: string, serverId: string) => boolean | null | 'metadata_required';

export type SessionListQueryHomeController = Readonly<{
    getSnapshot(): SessionListQueryHomeState;
    subscribe(listener: () => void): () => void;
    update(input: ControllerInput): Promise<void>;
    refresh(): Promise<void>;
    /** Retry the failed request, preserving a continuation's exact cursor. */
    retry(): Promise<void>;
    /**
     * Re-read page one after an Account change. `'structural'` (a row-level Session
     * write) replaces only a corpus whose selection can change with that row.
     * Exact row refresh already reconciles content and escalates archive/access changes.
     * `rowFacets` narrows that to the membership inputs the writes can move.
     */
    /**
     * `'structural'` re-reads only a corpus a row write can move; `'recover'` (a transport reconnect)
     * re-reads only a corpus left without a current answer, since the changes catch-up owns the rest.
     */
    invalidate(scope?: 'structural' | 'recover', rowFacets?: SessionListRowMembershipFacets): Promise<void>;
    /**
     * Removes one committed-retired (deleted/revoked) Session from this Home's
     * applied membership. A response already in flight is fenced at the list reader,
     * so the address cannot return until a later read admits it again.
     */
    retire(sessionId: string): void;
    /**
     * Applies freshly read rows in place: inserts a member at its sort position,
     * removes a non-member, and leaves an older row below an unread frontier to
     * paging. Returns false when this query's selection is not decided by row facts.
     */
    place(rows: readonly SessionListRowPlacement[], readSortKey: (sessionId: string) => number | null): boolean;
    /** Incumbent ordinary success remains the fallback until this query has succeeded. */
    observeOrdinaryLastSuccessAt(lastSuccessAt: number | null): void;
    loadNext(): Promise<void>;
    dispose(): void;
}>;

type ControllerInput = Readonly<{
    query: SessionListQueryV1;
    /** Exhaustive consumers apply one exhausted relation; omission preserves progressive pages. */
    readMode?: 'complete';
    selectSession?: SessionListPageSelection;
    /** The consumer reads facts of every row in the corpus, so the page reads each row's snapshot. */
    hydration?: 'required';
    selected: boolean;
    deferRead?: boolean;
    /** `null` means the selected Home's transport ownership is being transferred. */
    online: boolean | null;
    supported?: boolean | null | SessionListQueryDiscoveryRefusal;
    /**
     * Secondary consumers may retain the strict query's exact membership in
     * this controller while sharing only hydrated rows with the store. That
     * keeps them from replacing the mounted Sessions filter's membership.
     */
    queryMembership?: Extract<SessionListPageMembership, 'query' | 'rowOnly'>;
    /** Released GET adapter for this corpus when the Home cannot serve the strict query. */
    ordinaryAdapter?: SessionListOrdinaryPageAdapter | null;
}>;

type RequestFamily = 'replace' | 'ordinary' | 'attention';

/** The pagination owner's existing non-advancing continuation rule. */
export function isSessionListCursorRepeated(
    requestedCursor: string | null | undefined,
    nextCursor: string | null,
    hasNext: boolean,
): boolean {
    return hasNext && Boolean(requestedCursor) && nextCursor === requestedCursor;
}

type PageRequestPlan = Readonly<{
    source: SessionListPageSource;
    membership: SessionListPageMembership;
    supportsAttentionContinuation: boolean;
}>;

/**
 * Single admission owner for one Home's page request.
 *
 * The strict query stays admitted only by `supported === true`; a Home that cannot
 * serve it runs its configured released GET adapter instead. Nothing here turns a
 * failed or unsupported query into a semantically different GET result: the adapter
 * is chosen from the Home's feature decision before any request is issued.
 */
function resolvePageRequestPlan(input: ControllerInput | null): PageRequestPlan | null {
    if (!input || !input.selected || input.deferRead || !input.online) return null;
    if (input.supported === true) {
        return {
            source: { kind: 'query', body: stripCursorState(input.query), allowV1Fallback: false },
            membership: input.queryMembership ?? 'query',
            supportsAttentionContinuation: true,
        };
    }
    if (input.supported === false && input.ordinaryAdapter) {
        return {
            source: {
                kind: 'ordinary',
                path: input.ordinaryAdapter.path,
                allowV1Fallback: input.ordinaryAdapter.allowV1Fallback,
            },
            membership: input.queryMembership === 'rowOnly' ? 'rowOnly' : input.ordinaryAdapter.membership,
            supportsAttentionContinuation: false,
        };
    }
    return null;
}

/**
 * Normalization removes only the cursor fields: this controller owns which page
 * of the corpus is being requested. The caller's validated `limit` owns the
 * visible page size; a short-page continuation asks for its remaining rows
 * without changing the corpus identity or the caller's page policy.
 */
function stripCursorState(query: SessionListQueryV1): SessionListQueryV1 {
    const { cursor: _cursor, attentionCursor: _attentionCursor, ...base } = query;
    return base;
}

function appendAddresses(
    current: readonly SessionAddress[],
    serverId: string,
    sessionIds: readonly string[],
    previous?: readonly SessionAddress[],
): readonly SessionAddress[] {
    const next = [...current];
    const seen = new Set(current.map(sessionAddressKey));
    const previousByKey = previous ? new Map(previous.map(address => [sessionAddressKey(address), address])) : null;
    for (const sessionId of sessionIds) {
        const address = normalizeSessionAddress(serverId, sessionId);
        if (!address) continue;
        const key = sessionAddressKey(address);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(previousByKey?.get(key) ?? address);
    }
    if (previous && previous.length === next.length && next.every((address, index) => address === previous[index])) return previous;
    return next.length === current.length ? current : next;
}

export function createSessionListQueryHomeController(params: Readonly<{
    serverId: string;
    fetchPage(request: SessionListQueryPageRequest): Promise<SessionListFetchResult>;
    readCorpusRevision?(): string;
    openCompleteQueryCoverage?(input: Readonly<{
        query: SessionListQueryV1;
        queryKey: string;
        restore: boolean;
        signal: AbortSignal;
    }>): Promise<CompleteSessionListQueryCoverage | null>;
    /**
     * Receives changes to applied membership and coverage (`null` when access denial
     * withdraws it). The store is the rendered owner; this controller keeps only the
     * request and cursor lifecycle.
     */
    commitMembership?(queryKey: string, sessionIds: readonly string[] | null, coverage?: SessionListQueryMembershipCoverage): void;
    now?: () => number;
}>): SessionListQueryHomeController {
    const serverId = params.serverId.trim();
    if (!serverId) {
        throw new Error('Session list query controller requires a Home id');
    }
    const now = params.now ?? Date.now;
    const listeners = new Set<() => void>();
    let input: ControllerInput | null = null;
    let disposed = false;
    let revision = 0;
    let activeAbortController: AbortController | null = null;
    let inFlight: Promise<void> | null = null;
    let refreshQueued = false;
    let ordinaryLastSuccessAt: number | null = null;
    let coveredCorpus: Readonly<{ revision: string; membership: PageRequestPlan['membership'] }> | null = null;
    /**
     * A corpus that was current when its transport dropped. The changes catch-up and
     * presence placement deliver what changed while away, so a reconnect re-reads the
     * corpus only when a change reached it while it could not read (`missed`).
     */
    let offlineHold: { queryKey: string; membership: PageRequestPlan['membership']; missed: boolean } | null = null;
    /**
     * Row placements that landed while a page read was in flight. The read may have been
     * answered before those rows changed, so its published membership re-applies them
     * (latest placement per Session wins) instead of resurrecting a row that already left.
     */
    let placementsDuringRead: Map<string, Readonly<{ facts: SessionListRowPlacementFacts; readSortKey: (sessionId: string) => number | null }>> | null = null;
    let committedIds: readonly string[] = [];
    let committedCoverage: SessionListQueryMembershipCoverage | undefined;
    let state = EMPTY_QUERY_HOME_STATE;

    /**
     * Query identity is derived here, never accepted from a caller: two callers
     * cannot disagree about which corpus a page belongs to.
     */
    const deriveQueryKey = (candidate: ControllerInput): string => (
        buildSessionListQueryKey(serverId, candidate.query)
    );

    const publish = (next: SessionListQueryHomeState): void => {
        if (disposed) return;
        const lastSuccessAt = typeof next.freshnessAt === 'number' && Number.isFinite(next.freshnessAt)
            ? next.freshnessAt : ordinaryLastSuccessAt;
        // Membership and lifecycle have distinct consumers. Admit a new currentness
        // fact only when its producing phase or success time actually changes.
        const homeObservation = state.homeObservation.phase === next.phase
            && state.homeObservation.lastSuccessAt === lastSuccessAt
            ? state.homeObservation
            : { phase: next.phase, lastSuccessAt };
        if (next === state && homeObservation === state.homeObservation) return;
        const previous = state;
        state = next.homeObservation === homeObservation ? next : { ...next, homeObservation };
        if (params.commitMembership && input?.queryMembership !== 'rowOnly') {
            if (next.appliedQueryKey) {
                const differentCorpus = next.appliedQueryKey !== previous.appliedQueryKey;
                const differentMembers = differentCorpus || next.addresses !== previous.addresses;
                const current = next.phase === 'ready' && next.requestedQueryKey === next.appliedQueryKey;
                const exhausted = isSessionListQueryHomeCoverageComplete({
                    state: next, requestedQueryKey: next.appliedQueryKey, acceptRetained: true,
                    query: next.requestedQueryKey === next.appliedQueryKey ? input?.query : undefined,
                });
                const coverage = exhausted ? current ? 'complete' : 'retained' : 'partial';
                if (differentMembers) committedIds = next.addresses.map(address => address.sessionId);
                if (differentMembers || coverage !== committedCoverage) {
                    committedCoverage = coverage;
                    params.commitMembership(next.appliedQueryKey, committedIds, coverage);
                }
            } else if (previous.appliedQueryKey) {
                committedIds = [];
                committedCoverage = undefined;
                params.commitMembership(previous.appliedQueryKey, null);
            }
        }
        for (const listener of listeners) listener();
    };

    /**
     * Publish an unavailable phase (not selected, support loading, unsupported,
     * transferring, offline) only when it changes what subscribers can observe.
     * Surfaces re-apply their input on every socket or machine-status change; a
     * fresh but equal state object would re-render every list consumer each time.
     */
    const publishPhase = (
        requestedQueryKey: string,
        phase: SessionListQueryHomeState['phase'],
        failureReason: SessionListQueryHomeState['failureReason'] = null,
        failureCode: SessionListQueryHomeState['failureCode'] = null,
    ): void => {
        if (
            state.requestedQueryKey === requestedQueryKey
            && state.phase === phase
            && state.failureReason === failureReason
            && state.failureCode === failureCode
            && state.failedOperation === undefined
        ) return;
        publish({ ...state, requestedQueryKey, phase, failureReason, failureCode, failedOperation: undefined });
    };

    const isRequestCurrent = (requestRevision: number, signal: AbortSignal): boolean => (
        !disposed
        && revision === requestRevision
        && !signal.aborted
        && resolvePageRequestPlan(input) !== null
    );

    /** Place decided rows into `addresses` by server order; cursors say which pages are unread. */
    const placeRows = (
        query: SessionListQueryV1,
        current: readonly SessionAddress[],
        rows: readonly SessionListRowPlacement[],
        readSortKey: (sessionId: string) => number | null,
        cursors: Readonly<{ hasNext: boolean; attentionHasNext: boolean }>,
    ): readonly SessionAddress[] => {
        const placementBySessionId = new Map(rows.map(row => [row.sessionId, row.facts]));
        const sortKeyOf = (sessionId: string) => placementBySessionId.get(sessionId)?.sortKey ?? readSortKey(sessionId);
        let addresses = current;
        for (const { sessionId, facts } of rows) {
            const member = resolveSessionListQueryRowMembership(query, facts);
            const index = addresses.findIndex(address => address.sessionId === sessionId);
            const loaded = index >= 0;
            if (loaded) addresses = addresses.filter(address => address.sessionId !== sessionId);
            if (!member || (input?.selectSession && input.selectSession(sessionId, serverId) !== true)) continue;
            const address = loaded ? current.find(other => other.sessionId === sessionId)! : normalizeSessionAddress(serverId, sessionId);
            if (!address) continue;
            // Server order: sort key descending, then id descending.
            const position = addresses.findIndex(other => {
                const otherKey = sortKeyOf(other.sessionId);
                return otherKey === null || otherKey < facts.sortKey
                    || (otherKey === facts.sortKey && other.sessionId < sessionId);
            });
            if (position >= 0) addresses = [...addresses.slice(0, position), address, ...addresses.slice(position)];
            // Older than every loaded row: a loaded member stays last; an unloaded
            // one belongs to an unread page. An active-storage first page carries
            // every pinned member, and an includeAttention one every attention row
            // (while its attention partition is fully read), ahead of the window.
            else if (loaded || (!cursors.hasNext && !cursors.attentionHasNext)
                || (query.storage === 'active' && facts.pinned)
                || (query.includeAttention === true && facts.needsAttention && !cursors.attentionHasNext)) {
                addresses = [...addresses, address];
            }
        }
        const unchanged = addresses.length === current.length
            && addresses.every((address, index) => address === current[index]);
        return unchanged ? current : addresses;
    };

    const startPage = (family: RequestFamily): Promise<void> => {
        if (disposed) return Promise.resolve();
        const plan = resolvePageRequestPlan(input);
        if (!plan || !input) return Promise.resolve();
        if (family === 'attention' && !plan.supportsAttentionContinuation) return Promise.resolve();
        if (family !== 'replace' && inFlight) return inFlight;

        const requestInput = input;
        const requestQueryKey = deriveQueryKey(requestInput);
        const requestRevision = family === 'replace' ? ++revision : revision;
        if (family === 'replace') {
            activeAbortController?.abort('session-list-query-replaced');
        }
        const abortController = new AbortController();
        activeAbortController = abortController;
        const placements: NonNullable<typeof placementsDuringRead> = new Map();
        placementsDuringRead = placements;
        let operation = family;
        let requestedCursor = family === 'ordinary' ? state.nextCursor : null;
        let requestedAttentionCursor = family === 'attention' ? state.attentionNextCursor : null;
        const complete = requestInput.readMode === 'complete' && family === 'replace';
        // An exhaustive compact read must cross every cursor before it can publish.
        const requestedLimit = requestInput.query.limit
            ?? (complete && plan.source.kind === 'query' && !requestInput.selectSession ? SESSION_LIST_PAGE_MAX_LIMIT : undefined);

        publish({
            ...state,
            requestedQueryKey: requestQueryKey,
            phase: family === 'replace'
                ? (state.addresses.length > 0 ? 'refreshing' : 'loading')
                : 'loading',
            failureReason: null,
            failureCode: null,
            failedOperation: undefined,
        });

        let promise: Promise<void> | undefined;
        promise = (async () => {
            try {
                const followCoverage = complete && plan.source.kind === 'query' && plan.membership === 'rowOnly'
                    && requestInput.query.accountFollowCandidates === true && isSessionListQueryRowPlaceable(requestInput.query);
                const coverage = followCoverage
                    ? await params.openCompleteQueryCoverage?.({
                        query: requestInput.query,
                        queryKey: requestQueryKey,
                        // Even a mounted corpus can recover through its existing Changes witness.
                        restore: true,
                        signal: abortController.signal,
                    })
                    : null;
                if (!isRequestCurrent(requestRevision, abortController.signal)) return;
                if (coverage?.sessionIds) {
                    const addresses = appendAddresses([], serverId, coverage.sessionIds, state.addresses);
                    publish({ ...state, addresses, appliedQueryKey: requestQueryKey, appliedSourceKind: 'query',
                        nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
                        metadataUpgradeRequiredCount: 0, membershipUnavailableReason: undefined, selectionUnavailable: false,
                        phase: 'ready', freshnessAt: now(), failureReason: null, failureCode: null, failedOperation: undefined });
                    await coverage.save(addresses.map(address => address.sessionId));
                    return;
                }
                const completePages: Pick<SessionListFetchResult, 'sessionIds' | 'isSessionCurrent'>[] = [];
                const pageIds = new Set<string>();
                let metadataUpgradeRequiredCount = 0;
                let membershipUnavailableReason: SessionListFetchResult['membershipUnavailableReason'];
                let selectionUnavailable = false;
                let nextCursor: string | null = null;
                let hasNext = false;
                let attentionNextCursor: string | null = null;
                let attentionHasNext = false;
                let readOrdinary = false;
                let readAttention = false;
                const pageLimit = requestedLimit ?? SESSION_LIST_PAGE_DEFAULT_LIMIT;
                if (followCoverage) {
                    console.warn('[sync] Coverage miss → full read.', { owner: 'activity-follow' });
                    syncPerformanceTelemetry.recordAppPhase('session-follow-coverage-miss');
                    syncPerformanceTelemetry.recordAppPhase('session-follow-full-walk');
                }
                while (true) {
                    if (!isRequestCurrent(requestRevision, abortController.signal)) return;
                    const result = await params.fetchPage({
                        source: plan.source,
                        membership: plan.membership,
                        ...(requestInput.selectSession ? { selectSession: requestInput.selectSession } : {}),
                        ...(requestInput.selectSession || requestInput.hydration ? { hydration: 'required' as const } : {}),
                        ...(!complete && plan.source.kind === 'query'
                            ? { limit: pageLimit - pageIds.size }
                            : requestedLimit !== undefined
                            ? { limit: requestedLimit }
                            : {}),
                        ...(operation === 'ordinary' ? { cursor: requestedCursor } : {}),
                        ...(operation === 'attention' ? { attentionCursor: requestedAttentionCursor } : {}),
                        signal: abortController.signal,
                    });
                    if (!isRequestCurrent(requestRevision, abortController.signal)) return;
                    if (!result.current) {
                        publish({ ...state, phase: 'offline', failureReason: null, failureCode: null });
                        return;
                    }

                    const repeatedOrdinaryCursor = operation === 'ordinary'
                        && isSessionListCursorRepeated(requestedCursor, result.nextCursor, result.hasNext);
                    const repeatedAttentionCursor = operation === 'attention'
                        && isSessionListCursorRepeated(requestedAttentionCursor, result.attentionNextCursor, result.attentionHasNext);
                    const missingCompleteCursor = complete && ((operation !== 'attention' && result.hasNext && !result.nextCursor)
                        || (operation !== 'ordinary' && plan.supportsAttentionContinuation && result.attentionHasNext && !result.attentionNextCursor));

                    if (repeatedOrdinaryCursor || repeatedAttentionCursor || missingCompleteCursor) {
                        publish({
                            ...state,
                            ...(!complete ? {
                                appliedQueryKey: requestQueryKey,
                                appliedSourceKind: plan.source.kind,
                                addresses: appendAddresses(family === 'replace' ? [] : state.addresses, serverId,
                                    result.sessionIds.filter(sessionId => result.isSessionCurrent?.(sessionId) !== false)),
                                ...(repeatedOrdinaryCursor ? { nextCursor: null, hasNext: false } : {}),
                                ...(repeatedAttentionCursor ? { attentionNextCursor: null, attentionHasNext: false } : {}),
                            } : {}),
                            phase: 'error',
                            failureReason: 'cursor_not_advancing',
                            failureCode: 'cursor_not_advancing',
                            // The non-advancing cursor was withdrawn; only a replacement can recover.
                            failedOperation: undefined,
                        });
                        return;
                    }

                    if (operation !== 'attention') {
                        readOrdinary = true;
                        nextCursor = result.nextCursor;
                        hasNext = result.hasNext;
                    }
                    if (operation !== 'ordinary') {
                        readAttention = true;
                        attentionNextCursor = result.attentionNextCursor;
                        attentionHasNext = complete ? plan.supportsAttentionContinuation && result.attentionHasNext : result.attentionHasNext;
                    }
                    completePages.push({ sessionIds: result.sessionIds, isSessionCurrent: result.isSessionCurrent });
                    for (const id of result.sessionIds) {
                        if (result.isSessionCurrent?.(id) !== false) pageIds.add(id);
                    }
                    metadataUpgradeRequiredCount += result.metadataUpgradeRequiredCount ?? 0;
                    membershipUnavailableReason ??= result.membershipUnavailableReason;
                    selectionUnavailable ||= result.selectionUnavailable === true;
                    if (complete) {
                        if (hasNext && nextCursor) {
                            operation = 'ordinary';
                            requestedCursor = nextCursor;
                            continue;
                        }
                        if (attentionHasNext && attentionNextCursor) {
                            operation = 'attention';
                            requestedAttentionCursor = attentionNextCursor;
                            continue;
                        }
                    }
                    // A progressive read is one candidate window per demand (P03 ORCH ruling 2026-12-01). Server
                    // admission may leave a window short or empty; both cursors are retained, so the surface
                    // offers more (scroll, Load more, Search older) instead of walking the corpus to fill a page.
                    // Each page's retirement fence stays live until the whole relation commits.
                    // An equal replacement keeps the published membership identity, so a background
                    // refetch never re-publishes unchanged membership to its consumers.
                    const readAddresses = appendAddresses(family === 'replace' ? [] : state.addresses, serverId,
                        completePages.flatMap(page => page.sessionIds.filter(
                            sessionId => page.isSessionCurrent?.(sessionId) !== false)), family === 'replace' ? state.addresses : undefined);
                    const placedRows = [...placements].map(([sessionId, { facts }]) => ({ sessionId, facts }));
                    const lastReadSortKey = [...placements.values()].at(-1)?.readSortKey;
                    const addresses = placedRows.length && lastReadSortKey && isSessionListQueryRowPlaceable(requestInput.query)
                        ? placeRows(requestInput.query, readAddresses, placedRows, lastReadSortKey, {
                            hasNext: readOrdinary ? hasNext : state.hasNext,
                            attentionHasNext: readAttention ? attentionHasNext : state.attentionHasNext,
                        })
                        : readAddresses;
                    publish({
                        ...state,
                        appliedQueryKey: requestQueryKey,
                        appliedSourceKind: plan.source.kind,
                        addresses,
                        metadataUpgradeRequiredCount: complete ? metadataUpgradeRequiredCount
                            : (family === 'replace' ? 0 : state.metadataUpgradeRequiredCount ?? 0) + metadataUpgradeRequiredCount,
                        membershipUnavailableReason: complete ? membershipUnavailableReason
                            : membershipUnavailableReason ?? (family === 'replace' ? undefined : state.membershipUnavailableReason),
                        selectionUnavailable: selectionUnavailable || (family !== 'replace' && state.selectionUnavailable === true),
                        ...(readOrdinary ? {
                            nextCursor,
                            hasNext,
                        } : {}),
                        ...(readAttention ? {
                            attentionNextCursor,
                            attentionHasNext,
                        } : {}),
                        phase: 'ready',
                        freshnessAt: now(),
                        failureReason: null,
                        failureCode: null,
                        failedOperation: undefined,
                    });
                    if (coverage && metadataUpgradeRequiredCount === 0 && !membershipUnavailableReason && !selectionUnavailable) {
                        await coverage.save(addresses.map(address => address.sessionId));
                    }
                    return;
                }
            } catch (error) {
                // fallback: a superseded request cannot publish, and a current failure surfaces as an error state.
                if (!isRequestCurrent(requestRevision, abortController.signal)) return;
                // A lower layer cancelled this still-current read (the snapshot read it superseded): it reads
                // again, and a cancellation never shows as a failure.
                if (isAbortError(error)) {
                    refreshQueued = true;
                    return;
                }
                const failure = classifySessionListFailure(error);
                publish({
                    ...state,
                    ...(failure.reason === 'access_denied' ? {
                        addresses: [],
                        appliedQueryKey: null,
                        appliedSourceKind: null,
                        nextCursor: null,
                        hasNext: false,
                        attentionNextCursor: null,
                        attentionHasNext: false,
                        freshnessAt: null,
                        metadataUpgradeRequiredCount: 0,
                        membershipUnavailableReason: undefined,
                        selectionUnavailable: false,
                    } : {}),
                    phase: 'error',
                    failureReason: failure.reason,
                    failureCode: failure.code,
                    failedOperation: family,
                });
            } finally {
                if (placementsDuringRead === placements) placementsDuringRead = null;
                if (activeAbortController === abortController) {
                    activeAbortController = null;
                }
                if (inFlight === promise) {
                    inFlight = null;
                }
                if (
                    refreshQueued
                    && isRequestCurrent(requestRevision, abortController.signal)
                    && input?.selected === true
                    && input.online === true
                ) {
                    refreshQueued = false;
                    void startPage('replace');
                }
            }
        })();
        inFlight = promise;
        return promise;
    };

    const refresh = (): Promise<void> => {
        if (inFlight) {
            refreshQueued = true;
            const currentRequest = inFlight;
            // The coalesced replacement is installed synchronously in the current request's finally.
            return currentRequest.then(() => inFlight ?? Promise.resolve());
        }
        return startPage('replace');
    };

    const retry = (): Promise<void> => {
        if (inFlight) return inFlight;
        if (state.phase === 'error') {
            if (state.failedOperation === 'ordinary' && state.hasNext && state.nextCursor) return startPage('ordinary');
            if (state.failedOperation === 'attention' && state.attentionHasNext && state.attentionNextCursor) return startPage('attention');
        }
        return refresh();
    };

    return {
        getSnapshot: () => state,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        update: async (nextInput) => {
            if (disposed) return;
            const previousInput = input;
            const previousQueryKey = previousInput ? deriveQueryKey(previousInput) : null;
            const nextQueryKey = deriveQueryKey(nextInput);
            const readModeChanged = previousInput !== null && (previousInput.readMode !== nextInput.readMode
                || previousInput.selectSession !== nextInput.selectSession);
            input = nextInput;
            if (readModeChanged && nextInput.readMode === 'complete') {
                // A progressive prefix cannot become a complete answer merely by changing policy.
                publish({ ...state, addresses: [], appliedQueryKey: null, appliedSourceKind: null,
                    nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
                    freshnessAt: null, metadataUpgradeRequiredCount: 0, membershipUnavailableReason: undefined });
            }
            if (previousQueryKey !== nextQueryKey || readModeChanged || nextInput.online !== true) {
                coveredCorpus = null;
            }
            if (!nextInput.selected || nextInput.deferRead) {
                if (previousInput?.selected) {
                    const previousPlan = resolvePageRequestPlan(previousInput);
                    const corpusRevision = params.readCorpusRevision?.();
                    // Keep the settled strict corpus across cover. No request or
                    // network demand stays active, and a wake can stale the answer.
                    coveredCorpus = previousPlan?.source.kind === 'query' && corpusRevision !== undefined
                        && nextInput.online === true && !nextInput.selectSession
                        && inFlight === null && !refreshQueued && state.phase === 'ready'
                        && state.appliedQueryKey === nextQueryKey && !readModeChanged
                        ? { revision: corpusRevision, membership: previousPlan.membership }
                        : null;
                }
                revision += 1;
                activeAbortController?.abort(nextInput.deferRead ? 'session-list-query-deferred' : 'session-list-query-home-not-selected');
                activeAbortController = null;
                inFlight = null;
                refreshQueued = false;
                publishPhase(nextQueryKey, nextInput.deferRead ? 'idle' : 'not_selected');
                return;
            }
            const discoveryRefusal = typeof nextInput.supported === 'string' ? nextInput.supported : null;
            if (nextInput.online === false && !discoveryRefusal) {
                const previousPlan = resolvePageRequestPlan(previousInput);
                if (previousPlan) {
                    offlineHold = inFlight === null && !refreshQueued && state.phase === 'ready'
                        && state.appliedQueryKey === nextQueryKey && previousQueryKey === nextQueryKey
                        ? { queryKey: nextQueryKey, membership: previousPlan.membership, missed: false }
                        : null;
                } else if (offlineHold && offlineHold.queryKey !== nextQueryKey) {
                    offlineHold = null;
                }
                revision += 1;
                activeAbortController?.abort('session-list-query-home-offline');
                activeAbortController = null;
                inFlight = null;
                // Reconnect owns the next replacement; a queued refresh cannot
                // outlive the transport that was to answer it. Feature discovery
                // may also be unavailable, but that cannot hide a known outage.
                refreshQueued = false;
                publishPhase(nextQueryKey, 'offline');
                return;
            }
            if (discoveryRefusal || nextInput.supported == null) {
                if (discoveryRefusal) coveredCorpus = null;
                revision += 1;
                activeAbortController?.abort('session-list-query-support-loading');
                activeAbortController = null;
                inFlight = null;
                refreshQueued = false;
                if (discoveryRefusal) publishPhase(nextQueryKey, 'error', discoveryRefusal, discoveryRefusal);
                else publishPhase(nextQueryKey, 'idle');
                return;
            }
            // Strict query admission stays exactly `supported === true`. A Home that
            // cannot serve it is unsupported unless this corpus has a released GET
            // adapter configured up front, in which case that adapter is the request
            // source — never a post-failure substitution.
            if (nextInput.supported !== true && !nextInput.ordinaryAdapter) {
                coveredCorpus = null;
                revision += 1;
                activeAbortController?.abort('session-list-query-unsupported');
                activeAbortController = null;
                inFlight = null;
                refreshQueued = false;
                publishPhase(nextQueryKey, 'error', 'unsupported', 'filtered_session_listing_unavailable');
                return;
            }
            if (nextInput.online === null) {
                revision += 1;
                activeAbortController?.abort('session-list-query-home-transferring');
                activeAbortController = null;
                inFlight = null;
                refreshQueued = false;
                publishPhase(nextQueryKey, state.appliedQueryKey === nextQueryKey ? 'refreshing' : 'loading');
                return;
            }
            // An unapplied query may already have settled with a visible failure.
            // Reapplying the same input is not a recovery trigger.
            const queryChanged = previousQueryKey !== nextQueryKey;
            const previousPlan = resolvePageRequestPlan(previousInput);
            const nextPlan = resolvePageRequestPlan(input);
            const covered = coveredCorpus;
            coveredCorpus = null;
            if (covered && nextPlan?.source.kind === 'query'
                && nextPlan.membership === covered.membership
                && params.readCorpusRevision?.() === covered.revision) {
                publishPhase(nextQueryKey, 'ready');
                return;
            }
            const hold = offlineHold;
            offlineHold = null;
            if (hold && previousInput?.online === false && !hold.missed && !queryChanged && !readModeChanged
                && state.appliedQueryKey === nextQueryKey && hold.queryKey === nextQueryKey
                && nextPlan?.membership === hold.membership) {
                publishPhase(nextQueryKey, 'ready');
                return;
            }
            const membershipChanged = previousPlan === null
                || previousPlan.membership !== nextPlan?.membership;
            // The same query re-applied while its page is still in flight is not a new request:
            // restarting it would abort the page that is about to answer, and a surface that
            // re-applies its input on every render would never leave loading.
            const requestAlreadyInFlight = inFlight !== null
                && previousQueryKey === nextQueryKey
                && state.requestedQueryKey === nextQueryKey
                && !membershipChanged
                && !readModeChanged;
            if (requestAlreadyInFlight) {
                await inFlight;
                return;
            }
            if (queryChanged || membershipChanged || readModeChanged) {
                await startPage('replace');
            }
        },
        refresh,
        retry,
        invalidate: (scope, rowFacets) => {
            if (disposed || !input) return Promise.resolve();
            if (!input.selected || input.deferRead) {
                if (scope !== 'recover') coveredCorpus = null;
                return Promise.resolve();
            }
            // An unread page may hold a member a row write reorders into view, so only a
            // fully read corpus narrows the re-read to the inputs the writes can move.
            const fullyRead = !state.hasNext && !state.attentionHasNext;
            if (scope === 'structural'
                && !canRowWriteChangeSessionListMembership(input.query, fullyRead ? rowFacets : undefined)) return Promise.resolve();
            // Row-decided selections are placed from the batch-read row instead (`place`).
            if (scope === 'structural' && isSessionListQueryRowPlaceable(input.query)) return Promise.resolve();
            if (!input.online) {
                // The held corpus could not read this change: the reconnect re-reads it.
                if (offlineHold && scope !== 'recover' && input.online === false) offlineHold.missed = true;
                return Promise.resolve();
            }
            if (scope === 'recover') {
                if (inFlight) {
                    const recoveringRevision = revision;
                    return inFlight.then(() => {
                        // A read started before catch-up can still fail after the Home returns.
                        if (revision === recoveringRevision && !inFlight && state.phase === 'error'
                            && (state.failureReason === 'network' || state.failureReason === 'response')) {
                            return retry();
                        }
                    });
                }
                if (state.phase === 'ready' && state.appliedQueryKey === state.requestedQueryKey) return Promise.resolve();
            }
            return refresh();
        },
        place: (rows, readSortKey) => {
            // A held offline corpus still takes rows read over HTTP (presence recovery).
            if (disposed || !input) return true;
            if (!input.selected || input.deferRead) {
                coveredCorpus = null;
                return true;
            }
            if (!input.online && !(offlineHold && input.online === false)) return true;
            const { query } = input;
            const rowPlaceable = isSessionListQueryRowPlaceable(query);
            if (!rowPlaceable && !rows.some(row => row.archiveChanged)) return false;
            // A moved archive or a Space's manual branch can need the Home's selection answer.
            if (!rowPlaceable || rows.some(({ facts }) => resolveSessionListQueryRowMembership(query, facts) === null)) {
                if (!state.appliedQueryKey) return true;
                // A held offline corpus re-reads on reconnect, as for any change it could not read.
                if (!input.online) { if (offlineHold) offlineHold.missed = true; }
                else void refresh();
                return true;
            }
            if (placementsDuringRead) for (const { sessionId, facts } of rows) {
                placementsDuringRead.delete(sessionId);
                placementsDuringRead.set(sessionId, { facts, readSortKey });
            }
            if (!state.appliedQueryKey) return true;
            if (input.selectSession && rows.some(row => input?.selectSession?.(row.sessionId, serverId) === null)) {
                publish({ ...state, selectionUnavailable: true });
            }
            const addresses = placeRows(query, state.addresses, rows, readSortKey, state);
            if (addresses !== state.addresses) publish({ ...state, addresses });
            return true;
        },
        retire: (sessionIdRaw) => {
            const sessionId = String(sessionIdRaw ?? '').trim();
            if (disposed || !sessionId) return;
            const addresses = state.addresses.filter((address) => address.sessionId !== sessionId);
            if (addresses.length === state.addresses.length) return;
            publish({ ...state, addresses });
        },
        observeOrdinaryLastSuccessAt: (lastSuccessAt) => {
            ordinaryLastSuccessAt = typeof lastSuccessAt === 'number' && Number.isFinite(lastSuccessAt)
                ? lastSuccessAt : null;
            publish(state);
        },
        loadNext: () => {
            if (inFlight) return inFlight;
            if (state.hasNext && state.nextCursor) return startPage('ordinary');
            if (state.attentionHasNext && state.attentionNextCursor) return startPage('attention');
            return Promise.resolve();
        },
        dispose: () => {
            if (disposed) return;
            listeners.clear();
            if (committedCoverage === 'complete') publishPhase(state.requestedQueryKey, 'not_selected');
            disposed = true;
            revision += 1;
            activeAbortController?.abort('session-list-query-controller-disposed');
            activeAbortController = null;
            inFlight = null;
            refreshQueued = false;
        },
    };
}
