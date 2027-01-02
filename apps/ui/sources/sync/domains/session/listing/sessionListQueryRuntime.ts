import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { readDemoServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { storage, useStorage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import { socketPresentsHomeOnline } from '@/sync/api/session/socketStatusPresentation';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { readHomeAccountReadRevision } from '@/sync/runtime/orchestration/homeAccountChange';
import { sync } from '@/sync/sync';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT, type SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
import type { SessionListFetchResult } from '@/sync/engine/sessions/sessionSnapshot';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import {
    fetchConcurrentSessionListQueryPage,
    getConcurrentSessionListQueryHomeAvailability,
    isConcurrentOrdinarySessionListHome,
    loadNextConcurrentOrdinarySessionListPage,
    readConcurrentOrdinarySessionListLifecycle,
    refreshConcurrentOrdinarySessionList,
    retryConcurrentSessionListQueryHome,
} from '@/sync/runtime/orchestration/concurrentSessionCache';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    retryActiveServerConnection,
} from '@/sync/runtime/orchestration/connectionManager';

import { buildOrdinarySessionListHomeState, type OrdinarySessionListLifecycle } from './ordinarySessionListHomeState';
import { readSessionListHomeObservationForServerId, resolveOrdinarySessionListCoverage } from './sessionListHomeObservation';
import { readSessionListQueryReadEpoch } from './sessionListQueryInvalidation';
import {
    isSessionListCursorRepeated,
    type SessionListQueryHomeState,
    type SessionListQueryPageRequest,
} from './sessionListQueryController';

export type SessionListQueryHomeAvailability = 'online' | 'pending' | 'offline';

function readAppliedSessionListQueryAvailability({
    socketStatus, socketLastConnectedAt, socketLastDisconnectedAt, endpointStatus,
}: Pick<StorageState, 'socketStatus' | 'socketLastConnectedAt' | 'socketLastDisconnectedAt' | 'endpointStatus'>): SessionListQueryHomeAvailability {
    if (socketPresentsHomeOnline(socketStatus)) return 'online';
    if (socketLastConnectedAt != null || socketStatus === 'error'
        || endpointStatus === 'offline' || endpointStatus === 'auth_failed') return 'offline';
    return socketStatus === 'connecting' || socketLastDisconnectedAt == null ? 'pending' : 'offline';
}

export function getSessionListQueryHomeAvailability(
    serverIdRaw: string,
): SessionListQueryHomeAvailability {
    const serverId = String(serverIdRaw ?? '').trim();
    if (!serverId) return 'offline';
    const demo = readDemoServerCredentialAccountScope(serverId);
    if (demo) return demo.kind === 'bound' ? 'online' : 'offline';
    const staged = getActiveServerSnapshot();
    const applied = getAppliedActiveServerSnapshot();
    const runtimeAvailable = isAppliedActiveServerRuntimeAvailable();
    const isApplied = areServerProfileIdentifiersEquivalent(serverId, applied.serverId);
    const hasUnappliedStagedHome = !areServerProfileIdentifiersEquivalent(staged.serverId, applied.serverId);

    // The staged target is withdrawn from the secondary cache before it can own the singleton.
    // That ownership gap is loading, not evidence that the Home is unreachable.
    if (
        hasUnappliedStagedHome
        && areServerProfileIdentifiersEquivalent(serverId, staged.serverId)
    ) {
        return 'pending';
    }
    if (runtimeAvailable && isApplied) {
        return readAppliedSessionListQueryAvailability(storage.getState());
    }
    const concurrentAvailability = getConcurrentSessionListQueryHomeAvailability(serverId);
    if (concurrentAvailability !== 'offline') return concurrentAvailability;
    return 'offline';
}

export function useAppliedSessionListQueryAvailability(): SessionListQueryHomeAvailability {
    return useStorage(readAppliedSessionListQueryAvailability, {
        socketStatus: true, socketLastConnectedAt: true, socketLastDisconnectedAt: true, endpointStatus: true,
    });
}

export function isSessionListQueryHomeOnline(serverIdRaw: string): boolean {
    return getSessionListQueryHomeAvailability(serverIdRaw) === 'online';
}

/**
 * Reads the incumbent ordinary lifecycle without creating a second pagination owner.
 */
export function readOrdinarySessionListLifecycle(serverId: string): OrdinarySessionListLifecycle {
    return resolveOrdinarySessionListHomeOwner(serverId) === 'sync'
        ? sync.readOrdinarySessionListLifecycle()
        : readConcurrentOrdinarySessionListLifecycle(serverId);
}

/** Coverage of the incumbent, unarchived Session list for this exact Home. */
export function readOrdinarySessionListCoverageForHome(serverId: string): 'complete' | 'incomplete' {
    const lifecycle = readOrdinarySessionListLifecycle(serverId);
    const observation = readSessionListHomeObservationForServerId(storage.getState().concurrentSessionListCacheByServerId, serverId);
    return resolveOrdinarySessionListCoverage({
        serverId: lifecycle.serverId,
        hasFetchedSnapshot: lifecycle.hasFetchedSnapshot,
        phase: observation?.phase,
        fetchInFlight: lifecycle.fetchInFlight,
        fetchMoreInFlight: lifecycle.fetchMoreInFlight,
        hasNext: lifecycle.frontier.hasNext,
        attentionHasNext: lifecycle.frontier.attentionHasNext,
        metadataUpgradeRequiredCount: lifecycle.frontier.metadataUpgradeRequiredCount,
    });
}

/**
 * Whether Sync's singleton lifecycle owns this Home's ordinary `/v2/sessions`
 * corpus. It is the same fact that routes a page request to Sync rather than to
 * the concurrent cache, so the filter's ordinary corpus cannot disagree with the
 * transport about which Home Sync is serving.
 */
export function isSyncOwnedOrdinarySessionListHome(serverIdRaw: string): boolean {
    const serverId = String(serverIdRaw ?? '').trim();
    if (!serverId) return false;
    return isAppliedActiveServerRuntimeAvailable()
        && areServerProfileIdentifiersEquivalent(serverId, getAppliedActiveServerSnapshot().serverId);
}

export type OrdinarySessionListHomeOwner = 'sync' | 'concurrent';

/**
 * Which runtime owns this Home's ordinary `/v2/sessions` corpus, if any.
 *
 * One answer for every Home: Sync owns the applied active Home, the concurrent
 * cache owns every other managed Home. A filter whose corpus is ordinary reads
 * the incumbent frontier through this seam rather than mounting a controller
 * that would paginate and `replace` the same membership behind a second cursor.
 */
export function resolveOrdinarySessionListHomeOwner(
    serverIdRaw: string,
): OrdinarySessionListHomeOwner | null {
    const serverId = String(serverIdRaw ?? '').trim();
    if (!serverId) return null;
    if (isSyncOwnedOrdinarySessionListHome(serverId)) return 'sync';
    return isConcurrentOrdinarySessionListHome(serverId) ? 'concurrent' : null;
}

/**
 * The incumbent ordinary frontier for this Home, projected onto the per-Home query
 * state, so one cursor advances and one membership is canonical.
 */
export function readOrdinarySessionListHomeState(input: Readonly<{
    serverId: string;
    requestedQueryKey: string;
    online: boolean | null;
}>): SessionListQueryHomeState {
    const state = storage.getState();
    return buildOrdinarySessionListHomeState({
        serverId: input.serverId,
        requestedQueryKey: input.requestedQueryKey,
        sessionIds: state.ordinarySessionListMembershipByServerId?.[input.serverId] ?? [],
        observation: state.concurrentSessionListCacheByServerId?.[input.serverId]?.listObservation ?? null,
        lifecycle: readOrdinarySessionListLifecycle(input.serverId),
        online: input.online,
        showRefusalWhilePending: input.online === null && isSyncOwnedOrdinarySessionListHome(input.serverId),
    });
}

/** Advance this Home's incumbent ordinary frontier. There is no second cursor to advance. */
export async function loadNextOrdinarySessionListPage(serverIdRaw: string): Promise<void> {
    if (resolveOrdinarySessionListHomeOwner(serverIdRaw) === 'sync') {
        await sync.fetchMoreSessions();
        return;
    }
    await loadNextConcurrentOrdinarySessionListPage(serverIdRaw);
}

/** Replace this Home's ordinary corpus from page one. */
export async function refreshOrdinarySessionList(serverIdRaw: string): Promise<void> {
    if (resolveOrdinarySessionListHomeOwner(serverIdRaw) === 'sync') {
        await sync.refreshSessions();
        return;
    }
    await refreshConcurrentOrdinarySessionList(serverIdRaw);
}

/**
 * Page reads on the wire. Every surface that shows a corpus owns its own controller, so one commit
 * that mounts several of them, or one Account change that refreshes them, asks for the same page
 * together. Those callers share one request. A read that began before the Home's latest invalidation
 * is never shared with a caller that asks after it.
 */
const pageReads = createScopedResolutionSingleFlight<Awaited<ReturnType<typeof readSessionListQueryPageForHome>>>();

/**
 * A strict-query page and a row-only page of one corpus are the same read: the store tells them apart
 * only by whether the page may bootstrap an ordinary list index, which the ordinary owner establishes itself.
 */
function readSharedMembership(membership: SessionListQueryPageRequest['membership']): string {
    return membership === 'query' || membership === 'rowOnly' ? 'corpus' : membership;
}

/** One request per concurrent corpus read; it is aborted only when every caller that wanted it has left. */
export async function fetchSessionListQueryPageForHome(
    serverIdRaw: string,
    page: SessionListQueryPageRequest,
): Promise<SessionListFetchResult> {
    const serverId = String(serverIdRaw ?? '').trim();
    const { selectSession, ...rawPage } = page;
    if (!selectSession) return fetchSharedPage(serverId, rawPage);

    // The private selector never crosses the transport or changes the raw page's
    // shared-read identity. Advance existing cursors until one selected page fills.
    const limit = page.limit ?? (page.source.kind === 'query' ? page.source.body.limit : undefined)
        ?? SESSION_LIST_PAGE_DEFAULT_LIMIT;
    const selected = new Map<string, SessionListFetchResult>();
    let request: SessionListQueryPageRequest = { ...rawPage, hydration: 'required' };
    let selectionUnavailable = false;
    let metadataUpgradeRequiredCount = 0;
    let membershipUnavailableReason: SessionListFetchResult['membershipUnavailableReason'];
    let attentionNextCursor: string | null = null;
    let attentionHasNext = false;
    while (true) {
        throwIfAborted(page.signal);
        const result = await fetchSharedPage(serverId, { ...request, limit: limit - selected.size });
        if (!result.current) return result;
        selectionUnavailable ||= result.selectionUnavailable === true;
        metadataUpgradeRequiredCount += result.metadataUpgradeRequiredCount ?? 0;
        membershipUnavailableReason ??= result.membershipUnavailableReason;
        if (!request.cursor) {
            attentionNextCursor = result.attentionNextCursor;
            attentionHasNext = result.attentionHasNext;
        }
        for (const sessionId of result.sessionIds) {
            if (result.isSessionCurrent?.(sessionId) === false) continue;
            let membership = selectSession(sessionId, serverId);
            if (membership === 'metadata_required') {
                // A compact display can omit a predicate's owner-private identity.
                // Borrow the Session document loader; this demand never opens its transcript.
                await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, hydrateMessages: false, signal: page.signal });
                throwIfAborted(page.signal);
                if (result.isSessionCurrent?.(sessionId) === false) continue;
                membership = selectSession(sessionId, serverId);
            }
            if (membership === null || membership === 'metadata_required') selectionUnavailable = true;
            if (membership === true) selected.set(sessionId, result);
        }
        const attention = Boolean(request.attentionCursor);
        const hasNext = attention ? result.attentionHasNext : result.hasNext;
        const cursor = attention ? result.attentionNextCursor : result.nextCursor;
        if (selected.size >= limit || !hasNext || !cursor) return {
            ...result,
            sessionIds: [...selected.keys()],
            isSessionCurrent: sessionId => selected.get(sessionId)?.isSessionCurrent?.(sessionId) !== false,
            ...(!attention ? { attentionNextCursor, attentionHasNext } : {}),
            selectionUnavailable, metadataUpgradeRequiredCount, membershipUnavailableReason,
        };
        if (isSessionListCursorRepeated(attention ? request.attentionCursor : request.cursor, cursor, hasNext)) {
            throw Object.assign(new Error('Session list cursor did not advance'), { code: 'cursor_not_advancing' });
        }
        request = { ...rawPage, hydration: 'required',
            ...(attention ? { attentionCursor: cursor } : { cursor }) };
    }
}

