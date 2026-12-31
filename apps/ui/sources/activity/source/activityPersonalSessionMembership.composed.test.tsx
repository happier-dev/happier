import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID, buildSessionFollowReceiverChangeEntityIdV1 } from '@happier-dev/protocol/sessions/follow/changes';
import type { ChangeEntry } from '@happier-dev/protocol/changes';
import type { FollowDeliveryMuteScopeV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { decodeV2SessionListCursorV1, encodeV2SessionListCursorV1 } from '@happier-dev/protocol/sessions/listing/cursor';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT, SESSION_LIST_PAGE_MAX_LIMIT, SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { V2SessionByIdNotFoundSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_MESSAGE_USER_ATTENTION_IMPACT } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { ABSENT_SESSION_FOLLOW_FACTS_V1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { SESSION_FOLLOW_ZERO_FRONTIER_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { SessionFollowObserveAccountSourceRoutesRequestV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SessionFollowPersonalProgressRequestV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { createSessionListSourceFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import type { ApiUpdateContainer } from '@/sync/api/types/apiTypes';

import { act, createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, deliverServerSocketUpdate, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { getStorage } = await import('@/sync/domains/state/storage');
const { ActivityPersonalSessionMembershipProvider, useActivityFollowRulesByServerId, useActivityPersonalSessionMembership } = await import('./activityPersonalSessionMembership');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const initial = getStorage().getState();
const mutePath = '/v2/account/session-delivery-mutes';
const serverUrl = 'https://activity-mute-demand.test';
let restored: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let browser: Awaited<ReturnType<typeof import('@/dev/testkit/harness/browserRuntimeHarness').installBrowserRuntimeForTests>> | undefined;

beforeEach(async () => { await homes.reset(); });
afterEach(async () => {
    await standardCleanup();
    if (vi.isFakeTimers()) vi.useRealTimers();
    if (browser) {
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        await disconnectActiveServerConnection();
    }
    await restored?.dispose();
    browser?.restore();
    browser = undefined;
    restored = undefined;
    getStorage().setState(initial, true);
});

async function prepare(enabled: boolean) {
    const serverId = await homes.addHome({ name: 'Activity', serverUrl, accountId: 'alice', currentAccount: true });
    homes.answer(serverId, '/v2/sessions/query', { body: { sessions: [], hasNext: false, nextCursor: null,
        attentionHasNext: false, attentionNextCursor: null } });
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [] } });
    homes.answer(serverId, '/v2/account/session-follow-preferences', { body: { assigned: true, direct: false, team: false, group: false } });
    homes.answer(serverId, mutePath, { body: { scopes: [] } });
    const signals: (AbortSignal | null | undefined)[] = [];
    restored = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) }, request: async (url, init) => {
            if (new URL(String(url)).pathname === mutePath) signals.push(init?.signal);
            return homes.request(url, init);
        } });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    const hook = await renderHook(() => useActivityPersonalSessionMembership(), {
        wrapper: ({ children }) => <ActivityPersonalSessionMembershipProvider enabled={enabled}>{children}</ActivityPersonalSessionMembershipProvider>,
    });
    const scopes = () => hook.getCurrent().accountDeliveryMutesByServerId?.[serverId]?.scopes;
    const reads = () => homes.requests.filter(request => request.serverId === serverId && request.path === mutePath).length;
    await vi.waitFor(() => expect(scopes()).toEqual([]));
    if (enabled) await vi.waitFor(() => expect(hook.getCurrent().followRulesByServerId?.[serverId]?.status).toBe('ready'));
    await flushHookEffects();
    return { serverId, hook, scopes, reads, signals };
}

it.each(['hidden', 'visible', 'still working'] as const)('handles a delayed answer in a %s Session after switching the same tab to another Home', async visibility => {
    const working = visibility === 'still working';
    const releaseSnapshot = createDeferred<void>();
    const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
    browser = await installBrowserRuntimeForTests({ url: 'https://app.happier.dev' });
    await homes.reset();
    const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
    const { selectClientHome } = await import('@/sync/domains/server/activeServerSwitch');
    const { getActiveServerSnapshot, subscribeActiveServer } = await import('@/sync/domains/server/serverRuntime');
    const { resolveSessionLiveConsumption } = await import('@/sync/runtime/sessionLiveConsumption');
    const { useSessionSurfaceActivation } = await import('@/components/sessions/shell/view/useSessionSurfaceActivation');
    const { isConcurrentOrdinarySessionListHome, startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } =
        await import('@/sync/runtime/orchestration/concurrentSessionCache');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { InboxModelProvider, useInboxItems, useInboxModel } = await import('@/hooks/inbox/useInboxModel');
    const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
    const { countInboxUpdates } = await import('@/components/inbox/inboxCounts');
    const sourceUrl = 'https://activity-inbox-delayed.test';
    const inboxId = await homes.addHome({ name: 'Inbox Home', serverUrl, accountId: 'alice', currentAccount: true });
    const sourceId = await homes.addHome({ name: 'Session Home', serverUrl: sourceUrl, accountId: 'bob', currentAccount: true });
    const sessionId = 'started-in-b';
    const token = createAccountTokenForTests('bob', { currentAccount: true });
    const sockets: import('socket.io-client').Socket[] = [];
    const socketBoundary = installDisconnectedServerSocketBoundary(socket => {
        configureConnectedServerSocketBoundary(socket);
        sockets.push(socket);
    });
    const findSourceSocket = () => sockets.find(socket => typeof socket.auth === 'object'
        && socket.auth.token === token && socket.auth.clientType === 'user-scoped'
        && socket.connected && (socket.listeners('update').length > 0 || socket.listenersAny().length > 0));

    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
    function wireRow(id: string, serverId: string, ownerAccountId: string, seq: number, lastViewedSessionSeq: number, turn?: 'in_progress' | 'completed') {
        const unread = lastViewedSessionSeq < seq;
        const viewer = createSessionViewerFixture({
            relevance: { relevant: true, reasons: ['owned_by_me'] },
            readState: { state: 'tracking', lastViewedSessionSeq, unreadSince: unread ? lastViewedSessionSeq + 1 : null },
            attention: { needsAttention: unread, reasons: unread ? ['unread'] : [], primary: unread ? 'unread' : null, presentation: 'full' },
        });
        const session = createSessionFixture({ id, serverId, ownerAccountId, seq, updatedAt: seq + 1,
            encryptionMode: 'plain', access: createSessionAccessFixture('owner'), viewer,
            ...(turn ? { latestTurnStatus: turn, latestTurnStatusObservedAt: seq + 1, thinking: turn === 'in_progress' } : {}),
        });
        return { ...createPlainSessionByIdResponseFixture(session).session, ownerAccountId, viewer, lastViewedSessionSeq };
    }
    const existingUpdates = ['inbox-one', 'inbox-two', 'inbox-three'];
    const inboxRows = existingUpdates.map(id => wireRow(id, inboxId, 'alice', 1, 0));
    let sourceRow: ReturnType<typeof wireRow> | undefined;
    let answerRowReads = 0;
    let trackAnswer = false;
    const request = createSessionReadBatchFetchBoundary(homes.request);
    for (const id of [inboxId, sourceId]) {
        const rows = () => id === inboxId ? inboxRows : sourceRow ? [sourceRow] : [];
        homes.answer(id, '/v1/features', { body: features });
        homes.answer(id, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId: id, snapshot: { status: 'ready', features } });
        homes.answer(id, '/v2/sessions', { select: () => ({ body: { sessions: rows(), hasNext: false, nextCursor: null } }) });
        homes.answer(id, '/v2/sessions/active', { body: { sessions: [], hasNext: false, nextCursor: null } });
        homes.answer(id, '/v2/sessions/query', { select: () => ({ body: createSessionListSourceFixture({
            sessions: rows(), hasNext: false, nextCursor: null, attentionHasNext: false, attentionNextCursor: null,
        }) }) });
        homes.answer(id, '/v2/account/session-follow-rules', { body: { rules: [] } });
        homes.answer(id, '/v2/account/session-follow-preferences', { body: { assigned: false, direct: false, team: false, group: false } });
        homes.answer(id, mutePath, { body: { scopes: [] } });
    }
    homes.answer(sourceId, `/v2/sessions/${sessionId}`, { select: () => ({ body: { session: sourceRow } }) });
    try {
        restored = await restoreServerAccountForTest({ serverUrl: sourceUrl, accountId: 'bob', credentials: { token },
            additionalRequestOrigins: [serverUrl], request: async (input, init) => {
                const url = new URL(String(input));
                if (trackAnswer && url.origin === sourceUrl) {
                    const batch = url.pathname === '/v2/sessions/read-batch' && init?.method === 'POST'
                        ? SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init.body))) : null;
                    if ((batch?.includeSnapshot && batch.sessionIds.includes(sessionId))
                        || ((init?.method ?? 'GET') === 'GET' && url.pathname === `/v2/sessions/${sessionId}`)) {
                        answerRowReads++;
                        if (working) await releaseSnapshot.promise;
                    }
                }
                return request(input, init);
            },
        });
        await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
        startConcurrentSessionCacheSync();
        await vi.waitFor(() => expect(findSourceSocket()).toBeDefined());
        const focusedSocket = findSourceSocket()!;

        sourceRow = wireRow(sessionId, sourceId, 'bob', 2, working ? 1 : 2, working ? 'in_progress' : undefined);
        await act(async () => deliverServerSocketUpdate(focusedSocket, {
            id: 'start-on-b', seq: 10, createdAt: 3, body: { ...sourceRow, t: 'new-session' },
        }));
        const openSession = () => getSyncSingleton().ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: sourceId, hydrateMessages: false, includeTurnsProjection: false,
        });
        expect((await openSession()).kind).toBe('available');

        let updates: readonly string[] = [];
        let updatesCount = 0;
        let sourceMembership: readonly string[] = [];
        function Updates() {
            sourceMembership = useActivityPersonalSessionMembership().membershipByServerId[sourceId] ?? [];
            updates = useInboxItems('updates').flatMap(item => item.source.kind === 'session' && !item.read ? [item.source.id] : []);
            updatesCount = countInboxUpdates(useInboxModel());
            return null;
        }
        function Tab({ inboxOpen }: { inboxOpen: boolean }) {
            const active = React.useSyncExternalStore(subscribeActiveServer, getActiveServerSnapshot);
            const sourceFocused = active.serverId === sourceId;
            useSessionSurfaceActivation({
                serverId: sourceId, sessionId, surfaceVisible: sourceFocused || visibility === 'visible',
                surfaceFocused: sourceFocused, surfaceRetained: true, routeAnchor: false,
            });
            if (!inboxOpen) return null;
            return <ActivityPersonalSessionMembershipProvider enabled>
                <InboxSummaryProvider><InboxModelProvider hydratePendingRequests={false}><Updates /></InboxModelProvider></InboxSummaryProvider>
            </ActivityPersonalSessionMembershipProvider>;
        }
        const tab = await renderScreen(<Tab inboxOpen={false} />);
        expect(resolveSessionLiveConsumption(sessionId, sourceId).isVisible).toBe(true);
        await act(async () => {
            expect(await selectClientHome({ serverId: inboxId, scope: 'tab' })).toBe('switched');
        });
        expect(getActiveServerSnapshot().serverId).toBe(inboxId);
        await vi.waitFor(() => expect(isConcurrentOrdinarySessionListHome(sourceId)).toBe(false));
        await act(async () => tab.tree.update(<Tab inboxOpen />));
        await vi.waitFor(() => {
            expect([...updates].sort()).toEqual([...existingUpdates].sort());
            expect(updatesCount).toBe(3);
        });
        await vi.waitFor(() => expect(findSourceSocket()).toBeDefined());
        expect(findSourceSocket()).not.toBe(focusedSocket);
        await vi.waitFor(() => expect(isConcurrentOrdinarySessionListHome(sourceId)).toBe(false));
        // The Inbox was first opened in A. B has no ordinary list demand and must
        // supply its Inbox corpus through the query-only runtime after the switch.
        await vi.waitFor(() => expect(sourceMembership).toContain(sessionId));
        const stillVisible = visibility === 'visible';
        expect(resolveSessionLiveConsumption(sessionId, sourceId)).toEqual({
            isVisible: stillVisible, isFullContentConsumer: stillVisible,
        });
        if (stillVisible) {
            await act(async () => expect((await openSession()).kind).toBe('available'));
        }

        // Release the Agent answer only after A owns the connection and has presented its Inbox.
        await flushHookEffects();
        trackAnswer = true;
        sourceRow = wireRow(sessionId, sourceId, 'bob', 3, working ? 1 : 2, working ? 'completed' : undefined);
        await act(async () => deliverServerSocketUpdate(findSourceSocket()!, {
            id: 'delayed-answer', seq: 20, createdAt: 4, body: {
                t: 'new-message', sid: sessionId, delivery: stillVisible ? 'full' : 'hint',
                message: { id: 'delayed-answer', seq: 3, localId: null, messageRole: 'agent',
                    attentionImpact: SESSION_MESSAGE_USER_ATTENTION_IMPACT, createdAt: 4, updatedAt: 4,
                    ...(stillVisible ? { content: { t: 'plain', v: { role: 'agent', content: { type: 'output',
                        data: { type: 'assistant', uuid: 'delayed-answer', message: { role: 'assistant',
                            content: [{ type: 'text', text: 'The delayed answer' }] } } } } } } : {}) },
            },
        }));
        if (working) {
            const row = () => getStorage().getState().sessionListRowsByServerId[sourceId]?.[sessionId];
            await vi.waitFor(() => expect(row()).toMatchObject({
                seq: 3, latestTurnStatus: 'in_progress', viewer: { readState: { unreadSince: 2 } },
            }));
            expect(updatesCount).toBe(3);
            // The browser receives these exact-row facts even while HTTP is waiting.
            await act(async () => deliverServerSocketUpdate(findSourceSocket()!, {
                id: 'turn-completed', seq: 21, createdAt: 5, body: {
                    t: 'update-session', id: sessionId, sid: sessionId, latestTurnId: 'running-turn',
                    latestTurnStatus: 'completed', latestTurnStatusObservedAt: 5, lastRuntimeIssue: null,
                },
            }));
            await act(async () => deliverServerSocketUpdate(findSourceSocket()!, {
                id: 'session-ready', seq: 22, createdAt: 6, body: {
                    t: 'update-session', id: sessionId, sid: sessionId, latestReadyEventSeq: 4, latestReadyEventAt: 6,
                    latestReadyEventLocalId: 'ready-local',
                },
            }));
            await vi.waitFor(() => expect(row()).toMatchObject({ latestTurnStatus: 'completed', latestReadyEventSeq: 4 }));
        }
        if (stillVisible) {
            await vi.waitFor(() => {
                const messages = getStorage().getState().sessionMessages[sessionId]?.messagesById ?? {};
                expect(Object.values(messages).some(message => message.seq === 3)).toBe(true);
            });
        }
        await vi.waitFor(() => {
            expect([...updates].sort()).toEqual([...existingUpdates, ...(stillVisible ? [] : [sessionId])].sort());
            expect(updatesCount).toBe(stillVisible ? 3 : 4);
        });
        expect(answerRowReads).toBe(stillVisible || working ? 0 : 1);
        if (!stillVisible && !working) {
            expect(getStorage().getState().sessionListRowsByServerId[sourceId]?.[sessionId]?.viewer?.readState)
                .toMatchObject({ state: 'tracking', lastViewedSessionSeq: 2, unreadSince: 3 });
        }
    } finally {
        releaseSnapshot.resolve();
        stopConcurrentSessionCacheSync();
        socketBoundary.dispose();
    }
});

