import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        AppState: {
            addEventListener: vi.fn(() => ({ remove: vi.fn() })),
        },
    });
});

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/track', () => ({
    initializeTracking: vi.fn(),
    tracking: null,
}));

const apiRequestMock = vi.hoisted(() => vi.fn());
vi.mock('@/sync/api/session/apiSocket', () => ({
    apiSocket: {
        request: apiRequestMock,
        emitWithAck: vi.fn(),
        send: vi.fn(),
        onMessage: vi.fn(),
        onStatusChange: vi.fn(),
        onReconnected: vi.fn(),
        disconnect: vi.fn(),
        initialize: vi.fn(),
    },
}));

vi.mock('@/utils/system/runtimeFetch', () => ({
    runtimeFetch: vi.fn(),
}));

vi.mock('@/auth/storage/tokenStorage', () => ({
    TokenStorage: {
        getCredentialsForServerUrl: vi.fn(),
    },
}));

vi.mock('@/auth/encryption/createEncryptionFromAuthCredentials', () => ({
    createEncryptionFromAuthCredentials: vi.fn(),
}));

const voiceOnReadyMock = vi.hoisted(() => vi.fn());
const voiceOnMessagesMock = vi.hoisted(() => vi.fn());
vi.mock('@/voice/context/voiceHooks', () => ({
    voiceHooks: {
        onSessionFocus: vi.fn(),
        onSessionOffline: vi.fn(),
        onSessionOnline: vi.fn(),
        onMessages: (...args: unknown[]) => voiceOnMessagesMock(...args),
        onReady: (...args: unknown[]) => voiceOnReadyMock(...args),
        reportContextualUpdate: vi.fn(),
    },
}));

const notifyActivityReadyMock = vi.hoisted(() => vi.fn());
vi.mock('@/activity/notifications/runtime/activityLocalNotificationBus', () => ({
    notifyActivityReady: (...args: unknown[]) => notifyActivityReadyMock(...args),
}));

import { clearActiveViewingSessionsForServerScopeReset, markSessionVisible } from './domains/session/activeViewingSession';
import { storage } from './domains/state/storage';
import type { Session } from './domains/state/storageTypes';
import type { NormalizedMessage } from './typesRaw';

const initialStorageState = storage.getState();

type SyncReadyNotificationTestAccess = {
    notifyReadyProjectionAdvance: (sessionId: string, seq: number, sourceServerId?: string | null) => void;
    applyMessages: (sessionId: string, messages: NormalizedMessage[], options?: { notifyVoice?: boolean; notifyActivity?: boolean }) => unknown;
    markSessionTranscriptDeferred: (sessionId: string, marker: { updateType: 'new-message' | 'message-updated'; seq: number | null; messageId?: string }) => void;
    refreshSessionMessages: (sessionId: string) => Promise<void>;
    disconnectServer: () => void;
    encryption: { getSessionEncryption: (sessionId: string) => null };
    activeServerSessionIds: Set<string>;
    hasFetchedSessionsSnapshotForActiveServer: boolean;
    isForeground: boolean;
    sessionMaterializedMaxSeqById: Record<string, number>;
};

function createSession(sessionId: string, options: Readonly<{ seq?: number }> = {}): Session {
    const now = Date.now();
    return {
        id: sessionId,
        seq: options.seq ?? 0,
        encryptionMode: 'plain',
        createdAt: now,
        updatedAt: now,
        active: true,
        activeAt: now,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        optimisticThinkingAt: null,
    };
}

function readyMessage(seq: number): NormalizedMessage {
    return {
        id: `ready-${seq}`,
        seq,
        localId: null,
        createdAt: 1_000 + seq,
        isSidechain: false,
        role: 'event',
        content: { type: 'ready' },
    };
}

function assistantTextMessage(seq: number, text: string): NormalizedMessage {
    return {
        id: `assistant-${seq}`,
        seq,
        localId: null,
        createdAt: 1_000 + seq,
        isSidechain: false,
        role: 'agent',
        content: [{ type: 'text', text, uuid: `assistant-${seq}`, parentUUID: null }],
    };
}

function plainReadyApiMessage(seq: number) {
    return {
        id: `api-ready-${seq}`,
        seq,
        localId: null,
        createdAt: 1_000 + seq,
        updatedAt: 1_000 + seq,
        content: {
            t: 'plain',
            v: {
                role: 'agent',
                content: {
                    type: 'event',
                    id: `evt-ready-${seq}`,
                    data: { type: 'ready' },
                },
            },
        },
    };
}

