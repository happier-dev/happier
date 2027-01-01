import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { listPendingRequestListsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { resolveSessionTurnNumber } from '@/components/sessions/files/review/sessionTurnNumber';
import { retainVisibleSessionListSurfaces } from '@/sync/domains/session/sessionSurfaceVisibility';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/sessionOpsNetworkBoundary')
).createSessionOpsSocketIoClientBoundary(importOriginal));

const h = await createConcurrentCacheNetworkHarness('windowed-turns');
beforeEach(() => h.reset());
afterEach(() => h.cleanup());
afterAll(() => h.dispose());

function makeAgentTextMessage(seq: number, text: string) {
    return {
        id: `msg-${seq}`,
        seq,
        localId: null,
        createdAt: seq * 1000,
        updatedAt: seq * 1000,
        content: {
            t: 'plain' as const,
            v: {
                role: 'agent',
                content: {
                    type: 'output',
                    data: {
                        type: 'assistant',
                        uuid: `msg-${seq}`,
                        parentUuid: null,
                        isSidechain: false,
                        message: { role: 'assistant', content: [{ type: 'text', text }] },
                    },
                },
            },
        },
    };
}

describe('windowed and targeted Session turns demand', () => {
    it('loads a cold result preview via targeted read-batch turnIds without moving transcript cursors or reading full history', async () => {
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        const sessionId = 'cold-office-answer-session';
        const row = {
            ...h.session({ id: sessionId, seq: 600, updatedAt: 600_000 }),
            latestTurnId: 'turn-300',
            latestTurnStatus: 'in_progress' as const,
            latestTurnStatusObservedAt: 600_000,
            rollbackEligibleTurnStarts: [1, 401],
        };
        h.setSessions(h.homeA, [row]);

        const readBatchBodies: Array<ReturnType<typeof SessionReadBatchRequestV1Schema.parse>> = [];
        const turnsQueries: string[] = [];
        const messageQueries: string[] = [];

        h.setResponder(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v2/sessions/read-batch') {
                const body = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                readBatchBodies.push(body);
                const turnList = body.turnIds?.includes('turn-5')
                    ? [{
                        turnId: 'turn-5',
                        turnNumber: 5,
                        initiator: 'user' as const,
                        status: 'completed' as const,
                        startedAt: 5_000,
                        updatedAt: 5_500,
                        terminalAt: 5_500,
                        transcriptAnchors: { startUserMessageSeq: 9, endAssistantMessageSeq: 10, finalAssistantMessageSeq: 10 },
                    }]
                    : [];
                return Response.json({
                    results: body.sessionIds.map(id => ({
                        sessionId: id,
                        detail: { status: 200, body: { session: row } },
                        ...(body.includeTurns !== false ? {
                            turns: {
                                status: 200,
                                body: buildSessionTurnsProjectionV1({
                                    sessionId: id,
                                    updatedAt: 600_000,
                                    latestTurnId: 'turn-300',
                                    latestTurnAuthorityInput: {
                                        localId: 'local-active-300',
                                        turnId: 'turn-300',
                                        observedAt: 600_000,
                                    },
                                    turns: turnList,
                                }),
                            },
                        } : {}),
                    })),
                });
            }
            if (url.pathname === `/v1/sessions/${sessionId}/turns`) {
                turnsQueries.push(url.search);
                const requestedIds = url.searchParams.getAll('turnIds');
                return Response.json(buildSessionTurnsProjectionV1({
                    sessionId,
                    updatedAt: 600_000,
                    latestTurnId: 'turn-300',
                    latestTurnAuthorityInput: {
                        localId: 'local-active-300',
                        turnId: 'turn-300',
                        observedAt: 600_000,
                    },
                    turns: requestedIds.includes('turn-3')
                        ? [{
                            turnId: 'turn-3',
                            turnNumber: 3,
                            initiator: 'user',
                            status: 'completed',
                            startedAt: 3_000,
                            updatedAt: 3_500,
                            terminalAt: 3_500,
                            transcriptAnchors: { startUserMessageSeq: 5, endAssistantMessageSeq: 6, finalAssistantMessageSeq: 6 },
                        }]
                        : [],
                }));
            }
            if (url.pathname === `/v1/sessions/${sessionId}/messages`) {
                messageQueries.push(url.search);
                const beforeSeq = Number(url.searchParams.get('beforeSeq'));
                const seq = beforeSeq - 1;
                return Response.json({
                    messages: [makeAgentTextMessage(seq, `Answer for seq ${seq}`)],
                    hasMore: true,
                });
            }
            if (url.pathname.endsWith('/pending')) return Response.json({ pending: [], pendingVersion: 0 });
            return null;
        });

        await h.startFocused();
        await getSyncSingleton().refreshSessions();
        const releaseSurface = retainVisibleSessionListSurfaces([{ serverId: h.homeA.id, sessionId }], 'session');
        try {
            await getSyncSingleton().hydrateSessionListRows(
                [{ serverId: h.homeA.id, sessionId }],
                { resultTurnId: 'turn-5' },
            );

            // Cold read sent targeted turnIds on read-batch, never full-history turns.
            expect(readBatchBodies.some(body => body.turnIds?.includes('turn-5'))).toBe(true);
            // Active latestTurnAuthorityInput is preserved even though only completed turn-5 was requested.
            const session = h.storage.getState().sessions[sessionId];
            expect(session?.latestTurnAuthorityInput?.turnId).toBe('turn-300');
            expect(session?.rollbackEligibleTurnStarts).toEqual([1, 401]);
            // Only the 1 anchored message was fetched, and transcript cursor/isLoaded was NOT moved.
            expect(messageQueries).toEqual(['?scope=main&limit=1&beforeSeq=11']);
            expect(h.storage.getState().sessionMessages[sessionId]?.isLoaded).toBe(false);
            expect(Object.values(h.storage.getState().sessionMessages[sessionId]?.messagesById ?? {})).toHaveLength(1);

            // Warm read for a second distinct resultTurnId fetches ONLY that missing turnId, not full history.
            await getSyncSingleton().hydrateSessionListRows(
                [{ serverId: h.homeA.id, sessionId }],
                { resultTurnId: 'turn-3' },
            );
            expect(turnsQueries).toEqual(['?turnIds=turn-3']);
            expect(messageQueries).toEqual(['?scope=main&limit=1&beforeSeq=11', '?scope=main&limit=1&beforeSeq=7']);
            expect(h.storage.getState().sessions[sessionId]?.sessionTurns?.turns.map(t => t.turnId)).toEqual(['turn-3', 'turn-5']);
        } finally {
            releaseSurface();
        }
    });

    it('preserves server rollback starts, fetches missing open-request turns, co-fetches older turns on scroll, and resolves on-demand turnIds', async () => {
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        const sessionId = 'windowed-open-long-session';
        const row = {
            ...h.session({
                id: sessionId,
                seq: 600,
                updatedAt: 600_000,
            }),
            agentStateVersion: 1,
            agentState: JSON.stringify({
                controlledByUser: false,
                requests: {
                    'req-cancelled': {
                        tool: 'Bash',
                        arguments: { command: 'echo hi' },
                        createdAt: 20_000,
                        turnId: 'turn-10',
                    },
                },
                completedRequests: {},
            }),
            latestTurnId: 'turn-300',
            latestTurnStatus: 'completed' as const,
            latestTurnStatusObservedAt: 600_000,
            rollbackEligibleTurnStarts: [401, 599],
        };
        h.setSessions(h.homeA, [row]);

        const turnsRequests: string[] = [];
        h.setResponder(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v2/sessions/read-batch') {
                const body = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                const isInitialMain = url.searchParams.get('initialTranscript') === 'main';
                return Response.json({
                    results: body.sessionIds.map(id => ({
                        sessionId: id,
                        detail: { status: 200, body: { session: row } },
                        ...(body.includeTurns !== false ? {
                            turns: {
                                status: 200,
                                body: buildSessionTurnsProjectionV1({
                                    sessionId: id,
                                    updatedAt: 600_000,
                                    latestTurnId: 'turn-300',
                                    turns: [{
                                        turnId: 'turn-300',
                                        turnNumber: 300,
                                        initiator: 'user',
                                        status: 'completed',
                                        startedAt: 599_000,
                                        updatedAt: 600_000,
                                        terminalAt: 600_000,
                                        transcriptAnchors: { startUserMessageSeq: 599, endAssistantMessageSeq: 600 },
                                        rollback: { state: 'eligible', updatedAt: 600_000 },
                                    }],
                                }),
                            },
                        } : {}),
                        ...(isInitialMain ? {
                            messages: {
                                status: 200,
                                body: {
                                    messages: [makeAgentTextMessage(599, 'tail user'), makeAgentTextMessage(600, 'tail reply')],
                                    hasMore: true,
                                },
                            },
                        } : {}),
                    })),
                });
            }
            if (url.pathname === `/v1/sessions/${sessionId}/turns`) {
                turnsRequests.push(url.search);
                const turnIds = url.searchParams.getAll('turnIds');
                const minSeq = url.searchParams.get('minSeq');
                const maxSeq = url.searchParams.get('maxSeq');
                if (turnIds.includes('turn-10')) {
                    return Response.json(buildSessionTurnsProjectionV1({
                        sessionId,
                        updatedAt: 600_000,
                        latestTurnId: 'turn-300',
                        turns: [{
                            turnId: 'turn-10',
                            turnNumber: 10,
                            initiator: 'user',
                            status: 'cancelled',
                            startedAt: 19_000,
                            updatedAt: 20_000,
                            terminalAt: 20_000,
                            transcriptAnchors: { startUserMessageSeq: 19, endAssistantMessageSeq: 20 },
                        }],
                    }));
                }
                if (minSeq === '199' && maxSeq === '200') {
                    return Response.json(buildSessionTurnsProjectionV1({
                        sessionId,
                        updatedAt: 600_000,
                        latestTurnId: 'turn-300',
                        turns: [{
                            turnId: 'turn-100',
                            turnNumber: 100,
                            initiator: 'user',
                            status: 'completed',
                            startedAt: 199_000,
                            updatedAt: 200_000,
                            terminalAt: 200_000,
                            transcriptAnchors: { startUserMessageSeq: 199, endAssistantMessageSeq: 200 },
                            rollback: { state: 'eligible', updatedAt: 200_000 },
                        }],
                    }));
                }
                if (turnIds.includes('turn-42')) {
                    return Response.json(buildSessionTurnsProjectionV1({
                        sessionId,
                        updatedAt: 600_000,
                        latestTurnId: 'turn-300',
                        turns: [{
                            turnId: 'turn-42',
                            turnNumber: 42,
                            initiator: 'user',
                            status: 'completed',
                            startedAt: 83_000,
                            updatedAt: 84_000,
                            terminalAt: 84_000,
                            transcriptAnchors: { startUserMessageSeq: 83, endAssistantMessageSeq: 84 },
                        }],
                    }));
                }
                return Response.json(buildSessionTurnsProjectionV1({ sessionId, updatedAt: 600_000, turns: [] }));
            }
            if (url.pathname === `/v1/sessions/${sessionId}/messages`) {
                const beforeSeq = Number(url.searchParams.get('beforeSeq'));
                if (beforeSeq === 599) {
                    return Response.json({
                        messages: [makeAgentTextMessage(199, 'older user'), makeAgentTextMessage(200, 'older reply')],
                        hasMore: true,
                    });
                }
                return Response.json({ messages: [], hasMore: false });
            }
            if (url.pathname.endsWith('/pending')) return Response.json({ pending: [], pendingVersion: 0 });
            return null;
        });

        await h.startFocused();
        const sync = getSyncSingleton();
        await sync.refreshSessions();

        // 1. Cold open with initialTranscript=main: preserves server rollbackEligibleTurnStarts AND fetches missing open-request turn-10.
        const openResult = await sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: h.homeA.id,
            includeTurnsProjection: true,
            awaitMessageHydration: true,
        });
        expect(openResult.kind).toBe('available');
        const openedSession = h.storage.getState().sessions[sessionId];
        expect(openedSession?.rollbackEligibleTurnStarts).toEqual([401, 599]);
        expect(turnsRequests).toContain('?turnIds=turn-10');
        // Cancelled turn-10 was merged before publication, so its stale pending request is suppressed!
        const pending = listPendingRequestListsFromSession(openedSession);
        expect(pending.permissionRequests).toEqual([]);

        // 2. Scroll back (loadOlderMessages) co-fetches turns for [199, 200] and unions newly eligible seq 199!
        const olderResult = await sync.loadOlderMessages(sessionId);
        expect(olderResult.status).toBe('loaded');
        expect(turnsRequests).toContain('?minSeq=199&maxSeq=200');
        const afterOlder = h.storage.getState().sessions[sessionId];
        expect(resolveSessionTurnNumber(afterOlder?.sessionTurns?.turns, 'turn-100')).toBe(100);
        expect(afterOlder?.rollbackEligibleTurnStarts).toEqual([199, 401, 599]);

        // 3. On-demand jump / note lookup fetches ONLY missing turn-42 and skips already-loaded turn-100.
        await sync.ensureSessionTurnsByIds(sessionId, ['turn-42', 'turn-100'], h.homeA.id);
        expect(turnsRequests).toContain('?turnIds=turn-42');
        expect(resolveSessionTurnNumber(h.storage.getState().sessions[sessionId]?.sessionTurns?.turns, 'turn-42')).toBe(42);
        const countBeforeCachedCall = turnsRequests.length;
        await sync.ensureSessionTurnsByIds(sessionId, ['turn-42'], h.homeA.id);
        expect(turnsRequests.length).toBe(countBeforeCachedCall);
    });
});