it.each(['open', 'closed'] as const)('handles material message bursts for %s Sessions on both Homes', async mode => {
    const open = mode === 'open';
    const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
    const { markSessionSurfaceVisible, markSessionSurfaceHidden } = await import('@/sync/domains/session/sessionSurfaceVisibility');
    const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { InboxModelProvider, useInboxItems } = await import('@/hooks/inbox/useInboxModel');
    const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
    const otherUrl = 'https://activity-inbox-other.test';
    const activeId = await homes.addHome({ name: 'Active', serverUrl, accountId: 'alice', currentAccount: true });
    const secondaryId = await homes.addHome({ name: 'Other', serverUrl: otherUrl, accountId: 'bob', currentAccount: true });
    const sockets: import('socket.io-client').Socket[] = [];
    installDisconnectedServerSocketBoundary(socket => {
        configureConnectedServerSocketBoundary(socket);
        sockets.push(socket);
    });
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
    const homeSessions = [[activeId, 'alice', serverUrl], [secondaryId, 'bob', otherUrl]] as const;
    const visibleSessions: { serverId: string; sessionId: string }[] = [];
    const frontiers = new Map([[activeId, 0], [secondaryId, open ? 0 : 1]]);
    const messageSeqs = new Map(homeSessions.map(([serverId]) => [serverId, open ? 0 : 1]));
    const rowReads = new Map<string, number>();
    const rowResponse = createDeferred<void>();
    let measure = false;
    const request = createSessionReadBatchFetchBoundary(homes.request);
    for (const [serverId, ownerAccountId] of homeSessions) {
        const row = () => {
            const lastViewedSessionSeq = frontiers.get(serverId)!;
            const seq = messageSeqs.get(serverId)!;
            const unread = lastViewedSessionSeq < seq;
            const viewer = createSessionViewerFixture({
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                readState: { state: 'tracking', lastViewedSessionSeq, unreadSince: unread ? lastViewedSessionSeq + 1 : null },
                attention: { needsAttention: unread, reasons: unread ? ['unread'] : [], primary: unread ? 'unread' : null, presentation: 'full' },
            });
            const session = createSessionFixture({ id: ownerAccountId, serverId, ownerAccountId, seq,
                updatedAt: seq + 1, encryptionMode: 'plain', access: createSessionAccessFixture('owner'), viewer });
            return { ...createPlainSessionByIdResponseFixture(session).session, ownerAccountId, viewer, lastViewedSessionSeq };
        };
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const ordinaryPage = open || serverId === activeId ? () => [row()] : () => [{
            ...row(), id: 'bob-first-page', viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] } }),
        }];
        const hasNext = !open && serverId === secondaryId;
        const nextCursor = hasNext ? encodeV2SessionListCursorV1('bob-first-page') : null;
        homes.answer(serverId, '/v2/sessions', { select: () => ({ body: { sessions: ordinaryPage(), hasNext, nextCursor } }) });
        homes.answer(serverId, '/v2/sessions/active', { body: { sessions: [], hasNext: false, nextCursor: null } });
        homes.answer(serverId, '/v2/sessions/query', { select: () => ({ body: createSessionListSourceFixture({
            sessions: hasNext && row().viewer.attention.needsAttention ? [...ordinaryPage(), row()] : ordinaryPage(),
            hasNext, nextCursor, attentionHasNext: false, attentionNextCursor: null,
        }) }) });
        homes.answer(serverId, `/v2/sessions/${ownerAccountId}`, { select: () => ({ body: { session: row() } }) });
        homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [] } });
        homes.answer(serverId, '/v2/account/session-follow-preferences', { body: { assigned: false, direct: false, team: false, group: false } });
        homes.answer(serverId, mutePath, { body: { scopes: [] } });
    }
    try {
        restored = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
            credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
            additionalRequestOrigins: [otherUrl],
            request: async (input, init) => {
                const url = new URL(String(input));
                const target = homeSessions.find(([, , origin]) => origin === url.origin);
                if (measure && target) {
                    const [serverId, sessionId] = target;
                    const batch = url.pathname === '/v2/sessions/read-batch' && init?.method === 'POST'
                        ? SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init.body))) : null;
                    if ((batch?.includeSnapshot && batch.sessionIds.includes(sessionId))
                        || url.pathname === `/v2/sessions/${sessionId}`) {
                        rowReads.set(serverId, (rowReads.get(serverId) ?? 0) + 1);
                        const response = await request(input, init);
                        if (!open) await rowResponse.promise;
                        return response;
                    }
                }
                return request(input, init);
            } });
        await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
        await homes.selectHomes([activeId, secondaryId]);
        startConcurrentSessionCacheSync();
        let updates: readonly string[] = [];
        function Updates() {
            updates = useInboxItems('updates').flatMap(item => item.source.kind === 'session' && !item.read ? [item.source.id] : []);
            return null;
        }
        await renderScreen(<ActivityPersonalSessionMembershipProvider enabled>
            <InboxSummaryProvider><InboxModelProvider hydratePendingRequests={false}><Updates /></InboxModelProvider></InboxSummaryProvider>
        </ActivityPersonalSessionMembershipProvider>);
        if (!open) await vi.waitFor(() => expect(updates).toEqual(['alice']));
        const connectedHomes = new Map<string, import('socket.io-client').Socket>();
        for (const [serverId, sessionId] of homeSessions) {
            const token = createAccountTokenForTests(sessionId, { currentAccount: true });
            const findSocket = () => sockets.find(socket => typeof socket.auth === 'object'
                && socket.auth.token === token && socket.auth.clientType === 'user-scoped'
                && socket.connected && (socket.listeners('update').length > 0 || socket.listenersAny().length > 0));
            await vi.waitFor(() => expect(findSocket()).toBeDefined());
            const socket = findSocket()!;
            connectedHomes.set(serverId, socket);
            if (open) {
                const result = await getSyncSingleton().ensureSessionVisibleForMessageRoute(sessionId, {
                    serverId, hydrateMessages: false, includeTurnsProjection: false,
                });
                expect(result.kind).toBe('available');
                markSessionSurfaceVisible(sessionId, serverId);
                visibleSessions.push({ serverId, sessionId });
                await vi.waitFor(() => expect(getStorage().getState().sessionListRowsByServerId[serverId]?.[sessionId]?.viewer?.readState)
                    .toMatchObject({ state: 'tracking', lastViewedSessionSeq: 0, unreadSince: null }));
                continue;
            }
            const push = async (lastViewedSessionSeq: number, cursor: number) => {
                frontiers.set(serverId, lastViewedSessionSeq);
                const unread = lastViewedSessionSeq === 0;
                await act(async () => deliverServerSocketUpdate(socket, { id: `read-${cursor}`, seq: cursor, createdAt: cursor,
                    body: { t: 'update-session', id: sessionId, lastViewedSessionSeq, viewer: createSessionViewerFixture({
                        readState: { state: 'tracking', lastViewedSessionSeq, unreadSince: unread ? 1 : null },
                        attention: { needsAttention: unread, reasons: unread ? ['unread'] : [], primary: unread ? 'unread' : null, presentation: 'full' },
                    }) } }));
            };
            if (serverId === secondaryId) {
                expect(getStorage().getState().sessionListRowsByServerId[secondaryId]?.bob).toBeUndefined();
                await push(0, 20);
                await vi.waitFor(() => expect(updates).toContain(sessionId));
            }
            await push(1, 21);
            await vi.waitFor(() => expect(updates).not.toContain(sessionId));
            await push(0, 22);
            await vi.waitFor(() => expect(updates).toContain(sessionId));
            await push(1, 23);
            await vi.waitFor(() => expect(updates).not.toContain(sessionId));
        }
        const counts = () => homeSessions.map(([serverId]) => rowReads.get(serverId) ?? 0);
        const pushMessages = (firstSeq: number, lastSeq: number) => act(async () => {
            for (let seq = firstSeq; seq <= lastSeq; seq += 1) {
                for (const [serverId, sessionId] of homeSessions) {
                    messageSeqs.set(serverId, seq);
                    const socket = connectedHomes.get(serverId)!;
                    const eventId = `agent-${sessionId}-${seq}`;
                    const cursor = 22 + seq;
                    if (!open && seq === 2) {
                        const raw = { type: 'session-personal-event', sessionId, eventId, event: 'message',
                            message: { sequenceDomain: 'session_transcript', messageSeq: seq } };
                        for (const listener of [...socket.listeners('ephemeral')]) listener.call(socket, raw);
                        for (const listener of socket.listenersAny()) listener('ephemeral', raw);
                    }
                    deliverServerSocketUpdate(socket, { id: eventId, seq: cursor, createdAt: cursor,
                        body: { t: 'new-message', sid: sessionId, delivery: open ? 'full' : 'hint',
                            message: { id: eventId, seq, localId: null, messageRole: 'agent',
                                attentionImpact: SESSION_MESSAGE_USER_ATTENTION_IMPACT, createdAt: cursor, updatedAt: cursor,
                                ...(open ? { content: { t: 'plain', v: { role: 'agent', content: { type: 'output',
                                    data: { type: 'assistant', uuid: eventId, message: { role: 'assistant',
                                        content: [{ type: 'text', text: eventId }] } } } } } } : {}) },
                        } });
                }
            }
        });
        await flushHookEffects();
        measure = true;
        if (open) {
            for (let seq = 1; seq <= 20; seq += 1) {
                await pushMessages(seq, seq);
                await flushHookEffects();
            }
            await vi.waitFor(() => {
                for (const [, sessionId] of homeSessions) {
                    const messages = getStorage().getState().sessionMessages[sessionId]?.messagesById ?? {};
                    const seqs = Object.values(messages).map(message => message.seq).sort((a, b) => (a ?? 0) - (b ?? 0));
                    expect(seqs, sessionId).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
                }
            });
            await flushHookEffects();
            expect(counts()).toEqual([0, 0]);
        } else {
            await pushMessages(2, 2);
            await vi.waitFor(() => expect(counts()).toEqual([1, 1]));
            await pushMessages(3, 21);
            const rowSeqs = () => homeSessions.map(([serverId, sessionId]) =>
                getStorage().getState().sessionListRowsByServerId[serverId]?.[sessionId]?.seq);
            await vi.waitFor(() => expect(rowSeqs()).toEqual([21, 21]));
            await flushHookEffects();
            expect(counts()).toEqual([1, 1]);

            rowResponse.resolve();
            await vi.waitFor(() => expect([...updates].sort()).toEqual(['alice', 'bob']));
            const afterBurst = counts();
            expect(afterBurst).toEqual([1, 1]);
            await pushMessages(22, 22);
            await vi.waitFor(() => expect(rowSeqs()).toEqual([22, 22]));
            await flushHookEffects();
            expect(counts()).toEqual(afterBurst);
        }
    } finally {
        rowResponse.resolve();
        for (const { serverId, sessionId } of visibleSessions) markSessionSurfaceHidden(sessionId, serverId);
        stopConcurrentSessionCacheSync();
        installDisconnectedServerSocketBoundary();
    }
});

