import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { socketApplyFrame } from '@/sync/engine/sessions/socketApplyFrame';

import type { ApiUpdateContainer } from '@/sync/api/types/apiTypes';
import { clearActiveViewingSessionsForServerScopeReset, markSessionVisible } from '@/sync/domains/session/activeViewingSession';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { clearMountedSessionRealtimeTranscriptConsumers } from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { voiceSessionBindingStore } from '@/voice/sessionBinding/voiceSessionBindingStore';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { deriveSessionRuntimePresentationState } from '@/sync/domains/session/attention/deriveSessionRuntimePresentationState';
import { buildSessionListIndexFromViewData } from '@/sync/domains/session/listing/sessionListIndex';
import { computeVisibleSessionListIndex } from '@/sync/domains/session/listing/computeVisibleSessionListIndex';
import { fetchAndApplySessionById } from '@/sync/engine/sessions/sessionById';
import { createDeferred } from '@/dev/testkit';
import { SessionEncryption } from '@/sync/encryption/sessionEncryption';
import { EncryptionCache } from '@/sync/encryption/encryptionCache';
import { SecretBoxEncryption, type Decryptor, type Encryptor } from '@/sync/encryption/encryptor';
import { getSessionStatus } from '@/utils/sessions/sessionUtils';
import { subscribeActivityLocalNotifications, type ActivityLocalNotificationEvent } from '@/activity/notifications/runtime/activityLocalNotificationBus';
import { buildActivityLocalNotificationContent } from '@/activity/notifications/buildActivityLocalNotificationContent';
import {
    flushActivityUpdates,
    handleUpdateContainer,
    retireSessionSocketState,
    resetSocketSessionProjectionStateForServerScope,
    parseUpdateContainer,
} from './socket';

const initialStorageState = storage.getInitialState();
type HandleUpdateContainerParams = Parameters<typeof handleUpdateContainer>[0];
type HandleUpdateContainerBaseParams = Omit<HandleUpdateContainerParams, 'updateData'>;

function buildSession(sessionId: string): Session {
    return {
        id: sessionId,
        seq: 1,
        encryptionMode: 'plain',
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: { path: '/tmp', host: 'localhost' },
        metadataVersion: 1,
        agentState: {},
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
    };
}

function buildBaseParams(overrides: Partial<HandleUpdateContainerBaseParams> = {}): HandleUpdateContainerBaseParams {
    return {
        encryption: {
            getSessionEncryption: () => null,
            getMachineEncryption: () => null,
            removeSessionEncryption: () => {},
        } as unknown as HandleUpdateContainerBaseParams['encryption'],
        artifactDataKeys: new Map(),
        retireSession: retireSessionSocketState,
        applySessions: vi.fn(),
        fetchSessions: vi.fn(),
        applyMessages: vi.fn(),
        onSessionVisible: vi.fn(),
        isSessionMessagesLoaded: vi.fn(() => false),
        getSessionMaterializedMaxSeq: vi.fn(() => 0),
        markSessionMaterializedMaxSeq: vi.fn(),
        onMessageGapDetected: vi.fn(),
        assumeUsers: vi.fn(async () => {}),
        applyTodoSocketUpdates: vi.fn(async () => {}),
        invalidateMachines: vi.fn(),
        invalidateSessions: vi.fn(),
        invalidateArtifacts: vi.fn(),
        invalidateFriends: vi.fn(),
        invalidateFriendRequests: vi.fn(),
        invalidateFeed: vi.fn(),
        invalidateAutomations: vi.fn(),
        invalidateTodos: vi.fn(),
        onTaskLifecycleEvent: vi.fn(),
        log: { log: vi.fn() },
        ...overrides,
    };
}