function plainAssistantApiMessage(seq: number, text: string) {
    return {
        id: `api-assistant-${seq}`,
        seq,
        localId: null,
        createdAt: 1_000 + seq,
        updatedAt: 1_000 + seq,
        content: {
            t: 'plain',
            v: {
                role: 'agent',
                content: {
                    type: 'output',
                    data: {
                        type: 'assistant',
                        uuid: `api-assistant-${seq}`,
                        parentUuid: null,
                        message: {
                            role: 'assistant',
                            content: [{ type: 'text', text }],
                        },
                    },
                },
            },
        },
    };
}

describe('Sync ready notification dedupe', () => {
    beforeEach(async () => {
        clearActiveViewingSessionsForServerScopeReset();
        storage.setState(initialStorageState, true);
        apiRequestMock.mockReset();
        voiceOnReadyMock.mockReset();
        voiceOnMessagesMock.mockReset();
        notifyActivityReadyMock.mockReset();

        const { sync } = await import('./sync');
        sync.disconnectServer();
    });

    afterEach(() => {
        clearActiveViewingSessionsForServerScopeReset();
    });

    it('upgrades projection-only ready advancement with the later live transcript payload for a visible session', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([createSession('s1')]);
        markSessionVisible('s1');

        syncForTest.notifyReadyProjectionAdvance('s1', 2);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(voiceOnReadyMock).toHaveBeenNthCalledWith(1, 's1', []);
        expect(notifyActivityReadyMock).not.toHaveBeenCalled();

        syncForTest.applyMessages('s1', [
            assistantTextMessage(1, 'Ready with transcript context'),
            readyMessage(2),
        ]);
        syncForTest.applyMessages('s1', [readyMessage(3)]);

        expect(voiceOnReadyMock).toHaveBeenCalledTimes(3);
        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(2);
        // Each activity event carries the ready event's own sequence, the identity every tab shares.
        expect(notifyActivityReadyMock.mock.calls.map((call) => call[2])).toEqual([2, 3]);
        expect(voiceOnReadyMock).toHaveBeenNthCalledWith(
            2,
            's1',
            expect.arrayContaining([
                expect.objectContaining({
                    kind: 'agent-text',
                    text: 'Ready with transcript context',
                }),
            ]),
        );
        expect(notifyActivityReadyMock).toHaveBeenNthCalledWith(
            1,
            's1',
            expect.arrayContaining([
                expect.objectContaining({
                    kind: 'agent-text',
                    text: 'Ready with transcript context',
                }),
            ]),
            2,
        );
    });

    it('notifies activity immediately when ready projection advances for a hidden session without duplicating on transcript load', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([createSession('s1')]);

        syncForTest.notifyReadyProjectionAdvance('s1', 2);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(1);
        expect(notifyActivityReadyMock).toHaveBeenNthCalledWith(1, 's1', [], 2);

        syncForTest.applyMessages('s1', [
            assistantTextMessage(1, 'Ready with transcript context'),
            readyMessage(2),
        ]);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(2);
        expect(voiceOnReadyMock).toHaveBeenNthCalledWith(
            2,
            's1',
            expect.arrayContaining([
                expect.objectContaining({
                    kind: 'agent-text',
                    text: 'Ready with transcript context',
                }),
            ]),
        );
        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(1);

        syncForTest.applyMessages('s1', [readyMessage(3)]);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(3);
        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(2);
        expect(notifyActivityReadyMock).toHaveBeenNthCalledWith(2, 's1', [], 3);
    });

    it('suppresses activity notifications during historical snapshot, incremental catch-up, and tail-reset fetches while notifying for subsequent live ready turns', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([createSession('s-hist', { seq: 2 })]);
        syncForTest.encryption = { getSessionEncryption: () => null };
        syncForTest.activeServerSessionIds = new Set(['s-hist']);
        syncForTest.hasFetchedSessionsSnapshotForActiveServer = true;
        syncForTest.isForeground = true;
        markSessionVisible('s-hist');

        apiRequestMock.mockResolvedValueOnce(new Response(
            JSON.stringify({
                messages: [
                    plainAssistantApiMessage(1, 'Earlier answer'),
                    plainReadyApiMessage(2),
                ],
                hasMore: false,
                nextBeforeSeq: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
        ));

        await syncForTest.refreshSessionMessages('s-hist');
        expect(notifyActivityReadyMock).not.toHaveBeenCalled();

        // Replaying the same historical ready seq must still stay silent.
        syncForTest.applyMessages('s-hist', [readyMessage(2)]);
        expect(notifyActivityReadyMock).not.toHaveBeenCalled();

        // Incremental catch-up (`fetchNewerPage`) for seq 4 must not notify either.
        syncForTest.sessionMaterializedMaxSeqById['s-hist'] = 2;
        storage.getState().applySessions([createSession('s-hist', { seq: 4 })]);
        apiRequestMock.mockResolvedValueOnce(new Response(
            JSON.stringify({
                messages: [plainReadyApiMessage(4)],
                hasMore: false,
                nextAfterSeq: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
        ));
        await syncForTest.refreshSessionMessages('s-hist');
        expect(notifyActivityReadyMock).not.toHaveBeenCalled();

        // Large-gap tail reset (`fetchSnapshotLatestPage`) for seq 600 must not notify either.
        syncForTest.sessionMaterializedMaxSeqById['s-hist'] = 4;
        storage.getState().applySessions([createSession('s-hist', { seq: 600 })]);
        apiRequestMock.mockResolvedValueOnce(new Response(
            JSON.stringify({
                messages: [plainReadyApiMessage(600)],
                hasMore: false,
                nextBeforeSeq: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
        ));
        await syncForTest.refreshSessionMessages('s-hist');
        expect(notifyActivityReadyMock).not.toHaveBeenCalled();

        // A strictly newer live turn DOES notify once.
        syncForTest.applyMessages('s-hist', [readyMessage(601)]);
        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(1);
        expect(notifyActivityReadyMock).toHaveBeenNthCalledWith(1, 's-hist', [], 601);
    });

    it('notifies once with transcript context when projection precedes an in-flight fetchMessages that returns the ready event (Race A)', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([createSession('s-race-a', { seq: 2 })]);
        syncForTest.encryption = { getSessionEncryption: () => null };
        syncForTest.activeServerSessionIds = new Set(['s-race-a']);
        syncForTest.hasFetchedSessionsSnapshotForActiveServer = true;
        syncForTest.isForeground = true;
        markSessionVisible('s-race-a');

        syncForTest.notifyReadyProjectionAdvance('s-race-a', 2);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(notifyActivityReadyMock).not.toHaveBeenCalled();

        apiRequestMock.mockResolvedValueOnce(new Response(
            JSON.stringify({
                messages: [
                    plainAssistantApiMessage(1, 'Done during fetch'),
                    plainReadyApiMessage(2),
                ],
                hasMore: false,
                nextBeforeSeq: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
        ));
        await syncForTest.refreshSessionMessages('s-race-a');

        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(1);
        expect(notifyActivityReadyMock).toHaveBeenNthCalledWith(
            1,
            's-race-a',
            expect.arrayContaining([
                expect.objectContaining({
                    kind: 'agent-text',
                    text: 'Done during fetch',
                }),
            ]),
            2,
        );

        syncForTest.applyMessages('s-race-a', [readyMessage(2)]);
        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(1);
    });

    it('notifies once when an in-flight fetchMessages applies a live ready event before its socket update-session arrives (Race B)', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([createSession('s-race-b', { seq: 2 })]);
        syncForTest.encryption = { getSessionEncryption: () => null };
        syncForTest.activeServerSessionIds = new Set(['s-race-b']);
        syncForTest.hasFetchedSessionsSnapshotForActiveServer = true;
        syncForTest.isForeground = true;
        markSessionVisible('s-race-b');

        apiRequestMock.mockResolvedValueOnce(new Response(
            JSON.stringify({
                messages: [
                    plainAssistantApiMessage(1, 'Done before socket'),
                    plainReadyApiMessage(2),
                ],
                hasMore: false,
                nextBeforeSeq: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
        ));
        await syncForTest.refreshSessionMessages('s-race-b');
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(notifyActivityReadyMock).not.toHaveBeenCalled();

        syncForTest.notifyReadyProjectionAdvance('s-race-b', 2);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(1);
        expect(notifyActivityReadyMock).toHaveBeenNthCalledWith(1, 's-race-b', [], 2);

        syncForTest.notifyReadyProjectionAdvance('s-race-b', 2);
        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(1);
    });

    it('notifies immediately when a deferred hidden ready message is followed by opening the session before update-session arrives', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([createSession('s-deferred', { seq: 2 })]);

        syncForTest.markSessionTranscriptDeferred('s-deferred', { updateType: 'new-message', seq: 2 });
        markSessionVisible('s-deferred');

        syncForTest.notifyReadyProjectionAdvance('s-deferred', 2);
        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(1);
        expect(notifyActivityReadyMock).toHaveBeenNthCalledWith(1, 's-deferred', [], 2);
    });

    it('does not send recovered history to live message hooks while queue-dependent output still emits once', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([createSession('s1')]);

        syncForTest.applyMessages('s1', [{
            ...assistantTextMessage(1, 'Recovered output'),
            sourceCreatedAt: 100,
            transcriptObservationProvenance: { kind: 'non_dependent', source: 'history' },
        }]);
        syncForTest.applyMessages('s1', [{
            ...assistantTextMessage(2, 'Live output'),
        }]);

        expect(voiceOnMessagesMock).toHaveBeenCalledTimes(1);
        expect(voiceOnMessagesMock).toHaveBeenCalledWith('s1', [
            expect.objectContaining({ kind: 'agent-text', text: 'Live output' }),
        ]);
    });
});