it('updates the combined first-page badge while another Home retains its answer offline', async () => {
    const { Platform } = await import('react-native');
    const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
    try {
        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { localSettingsParse } = await import('@/sync/domains/settings/localSettings');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { ActivityBadgeRuntime } = await import('@/activity/badges/ActivityBadgeRuntime');
        const { listServerProfiles, removeServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const activeId = await homes.addHome({ name: 'Active', serverUrl, accountId: 'alice', currentAccount: true });
        const secondaryId = await homes.addHome({ name: 'Other', serverUrl: 'https://activity-badge-other.test', accountId: 'bob', currentAccount: true });
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
        const row = (serverId: string, ownerAccountId: string, id: string, unread: boolean) => {
            const session = createSessionFixture({ id, serverId, ownerAccountId, seq: unread ? 3 : 1, encryptionMode: 'plain',
                access: createSessionAccessFixture('owner'), viewer: createSessionViewerFixture(unread ? {
                    readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: 100 },
                    attention: { needsAttention: true, reasons: ['unread'], primary: 'unread', presentation: 'full' },
                } : {}) });
            return { ...createPlainSessionByIdResponseFixture(session).session, ownerAccountId, viewer: session.viewer };
        };
        let activeHasNewWork = false;
        for (const [serverId, accountId] of [[activeId, 'alice'], [secondaryId, 'bob']] as const) {
            homes.answer(serverId, '/v1/features', { body: features });
            homes.answer(serverId, '/v1/features/authenticated', { body: features });
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
            homes.answer(serverId, '/v2/sessions', { body: { sessions: [], hasNext: false, nextCursor: null } });
            homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [] } });
            homes.answer(serverId, '/v2/account/session-follow-preferences', { body: { assigned: false, direct: false, team: false, group: false } });
            homes.answer(serverId, mutePath, { body: { scopes: [] } });
            const head = row(serverId, accountId, `${accountId}-head`, serverId === activeId);
            const attention = row(serverId, accountId, 'waiting', true);
            homes.answer(serverId, '/v2/sessions/query', { select: input => {
                const query = SessionListQueryV1Schema.parse(input);
                const isPartial = !query.cursor && !query.attentionCursor;
                return { body: createSessionListSourceFixture({
                    sessions: serverId === secondaryId || activeHasNewWork ? [head, attention] : [head],
                    hasNext: isPartial, nextCursor: isPartial ? encodeV2SessionListCursorV1(head.id) : null,
                    attentionHasNext: false, attentionNextCursor: null,
                }) };
            } });
        }
        restored = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
            credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
            additionalRequestOrigins: ['https://activity-badge-other.test'],
            configureSocket: configureConnectedServerSocketBoundary, request: createSessionReadBatchFetchBoundary(homes.request) });
        await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
        for (const profile of listServerProfiles()) {
            if (profile.id !== activeId && profile.id !== secondaryId
                && profile.serverIdentityId !== activeId && profile.serverIdentityId !== secondaryId) {
                await removeServerProfile(profile.id);
            }
        }
        await homes.selectHomes([activeId, secondaryId]);
        startConcurrentSessionCacheSync();
        saveAccountSettings({ serverId: activeId, accountId: 'alice' }, settingsParse({}), 1);
        saveAccountSettings({ serverId: secondaryId, accountId: 'bob' }, settingsParse({}), 1);
        const setBadgeCountAsync = vi.fn(async () => true);
        vi.spyOn(await import('@/utils/platform/loadExpoNotifications'), 'loadExpoNotifications')
            .mockResolvedValue({ setBadgeCountAsync } as unknown as Awaited<ReturnType<typeof import('@/utils/platform/loadExpoNotifications').loadExpoNotifications>>);
        const setBadgeEnabled = (enabled: boolean) => {
            const { attentionDeviceOverridesV1 } = localSettingsParse({ attentionDeviceOverridesV1: { badge: { enabled } } });
            getStorage().getState().applyLocalSettings({ attentionDeviceOverridesV1 }, { persist: false });
        };
        setBadgeEnabled(false);
        const hook = await renderHook(() => useActivityPersonalSessionMembership(), {
            wrapper: ({ children }) => <ActivityPersonalSessionMembershipProvider enabled>
                <ActivityBadgeRuntime />
                {children}
            </ActivityPersonalSessionMembershipProvider>,
        });
        await vi.waitFor(() => {
            expect(hook.getCurrent().statesByServerId[secondaryId]).toMatchObject({ phase: 'ready', hasNext: true });
            expect(hook.getCurrent().membershipByServerId[secondaryId]).toEqual(['bob-head', 'waiting']);
        });
        const continuations = () => homes.requests.filter(({ path, input }) => {
            if (path !== '/v2/sessions/query') return false;
            const query = SessionListQueryV1Schema.parse(input);
            return query.cursor !== undefined || query.attentionCursor !== undefined;
        });
        expect(continuations()).toHaveLength(0);
        await act(async () => { setBadgeEnabled(true); });
        await vi.waitFor(() => expect(setBadgeCountAsync).toHaveBeenLastCalledWith(2));
        expect(hook.getCurrent().coverageComplete).toBe(false);
        expect(continuations()).toHaveLength(0);

        const { invalidateSessionListQueryHome } = await import('@/sync/domains/session/listing/sessionListQueryInvalidation');
        homes.answer(secondaryId, '/v2/sessions/query', { dispatchThenFail: true });
        await act(async () => { await invalidateSessionListQueryHome(secondaryId); });
        await vi.waitFor(() => {
            expect(hook.getCurrent().statesByServerId[secondaryId]?.phase).toMatch(/^(offline|error)$/);
            expect(hook.getCurrent().membershipByServerId[secondaryId]).toEqual(['bob-head', 'waiting']);
        });
        expect(setBadgeCountAsync).toHaveBeenLastCalledWith(2);

        activeHasNewWork = true;
        await act(async () => { await invalidateSessionListQueryHome(activeId); });
        await vi.waitFor(() => expect(hook.getCurrent().membershipByServerId[activeId]).toEqual(['alice-head', 'waiting']));
        await vi.waitFor(() => expect(setBadgeCountAsync).toHaveBeenLastCalledWith(3));
        expect(continuations()).toHaveLength(0);
    } finally {
        stopConcurrentSessionCacheSync();
        vi.restoreAllMocks();
        Object.defineProperty(Platform, 'OS', platform);
    }
});

