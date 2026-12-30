import { withRequestsHeldByAwayMachine } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readPendingRequestMachineReachability } from '@/sync/domains/session/pending/readPendingRequestMachineReachability';
import type { SessionMachineReachability } from '@/sync/domains/machines/reachability/resolveSessionMachineReachability';
import type { Message } from '@happier-dev/session-core/messages';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { Session } from '@/sync/domains/state/storageTypes';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { listPendingSessionRequests, readPendingRequestFactsFromSession, type SessionPendingRequest } from '@/sync/domains/session/pending/listPendingSessionRequests';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotsForAuthority, SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import type { ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { storage } from '@/sync/domains/state/storage';
import { runSessionMessagesPagePipeline } from '@/sync/engine/sessions/sessionMessagesPagePipeline';

export type PendingNavigationDetailsResult =
    | Readonly<{ kind: 'available'; session: Session; machineReachability?: SessionMachineReachability; messages: readonly Message[]; requests: readonly SessionPendingRequest[] }>
    | Readonly<{ kind: 'unavailable'; reason: string }>;

/** Reuses a caller's admitted batched snapshot without a second Session read. */
export async function readPendingNavigationDetailsForAuthority(
    authority: ServerAccountRequestAuthority,
    session: Session,
    options: Readonly<{ signal?: AbortSignal; isCurrent(): boolean }>,
): Promise<PendingNavigationDetailsResult> {
    if (options.signal?.aborted) return { kind: 'unavailable', reason: 'cancelled' };
    const isCurrent = options.isCurrent;
    const unavailableReason = () => options.signal?.aborted ? 'cancelled' : 'scope_changed';
    const request: ServerAccountRequestAuthority['request'] = (path, init, requestOptions) => authority.request(
        path, { ...init, ...(options.signal ? { signal: options.signal } : {}) }, requestOptions,
    );
    const availability = readSessionContentAvailability(session);
    if (!isSessionContentReadable(availability)) {
        return { kind: 'unavailable', reason: availability ?? 'content_unavailable' };
    }

    // Pending state is the cheapest canonical identity source. A full
    // request snapshot avoids transcript paging independent of its size.
    const machineReachability = readPendingRequestMachineReachability(storage.getState(), session, authority.scope.serverId, authority.scope);
    const asking = withRequestsHeldByAwayMachine(session, machineReachability === 'unreachable');
    const stateRequests = listPendingSessionRequests(asking, []);
    const projectedCount = (session.pendingPermissionRequestCount ?? 0) + (session.pendingUserActionRequestCount ?? 0);
    const stateComplete = (stateRequests.length > 0 && stateRequests.length >= projectedCount)
        || (session.metadataLayoutVersion === 1 && projectedCount === 0);
    if (stateComplete) {
        return { kind: 'available', session, machineReachability, messages: [], requests: stateRequests };
    }
    const reduction = createReducer();
    const requestCoverage = readPendingRequestFactsFromSession(session).requestCoverage;
    const messagesById = new Map<string, Message>();
    const received = new Map<string, Map<string, number>>();
    let requests = stateRequests;
    let beforeSeq: number | undefined;
    for (;;) {
        if (!isCurrent()) return { kind: 'unavailable', reason: unavailableReason() };
        const page = await runSessionMessagesPagePipeline({
            sessionId: session.id,
            serverId: authority.scope.serverId,
            purpose: 'older',
            page: {
                direction: 'older', scope: 'all',
                requestPath: buildSessionMessagesPath({ sessionId: session.id, scope: 'all', ...(beforeSeq !== undefined ? { beforeSeq } : {}) }),
                ...(beforeSeq !== undefined ? { beforeSeq } : {}),
            },
            lifecyclePolicy: 'suppress',
            sessionEncryptionMode: session.encryptionMode === 'plain' ? 'plain' : 'e2ee',
            getSessionEncryption: (id) => authority.context.encryption?.getSessionEncryption(id) ?? null,
            isCurrent,
            isHistoricalSessionDemandCurrent: isCurrent,
            request,
            sessionReceivedMessages: received,
            applyMessages: () => {},
            log: { log: () => {} },
        });
        if (!isCurrent()) return { kind: 'unavailable', reason: unavailableReason() };
        const update = reducer(reduction, [...page.normalizedMessages], session.agentState, [], { requestCoverage });
        for (const id of update.removedRootMessageIds ?? []) messagesById.delete(id);
        for (const message of update.messages) {
            messagesById.set(message.id, message);
        }
        requests = listPendingSessionRequests(asking, Array.from(messagesById.values()));
        // Known incomplete snapshots need only their missing identities;
        // legacy snapshots without a count still exhaust the fallback.
        if (projectedCount > stateRequests.length && requests.length >= projectedCount) break;
        if (page.page.hasMore !== true) break;
        const next = page.page.nextBeforeSeq;
        if (typeof next !== 'number' || next <= 0 || (beforeSeq !== undefined && next >= beforeSeq)) {
            return { kind: 'unavailable', reason: 'invalid_page_cursor' };
        }
        beforeSeq = next;
    }
    const messages = Array.from(messagesById.values());
    if (!isCurrent()) return { kind: 'unavailable', reason: unavailableReason() };
    return { kind: 'available', session, machineReachability, messages,
        requests: stateComplete ? stateRequests : requests };
}

/** Fresh, transient details: a foreign Home never borrows the active Home's bare-ID store. */
export async function readPendingNavigationDetails(
    address: SessionAddress,
    expectedScope?: ServerAccountScope,
    options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<PendingNavigationDetailsResult> {
    if (options.signal?.aborted) return { kind: 'unavailable', reason: 'cancelled' };
    const target = normalizeSessionAddress(address.serverId, address.sessionId);
    if (!target || (expectedScope && !areServerProfileIdentifiersEquivalent(expectedScope.serverId, target.serverId))) {
        return { kind: 'unavailable', reason: 'invalid_scope' };
    }
    const results = await readPendingNavigationDetailsBySessionId(target.serverId, [target.sessionId], expectedScope, options);
    return results.get(target.sessionId) ?? { kind: 'unavailable', reason: 'details_unavailable' };
}

/** Batch sibling request-detail reads under one Home/Account lease. */
export async function readPendingNavigationDetailsBySessionId(
    serverId: string,
    sessionIds: readonly string[],
    expectedScope?: ServerAccountScope,
    options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<ReadonlyMap<string, PendingNavigationDetailsResult>> {
    const unavailable = (reason: string) => new Map(sessionIds.map(id => [id, { kind: 'unavailable' as const, reason }]));
    if (options.signal?.aborted) return unavailable('cancelled');
    if (expectedScope && !areServerProfileIdentifiersEquivalent(expectedScope.serverId, serverId)) return unavailable('invalid_scope');
    const lifetime = captureActiveServerAccountScopeCurrentness();
    let credentialCurrent = true;
    const unsubscribe = subscribeHomeCredentialChange(({ serverId: changedServerId }) => {
        if (areServerProfileIdentifiersEquivalent(changedServerId, serverId)) credentialCurrent = false;
    });
    const isCurrent = () => credentialCurrent && lifetime.isCurrent() && !options.signal?.aborted;
    const unavailableReason = () => options.signal?.aborted ? 'cancelled' : 'scope_changed';
    try {
        const details = await runWithServerRequestAuthorityForServerAccountScope({
            ...(expectedScope ? { scope: expectedScope } : { serverId }),
            // Capturing an explicit authority always selects scoped credentials. An
            // unexpected active context must not silently borrow another Home.
            activeRequest: async () => { throw new Error('Pending navigation requires scoped authority'); },
        }, async (authority): Promise<ReadonlyMap<string, PendingNavigationDetailsResult>> => {
            if (!isCurrent()) return unavailable(unavailableReason());
            const request: ServerAccountRequestAuthority['request'] = (path, init, requestOptions) => authority.request(
                path, { ...init, ...(options.signal ? { signal: options.signal } : {}) }, requestOptions,
            );
            const scopedAuthority = { ...authority, request };
            const snapshots = await readSessionSnapshotsForAuthority({
                authority: scopedAuthority, sessionIds, isCurrent, isHistoricalSessionDemandCurrent: isCurrent, signal: options.signal,
                includeMetadataTupleMutationSnapshot: false,
            });
            if (!isCurrent()) return unavailable(unavailableReason());
            const details = await Promise.all([...snapshots].map(async ([id, result]): Promise<readonly [string, PendingNavigationDetailsResult]> => {
                try {
                    if (!result.ok) throw result.error;
                    return [id, await readPendingNavigationDetailsForAuthority(scopedAuthority, result.snapshot.session, {
                        signal: options.signal, isCurrent,
                    })];
                } catch (error) {
                    return [id, { kind: 'unavailable', reason: error instanceof SessionSnapshotReadError ? error.errorCode : 'details_unavailable' }];
                }
            }));
            return new Map(details);
        });
        // Releasing a leased carrier is asynchronous too; Account retirement
        // during release must not turn a stale read into a navigable result.
        return isCurrent() ? details : unavailable(unavailableReason());
    } catch (error) {
        return unavailable(!isCurrent() ? unavailableReason()
            : error instanceof SessionSnapshotReadError ? error.errorCode : 'details_unavailable');
    } finally {
        unsubscribe();
    }
}