describe('socket update handling: plaintext update-session', () => {
    beforeEach(() => {
        resetSocketSessionProjectionStateForServerScope();
        clearActiveViewingSessionsForServerScopeReset();
        clearMountedSessionRealtimeTranscriptConsumers();
        useVoiceTargetStore.setState({
            scope: 'global',
            primaryActionSessionId: null,
            trackedSessionIds: [],
            lastFocusedSessionId: null,
        });
        voiceSessionBindingStore.setState((state) => ({
            ...state,
            bindingsByConversationSessionId: {},
        }));
        storage.setState(initialStorageState, true);
    });

    it.each(['permission request', 'turn end'] as const)('applies a %s at once instead of holding it for the streaming frame', async (boundary) => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const session = {
            ...buildSession(`s_frame_boundary_${boundary.replace(' ', '_')}`),
            thinking: true, thinkingAt: 100, latestReadyEventSeq: 1, latestReadyEventAt: 100,
        };
        storage.getState().applySessions([session]);
        markSessionVisible(session.id);
        const params = buildBaseParams({ applySessions: (rows) => storage.getState().applySessions(rows) });
        // A streamed update that only needs to reach the screen with its frame.
        await handleUpdateContainer({ ...params, updateData: {
            id: 'streamed', seq: 2, createdAt: 200,
            body: { t: 'update-session', id: session.id, active: true, activeAt: 200 },
        } });
        await handleUpdateContainer({ ...params, updateData: {
            id: 'boundary', seq: 3, createdAt: 300,
            body: boundary === 'permission request'
                ? { t: 'update-session', id: session.id, pendingPermissionRequestCount: 1, pendingRequestObservedAt: 300,
                    agentState: { version: 2, value: JSON.stringify({ requests: { r1: { tool: 'Bash', arguments: { command: 'ls' } } } }) } }
                : { t: 'update-session', id: session.id, active: true, activeAt: 300, thinking: false, thinkingAt: 300,
                    latestReadyEventSeq: 2, latestReadyEventAt: 300 },
        } });

        // No frame has run: the boundary and the update queued before it are both already applied.
        const applied = storage.getState().sessions[session.id];
        expect(applied.activeAt).toBe(boundary === 'permission request' ? 200 : 300);
        if (boundary === 'permission request') {
            expect(Object.keys(applied.agentState?.requests ?? {})).toEqual(['r1']);
        } else {
            expect(applied.latestReadyEventSeq).toBe(2);
        }
    });

    it('keeps local permission notifications bound to producer occurrences across republishing and request-ID reuse', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const sessionId = 's_local_permission_occurrences';
        storage.getState().applySessions([buildSession(sessionId)]);
        markSessionVisible(sessionId);
        const params = buildBaseParams({ applySessions: rows => storage.getState().applySessions(rows) });
        const events: ActivityLocalNotificationEvent[] = [];
        const unsubscribe = subscribeActivityLocalNotifications(event => {
            if (event.kind === 'agent-request' && event.sessionId === sessionId) events.push(event);
        });
        const publish = async (requests: unknown, version: number) => {
            await handleUpdateContainer({
                ...params,
                updateData: {
                    id: `request-update-${version}`, seq: version, createdAt: version * 100,
                    body: { t: 'update-session', id: sessionId,
                        agentState: { version, value: JSON.stringify({ requests }) } },
                },
            });
            await vi.advanceTimersByTimeAsync(100);
        };
        const occurrenceA = { tool: 'Bash', arguments: { command: 'git status' }, occurrenceId: 'producer-occurrence-a' };
        const occurrenceB = { ...occurrenceA, occurrenceId: 'producer-occurrence-b' };
        try {
            await publish({ reused: occurrenceA }, 2);
            await publish({ reused: occurrenceA }, 3);
            // A newer occurrence may arrive without an intermediate empty requests snapshot.
            await publish({ reused: occurrenceB }, 4);
            await publish({ reused: occurrenceB, legacy: { tool: 'Read', arguments: { path: '/tmp/file' } } }, 5);

            // Build after the replacement is stored: old events must retain their original
            // identity, while a legacy request must not borrow a token from current state.
            const session = storage.getState().sessions[sessionId];
            const notifications = events.map(event => buildActivityLocalNotificationContent({
                event, session, serverUrl: 'https://stack.example.test',
            }));
            expect(notifications.map(notification => notification.data)).toEqual([
                { sessionId, serverUrl: 'https://stack.example.test', requestId: 'reused', kind: 'permission', occurrenceId: 'producer-occurrence-a' },
                { sessionId, serverUrl: 'https://stack.example.test', requestId: 'reused', kind: 'permission', occurrenceId: 'producer-occurrence-b' },
                { sessionId, serverUrl: 'https://stack.example.test', requestId: 'legacy', kind: 'permission' },
            ]);
        } finally {
            unsubscribe();
            vi.useRealTimers();
        }
    });

    it.each(['agent-state', 'metadata-without-counts'] as const)('does not restore settled pending counts after delayed %s decryption', async (payload) => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const sessionId = `s_delayed_${payload}`;
        const pendingAgentState = { requests: { r1: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 100 } } };
        storage.getState().applySessions([{
            ...buildSession(sessionId), encryptionMode: 'e2ee',
            updatedAt: 100, activeAt: 10_000, agentState: payload === 'agent-state' ? {} : pendingAgentState,
            pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0,
            pendingRequestObservedAt: 100,
        }]);
        markSessionVisible(sessionId);
        const olderDecryptStarted = createDeferred<void>();
        const releaseOlderDecrypt = createDeferred<void>();
        const crypto = new SecretBoxEncryption(new Uint8Array(32));
        let decryptCount = 0;
        // Delay the platform crypto adapter; parsing, versioning, socket application and store stay real.
        const delayedCrypto: Encryptor & Decryptor = {
            encrypt: data => crypto.encrypt(data),
            decrypt: async (data, options) => {
                decryptCount += 1;
                if (decryptCount === 1) {
                    olderDecryptStarted.resolve();
                    await releaseOlderDecrypt.promise;
                }
                return crypto.decrypt(data, options);
            },
        };
        const sessionEncryption = new SessionEncryption(sessionId, delayedCrypto, new EncryptionCache());
        const encryption = {
            getSessionEncryption: () => sessionEncryption,
            getMachineEncryption: () => null,
            removeSessionEncryption: () => {},
        } as unknown as HandleUpdateContainerBaseParams['encryption'];
        const params = buildBaseParams({
            encryption,
            applySessions: rows => storage.getState().applySessions(rows),
        });
        const olderState = payload === 'agent-state'
            ? { agentState: { version: 2, value: await sessionEncryption.encryptAgentState(pendingAgentState) } }
            : { metadata: { version: 2, value: await sessionEncryption.encryptMetadata({ path: '/renamed', host: 'host' }) } };
        const requestEvents: ActivityLocalNotificationEvent[] = [];
        const unsubscribe = subscribeActivityLocalNotifications(event => {
            if (event.sessionId === sessionId && event.kind === 'agent-request') requestEvents.push(event);
        });
        try {
            const older = handleUpdateContainer({
                ...params,
                updateData: {
                    id: 'older-pending', seq: 2, createdAt: payload === 'metadata-without-counts' ? 400 : 200,
                    body: { t: 'update-session', id: sessionId, ...olderState,
                        ...(payload === 'metadata-without-counts' ? {} : {
                            pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0, pendingRequestObservedAt: 100,
                        }) },
                },
            });
            await olderDecryptStarted.promise;
            const settledState = { agentState: { version: 3, value: await sessionEncryption.encryptAgentState({ requests: {} }) } };
            await handleUpdateContainer({
                ...params,
                updateData: {
                    id: 'settled', seq: 3, createdAt: 300,
                    body: { t: 'update-session', id: sessionId, ...settledState,
                        pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0, pendingRequestObservedAt: null },
                },
            });
            await vi.advanceTimersByTimeAsync(100);
            expect(storage.getState().sessions[sessionId]?.pendingPermissionRequestCount).toBe(0);
            releaseOlderDecrypt.resolve();
            await older;
            await vi.advanceTimersByTimeAsync(100);

            const finalSession = storage.getState().sessions[sessionId]!;
            expect(finalSession.pendingPermissionRequestCount).toBe(0);
            expect(finalSession.pendingUserActionRequestCount).toBe(0);
            expect(finalSession.pendingRequestObservedAt).toBeNull();
            expect(finalSession.agentStateVersion).toBe(3);
            if (payload === 'agent-state') expect(finalSession.agentState?.requests).toEqual({});
            if (payload !== 'agent-state') expect(finalSession.metadata?.path).toBe('/renamed');
            expect(getSessionStatus(finalSession, 10_000).state).toBe('waiting');
            expect(getSessionStatus(storage.getState().sessionListRenderables[sessionId]!, 10_000).state).toBe('waiting');
            expect(requestEvents).toEqual([]);
        } finally {
            releaseOlderDecrypt.resolve();
            unsubscribe();
        }
    });

    it('keeps cache-only settlement fresh while accepting independent newer metadata', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const sessionId = 's_cached_settlement';
        storage.getState().replaceSessionListRenderables([{
            ...buildSession(sessionId), activeAt: 10_000, archivedAt: null,
            agentStateVersion: 1, hasPendingPermissionRequests: true,
            hasPendingUserActionRequests: true, pendingRequestObservedAt: 100,
        }]);
        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'settled', seq: 3, createdAt: 300,
                body: { t: 'update-session', id: sessionId,
                    agentState: { version: 3, value: '{}' },
                    pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0, pendingRequestObservedAt: null },
            },
        });
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'older-request-newer-metadata', seq: 4, createdAt: 400,
                body: { t: 'update-session', id: sessionId,
                    agentState: { version: 2, value: '{}' },
                    metadata: { version: 2, value: JSON.stringify({ path: '/renamed', host: 'host' }) },
                    pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 1, pendingRequestObservedAt: 100 },
            },
        });
        await vi.advanceTimersByTimeAsync(100);

        expect(storage.getState().sessionListRenderables[sessionId]).toMatchObject({
            agentStateVersion: 3, hasPendingPermissionRequests: false,
            hasPendingUserActionRequests: false, pendingRequestObservedAt: null,
            metadataVersion: 2, metadata: { path: '/renamed' },
        });
        expect(getSessionStatus(storage.getState().sessionListRenderables[sessionId]!, 10_000).state).toBe('waiting');
    });

    it.each(['missing-key', 'hidden'] as const)('preserves public request freshness without promoting detail state for %s state', async (mode) => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const sessionId = `s_${mode}_settlement`;
        storage.getState().applySessions([{
            ...buildSession(sessionId), encryptionMode: mode === 'hidden' ? 'plain' : 'e2ee', activeAt: 10_000,
            agentState: { requests: mode === 'hidden' ? {} : { r1: { tool: 'Bash', arguments: {}, createdAt: 100 } } },
            pendingPermissionRequestCount: mode === 'hidden' ? 0 : 1, pendingUserActionRequestCount: 0,
            pendingRequestObservedAt: mode === 'hidden' ? null : 100,
        }]);
        if (mode === 'missing-key') markSessionVisible(sessionId);
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const params = buildBaseParams({ applySessions: rows => storage.getState().applySessions(rows) });
        try {
            for (const [version, count, observedAt, createdAt] of [[3, 0, null, 300], [2, 1, 100, 400]] as const) {
                await handleUpdateContainer({
                    ...params,
                    updateData: {
                        id: `missing-key-${version}`, seq: version + 1, createdAt,
                        body: { t: 'update-session', id: sessionId, agentState: { version, value: mode === 'hidden'
                            ? JSON.stringify({ requests: count === 0 ? {} : { r1: { tool: 'Bash', arguments: {}, createdAt: 100 } } })
                            : 'encrypted-state' },
                            pendingPermissionRequestCount: count, pendingUserActionRequestCount: 0,
                            pendingRequestObservedAt: observedAt },
                    },
                });
                if (mode !== 'hidden' || version === 2) await vi.advanceTimersByTimeAsync(100);
            }
            expect(storage.getState().sessions[sessionId]).toMatchObject({
                agentStateVersion: 1, pendingPermissionRequestCount: 0, pendingRequestObservedAt: null,
            });
            expect(storage.getState().sessionListRenderables[sessionId]).toMatchObject({
                agentStateVersion: 3, hasPendingPermissionRequests: false, hasPendingUserActionRequests: false,
                pendingRequestObservedAt: null,
            });
        } finally {
            consoleError.mockRestore();
        }
    });

    it.each(['absent', 'terminal'] as const)('preserves a hidden completion through a heartbeat with %s turn fields', async (turnFields) => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const session = {
            ...buildSession('s_hidden_terminal_heartbeat'), updatedAt: 100, activeAt: 100,
            thinking: true, thinkingAt: 100, latestTurnId: 'turn-1',
            latestTurnStatus: 'in_progress' as const, latestTurnStatusObservedAt: 100,
        };
        storage.getState().applySessions([session]);
        await handleUpdateContainer({ ...buildBaseParams(),
            applySessions: (rows) => storage.getState().applySessions(rows),
            updateData: {
                id: 'completion', seq: 2, createdAt: 200,
                body: { t: 'update-session', id: session.id, active: true, activeAt: 200,
                    thinking: false, thinkingAt: 200, latestTurnId: 'turn-1',
                    latestTurnStatus: 'completed', latestTurnStatusObservedAt: 200 },
            },
        });
        await vi.advanceTimersByTimeAsync(16);
        expect(storage.getState().sessionListRenderables[session.id].latestTurnStatus).toBe('completed');
        const heartbeat = { type: 'activity' as const, id: session.id, active: true, activeAt: 300, thinking: false,
            ...(turnFields === 'terminal' ? { latestTurnStatus: 'completed' as const, latestTurnStatusObservedAt: 200 } : {}) };
        flushActivityUpdates({ updates: new Map([[session.id, heartbeat]]), applySessions: (rows) => storage.getState().applySessions(rows) });
        await vi.advanceTimersByTimeAsync(16);
        const renderable = storage.getState().sessionListRenderables[session.id];
        expect(renderable.latestTurnStatus).toBe('completed');
        expect(deriveSessionRuntimePresentationState(renderable, 10_000).working).toBe(false);
    });

    it.each(['cache-only', 'visible', 'reverse', 'metadata', 'stale-hydration'] as const)('keeps completion current through %s ingestion', async (mode) => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const session = {
            ...buildSession('s_terminal_ingestion_control'), updatedAt: 100, activeAt: 100,
            latestReadyEventSeq: 1, latestReadyEventAt: 100,
            ...(mode === 'stale-hydration' ? { pendingPermissionRequestCount: 1, pendingRequestObservedAt: 100 } : {}),
            thinking: true, thinkingAt: 100, latestTurnId: 'turn-1',
            latestTurnStatus: 'in_progress' as const, latestTurnStatusObservedAt: 100,
        };
        if (mode === 'cache-only') storage.getState().replaceSessionListRenderables([{ ...session, archivedAt: null }]);
        else storage.getState().applySessions([session]);
        if (mode === 'visible') markSessionVisible(session.id);
        const applySessions = (rows: Parameters<ReturnType<typeof storage.getState>['applySessions']>[0]) => storage.getState().applySessions(rows);
        let releaseSnapshot: (() => void) | undefined;
        const snapshotGate = new Promise<void>((resolve) => { releaseSnapshot = resolve; });
        // HTTP is the genuine boundary: the response was captured before the socket completion.
        const hydration = mode === 'stale-hydration' ? fetchAndApplySessionById({
            sessionId: session.id,
            credentials: { token: 'test-token', secret: 'test-secret' },
            clientEncryptionRequirement: 'follow_account',
            encryption: { decryptEncryptionKey: async () => null, initializeSessions: async () => {}, getSessionEncryption: () => null },
            sessionDataKeys: new Map(),
            includeTurnsProjection: false,
            request: async () => {
                await snapshotGate;
                return new Response(JSON.stringify({ session: {
                    ...session, dataEncryptionKey: null, share: null,
                    metadata: JSON.stringify({ path: '/tmp/new', host: 'localhost' }), metadataVersion: 2,
                    agentState: JSON.stringify({}),
                } }), { status: 200 });
            },
            applySessions,
            getExistingSession: (id) => storage.getState().sessions[id],
            log: { log: () => {} },
        }) : null;
        const heartbeat = () => flushActivityUpdates({ updates: new Map([[session.id, {
            type: 'activity' as const, id: session.id, active: true, activeAt: 300, thinking: false,
        }]]), applySessions });
        if (mode === 'reverse') { heartbeat(); await vi.advanceTimersByTimeAsync(16); }
        await handleUpdateContainer({ ...buildBaseParams(), applySessions, updateData: {
            id: 'completion', seq: 2, createdAt: 200,
            body: { t: 'update-session', id: session.id, active: true, activeAt: 200,
                thinking: false, thinkingAt: 200, latestTurnId: 'turn-1',
                latestTurnStatus: 'completed', latestTurnStatusObservedAt: 200,
                latestReadyEventSeq: 2, latestReadyEventAt: 200,
                ...(mode === 'stale-hydration' ? { pendingPermissionRequestCount: 0, pendingRequestObservedAt: 200 } : {}) },
        } });
        await vi.advanceTimersByTimeAsync(16);
        if (mode === 'metadata') {
            await handleUpdateContainer({ ...buildBaseParams(), applySessions, updateData: {
                id: 'metadata', seq: 3, createdAt: 250, body: { t: 'update-session', id: session.id,
                    metadata: { version: 2, value: JSON.stringify({ path: '/tmp/new', host: 'localhost' }) } },
            } });
        } else if (mode === 'stale-hydration') {
            releaseSnapshot?.();
            expect((await hydration)?.ok).toBe(true);
            expect(storage.getState().sessions[session.id].metadata?.path).toBe('/tmp/new');
        } else if (mode !== 'reverse') heartbeat();
        await vi.advanceTimersByTimeAsync(16);
        const renderable = storage.getState().sessionListRenderables[session.id];
        expect(renderable.latestTurnStatus).toBe('completed');
        if (mode === 'stale-hydration') {
            expect(renderable.latestReadyEventSeq).toBe(2);
            expect(renderable.latestReadyEventAt).toBe(200);
            expect(renderable.hasPendingPermissionRequests).toBe(false);
            expect(renderable.pendingRequestObservedAt).toBe(200);
        }
        expect(deriveSessionRuntimePresentationState(renderable, 10_000).working).toBe(false);
    });

    it('promotes an inactive cache-only row when a live turn mutation starts working', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        const session = { ...buildSession('s_live_turn_placement'), active: false, presence: 1 };
        storage.setState((state) => ({
            settings: {
                ...state.settings,
                sessionListAttentionPromotionModeV1: 'global',
                sessionListWorkingPlacementModeV1: 'global',
            },
        }));
        storage.getState().replaceSessionListRenderables([session]);
        const updateData = parseUpdateContainer({
            id: 'u_live_turn_placement',
            seq: 10,
            createdAt: Date.now(),
            body: {
                t: 'update-session',
                id: session.id,
                sid: session.id,
                latestTurnId: 'turn-live-placement',
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: Date.now(),
                lastRuntimeIssue: null,
                rollbackEligibleTurnStarts: [],
            },
        });
        expect(updateData).not.toBeNull();
        if (!updateData) throw new Error('Invalid turn projection fixture');

        await handleUpdateContainer({ ...buildBaseParams(), updateData });
        await vi.runAllTimersAsync();

        const source = storage.getState().sessionListViewData;
        const sourceIndex = buildSessionListIndexFromViewData(source);
        const visibleIndex = computeVisibleSessionListIndex({
            source: sourceIndex,
            resolveSessionRow: (_serverId, sessionId) => {
                const item = source?.find((entry) => entry.type === 'session' && entry.session.id === sessionId);
                return item?.type === 'session' ? item.session : null;
            },
            hideInactiveSessions: false,
            pinnedSessionKeysV1: [],
            sessionListGroupOrderV1: {},
            sessionListOrderingModeV1: 'custom',
            presentation: { enabled: false, presentation: 'grouped', selectedServerIds: [] },
            attentionPromotion: { mode: 'global' },
            workingPlacement: { mode: 'global' },
            nowMs: Date.now(),
        });
        expect(source?.find((item) => item.type === 'session' && item.session.id === session.id)).toMatchObject({
            session: { latestTurnStatus: 'in_progress' },
        });
        expect(visibleIndex).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: 'header', headerKind: 'working' }),
            expect.objectContaining({ type: 'session', sessionId: session.id, workingPlacementReason: 'working' }),
        ]));
    });

    it('applies working-to-online activity even when a newer durable projection advanced updatedAt', () => {
        const session = {
            ...buildSession('s_working_to_online'),
            updatedAt: 200,
            activeAt: 100,
            thinking: true,
            thinkingAt: 100,
        };
        storage.setState({
            ...initialStorageState,
            sessions: { [session.id]: session },
        });
        const applySessions = vi.fn();

        flushActivityUpdates({
            updates: new Map([[session.id, {
                type: 'activity',
                id: session.id,
                active: true,
                activeAt: 150,
                thinking: false,
            }]]),
            applySessions,
        });

        expect(applySessions).toHaveBeenCalledWith([
            expect.objectContaining({
                id: session.id,
                active: true,
                thinking: false,
                activeAt: 150,
            }),
        ]);
    });

    it.each(['hydrated', 'cache-only'] as const)('does not resurrect %s working state from an equal-timestamp heartbeat after a stop', async (kind) => {
        vi.useFakeTimers();
        const session = {
            ...buildSession('s_delayed_working_heartbeat'),
            updatedAt: 200,
            activeAt: 100,
            thinking: true,
            thinkingAt: 100,
        };
        if (kind === 'hydrated') {
            storage.getState().applySessions([session]);
        } else {
            storage.getState().replaceSessionListRenderables([{ ...session, archivedAt: null }]);
        }
        const applySessions = storage.getState().applySessions;
        flushActivityUpdates({
            updates: new Map([[session.id, {
                type: 'activity', id: session.id, active: true, activeAt: 200, thinking: false,
            }]]),
            applySessions,
        });
        await vi.advanceTimersByTimeAsync(16);
        expect(storage.getState().sessionListRenderables[session.id].thinking).toBe(false);

        flushActivityUpdates({
            updates: new Map([[session.id, {
                type: 'activity', id: session.id, active: true, activeAt: 200, thinking: true,
            }]]),
            applySessions,
        });
        await vi.advanceTimersByTimeAsync(16);
        expect(storage.getState().sessionListRenderables[session.id].thinking).toBe(false);

        flushActivityUpdates({
            updates: new Map([[session.id, {
                type: 'activity', id: session.id, active: true, activeAt: 201, thinking: true,
            }]]),
            applySessions,
        });
        await vi.advanceTimersByTimeAsync(16);
        expect(storage.getState().sessionListRenderables[session.id].thinking).toBe(true);
    });

    it('applies cache-only working-to-online activity after a newer durable projection', async () => {
        vi.useFakeTimers();
        const session = {
            ...buildSession('s_cached_working_to_online'),
            updatedAt: 200,
            activeAt: 100,
            thinking: true,
            thinkingAt: 100,
            archivedAt: null,
        };
        storage.getState().replaceSessionListRenderables([session]);
        flushActivityUpdates({
            updates: new Map([[session.id, {
                type: 'activity', id: session.id, active: true, activeAt: 150, thinking: false,
            }]]),
            applySessions: storage.getState().applySessions,
        });
        await vi.advanceTimersByTimeAsync(16);
        expect(storage.getState().sessionListRenderables[session.id]).toMatchObject({
            active: true, activeAt: 150, thinking: false, thinkingAt: 150,
        });
    });

    it('rechecks a queued cache-only working heartbeat against a stop published before its flush', async () => {
        vi.useFakeTimers();
        const session = {
            ...buildSession('s_cached_queued_working'),
            updatedAt: 100,
            activeAt: 100,
            thinkingAt: 100,
            archivedAt: null,
        };
        storage.getState().replaceSessionListRenderables([session]);
        flushActivityUpdates({
            updates: new Map([[session.id, {
                type: 'activity', id: session.id, active: true, activeAt: 200, thinking: true,
            }]]),
            applySessions: storage.getState().applySessions,
        });
        storage.getState().applySessionListRenderablePatches([{
            sessionId: session.id,
            patch: { thinking: false, thinkingAt: 200, activeAt: 200, updatedAt: 200 },
        }]);
        await vi.advanceTimersByTimeAsync(16);
        expect(storage.getState().sessionListRenderables[session.id].thinking).toBe(false);
    });

    afterEach(() => {
        socketApplyFrame.flushNow();
        clearActiveViewingSessionsForServerScopeReset();
        clearMountedSessionRealtimeTranscriptConsumers();
        useVoiceTargetStore.setState({
            scope: 'global',
            primaryActionSessionId: null,
            trackedSessionIds: [],
            lastFocusedSessionId: null,
        });
        voiceSessionBindingStore.setState((state) => ({
            ...state,
            bindingsByConversationSessionId: {},
        }));
        syncPerformanceTelemetry.configure({ enabled: false });
        syncPerformanceTelemetry.reset();
        vi.useRealTimers();
    });

    it('applies plaintext session updates when session encryption is unavailable', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            storage.getState().applySessions([buildSession('s1')]);
            const params = buildBaseParams();
            const updateData: ApiUpdateContainer = {
                id: 'u_plain_session',
                seq: 10,
                createdAt: 1234,
                body: {
                    t: 'update-session',
                    id: 's1',
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 2,
                    pendingUserActionRequestCount: 1,
                    metadata: { version: 2, value: JSON.stringify({ path: '/work', host: 'devbox' }) },
                    agentState: { version: 3, value: JSON.stringify({ controlledByUser: true }) },
                },
            };

            await handleUpdateContainer({
                ...params,
                updateData,
            });

            expect(consoleError).not.toHaveBeenCalled();
            const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
            expect(applySessionsSpy).toHaveBeenCalledTimes(1);
            const updatedSession = applySessionsSpy.mock.calls[0]?.[0]?.[0] as Session;
            expect(updatedSession.metadata).toEqual({ path: '/work', host: 'devbox' });
            expect(updatedSession.metadataVersion).toBe(2);
            expect(updatedSession.agentState).toEqual({ controlledByUser: true });
            expect(updatedSession.agentStateVersion).toBe(3);
            expect(updatedSession.lastViewedSessionSeq).toBe(5);
            expect(updatedSession.pendingPermissionRequestCount).toBe(2);
            expect(updatedSession.pendingUserActionRequestCount).toBe(1);
        } finally {
            consoleError.mockRestore();
        }
    });

    it('projects retained hidden session updates without hydrating or publishing detailed state', async () => {
        const sessionId = 's_retained_hidden_projection';
        storage.getState().applySessions([buildSession(sessionId)]);
        storage.getState().replaceSessionListRenderables([{
            id: sessionId,
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            archivedAt: null,
            metadataVersion: 1,
            agentStateVersion: 1,
            metadata: { path: '/tmp', host: 'localhost' },
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        }]);
        const markSessionStateHydrationDeferred = vi.fn();
        const params = buildBaseParams({ markSessionStateHydrationDeferred });

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_retained_hidden_projection',
                seq: 10,
                createdAt: 1_234,
                body: {
                    t: 'update-session',
                    id: sessionId,
                    metadata: {
                        version: 2,
                        value: JSON.stringify({ path: '/work', host: 'devbox', name: 'Projected title' }),
                    },
                    agentState: {
                        version: 2,
                        value: JSON.stringify({ controlledByUser: false, requests: { stale: { id: 'stale' } } }),
                    },
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            },
        });

        expect(storage.getState().sessionListRenderables[sessionId]).toEqual(expect.objectContaining({
            metadataVersion: 2,
            metadata: expect.objectContaining({ name: 'Projected title' }),
            updatedAt: 1_234,
        }));
        expect(storage.getState().sessions[sessionId]).toEqual(expect.objectContaining({
            metadataVersion: 1,
            agentStateVersion: 1,
        }));
        expect(markSessionStateHydrationDeferred).toHaveBeenCalledWith(sessionId);
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('does not overwrite a newer title when a lower-version metadata payload arrives (hydrated path)', async () => {
        storage.getState().applySessions([{
            ...buildSession('s_meta_version_guard'),
            metadata: { path: '/tmp', host: 'localhost', name: 'Newer title' },
            metadataVersion: 5,
        }]);
        markSessionVisible('s_meta_version_guard');
        const params = buildBaseParams();

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_meta_version_stale',
                seq: 11,
                createdAt: 2_000,
                body: {
                    t: 'update-session',
                    id: 's_meta_version_guard',
                    latestReadyEventSeq: 7,
                    latestReadyEventAt: 1_990,
                    // Stale metadata: version 3 < stored version 5.
                    metadata: { version: 3, value: JSON.stringify({ path: '/old', host: 'oldbox', name: 'Stale title' }) },
                },
            },
        });

        const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
        expect(applySessionsSpy).toHaveBeenCalledTimes(1);
        const updatedSession = applySessionsSpy.mock.calls[0]?.[0]?.[0] as Session;
        // Stale metadata must NOT overwrite the newer title.
        expect(updatedSession.metadata).toEqual({ path: '/tmp', host: 'localhost', name: 'Newer title' });
        expect(updatedSession.metadataVersion).toBe(5);
        // Projection fields still apply.
        expect(updatedSession.latestReadyEventSeq).toBe(7);
        expect(updatedSession.latestReadyEventAt).toBe(1_990);
        expect(updatedSession.updatedAt).toBe(2_000);
    });

    it('applies metadata when the incoming version is higher and treats an equal version as a no-op (hydrated path)', async () => {
        storage.getState().applySessions([{
            ...buildSession('s_meta_version_apply'),
            metadata: { path: '/tmp', host: 'localhost', name: 'Original title' },
            metadataVersion: 2,
        }]);
        markSessionVisible('s_meta_version_apply');

        // Equal version is a no-op: metadata is not re-applied.
        const equalParams = buildBaseParams();
        await handleUpdateContainer({
            ...equalParams,
            updateData: {
                id: 'u_meta_version_equal',
                seq: 11,
                createdAt: 2_000,
                body: {
                    t: 'update-session',
                    id: 's_meta_version_apply',
                    metadata: { version: 2, value: JSON.stringify({ path: '/equal', host: 'equalbox', name: 'Equal title' }) },
                },
            },
        });
        socketApplyFrame.flushNow();
        const equalSpy = equalParams.applySessions as unknown as ReturnType<typeof vi.fn>;
        const equalSession = equalSpy.mock.calls[0]?.[0]?.[0] as Session;
        expect(equalSession.metadata).toEqual({ path: '/tmp', host: 'localhost', name: 'Original title' });
        expect(equalSession.metadataVersion).toBe(2);

        // Higher version applies.
        const higherParams = buildBaseParams();
        await handleUpdateContainer({
            ...higherParams,
            updateData: {
                id: 'u_meta_version_higher',
                seq: 12,
                createdAt: 2_100,
                body: {
                    t: 'update-session',
                    id: 's_meta_version_apply',
                    metadata: { version: 3, value: JSON.stringify({ path: '/new', host: 'newbox', name: 'Newer title' }) },
                },
            },
        });
        socketApplyFrame.flushNow();
        const higherSpy = higherParams.applySessions as unknown as ReturnType<typeof vi.fn>;
        const higherSession = higherSpy.mock.calls[0]?.[0]?.[0] as Session;
        expect(higherSession.metadata).toEqual({ path: '/new', host: 'newbox', name: 'Newer title' });
        expect(higherSession.metadataVersion).toBe(3);
    });

    it('still applies projection fields for an e2ee session when session encryption is missing instead of dropping the update', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            storage.getState().applySessions([{
                ...buildSession('s_e2ee_missing_key'),
                encryptionMode: 'e2ee',
                agentState: { controlledByUser: false, requests: {} },
                agentStateVersion: 1,
                metadata: { path: '/tmp', host: 'localhost', name: 'Existing title' },
                metadataVersion: 1,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: 100,
            }]);
            // No session encryption available for this e2ee session.
            const params = buildBaseParams({
                encryption: {
                    getSessionEncryption: () => null,
                    getMachineEncryption: () => null,
                    removeSessionEncryption: () => {},
                } as unknown as HandleUpdateContainerBaseParams['encryption'],
            });

            await handleUpdateContainer({
                ...params,
                updateData: {
                    id: 'u_e2ee_missing_key',
                    seq: 12,
                    createdAt: 2_500,
                    body: {
                        t: 'update-session',
                        id: 's_e2ee_missing_key',
                        pendingPermissionRequestCount: 3,
                        pendingUserActionRequestCount: 1,
                        latestReadyEventSeq: 42,
                        latestReadyEventAt: 2_400,
                        latestTurnId: 'turn-9',
                        latestTurnStatus: 'completed',
                        latestTurnStatusObservedAt: 2_450,
                        meaningfulActivityAt: 2_450,
                        // Encrypted payloads we cannot decrypt without the missing key.
                        metadata: { version: 2, value: 'encrypted-metadata' },
                        agentState: { version: 2, value: 'encrypted-agent-state' },
                    },
                },
            });

            // The update must NOT be dropped: projection fields still apply.
            const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
            expect(applySessionsSpy).toHaveBeenCalledTimes(1);
            const updatedSession = applySessionsSpy.mock.calls[0]?.[0]?.[0] as Session;
            expect(updatedSession).toEqual(expect.objectContaining({
                pendingPermissionRequestCount: 3,
                pendingUserActionRequestCount: 1,
                latestReadyEventSeq: 42,
                latestReadyEventAt: 2_400,
                latestTurnId: 'turn-9',
                latestTurnStatus: 'completed',
                latestTurnStatusObservedAt: 2_450,
                meaningfulActivityAt: 2_450,
                updatedAt: 2_500,
            }));
            // Encrypted state is left untouched (skip only the decrypt).
            expect(updatedSession.metadata).toEqual({ path: '/tmp', host: 'localhost', name: 'Existing title' });
            expect(updatedSession.metadataVersion).toBe(1);
            expect(updatedSession.agentState).toEqual({ controlledByUser: false, requests: {} });
            expect(updatedSession.agentStateVersion).toBe(1);
            expect(params.invalidateSessions).not.toHaveBeenCalled();
        } finally {
            consoleError.mockRestore();
        }
    });

    it('defers hidden encrypted metadata while applying only public session-list projections', async () => {
        storage.getState().applySessions([{
            ...buildSession('s1'),
            encryptionMode: 'e2ee',
            agentState: { controlledByUser: false, requests: {} },
            agentStateVersion: 1,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 100,
        }]);
        const decryptMetadata = vi.fn(async () => ({
            path: '/work',
            host: 'devbox',
            name: 'Renamed session',
        }));
        const decryptAgentState = vi.fn(async () => ({ controlledByUser: true, requests: {} }));
        const params = buildBaseParams({
            encryption: {
                getSessionEncryption: () => ({
                    decryptMetadata,
                    decryptAgentState,
                }),
                getMachineEncryption: () => null,
                removeSessionEncryption: () => {},
            } as unknown as HandleUpdateContainerBaseParams['encryption'],
        });
        const markSessionStateHydrationDeferred = vi.fn();

        await handleUpdateContainer({
            ...params,
            markSessionStateHydrationDeferred,
            updateData: {
                id: 'u_projection_hidden',
                seq: 11,
                createdAt: 2_000,
                body: {
                    t: 'update-session',
                    id: 's1',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestReadyEventSeq: 12,
                    latestReadyEventAt: 1_950,
                    latestTurnStatus: 'completed',
                    latestTurnStatusObservedAt: 1_950,
                    meaningfulActivityAt: 1_950,
                    metadata: { version: 2, value: 'encrypted-metadata' },
                    agentState: { version: 2, value: 'encrypted-agent-state' },
                },
            },
        });

        expect(decryptMetadata).not.toHaveBeenCalled();
        expect(decryptAgentState).not.toHaveBeenCalled();
        expect(markSessionStateHydrationDeferred).toHaveBeenCalledWith('s1');
        const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
        expect(applySessionsSpy).not.toHaveBeenCalled();
        expect(storage.getState().sessionListRenderables.s1).toEqual(expect.objectContaining({
            hasPendingPermissionRequests: false,
            hasPendingUserActionRequests: false,
            latestReadyEventSeq: 12,
            latestReadyEventAt: 1_950,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 1_950,
            meaningfulActivityAt: 1_950,
            metadata: expect.objectContaining({ path: '/tmp', host: 'localhost' }),
            metadataVersion: 1,
            agentStateVersion: 2,
        }));
        expect(storage.getState().sessions.s1).toEqual(expect.objectContaining({
            metadataVersion: 1,
            agentState: { controlledByUser: false, requests: {} },
            agentStateVersion: 1,
        }));
    });

    it('decrypts only the leading and latest trailing visible cache-only metadata projection in a burst', async () => {
        vi.useFakeTimers();
        const sessionId = 's_visible_cache_only_metadata_burst';
        markSessionVisible(sessionId);
        storage.getState().replaceSessionListRenderables([{
            id: sessionId,
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            archivedAt: null,
            metadata: { path: '/tmp', host: 'localhost' },
            metadataVersion: 1,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        }]);
        const decryptMetadata = vi.fn(async (version: number) => ({
            path: '/work',
            host: 'devbox',
            name: `Title ${version}`,
        }));
        const params = buildBaseParams({
            encryption: {
                getSessionEncryption: () => ({ decryptMetadata }),
                getMachineEncryption: () => null,
                removeSessionEncryption: () => {},
            } as unknown as HandleUpdateContainerBaseParams['encryption'],
        });

        for (const version of [2, 3, 4]) {
            await handleUpdateContainer({
                ...params,
                updateData: {
                    id: `u_visible_cache_only_metadata_burst_${version}`,
                    seq: 10 + version,
                    createdAt: 2_000 + version,
                    body: {
                        t: 'update-session',
                        id: sessionId,
                        metadata: { version, value: `encrypted-metadata-${version}` },
                    },
                },
            });
        }

        expect(decryptMetadata).toHaveBeenCalledTimes(1);
        expect(decryptMetadata).toHaveBeenLastCalledWith(2, 'encrypted-metadata-2');

        await vi.advanceTimersByTimeAsync(5_000);

        expect(decryptMetadata).toHaveBeenCalledTimes(2);
        expect(decryptMetadata).toHaveBeenLastCalledWith(4, 'encrypted-metadata-4');
        expect(storage.getState().sessionListRenderables[sessionId]).toEqual(expect.objectContaining({
            metadataVersion: 4,
            metadata: expect.objectContaining({ name: 'Title 4' }),
        }));
    });

    it('defers hidden encrypted agentState hydration when projected counts show no side-effect work', async () => {
        storage.getState().applySessions([{
            ...buildSession('s1'),
            encryptionMode: 'e2ee',
            agentState: { controlledByUser: false, requests: {} },
            agentStateVersion: 1,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 100,
        }]);
        const decryptAgentState = vi.fn(async () => ({ controlledByUser: false, requests: {} }));
        const onSessionVisible = vi.fn();
        const markSessionStateHydrationDeferred = vi.fn();
        const params = buildBaseParams({
            encryption: {
                getSessionEncryption: () => ({
                    decryptMetadata: vi.fn(async () => ({ path: '/work', host: 'devbox' })),
                    decryptAgentState,
                }),
                getMachineEncryption: () => null,
                removeSessionEncryption: () => {},
            } as unknown as HandleUpdateContainerBaseParams['encryption'],
            onSessionVisible,
            markSessionStateHydrationDeferred,
        });

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_hidden_agent_state_projection',
                seq: 12,
                createdAt: 2_100,
                body: {
                    t: 'update-session',
                    id: 's1',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: 'completed',
                    latestTurnStatusObservedAt: 2_050,
                    agentState: { version: 2, value: 'encrypted-agent-state' },
                },
            },
        });

        expect(decryptAgentState).not.toHaveBeenCalled();
        expect(onSessionVisible).not.toHaveBeenCalled();
        expect(markSessionStateHydrationDeferred).toHaveBeenCalledWith('s1');
        const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
        expect(applySessionsSpy).not.toHaveBeenCalled();
        expect(storage.getState().sessionListRenderables.s1).toEqual(expect.objectContaining({
            agentStateVersion: 2,
            hasPendingPermissionRequests: false,
            hasPendingUserActionRequests: false,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 2_050,
        }));
        expect(storage.getState().sessions.s1).toEqual(expect.objectContaining({
            agentState: { controlledByUser: false, requests: {} },
            agentStateVersion: 1,
        }));
    });

    it('hydrates visible scoped encrypted agentState using the source server when the local session cache has a stale alias', async () => {
        const sessionId = 's_source_scoped_state';
        const sourceServerId = 'srv_actual_state_scope';
        const staleLocalServerId = 'stack_route_alias_for_state_scope';
        markSessionVisible(sessionId, sourceServerId);
        storage.getState().applySessions([{
            ...buildSession(sessionId),
            serverId: staleLocalServerId,
            encryptionMode: 'e2ee',
            agentState: { controlledByUser: false, requests: {} },
            agentStateVersion: 1,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }]);
        const decryptedAgentState = { controlledByUser: false, requests: { live: { status: 'running' } } };
        const decryptAgentState = vi.fn(async () => decryptedAgentState);
        const markSessionStateHydrationDeferred = vi.fn();
        const params = buildBaseParams({
            encryption: {
                getSessionEncryption: () => ({
                    decryptMetadata: vi.fn(async () => ({ path: '/work', host: 'devbox' })),
                    decryptAgentState,
                }),
                getMachineEncryption: () => null,
                removeSessionEncryption: () => {},
            } as unknown as HandleUpdateContainerBaseParams['encryption'],
            markSessionStateHydrationDeferred,
        });

        await handleUpdateContainer({
            ...params,
            sourceServerId,
            updateData: {
                id: 'u_source_scoped_agent_state',
                seq: 13,
                createdAt: 2_200,
                body: {
                    t: 'update-session',
                    id: sessionId,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    agentState: { version: 2, value: 'encrypted-agent-state' },
                },
            },
        });

        expect(decryptAgentState).toHaveBeenCalledTimes(1);
        expect(markSessionStateHydrationDeferred).not.toHaveBeenCalled();
        const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
        expect(applySessionsSpy).toHaveBeenCalledTimes(1);
        const updatedSession = applySessionsSpy.mock.calls[0]?.[0]?.[0] as Session;
        expect(updatedSession).toEqual(expect.objectContaining({
            agentState: decryptedAgentState,
            agentStateVersion: 2,
        }));
    });

    it('hydrates hidden encrypted agentState when the session is still controlled by the user', async () => {
        storage.getState().applySessions([{
            ...buildSession('s1'),
            encryptionMode: 'e2ee',
            agentState: { controlledByUser: true, requests: {} },
            metadata: { path: '/cached', host: 'cached-host' },
            metadataVersion: 1,
            agentStateVersion: 1,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }]);
        const decryptedAgentState = { controlledByUser: true, requests: { live: { status: 'pending' } } };
        const decryptAgentState = vi.fn(async () => decryptedAgentState);
        const decryptMetadata = vi.fn(async () => ({ path: '/work', host: 'devbox' }));
        const markSessionStateHydrationDeferred = vi.fn();
        const params = buildBaseParams({
            encryption: {
                getSessionEncryption: () => ({
                    decryptMetadata,
                    decryptAgentState,
                }),
                getMachineEncryption: () => null,
                removeSessionEncryption: () => {},
            } as unknown as HandleUpdateContainerBaseParams['encryption'],
            markSessionStateHydrationDeferred,
        });

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_hidden_agent_state_controlled',
                seq: 13,
                createdAt: 2_200,
                body: {
                    t: 'update-session',
                    id: 's1',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    metadata: { version: 2, value: 'encrypted-metadata' },
                    agentState: { version: 2, value: 'encrypted-agent-state' },
                },
            },
        });

        expect(decryptAgentState).toHaveBeenCalledTimes(1);
        expect(decryptMetadata).toHaveBeenCalledTimes(1);
        expect(markSessionStateHydrationDeferred).not.toHaveBeenCalled();
        const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
        expect(applySessionsSpy).toHaveBeenCalledTimes(1);
        const updatedSession = applySessionsSpy.mock.calls[0]?.[0]?.[0] as Session;
        expect(updatedSession).toEqual(expect.objectContaining({
            agentState: decryptedAgentState,
            agentStateVersion: 2,
            metadata: { path: '/work', host: 'devbox' },
            metadataVersion: 2,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
    });

    it('hydrates hidden encrypted agentState when projected pending work increases', async () => {
        storage.getState().applySessions([{
            ...buildSession('s1'),
            encryptionMode: 'e2ee',
            agentState: { controlledByUser: false, requests: {} },
            agentStateVersion: 1,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }]);
        const decryptedAgentState = { controlledByUser: false, requests: { permission: { status: 'pending' } } };
        const decryptAgentState = vi.fn(async () => decryptedAgentState);
        const params = buildBaseParams({
            encryption: {
                getSessionEncryption: () => ({
                    decryptMetadata: vi.fn(async () => ({ path: '/work', host: 'devbox' })),
                    decryptAgentState,
                }),
                getMachineEncryption: () => null,
                removeSessionEncryption: () => {},
            } as unknown as HandleUpdateContainerBaseParams['encryption'],
        });

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_hidden_agent_state_pending_increase',
                seq: 14,
                createdAt: 2_300,
                body: {
                    t: 'update-session',
                    id: 's1',
                    pendingPermissionRequestCount: 1,
                    pendingUserActionRequestCount: 0,
                    agentState: { version: 2, value: 'encrypted-agent-state' },
                },
            },
        });

        expect(decryptAgentState).toHaveBeenCalledTimes(1);
        const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
        expect(applySessionsSpy).toHaveBeenCalledTimes(1);
        const updatedSession = applySessionsSpy.mock.calls[0]?.[0]?.[0] as Session;
        expect(updatedSession).toEqual(expect.objectContaining({
            agentState: decryptedAgentState,
            agentStateVersion: 2,
            pendingPermissionRequestCount: 1,
            pendingUserActionRequestCount: 0,
        }));
    });

    it('reports explicit socket Ready projections and flags only an unread advance', async () => {
        vi.useFakeTimers();
        storage.getState().applySessions([{
            ...buildSession('s1'),
            lastViewedSessionSeq: 2,
            latestReadyEventSeq: 3,
        }]);
        markSessionVisible('s1');
        const onReadyProjection = vi.fn();
        const applySessions = vi.fn<HandleUpdateContainerBaseParams['applySessions']>((sessions) => {
            storage.getState().applySessions(sessions.map((session) => ({
                ...session,
                presence: session.presence ?? 'online',
            })) as Session[]);
        });
        const params = buildBaseParams({
            onReadyProjection,
            applySessions,
        });

        const updateData: ApiUpdateContainer = {
            id: 'u_ready_projection',
            seq: 12,
            createdAt: 2_000,
            body: {
                t: 'update-session',
                id: 's1',
                latestReadyEventSeq: 4,
                latestReadyEventAt: 1_900,
            },
        };

        await handleUpdateContainer({ ...params, updateData });
        await handleUpdateContainer({ ...params, updateData: { ...updateData, id: 'u_ready_projection_replay', seq: 13 } });
        await vi.runAllTimersAsync();

        expect(onReadyProjection.mock.calls).toEqual([
            ['s1', { seq: 4, advancesUnreadProjection: true }],
            ['s1', { seq: 4, advancesUnreadProjection: false }],
        ]);
    });

    it('applies the first durable session update immediately and coalesces trailing updates without dropping queued fields', async () => {
        vi.useFakeTimers();
        storage.getState().applySessions([buildSession('s1')]);
        markSessionVisible('s1');
        const appliedBatches: Session[][] = [];
        const applySessions = vi.fn<HandleUpdateContainerBaseParams['applySessions']>((sessions) => {
            const nextSessions = sessions.map((session) => ({
                ...session,
                presence: session.presence ?? 'online',
            })) as Session[];
            appliedBatches.push(nextSessions);
            storage.getState().applySessions(nextSessions);
        });
        const params = buildBaseParams({ applySessions });

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_plain_session_coalesce_1',
                seq: 10,
                createdAt: 100,
                body: {
                    t: 'update-session',
                    id: 's1',
                    metadata: { version: 2, value: JSON.stringify({ path: '/work', host: 'devbox' }) },
                },
            },
        });
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_plain_session_coalesce_2',
                seq: 11,
                createdAt: 101,
                body: {
                    t: 'update-session',
                    id: 's1',
                    pendingPermissionRequestCount: 7,
                },
            },
        });
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_plain_session_coalesce_3',
                seq: 12,
                createdAt: 102,
                body: {
                    t: 'update-session',
                    id: 's1',
                    agentState: { version: 3, value: JSON.stringify({ controlledByUser: true }) },
                },
            },
        });

        expect(applySessions).toHaveBeenCalledTimes(1);
        expect(appliedBatches[0]?.[0]).toEqual(expect.objectContaining({
            metadata: { path: '/work', host: 'devbox' },
            metadataVersion: 2,
        }));

        await vi.runAllTimersAsync();

        expect(applySessions).toHaveBeenCalledTimes(2);
        expect(appliedBatches[1]?.[0]).toEqual(expect.objectContaining({
            metadata: { path: '/work', host: 'devbox' },
            metadataVersion: 2,
            pendingPermissionRequestCount: 7,
            agentState: { controlledByUser: true },
            agentStateVersion: 3,
        }));
    });

    it('does not let a queued stale turn projection clear newer working state', async () => {
        vi.useFakeTimers();
        const sessionId = 's_runtime_ordering';
        storage.getState().applySessions([{
            ...buildSession(sessionId),
            seq: 7,
            updatedAt: 1_000,
            thinking: false,
            thinkingAt: 1_000,
            latestTurnId: 'turn-1',
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 1_000,
        }]);
        const applySessions = vi.fn<HandleUpdateContainerBaseParams['applySessions']>((sessions) => {
            storage.getState().applySessions(sessions.map((session) => ({
                ...session,
                presence: session.presence ?? 'online',
            })) as Session[]);
        });
        const params = buildBaseParams({ applySessions });

        // Starts the coalescing leading window and applies immediately.
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_runtime_ordering_initial_terminal',
                seq: 10,
                createdAt: 1_001,
                body: {
                    t: 'update-session',
                    id: sessionId,
                    latestTurnId: 'turn-1',
                    latestTurnStatus: 'completed',
                    latestTurnStatusObservedAt: 1_001,
                    thinking: false,
                    thinkingAt: 1_001,
                },
            },
        });

        storage.getState().applySessions([{
            ...storage.getState().sessions[sessionId]!,
            seq: 8,
            updatedAt: 1_010,
            latestTurnId: 'turn-2',
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 1_010,
            thinking: true,
            thinkingAt: 1_010,
        }]);

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_runtime_ordering_stale_terminal',
                seq: 11,
                createdAt: 1_005,
                body: {
                    t: 'update-session',
                    id: sessionId,
                    latestTurnId: 'turn-1',
                    latestTurnStatus: 'completed',
                    latestTurnStatusObservedAt: 1_001,
                    thinking: false,
                    thinkingAt: 1_001,
                },
            },
        });

        expect(storage.getState().sessions[sessionId]).toEqual(expect.objectContaining({
            seq: 8,
            updatedAt: 1_010,
            latestTurnId: 'turn-2',
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 1_010,
            thinking: true,
            thinkingAt: 1_010,
        }));

        await vi.runAllTimersAsync();

        expect(storage.getState().sessions[sessionId]).toEqual(expect.objectContaining({
            seq: 8,
            updatedAt: 1_010,
            latestTurnId: 'turn-2',
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 1_010,
            thinking: true,
            thinkingAt: 1_010,
        }));
        expect(storage.getState().sessionListRenderables[sessionId]).toEqual(expect.objectContaining({
            seq: 8,
            updatedAt: 1_010,
            latestTurnId: 'turn-2',
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 1_010,
            thinking: true,
            thinkingAt: 1_010,
        }));
    });

    it.each(['explicit', 'delete-session', 'session-share-revoked', 'remote-same-id'] as const)('drops queued durable session updates only for the retired server: %s', async (retirement) => {
        vi.useFakeTimers();
        storage.getState().applySessions([buildSession('s1')]);
        markSessionVisible('s1');
        const applySessions = vi.fn<HandleUpdateContainerBaseParams['applySessions']>((sessions) => {
            storage.getState().applySessions(sessions.map((session) => ({
                ...session,
                presence: session.presence ?? 'online',
            })) as Session[]);
        });
        const params = buildBaseParams({ applySessions });

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_plain_session_delete_1',
                seq: 10,
                createdAt: 100,
                body: {
                    t: 'update-session',
                    id: 's1',
                    metadata: { version: 2, value: JSON.stringify({ path: '/work', host: 'devbox' }) },
                },
            },
        });
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_plain_session_delete_2',
                seq: 11,
                createdAt: 101,
                body: {
                    t: 'update-session',
                    id: 's1',
                    pendingPermissionRequestCount: 7,
                },
            },
        });
        if (retirement === 'explicit' || retirement === 'remote-same-id') {
            const { sync } = await import('@/sync/sync');
            const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
            const remote = upsertServerProfile({ serverUrl: 'https://queued-retirement-remote.example', name: 'Queued retirement remote' });
            sync.retireLocalSession('s1', retirement === 'remote-same-id' ? remote.id : undefined);
        } else {
            await handleUpdateContainer({
                ...params,
                updateData: {
                    id: 'u_plain_session_delete_3', seq: 12, createdAt: 102,
                    body: retirement === 'delete-session'
                        ? { t: retirement, sid: 's1' }
                        : { t: retirement, sessionId: 's1', shareId: 'retirement-share' },
                },
            });
        }

        await vi.runAllTimersAsync();

        if (retirement === 'remote-same-id') {
            expect(storage.getState().sessions.s1).toEqual(expect.objectContaining({ pendingPermissionRequestCount: 7 }));
        } else {
            expect(storage.getState().sessions.s1).toBeUndefined();
        }
    });

    it('invalidates sessions when an unpatchable agentState update-session targets a cache-only row', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_only',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);

        const params = buildBaseParams();
        const updateData: ApiUpdateContainer = {
            id: 'u_plain_session_cache_only',
            seq: 11,
            createdAt: 1235,
            body: {
                t: 'update-session',
                id: 's_cached_only',
                agentState: { version: 2, value: JSON.stringify({ controlledByUser: true }) },
            },
        };

        await handleUpdateContainer({
            ...params,
            updateData,
        });

        expect(params.invalidateSessions).toHaveBeenCalledTimes(1);
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('records the socket invalidation reason when an update-session payload cannot patch a local row', async () => {
        syncPerformanceTelemetry.configure({
            enabled: true,
            slowThresholdMs: 1_000_000,
            flushIntervalMs: 60_000,
        });
        syncPerformanceTelemetry.reset();
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_only',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);

        const params = buildBaseParams();
        const updateData: ApiUpdateContainer = {
            id: 'u_plain_session_cache_only_telemetry',
            seq: 11,
            createdAt: 1235,
            body: {
                t: 'update-session',
                id: 's_cached_only',
                agentState: { version: 2, value: JSON.stringify({ controlledByUser: true }) },
            },
        };

        await handleUpdateContainer({
            ...params,
            updateData,
        });

        const event = syncPerformanceTelemetry
            .snapshot()
            .events.find((entry) => entry.name === 'sync.sessions.invalidate.requested');
        expect(event?.fields).toEqual(expect.objectContaining({
            reason_socketUpdateSessionMissingUnpatchable: 1,
            hasCachedRenderable: 1,
        }));
    });

    it('updates cache-only renderables for pending-changed without forcing a sessions refresh', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_pending',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                pendingCount: 0,
                pendingBlockedCount: 1,
                pendingVersion: 1,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);

        const params = buildBaseParams();
        const updateData: ApiUpdateContainer = {
            id: 'u_plain_pending_cache_only',
            seq: 12,
            createdAt: 1236,
            body: {
                t: 'pending-changed',
                sid: 's_cached_pending',
                pendingCount: 4,
                pendingVersion: 8,
                meaningfulActivityAt: 2_345,
            },
        };

        await handleUpdateContainer({
            ...params,
            updateData,
        });

        expect(storage.getState().sessionListRenderables['s_cached_pending']).toEqual(
            expect.objectContaining({
                pendingCount: 4,
                pendingBlockedCount: 1,
                pendingVersion: 8,
                meaningfulActivityAt: 2_345,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('clears cache-only blocked pending state when pending-changed sends explicit zero', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_pending_clear',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                pendingCount: 2,
                pendingBlockedCount: 1,
                pendingVersion: 1,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_plain_pending_cache_only_clear',
                seq: 12,
                createdAt: 1236,
                body: {
                    t: 'pending-changed',
                    sid: 's_cached_pending_clear',
                    pendingCount: 1,
                    pendingBlockedCount: 0,
                    pendingVersion: 8,
                },
            } as ApiUpdateContainer,
        });

        expect(storage.getState().sessionListRenderables.s_cached_pending_clear).toEqual(
            expect.objectContaining({
                pendingCount: 1,
                pendingBlockedCount: 0,
                pendingVersion: 8,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('target-hydrates visible cache-only pending-changed rows after patching the renderable', async () => {
        const sessionId = 's_visible_cached_pending';
        storage.getState().replaceSessionListRenderables([
            {
                id: sessionId,
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                pendingCount: 0,
                pendingVersion: 1,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);
        markSessionVisible(sessionId, 'server-visible');

        const hydrateSessionById = vi.fn();
        const params = buildBaseParams({ hydrateSessionById });
        await handleUpdateContainer({
            ...params,
            sourceServerId: 'server-visible',
            updateData: {
                id: 'u_visible_pending_cache_only',
                seq: 12,
                createdAt: 1236,
                body: {
                    t: 'pending-changed',
                    sid: sessionId,
                    pendingCount: 4,
                    pendingVersion: 8,
                    meaningfulActivityAt: 2_345,
                },
            },
        });

        expect(storage.getState().sessionListRenderables[sessionId]).toEqual(
            expect.objectContaining({
                pendingCount: 4,
                pendingVersion: 8,
                meaningfulActivityAt: 2_345,
            }),
        );
        expect(hydrateSessionById).toHaveBeenCalledWith(sessionId, 'socket-update-missing-session');
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('updates hydrated sessions for pending-changed meaningful activity without forcing a sessions refresh', async () => {
        storage.getState().applySessions([{ ...buildSession('s_hydrated_pending'), pendingBlockedCount: 1 }]);
        const params = buildBaseParams();

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_hydrated_pending_activity',
                seq: 13,
                createdAt: 1237,
                body: {
                    t: 'pending-changed',
                    sid: 's_hydrated_pending',
                    pendingCount: 2,
                    pendingVersion: 5,
                    meaningfulActivityAt: 3_456,
                },
            } as ApiUpdateContainer,
        });

        const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
        expect(applySessionsSpy).toHaveBeenCalledTimes(1);
        expect(applySessionsSpy.mock.calls[0]?.[0]?.[0]).toEqual(expect.objectContaining({
            id: 's_hydrated_pending',
            pendingCount: 2,
            pendingBlockedCount: 1,
            pendingVersion: 5,
            meaningfulActivityAt: 3_456,
        }));
        expect(params.invalidateSessions).not.toHaveBeenCalled();
    });

    it('clears hydrated blocked pending state when pending-changed sends explicit zero', async () => {
        storage.getState().applySessions([{ ...buildSession('s_hydrated_pending_clear'), pendingBlockedCount: 1 }]);
        const params = buildBaseParams();

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_hydrated_pending_clear',
                seq: 13,
                createdAt: 1237,
                body: {
                    t: 'pending-changed',
                    sid: 's_hydrated_pending_clear',
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    pendingVersion: 5,
                },
            } as ApiUpdateContainer,
        });

        const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
        expect(applySessionsSpy).toHaveBeenCalledTimes(1);
        expect(applySessionsSpy.mock.calls[0]?.[0]?.[0]).toEqual(expect.objectContaining({
            id: 's_hydrated_pending_clear',
            pendingCount: 0,
            pendingBlockedCount: 0,
            pendingVersion: 5,
        }));
        expect(params.invalidateSessions).not.toHaveBeenCalled();
    });

    it('prunes cached server-owned pending rows when pending-changed sends zero queued rows', async () => {
        const sessionId = 's_hydrated_pending_detail_clear';
        storage.getState().applySessions([{ ...buildSession(sessionId), pendingCount: 1, pendingVersion: 1 }]);
        storage.getState().applyPendingMessages(sessionId, [
            {
                id: 'server-pending-1',
                localId: 'server-pending-1',
                createdAt: 1,
                updatedAt: 1,
                source: 'server_pending',
                text: 'sent to provider',
                rawRecord: {},
            },
            {
                id: 'local-outbound-1',
                localId: 'local-outbound-1',
                createdAt: 2,
                updatedAt: 2,
                source: 'local_outbound',
                deliveryStatus: 'queued',
                text: 'saving locally',
                rawRecord: {},
            },
            {
                id: 'local-accepted-1',
                localId: 'local-accepted-1',
                createdAt: 3,
                updatedAt: 3,
                source: 'local_outbound',
                deliveryStatus: 'accepted',
                pendingDeliveryStatus: 'server_delivering',
                text: 'already handed to the server',
                rawRecord: {},
            },
            {
                id: 'local-external-1',
                localId: 'local-external-1',
                createdAt: 4,
                updatedAt: 4,
                source: 'local_outbound',
                deliveryStatus: 'accepted',
                pendingDeliveryStatus: 'external_handoff',
                text: 'external custody remains visible',
                rawRecord: {},
            },
            {
                id: 'local-blocked-1',
                localId: 'local-blocked-1',
                createdAt: 5,
                updatedAt: 5,
                source: 'local_outbound',
                deliveryStatus: 'accepted',
                pendingDeliveryStatus: 'blocked',
                text: 'blocked custody remains visible',
                rawRecord: {},
            },
            {
                id: 'local-cancel-1',
                localId: 'local-cancel-1',
                createdAt: 6,
                updatedAt: 6,
                source: 'local_outbound',
                deliveryStatus: 'accepted',
                pendingDeliveryStatus: 'server_delivering',
                pendingOutboxOperation: 'cancel',
                text: 'cancel custody remains visible',
                rawRecord: {},
            },
        ]);
        const params = buildBaseParams();

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_hydrated_pending_detail_clear',
                seq: 13,
                createdAt: 1237,
                body: {
                    t: 'pending-changed',
                    sid: sessionId,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    pendingVersion: 5,
                },
            } as ApiUpdateContainer,
        });

        expect(storage.getState().sessionPending[sessionId]?.messages.map((message) => message.id)).toEqual([
            'local-outbound-1',
            'local-external-1',
            'local-blocked-1',
            'local-cancel-1',
        ]);
    });

    it('uses targeted session hydration for unpatchable cache-only update-session payloads when available', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_targeted',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);

        const hydrateSessionById = vi.fn();
        const params = buildBaseParams({ hydrateSessionById });

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_plain_session_cache_only_targeted',
                seq: 11,
                createdAt: 1235,
                body: {
                    t: 'update-session',
                    id: 's_cached_targeted',
                    agentState: { version: 2, value: JSON.stringify({ controlledByUser: true }) },
                },
            },
        });

        expect(hydrateSessionById).toHaveBeenCalledWith('s_cached_targeted', 'socket-update-unpatchable');
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('applies recipient share permission updates to existing sessions without list invalidation', async () => {
        storage.getState().applySessions([{
            ...buildSession('s_share_existing'),
            accessLevel: 'edit',
            canApprovePermissions: false,
        }]);
        const params = buildBaseParams();

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_share_existing',
                seq: 14,
                createdAt: 1238,
                body: {
                    t: 'session-share-updated',
                    sessionId: 's_share_existing',
                    shareId: 'share_1',
                    accessLevel: 'admin',
                    canApprovePermissions: true,
                    updatedAt: 1238,
                },
            } as ApiUpdateContainer,
        });
        socketApplyFrame.flushNow();

        const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
        expect(applySessionsSpy).toHaveBeenCalledTimes(1);
        expect(applySessionsSpy.mock.calls[0]?.[0]?.[0]).toEqual(expect.objectContaining({
            id: 's_share_existing',
            accessLevel: 'admin',
            canApprovePermissions: true,
        }));
        expect(params.invalidateSessions).not.toHaveBeenCalled();
    });

    it('target-hydrates old share updates that cannot prove canApprovePermissions', async () => {
        storage.getState().applySessions([{
            ...buildSession('s_share_legacy_payload'),
            accessLevel: 'edit',
            canApprovePermissions: false,
        }]);
        const hydrateSessionById = vi.fn();
        const params = buildBaseParams({ hydrateSessionById });

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_share_legacy_payload',
                seq: 16,
                createdAt: 1240,
                body: {
                    t: 'session-share-updated',
                    sessionId: 's_share_legacy_payload',
                    shareId: 'share_legacy',
                    accessLevel: 'admin',
                    updatedAt: 1240,
                },
            } as ApiUpdateContainer,
        });
        socketApplyFrame.flushNow();

        const applySessionsSpy = params.applySessions as unknown as ReturnType<typeof vi.fn>;
        expect(applySessionsSpy).toHaveBeenCalledTimes(1);
        expect(applySessionsSpy.mock.calls[0]?.[0]?.[0]).toEqual(expect.objectContaining({
            id: 's_share_legacy_payload',
            accessLevel: 'admin',
            canApprovePermissions: false,
        }));
        expect(hydrateSessionById).toHaveBeenCalledWith('s_share_legacy_payload', 'share-visibility-change');
        expect(params.invalidateSessions).not.toHaveBeenCalled();
    });

    it('uses targeted session hydration for newly shared sessions instead of invalidating the full list', async () => {
        const hydrateSessionById = vi.fn();
        const params = buildBaseParams({ hydrateSessionById });

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_share_new',
                seq: 15,
                createdAt: 1239,
                body: {
                    t: 'session-shared',
                    sessionId: 's_share_new',
                    shareId: 'share_2',
                    sharedBy: { id: 'u1', firstName: null, lastName: null, username: 'owner', avatar: null },
                    accessLevel: 'edit',
                    canApprovePermissions: true,
                    createdAt: 1239,
                },
            } as ApiUpdateContainer,
        });

        expect(hydrateSessionById).toHaveBeenCalledWith('s_share_new', 'share-visibility-change');
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('updates cache-only renderables for archive-only update-session payloads without forcing a sessions refresh', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_archived',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                lastViewedSessionSeq: 2,
                hasUnreadMessages: false,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const params = buildBaseParams();
        const updateData: ApiUpdateContainer = {
            id: 'u_plain_archive_cache_only',
            seq: 13,
            createdAt: 1237,
            body: {
                t: 'update-session',
                id: 's_cached_archived',
                archivedAt: 44,
            },
        };

        await handleUpdateContainer({
            ...params,
            updateData,
        });

        expect(storage.getState().sessionListRenderables['s_cached_archived']).toEqual(
            expect.objectContaining({
                archivedAt: 44,
                updatedAt: 1237,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('updates cache-only renderables for safe projection update-session payloads without forcing hydration', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_projection',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_projection_cache_only',
                seq: 13,
                createdAt: 1237,
                body: {
                    t: 'update-session',
                    id: 's_cached_projection',
                    pendingPermissionRequestCount: 2,
                    pendingUserActionRequestCount: 1,
                    pendingRequestObservedAt: 1200,
                    latestReadyEventSeq: 9,
                    latestReadyEventAt: 1210,
                    latestTurnId: 'turn-2',
                    latestTurnStatus: 'completed',
                    latestTurnStatusObservedAt: 1210,
                    meaningfulActivityAt: 1210,
                    archivedAt: null,
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_projection']).toEqual(
            expect.objectContaining({
                hasPendingPermissionRequests: true,
                hasPendingUserActionRequests: true,
                pendingRequestObservedAt: 1200,
                latestReadyEventSeq: 9,
                latestReadyEventAt: 1210,
                hasUnreadMessages: true,
                latestTurnId: 'turn-2',
                latestTurnStatus: 'completed',
                latestTurnStatusObservedAt: 1210,
                meaningfulActivityAt: 1210,
                updatedAt: 1237,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('preserves newer lifecycle facts across out-of-order queued cache-only updates', async () => {
        vi.useFakeTimers();
        const sessionId = 's_cached_out_of_order_projection';
        storage.getState().replaceSessionListRenderables([{
            ...buildSession(sessionId),
            lastViewedSessionSeq: 100,
        }]);
        const params = buildBaseParams();

        for (const timestamp of [3, 2]) {
            await handleUpdateContainer({
                ...params,
                updateData: {
                    id: `u_cached_projection_${timestamp}`,
                    seq: timestamp,
                    createdAt: timestamp,
                    body: {
                        t: 'update-session',
                        id: sessionId,
                        latestReadyEventSeq: timestamp,
                        latestReadyEventAt: timestamp,
                    },
                },
            });
        }
        expect(storage.getState().sessionListRenderables[sessionId].updatedAt).toBe(1);

        await vi.runAllTimersAsync();

        expect(storage.getState().sessionListRenderables[sessionId]).toEqual(expect.objectContaining({
            updatedAt: 3,
            latestReadyEventSeq: 3,
            latestReadyEventAt: 3,
        }));
    });

    it.each([
        { kind: 'runtime-activity', createdAt: 300 },
        { kind: 'turn', createdAt: 300 },
        { kind: 'ready', createdAt: 300 },
        { kind: 'runtime-activity', createdAt: 400 },
    ] as const)('accepts independently newer $kind facts behind an unrelated row timestamp ($createdAt)', async ({ kind, createdAt }) => {
        vi.useFakeTimers();
        const sessionId = 's_independent_projection_ordering';
        storage.getState().replaceSessionListRenderables([{
            ...buildSession(sessionId), updatedAt: 400, activeAt: 10_000,
            latestTurnId: 'turn-1', latestTurnStatus: kind === 'turn' ? 'in_progress' : 'completed',
            latestTurnStatusObservedAt: 100,
            runtimeActivityState: kind === 'runtime-activity' ? 'active' : 'idle',
            runtimeActivityActiveCount: kind === 'runtime-activity' ? 1 : 0,
            runtimeActivityObservedAt: 100, runtimeActivityRevision: 1,
            latestReadyEventSeq: 1, latestReadyEventAt: 100,
            archivedAt: null, lastViewedSessionSeq: 1, hasUnreadMessages: false,
        }]);
        const params = buildBaseParams();
        if (createdAt === 400) {
            await handleUpdateContainer({ ...params, updateData: { id: 'newer-envelope', seq: 6, createdAt,
                body: { t: 'update-session', id: sessionId, archivedAt: null } } });
            await vi.advanceTimersByTimeAsync(100);
        }
        const lifecycle = kind === 'runtime-activity'
            ? { runtimeActivityState: 'idle' as const, runtimeActivityActiveCount: 0,
                runtimeActivityObservedAt: 300, runtimeActivityRevision: 2 }
            : kind === 'turn'
                ? { latestTurnStatus: 'completed' as const, latestTurnStatusObservedAt: 300 }
                : { latestReadyEventSeq: 2, latestReadyEventAt: 300 };
        await handleUpdateContainer({
            ...params,
            updateData: { id: 'independently-newer', seq: 4, createdAt,
                body: { t: 'update-session', id: sessionId, archivedAt: 250, ...lifecycle } },
        });
        await vi.advanceTimersByTimeAsync(100);

        expect(storage.getState().sessionListRenderables[sessionId]).toMatchObject({
            ...lifecycle, updatedAt: 400, archivedAt: null,
        });
        if (kind === 'ready') expect(storage.getState().sessionListRenderables[sessionId].hasUnreadMessages).toBe(true);
        else expect(deriveSessionRuntimePresentationState(storage.getState().sessionListRenderables[sessionId], 10_000).working).toBe(false);
        expect(params.invalidateSessions).not.toHaveBeenCalled();

        const settledRow = storage.getState().sessionListRenderables[sessionId];
        let rowNotifications = 0;
        const unsubscribe = storage.subscribe((state, previous) => {
            if (state.sessionListRenderables[sessionId] !== previous.sessionListRenderables[sessionId]) rowNotifications++;
        });
        try {
            await handleUpdateContainer({ ...params, updateData: { id: 'duplicate-lifecycle', seq: 4, createdAt,
                body: { t: 'update-session', id: sessionId, archivedAt: 250, ...lifecycle } } });
            await vi.advanceTimersByTimeAsync(100);
            expect(storage.getState().sessionListRenderables[sessionId]).toBe(settledRow);
            expect(rowNotifications).toBe(0);
        } finally {
            unsubscribe();
        }

        // A later envelope cannot roll back independently ordered facts either.
        await handleUpdateContainer({
            ...params,
            updateData: { id: 'older-lifecycle-newer-envelope', seq: 7, createdAt: 500,
                body: { t: 'update-session', id: sessionId,
                    runtimeActivityState: 'active', runtimeActivityActiveCount: 1,
                    runtimeActivityObservedAt: 50, runtimeActivityRevision: 0,
                    latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 50,
                    latestReadyEventSeq: 0, latestReadyEventAt: 50 } },
        });
        await vi.advanceTimersByTimeAsync(100);
        expect(storage.getState().sessionListRenderables[sessionId]).toMatchObject({ ...lifecycle, updatedAt: 500 });
    });

    it('updates cache-only renderables for runtime activity projection payloads without forcing hydration', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_runtime_activity_projection',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
                latestTurnStatus: 'completed',
                runtimeActivityState: 'idle',
                runtimeActivityActiveCount: 0,
                runtimeActivityObservedAt: null,
                runtimeActivityRevision: 1,
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_runtime_activity_projection_cache_only',
                seq: 13,
                createdAt: 1237,
                body: {
                    t: 'update-session',
                    id: 's_cached_runtime_activity_projection',
                    runtimeActivityState: 'active',
                    runtimeActivityActiveCount: 1,
                    runtimeActivityObservedAt: 1200,
                    runtimeActivityRevision: 2,
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_runtime_activity_projection']).toEqual(
            expect.objectContaining({
                runtimeActivityActiveCount: 1,
                runtimeActivityState: 'active',
                runtimeActivityObservedAt: 1200,
                runtimeActivityRevision: 2,
                updatedAt: 1237,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('target-hydrates visible cache-only update-session projections after patching the renderable', async () => {
        vi.useFakeTimers();
        const sessionId = 's_visible_cache_projection';
        storage.getState().replaceSessionListRenderables([
            {
                id: sessionId,
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);
        markSessionVisible(sessionId, 'server-visible');

        const hydrateSessionById = vi.fn();
        const params = buildBaseParams({ hydrateSessionById });
        await handleUpdateContainer({
            ...params,
            sourceServerId: 'server-visible',
            updateData: {
                id: 'u_visible_projection_cache_only',
                seq: 13,
                createdAt: 1237,
                body: {
                    t: 'update-session',
                    id: sessionId,
                    latestTurnId: 'turn-2',
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 1210,
                    meaningfulActivityAt: 1210,
                },
            },
        });
        await vi.runAllTimersAsync();

        expect(storage.getState().sessionListRenderables[sessionId]).toEqual(
            expect.objectContaining({
                latestTurnId: 'turn-2',
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: 1210,
                meaningfulActivityAt: 1210,
                updatedAt: 1237,
            }),
        );
        expect(hydrateSessionById).toHaveBeenCalledWith(sessionId, 'socket-update-missing-session');
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it.each(['terminal', 'earlier-turn-anchors'] as const)('target-hydrates live full-content session turn projections after %s updates', async kind => {
        const sessionId = 's_live_turn_projection';
        const sourceServerId = 'server-live-turns';
        markSessionVisible(sessionId, sourceServerId);
        storage.getState().applySessions([{
            ...buildSession(sessionId),
            active: false,
            latestTurnId: 'turn-1',
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 1_100,
        }]);

        const hydrateSessionById = vi.fn();
        const params = buildBaseParams({ hydrateSessionById });
        await handleUpdateContainer({
            ...params,
            sourceServerId,
            updateData: {
                id: 'u_live_turn_projection',
                seq: 14,
                createdAt: 1_237,
                body: {
                    t: 'update-session',
                    id: sessionId,
                    latestTurnId: kind === 'terminal' ? 'turn-1' : 'turn-2',
                    latestTurnStatus: kind === 'terminal' ? 'completed' : 'in_progress',
                    latestTurnStatusObservedAt: 1_235,
                    ...(kind === 'earlier-turn-anchors' ? { rollbackEligibleTurnStarts: [17] } : {}),
                },
            },
        });

        expect(hydrateSessionById).toHaveBeenCalledWith(sessionId, 'socket-update-turn-projection');
        expect(params.invalidateSessions).not.toHaveBeenCalled();
    });

    it('updates cache-only renderables for active-only update-session payloads without forcing hydration', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_active_projection',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: true,
                thinkingAt: 1,
                presence: 1,
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_active_projection_cache_only',
                seq: 14,
                createdAt: 1238,
                body: {
                    t: 'update-session',
                    id: 's_cached_active_projection',
                    active: false,
                    activeAt: 1230,
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_active_projection']).toEqual(
            expect.objectContaining({
                active: false,
                activeAt: 1230,
                thinking: false,
                thinkingAt: 1230,
                updatedAt: 1238,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('brings a cache-only renderable online when update-session reports it active again', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_reactivated',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_reactivated_active',
                seq: 14,
                createdAt: 1238,
                body: { t: 'update-session', id: 's_cached_reactivated', active: true, activeAt: 1230 },
            },
        });
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_reactivated_pending',
                seq: 15,
                createdAt: 1240,
                body: {
                    t: 'update-session',
                    id: 's_cached_reactivated',
                    pendingPermissionRequestCount: 1,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: 1239,
                },
            },
        });

        const renderable = storage.getState().sessionListRenderables['s_cached_reactivated'];
        expect(renderable?.presence).toBe('online');
        expect(deriveSessionRuntimePresentationState(renderable!, 1250).freshPermissionRequired).toBe(true);

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_reactivated_stale_inactive',
                seq: 16,
                createdAt: 1245,
                body: { t: 'update-session', id: 's_cached_reactivated', active: false, activeAt: 1200 },
            },
        });
        const afterStaleInactive = storage.getState().sessionListRenderables['s_cached_reactivated'];
        expect(afterStaleInactive).toMatchObject({ active: true, activeAt: 1230, presence: 'online' });
        expect(deriveSessionRuntimePresentationState(afterStaleInactive!, 1250).freshPermissionRequired).toBe(true);

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_reactivated_inactive',
                seq: 17,
                createdAt: 1260,
                body: { t: 'update-session', id: 's_cached_reactivated', active: false, activeAt: 1255 },
            },
        });
        expect(storage.getState().sessionListRenderables['s_cached_reactivated']?.presence).toBe(1255);

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_reactivated_stale_active',
                seq: 18,
                createdAt: 1265,
                body: { t: 'update-session', id: 's_cached_reactivated', active: true, activeAt: 1240 },
            },
        });
        expect(storage.getState().sessionListRenderables['s_cached_reactivated']).toMatchObject({
            active: false,
            activeAt: 1255,
            presence: 1255,
        });
    });

    it('updates cache-only renderables for safe projection fields while deferring agentState payloads', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_projection_with_state',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const markSessionStateHydrationDeferred = vi.fn();
        const params = buildBaseParams({ markSessionStateHydrationDeferred });
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_projection_with_state_cache_only',
                seq: 14,
                createdAt: 1238,
                body: {
                    t: 'update-session',
                    id: 's_cached_projection_with_state',
                    pendingPermissionRequestCount: 1,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: 1220,
                    latestReadyEventSeq: 11,
                    latestReadyEventAt: 1221,
                    agentState: { version: 2, value: JSON.stringify({ controlledByUser: true }) },
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_projection_with_state']).toEqual(
            expect.objectContaining({
                hasPendingPermissionRequests: true,
                hasPendingUserActionRequests: false,
                pendingRequestObservedAt: 1220,
                latestReadyEventSeq: 11,
                latestReadyEventAt: 1221,
                agentStateVersion: 2,
                hasUnreadMessages: true,
            }),
        );
        expect(markSessionStateHydrationDeferred).toHaveBeenCalledWith('s_cached_projection_with_state');
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('keeps cache-only projection fields when metadata cannot be hydrated yet', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_projection_with_deferred_metadata',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost', name: 'Old title' },
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const markSessionStateHydrationDeferred = vi.fn();
        const params = buildBaseParams({ markSessionStateHydrationDeferred });
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_projection_with_deferred_metadata_cache_only',
                seq: 15,
                createdAt: 1240,
                body: {
                    t: 'update-session',
                    id: 's_cached_projection_with_deferred_metadata',
                    metadata: { version: 2, value: 'encrypted-metadata-without-loaded-key' },
                    pendingPermissionRequestCount: 1,
                    pendingUserActionRequestCount: 0,
                    latestReadyEventSeq: 12,
                    latestReadyEventAt: 1239,
                    latestTurnStatus: 'completed',
                    latestTurnStatusObservedAt: 1239,
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_projection_with_deferred_metadata']).toEqual(
            expect.objectContaining({
                metadata: expect.objectContaining({ name: 'Old title' }),
                metadataVersion: 1,
                hasPendingPermissionRequests: true,
                hasPendingUserActionRequests: false,
                latestReadyEventSeq: 12,
                latestReadyEventAt: 1239,
                latestTurnStatus: 'completed',
                latestTurnStatusObservedAt: 1239,
                hasUnreadMessages: true,
                updatedAt: 1240,
            }),
        );
        expect(markSessionStateHydrationDeferred).toHaveBeenCalledWith('s_cached_projection_with_deferred_metadata');
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('coalesces cache-only non-urgent update-session projection patches until the activity window flushes', async () => {
        vi.useFakeTimers();
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_projection_progress_only',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                latestReadyEventSeq: 10,
                lastViewedSessionSeq: 1,
                hasUnreadMessages: true,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_projection_progress_only',
                seq: 11,
                createdAt: 1236,
                body: {
                    t: 'update-session',
                    id: 's_cached_projection_progress_only',
                    latestTurnStatusObservedAt: 1235,
                    meaningfulActivityAt: 1235,
                },
            },
        });

        const progressBeforeFlush = storage.getState().sessionListRenderables['s_cached_projection_progress_only'];
        expect(progressBeforeFlush?.latestTurnStatusObservedAt).toBeUndefined();
        expect(progressBeforeFlush?.meaningfulActivityAt).toBeUndefined();
        expect(progressBeforeFlush?.updatedAt).toBe(1);

        await vi.runAllTimersAsync();

        expect(storage.getState().sessionListRenderables['s_cached_projection_progress_only']).toEqual(
            expect.objectContaining({
                latestTurnStatusObservedAt: 1235,
                meaningfulActivityAt: 1235,
                updatedAt: 1236,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('coalesces cache-only metadata versions when only non-rendered read-state time changes', async () => {
        vi.useFakeTimers();
        storage.getState().replaceSessionListRenderables([{
            id: 's_cached_metadata_clock_only',
            seq: 9,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            archivedAt: null,
            metadataVersion: 1,
            agentStateVersion: 0,
            metadata: {
                path: '/tmp',
                host: 'localhost',
                readStateV1: { v: 1, sessionSeq: 1, pendingActivityAt: 0, updatedAt: 1 },
            },
            latestReadyEventSeq: 9,
            hasUnreadMessages: true,
            thinking: false,
            thinkingAt: 0,
            presence: 1,
        }]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_cached_metadata_clock_only',
                seq: 10,
                createdAt: 2,
                body: {
                    t: 'update-session',
                    id: 's_cached_metadata_clock_only',
                    metadata: {
                        version: 2,
                        value: JSON.stringify({
                            path: '/tmp',
                            host: 'localhost',
                            readStateV1: { v: 1, sessionSeq: 1, pendingActivityAt: 0, updatedAt: 2 },
                        }),
                    },
                },
            },
        });

        expect(storage.getState().sessionListRenderables.s_cached_metadata_clock_only?.metadataVersion).toBe(1);
        await vi.runAllTimersAsync();
        expect(storage.getState().sessionListRenderables.s_cached_metadata_clock_only?.metadataVersion).toBe(2);
    });

    it.each(['delete-session', 'session-share-revoked'] as const)('drops queued cache-only metadata hydration on %s', async (retirement) => {
        vi.useFakeTimers();
        const sessionId = 's_deleted_before_metadata_hydration';
        const buildRenderable = (metadataVersion: number) => ({
            id: sessionId,
            seq: 9,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            archivedAt: null,
            metadataVersion,
            agentStateVersion: 0,
            metadata: { path: `/version-${metadataVersion}`, host: 'localhost' },
            thinking: false,
            thinkingAt: 0,
            presence: 1,
        });
        storage.getState().replaceSessionListRenderables([buildRenderable(1)]);
        const params = buildBaseParams();
        const applyMetadataVersion = async (version: number) => {
            await handleUpdateContainer({
                ...params,
                updateData: {
                    id: `u_metadata_${version}`,
                    seq: 9 + version,
                    createdAt: version,
                    body: {
                        t: 'update-session',
                        id: sessionId,
                        metadata: {
                            version,
                            value: JSON.stringify({ path: `/version-${version}`, host: 'localhost' }),
                        },
                    },
                },
            });
        };

        await applyMetadataVersion(2);
        await applyMetadataVersion(3);
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_delete_before_metadata_hydration',
                seq: 13,
                createdAt: 4,
                body: retirement === 'delete-session'
                    ? { t: retirement, sid: sessionId }
                    : { t: retirement, sessionId, shareId: 'retirement-share' },
            },
        });
        storage.getState().replaceSessionListRenderables([buildRenderable(1)]);

        await vi.runAllTimersAsync();

        expect(storage.getState().sessionListRenderables[sessionId]).toEqual(expect.objectContaining({
            metadata: expect.objectContaining({ path: '/version-1' }),
            metadataVersion: 1,
        }));
    });

    it('applies urgent cache-only pending projection immediately after queued non-urgent progress', async () => {
        vi.useFakeTimers();
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_projection_urgent_after_progress',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                latestReadyEventSeq: null,
                lastViewedSessionSeq: 100,
                hasUnreadMessages: false,
                hasPendingPermissionRequests: false,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_projection_progress_before_urgent',
                seq: 11,
                createdAt: 1236,
                body: {
                    t: 'update-session',
                    id: 's_cached_projection_urgent_after_progress',
                    latestTurnStatusObservedAt: 1235,
                    meaningfulActivityAt: 1235,
                },
            },
        });

        const urgentBeforePending = storage.getState().sessionListRenderables['s_cached_projection_urgent_after_progress'];
        expect(urgentBeforePending?.latestTurnStatusObservedAt).toBeUndefined();
        expect(urgentBeforePending?.hasPendingPermissionRequests).toBe(false);

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_projection_urgent_pending',
                seq: 12,
                createdAt: 1237,
                body: {
                    t: 'update-session',
                    id: 's_cached_projection_urgent_after_progress',
                    pendingPermissionRequestCount: 1,
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_projection_urgent_after_progress']).toEqual(
            expect.objectContaining({
                latestTurnStatusObservedAt: 1235,
                meaningfulActivityAt: 1235,
                hasPendingPermissionRequests: true,
                updatedAt: 1237,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(16);
    });

    it('applies same-timestamp higher-seq urgent cache-only projection after queued non-urgent progress', async () => {
        vi.useFakeTimers();
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_projection_same_timestamp_urgent',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                latestReadyEventSeq: null,
                lastViewedSessionSeq: 100,
                hasUnreadMessages: false,
                hasPendingPermissionRequests: false,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_projection_same_timestamp_progress',
                seq: 11,
                createdAt: 1236,
                body: {
                    t: 'update-session',
                    id: 's_cached_projection_same_timestamp_urgent',
                    latestTurnStatusObservedAt: 1235,
                    meaningfulActivityAt: 1235,
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_projection_same_timestamp_urgent']).toEqual(
            expect.objectContaining({
                seq: 1,
                updatedAt: 1,
                hasPendingPermissionRequests: false,
            }),
        );

        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_projection_same_timestamp_urgent_pending',
                seq: 12,
                createdAt: 1236,
                body: {
                    t: 'update-session',
                    id: 's_cached_projection_same_timestamp_urgent',
                    pendingPermissionRequestCount: 1,
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_projection_same_timestamp_urgent']).toEqual(
            expect.objectContaining({
                latestTurnStatusObservedAt: 1235,
                meaningfulActivityAt: 1235,
                hasPendingPermissionRequests: true,
                updatedAt: 1236,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(16);
    });

    it('marks cache-only renderables unread when a ready projection advances past the read cursor', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_ready_becomes_unread',
                seq: 945,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                latestReadyEventSeq: null,
                lastViewedSessionSeq: 945,
                hasUnreadMessages: false,
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_cache_only_ready_becomes_unread',
                seq: 946,
                createdAt: 1236,
                body: {
                    t: 'update-session',
                    id: 's_cached_ready_becomes_unread',
                    latestReadyEventSeq: 946,
                    latestReadyEventAt: 1236,
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_ready_becomes_unread']).toEqual(
            expect.objectContaining({
                latestReadyEventSeq: 946,
                latestReadyEventAt: 1236,
                hasUnreadMessages: true,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('clears cache-only unread state when read cursor catches up to the ready projection', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_read_cursor',
                seq: 9,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                latestReadyEventSeq: 9,
                lastViewedSessionSeq: 2,
                hasUnreadMessages: true,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_read_cursor_cache_only',
                seq: 14,
                createdAt: 1238,
                body: {
                    t: 'update-session',
                    id: 's_cached_read_cursor',
                    lastViewedSessionSeq: 9,
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_read_cursor']).toEqual(
            expect.objectContaining({
                lastViewedSessionSeq: 9,
                latestReadyEventSeq: 9,
                hasUnreadMessages: false,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('does not overwrite a newer cache-only title when a lower-version metadata payload arrives', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_meta_version_guard',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 5,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost', name: 'Newer title' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_cache_only_meta_version_stale',
                seq: 14,
                createdAt: 1238,
                body: {
                    t: 'update-session',
                    id: 's_cached_meta_version_guard',
                    latestReadyEventSeq: 7,
                    // Stale metadata: version 3 < stored 5.
                    metadata: { version: 3, value: JSON.stringify({ path: '/old', host: 'oldbox', name: 'Stale title' }) },
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_meta_version_guard']).toEqual(
            expect.objectContaining({
                metadata: expect.objectContaining({ name: 'Newer title' }),
                metadataVersion: 5,
                latestReadyEventSeq: 7,
                updatedAt: 1238,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('patches cache-only renderables for plaintext metadata update-session payloads', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_metadata',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);

        const params = buildBaseParams();
        const updateData: ApiUpdateContainer = {
            id: 'u_plain_metadata_cache_only',
            seq: 14,
            createdAt: 1238,
            body: {
                t: 'update-session',
                id: 's_cached_metadata',
                metadata: { version: 2, value: JSON.stringify({ path: '/work', host: 'devbox' }) },
                archivedAt: 55,
            },
        };

        await handleUpdateContainer({
            ...params,
            updateData,
        });

        expect(storage.getState().sessionListRenderables['s_cached_metadata']).toEqual(
            expect.objectContaining({
                metadata: expect.objectContaining({ path: '/work', host: 'devbox' }),
                metadataVersion: 2,
                archivedAt: 55,
                updatedAt: 1238,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('does not apply plaintext cache-only metadata while this client requires E2EE', async () => {
        storage.getState().applySettingsLocal({
            clientEncryptionRequirementLocalV1: 'require_e2ee',
        });
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_plaintext_blocked',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/before', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_plain_metadata_cache_only_blocked',
                seq: 14,
                createdAt: 1238,
                body: {
                    t: 'update-session',
                    id: 's_cached_plaintext_blocked',
                    metadata: { version: 2, value: JSON.stringify({ path: '/after', host: 'devbox' }) },
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_plaintext_blocked']).toEqual(
            expect.objectContaining({
                metadata: expect.objectContaining({ path: '/before', host: 'localhost' }),
                metadataVersion: 1,
            }),
        );
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('recomputes cache-only unread state after metadata read-state updates are applied', async () => {
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_metadata_read_state',
                seq: 9,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: {
                    path: '/tmp',
                    host: 'localhost',
                    readStateV1: { v: 1, sessionSeq: 1, pendingActivityAt: 0, updatedAt: 1 },
                },
                latestReadyEventSeq: 9,
                hasUnreadMessages: true,
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        ]);

        const params = buildBaseParams();
        await handleUpdateContainer({
            ...params,
            updateData: {
                id: 'u_plain_metadata_read_state_cache_only',
                seq: 14,
                createdAt: 1238,
                body: {
                    t: 'update-session',
                    id: 's_cached_metadata_read_state',
                    metadata: {
                        version: 2,
                        value: JSON.stringify({
                            path: '/work',
                            host: 'devbox',
                            readStateV1: { v: 1, sessionSeq: 14, pendingActivityAt: 0, updatedAt: 1238 },
                        }),
                    },
                },
            },
        });

        expect(storage.getState().sessionListRenderables['s_cached_metadata_read_state']).toEqual(
            expect.objectContaining({
                metadataVersion: 2,
                metadata: expect.objectContaining({
                    path: '/work',
                    readStateV1: expect.objectContaining({ sessionSeq: 14 }),
                }),
                hasUnreadMessages: false,
            }),
        );
        expect(params.invalidateSessions).not.toHaveBeenCalled();
        expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it.each([false, true])('decrypts cache-only metadata only for a displayed row (displayed=%s)', async (displayed) => {
        const { registerSessionListViewportDemand } = await import('@/sync/domains/session/listing/sessionListViewportDemand');
        const serverId = 'server-a';
        const release = registerSessionListViewportDemand(displayed ? [{ serverId, sessionId: 's_cached_encrypted_metadata' }] : []);
        try {
            storage.getState().replaceSessionListRenderables([
                {
                    id: 's_cached_encrypted_metadata',
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    active: true,
                    activeAt: 1,
                    archivedAt: null,
                    metadataVersion: 1,
                    agentStateVersion: 1,
                    metadata: { path: '/tmp', host: 'localhost' },
                    thinking: true,
                    thinkingAt: 1,
                    presence: 'online',
                },
            ]);

            const decryptMetadata = vi.fn(async () => ({ path: '/work', host: 'devbox', name: 'Renamed' }));
            const decryptAgentState = vi.fn(async () => ({ controlledByUser: true }));
            const markSessionStateHydrationDeferred = vi.fn();
            const params = buildBaseParams({
                encryption: {
                    getSessionEncryption: () => ({
                        decryptMetadata,
                        decryptAgentState,
                    }),
                    getMachineEncryption: () => null,
                    removeSessionEncryption: () => {},
                } as unknown as HandleUpdateContainerBaseParams['encryption'],
                markSessionStateHydrationDeferred,
            });

            await handleUpdateContainer({
                ...params,
                sourceServerId: serverId,
                updateData: {
                    id: 'u_encrypted_metadata_cache_only',
                    seq: 15,
                    createdAt: 1239,
                    body: {
                        t: 'update-session',
                        id: 's_cached_encrypted_metadata',
                        metadata: { version: 2, value: 'encrypted-metadata' },
                        agentState: { version: 3, value: 'encrypted-agent-state' },
                        latestTurnStatus: 'completed',
                        latestTurnStatusObservedAt: 1239,
                    },
                },
            });

            expect(decryptMetadata).toHaveBeenCalledTimes(displayed ? 1 : 0);
            expect(decryptAgentState).not.toHaveBeenCalled();
            expect(markSessionStateHydrationDeferred).toHaveBeenCalledWith('s_cached_encrypted_metadata');
            expect(storage.getState().sessionListRenderables['s_cached_encrypted_metadata']).toEqual(
                expect.objectContaining({
                    metadata: expect.objectContaining(displayed ? { path: '/work', name: 'Renamed' } : { path: '/tmp' }),
                    metadataVersion: displayed ? 2 : 1,
                    agentStateVersion: 1,
                    latestTurnStatus: 'completed',
                    latestTurnStatusObservedAt: 1239,
                    updatedAt: 1239,
                }),
            );
            expect(params.invalidateSessions).not.toHaveBeenCalled();
            expect((params.applySessions as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
        } finally {
            release();
        }
    });

    it('skips fresh cache-only timestamp-only activity patches until runtime freshness needs refresh', async () => {
        vi.useFakeTimers();
        syncPerformanceTelemetry.configure({
            enabled: true,
            slowThresholdMs: 1_000_000,
            flushIntervalMs: 60_000,
        });
        syncPerformanceTelemetry.reset();
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_activity_timestamp_gate',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: true,
                thinkingAt: 1,
                presence: 'online',
            },
        ]);

        const applySessions = vi.fn();
        flushActivityUpdates({
            updates: new Map([
                [
                    's_cached_activity_timestamp_gate',
                    {
                        type: 'activity',
                        id: 's_cached_activity_timestamp_gate',
                        sessionId: 's_cached_activity_timestamp_gate',
                        active: true,
                        activeAt: 20_000,
                        thinking: true,
                    },
                ],
            ]),
            applySessions,
        });

        expect(storage.getState().sessionListRenderables.s_cached_activity_timestamp_gate).toEqual(
            expect.objectContaining({
                activeAt: 1,
                thinkingAt: 1,
                updatedAt: 1,
            }),
        );
        expect(syncPerformanceTelemetry.snapshot().events.find((entry) => entry.name === 'sync.socket.sessions.activity.flush')?.fields)
            .toEqual(expect.objectContaining({
                renderablePatches: 0,
                renderableTimestampOnlySkippedFreshPatches: 1,
            }));

        syncPerformanceTelemetry.reset();
        flushActivityUpdates({
            updates: new Map([
                [
                    's_cached_activity_timestamp_gate',
                    {
                        type: 'activity',
                        id: 's_cached_activity_timestamp_gate',
                        sessionId: 's_cached_activity_timestamp_gate',
                        active: true,
                        activeAt: 61_001,
                        thinking: true,
                    },
                ],
            ]),
            applySessions,
        });

        expect(storage.getState().sessionListRenderables.s_cached_activity_timestamp_gate).toEqual(
            expect.objectContaining({
                activeAt: 1,
                thinkingAt: 1,
                updatedAt: 1,
            }),
        );
        expect(syncPerformanceTelemetry.snapshot().events.find((entry) => entry.name === 'sync.socket.sessions.activity.flush')?.fields)
            .toEqual(expect.objectContaining({
                renderablePatches: 1,
                renderableTimestampOnlyPatches: 1,
                renderableTimestampOnlySkippedFreshPatches: 0,
            }));

        await vi.advanceTimersByTimeAsync(16);

        expect(storage.getState().sessionListRenderables.s_cached_activity_timestamp_gate).toEqual(
            expect.objectContaining({
                activeAt: 61_001,
                thinkingAt: 61_001,
                updatedAt: 61_001,
            }),
        );
        expect(applySessions).not.toHaveBeenCalled();
    });

    it('refreshes cache-only activity timestamps even when a durable projection has a newer updatedAt', async () => {
        vi.useFakeTimers();
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_activity_heartbeat',
                seq: 1,
                createdAt: 1,
                updatedAt: 100_000,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: true,
                thinkingAt: 1,
                presence: 'online',
            },
        ]);

        const applySessions = vi.fn();
        flushActivityUpdates({
            updates: new Map([
                [
                    's_cached_activity_heartbeat',
                    {
                        type: 'activity',
                        id: 's_cached_activity_heartbeat',
                        sessionId: 's_cached_activity_heartbeat',
                        active: true,
                        activeAt: 70_001,
                        thinking: true,
                    },
                ],
            ]),
            applySessions,
        });

        expect(storage.getState().sessionListRenderables.s_cached_activity_heartbeat).toEqual(
            expect.objectContaining({
                active: true,
                activeAt: 1,
                thinking: true,
                thinkingAt: 1,
                presence: 'online',
                updatedAt: 100_000,
            }),
        );

        await vi.advanceTimersByTimeAsync(16);

        expect(storage.getState().sessionListRenderables.s_cached_activity_heartbeat).toEqual(
            expect.objectContaining({
                active: true,
                activeAt: 70_001,
                thinking: true,
                thinkingAt: 70_001,
                presence: 'online',
                updatedAt: 100_000,
            }),
        );
        expect(applySessions).not.toHaveBeenCalled();
    });

    it('refreshes hydrated activity timestamps even when a durable session update has a newer updatedAt', () => {
        storage.getState().applySessions([
            {
                ...buildSession('s_hydrated_activity_heartbeat'),
                updatedAt: 100_000,
                active: true,
                activeAt: 1,
                thinking: true,
                thinkingAt: 1,
            },
        ]);

        const applySessions = vi.fn();
        flushActivityUpdates({
            updates: new Map([
                [
                    's_hydrated_activity_heartbeat',
                    {
                        type: 'activity',
                        id: 's_hydrated_activity_heartbeat',
                        sessionId: 's_hydrated_activity_heartbeat',
                        active: true,
                        activeAt: 70_001,
                        thinking: true,
                    },
                ],
            ]),
            applySessions,
        });

        expect(applySessions).toHaveBeenCalledTimes(1);
        expect(applySessions.mock.calls[0]?.[0]).toEqual([
            expect.objectContaining({
                id: 's_hydrated_activity_heartbeat',
                active: true,
                activeAt: 70_001,
                thinking: true,
                thinkingAt: 70_001,
                updatedAt: 100_000,
            }),
        ]);
    });

    it('does not regress hydrated activity timestamps from older timestamp-only updates', () => {
        storage.getState().applySessions([
            {
                ...buildSession('s_hydrated_activity_stale_heartbeat'),
                updatedAt: 100_000,
                active: true,
                activeAt: 70_001,
                thinking: true,
                thinkingAt: 70_001,
            },
        ]);

        const applySessions = vi.fn();
        flushActivityUpdates({
            updates: new Map([
                [
                    's_hydrated_activity_stale_heartbeat',
                    {
                        type: 'activity',
                        id: 's_hydrated_activity_stale_heartbeat',
                        sessionId: 's_hydrated_activity_stale_heartbeat',
                        active: true,
                        activeAt: 60_000,
                        thinking: true,
                    },
                ],
            ]),
            applySessions,
        });

        expect(applySessions).not.toHaveBeenCalled();
    });

    it('records activity flush telemetry for hydrated and cache-only renderable updates', async () => {
        vi.useFakeTimers();
        syncPerformanceTelemetry.configure({
            enabled: true,
            slowThresholdMs: 1_000_000,
            flushIntervalMs: 60_000,
        });
        syncPerformanceTelemetry.reset();
        storage.getState().applySessions([{ ...buildSession('s_hydrated_activity'), thinking: true, thinkingAt: 1 }]);
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_activity_timestamp_only',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: true,
                thinkingAt: 1,
                presence: 'online',
            },
        ]);

        const applySessions = vi.fn();
        flushActivityUpdates({
            updates: new Map([
                [
                    's_hydrated_activity',
                    {
                        type: 'activity',
                        id: 's_hydrated_activity',
                        sessionId: 's_hydrated_activity',
                        active: true,
                        activeAt: 20,
                        thinking: true,
                    },
                ],
                [
                    's_cached_activity_timestamp_only',
                    {
                        type: 'activity',
                        id: 's_cached_activity_timestamp_only',
                        sessionId: 's_cached_activity_timestamp_only',
                        active: true,
                        activeAt: 61_001,
                        thinking: true,
                    },
                ],
            ]),
            applySessions,
        });

        const event = syncPerformanceTelemetry
            .snapshot()
            .events.find((entry) => entry.name === 'sync.socket.sessions.activity.flush');
        expect(event?.fields).toEqual(expect.objectContaining({
            updates: 2,
            sessions: 1,
            renderablePatches: 1,
            renderableTimestampOnlyPatches: 1,
            renderableStateChangePatches: 0,
        }));

        await vi.advanceTimersByTimeAsync(16);
    });

    it('updates cache-only renderables for activity updates without waiting for hydration', async () => {
        vi.useFakeTimers();
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_activity',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: true,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                thinking: true,
                thinkingAt: 1,
                presence: 'online',
            },
        ]);

        const applySessions = vi.fn();
        flushActivityUpdates({
            updates: new Map([
                [
                    's_cached_activity',
                    {
                        type: 'activity',
                        id: 's_cached_activity',
                        sessionId: 's_cached_activity',
                        active: false,
                        activeAt: 20,
                        thinking: false,
                    },
                ],
            ]),
            applySessions,
        });

        expect(storage.getState().sessionListRenderables['s_cached_activity']).toEqual(
            expect.objectContaining({
                active: true,
                activeAt: 1,
                thinking: true,
                thinkingAt: 1,
                presence: 'online',
            }),
        );
        expect(applySessions).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(16);

        expect(storage.getState().sessionListRenderables['s_cached_activity']).toEqual(
            expect.objectContaining({
                active: false,
                activeAt: 20,
                thinking: false,
                thinkingAt: 20,
                presence: 20,
            }),
        );
        expect(applySessions).not.toHaveBeenCalled();
    });

    it('coalesces cache-only activity renderable patches across sessions before touching the list store', async () => {
        vi.useFakeTimers();
        storage.getState().replaceSessionListRenderables([
            {
                id: 's_cached_activity_coalesced_one',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp/one', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
            {
                id: 's_cached_activity_coalesced_two',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp/two', host: 'localhost' },
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const applySessions = vi.fn();
        flushActivityUpdates({
            updates: new Map([
                [
                    's_cached_activity_coalesced_one',
                    {
                        type: 'activity',
                        id: 's_cached_activity_coalesced_one',
                        sessionId: 's_cached_activity_coalesced_one',
                        active: true,
                        activeAt: 20,
                        thinking: true,
                    },
                ],
                [
                    's_cached_activity_coalesced_two',
                    {
                        type: 'activity',
                        id: 's_cached_activity_coalesced_two',
                        sessionId: 's_cached_activity_coalesced_two',
                        active: true,
                        activeAt: 21,
                        thinking: true,
                    },
                ],
            ]),
            applySessions,
        });

        expect(storage.getState().sessionListRenderables['s_cached_activity_coalesced_one']).toEqual(
            expect.objectContaining({
                active: false,
                activeAt: 1,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            }),
        );
        expect(storage.getState().sessionListRenderables['s_cached_activity_coalesced_two']).toEqual(
            expect.objectContaining({
                active: false,
                activeAt: 1,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            }),
        );
        expect(applySessions).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(16);

        expect(storage.getState().sessionListRenderables['s_cached_activity_coalesced_one']).toEqual(
            expect.objectContaining({
                active: true,
                activeAt: 20,
                thinking: true,
                thinkingAt: 20,
                presence: 'online',
            }),
        );
        expect(storage.getState().sessionListRenderables['s_cached_activity_coalesced_two']).toEqual(
            expect.objectContaining({
                active: true,
                activeAt: 21,
                thinking: true,
                thinkingAt: 21,
                presence: 'online',
            }),
        );
        expect(applySessions).not.toHaveBeenCalled();
    });
});