it.each([false, true])('keeps unrelated arrivals at zero mute GETs and refreshes changed policy (Activity enabled: %s)', async enabled => {
    const { serverId, hook, scopes, reads } = await prepare(enabled);
    const baseline = reads();
    expect(baseline).toBe(1);
    await act(async () => {
        for (let index = 0; index < 1_000; index++) {
            // Known domain changes may be coarse: missing ids do not make a Machine or transcript a policy write.
            publishHomeAccountChange(serverId, undefined, { changeKinds: index % 2 ? ['machine'] : ['session'] });
        }
        publishHomeAccountChange(serverId, ['self'], { changeKinds: ['artifact'] });
        publishHomeAccountChange(serverId, ['other-account-setting'], { changeKinds: ['account'] });
        publishHomeAccountChange(serverId, ['access-changed'], { changeKinds: ['share'] });
        publishHomeAccountChange('another-home', [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] });
    });
    await flushHookEffects();
    expect(reads()).toBe(baseline);
    expect(scopes()).toEqual([]);

    const changes: Parameters<typeof publishHomeAccountChange>[] = [
        [serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }],
        [serverId, ['self'], { changeKinds: ['account'] }],
        [serverId, undefined, { changeKinds: ['account'] }],
        [serverId, ['unclassified-source']],
        [serverId, ['unclassified-source'], { source: 'connected', changeKinds: [] }],
    ];
    for (const [index, change] of changes.entries()) {
        const next: FollowDeliveryMuteScopeV1[] = [{ kind: 'sender_session', sessionId: `sender-${index}` }];
        homes.answer(serverId, mutePath, { body: { scopes: next } });
        await act(async () => publishHomeAccountChange(...change));
        await vi.waitFor(() => expect(scopes()).toEqual(next));
        await flushHookEffects();
        expect(reads()).toBe(baseline + index + 1);
    }
    // A genuine refresh is unavailable until current authority has answered; errors never retain an unmuted snapshot.
    homes.answer(serverId, mutePath, { status: 503, body: { error: 'mute_state_unavailable' } });
    await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(reads()).toBe(baseline + changes.length + 1));
    await flushHookEffects();
    expect(hook.getCurrent().accountDeliveryMutesByServerId?.[serverId]).toBeNull();
});

it('refreshes the Discussion menu policy after the first successful Unmute without a socket', async () => {
    const { serverId, scopes } = await prepare(false);
    const { isDiscussionParticipantMuted, setDiscussionParticipantMuted } = await import('@/components/discussions/discussionParticipantMute');
    const mute = { kind: 'sender_session', sessionId: 'muted-discussion-agent' } as const;
    homes.answer(serverId, mutePath, { body: { scopes: [mute] } });
    await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(isDiscussionParticipantMuted(scopes(), mute.sessionId)).toBe(true));
    homes.answer(serverId, 'DELETE ' + mutePath, { select: input => {
        expect(input).toMatchObject({ scope: mute });
        homes.answer(serverId, mutePath, { body: { scopes: [] } });
        return { body: { changed: true, disposition: 'unmuted' } };
    } });

    await act(async () => {
        expect(await setDiscussionParticipantMuted({ sessionId: mute.sessionId, muted: false })).toBe(true);
    });
    expect(homes.requests.filter(request => request.path === mutePath && request.method === 'DELETE')).toHaveLength(1);
    await vi.waitFor(() => expect(isDiscussionParticipantMuted(scopes(), mute.sessionId)).toBe(false));
});

it.each(['credentials', 'account'] as const)('withdraws an in-flight mute census on %s retirement', async retirement => {
    const { serverId, hook, scopes, reads, signals } = await prepare(false);
    const release = createDeferred<void>();
    homes.answer(serverId, mutePath, { body: { scopes: [{ kind: 'sender_session', sessionId: 'late-private-source' }] }, respondAfter: release.promise });
    const before = reads();
    await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(reads()).toBe(before + 1));
    expect(hook.getCurrent().accountDeliveryMutesByServerId?.[serverId]).toBeNull();
    const pendingSignal = signals.at(-1);
    try {
        await act(async () => {
            if (retirement === 'credentials') await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId });
            else getStorage().getState().clearProfileScope();
        });
        await vi.waitFor(() => expect(pendingSignal?.aborted).toBe(true));
    } finally { await act(async () => release.resolve()); }
    await flushHookEffects();
    expect(scopes()).toBeUndefined();
    const after = reads();
    await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
    await flushHookEffects();
    expect(reads()).toBe(after);
    expect(scopes()).toBeUndefined();
});

it.each(['credentials', 'account'] as const)('admits a row-only rule candidate only for the active Home and clears it on %s retirement', async retirement => {
    const otherId = await homes.addHome({ name: 'Other rule Home', serverUrl: 'https://other-rule-home.test', accountId: 'alice' });
    const serverId = await homes.addHome({ name: 'Rule corpus', serverUrl, accountId: 'alice', currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const rule = (home: string, enabled = true) => ({ ruleId: `personal-${home}`, receiver: { kind: 'account' }, version: 0,
        inception: { createdAt: 1 }, content: { t: 'plain', v: { v: 1, enabled, policy: { preset: 'everything' },
            filter: normalizeSessionListFilterV1({ show: ['sessions'], homeServerIds: [home], scope: 'all_accessible', startedBy: ['you', 'other_account', 'triggers', 'agents'] }) } } });
    const foreign = createSessionFixture({ id: 'foreign-rule-only', serverId, ownerAccountId: 'bob', encryptionMode: 'plain',
        access: createSessionAccessFixture('view'), viewer: createSessionViewerFixture() });
    const row = { ...createPlainSessionByIdResponseFixture(foreign).session, ownerAccountId: 'bob', viewer: foreign.viewer };
    for (const id of [otherId, serverId]) {
        homes.answer(id, '/v1/features', { body: features });
        homes.answer(id, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId: id, snapshot: { status: 'ready', features } });
        homes.answer(id, '/v2/sessions', { body: { sessions: [], hasNext: false, nextCursor: null } });
        homes.answer(id, '/v2/sessions/query', { select: input => ({ body: createSessionListSourceFixture({
            sessions: id === serverId && input && typeof input === 'object' && 'scope' in input && input.scope === 'all_accessible' ? [row] : [],
            hasNext: false, nextCursor: null, attentionHasNext: false, attentionNextCursor: null,
        }) }) });
        homes.answer(id, '/v2/account/session-follow-rules', { body: { rules: [rule(id)] } });
        homes.answer(id, '/v2/account/session-follow-preferences', { body: { assigned: false, direct: false, team: false, group: false } });
        homes.answer(id, mutePath, { body: { scopes: [] } });
    }
    restored = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        configureSocket: configureConnectedServerSocketBoundary, request: createSessionReadBatchFetchBoundary(homes.request) });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    const { useActivityAttentionSummarySource } = await import('./useActivityAttentionSource');
    const { collectActivitySourceSessionAddresses } = await import('./activitySourceSessionAddresses');
    const hook = await renderHook(() => ({ membership: useActivityPersonalSessionMembership(), source: useActivityAttentionSummarySource() }), {
        wrapper: ({ children }) => <ActivityPersonalSessionMembershipProvider enabled receiverBackgroundReady>{children}</ActivityPersonalSessionMembershipProvider>,
    });
    const candidates = () => collectActivitySourceSessionAddresses(hook.getCurrent().source, false);
    await vi.waitFor(() => expect(candidates()).toContainEqual({ serverId, sessionId: foreign.id }));
    expect(hook.getCurrent().membership.membershipByServerId[serverId]).toEqual([]);
    expect(hook.getCurrent().membership.membershipByServerId[otherId]).toEqual([]);
    expect(homes.requests.filter(request => request.serverId === otherId && request.path === '/v2/sessions/query'
        && request.input && typeof request.input === 'object' && 'scope' in request.input && request.input.scope === 'all_accessible')).toHaveLength(0);
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [rule(serverId, false)] } });
    await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(candidates()).not.toContainEqual({ serverId, sessionId: foreign.id }));
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [rule(serverId)] } });
    await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(candidates()).toContainEqual({ serverId, sessionId: foreign.id }));
    const release = createDeferred<void>();
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [rule(serverId)] }, respondAfter: release.promise });
    const reads = () => homes.requests.filter(request => request.serverId === serverId && request.path === '/v2/account/session-follow-rules').length;
    const before = reads();
    await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(reads()).toBe(before + 1));
    try {
        await act(async () => {
            if (retirement === 'credentials') await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId });
            else getStorage().getState().clearProfileScope();
        });
    } finally { await act(async () => release.resolve()); }
    await flushHookEffects();
    expect(candidates()).not.toContainEqual({ serverId, sessionId: foreign.id });
    expect(hook.getCurrent().membership.followRulesByServerId?.[serverId]?.status).not.toBe('ready');
});

it('keeps the wider candidate query idle while all Follow choices are Off', async () => {
    const serverId = await homes.addHome({ name: 'Follow preferences', serverUrl, accountId: 'alice', currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const foreign = createSessionFixture({ id: 'default-only', serverId, ownerAccountId: 'bob', encryptionMode: 'plain',
        access: createSessionAccessFixture('view'), viewer: createSessionViewerFixture() });
    const row = { ...createPlainSessionByIdResponseFixture(foreign).session, ownerAccountId: 'bob', viewer: foreign.viewer };
    const wider = (input: unknown) => SessionListQueryV1Schema.safeParse(input).data?.scope === 'all_accessible';
    homes.answer(serverId, '/v2/sessions/query', { select: input => ({ body: createSessionListSourceFixture({
        sessions: wider(input) ? [row] : [], hasNext: false, nextCursor: null, attentionHasNext: false, attentionNextCursor: null,
    }) }) });
    const off = { assigned: false, direct: false, team: false, group: false };
    homes.answer(serverId, '/v2/account/session-follow-preferences', { body: off });
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [] } });
    homes.answer(serverId, mutePath, { body: { scopes: [] } });
    restored = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        configureSocket: configureConnectedServerSocketBoundary,
        request: createSessionReadBatchFetchBoundary(homes.request) });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    const { useActivityAttentionSummarySource } = await import('./useActivityAttentionSource');
    const { collectActivitySourceSessionAddresses } = await import('./activitySourceSessionAddresses');
    const hook = await renderHook(() => ({ membership: useActivityPersonalSessionMembership(), source: useActivityAttentionSummarySource() }), {
        wrapper: ({ children }) => <ActivityPersonalSessionMembershipProvider enabled receiverBackgroundReady>{children}</ActivityPersonalSessionMembershipProvider>,
    });
    const addresses = () => collectActivitySourceSessionAddresses(hook.getCurrent().source, false);
    const reads = () => homes.requests.filter(request => request.path === '/v2/sessions/query' && wider(request.input));
    await vi.waitFor(() => expect(hook.getCurrent().membership.followRulesByServerId?.[serverId]).toMatchObject({
        status: 'ready', defaultPreferences: off, rules: [],
    }));
    await flushHookEffects();
    expect(reads()).toHaveLength(0);
    expect(addresses()).not.toContainEqual({ serverId, sessionId: foreign.id });

    const assignedOnly = { ...off, assigned: true };
    homes.answer(serverId, '/v2/account/session-follow-preferences', { body: assignedOnly });
    await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(hook.getCurrent().membership.followRulesByServerId?.[serverId]).toMatchObject({
        status: 'ready', defaultPreferences: assignedOnly,
    }));
    await flushHookEffects();
    expect(reads()).toHaveLength(0);

    homes.answer(serverId, '/v2/account/session-follow-preferences', { body: { ...assignedOnly, team: true } });
    await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(addresses()).toContainEqual({ serverId, sessionId: foreign.id }));
    expect(reads()).toHaveLength(1);
});