export function readSessionListQueryCorpusRevision(serverId: string): string {
    return `${readHomeAccountReadRevision(serverId)}:${readSessionListQueryReadEpoch(serverId)}`;
}

function fetchSharedPage(serverId: string, page: SessionListQueryPageRequest) {
    const key = JSON.stringify([
        serverId, readSessionListQueryCorpusRevision(serverId),
        page.source, readSharedMembership(page.membership), page.hydration ?? null, page.candidateStartedBy ?? null,
        page.limit ?? null, page.cursor ?? null, page.attentionCursor ?? null,
    ]);
    return pageReads.run(key, signal => readSessionListQueryPageForHome(serverId, { ...page, signal }), { signal: page.signal });
}

async function readSessionListQueryPageForHome(
    serverId: string,
    page: SessionListQueryPageRequest,
) {
    if (isSyncOwnedOrdinarySessionListHome(serverId)) {
        return sync.fetchSessionListQueryPage(serverId, page);
    }
    return fetchConcurrentSessionListQueryPage(serverId, page);
}

export async function openCompleteSessionListQueryCoverage(serverId: string, accountId: string, input: Readonly<{
    query: SessionListQueryV1;
    queryKey: string;
    restore: boolean;
    signal: AbortSignal;
}>) {
    if (!isSyncOwnedOrdinarySessionListHome(serverId)) return null;
    return sync.openCompleteSessionListQueryCoverage(serverId, accountId, input);
}

/**
 * The query source owns controller refresh; this boundary only restores the
 * exact Home transport that made its query unavailable.
 */
export async function retrySessionListQueryHome(serverIdRaw: string): Promise<void> {
    const serverId = String(serverIdRaw ?? '').trim();
    if (!serverId) return;
    if (isSyncOwnedOrdinarySessionListHome(serverId)) {
        await retryActiveServerConnection();
        return;
    }
    await retryConcurrentSessionListQueryHome(serverId);
}
