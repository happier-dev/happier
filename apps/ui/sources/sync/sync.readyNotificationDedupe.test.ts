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
const apiEmitWithAckMock = vi.hoisted(() => vi.fn());
vi.mock('@/sync/api/session/apiSocket', () => ({
    apiSocket: {
        request: apiRequestMock,
        emitWithAck: apiEmitWithAckMock,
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

import { subscribeActivityLocalNotifications } from '@/activity/notifications/runtime/activityLocalNotificationBus';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';

import type { ApiUpdateContainer } from './api/types/apiTypes';
import { clearActiveViewingSessionsForServerScopeReset, markSessionVisible } from './domains/session/activeViewingSession';
import { storage } from './domains/state/storage';
import type { Session } from './domains/state/storageTypes';
import type { NormalizedMessage } from './typesRaw';

const initialStorageState = storage.getState();
const observedActivityReady = vi.fn();

type SyncReadyNotificationTestAccess = {
    handleUpdate: (update: ApiUpdateContainer) => Promise<void>;
    credentials: AuthCredentials | null;
    notifyReadyFromSocketProjection: (sessionId: string, seq: number, advancesUnreadProjection: boolean) => void;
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
            t: 'plain' as const,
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

function readyProjectionUpdate(sessionId: string, readySeq: number): ApiUpdateContainer {
    return {
        id: `ready-projection-${readySeq}`,
        seq: readySeq + 10,
        createdAt: 1_000 + readySeq,
        body: {
            t: 'update-session', id: sessionId, latestReadyEventSeq: readySeq, latestReadyEventAt: 1_000 + readySeq,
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
    let unsubscribeActivity: () => void;

    beforeEach(async () => {
        clearActiveViewingSessionsForServerScopeReset();
        storage.setState(initialStorageState, true);
        apiRequestMock.mockReset();
        apiEmitWithAckMock.mockReset();
        voiceOnReadyMock.mockReset();
        voiceOnMessagesMock.mockReset();
        observedActivityReady.mockReset();
        unsubscribeActivity = subscribeActivityLocalNotifications((event) => {
            if (event.kind === 'ready') observedActivityReady(event.sessionId, event.messages, event.readyEventSeq);
        });

        const { sync } = await import('./sync');
        sync.disconnectServer();
    });

    afterEach(() => {
        unsubscribeActivity();
        clearActiveViewingSessionsForServerScopeReset();
    });

    it('upgrades projection-only ready advancement with the later live transcript payload for a visible session', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([createSession('s1')]);
        markSessionVisible('s1');

        syncForTest.notifyReadyFromSocketProjection('s1', 2, true);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(voiceOnReadyMock).toHaveBeenNthCalledWith(1, 's1', []);
        expect(observedActivityReady).not.toHaveBeenCalled();

        syncForTest.applyMessages('s1', [
            assistantTextMessage(1, 'Ready with transcript context'),
            readyMessage(2),
        ]);
        syncForTest.applyMessages('s1', [readyMessage(3)]);

        expect(voiceOnReadyMock).toHaveBeenCalledTimes(3);
        expect(observedActivityReady).toHaveBeenCalledTimes(2);
        // Each activity event carries the ready event's own sequence, the identity every tab shares.
        expect(observedActivityReady.mock.calls.map((call) => call[2])).toEqual([2, 3]);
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
        expect(observedActivityReady).toHaveBeenNthCalledWith(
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

        syncForTest.notifyReadyFromSocketProjection('s1', 2, true);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(observedActivityReady).toHaveBeenCalledTimes(1);
        expect(observedActivityReady).toHaveBeenNthCalledWith(1, 's1', [], 2);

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
        expect(observedActivityReady).toHaveBeenCalledTimes(1);

        syncForTest.applyMessages('s1', [readyMessage(3)]);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(3);
        expect(observedActivityReady).toHaveBeenCalledTimes(2);
        expect(observedActivityReady).toHaveBeenNthCalledWith(2, 's1', [], 3);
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
        expect(observedActivityReady).not.toHaveBeenCalled();

        // Replaying the same historical ready seq must still stay silent.
        syncForTest.applyMessages('s-hist', [readyMessage(2)]);
        expect(observedActivityReady).not.toHaveBeenCalled();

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
        expect(observedActivityReady).not.toHaveBeenCalled();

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
        expect(observedActivityReady).not.toHaveBeenCalled();

        // A strictly newer live turn DOES notify once.
        syncForTest.applyMessages('s-hist', [readyMessage(601)]);
        expect(observedActivityReady).toHaveBeenCalledTimes(1);
        expect(observedActivityReady).toHaveBeenNthCalledWith(1, 's-hist', [], 601);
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

        syncForTest.notifyReadyFromSocketProjection('s-race-a', 2, true);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(observedActivityReady).not.toHaveBeenCalled();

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

        expect(observedActivityReady).toHaveBeenCalledTimes(1);
        expect(observedActivityReady).toHaveBeenNthCalledWith(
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
        expect(observedActivityReady).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])('notifies once when HTTP applies a live Ready before the socket, with read cursor advanced = %s', async (advanceReadCursor) => {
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
        expect(storage.getState().sessions['s-race-b'].latestReadyEventSeq).toBe(2);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(observedActivityReady).not.toHaveBeenCalled();

        syncForTest.credentials = { token: 'test-token', secret: 'test-secret' };
        if (advanceReadCursor) {
            apiEmitWithAckMock.mockResolvedValueOnce({ result: 'success', lastViewedSessionSeq: 2 });
            await sync.markSessionViewed('s-race-b', { sessionSeq: 2 });
            expect(storage.getState().sessions['s-race-b'].lastViewedSessionSeq).toBe(2);
        }

        const message = plainReadyApiMessage(2);
        const messageUpdate = {
            id: 'ready-message',
            seq: 10,
            createdAt: message.createdAt,
            body: { t: 'new-message', sid: 's-race-b', message },
        } satisfies ApiUpdateContainer;
        await syncForTest.handleUpdate(messageUpdate);
        await syncForTest.handleUpdate({
            id: 'unrelated-projection', seq: 11, createdAt: message.createdAt,
            body: { t: 'update-session', id: 's-race-b', active: true },
        });
        expect(observedActivityReady).not.toHaveBeenCalled();

        const readyUpdate = readyProjectionUpdate('s-race-b', 2);
        await syncForTest.handleUpdate(readyUpdate);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(observedActivityReady).toHaveBeenCalledTimes(1);
        expect(observedActivityReady).toHaveBeenNthCalledWith(1, 's-race-b', [], 2);

        await syncForTest.handleUpdate(messageUpdate);
        await syncForTest.handleUpdate(readyUpdate);
        expect(observedActivityReady).toHaveBeenCalledTimes(1);
    });

    it('notifies once from a live socket Ready when a hidden session projection already has its sequence', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([{ ...createSession('s-projected', { seq: 2 }), latestReadyEventSeq: 2 }]);
        syncForTest.credentials = { token: 'test-token', secret: 'test-secret' };
        syncForTest.encryption = { getSessionEncryption: () => null };

        const readyUpdate = readyProjectionUpdate('s-projected', 2);
        await syncForTest.handleUpdate(readyUpdate);
        await syncForTest.handleUpdate(readyUpdate);

        expect(observedActivityReady).toHaveBeenCalledTimes(1);
        expect(observedActivityReady).toHaveBeenCalledWith('s-projected', [], 2);
        expect(voiceOnReadyMock).not.toHaveBeenCalled();
        expect(storage.getState().sessionMessages['s-projected']).toBeUndefined();
    });

    it.each([
        { requireEncryption: false, outcome: 'notifies once' },
        { requireEncryption: true, outcome: 'stays quiet with unverified encryption' },
    ])('$outcome when the first live Ready arrives before the session row', async ({ requireEncryption }) => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        syncForTest.credentials = { token: 'test-token', secret: 'test-secret' };
        syncForTest.encryption = { getSessionEncryption: () => null };
        if (requireEncryption) storage.getState().applySettingsLocal({ clientEncryptionRequirementLocalV1: 'require_e2ee' });

        const update = readyProjectionUpdate('s-unloaded', 2);
        await syncForTest.handleUpdate(update);
        await syncForTest.handleUpdate(update);

        if (requireEncryption) {
            expect(observedActivityReady).not.toHaveBeenCalled();
        } else {
            expect(observedActivityReady).toHaveBeenCalledExactlyOnceWith('s-unloaded', [], 2);
        }
        expect(voiceOnReadyMock).not.toHaveBeenCalled();
    });

    it('keeps Ready quiet when a cached plaintext session becomes blocked by the Account requirement', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        const sessionId = 's-blocked-plaintext';
        storage.getState().applySessions([createSession(sessionId, { seq: 2 })]);
        syncForTest.credentials = { token: 'test-token', secret: 'test-secret' };
        syncForTest.encryption = { getSessionEncryption: () => null };
        markSessionVisible(sessionId);

        // A quiet transcript load saw Ready before the Account setting changed.
        syncForTest.applyMessages(sessionId, [readyMessage(2)], { notifyVoice: false, notifyActivity: false });
        storage.getState().applySettingsLocal({ clientEncryptionRequirementV1: 'require_e2ee' });
        expect(storage.getState().sessions[sessionId]?.encryptionMode).toBe('plain');
        expect(observedActivityReady).not.toHaveBeenCalled();

        await syncForTest.handleUpdate(readyProjectionUpdate(sessionId, 2));

        expect(storage.getState().sessions[sessionId]?.latestReadyEventSeq).toBe(2);
        expect(observedActivityReady).not.toHaveBeenCalled();
        expect(voiceOnReadyMock).not.toHaveBeenCalled();
    });

    it('notifies live Ready when HTTP has already applied a later historical sequence', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([createSession('s-multiple-ready', { seq: 8 })]);
        syncForTest.encryption = { getSessionEncryption: () => null };
        syncForTest.activeServerSessionIds = new Set(['s-multiple-ready']);
        syncForTest.hasFetchedSessionsSnapshotForActiveServer = true;
        syncForTest.isForeground = true;
        markSessionVisible('s-multiple-ready');

        apiRequestMock.mockResolvedValueOnce(new Response(JSON.stringify({
            messages: [plainReadyApiMessage(4), plainReadyApiMessage(8)],
            hasMore: false,
            nextBeforeSeq: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        await syncForTest.refreshSessionMessages('s-multiple-ready');
        expect(storage.getState().sessions['s-multiple-ready'].latestReadyEventSeq).toBe(8);
        expect(observedActivityReady).not.toHaveBeenCalled();
        syncForTest.credentials = { token: 'test-token', secret: 'test-secret' };

        for (const sequence of [4, 8, 4, 8]) {
            await syncForTest.handleUpdate(readyProjectionUpdate('s-multiple-ready', sequence));
        }

        expect(observedActivityReady.mock.calls).toEqual([
            ['s-multiple-ready', [], 4],
            ['s-multiple-ready', [], 8],
        ]);
        expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
        expect(storage.getState().sessions['s-multiple-ready'].latestReadyEventSeq).toBe(8);
    });

    it.each(['transcript', 'projection', 'mixed history page'] as const)(
        'completes pending live Ready from %s after newer quiet history',
        async (source) => {
            const { sync } = await import('./sync');
            const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
            const sessionId = 's-pending-live-ready';
            storage.getState().applySessions([createSession(sessionId, { seq: 8 })]);
            syncForTest.credentials = { token: 'test-token', secret: 'test-secret' };
            syncForTest.encryption = { getSessionEncryption: () => null };
            markSessionVisible(sessionId);

            const projection = readyProjectionUpdate(sessionId, 4);
            await syncForTest.handleUpdate(projection);
            expect(observedActivityReady).not.toHaveBeenCalled();

            if (source === 'mixed history page') {
                syncForTest.applyMessages(sessionId, [
                    readyMessage(4), assistantTextMessage(7, 'Later turn output'), readyMessage(8),
                ], {
                    notifyVoice: false, notifyActivity: false,
                });
            } else {
                syncForTest.applyMessages(sessionId, [readyMessage(8)], { notifyVoice: false, notifyActivity: false });
                expect(observedActivityReady).not.toHaveBeenCalled();
                if (source === 'projection') {
                    syncForTest.markSessionTranscriptDeferred(sessionId, { updateType: 'new-message', seq: 4 });
                    await syncForTest.handleUpdate(projection);
                } else {
                    syncForTest.applyMessages(sessionId, [readyMessage(4)]);
                }
            }

            expect(observedActivityReady).toHaveBeenCalledExactlyOnceWith(sessionId, [], 4);
            syncForTest.applyMessages(sessionId, [readyMessage(4)]);
            await syncForTest.handleUpdate(projection);
            expect(observedActivityReady).toHaveBeenCalledTimes(1);
            expect(voiceOnReadyMock).toHaveBeenCalledTimes(1);
            expect(storage.getState().sessions[sessionId]?.latestReadyEventSeq).toBe(8);
        },
    );

    it.each(['projection', 'transcript'] as const)('delivers both live Ready alerts when a newer %s arrives before the older transcript', async (source) => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        const sessionId = 's-overlapping-ready';
        storage.getState().applySessions([createSession(sessionId, { seq: 8 })]);
        syncForTest.credentials = { token: 'test-token', secret: 'test-secret' };
        syncForTest.encryption = { getSessionEncryption: () => null };
        markSessionVisible(sessionId);

        const first = readyProjectionUpdate(sessionId, 4);
        const second = readyProjectionUpdate(sessionId, 8);
        await syncForTest.handleUpdate(first);
        if (source === 'projection') {
            await syncForTest.handleUpdate(second);
        } else {
            syncForTest.applyMessages(sessionId, [readyMessage(8)]);
        }
        syncForTest.applyMessages(sessionId, [readyMessage(4), readyMessage(8)], {
            notifyVoice: false, notifyActivity: false,
        });
        await syncForTest.handleUpdate(first);
        await syncForTest.handleUpdate(second);

        expect(observedActivityReady).toHaveBeenNthCalledWith(1, sessionId, [], 4);
        expect(observedActivityReady.mock.calls.map(([, , seq]) => seq)).toEqual([4, 8]);
    });

    it('notifies immediately when a deferred hidden ready message is followed by opening the session before update-session arrives', async () => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncReadyNotificationTestAccess;
        storage.getState().applySessions([createSession('s-deferred', { seq: 2 })]);

        syncForTest.markSessionTranscriptDeferred('s-deferred', { updateType: 'new-message', seq: 2 });
        markSessionVisible('s-deferred');

        syncForTest.notifyReadyFromSocketProjection('s-deferred', 2, true);
        expect(observedActivityReady).toHaveBeenCalledTimes(1);
        expect(observedActivityReady).toHaveBeenNthCalledWith(1, 's-deferred', [], 2);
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