it.each(['follow', 'rule', 'pending'] as const)('settles a foreign original only when the incumbent Inbox represents it (%s)', async representation => {
    const represented = representation !== 'pending';
    const serverId = await homes.addHome({ name: 'Receiver', serverUrl, accountId: 'alice', currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const source = createSessionFixture({ id: 'foreign-source', serverId, ownerAccountId: 'bob', seq: 1,
        encryptionMode: 'plain', latestTurnStatus: 'completed', access: createSessionAccessFixture('view'), viewer: createSessionViewerFixture({
            follow: { ...ABSENT_SESSION_FOLLOW_FACTS_V1, follows: representation === 'follow' },
            readState: represented ? { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: 10 } : { state: 'not_started' },
            ...(representation === 'follow' ? { attention: { needsAttention: true, reasons: ['unread' as const], primary: 'unread' as const,
                presentation: 'full' as const } } : {}),
            ...(representation === 'rule' ? { ruleReadStates: [{ ruleId: 'receiver-rule', ruleVersion: 0,
                readState: { state: 'tracking' as const, lastViewedSessionSeq: 0, unreadSince: 10 } }] } : {}),
        }) });
    const ownSource = createSessionFixture({ ...source, id: 'own-source', ownerAccountId: 'alice', access: createSessionAccessFixture('owner') });
    const siblings = represented ? [] : Array.from({ length: 5 }, (_, index) => createSessionFixture({
        ...source, id: `foreign-sibling-${index}`,
    }));
    const offScreen = createSessionFixture({ ...source, id: 'newly-shared-source' });
    const gapSource = createSessionFixture({ ...source, id: 'offline-source' });
    const candidates = [source, ...siblings];
    const readyToDeliver = new Set(represented ? [source.id] : [offScreen.id, gapSource.id]);
    const delivered: { sourceSessionId: string; delivered: typeof SESSION_FOLLOW_ZERO_FRONTIER_V1 }[] = [];
    const rule = { ruleId: 'receiver-rule', receiver: { kind: 'account' }, version: 0, inception: { createdAt: 1 },
        content: { t: 'plain', v: { v: 1, enabled: true, policy: { preset: 'everything' },
            filter: normalizeSessionListFilterV1({ show: ['sessions'], homeServerIds: [serverId], scope: 'all_accessible', startedBy: ['you', 'other_account', 'triggers', 'agents'] }) } } };
    homes.answer(serverId, '/v2/sessions', { body: { sessions: [], hasNext: false, nextCursor: null } });
    homes.answer(serverId, '/v2/sessions/query', { select: input => ({ body: createSessionListSourceFixture({
        sessions: input && typeof input === 'object' && 'scope' in input && input.scope === 'all_accessible'
            ? [...candidates, ownSource].map(session => ({ ...createPlainSessionByIdResponseFixture(session).session, ownerAccountId: session.ownerAccountId,
                viewer: session.viewer })) : [],
        hasNext: false, nextCursor: null, attentionHasNext: false, attentionNextCursor: null,
    }) }) });
    homes.answer(serverId, '/v2/account/session-follow-rules', { select: () => ({ body: { rules: [{ ...rule, sources: delivered }] } }) });
    homes.answer(serverId, '/v2/account/session-follow-preferences', { body: { assigned: false, direct: false, team: false, group: false } });
    homes.answer(serverId, mutePath, { body: { scopes: [] } });
    homes.answer(serverId, '/v2/cursor', { body: { cursor: 0, changesFloor: 0 } });
    let changePage: { changes: ChangeEntry[]; nextCursor: number } = { changes: [], nextCursor: 0 };
    homes.answer(serverId, '/v2/changes', { select: (_input, request) => ({
        body: Number(new URL(request.url).searchParams.get('after')) < changePage.nextCursor
            ? changePage : { changes: [], nextCursor: changePage.nextCursor },
    }) });
    let finishedTurnArrived = false;
    for (const session of [...candidates, ownSource, offScreen, gapSource]) {
        const response = createPlainSessionByIdResponseFixture(session);
        const viewer = session === source && represented ? session.viewer : createSessionViewerFixture({
            follow: { ...ABSENT_SESSION_FOLLOW_FACTS_V1, follows: true },
            readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: 10 },
            attention: { needsAttention: true, reasons: ['unread'], primary: 'unread', presentation: 'full' },
        });
        homes.answer(serverId, `/v2/sessions/${session.id}`, { select: () => ({ body: { session: {
            ...response.session, ownerAccountId: session.ownerAccountId, viewer: readyToDeliver.has(session.id) ? viewer : session.viewer,
            ...(session === source && finishedTurnArrived ? { seq: 2 } : {}),
        } } }) });
        homes.answer(serverId, `/v1/sessions/${session.id}/messages`, { select: (_input, request) => {
            const afterSeq = Number(new URL(request.url).searchParams.get('afterSeq'));
            const messages = [{
                id: 'original-message', localId: 'original-local', seq: 1, createdAt: 10, messageRole: 'agent',
                content: { t: 'plain', v: session === gapSource
                    ? { role: 'agent', content: { type: 'event', id: 'ready-event', data: { type: 'ready', completedTurnId: 'offline-turn' } } }
                    : { role: 'agent', content: { type: 'acp', agentId: 'codex',
                        data: { type: 'message', message: 'Committed update' } } } },
            }];
            if (session === source && finishedTurnArrived) messages.push({
                id: 'new-terminal-message', localId: 'new-terminal-local', seq: 2, createdAt: 20, messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent',
                    content: { type: 'event', id: 'new-ready-event', data: { type: 'ready', completedTurnId: 'new-turn' } } } },
            });
            return { body: { messages: messages.filter(message => message.seq > afterSeq), hasMore: false, nextAfterSeq: null } };
        } });
        homes.answer(serverId, `POST /v2/sessions/${session.id}/follows/occurrence-routes`, { select: input => {
            const { originals } = SessionFollowObserveAccountSourceRoutesRequestV1Schema.parse(input);
            return { body: { ok: true, v: 1, sourceSessionId: session.id,
                originals: originals.map(() => ({ originalCreatedAt: 10 })),
                receiverEvaluation: { ownerAccountId: session.ownerAccountId, production: 'source' } } };
        } });
    }
    let acceptedEffects = 0;
    const progressPath = '/v2/account/session-follow-rules/personal-progress';
    homes.answer(serverId, `POST ${progressPath}`, { select: input => {
        const progress = SessionFollowPersonalProgressRequestV1Schema.parse(input);
        if (!('evaluation' in progress)) throw new Error('Expected receiver progress');
        const index = delivered.findIndex(source => source.sourceSessionId === progress.sourceSessionId);
        const previous = delivered[index]?.delivered ?? SESSION_FOLLOW_ZERO_FRONTIER_V1;
        let next = previous;
        if ('sourceTurn' in progress) {
            if (progress.terminalSourceMessage.seq > previous.readyEventSeq) {
                next = { ...previous, turn: progress.sourceTurn, readyEventSeq: progress.terminalSourceMessage.seq };
            }
        } else if ('sourceMessage' in progress && progress.sourceMessage) {
            if (progress.sourceMessage.seq > previous.transcriptSeq) next = { ...previous, transcriptSeq: progress.sourceMessage.seq };
        } else {
            throw new Error('Expected transcript or terminal Turn progress');
        }
        const alreadyRepresented = next === previous;
        if (!alreadyRepresented) {
            acceptedEffects++;
            const sourceProgress = { sourceSessionId: progress.sourceSessionId, delivered: next };
            if (index < 0) delivered.push(sourceProgress);
            else delivered[index] = sourceProgress;
        }
        return { body: { accepted: true, alreadyRepresented } };
    } });
    restored = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        configureSocket: configureConnectedServerSocketBoundary,
        request: createSessionReadBatchFetchBoundary(homes.request) });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    if (!represented) vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    if (!represented) {
        const hidden = await renderHook(() => useActivityPersonalSessionMembership(), {
            wrapper: ({ children }) => <ActivityPersonalSessionMembershipProvider enabled>{children}</ActivityPersonalSessionMembershipProvider>,
        });
        await vi.waitFor(() => expect(hidden.getCurrent().followRulesByServerId?.[serverId]?.status).toBe('ready'));
        for (let cycle = 0; cycle < 6; cycle++) {
            await flushHookEffects({ cycles: 1, advanceTimersMs: 100 });
        }
        const receiverReads = homes.requests.filter(({ path, input }) =>
            /\/(?:messages|follows\/occurrence-routes)$/.test(path)
            || (path === '/v2/sessions/query' && input && typeof input === 'object'
                && 'scope' in input && input.scope === 'all_accessible'));
        expect(receiverReads.map(({ path }) => path)).toEqual([]);
        await hidden.unmount();
    }
    const publications = new Set<ReturnType<typeof useActivityPersonalSessionMembership>>();
    const ruleChoices = new Set<ReturnType<typeof useActivityFollowRulesByServerId>>();
    const hook = await renderHook(() => {
        const membership = useActivityPersonalSessionMembership();
        publications.add(membership);
        ruleChoices.add(useActivityFollowRulesByServerId());
        return membership;
    }, {
        wrapper: ({ children }) => <ActivityPersonalSessionMembershipProvider enabled receiverBackgroundReady>{children}</ActivityPersonalSessionMembershipProvider>,
    });
    await vi.waitFor(() => expect(hook.getCurrent().followRulesByServerId?.[serverId]?.status).toBe('ready'));
    await vi.waitFor(() => expect(homes.requests.some(request => request.path === '/v2/sessions/query'
        && request.input && typeof request.input === 'object' && 'scope' in request.input && request.input.scope === 'all_accessible')).toBe(true));
    if (represented) {
        await vi.waitFor(() => expect(homes.requests.filter(request => request.path === '/v2/account/session-follow-rules/personal-progress')).toHaveLength(1));
        expect(homes.requests.find(request => request.path === '/v2/account/session-follow-rules/personal-progress')?.input).toMatchObject({
            evaluation: 'receiver', production: 'source', sourceSessionId: source.id,
            rules: [{ ruleId: 'receiver-rule', ruleVersion: 0 }], sourceMessage: { localId: 'original-local', seq: 1 },
        });
    } else {
        await vi.waitFor(() => expect(Object.keys(hook.getCurrent().receiverRuleEvaluationByServerId?.[serverId]?.pendingBySourceSessionId ?? {}).sort())
            .toEqual(candidates.map(session => session.id).sort()));
        await flushHookEffects();
        expect(homes.requests.filter(request => request.path === '/v2/account/session-follow-rules/personal-progress')).toHaveLength(0);
    }
    const isScalarAdmission = ({ path }: { path: string }) => /^\/v2\/sessions\/[^/]+\/follows\/occurrence-routes$/.test(path);
    const coldRoutes = homes.requests.filter(isScalarAdmission).length;
    const readsBefore = homes.requests.length;
    await act(async () => {
        for (let index = 0; index < 1_000; index++) publishHomeAccountChange(serverId, [`machine-${index}`], { changeKinds: ['machine'] });
        publishHomeAccountChange(serverId, [source.id], { changeKinds: ['session'], sessionListQueryAffects: false });
    });
    await flushHookEffects();
    expect(homes.requests.slice(readsBefore).filter(request => request.path === '/v2/account/session-follow-rules')).toHaveLength(0);
    expect(homes.requests.filter(request => request.path === '/v2/account/session-follow-rules/personal-progress')).toHaveLength(represented ? 1 : 0);
    expect(homes.requests.filter(request => request.path.startsWith('/v1/sessions/own-source/messages'))).toHaveLength(0);
    if (!represented) {
        const observed = () => homes.requests.filter(isScalarAdmission).map(request => request.path);
        const queries = () => homes.requests.filter(request => request.path === '/v2/sessions/query');
        const changesSince = (before: number) => observed().slice(before);
        const route = (id: string) => `/v2/sessions/${id}/follows/occurrence-routes`;
        const record = (label: string, before: { routes: number; queries: number }) => {
            const counts = { routes: changesSince(before.routes), queries: queries().length - before.queries };
            console.info('Follow HTTP count', label, counts.routes.length, counts.queries, 'publications', publications.size);
            return counts;
        };
        const mark = () => {
            publications.clear();
            return { routes: observed().length, queries: queries().length };
        };
        expect(hook.getCurrent().membershipByServerId[serverId]).toEqual([]);
        expect(new Set(observed())).toEqual(new Set(candidates.map(session => route(session.id))));
        const exhaustiveQueries = queries().filter(request => request.input && typeof request.input === 'object'
            && 'scope' in request.input && request.input.scope === 'all_accessible');
        console.info('Follow HTTP count cold', coldRoutes, queries().length, 'exhaustive', exhaustiveQueries.length);

        let before = mark();
        await flushHookEffects({ cycles: 1, advanceTimersMs: 60_000 });
        expect.soft(record('settled 60-second idle', before)).toEqual({ routes: [], queries: 0 });

        before = mark();
        await act(async () => publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true }));
        await flushHookEffects();
        expect.soft(record('equal reconnect', before)).toEqual({ routes: [], queries: 0 });
        expect.soft(publications.size).toBe(0);

        before = mark();
        const { invalidateSessionListQueryHome } = await import('@/sync/domains/session/listing/sessionListQueryInvalidation');
        await act(async () => { await invalidateSessionListQueryHome(serverId); });
        await flushHookEffects();
        expect.soft(record('explicit equal refresh', before)).toEqual({ routes: [], queries: 2 });

        before = mark();
        const { sync } = await import('@/sync/syncEngine');
        const runtime = sync as unknown as {
            changesCursor: string | null;
            handleUpdate(update: { id: string; seq: number; createdAt: number; body: { t: 'account-change' } }): Promise<void>;
        };
        changePage = { nextCursor: 1, changes: [{ kind: 'session', entityId: source.id, cursor: 1, changedAt: 11,
            hint: { metadataVersion: 2, followSourceChanged: false, followSourceUnchangedSinceCursor: 0, followReceiverAvailabilityChanged: false } }] };
        await act(async () => runtime.handleUpdate({ id: 'projection-after-send', seq: 1, createdAt: 11, body: { t: 'account-change' } }));
        await vi.waitFor(() => expect(runtime.changesCursor).toBe('1'));
        await flushHookEffects({ cycles: 2, advanceTimersMs: 60_000 });
        expect.soft(record('projection-only echo followed by 60 seconds idle', before)).toEqual({ routes: [], queries: 0 });

        before = mark();
        const choicesBefore = [...ruleChoices].at(-1);
        ruleChoices.clear();
        readyToDeliver.add(source.id);
        changePage = { nextCursor: 3, changes: [{ kind: 'session', entityId: source.id, cursor: 3, changedAt: 13,
            hint: { metadataVersion: 3, followSourceChanged: false, followSourceUnchangedSinceCursor: 2, followReceiverAvailabilityChanged: false } }] };
        await act(async () => runtime.handleUpdate({ id: 'new-original-then-projection', seq: 3, createdAt: 13, body: { t: 'account-change' } }));
        await vi.waitFor(() => expect(runtime.changesCursor).toBe('3'));
        await vi.waitFor(() => expect(acceptedEffects).toBe(1));
        await flushHookEffects();
        expect.soft(record('one changed source', before)).toEqual({ routes: [route(source.id)], queries: 0 });
        // Every Session row reads these choices: an accepted event publishes its progress, not new choices.
        expect.soft(publications.size).toBeGreaterThan(0);
        expect.soft([...ruleChoices].every(choices => choices === choicesBefore)).toBe(true);
        const beforeSettledIdle = homes.requests.length;
        await flushHookEffects({ cycles: 1, advanceTimersMs: 60_000 });
        expect(homes.requests.slice(beforeSettledIdle).filter(request =>
            request.path === '/v2/sessions/query' || request.path === '/v2/sessions/read-batch'
            || request.path === '/v2/changes' || request.path.startsWith('/v2/account/settings/history/')
            || request.path.endsWith('/messages') || request.path.endsWith('/follows/occurrence-routes'))).toEqual([]);

        before = mark();
        const beforeShare = homes.requests.length;
        await act(async () => publishHomeAccountChange(serverId, [offScreen.id, siblings[0]!.id], {
            feedPageConsumed: true, changeKinds: ['share', 'machine'], sessionFollowSourceIds: [offScreen.id], sessionListQueryAffects: false,
        }));
        await vi.waitFor(() => expect(acceptedEffects).toBe(2));
        await flushHookEffects();
        expect.soft(record('exact off-screen share', before)).toEqual({ routes: [route(offScreen.id)], queries: 0 });
        expect(homes.requests.slice(beforeShare).filter(request => [
            '/v2/account/session-follow-rules', '/v2/account/session-follow-preferences', mutePath,
        ].includes(request.path))).toHaveLength(0);

        before = mark();
        await act(async () => publishHomeAccountChange(serverId, [ownSource.id], { changeKinds: ['share'], sessionListQueryAffects: true }));
        await vi.waitFor(() => expect(hook.getCurrent().statesByServerId[serverId]?.phase).toBe('ready'));
        await flushHookEffects();
        expect.soft(record('real list invalidation', before)).toEqual({ routes: [], queries: 2 });

        before = mark();
        candidates.push(gapSource);
        await act(async () => publishHomeAccountChange(serverId, undefined, { source: 'snapshot' }));
        await vi.waitFor(() => expect(acceptedEffects).toBe(3));
        await flushHookEffects();
        expect(homes.requests.find(request => request.path === progressPath && request.input && typeof request.input === 'object'
            && 'sourceSessionId' in request.input && request.input.sourceSessionId === gapSource.id)?.input).toMatchObject({
            sourceTurn: { id: 'offline-turn', status: 'completed' }, terminalSourceMessage: { localId: 'original-local', seq: 1 },
        });
        const gap = record('snapshot repair', before);
        expect.soft(gap.routes.filter(path => path === route(gapSource.id))).toHaveLength(1);
        expect.soft(gap.queries).toBe(2);

        before = mark();
        await act(async () => publishHomeAccountChange(serverId, [gapSource.id], { changeKinds: ['session'], sessionListQueryAffects: false }));
        await flushHookEffects();
        expect.soft(record('delivered Turn frontier', before)).toEqual({ routes: [], queries: 0 });

        before = mark();
        finishedTurnArrived = true;
        changePage = { nextCursor: 4, changes: [{ kind: 'account', entityId: buildSessionFollowReceiverChangeEntityIdV1(source.id),
            cursor: 4, changedAt: 14, hint: null }] };
        const turnWake = { id: 'finished-turn-demand', seq: 4, createdAt: 14, body: { t: 'account-change' as const } };
        await act(async () => runtime.handleUpdate(turnWake));
        await vi.waitFor(() => expect(runtime.changesCursor).toBe('4'));
        await vi.waitFor(() => expect(acceptedEffects).toBe(4));
        await flushHookEffects();
        expect.soft(record('one new finished Turn', before)).toEqual({ routes: [route(source.id)], queries: 0 });
        expect(homes.requests.filter(request => request.path === progressPath).at(-1)?.input).toMatchObject({
            sourceTurn: { id: 'new-turn', status: 'completed' }, terminalSourceMessage: { localId: 'new-terminal-local', seq: 2 },
        });

        before = mark();
        await act(async () => runtime.handleUpdate({ ...turnWake, id: 'finished-turn-demand-repeated' }));
        await flushHookEffects({ cycles: 2, advanceTimersMs: 60_000 });
        expect.soft(record('unchanged finished Turn', before)).toEqual({ routes: [], queries: 0 });
        expect(acceptedEffects).toBe(4);
    }
    await act(async () => getStorage().getState().clearProfileScope());
    await flushHookEffects();
    const receiverReads = () => homes.requests.filter(request => request.path.includes('/messages')
        || request.path.includes('/session-follow-rules') || request.path.includes('/follows/occurrence-routes'));
    const retiredReads = receiverReads();
    const retiredQueries = homes.requests.filter(request => request.path === '/v2/sessions/query').length;
    await act(async () => publishHomeAccountChange(serverId, [source.id], { changeKinds: ['session'], sessionListQueryAffects: false }));
    await flushHookEffects();
    expect(receiverReads()).toEqual(retiredReads);
    expect(homes.requests.filter(request => request.path === '/v2/sessions/query')).toHaveLength(retiredQueries);
});

