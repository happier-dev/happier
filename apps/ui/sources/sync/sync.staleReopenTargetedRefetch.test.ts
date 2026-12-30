import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSessionMessageObservationFactsV1 } from '@happier-dev/protocol/sessions';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { Encryption } from './encryption/encryption';

// C6/D2a (stale-reopen targeted refetch): when a session becomes visible with stale-message
// markers (rows edited while hidden), onSessionVisible must refetch only the stale region and
// merge it in place — NOT wipe the whole transcript via resetSessionMessages. Previously the
// full reset discarded all paginated older history (and flipped isLoaded:false) to repair a
// single edited row.

const kvStore = vi.hoisted(() => new Map<string, string>());
vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return kvStore.get(key);
        }
        set(key: string, value: string) {
            kvStore.set(key, value);
        }
        delete(key: string) {
            kvStore.delete(key);
        }
        clearAll() {
            kvStore.clear();
        }
        getAllKeys() {
            return [...kvStore.keys()];
        }
    }

    return { MMKV };
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        AppState: {
            currentState: 'active',
            addEventListener: vi.fn(() => ({ remove: vi.fn() })),
        },
    });
});

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/voice/context/voiceHooks', () => ({
    voiceHooks: {
        onSessionFocus: vi.fn(),
        onSessionOffline: vi.fn(),
        onSessionOnline: vi.fn(),
        onMessages: vi.fn(),
        onReady: vi.fn(),
        reportContextualUpdate: vi.fn(),
    },
}));

vi.mock('@/track', () => ({
    initializeTracking: vi.fn(),
    trackLogout: vi.fn(),
    tracking: null,
}));

const requestMock = vi.hoisted(() => vi.fn());
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const { createTokenStorageModuleMock } = await import('@/dev/testkit/mocks/tokenStorage');
    return createTokenStorageModuleMock({
        importOriginal,
        // The disconnected Sync fixture uses real scoped routing and the HTTP boundary.
        tokenStorage: { getCredentialsForServerUrl: async () => ({ token: 'hdr.eyJzdWIiOiJhY2NvdW50LWEifQ.sig' }) },
    });
});
// The socket transport is the boundary: these overrides shadow only its transport methods, while
// the real disconnected socket answers every other reader (for example no Account observation).
vi.mock('@/sync/api/session/apiSocket', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/api/session/apiSocket')>();
    Object.assign(actual.apiSocket, {
        request: requestMock,
        emitWithAck: vi.fn(),
        send: vi.fn(),
        onMessage: vi.fn(),
        onStatusChange: vi.fn(),
        onReconnected: vi.fn(),
        disconnect: vi.fn(),
        invalidateRequests: vi.fn(),
        initialize: vi.fn(),
    });
    return actual;
});

import { storage } from './domains/state/storage';
import { readStoredSessionMessages } from "@happier-dev/session-core/messages";
import type { Message } from "@happier-dev/session-core/messages";
import type { Session } from './domains/state/storageTypes';
import type { NormalizedMessage } from "@happier-dev/session-core/raw";
import {
    readStaleTranscriptMessageIds,
    type DeferredTranscriptMarker,
    type DeferredTranscriptState,
} from './domains/session/realtime/deferredTranscriptState';
import { markSessionSurfaceHidden, markSessionSurfaceVisible } from './domains/session/sessionSurfaceVisibility';

type SyncStaleReopenTestAccess = {
    encryption: Pick<Encryption, 'getSessionEncryption'>;
    activeServerSessionIds: Set<string>;
    hasFetchedSessionsSnapshotForActiveServer: boolean;
    isForeground: boolean;
    sessionMaterializedMaxSeqById: Record<string, number>;
    sessionReceivedMessages: Map<string, Map<string, number>>;
    deferredTranscriptState: DeferredTranscriptState;
    repairDeferredStaleTranscriptRegion: (sessionId: string) => Promise<void>;
    repairSessionTranscriptRevision: (repair: { sessionId: string; minSeq: number; messageIds: string[]; messageSeqs?: Readonly<Record<string, number>> }) => Promise<void>;
    markSessionTranscriptStale: (sessionId: string, marker: DeferredTranscriptMarker) => void;
};

const initialStorageState = storage.getState();
const SESSION_ID = 's-stale-reopen';

type TranscriptTextMessage = Extract<Message, { text: string }>;

function readStoredTranscriptText(realID: string): string | undefined {
    return readStoredSessionMessages(storage.getState(), SESSION_ID)
        .find((message): message is TranscriptTextMessage => (
            message.realID === realID
            && (message.kind === 'user-text' || message.kind === 'agent-text')
        ))
        ?.text;
}

function createSession(sessionId: string, seq: number): Session {
    const now = Date.now();
    return {
        id: sessionId,
        seq,
        encryptionMode: 'plain',
        createdAt: now,
        updatedAt: now,
        active: true,
        activeAt: now,
        metadata: null,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        optimisticThinkingAt: null,
    };
}

function buildMessage(id: string, seq: number): NormalizedMessage {
    return {
        id,
        localId: null,
        createdAt: seq,
        role: 'user',
        content: { type: 'text', text: id },
        seq,
        isSidechain: false,
    };
}