it('keeps personal membership identity when an equal refetch moves only the query lifecycle', async () => {
    const serverId = await homes.addHome({ name: 'Refetch', serverUrl, accountId: 'alice', currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const sessions = ['own-one', 'own-two'].map(id => createSessionFixture({ id, serverId, ownerAccountId: 'alice', seq: 1,
        encryptionMode: 'plain', access: createSessionAccessFixture('owner'), viewer: createSessionViewerFixture() }));
    homes.answer(serverId, '/v2/sessions', { body: { sessions: [], hasNext: false, nextCursor: null } });
    homes.answer(serverId, '/v2/sessions/query', { body: createSessionListSourceFixture({
        sessions: sessions.map(session => ({ ...createPlainSessionByIdResponseFixture(session).session, ownerAccountId: 'alice',
            viewer: session.viewer })),
        hasNext: false, nextCursor: null, attentionHasNext: false, attentionNextCursor: null,
    }) });
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [] } });
    homes.answer(serverId, '/v2/account/session-follow-preferences', { body: { assigned: true, direct: false, team: false, group: false } });
    homes.answer(serverId, mutePath, { body: { scopes: [] } });
    restored = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        configureSocket: configureConnectedServerSocketBoundary,
        request: createSessionReadBatchFetchBoundary(homes.request) });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    const membershipIdentities = new Set<object>();
    const hook = await renderHook(() => {
        const membership = useActivityPersonalSessionMembership();
        membershipIdentities.add(membership.membershipByServerId);
        return membership;
    }, {
        wrapper: ({ children }) => <ActivityPersonalSessionMembershipProvider enabled receiverBackgroundReady>{children}</ActivityPersonalSessionMembershipProvider>,
    });
    await vi.waitFor(() => expect([...hook.getCurrent().membershipByServerId[serverId] ?? []].sort()).toEqual(['own-one', 'own-two']));
    await vi.waitFor(() => expect(hook.getCurrent().statesByServerId[serverId]?.phase).toBe('ready'));
    await flushHookEffects();
    const before = hook.getCurrent();
    const queryReads = () => homes.requests.filter(request => request.serverId === serverId && request.path === '/v2/sessions/query').length;
    const readsBefore = queryReads();
    membershipIdentities.clear();

    const { invalidateSessionListQueryHome } = await import('@/sync/domains/session/listing/sessionListQueryInvalidation');
    for (let index = 0; index < 3; index++) {
        await act(async () => { await invalidateSessionListQueryHome(serverId); });
        await vi.waitFor(() => expect(hook.getCurrent().statesByServerId[serverId]?.phase).toBe('ready'));
    }
    await flushHookEffects();

    expect(queryReads()).toBe(readsBefore + 3);
    // The lifecycle genuinely moved; the membership facts did not.
    expect(hook.getCurrent().statesByServerId).not.toBe(before.statesByServerId);
    expect(hook.getCurrent().membershipByServerId).toBe(before.membershipByServerId);
    expect([...membershipIdentities]).toEqual([before.membershipByServerId]);
});

it('batches the cold Follow candidate census on a 665-Machine Home and stays quiet once settled', async () => {
    const serverId = await homes.addHome({ name: 'Fleet', serverUrl, accountId: 'alice', currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });

    const machines = Array.from({ length: 665 }, (_, index) => createPlainMachineRowFixture({
        id: `machine-${index}`, accountId: 'alice',
    }));
    const sessions = machines.map(({ id }, index) => createSessionFixture({
        id: `owned-${index}`, serverId, ownerAccountId: 'alice',
        metadata: { machineId: id }, encryptionMode: 'plain',
        access: createSessionAccessFixture('owner'), viewer: createSessionViewerFixture(),
    }));
    const rows = sessions.map(session => ({
        ...createPlainSessionByIdResponseFixture(session).session, ownerAccountId: 'alice', viewer: session.viewer,
    }));
    for (const row of rows) homes.answer(serverId, `/v2/sessions/${row.id}`, { body: { session: row } });
    homes.answer(serverId, '/v1/machines', { body: machines });
    const emptySessionPage = { sessions: [], hasNext: false, nextCursor: null };
    homes.answer(serverId, '/v2/sessions', { body: emptySessionPage });
    homes.answer(serverId, '/v2/sessions/active', { body: emptySessionPage });
    homes.answer(serverId, '/v2/cursor', { body: { cursor: 0, changesFloor: 0 } });
    let changePage: { changes: ChangeEntry[]; nextCursor: number } = { changes: [], nextCursor: 0 };
    homes.answer(serverId, '/v2/changes', { select: (_input, request) => ({
        body: Number(new URL(request.url).searchParams.get('after')) < changePage.nextCursor
            ? changePage : { changes: [], nextCursor: changePage.nextCursor },
    }) });
    homes.answer(serverId, '/v2/sessions/query', { select: input => {
        const query = SessionListQueryV1Schema.parse(input);
        const corpus = query.scope === 'all_accessible' ? rows.filter(row => (row.archivedAt != null) === (query.storage === 'archived')) : [];
        const previousId = query.cursor ? decodeV2SessionListCursorV1(query.cursor) : null;
        const offset = previousId ? corpus.findIndex(row => row.id === previousId) + 1 : 0;
        const page = corpus.slice(offset, offset + (query.limit ?? SESSION_LIST_PAGE_DEFAULT_LIMIT));
        const hasNext = offset + page.length < corpus.length;
        return { body: createSessionListSourceFixture({
            sessions: page, hasNext, nextCursor: hasNext ? encodeV2SessionListCursorV1(page.at(-1)!.id) : null,
            attentionHasNext: false, attentionNextCursor: null,
        }) };
    } });
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [{
        ruleId: 'fleet-rule', receiver: { kind: 'account' }, version: 0, inception: { createdAt: 1 }, sources: [],
        content: { t: 'plain', v: { v: 1, enabled: true, policy: { preset: 'everything' },
            filter: normalizeSessionListFilterV1({ show: ['sessions'], homeServerIds: [serverId],
                scope: 'all_accessible', startedBy: ['you', 'other_account', 'triggers', 'agents'] }) } },
    }] } });
    homes.answer(serverId, '/v2/account/session-follow-preferences', { body: { assigned: false, direct: false, team: false, group: false } });
    homes.answer(serverId, mutePath, { body: { scopes: [] } });
    const batchSizes: number[] = [];
    const request = createSessionReadBatchFetchBoundary(homes.request);
    restored = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (url, init) => {
            if (new URL(String(url)).pathname === '/v2/sessions/read-batch' && init?.method === 'POST') {
                const batch = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init.body)));
                batchSizes.push(batch.sessionIds.filter(id => id.startsWith('owned-')).length);
            }
            return request(url, init);
        } });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    await vi.waitFor(() => expect(getStorage().getState().machineListByServerId[serverId]).toHaveLength(machines.length));
    const hook = await renderHook(() => useActivityPersonalSessionMembership(), {
        wrapper: ({ children }) => <ActivityPersonalSessionMembershipProvider enabled receiverBackgroundReady>{children}</ActivityPersonalSessionMembershipProvider>,
    });
    const candidateReads = () => homes.requests.filter(request => request.path === '/v2/sessions/query'
        && (request.input as { scope?: string } | undefined)?.scope === 'all_accessible').length;
    const candidateIds = () => hook.getCurrent().ruleSessionMembershipByServerId?.[serverId];
    await vi.waitFor(() => expect(candidateIds()).toHaveLength(sessions.length), { timeout: 10_000 });
    expect(candidateIds()).toEqual(sessions.map(session => session.id));
    const coldReads = candidateReads();
    console.info('Fleet Follow candidate reads', coldReads);
    expect.soft(coldReads).toBe(Math.ceil(sessions.length / SESSION_LIST_PAGE_MAX_LIMIT));

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const queriesBeforeIdle = homes.requests.filter(request => request.path === '/v2/sessions/query').length;
    for (let minute = 0; minute < 3; minute++) {
        await flushHookEffects({ cycles: 1, advanceTimersMs: 60_000 });
        expect(homes.requests.filter(request => request.path === '/v2/sessions/query')).toHaveLength(queriesBeforeIdle);
    }
    vi.useRealTimers();
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { readSessionListRowsForServerId } = await import('@/sync/domains/session/listing/sessionListRowStateLookup');
    const { readSessionFollowRuleInputs } = await import('@/sync/api/session/sessionFollowRulesApi');
    const { visitSessionFollowPersonalReceiverOriginals } = await import('@/sync/api/session/sessionFollowPersonalReceiverApi');
    const lifetime = captureActiveServerAccountScopeLifetime();
    const snapshot = await readSessionFollowRuleInputs(serverId);
    if (!lifetime || snapshot.status !== 'ready') throw new Error('Missing fixture Follow authority');
    const publishedRows = readSessionListRowsForServerId(getStorage().getState().sessionListRowsByServerId, serverId);
    expect(sessions.filter(session => publishedRows?.[session.id]?.ownerAccountId === 'alice')).toHaveLength(sessions.length);
    const currentnessReads = () => homes.requests.filter(request => request.path === '/v1/account/encryption/currentness').length;
    const currentnessBeforeOwned = currentnessReads();
    batchSizes.length = 0;
    await visitSessionFollowPersonalReceiverOriginals({ lifetime, snapshot, sourceSessionIds: sessions.map(session => session.id),
        onOccurrence: async () => { throw new Error('The receiver cannot evaluate local originals'); } });
    console.info('Fleet Follow owned snapshot batch sizes', batchSizes);
    expect.soft(batchSizes.filter(size => size > 0)).toEqual([]);
    expect.soft(currentnessReads() - currentnessBeforeOwned).toBe(0);

    const { sync } = await import('@/sync/syncEngine');
    const runtime = sync as unknown as {
        changesCursor: string | null;
        handleUpdate(update: ApiUpdateContainer): Promise<void>;
    };
    const updated = { ...rows[0]!, metadataVersion: 2, updatedAt: rows[0]!.updatedAt + 1 };
    homes.answer(serverId, `/v2/sessions/${updated.id}`, { body: { session: updated } });
    changePage = { nextCursor: 1, changes: [{ kind: 'session', entityId: updated.id, cursor: 1, changedAt: updated.updatedAt,
        hint: { metadataVersion: updated.metadataVersion, followSourceChanged: false, followReceiverAvailabilityChanged: false } }] };
    batchSizes.length = 0;
    const queriesBeforeRow = homes.requests.filter(request => request.path === '/v2/sessions/query').length;
    await act(async () => runtime.handleUpdate({ id: 'one-fleet-row', seq: 1, createdAt: updated.updatedAt, body: { t: 'account-change' } }));
    await vi.waitFor(() => expect(runtime.changesCursor).toBe('1'));
    expect(batchSizes).toEqual([1]);
    expect(homes.requests.filter(request => request.path === '/v2/sessions/query')).toHaveLength(queriesBeforeRow);
    expect(new Set(candidateIds())).toEqual(new Set(sessions.map(session => session.id)));

    const archivedAt = updated.updatedAt + 1;
    const archived = { ...updated, archivedAt, updatedAt: archivedAt };
    rows[0] = archived;
    homes.answer(serverId, `/v2/sessions/${archived.id}`, { body: { session: archived } });
    changePage = { nextCursor: 2, changes: [{ kind: 'session', entityId: archived.id, cursor: 2, changedAt: archivedAt,
        hint: { archivedAt, followReceiverAvailabilityChanged: true, followReceiverAvailabilityChangedAtCursor: 2,
            pendingExecutionRunIds: [] } }] };
    batchSizes.length = 0;
    await act(async () => runtime.handleUpdate({ id: 'archive-fleet-row', seq: 2, createdAt: archivedAt,
        body: { t: 'account-change', changeKinds: ['session'], entityIds: [archived.id],
            sessionSystemRecords: [{ sessionId: archived.id }] } }));
    await vi.waitFor(() => expect(runtime.changesCursor).toBe('2'));
    expect(batchSizes).toEqual([1]);
    expect(homes.requests.filter(request => request.path === '/v2/sessions/query')).toHaveLength(queriesBeforeRow);
    await vi.waitFor(() => expect(candidateIds()).not.toContain(archived.id));

    const removed = rows.pop()!;
    await act(async () => publishHomeAccountChange(serverId, [removed.id], { changeKinds: ['share'], sessionListQueryAffects: true }));
    await vi.waitFor(() => expect(candidateIds()).toHaveLength(rows.length - 1));
    expect(candidateIds()).toEqual(rows.filter(row => row.archivedAt == null).map(row => row.id));
    expect(candidateReads() - coldReads).toBe(coldReads);

});