function emptyMessagesResponse(): Response {
    return new Response(
        JSON.stringify({ messages: [], hasMore: false, nextAfterSeq: null }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
}

function newerMessageResponse(): Response {
    return new Response(
        JSON.stringify({
            messages: [plainTranscriptApiMessage('mm21', 21, 'missed reply')],
            hasMore: false,
            nextAfterSeq: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
}

function targetedStaleMessagesResponse(): Response {
    return new Response(
        JSON.stringify({
            messages: [
                {
                    id: 'mm10',
                    seq: 10,
                    localId: null,
                    sidechainId: null,
                    content: {
                        t: 'plain',
                        v: {
                            role: 'user',
                            content: { type: 'text', text: 'corrected hidden row 10' },
                        },
                    },
                    createdAt: 10,
                    updatedAt: 10_001,
                },
                {
                    // This held revision has no exact update hint authorizing replacement.
                    id: 'mm13',
                    seq: 13,
                    localId: null,
                    sidechainId: null,
                    content: {
                        t: 'plain',
                        v: {
                            role: 'user',
                            content: { type: 'text', text: 'unrelated fetched replacement' },
                        },
                    },
                    createdAt: 13,
                    updatedAt: 13_001,
                },
                {
                    id: 'mm15',
                    seq: 15,
                    localId: null,
                    sidechainId: null,
                    content: {
                        t: 'plain',
                        v: {
                            role: 'user',
                            content: { type: 'text', text: 'corrected hidden row 15' },
                        },
                    },
                    createdAt: 15,
                    updatedAt: 15_001,
                },
            ],
            nextAfterSeq: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
}

function plainTranscriptApiMessage(id: string, seq: number, text: string, updatedAt = seq) {
    return {
        id,
        seq,
        localId: null,
        sidechainId: null,
        content: {
            t: 'plain' as const,
            v: {
                role: 'user' as const,
                content: { type: 'text' as const, text },
            },
        },
        createdAt: seq,
        updatedAt,
    };
}

async function encryptedTranscriptPage(encryption: Encryption, seq: number, text: string, updatedAt: number) {
    const reader = encryption.getSessionEncryption(SESSION_ID);
    if (!reader) throw new Error('Missing encrypted Session fixture');
    const row = plainTranscriptApiMessage(`mm${seq}`, seq, text, updatedAt);
    const c = await reader.encryptRawRecord(row.content.v);
    return new Response(JSON.stringify({
        messages: [{ ...row, content: { t: 'encrypted', c } }], nextAfterSeq: null,
    }), { headers: { 'Content-Type': 'application/json' } });
}

function messagesRequestPaths(): string[] {
    return requestMock.mock.calls
        .map((call) => String(call[0]))
        .filter((path) => path.includes('/messages'));
}

async function seedLoadedHistorySession(historyLength = 20, withStreamSegment = false, encryption?: Encryption): Promise<{ sync: typeof import('./sync').sync }> {
    const { sync } = await import('./syncEngine');
    const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
    sync.disconnectServer();

    const history = Array.from({ length: historyLength }, (_unused, index) => buildMessage(`mm${index + 1}`, index + 1));
    if (withStreamSegment) history[14] = {
        id: 'mm15', localId: 'segment15', seq: 15, createdAt: 15, role: 'agent',
        content: [{ type: 'text', text: 'mm15', uuid: 'mm15', parentUUID: null }],
        isSidechain: false,
        meta: { happierStreamSegmentV1: {
            v: 1, segmentKind: 'assistant', segmentLocalId: 'segment15', segmentState: 'streaming', updatedAtMs: 15,
        } },
    };
    storage.getState().applySessions([{ ...createSession(SESSION_ID, historyLength), encryptionMode: encryption ? 'e2ee' : 'plain' }]);
    storage.getState().applyMessages(SESSION_ID, history);
    storage.getState().applyMessagesLoaded(SESSION_ID);

    syncForTest.encryption = encryption ?? { getSessionEncryption: () => null };
    syncForTest.activeServerSessionIds = new Set<string>([SESSION_ID]);
    syncForTest.hasFetchedSessionsSnapshotForActiveServer = true;
    syncForTest.isForeground = true;
    syncForTest.sessionMaterializedMaxSeqById = { [SESSION_ID]: historyLength };
    requestMock.mockImplementation(() => Promise.resolve(emptyMessagesResponse()));
    requestMock.mockClear();
    return { sync };
}

describe('sync stale-reopen targeted refetch (C6/D2a)', () => {
    beforeEach(() => {
        storage.setState(initialStorageState, true);
        kvStore.clear();
        requestMock.mockReset();
        vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
            // Keep readiness probes real but independent from transcript response fixtures.
            if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) {
                return Promise.resolve(new Response(null, { status: 200 }));
            }
            return requestMock(url, init);
        });
    });

    afterEach(() => vi.unstubAllGlobals());

    it('keeps stale markers retryable when the targeted refetch fails transiently', async () => {
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        requestMock
            .mockRejectedValueOnce(new Error('temporary refetch failure'))
            .mockImplementation(() => Promise.resolve(emptyMessagesResponse()));

        syncForTest.markSessionTranscriptStale(SESSION_ID, {
            updateType: 'message-updated',
            seq: 15,
            messageId: 'mm15',
        });

        sync.onSessionVisible(SESSION_ID);
        await expect.poll(() => messagesRequestPaths().filter((path) => path.includes('afterSeq=14')).length)
            .toBe(1);
        await expect.poll(() => storage.getState().isSessionCatchingUpNewer(SESSION_ID)).toBe(false);

        sync.onSessionVisible(SESSION_ID);
        await expect.poll(() => messagesRequestPaths().filter((path) => path.includes('afterSeq=14')).length)
            .toBe(2);

        const after = storage.getState().sessionMessages[SESSION_ID];
        expect(after?.isLoaded).toBe(true);
        expect(after?.messageIdsOldestFirst.length).toBe(20);
        consoleErrorSpy.mockRestore();
    });

    it('replaces only hinted rows when a targeted refetch repeats held revisions', async () => {
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        syncForTest.sessionReceivedMessages.set(SESSION_ID, new Map([
            ['mm10', 10_001], ['mm13', 13_001], ['mm15', 15_001],
        ]));

        requestMock.mockImplementation((path: string) => Promise.resolve(
            String(path).includes('afterSeq=9')
                ? targetedStaleMessagesResponse()
                : emptyMessagesResponse(),
        ));
        syncForTest.markSessionTranscriptStale(SESSION_ID, {
            updateType: 'message-updated',
            seq: 10,
            messageId: 'mm10',
        });
        syncForTest.markSessionTranscriptStale(SESSION_ID, {
            updateType: 'message-updated',
            seq: 15,
            messageId: 'mm15',
        });

        sync.onSessionVisible(SESSION_ID);

        await expect.poll(() => readStoredTranscriptText('mm10')).toBe('corrected hidden row 10');
        await expect.poll(() => readStoredTranscriptText('mm15')).toBe('corrected hidden row 15');
        expect(readStoredSessionMessages(storage.getState(), SESSION_ID)).toEqual(expect.arrayContaining([
            expect.objectContaining({ realID: 'mm13', text: 'mm13' }),
        ]));
    });

    it('batches nearby edits and jumps directly to sparse unloaded rows without moving the viewport or forward coverage', async () => {
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        sync.onSessionViewportChange(SESSION_ID, {
            isPinned: false, offsetY: 420, shouldRestoreViewport: true, shouldPersistViewport: false,
            anchor: { kind: 'message', messageId: 'mm5', seq: 5, itemId: 'mm5', itemOffsetPx: 12, capturedAtMs: 1 },
        });
        const viewport = sync.getSessionViewport(SESSION_ID);
        const targetWindow = sync.getSessionTargetWindowState(SESSION_ID);
        const serverRows = [10, 11, 1_000, 15_000].map((seq) => plainTranscriptApiMessage(`mm${seq}`, seq, `corrected ${seq}`, seq + 10_000));
        requestMock.mockImplementation((path: string) => {
            const query = new URL(path, 'https://server.test').searchParams;
            const afterSeq = Number(query.get('afterSeq'));
            if (afterSeq === 20) return Promise.resolve(emptyMessagesResponse());
            const matching = serverRows.filter((row) => row.seq > afterSeq);
            const messages = matching.slice(0, Number(query.get('limit')));
            return Promise.resolve(new Response(JSON.stringify({
                messages, nextAfterSeq: matching.length > messages.length ? messages.at(-1)?.seq ?? null : null,
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        });
        for (const seq of [10, 11, 15_000]) syncForTest.markSessionTranscriptStale(SESSION_ID, {
            updateType: 'message-updated', seq, messageId: `mm${seq}`,
        });

        sync.onSessionVisible(SESSION_ID);

        await expect.poll(() => readStoredTranscriptText('mm10')).toBe('corrected 10');
        await expect.poll(() => readStoredTranscriptText('mm15000')).toBe('corrected 15000');
        await expect.poll(() => readStaleTranscriptMessageIds(
            syncForTest.deferredTranscriptState,
            SESSION_ID,
        )).toEqual([]);

        const queries = messagesRequestPaths().map((path) => new URL(path, 'https://server.test').searchParams)
            .filter((query) => query.get('afterSeq') !== '20');
        expect(queries.map((query) => ({ afterSeq: query.get('afterSeq'), limit: query.get('limit') })))
            .toEqual([{ afterSeq: '9', limit: '150' }, { afterSeq: '14999', limit: '150' }]);
        expect(readStoredTranscriptText('mm1000')).toBeUndefined();
        expect(syncForTest.sessionMaterializedMaxSeqById[SESSION_ID]).toBe(20);
        expect(sync.getSessionTargetWindowState(SESSION_ID)).toBe(targetWindow);
        expect(sync.getSessionViewport(SESSION_ID)).toMatchObject({ offsetY: viewport?.offsetY, anchor: viewport?.anchor });
    });

    it('refreshes a materialized stream neighbor omitted by a coalesced hint without admitting unseen spill', async () => {
        const { sync } = await seedLoadedHistorySession(20, true);
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        const viewport = sync.getSessionViewport(SESSION_ID);
        const targetWindow = sync.getSessionTargetWindowState(SESSION_ID);
        const rows = [
            plainTranscriptApiMessage('mm5', 5, 'corrected 5', 31),
            { id: 'mm15', seq: 15, localId: 'segment15', createdAt: 15, updatedAt: 30,
                content: { t: 'plain', v: {
                    role: 'agent', content: { type: 'output', data: {
                        type: 'assistant', uuid: 'mm15', message: { content: [{ type: 'text', text: 'coalesced edit' }] },
                    } },
                    meta: { happierStreamSegmentV1: {
                        v: 1, segmentKind: 'assistant', segmentLocalId: 'segment15', segmentState: 'complete', updatedAtMs: 30,
                    } },
                } } },
            plainTranscriptApiMessage('mm15000', 15_000, 'unseen spill'),
        ];
        requestMock.mockImplementation((path: string) => {
            const query = new URL(path, 'https://server.test').searchParams;
            const matching = rows.filter((row) => row.seq > Number(query.get('afterSeq')));
            const messages = matching.slice(0, Number(query.get('limit')));
            return Promise.resolve(new Response(JSON.stringify({
                messages, nextAfterSeq: matching.length > messages.length ? messages.at(-1)?.seq ?? null : null,
            })));
        });

        // The AccountChange producer replaces earlier session hints, not an identity-complete edit journal.
        // The transcript is being viewed, so the revision is repaired now rather than deferred to open.
        markSessionSurfaceVisible(SESSION_ID);
        try {
            await syncForTest.repairSessionTranscriptRevision({
                sessionId: SESSION_ID, minSeq: 5, messageIds: ['mm5'], messageSeqs: { mm5: 5 },
            });
        } finally { markSessionSurfaceHidden(SESSION_ID); }

        expect(readStoredTranscriptText('mm15')).toBe('coalesced edit');
        expect(readStoredSessionMessages(storage.getState(), SESSION_ID)).toHaveLength(20);
        expect(syncForTest.sessionReceivedMessages.get(SESSION_ID)?.has('mm15000')).toBe(false);
        expect(messagesRequestPaths()).toHaveLength(1);
        expect(syncForTest.sessionMaterializedMaxSeqById[SESSION_ID]).toBe(20);
        expect(sync.getSessionTargetWindowState(SESSION_ID)).toBe(targetWindow);
        expect(sync.getSessionViewport(SESSION_ID)).toBe(viewport);
    });

    it('acknowledges a newer already-applied revision without scanning following history', async () => {
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        syncForTest.markSessionTranscriptStale(SESSION_ID, { updateType: 'message-updated', seq: 15, messageId: 'mm15' });
        syncForTest.sessionReceivedMessages.set(SESSION_ID, new Map([['mm15', 31]]));
        requestMock.mockImplementation((path: string) => Promise.resolve(
            String(path).includes('afterSeq=14')
                ? new Response(JSON.stringify({ messages: [plainTranscriptApiMessage('mm15', 15, 'older revision', 30)], nextAfterSeq: 15 }))
                : emptyMessagesResponse(),
        ));

        await syncForTest.repairDeferredStaleTranscriptRegion(SESSION_ID);

        expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).toEqual([]);
        expect(messagesRequestPaths()).toHaveLength(1);
        expect(readStoredTranscriptText('mm15')).toBe('mm15');
    });

    it('retains missing targets and excludes unseen rows and receipts across sequence gaps', async () => {
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        for (const seq of [15, 17]) syncForTest.markSessionTranscriptStale(SESSION_ID, {
            updateType: 'message-updated', seq, messageId: `mm${seq}`,
        });
        requestMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
            messages: [15, 16, 15_000].map((seq) => plainTranscriptApiMessage(`mm${seq}`, seq, `corrected ${seq}`, seq + 30)),
            nextAfterSeq: null,
        }))));

        await syncForTest.repairDeferredStaleTranscriptRegion(SESSION_ID);

        expect(messagesRequestPaths()).toHaveLength(1);
        expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).toEqual(['mm17']);
        expect(readStoredSessionMessages(storage.getState(), SESSION_ID)).toHaveLength(20);
        expect([...syncForTest.sessionReceivedMessages.get(SESSION_ID)?.keys() ?? []]).toEqual(['mm15', 'mm16']);
        requestMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
            messages: [plainTranscriptApiMessage('mm17', 17, 'repaired 17', 47)], nextAfterSeq: null,
        }))));
        await syncForTest.repairDeferredStaleTranscriptRegion(SESSION_ID);
        expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).toEqual([]);
        expect(readStoredTranscriptText('mm17')).toBe('repaired 17');
    });

    it('retains successful repairs when a later sparse target request fails and retries the missing target', async () => {
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const seq of [15, 15_000]) syncForTest.markSessionTranscriptStale(SESSION_ID, {
            updateType: 'message-updated', seq, messageId: `mm${seq}`,
        });
        requestMock.mockImplementation((path: string) => {
            const afterSeq = Number(new URL(path, 'https://server.test').searchParams.get('afterSeq'));
            if (afterSeq !== 14) return Promise.reject(new Error('Sparse repair unavailable'));
            return Promise.resolve(new Response(JSON.stringify({
                messages: [plainTranscriptApiMessage('mm15', 15, 'repaired 15', 45)], nextAfterSeq: 15,
            })));
        });
        try {
            await syncForTest.repairDeferredStaleTranscriptRegion(SESSION_ID);
            expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).toEqual(['mm15000']);
            expect(readStoredTranscriptText('mm15')).toBe('repaired 15');
            requestMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
                messages: [plainTranscriptApiMessage('mm15000', 15_000, 'repaired 15000')], nextAfterSeq: null,
            }))));
            await syncForTest.repairDeferredStaleTranscriptRegion(SESSION_ID);
            expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).toEqual([]);
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('does not replay a historical task completion into current session activity during repair', async () => {
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        storage.getState().applySessions([{ ...createSession(SESSION_ID, 20), thinking: true, thinkingAt: 10 }]);
        syncForTest.markSessionTranscriptStale(SESSION_ID, {
            updateType: 'message-updated', seq: 15, messageId: 'completed-task',
        });
        requestMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
            messages: [{
                id: 'completed-task', seq: 15, localId: null, createdAt: 30, updatedAt: 30,
                content: { t: 'plain', v: { role: 'agent', content: {
                    type: 'codex', data: { type: 'task_complete', id: 'historical-task' },
                } } },
            }], nextAfterSeq: null,
        }))));

        await syncForTest.repairDeferredStaleTranscriptRegion(SESSION_ID);

        expect(storage.getState().sessions[SESSION_ID].thinking).toBe(true);
        expect(readStoredSessionMessages(storage.getState(), SESSION_ID)).toHaveLength(20);
    });

    it('does not resurrect a deleted session when a stale targeted refetch finishes late', async () => {
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        let releaseStaleRefetch!: (response: Response) => void;
        const staleRefetchResponse = new Promise<Response>((resolve) => {
            releaseStaleRefetch = resolve;
        });

        requestMock.mockImplementation((path: string) => (
            String(path).includes('afterSeq=14')
                ? staleRefetchResponse
                : Promise.resolve(emptyMessagesResponse())
        ));
        syncForTest.markSessionTranscriptStale(SESSION_ID, {
            updateType: 'message-updated',
            seq: 15,
            messageId: 'mm15',
        });

        sync.onSessionVisible(SESSION_ID);
        await expect.poll(() => messagesRequestPaths().some((path) => path.includes('afterSeq=14'))).toBe(true);

        // Keep active-server membership deliberately intact: the local delete must
        // still win over a response that was authorized before the delete arrived.
        storage.getState().deleteSession(SESSION_ID);
        releaseStaleRefetch(targetedStaleMessagesResponse());
        await new Promise((resolve) => setTimeout(resolve, 0));
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(storage.getState().sessions[SESSION_ID]).toBeUndefined();
        expect(storage.getState().sessionMessages[SESSION_ID]).toBeUndefined();
        expect(readStoredSessionMessages(storage.getState(), SESSION_ID)).toEqual([]);
    });

    it.each(['success', 'failure'] as const)('reopening joins the pending hidden-edit repair until %s without a redundant tail probe', async (outcome) => {
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        const oldRow = readStoredSessionMessages(storage.getState(), SESSION_ID)
            .find((message) => message.realID === 'mm1');
        expect(oldRow).toBeDefined();
        markSessionSurfaceVisible(SESSION_ID);
        syncForTest.markSessionTranscriptStale(SESSION_ID, {
            updateType: 'message-updated', seq: 15, messageId: 'mm15',
        });

        const repair = createDeferred<void>();
        requestMock.mockImplementation(async (path: string) => {
            if (!String(path).includes('afterSeq=14')) return emptyMessagesResponse();
            await repair.promise;
            if (outcome === 'failure') throw new Error('Hidden-edit repair unavailable');
            return new Response(JSON.stringify({
                messages: [plainTranscriptApiMessage('mm15', 15, 'edited while hidden', 30)],
                nextAfterSeq: null,
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        });

        try {
            sync.onSessionVisible(SESSION_ID);
            await sync.refreshSessionMessages(SESSION_ID);
            await expect.poll(() => messagesRequestPaths().filter((path) => path.includes('afterSeq=14')).length).toBe(1);
            // Return to the same retained history before the first repair has applied.
            markSessionSurfaceHidden(SESSION_ID);
            markSessionSurfaceVisible(SESSION_ID);
            sync.onSessionVisible(SESSION_ID);
            await sync.refreshSessionMessages(SESSION_ID);
            expect(messagesRequestPaths().some((path) => path.includes('afterSeq=20'))).toBe(false);
            // Exact hidden-update repair stays pending without an extra tail read.
            expect(storage.getState().isSessionCatchingUpNewer(SESSION_ID)).toBe(true);
            expect(storage.getState().sessionMessages[SESSION_ID].isLoaded).toBe(true);
            expect(readStoredSessionMessages(storage.getState(), SESSION_ID)).toContain(oldRow);

            repair.resolve();
            await expect.poll(() => storage.getState().isSessionCatchingUpNewer(SESSION_ID)).toBe(false);
            const rows = readStoredSessionMessages(storage.getState(), SESSION_ID);
            expect(rows).toHaveLength(20);
            expect(rows.find((message) => message.realID === 'mm1')).toBe(oldRow);
            expect(readStoredTranscriptText('mm15')).toBe(outcome === 'success' ? 'edited while hidden' : 'mm15');
            expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID))
                .toEqual(outcome === 'success' ? [] : ['mm15']);
            expect(messagesRequestPaths().filter((path) => path.includes('afterSeq=14'))).toHaveLength(1);
        } finally {
            repair.resolve();
            await new Promise((resolve) => setTimeout(resolve, 0));
            markSessionSurfaceHidden(SESSION_ID);
        }
    });

    it('reopens an unchanged hidden edit with the replacement Session reader while the retired read is pending', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(1));
        await encryption.initializeSessions(new Map([[SESSION_ID, new Uint8Array(32).fill(2)]]));
        const original = await encryptedTranscriptPage(encryption, 15, 'retired edit', 30);
        const account = encryption.getCurrentEncryptionGenerationScope();
        const { sync } = await seedLoadedHistorySession(20, false, encryption);
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        syncForTest.markSessionTranscriptStale(SESSION_ID, { updateType: 'message-updated', seq: 15, messageId: 'mm15' });
        const held = createDeferred<Response>();
        let replacement: Response | undefined;
        requestMock.mockImplementation(async (path: string) => {
            if (!String(path).includes('afterSeq=14')) return emptyMessagesResponse();
            return replacement ?? held.promise;
        });
        const repairs = () => messagesRequestPaths().filter(path => path.includes('afterSeq=14')).length;
        try {
            markSessionSurfaceVisible(SESSION_ID);
            sync.onSessionVisible(SESSION_ID);
            await expect.poll(repairs).toBe(1);
            markSessionSurfaceHidden(SESSION_ID);
            await encryption.initializeSessions(new Map([[SESSION_ID, new Uint8Array(32).fill(3)]]));
            replacement = await encryptedTranscriptPage(encryption, 15, 'latest edit', 40);
            expect(encryption.getCurrentEncryptionGenerationScope()).toEqual(account);
            markSessionSurfaceVisible(SESSION_ID);
            sync.onSessionVisible(SESSION_ID);
            await expect.poll(repairs).toBe(2);
            await expect.poll(() => readStoredTranscriptText('mm15')).toBe('latest edit');
            held.resolve(original);
            await expect.poll(() => storage.getState().isSessionCatchingUpNewer(SESSION_ID)).toBe(false);
            expect(readStoredTranscriptText('mm15')).toBe('latest edit');
            expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).toEqual([]);
        } finally {
            held.resolve(original);
            await expect.poll(() => storage.getState().isSessionCatchingUpNewer(SESSION_ID)).toBe(false);
            markSessionSurfaceHidden(SESSION_ID);
        }
    });

    it('lets the replacement reader clear both sparse edits when the retired repair finishes partially first', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(1));
        await encryption.initializeSessions(new Map([[SESSION_ID, new Uint8Array(32).fill(2)]]));
        const { sync } = await seedLoadedHistorySession(20, false, encryption);
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        for (const seq of [15, 15_000]) syncForTest.markSessionTranscriptStale(SESSION_ID, {
            updateType: 'message-updated', seq, messageId: `mm${seq}`,
        });
        const retiredPage = await encryptedTranscriptPage(encryption, 15_000, 'old second', 15_001);
        const heldSecond = createDeferred<Response>();
        const heldFirst = createDeferred<Response>();
        requestMock.mockImplementationOnce(() => encryptedTranscriptPage(encryption, 15, 'old first', 30))
            .mockImplementationOnce(() => heldSecond.promise)
            .mockImplementationOnce(() => heldFirst.promise)
            .mockImplementationOnce(() => encryptedTranscriptPage(encryption, 15_000, 'new second', 15_002));
        const retired = syncForTest.repairDeferredStaleTranscriptRegion(SESSION_ID);
        try {
            await expect.poll(() => messagesRequestPaths().length).toBe(2);
            expect(readStoredTranscriptText('mm15')).toBe('old first');
            await encryption.initializeSessions(new Map([[SESSION_ID, new Uint8Array(32).fill(3)]]));
            const replacement = syncForTest.repairDeferredStaleTranscriptRegion(SESSION_ID);
            await expect.poll(() => messagesRequestPaths().length).toBe(3);
            heldSecond.resolve(retiredPage);
            await retired;
            heldFirst.resolve(await encryptedTranscriptPage(encryption, 15, 'new first', 40));
            await replacement;
            expect(readStoredTranscriptText('mm15')).toBe('new first');
            expect(readStoredTranscriptText('mm15000')).toBe('new second');
            expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).toEqual([]);
        } finally {
            heldSecond.resolve(retiredPage);
            heldFirst.resolve(emptyMessagesResponse());
            await retired;
        }
    });

    it('joins concurrent stale repairs that both await secondary Home authority before the first page starts', async () => {
        const { getActiveServerSnapshot, upsertServerProfile } = await import('./domains/server/serverProfiles');
        const { sync } = await seedLoadedHistorySession();
        const home = await upsertServerProfile({ serverUrl: 'https://other.example', name: 'Other' });
        expect(home.id).not.toBe(getActiveServerSnapshot().serverId);
        storage.getState().applySessions([{ ...createSession(SESSION_ID, 20), serverId: home.id }]);
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        syncForTest.markSessionTranscriptStale(SESSION_ID, { updateType: 'message-updated', seq: 15, messageId: 'mm15' });
        const firstPage = createDeferred<void>();
        requestMock.mockImplementation(async (path: string) => {
            if (!String(path).includes('afterSeq=14')) return emptyMessagesResponse();
            if (messagesRequestPaths().length === 1) await firstPage.promise;
            return new Response(JSON.stringify({
                messages: [plainTranscriptApiMessage('mm15', 15, 'secondary edit', 40)], nextAfterSeq: null,
            }), { headers: { 'Content-Type': 'application/json' } });
        });
        const repairs = [syncForTest.repairDeferredStaleTranscriptRegion(SESSION_ID),
            syncForTest.repairDeferredStaleTranscriptRegion(SESSION_ID)];
        try {
            await Promise.race(repairs);
        } finally {
            firstPage.resolve();
            await Promise.all(repairs);
        }
        expect(readStoredTranscriptText('mm15')).toBe('secondary edit');
        expect(messagesRequestPaths()).toHaveLength(1);
        expect(new URL(messagesRequestPaths()[0]!).origin).toBe('https://other.example');
    });

    it('reads the loaded transcript tail once when reopening with a newly announced sequence', async () => {
        const { sync } = await seedLoadedHistorySession();
        storage.getState().applySessions([createSession(SESSION_ID, 21)]);
        markSessionSurfaceVisible(SESSION_ID);
        requestMock.mockImplementation((path: string) => Promise.resolve(
            String(path).includes('afterSeq=20') ? newerMessageResponse() : emptyMessagesResponse(),
        ));

        try {
            sync.onSessionVisible(SESSION_ID);
            await sync.refreshSessionMessages(SESSION_ID);

            expect(messagesRequestPaths().filter((path) => path.includes('afterSeq=20'))).toHaveLength(1);
            expect(readStoredSessionMessages(storage.getState(), SESSION_ID))
                .toContainEqual(expect.objectContaining({ realID: 'mm21', seq: 21 }));
        } finally {
            markSessionSurfaceHidden(SESSION_ID);
        }
    });

    it('normalizes each visible foreground checkpoint once and projects the rebuilt append into its sidebar preview', async () => {
        const { getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const { readSessionListLatestMessage, replaceSessionListLatestMessageViewport } = await import('./runtime/sessionListLatestMessage');
        const raw = await import('@happier-dev/session-core/raw');
        const normalizers = [
            vi.spyOn(raw, 'normalizeRawMessage'),
            vi.spyOn(raw, 'normalizeRawMessageInSequence'),
            vi.spyOn(raw, 'normalizeAdmittedRawMessage'),
            vi.spyOn(raw, 'normalizeAdmittedRawMessageInSequence'),
        ];
        const appliedServer = getActiveServerSnapshot();
        const { serverId } = appliedServer;
        storage.getState().activateProfileScope({ serverId, accountId: 'account-a' });
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as {
            appliedServerTarget: typeof appliedServer;
            serverID: string;
            handleUpdate: (update: import('./api/types/apiTypes').ApiUpdateContainer) => Promise<void>;
        };
        syncForTest.appliedServerTarget = appliedServer;
        syncForTest.serverID = 'account-a';
        storage.getState().applySessions([{ ...createSession(SESSION_ID, 20), serverId }]);
        const address = { sessionId: SESSION_ID, serverId };
        const viewport = 'foreground-preview';
        replaceSessionListLatestMessageViewport(viewport, [address]);
        markSessionSurfaceVisible(SESSION_ID, serverId);

        const localId = 'sidebar-segment';
        const revision = (text: string, updatedAt: number, baseLength?: number) => ({
            ...plainTranscriptApiMessage('mm21', 21, '', updatedAt),
            localId,
            messageRole: 'agent' as const,
            content: { t: 'plain' as const, v: {
                role: 'agent',
                content: { type: 'acp', provider: 'codex', data: { type: 'message', message: text } },
                meta: {
                    happierStreamSegmentV1: { v: 1, segmentKind: 'assistant', segmentLocalId: localId, segmentState: 'streaming', updatedAtMs: updatedAt },
                    ...(baseLength === undefined ? {} : { happierStreamAppendV1: { v: 1, localId, baseLength, length: baseLength + text.length } }),
                },
            } },
        });
        const deliver = (body: import('./api/types/apiTypes').ApiUpdateContainer['body'], seq: number) =>
            sync.consumeSessionRealtimeUpdateForHome({
                serverId, credentials: { token: 'hdr.eyJzdWIiOiJhY2NvdW50LWEifQ.sig' }, encryption: null, isCurrent: () => true,
                update: { id: `preview-${seq}`, seq, createdAt: seq, body },
            });
        const normalizationCount = () => normalizers.reduce((count, normalizer) => count + normalizer.mock.calls.length, 0);
        try {
            await syncForTest.handleUpdate({ id: 'preview-21', seq: 21, createdAt: 21,
                body: { t: 'new-message', sid: SESSION_ID, delivery: 'full', message: revision('Hello', 21) } });
            expect(readSessionListLatestMessage(address)).toBe('Hello');
            expect.soft(normalizationCount()).toBe(1);
            for (const normalizer of normalizers) normalizer.mockClear();
            await deliver({ t: 'message-updated', sid: SESSION_ID, delivery: 'full', message: revision('Hello,', 22) }, 22);
            expect(readSessionListLatestMessage(address)).toBe('Hello,');
            expect.soft(normalizationCount()).toBe(1);
            for (const normalizer of normalizers) normalizer.mockClear();
            await deliver({ t: 'message-updated', sid: SESSION_ID, delivery: 'delta', base: { updatedAt: 22, length: 6 },
                message: revision(' world', 23, 6) }, 23);
            expect(readStoredTranscriptText('mm21')).toBe('Hello, world');
            expect(readSessionListLatestMessage(address)).toBe('Hello, world');
            expect(normalizationCount()).toBe(1);
            expect(requestMock).not.toHaveBeenCalled();
        } finally {
            for (const normalizer of normalizers) normalizer.mockRestore();
            replaceSessionListLatestMessageViewport(viewport, []);
            markSessionSurfaceHidden(SESSION_ID, serverId);
            sync.resetMessageTransport();
            sync.disconnectServer();
        }
    });

    it('opens only the new-message preview for a sidebar-only row, including when an older server sends full revisions', async () => {
        const { getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const { Encryption } = await import('./encryption/encryption');
        const { readSessionListLatestMessage, replaceSessionListLatestMessageViewport } = await import('./runtime/sessionListLatestMessage');
        const raw = await import('@happier-dev/session-core/raw');
        const normalize = vi.spyOn(raw, 'normalizeRawMessage');
        const normalizeInSequence = vi.spyOn(raw, 'normalizeRawMessageInSequence');
        const { serverId } = getActiveServerSnapshot();
        storage.getState().activateProfileScope({ serverId, accountId: 'account-a' });
        const { sync } = await seedLoadedHistorySession();
        storage.getState().applySessions([{ ...createSession(SESSION_ID, 20), serverId, encryptionMode: 'e2ee' }]);
        const address = { sessionId: SESSION_ID, serverId };
        const viewport = 'sidebar-only-preview';
        replaceSessionListLatestMessageViewport(viewport, [address]);
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        await encryption.initializeSessions(new Map([[SESSION_ID, new Uint8Array(32).fill(8)]]));
        const cipher = encryption.getSessionEncryption(SESSION_ID)!;
        const decrypt = vi.spyOn(cipher, 'decryptMessage');
        const seal = async (text: string, updatedAt: number) => {
            const message = plainTranscriptApiMessage('mm21', 21, text, updatedAt);
            return { ...message, content: { t: 'encrypted' as const, c: await cipher.encryptRaw(message.content.v) } };
        };
        const deliver = (body: import('./api/types/apiTypes').ApiUpdateContainer['body'], seq: number) =>
            sync.consumeSessionRealtimeUpdateForHome({
                serverId, credentials: { token: 'hdr.eyJzdWIiOiJhY2NvdW50LWEifQ.sig' }, encryption, isCurrent: () => true,
                update: { id: `sidebar-preview-${seq}`, seq, createdAt: seq, body },
            });

        try {
            await deliver({ t: 'new-message', sid: SESSION_ID, delivery: 'full', message: await seal('New sidebar message', 21) }, 21);
            expect(readSessionListLatestMessage(address)).toBe('New sidebar message');
            expect(decrypt).toHaveBeenCalledTimes(1);
            expect(normalize).toHaveBeenCalledTimes(1);
            normalize.mockClear();
            normalizeInSequence.mockClear();
            decrypt.mockClear();

            await deliver({ t: 'message-updated', sid: SESSION_ID, delivery: 'hint',
                message: buildSessionMessageObservationFactsV1(await seal('Hidden checkpoint', 22)) }, 22);
            await deliver({ t: 'message-updated', sid: SESSION_ID, delivery: 'full', message: await seal('Older server checkpoint', 23) }, 23);
            expect.soft(decrypt).not.toHaveBeenCalled();
            expect.soft(normalize).not.toHaveBeenCalled();
            expect(normalizeInSequence).not.toHaveBeenCalled();
            expect(readSessionListLatestMessage(address)).toBe('New sidebar message');
            expect(readStoredTranscriptText('mm21')).toBeUndefined();
            expect(requestMock).not.toHaveBeenCalled();
        } finally {
            normalize.mockRestore();
            normalizeInSequence.mockRestore();
            decrypt.mockRestore();
            replaceSessionListLatestMessageViewport(viewport, []);
            sync.resetMessageTransport();
            sync.disconnectServer();
        }
    });

    it('marks a hidden secondary-Home materialized fixed-seq hint stale through the shared owner', async () => {
        const { getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const active = getActiveServerSnapshot();
        const home = 'secondary-home';
        storage.getState().activateProfileScope({ serverId: active.serverId, accountId: 'account-a' });
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess;
        storage.getState().applySessions([{ ...createSession(SESSION_ID, 20), serverId: home }]);
        try {
            await sync.consumeSessionRealtimeUpdateForHome({ serverId: home,
                credentials: { token: 'hdr.eyJzdWIiOiJhY2NvdW50LWEifQ.sig' }, encryption: null, isCurrent: () => true,
                update: { id: 'secondary-hint', seq: 40, createdAt: 40,
                    body: { t: 'message-updated', delivery: 'hint', sid: SESSION_ID,
                        message: buildSessionMessageObservationFactsV1(plainTranscriptApiMessage('mm15', 15, 'opaque', 40)) } },
            });
            expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).toContain('mm15');
            expect(syncForTest.sessionMaterializedMaxSeqById[SESSION_ID]).toBe(20);
            expect(readStoredTranscriptText('mm15')).toBe('mm15');
        } finally {
            markSessionSurfaceHidden(SESSION_ID, home);
            sync.resetMessageTransport();
            sync.disconnectServer();
        }
    });

    it('repairs a late bodyless edit on an already live transcript without reopening or clearing older pages', async () => {
        const { getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const appliedServer = getActiveServerSnapshot();
        storage.getState().activateProfileScope({ serverId: appliedServer.serverId, accountId: 'account-a' });
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess & {
            appliedServerTarget: typeof appliedServer;
            serverID: string;
            handleUpdate: (update: import('./api/types/apiTypes').ApiUpdateContainer) => Promise<void>;
        };
        syncForTest.appliedServerTarget = appliedServer;
        syncForTest.serverID = 'account-a';
        storage.getState().applySessions([{ ...createSession(SESSION_ID, 20), serverId: appliedServer.serverId }]);
        const oldest = readStoredSessionMessages(storage.getState(), SESSION_ID)[0];
        requestMock.mockImplementation((path: string) => Promise.resolve(
            String(path).includes('afterSeq=14') ? new Response(JSON.stringify({
                messages: [plainTranscriptApiMessage('mm15', 15, 'late hint repaired', 40)], nextAfterSeq: null,
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }) : emptyMessagesResponse(),
        ));
        try {
            markSessionSurfaceVisible(SESSION_ID, appliedServer.serverId);
            sync.onSessionVisible(SESSION_ID);
            await sync.refreshSessionMessages(SESSION_ID);
            await syncForTest.handleUpdate({
                id: 'late-hint', seq: 40, createdAt: 40,
                body: { t: 'message-updated', delivery: 'hint', sid: SESSION_ID,
                    message: buildSessionMessageObservationFactsV1(plainTranscriptApiMessage('mm15', 15, 'opaque', 40)) },
            });
            await expect.poll(() => readStoredTranscriptText('mm15')).toBe('late hint repaired');
            expect(readStoredSessionMessages(storage.getState(), SESSION_ID)).toHaveLength(20);
            expect(readStoredSessionMessages(storage.getState(), SESSION_ID)).toContain(oldest);
        } finally {
            markSessionSurfaceHidden(SESSION_ID, appliedServer.serverId);
            sync.resetMessageTransport();
            sync.disconnectServer();
        }
    });

    it.each(['socket', 'page'] as const)('hydrates Claude identity before a %s admits a legacy shell row', async (transport) => {
        const { getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const appliedServer = getActiveServerSnapshot();
        storage.getState().activateProfileScope({ serverId: appliedServer.serverId, accountId: 'account-a' });
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as {
            appliedServerTarget: typeof appliedServer;
            serverID: string;
            credentials: { token: string };
            handleUpdate: (update: import('./api/types/apiTypes').ApiUpdateContainer) => Promise<void>;
        };
        syncForTest.appliedServerTarget = appliedServer;
        syncForTest.serverID = 'account-a';
        syncForTest.credentials = { token: 'hdr.eyJzdWIiOiJhY2NvdW50LWEifQ.sig' };
        const shellId = 'legacy-claude-shell-' + transport;
        const row = plainTranscriptApiMessage(shellId, 21, '<bash-input>pwd</bash-input>');
        const shellRow = { ...row, content: { ...row.content, v: { ...row.content.v, meta: { sentFrom: 'cli' } } } };
        storage.getState().applySessions([{ ...createSession(SESSION_ID, 20), serverId: appliedServer.serverId }]);
        try {
            markSessionSurfaceVisible(SESSION_ID, appliedServer.serverId);
            sync.onSessionVisible(SESSION_ID);
            await sync.refreshSessionMessages(SESSION_ID);

            let sessionReads = 0;
            const hydrated = createSession(SESSION_ID, 21);
            const session = createPlainSessionCurrentProjectionRecordFixture({
                id: SESSION_ID, seq: 21, active: true, activeAt: hydrated.activeAt,
                createdAt: hydrated.createdAt, updatedAt: hydrated.updatedAt, metadataVersion: 2,
                metadata: { path: '/workspace', host: 'dev', flavor: 'claude' },
            });
            const readSession = createSessionReadBatchFetchBoundary(async (input) => {
                const path = new URL(String(input)).pathname;
                if (path === '/v2/sessions/' + SESSION_ID) {
                    sessionReads++;
                    return Response.json({ session });
                }
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path.endsWith('/messages')) return Response.json({ messages: [shellRow], nextAfterSeq: null });
                return undefined;
            });
            requestMock.mockImplementation(async (path: string, init?: RequestInit) =>
                await readSession(new URL(path, appliedServer.serverUrl).href, init) ?? emptyMessagesResponse());
            if (transport === 'socket') {
                await syncForTest.handleUpdate({
                    id: shellId, seq: 21, createdAt: 21,
                    body: { t: 'new-message', delivery: 'full', sid: SESSION_ID, message: shellRow },
                });
            } else {
                await sync.loadNewerMessages(SESSION_ID);
            }

            await expect.poll(() => readStoredTranscriptText(shellId)).toBe('!pwd');
            expect(sessionReads).toBe(1);
            expect(readStoredSessionMessages(storage.getState(), SESSION_ID)).toHaveLength(21);
        } finally {
            markSessionSurfaceHidden(SESSION_ID, appliedServer.serverId);
            sync.resetMessageTransport();
            sync.disconnectServer();
        }
    });

    it('skips the changes-feed revision read for a revision the live consumer already applied, and reads once when behind or missing', async () => {
        const { getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const { planSyncActionsFromChanges } = await import('./runtime/orchestration/changesPlanner');
        const { applyPlannedChangeActions } = await import('./runtime/orchestration/changesApplier');
        const appliedServer = getActiveServerSnapshot();
        storage.getState().activateProfileScope({ serverId: appliedServer.serverId, accountId: 'account-a' });
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess & {
            appliedServerTarget: typeof appliedServer;
            serverID: string;
            handleUpdate: (update: import('./api/types/apiTypes').ApiUpdateContainer) => Promise<void>;
        };
        syncForTest.appliedServerTarget = appliedServer;
        syncForTest.serverID = 'account-a';
        storage.getState().applySessions([{ ...createSession(SESSION_ID, 20), serverId: appliedServer.serverId }]);
        let cursor = 0;
        // Real planner -> applier -> Sync repair owner; only HTTP and the socket frame are boundaries.
        const applyRevisionPage = async (hint: Record<string, unknown>) => {
            cursor += 1;
            const planned = planSyncActionsFromChanges([{ cursor, kind: 'session', entityId: SESSION_ID, changedAt: cursor, hint }],
                { isSessionListMember: () => true });
            return await applyPlannedChangeActions({
                planned,
                credentials: { token: 't', secret: 's' },
                isSessionMessagesLoaded: (sid) => storage.getState().sessionMessages[sid]?.isLoaded === true,
                getSessionMaterializedMaxSeq: (sid) => syncForTest.sessionMaterializedMaxSeqById[sid] ?? 0,
                // The row-level Session refresh is the separate exact read-batch owner, not a transcript read.
                invalidate: { sessionRows: async () => {} },
                invalidateMessagesForSession: async () => {},
                repairSessionTranscriptRevision: (repair) => syncForTest.repairSessionTranscriptRevision(repair),
                invalidateScmStatusForSession: () => {},
            });
        };
        let served = plainTranscriptApiMessage('mm15', 15, 'mm15', 15);
        requestMock.mockImplementation((path: string) => Promise.resolve(String(path).includes('afterSeq=14')
            ? new Response(JSON.stringify({ messages: [served], nextAfterSeq: null }),
                { status: 200, headers: { 'Content-Type': 'application/json' } })
            : emptyMessagesResponse()));
        try {
            markSessionSurfaceVisible(SESSION_ID, appliedServer.serverId);
            sync.onSessionVisible(SESSION_ID);
            await sync.refreshSessionMessages(SESSION_ID);
            requestMock.mockClear();

            const writes = 5;
            for (let index = 1; index <= writes; index++) {
                const updatedAt = 100 + index;
                served = plainTranscriptApiMessage('mm15', 15, `live ${index}`, updatedAt);
                await syncForTest.handleUpdate({
                    id: `live-${index}`, seq: 40 + index, createdAt: updatedAt,
                    body: { t: 'message-updated', delivery: 'full' as const, sid: SESSION_ID, message: served },
                });
                expect(await applyRevisionPage({ updatedMessageSeq: 15, updatedMessageId: 'mm15', updatedMessageUpdatedAt: updatedAt }))
                    .toMatchObject({ status: 'complete', safeAdvanceCursor: String(cursor) });
            }
            console.info('TRANSCRIPT_REVISION_READS_CURRENT', JSON.stringify({ writes, reads: messagesRequestPaths().length }));
            expect(readStoredTranscriptText('mm15')).toBe(`live ${writes}`);
            expect(messagesRequestPaths()).toHaveLength(0);

            // Behind: the socket frame for 201 was missed; exactly one read makes the row current.
            served = plainTranscriptApiMessage('mm15', 15, 'missed frame', 201);
            expect(await applyRevisionPage({ updatedMessageSeq: 15, updatedMessageId: 'mm15', updatedMessageUpdatedAt: 201 }))
                .toMatchObject({ status: 'complete' });
            expect(messagesRequestPaths()).toHaveLength(1);
            expect(readStoredTranscriptText('mm15')).toBe('missed frame');
            expect(syncForTest.sessionReceivedMessages.get(SESSION_ID)?.get('mm15')).toBe(201);

            // Missing: no held revision for the row; a hint without the revision keeps its read.
            syncForTest.sessionReceivedMessages.get(SESSION_ID)?.delete('mm15');
            served = plainTranscriptApiMessage('mm15', 15, 'missing row', 202);
            await applyRevisionPage({ updatedMessageSeq: 15, updatedMessageId: 'mm15', updatedMessageUpdatedAt: 202 });
            expect(messagesRequestPaths()).toHaveLength(2);
            expect(syncForTest.sessionReceivedMessages.get(SESSION_ID)?.get('mm15')).toBe(202);
            await applyRevisionPage({ updatedMessageSeq: 15, updatedMessageId: 'mm15' });
            expect(messagesRequestPaths()).toHaveLength(3);
        } finally {
            markSessionSurfaceHidden(SESSION_ID, appliedServer.serverId);
            sync.resetMessageTransport();
            sync.disconnectServer();
        }
    });

    it('defers a changes-feed revision for a retained transcript nobody is viewing until the Session opens', async () => {
        const { getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const { planSyncActionsFromChanges } = await import('./runtime/orchestration/changesPlanner');
        const { applyPlannedChangeActions } = await import('./runtime/orchestration/changesApplier');
        const appliedServer = getActiveServerSnapshot();
        storage.getState().activateProfileScope({ serverId: appliedServer.serverId, accountId: 'account-a' });
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess & { appliedServerTarget: typeof appliedServer; serverID: string };
        syncForTest.appliedServerTarget = appliedServer;
        syncForTest.serverID = 'account-a';
        storage.getState().applySessions([{ ...createSession(SESSION_ID, 20), serverId: appliedServer.serverId }]);
        let cursor = 0;
        // Real planner -> applier -> Sync repair owner; only HTTP is a boundary.
        const applyRevisionPage = async (updatedAt: number) => {
            cursor += 1;
            const planned = planSyncActionsFromChanges([{ cursor, kind: 'session', entityId: SESSION_ID, changedAt: cursor,
                hint: { updatedMessageSeq: 15, updatedMessageId: 'mm15', updatedMessageUpdatedAt: updatedAt } }],
                { isSessionListMember: () => true });
            return await applyPlannedChangeActions({
                planned,
                credentials: { token: 't', secret: 's' },
                isSessionMessagesLoaded: (sid) => storage.getState().sessionMessages[sid]?.isLoaded === true,
                getSessionMaterializedMaxSeq: (sid) => syncForTest.sessionMaterializedMaxSeqById[sid] ?? 0,
                invalidate: { sessionRows: async () => {} },
                invalidateMessagesForSession: async () => {},
                repairSessionTranscriptRevision: (repair) => syncForTest.repairSessionTranscriptRevision(repair),
                invalidateScmStatusForSession: () => {},
            });
        };
        let served = plainTranscriptApiMessage('mm15', 15, 'mm15', 15);
        requestMock.mockImplementation((path: string) => Promise.resolve(String(path).includes('afterSeq=14')
            ? new Response(JSON.stringify({ messages: [served], nextAfterSeq: null }),
                { status: 200, headers: { 'Content-Type': 'application/json' } })
            : emptyMessagesResponse()));
        try {
            // The transcript stays retained after the Session was left (Home shows its row only).
            markSessionSurfaceHidden(SESSION_ID, appliedServer.serverId);
            const edits = 6;
            for (let index = 1; index <= edits; index++) {
                served = plainTranscriptApiMessage('mm15', 15, `streamed ${index}`, 100 + index);
                expect(await applyRevisionPage(100 + index)).toMatchObject({ status: 'complete', safeAdvanceCursor: String(cursor) });
            }
            console.info('UNVIEWED_TRANSCRIPT_REVISION_READS', JSON.stringify({ edits, reads: messagesRequestPaths().length }));
            expect(messagesRequestPaths()).toHaveLength(0);
            expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).toContain('mm15');

            // Opening the Session reads the current revision once.
            markSessionSurfaceVisible(SESSION_ID, appliedServer.serverId);
            sync.onSessionVisible(SESSION_ID);
            await sync.refreshSessionMessages(SESSION_ID);
            await expect.poll(() => readStoredTranscriptText('mm15')).toBe(`streamed ${edits}`);
            expect(messagesRequestPaths().filter((path) => path.includes('afterSeq=14'))).toHaveLength(1);
            expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).not.toContain('mm15');
        } finally {
            markSessionSurfaceHidden(SESSION_ID, appliedServer.serverId);
            sync.resetMessageTransport();
            sync.disconnectServer();
        }
    });

    it.each(['before', 'after'] as const)('repairs a second hidden edit when reopening %s the older same-row repair settles', async (reopen) => {
        const { getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const appliedServer = getActiveServerSnapshot();
        storage.getState().activateProfileScope({ serverId: appliedServer.serverId, accountId: 'account-a' });
        const { sync } = await seedLoadedHistorySession();
        const syncForTest = sync as unknown as SyncStaleReopenTestAccess & {
            appliedServerTarget: typeof appliedServer;
            serverID: string;
            handleUpdate: (update: import('./api/types/apiTypes').ApiUpdateContainer) => Promise<void>;
        };
        // Bind the real socket authority normally established by restore, as in
        // the neighboring real-Sync socket-gap fixture.
        syncForTest.appliedServerTarget = appliedServer;
        syncForTest.serverID = 'account-a';
        storage.getState().applySessions([{ ...createSession(SESSION_ID, 20), serverId: appliedServer.serverId }]);
        const deliverHiddenEdit = async (updatedAt: number, text: string) => {
            await syncForTest.handleUpdate({
                id: `edit-${updatedAt}`, seq: updatedAt, createdAt: updatedAt,
                body: { t: 'message-updated', delivery: 'full' as const, sid: SESSION_ID, message: plainTranscriptApiMessage('mm15', 15, text, updatedAt) },
            });
        };
        let releaseOldRepair: (response: Response) => void = () => { throw new Error('Repair request was not issued'); };
        const oldRepair = new Promise<Response>((resolve) => { releaseOldRepair = resolve; });
        let repairRequests = 0;
        const responseForEdit = (text: string, updatedAt: number) => new Response(JSON.stringify({
            messages: [plainTranscriptApiMessage('mm15', 15, text, updatedAt)], nextAfterSeq: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        requestMock.mockImplementation((path: string) => {
            if (!String(path).includes('afterSeq=14')) return Promise.resolve(emptyMessagesResponse());
            repairRequests += 1;
            return repairRequests === 1 ? oldRepair : Promise.resolve(responseForEdit('second hidden edit', 40));
        });

        try {
            markSessionSurfaceHidden(SESSION_ID, appliedServer.serverId);
            await deliverHiddenEdit(30, 'first hidden edit');
            expect(readStaleTranscriptMessageIds(syncForTest.deferredTranscriptState, SESSION_ID)).toContain('mm15');
            expect(readStoredTranscriptText('mm15')).toBe('mm15');

            markSessionSurfaceVisible(SESSION_ID, appliedServer.serverId);
            sync.onSessionVisible(SESSION_ID);
            await sync.refreshSessionMessages(SESSION_ID);
            await expect.poll(() => repairRequests).toBe(1);

            markSessionSurfaceHidden(SESSION_ID, appliedServer.serverId);
            await deliverHiddenEdit(40, 'second hidden edit');
            expect(readStoredTranscriptText('mm15')).toBe('mm15');
            if (reopen === 'after') {
                releaseOldRepair(responseForEdit('first hidden edit', 30));
                await expect.poll(() => storage.getState().isSessionCatchingUpNewer(SESSION_ID)).toBe(false);
            }

            markSessionSurfaceVisible(SESSION_ID, appliedServer.serverId);
            sync.onSessionVisible(SESSION_ID);
            await sync.refreshSessionMessages(SESSION_ID);
            await expect.poll(() => readStoredTranscriptText('mm15')).toBe('second hidden edit');
            if (reopen === 'before') {
                releaseOldRepair(responseForEdit('first hidden edit', 30));
                await expect.poll(() => storage.getState().isSessionCatchingUpNewer(SESSION_ID)).toBe(false);
                expect(readStoredTranscriptText('mm15')).toBe('second hidden edit');
            }
            expect(readStoredSessionMessages(storage.getState(), SESSION_ID)).toHaveLength(20);
        } finally {
            releaseOldRepair(responseForEdit('first hidden edit', 30));
            markSessionSurfaceHidden(SESSION_ID, appliedServer.serverId);
            sync.resetMessageTransport();
            sync.disconnectServer();
        }
    });
    // P03-JOURNEYS-5: the first read starts at the open request, while the destination renders;
    // the view's visibility joins it instead of reading the transcript it just received again.
    function openedTranscriptResponse(): Response {
        return new Response(JSON.stringify({
            messages: [1, 2, 3].map((seq) => plainTranscriptApiMessage(`mm${seq}`, seq, `row ${seq}`)),
            hasMore: false, nextAfterSeq: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    async function openBeforeView(): Promise<typeof import('./sync').sync> {
        const { sync } = await seedLoadedHistorySession();
        storage.setState(initialStorageState, true);
        storage.getState().applySessions([createSession(SESSION_ID, 3)]);
        requestMock.mockImplementation(() => Promise.resolve(openedTranscriptResponse()));
        requestMock.mockClear();
        expect(messagesRequestPaths()).toHaveLength(0);
        // The read leaves at the open request, before any view exists.
        sync.onSessionOpenRequested(SESSION_ID);
        await expect.poll(() => storage.getState().sessionMessages[SESSION_ID]?.isLoaded).toBe(true);
        expect(messagesRequestPaths()).toHaveLength(1);
        return sync;
    }

    it('joins the read started at the open request when the view becomes visible', async () => {
        const sync = await openBeforeView();
        markSessionSurfaceVisible(SESSION_ID);
        try {
            sync.onSessionVisible(SESSION_ID);
            await sync.refreshSessionMessages(SESSION_ID);
            expect(readStoredTranscriptText('mm3')).toBe('row 3');
            expect(messagesRequestPaths()).toHaveLength(1);
        } finally {
            markSessionSurfaceHidden(SESSION_ID);
            sync.resetMessageTransport();
            sync.disconnectServer();
        }
    });

    it('still catches up at visibility when a newer message became known after the open read', async () => {
        const sync = await openBeforeView();
        storage.getState().applySessions([createSession(SESSION_ID, 21)]);
        requestMock.mockImplementation(() => Promise.resolve(newerMessageResponse()));
        markSessionSurfaceVisible(SESSION_ID);
        try {
            sync.onSessionVisible(SESSION_ID);
            await expect.poll(() => readStoredTranscriptText('mm21')).toBe('missed reply');
            expect(messagesRequestPaths()).toHaveLength(2);
        } finally {
            markSessionSurfaceHidden(SESSION_ID);
            sync.resetMessageTransport();
            sync.disconnectServer();
        }
    });
});