it.each([false, true])('opens the Follow candidate corpus on presentation or background readiness (capable Home: %s)', async (capableHome) => {
    const warmCache = await import('@/sync/domains/state/warmCachePersistence');
    await warmCache.prepareWarmCacheStorage();
    const serverId = await homes.addHome({ name: 'Census Home', serverUrl, accountId: 'alice', currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
    if (capableHome) Object.assign(features.features.sessions.filteredListing, { accountFollowCandidatesVersion: 1 });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const machines = [createPlainMachineRowFixture({ id: 'machine-0', accountId: 'alice' })];
    const rows = Array.from({ length: 2 * SESSION_LIST_PAGE_MAX_LIMIT + 1 }, (_, index) => createSessionFixture({
        id: `census-${index}`, serverId, ownerAccountId: 'alice', metadata: { machineId: 'machine-0' }, encryptionMode: 'plain',
        access: createSessionAccessFixture('owner'), viewer: createSessionViewerFixture(),
    })).map(session => ({ ...createPlainSessionByIdResponseFixture(session).session, ownerAccountId: 'alice', viewer: session.viewer }));
    for (const row of rows) homes.answer(serverId, `/v2/sessions/${row.id}`, { body: { session: row } });
    homes.answer(serverId, '/v1/machines', { body: machines });
    const emptySessionPage = { sessions: [], hasNext: false, nextCursor: null };
    homes.answer(serverId, '/v2/sessions', { body: emptySessionPage });
    homes.answer(serverId, '/v2/sessions/active', { body: emptySessionPage });
    let changePage: { changes: ChangeEntry[]; nextCursor: number } = { changes: [], nextCursor: 0 };
    let changesFloor = 0;
    homes.answer(serverId, '/v2/cursor', { select: () => ({ body: { cursor: changePage.nextCursor, changesFloor } }) });
    homes.answer(serverId, '/v2/changes', { select: (_input, request) => ({
        body: Number(new URL(request.url).searchParams.get('after')) < changePage.nextCursor
            ? changePage : { changes: [], nextCursor: changePage.nextCursor },
    }) });
    const candidates = [rows[0]!, rows.at(-2)!, rows.at(-1)!];
    homes.answer(serverId, '/v2/sessions/query', { select: input => {
        const query = SessionListQueryV1Schema.parse(input);
        const narrowed = (input as { accountFollowCandidates?: true }).accountFollowCandidates === true;
        if (narrowed && !capableHome) throw new Error('Older strict endpoint received an unsupported selector');
        const corpus = query.scope === 'all_accessible' && query.storage !== 'archived'
            ? (narrowed ? candidates : rows).filter(row => row.archivedAt == null) : [];
        const previousId = query.cursor ? decodeV2SessionListCursorV1(query.cursor) : null;
        const offset = previousId ? corpus.findIndex(row => row.id === previousId) + 1 : 0;
        const page = corpus.slice(offset, offset + (query.limit ?? SESSION_LIST_PAGE_DEFAULT_LIMIT));
        const hasNext = offset + page.length < corpus.length;
        return { body: createSessionListSourceFixture({ sessions: page, hasNext,
            nextCursor: hasNext ? encodeV2SessionListCursorV1(page.at(-1)!.id) : null, attentionHasNext: false, attentionNextCursor: null }) };
    } });
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [{
        ruleId: 'census-rule', receiver: { kind: 'account' }, version: 0, inception: { createdAt: 1 }, sources: [],
        content: { t: 'plain', v: { v: 1, enabled: true, policy: { preset: 'everything' },
            filter: normalizeSessionListFilterV1({ show: ['sessions'], homeServerIds: [serverId],
                scope: 'all_accessible', startedBy: ['you', 'other_account', 'triggers', 'agents'] }) } },
    }] } });
    homes.answer(serverId, '/v2/account/session-follow-preferences', { body: { assigned: false, direct: false, team: false, group: false } });
    homes.answer(serverId, mutePath, { body: { scopes: [] } });
    const batchIds: string[] = [];
    const request = createSessionReadBatchFetchBoundary(homes.request);
    restored = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (url, init) => {
            if (new URL(String(url)).pathname === '/v2/sessions/read-batch' && init?.method === 'POST') {
                batchIds.push(...SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init.body))).sessionIds);
            }
            return request(url, init);
        } });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    const mount = () => renderHook(() => useActivityPersonalSessionMembership(), {
        wrapper: ({ children }) => <ActivityPersonalSessionMembershipProvider enabled receiverBackgroundReady>{children}</ActivityPersonalSessionMembershipProvider>,
    });
    const candidateReads = () => homes.requests.filter(request => request.path === '/v2/sessions/query'
        && (request.input as { scope?: string } | undefined)?.scope === 'all_accessible').length;
    const expected = (capableHome ? candidates : rows).map(row => row.id);
    const { useActivityOverviewWithItems, useHomeCompletedBots } = await import('./useActivityOverview');
    let membership: ReturnType<typeof useActivityPersonalSessionMembership> | undefined;
    function Probe() {
        membership = useActivityPersonalSessionMembership();
        return null;
    }
    function VisibleActivity() {
        useHomeCompletedBots();
        return null;
    }
    function BackgroundActivity() {
        useActivityOverviewWithItems({}, true);
        return null;
    }
    const shell = (ready: boolean, activity: boolean) => <ActivityPersonalSessionMembershipProvider enabled receiverBackgroundReady={ready}>
        <Probe />
        {!capableHome ? <BackgroundActivity /> : null}
        {activity ? <VisibleActivity /> : null}
    </ActivityPersonalSessionMembershipProvider>;
    const first = await renderScreen(shell(false, false));
    await vi.waitFor(() => expect(membership?.followRulesByServerId?.[serverId]?.status).toBe('ready'));
    await flushHookEffects();
    expect(candidateReads()).toBe(0);
    // Cover both a Home presenter arriving before the curtain and the widget/live Activity reader waiting for readiness.
    await first.update(shell(!capableHome, capableHome));
    await vi.waitFor(() => expect(membership?.ruleSessionMembershipByServerId?.[serverId]).toEqual(expected), { timeout: 10_000 });
    const coldReads = candidateReads();
    expect(coldReads).toBe(Math.ceil(expected.length / SESSION_LIST_PAGE_MAX_LIMIT));
    if (capableHome) {
        await vi.waitFor(() => expect(Object.values(warmCache.loadSessionListQueryMembershipWarmCacheEntries(serverId, 'alice')))
            .toContainEqual(expect.objectContaining({ sessionIds: expected, coverage: expect.objectContaining({ cursor: '0' }) })));
    }
    await first.unmount();

    // Activity opens again on the same device and Account, with nothing changed on the Home.
    const second = await mount();
    await vi.waitFor(() => expect(second.getCurrent().ruleSessionMembershipByServerId?.[serverId]).toEqual(expected), { timeout: 10_000 });
    expect(candidateReads() - coldReads).toBe(0);
    if (!capableHome) {
        await second.unmount();
        return;
    }

    const { disconnectActiveServerConnection, restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const credentials = restored.credentials;
    await act(async () => disconnectActiveServerConnection());
    await second.unmount();

    batchIds.length = 0;
    await restoreConnectionToActiveServer(credentials);
    const unchanged = await mount();
    await vi.waitFor(() => expect(unchanged.getCurrent().ruleSessionMembershipByServerId?.[serverId]).toEqual(expected));
    expect(candidateReads() - coldReads).toBe(0);
    expect(batchIds).toEqual([]);
    await act(async () => disconnectActiveServerConnection());
    await unchanged.unmount();

    const archived = { ...candidates[1]!, archivedAt: Date.now() };
    candidates[1] = archived;
    const revoked = candidates.pop()!;
    homes.answer(serverId, `/v2/sessions/${archived.id}`, { body: { session: archived } });
    homes.answer(serverId, `/v2/sessions/${revoked.id}`, { status: 404,
        body: V2SessionByIdNotFoundSchema.parse({ error: 'Session not found' }) });
    changePage = { nextCursor: 2, changes: [
        { kind: 'session', entityId: archived.id, cursor: 1, changedAt: archived.archivedAt,
            hint: { archivedAt: archived.archivedAt, followReceiverAvailabilityChanged: true, followReceiverAvailabilityChangedAtCursor: 1 } },
        { kind: 'share', entityId: revoked.id, cursor: 2, changedAt: archived.archivedAt },
    ] };
    batchIds.length = 0;
    await restoreConnectionToActiveServer(credentials);
    const returning = await mount();
    await vi.waitFor(() => expect(returning.getCurrent().ruleSessionMembershipByServerId?.[serverId]).toEqual([candidates[0]!.id]));
    expect(candidateReads() - coldReads).toBe(0);
    expect([...new Set(batchIds)].sort()).toEqual([archived.id, revoked.id].sort());
    expect(getStorage().getState().sessionListRowsByServerId[serverId]?.[revoked.id]).toBeUndefined();
    await vi.waitFor(() => expect(Object.values(warmCache.loadSessionListQueryMembershipWarmCacheEntries(serverId, 'alice')))
        .toContainEqual(expect.objectContaining({ sessionIds: [candidates[0]!.id], coverage: expect.objectContaining({ cursor: '2' }) })));
    await act(async () => disconnectActiveServerConnection());
    await returning.unmount();

    // The Home can lose the rule's discovery window while this reader's cursor survives.
    changesFloor = 1;
    candidates.push(rows[1]!);
    await restoreConnectionToActiveServer(credentials);
    const pruned = await mount();
    await vi.waitFor(() => expect(pruned.getCurrent().ruleSessionMembershipByServerId?.[serverId])
        .toEqual([candidates[0]!.id, rows[1]!.id]));
    expect(candidateReads() - coldReads).toBe(1);
    await pruned.unmount();
    await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId });
    expect(warmCache.loadSessionListQueryMembershipWarmCacheEntries(serverId, 'alice')).toEqual({});
});
