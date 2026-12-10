import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { socketApplyFrame } from '@/sync/engine/sessions/socketApplyFrame';

import type { ApiUpdateContainer } from '@/sync/api/types/apiTypes';
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';
import {
    markSessionSurfaceVisible,
    retainVisibleSessionListSurfaces,
    resetSessionSurfaceVisibilityForTests,
} from '@/sync/domains/session/sessionSurfaceVisibility';
import { handleUpdateContainer } from './socket';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { Encryption } from '@/sync/encryption/encryption';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();

let encryption: Encryption;
const initialStorageState = storage.getState();

function withActiveSessionListRows(
    state: ReturnType<typeof storage.getState>,
    rows: Record<string, SessionListRenderableSession>,
) {
    const serverId = String(getActiveServerSnapshot().serverId ?? '').trim();
    if (!serverId) throw new Error('Expected an active Home for the socket fixture.');
    return {
        sessionListRowsByServerId: {
            ...state.sessionListRowsByServerId,
            [serverId]: { ...(state.sessionListRowsByServerId[serverId] ?? {}), ...rows },
        },
        ordinarySessionListMembershipByServerId: {
            ...state.ordinarySessionListMembershipByServerId,
            [serverId]: [...new Set([
                ...(state.ordinarySessionListMembershipByServerId[serverId] ?? []),
                ...Object.keys(rows),
            ])],
        },
    };
}

function replaceActiveSessionListRows(rows: SessionListRenderableSession[]): void {
    const serverId = String(getActiveServerSnapshot().serverId ?? '').trim();
    if (!serverId) throw new Error('Expected an active Home for the socket fixture.');
    storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' });
}

function buildSession(sessionId: string): Session {
    return {
        id: sessionId,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
    };
}

async function buildNewMessageUpdate(params: {
    ciphertext?: string;
    sessionId: string;
    messageId: string;
    messageSeq: number;
    attentionImpact?: {
        affectsUnread: boolean;
        affectsMeaningfulActivity: boolean;
    };
}): Promise<ApiUpdateContainer> {
    if (!encryption.getSessionEncryption(params.sessionId)) {
        await encryption.initializeSessions(new Map([[params.sessionId, new Uint8Array(32).fill(8)]]));
    }
    const sessionEncryption = encryption.getSessionEncryption(params.sessionId);
    if (!sessionEncryption) throw new Error('Expected the producer session key');
    const ciphertext = params.ciphertext ?? await sessionEncryption.encryptRawRecord({
        role: 'user', content: { type: 'text', text: 'hi' },
    });
    return {
        id: `u_${params.messageId}`,
        seq: 100 + params.messageSeq,
        createdAt: 1_000 + params.messageSeq,
        body: {
            t: 'new-message',
            delivery: 'full' as const,
            sid: params.sessionId,
            message: {
                id: params.messageId,
                seq: params.messageSeq,
                localId: null,
                createdAt: 1_000 + params.messageSeq,
                updatedAt: 1_000 + params.messageSeq,
                content: { t: 'encrypted', c: ciphertext },
                ...(params.attentionImpact ? { attentionImpact: params.attentionImpact } : {}),
            },
        },
    } as ApiUpdateContainer;
}

function buildPlainNewMessageUpdate(params: { sessionId: string; messageId: string; messageSeq: number; text: string }): ApiUpdateContainer {
    return {
        id: `u_${params.messageId}`,
        seq: 100 + params.messageSeq,
        createdAt: 1_000 + params.messageSeq,
        body: {
            t: 'new-message',
            delivery: 'full' as const,
            sid: params.sessionId,
            message: {
                id: params.messageId,
                seq: params.messageSeq,
                localId: null,
                createdAt: 1_000 + params.messageSeq,
                updatedAt: 1_000 + params.messageSeq,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: params.text } } },
            },
        },
    } as ApiUpdateContainer;
}

function buildPlainAuthSwitchUpdate(params: { sessionId: string; messageId: string; messageSeq: number }): ApiUpdateContainer {
    return {
        id: `u_${params.messageId}`,
        seq: 100 + params.messageSeq,
        createdAt: 1_000 + params.messageSeq,
        body: {
            t: 'new-message',
            delivery: 'full' as const,
            sid: params.sessionId,
            message: {
                id: params.messageId,
                seq: params.messageSeq,
                localId: null,
                createdAt: 1_000 + params.messageSeq,
                updatedAt: 1_000 + params.messageSeq,
                content: {
                    t: 'plain',
                    v: {
                        role: 'agent',
                        content: {
                            type: 'event',
                            id: 'event-account-switch',
                            data: {
                                type: 'connected-service-account-switch',
                                serviceId: 'openai-codex',
                                groupId: 'happier',
                                fromProfileId: 'profile-a',
                                toProfileId: 'profile-b',
                                reason: 'usage_limit',
                                mode: 'hot_apply',
                            },
                        },
                    },
                },
            },
        },
    } as ApiUpdateContainer;
}

function buildPlainMessageUpdatedUpdate(params: { sessionId: string; messageId: string; messageSeq: number; text: string }): ApiUpdateContainer {
    return {
        id: `u_${params.messageId}`,
        seq: 100 + params.messageSeq,
        createdAt: 1_000 + params.messageSeq,
        body: {
            t: 'message-updated',
            delivery: 'full' as const,
            sid: params.sessionId,
            message: {
                id: params.messageId,
                seq: params.messageSeq,
                localId: null,
                createdAt: 1_000 + params.messageSeq,
                updatedAt: 1_000 + params.messageSeq,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: params.text } } },
            },
        },
    } as ApiUpdateContainer;
}

function buildUpdateSessionUpdate(params: {
    id: string;
    seq: number;
    createdAt: number;
    body: Record<string, unknown>;
}): ApiUpdateContainer {
    return {
        id: `u_update_${params.seq}`,
        seq: params.seq,
        createdAt: params.createdAt,
        body: {
            t: 'update-session',
            id: params.id,
            ...params.body,
        },
    } as ApiUpdateContainer;
}

describe('socket new-message + coalescer: materialized max seq', () => {
    let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
    let runtime: typeof import('@/sync/syncEngine')['sync'];
    const transcriptRequests: string[] = [];

    beforeEach(async () => {
        storage.setState(initialStorageState, true);
        transcriptRequests.length = 0;
        account = await restoreServerAccountForTest({
            serverUrl: 'https://socket-coalescer.example', accountId: 'account-a',
            request: async (input) => {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
                if (path.endsWith('/messages')) transcriptRequests.push(path);
                return Response.json({}, { status: 404 });
            },
        });
        runtime = (await import('@/sync/syncEngine')).sync;
        encryption = await Encryption.create(new Uint8Array(32).fill(7));
        await encryption.initializeSessions(new Map([['s1', new Uint8Array(32).fill(8)]]));
        vi.useFakeTimers();
        resetSessionSurfaceVisibilityForTests();
    });

    afterEach(async () => {
        socketApplyFrame.flushNow();
        resetSessionSurfaceVisibilityForTests();
        vi.useRealTimers();
        await account.dispose();
        vi.restoreAllMocks();
    });

    it('marks materializedMaxSeq for the active session once its frame batch is applied', async () => {
        const sessionId = 's1';
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId: account.serverId, active: true,
            agentState: { controlledByUser: false, requests: {}, completedRequests: {} },
        })]);
        storage.getState().applyMessagesLoaded(sessionId);
        markSessionSurfaceVisible(sessionId, account.serverId);
        // Read the actual catch-up owner: a gap would lower this cursor, while
        // a queued but unapplied message must not advance it.
        const socketOwner = runtime as unknown as {
            handleUpdate(update: unknown): Promise<void>;
            readSessionMessagesCatchUpAfterSeq(sessionId: string): number;
        };
        storage.setState((prev) => ({ ...prev,
            settings: { ...prev.settings, transcriptStreamingCoalesceEnabled: false },
        }));
        await socketOwner.handleUpdate(buildPlainNewMessageUpdate({
            sessionId, messageId: 'm1', messageSeq: 1, text: 'already materialized',
        }));
        expect(socketOwner.readSessionMessagesCatchUpAfterSeq(sessionId)).toBe(1);
        storage.setState((prev) => ({ ...prev,
            settings: { ...prev.settings,
                transcriptStreamingCoalesceEnabled: true,
                transcriptStreamingCoalesceWindowMs: 900,
                transcriptStreamingCoalesceMaxBatchSize: 1_000,
            },
        }));

        const readMessageSeqs = () => Object.values(storage.getState().sessionMessages[sessionId]?.messagesById ?? {})
            .map((message) => message.seq).sort((left, right) => (left ?? 0) - (right ?? 0));
        const publicationOrder: Array<{ seqs: ReturnType<typeof readMessageSeqs>; materialized: number }> = [];
        let previousSeqs = readMessageSeqs().join(',');
        const unsubscribe = storage.subscribe(() => {
            const seqs = readMessageSeqs();
            if (seqs.join(',') === previousSeqs) return;
            previousSeqs = seqs.join(',');
            publicationOrder.push({ seqs, materialized: socketOwner.readSessionMessagesCatchUpAfterSeq(sessionId) });
        });
        try {
            await socketOwner.handleUpdate(buildPlainNewMessageUpdate({
                sessionId, messageId: 'm2', messageSeq: 2, text: 'leading',
            }));
            // Leading edge on an idle active session materializes immediately, opening the 900 ms burst window.
            expect(readMessageSeqs()).toEqual([1, 2]);
            expect(socketOwner.readSessionMessagesCatchUpAfterSeq(sessionId)).toBe(2);

            await socketOwner.handleUpdate(buildPlainNewMessageUpdate({
                sessionId, messageId: 'm3', messageSeq: 3, text: 'trailing-1',
            }));
            await socketOwner.handleUpdate(buildPlainNewMessageUpdate({
                sessionId, messageId: 'm4', messageSeq: 4, text: 'trailing-2',
            }));
            // Queued for the trailing frame: not materialized yet, so the catch-up cursor stays at 2.
            expect(readMessageSeqs()).toEqual([1, 2]);
            expect(socketOwner.readSessionMessagesCatchUpAfterSeq(sessionId)).toBe(2);
            // The 900 ms window holds the trailing batch until the frame that ends it.
            await vi.advanceTimersByTimeAsync(883);
            expect(readMessageSeqs()).toEqual([1, 2]);
            expect(socketOwner.readSessionMessagesCatchUpAfterSeq(sessionId)).toBe(2);
            await vi.advanceTimersByTimeAsync(17);
            expect(readMessageSeqs()).toEqual([1, 2, 3, 4]);
            expect(socketOwner.readSessionMessagesCatchUpAfterSeq(sessionId)).toBe(4);
            // Transcript publication always precedes its materialized-currentness advance on both
            // the leading edge and the coalesced trailing frame batch.
            expect(publicationOrder).toEqual([
                { seqs: [1, 2], materialized: 1 },
                { seqs: [1, 2, 3, 4], materialized: 2 },
            ]);
            expect(transcriptRequests).toEqual([]);
        } finally {
            unsubscribe();
        }
    });

    it('drops a queued primary body when the same-id transcript carrier moves to another Home', async () => {
        const sessionId = 's1';
        const session = createSessionFixture({ id: sessionId, serverId: account.serverId, encryptionMode: 'plain' });
        storage.getState().applySessions([session]);
        storage.getState().applyMessagesLoaded(sessionId);
        markSessionSurfaceVisible(sessionId, account.serverId);
        storage.setState(prev => ({ settings: { ...prev.settings, transcriptStreamingCoalesceEnabled: true,
            transcriptStreamingCoalesceWindowMs: 900, transcriptStreamingCoalesceMaxBatchSize: 1_000 } }));
        const socketOwner = runtime as unknown as {
            handleUpdate(update: unknown): Promise<void>;
            readSessionMessagesCatchUpAfterSeq(sessionId: string): number;
        };
        await socketOwner.handleUpdate(buildPlainNewMessageUpdate({
            sessionId, messageId: 'primary-leading', messageSeq: 1, text: 'already applied',
        }));
        socketApplyFrame.flushNow();
        await socketOwner.handleUpdate(buildPlainNewMessageUpdate({
            sessionId, messageId: 'primary-held', messageSeq: 2, text: 'must not cross Home',
        }));
        expect(socketOwner.readSessionMessagesCatchUpAfterSeq(sessionId)).toBe(1);
        storage.getState().applySessions([{ ...session, serverId: 'secondary-home' }]);
        const foreignTranscript = storage.getState().sessionMessages[sessionId];
        await vi.advanceTimersByTimeAsync(900);
        expect(getActiveServerSnapshot().serverId).toBe(account.serverId);
        expect(storage.getState().sessionMessages[sessionId]).toBe(foreignTranscript);
        expect(socketOwner.readSessionMessagesCatchUpAfterSeq(sessionId)).toBe(1);
    });

    it('projects a primary late hint only to its Home row without changing a foreign same-id transcript marker', async () => {
        const { UpdateContainerSchema } = await import('@happier-dev/protocol/updates');
        const sessionId = 's1';
        const primary = createSessionFixture({ id: sessionId, serverId: account.serverId, encryptionMode: 'plain', seq: 1,
            createdAt: 1, updatedAt: 1, activeAt: 1, meaningfulActivityAt: 1, latestTurnStatusObservedAt: 1 });
        const foreign = { ...primary, serverId: 'secondary-home' };
        storage.getState().applySessions([primary]);
        storage.getState().applySessions([foreign]);
        storage.getState().applyMessagesLoaded(sessionId);
        markSessionSurfaceVisible(sessionId, account.serverId);
        markSessionSurfaceVisible(sessionId, foreign.serverId);
        storage.setState(prev => ({ settings: { ...prev.settings, transcriptStreamingCoalesceEnabled: false } }));
        const socketOwner = runtime as unknown as {
            handleUpdate(update: unknown): Promise<void>;
            sessionMaterializedMaxSeqById: Record<string, number>;
            sessionReceivedMessages: Map<string, Map<string, number>>;
            deferredTranscriptState: import('@/sync/domains/session/realtime/deferredTranscriptState').DeferredTranscriptState;
        };
        await runtime.consumeSessionRealtimeUpdateForHome({ serverId: foreign.serverId, encryption: null,
            credentials: { token: 'secondary-boundary-token' }, isCurrent: () => true,
            update: buildPlainNewMessageUpdate({ sessionId, messageId: 'foreign-message', messageSeq: 1, text: 'foreign body' }),
        });
        const before = structuredClone({ materialized: socketOwner.sessionMaterializedMaxSeqById[sessionId],
            deferred: socketOwner.deferredTranscriptState, received: socketOwner.sessionReceivedMessages });
        const foreignTranscript = storage.getState().sessionMessages[sessionId];
        for (const [index, event] of (['new-message', 'message-updated'] as const).entries()) {
            const seq = 9 + index;
            await socketOwner.handleUpdate(UpdateContainerSchema.parse({ id: `primary-hint-${seq}`, seq, createdAt: seq,
                body: { t: event, sid: sessionId, delivery: 'hint', message: { id: `primary-message-${seq}`, seq,
                    localId: null, messageRole: 'agent', createdAt: seq, updatedAt: seq,
                    attentionImpact: { affectsUnread: true, affectsMeaningfulActivity: true },
                } },
            }));
        }
        // Drain the existing scalar-row coalescer's own window, not background Sync retry timers.
        const { loadSyncTuning } = await import('@/sync/runtime/syncTuning');
        await vi.advanceTimersByTimeAsync(loadSyncTuning().activityUpdateDebounceMs);
        expect(storage.getState().sessions[sessionId]?.serverId).toBe(foreign.serverId);
        expect(storage.getState().sessionMessages[sessionId]).toBe(foreignTranscript);
        expect(socketOwner.sessionMaterializedMaxSeqById[sessionId]).toBe(before.materialized);
        expect(socketOwner.deferredTranscriptState).toEqual(before.deferred);
        expect(socketOwner.sessionReceivedMessages).toEqual(before.received);
        expect(storage.getState().sessionListRowsByServerId[account.serverId]?.[sessionId]?.seq).toBe(10);
    });

    it('retains each Home callback authority for interleaved different-id trailing batches', async () => {
        const { UpdateContainerSchema } = await import('@happier-dev/protocol/updates');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { resolveWorkspaceTargetForSession } = await import('@/sync/domains/session/resolveWorkspaceTargetForSession');
        const { scmDiffCache } = await import('@/scm/diffCache/scmDiffCacheSingleton');
        const homes = [account.serverId, 'secondary-home'];
        const ids = ['primary-queued', 'secondary-queued'];
        const machines = ids.map(id => createMachineFixture({ id: `${id}-machine` }));
        storage.setState({ machines: { [machines[0]!.id]: machines[0]! },
            machineListByServerId: Object.fromEntries(homes.map((home, index) => [home, [machines[index]!]])) });
        for (const [index, id] of ids.entries()) {
            storage.getState().applySessions([createSessionFixture({ id, serverId: homes[index]!, encryptionMode: 'plain',
                metadata: { path: `/repo-${index}`, host: 'host', machineId: machines[index]!.id } })]);
            storage.getState().applyMessagesLoaded(id);
            markSessionSurfaceVisible(id, homes[index]!);
        }
        const keys = ids.map((id, index) => {
            const target = resolveWorkspaceTargetForSession({ serverId: homes[index]!, sessionId: id });
            if (!target) throw new Error('Expected the admitted Home workspace');
            return { sessionId: target.workspaceCacheKey, snapshotSignature: 'queued-edit',
                diffArea: 'pending' as const, path: `/repo-${index}/file.ts` };
        });
        for (const key of keys) scmDiffCache.set(key, 'before edit');
        storage.setState(prev => ({ settings: { ...prev.settings, transcriptStreamingCoalesceEnabled: true,
            transcriptStreamingCoalesceWindowMs: 900, transcriptStreamingCoalesceMaxBatchSize: 1_000 } }));
        const socketOwner = runtime as unknown as { handleUpdate(update: unknown): Promise<void>;
            readSessionMessagesCatchUpAfterSeq(sessionId: string): number };
        const update = (index: number, seq: number) => UpdateContainerSchema.parse({ id: `${ids[index]}-${seq}`, seq, createdAt: seq,
            body: { t: 'new-message', sid: ids[index], delivery: 'full', message: { id: `${ids[index]}-${seq}`, seq,
                localId: null, createdAt: seq, updatedAt: seq, content: { t: 'plain', v: seq === 1
                    ? { role: 'user', content: { type: 'text', text: 'leading' } }
                    : { role: 'agent', content: { type: 'output', data: { type: 'assistant', uuid: `${ids[index]}-edit`,
                        message: { role: 'assistant', content: [{ type: 'tool_use', id: `${ids[index]}-tool`, name: 'Edit',
                            input: { file_path: keys[index]!.path, old_string: 'a', new_string: 'b' } }] } } } },
                } } } });
        try {
            await socketOwner.handleUpdate(update(0, 1));
            await socketOwner.handleUpdate(update(0, 2));
            for (const seq of [1, 2]) await runtime.consumeSessionRealtimeUpdateForHome({
                serverId: homes[1]!, encryption: null, credentials: { token: 'secondary-boundary-token' },
                isCurrent: () => true, update: update(1, seq),
            });
            await vi.advanceTimersByTimeAsync(900);
            for (const id of ids) {
                expect(Object.values(storage.getState().sessionMessages[id]?.messagesById ?? {}).map(message => message.seq)).toEqual([1, 2]);
                expect(socketOwner.readSessionMessagesCatchUpAfterSeq(id)).toBe(2);
            }
            await vi.advanceTimersByTimeAsync(201);
            for (const key of keys) expect(scmDiffCache.get(key)).toBeNull();
        } finally { for (const key of keys) scmDiffCache.invalidateSession(key.sessionId); }
    });

    it('defers the first off-screen new-message session projection until the coalescing window flushes', async () => {
        storage.setState((prev) => ({
            ...prev,
            sessions: {
                ...prev.sessions,
                's-offscreen': { ...buildSession('s-offscreen'), encryptionMode: 'plain' },
            },
            settings: {
                ...prev.settings,
                transcriptStreamingCoalesceEnabled: true,
                transcriptStreamingCoalesceWindowMs: 50,
                transcriptStreamingCoalesceMaxBatchSize: 1_000,
            },
        }));

        const applySessions = vi.fn();
        const applyMessages = vi.fn();
        const markSessionMaterializedMaxSeq = vi.fn();
        const markSessionTranscriptDeferred = vi.fn();
        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption,
            artifactDataKeys: new Map(),
            applySessions,
            fetchSessions: vi.fn(),
            applyMessages,
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 1),
            markSessionMaterializedMaxSeq,
            markSessionTranscriptDeferred,
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainNewMessageUpdate({
                sessionId: 's-offscreen',
                messageId: 'm2',
                messageSeq: 2,
                text: 'off-screen',
            }),
        });

        expect(applyMessages).not.toHaveBeenCalled();
        expect(applySessions).not.toHaveBeenCalled();
        expect(markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(markSessionTranscriptDeferred).toHaveBeenCalledWith('s-offscreen', expect.objectContaining({
            updateType: 'new-message',
            seq: 2,
        }));

        await vi.runAllTimersAsync();

        expect(applyMessages).not.toHaveBeenCalled();
        expect(markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(applySessions).toHaveBeenCalledTimes(1);
        expect(applySessions).toHaveBeenCalledWith([
            expect.objectContaining({
                id: 's-offscreen',
                seq: 2,
                updatedAt: 1_002,
                meaningfulActivityAt: 1_002,
            }),
        ]);
    });

    it('uses cache-only renderable projections for hidden hydrated sessions', async () => {
        storage.setState((prev) => ({
            ...prev,
            sessions: {
                ...prev.sessions,
                's-hidden-projection': {
                    ...buildSession('s-hidden-projection'),
                    encryptionMode: 'plain',
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 900,
                    meaningfulActivityAt: 1,
                },
            },
            settings: {
                ...prev.settings,
                transcriptStreamingCoalesceEnabled: true,
                transcriptStreamingCoalesceWindowMs: 50,
                transcriptStreamingCoalesceMaxBatchSize: 1_000,
            },
        }));
        storage.setState((prev) => ({
            ...prev,
            ...withActiveSessionListRows(prev, {
                's-hidden-projection': {
                    id: 's-hidden-projection',
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    active: false,
                    activeAt: 1,
                    archivedAt: null,
                    lastViewedSessionSeq: 1,
                    metadataVersion: 1,
                    agentStateVersion: 0,
                    metadata: { path: '/tmp', host: 'localhost' },
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 900,
                    hasUnreadMessages: false,
                    thinking: false,
                    thinkingAt: 0,
                    presence: 1,
                },

            }),
        }));

        const applySessions = vi.fn();
        const applyMessages = vi.fn();
        const markSessionTranscriptDeferred = vi.fn();
        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption,
            artifactDataKeys: new Map(),
            applySessions,
            fetchSessions: vi.fn(),
            applyMessages,
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 1),
            markSessionMaterializedMaxSeq: vi.fn(),
            markSessionTranscriptDeferred,
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainNewMessageUpdate({
                sessionId: 's-hidden-projection',
                messageId: 'm2',
                messageSeq: 2,
                text: 'hidden projection-only',
            }),
        });

        expect(applyMessages).not.toHaveBeenCalled();
        expect(applySessions).not.toHaveBeenCalled();
        expect(markSessionTranscriptDeferred).toHaveBeenCalledWith('s-hidden-projection', expect.objectContaining({
            updateType: 'new-message',
            seq: 2,
        }));

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-hidden-projection']).find(Boolean)).toEqual(
            expect.objectContaining({ seq: 2, updatedAt: 1_002, hasUnreadMessages: true }),
        );

        await vi.runAllTimersAsync();

        expect(applySessions).not.toHaveBeenCalled();
    });

    it('uses cache-only renderable projections for hidden hydrated message-updated updates', async () => {
        storage.setState((prev) => ({
            ...prev,
            sessions: {
                ...prev.sessions,
                's-hidden-updated': {
                    ...buildSession('s-hidden-updated'),
                    encryptionMode: 'plain',
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 900,
                    meaningfulActivityAt: 1,
                },
            },
            settings: {
                ...prev.settings,
                transcriptStreamingCoalesceEnabled: true,
                transcriptStreamingCoalesceWindowMs: 50,
                transcriptStreamingCoalesceMaxBatchSize: 1_000,
            },
        }));
        storage.setState((prev) => ({
            ...prev,
            ...withActiveSessionListRows(prev, {
                's-hidden-updated': {
                    id: 's-hidden-updated',
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    active: false,
                    activeAt: 1,
                    archivedAt: null,
                    lastViewedSessionSeq: 1,
                    metadataVersion: 1,
                    agentStateVersion: 0,
                    metadata: { path: '/tmp', host: 'localhost' },
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 900,
                    hasUnreadMessages: false,
                    thinking: false,
                    thinkingAt: 0,
                    presence: 1,
                },

            }),
        }));

        const applySessions = vi.fn();
        const applyMessages = vi.fn();
        const markSessionTranscriptStale = vi.fn();
        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption,
            artifactDataKeys: new Map(),
            applySessions,
            fetchSessions: vi.fn(),
            applyMessages,
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 1),
            markSessionMaterializedMaxSeq: vi.fn(),
            markSessionTranscriptStale,
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainMessageUpdatedUpdate({
                sessionId: 's-hidden-updated',
                messageId: 'm2',
                messageSeq: 2,
                text: 'hidden projection-only edit',
            }),
        });

        expect(applyMessages).not.toHaveBeenCalled();
        expect(applySessions).not.toHaveBeenCalled();
        expect(markSessionTranscriptStale).toHaveBeenCalledWith('s-hidden-updated', expect.objectContaining({
            updateType: 'message-updated',
            seq: 2,
            messageId: 'm2',
        }));

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-hidden-updated']).find(Boolean)).toEqual(
            expect.objectContaining({ seq: 2, updatedAt: 1_002, hasUnreadMessages: true }),
        );

        await vi.runAllTimersAsync();

        expect(applySessions).not.toHaveBeenCalled();
    });

    it('marks cache-only hidden renderables unread when a projected durable message advances past the read cursor', async () => {
        storage.setState((prev) => ({
            ...prev,
            sessions: {},
            ...withActiveSessionListRows(prev, {
                's-offscreen': {
                    id: 's-offscreen',
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    active: true,
                    activeAt: 1,
                    metadataVersion: 0,
                    agentStateVersion: 0,
                    metadata: null,
                    thinking: false,
                    thinkingAt: 0,
                    presence: 'online',
                    lastViewedSessionSeq: 1,
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 1,
                    hasUnreadMessages: false,
                },

            }),
            settings: {
                ...prev.settings,
                transcriptStreamingCoalesceEnabled: false,
            },
        }));

        const { sync } = await import('@/sync/sync');
        const refreshSessions = vi.spyOn(sync, 'refreshSessions');
        const applyMessages = vi.spyOn(storage.getState(), 'applyMessages');
        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption,
            artifactDataKeys: new Map(),
            applySessions: storage.getState().applySessions,
            fetchSessions: () => { void sync.refreshSessions(); },
            applyMessages: storage.getState().applyMessages,
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: () => 1,
            markSessionMaterializedMaxSeq: vi.fn(),
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            markSessionTranscriptDeferred: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainNewMessageUpdate({
                sessionId: 's-offscreen',
                messageId: 'm2',
                messageSeq: 2,
                text: 'off-screen',
            }),
        });

        expect(refreshSessions).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-offscreen']).find(Boolean)).toEqual(
            expect.objectContaining({ seq: 2, updatedAt: 1_002, hasUnreadMessages: true }),
        );
    });

    it('hydrates instead of projecting unread state for encrypted cache-only durable messages with unknown attention impact', async (context) => {
        storage.setState((prev) => ({
            ...prev,
            sessions: {},
            ...withActiveSessionListRows(prev, {
                's-cache-encrypted': {
                    id: 's-cache-encrypted',
                    seq: 10,
                    createdAt: 1,
                    updatedAt: 900,
                    meaningfulActivityAt: 800,
                    active: false,
                    activeAt: 1,
                    archivedAt: null,
                    lastViewedSessionSeq: 10,
                    metadataVersion: 1,
                    agentStateVersion: 0,
                    metadata: { path: '/tmp', host: 'localhost' },
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 900,
                    hasUnreadMessages: false,
                    thinking: false,
                    thinkingAt: 0,
                    presence: 1,
                },

            }),
            settings: {
                ...prev.settings,
                transcriptStreamingCoalesceEnabled: true,
                transcriptStreamingCoalesceWindowMs: 50,
                transcriptStreamingCoalesceMaxBatchSize: 1_000,
            },
        }));

        context.onTestFinished(retainVisibleSessionListSurfaces([
            { serverId: account.serverId, sessionId: 's-cache-encrypted' },
        ]));
        const fetchSessions = vi.fn();
        const hydrateSessionById = vi.fn();
        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption,
            artifactDataKeys: new Map(),
            applySessions: vi.fn(),
            fetchSessions,
            hydrateSessionById,
            applyMessages: vi.fn(),
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 10),
            markSessionMaterializedMaxSeq: vi.fn(),
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            markSessionTranscriptDeferred: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: await buildNewMessageUpdate({
                sessionId: 's-cache-encrypted',
                messageId: 'm-encrypted',
                messageSeq: 11,
            }),
        });

        expect(fetchSessions).not.toHaveBeenCalled();
        expect(hydrateSessionById).toHaveBeenCalledWith('s-cache-encrypted', 'socket-update-attention-unknown');
        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-encrypted']).find(Boolean)).toEqual(
            expect.objectContaining({
                seq: 10,
                updatedAt: 900,
                meaningfulActivityAt: 800,
                hasUnreadMessages: false,
            }),
        );

        await vi.runAllTimersAsync();

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-encrypted']).find(Boolean)).toEqual(
            expect.objectContaining({
                seq: 10,
                updatedAt: 900,
                meaningfulActivityAt: 800,
                hasUnreadMessages: false,
            }),
        );
    });

    it('keeps completed cache-only sessions read across consecutive trusted non-unread maintenance messages', async () => {
        storage.setState((prev) => ({
            ...prev,
            sessions: {},
            ...withActiveSessionListRows(prev, {
                's-cache-encrypted-maintenance-trusted': {
                    id: 's-cache-encrypted-maintenance-trusted',
                    seq: 10,
                    createdAt: 1,
                    updatedAt: 900,
                    meaningfulActivityAt: 800,
                    active: false,
                    activeAt: 1,
                    archivedAt: null,
                    lastViewedSessionSeq: 10,
                    metadataVersion: 1,
                    agentStateVersion: 0,
                    metadata: { path: '/tmp', host: 'localhost' },
                    latestTurnStatus: 'completed',
                    latestTurnStatusObservedAt: 900,
                    hasUnreadMessages: false,
                    thinking: false,
                    thinkingAt: 0,
                    presence: 1,
                },

            }),
            settings: {
                ...prev.settings,
                transcriptStreamingCoalesceEnabled: true,
                transcriptStreamingCoalesceWindowMs: 50,
                transcriptStreamingCoalesceMaxBatchSize: 1_000,
            },
        }));

        const fetchSessions = vi.fn();
        const applyMessages = vi.fn();
        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption,
            artifactDataKeys: new Map(),
            applySessions: vi.fn(),
            fetchSessions,
            applyMessages,
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 10),
            markSessionMaterializedMaxSeq: vi.fn(),
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            markSessionTranscriptDeferred: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: await buildNewMessageUpdate({
                sessionId: 's-cache-encrypted-maintenance-trusted',
                messageId: 'm-encrypted-maintenance-trusted',
                messageSeq: 11,
                attentionImpact: {
                    affectsUnread: false,
                    affectsMeaningfulActivity: false,
                },
            }),
        });

        expect(fetchSessions).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();

        await vi.runAllTimersAsync();

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-encrypted-maintenance-trusted']).find(Boolean)).toEqual(
            expect.objectContaining({
                seq: 11,
                updatedAt: 1_011,
                meaningfulActivityAt: 800,
                hasUnreadMessages: false,
            }),
        );

        await handleUpdateContainer({
            ...baseParams,
            updateData: await buildNewMessageUpdate({
                sessionId: 's-cache-encrypted-maintenance-trusted',
                messageId: 'm-encrypted-maintenance-trusted-2',
                messageSeq: 12,
                attentionImpact: {
                    affectsUnread: false,
                    affectsMeaningfulActivity: false,
                },
            }),
        });

        await vi.runAllTimersAsync();

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-encrypted-maintenance-trusted']).find(Boolean)).toEqual(
            expect.objectContaining({
                seq: 12,
                updatedAt: 1_012,
                meaningfulActivityAt: 800,
                hasUnreadMessages: false,
            }),
        );
    });

it('does not mark cache-only renderables unread or meaningful when a hidden durable new-message is auth maintenance', async () => {
        storage.setState((prev) => ({
            ...prev,
            sessions: {},
            ...withActiveSessionListRows(prev, {
                's-cache-auth-maintenance': {
                    id: 's-cache-auth-maintenance',
                    seq: 10,
                    createdAt: 1,
                    updatedAt: 900,
                    meaningfulActivityAt: 800,
                    active: false,
                    activeAt: 1,
                    archivedAt: null,
                    lastViewedSessionSeq: 10,
                    metadataVersion: 1,
                    agentStateVersion: 0,
                    metadata: { path: '/tmp', host: 'localhost' },
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 900,
                    hasUnreadMessages: false,
                    thinking: false,
                    thinkingAt: 0,
                    presence: 1,
                },

            }),
            settings: {
                ...prev.settings,
                transcriptStreamingCoalesceEnabled: true,
                transcriptStreamingCoalesceWindowMs: 50,
                transcriptStreamingCoalesceMaxBatchSize: 1_000,
            },
        }));

        const applyMessages = vi.fn();
        const fetchSessions = vi.fn();
        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption,
            artifactDataKeys: new Map(),
            applySessions: vi.fn(),
            fetchSessions,
            applyMessages,
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 10),
            markSessionMaterializedMaxSeq: vi.fn(),
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            markSessionTranscriptDeferred: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainAuthSwitchUpdate({
                sessionId: 's-cache-auth-maintenance',
                messageId: 'm-auth-switch',
                messageSeq: 11,
            }),
        });

        expect(fetchSessions).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-auth-maintenance']).find(Boolean)).toEqual(
            expect.objectContaining({
                seq: 10,
                updatedAt: 900,
                meaningfulActivityAt: 800,
                hasUnreadMessages: false,
            }),
        );

        await vi.runAllTimersAsync();

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-auth-maintenance']).find(Boolean)).toEqual(
            expect.objectContaining({
                seq: 11,
                updatedAt: 1_011,
                meaningfulActivityAt: 800,
                hasUnreadMessages: false,
            }),
        );
    });

    it('coalesces trailing cache-only renderable projections without delaying the first unread projection', async () => {
        replaceActiveSessionListRows([
            {
                id: 's-cache-coalesced',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                active: false,
                activeAt: 1,
                archivedAt: null,
                lastViewedSessionSeq: 1,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: 900,
                hasUnreadMessages: false,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const fetchSessions = vi.fn();
        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption,
            artifactDataKeys: new Map(),
            applySessions: vi.fn(),
            fetchSessions,
            applyMessages: vi.fn(),
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 1),
            markSessionMaterializedMaxSeq: vi.fn(),
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainNewMessageUpdate({
                sessionId: 's-cache-coalesced',
                messageId: 'm2',
                messageSeq: 2,
                text: 'first hidden durable update',
            }),
        });

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-coalesced']).find(Boolean)).toEqual(
            expect.objectContaining({ seq: 2, hasUnreadMessages: true }),
        );

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainNewMessageUpdate({
                sessionId: 's-cache-coalesced',
                messageId: 'm3',
                messageSeq: 3,
                text: 'trailing hidden durable update',
            }),
        });

        expect(fetchSessions).not.toHaveBeenCalled();
        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-coalesced']).find(Boolean)).toEqual(
            expect.objectContaining({ seq: 2, updatedAt: 1_002 }),
        );

        await vi.runAllTimersAsync();

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-coalesced']).find(Boolean)).toEqual(
            expect.objectContaining({ seq: 3, updatedAt: 1_003, hasUnreadMessages: true }),
        );
    });

    it('defers cache-only renderable projections while the unread state is already visible', async () => {
        replaceActiveSessionListRows([
            {
                id: 's-cache-already-unread',
                seq: 2,
                createdAt: 1,
                updatedAt: 1_002,
                active: false,
                activeAt: 1,
                archivedAt: null,
                lastViewedSessionSeq: 1,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: 900,
                hasUnreadMessages: true,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption,
            artifactDataKeys: new Map(),
            applySessions: vi.fn(),
            fetchSessions: vi.fn(),
            applyMessages: vi.fn(),
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 2),
            markSessionMaterializedMaxSeq: vi.fn(),
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainNewMessageUpdate({
                sessionId: 's-cache-already-unread',
                messageId: 'm3',
                messageSeq: 3,
                text: 'trailing unread update',
            }),
        });

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-already-unread']).find(Boolean)).toEqual(
            expect.objectContaining({ seq: 2, updatedAt: 1_002, hasUnreadMessages: true }),
        );

        await vi.runAllTimersAsync();

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-already-unread']).find(Boolean)).toEqual(
            expect.objectContaining({ seq: 3, updatedAt: 1_003, hasUnreadMessages: true }),
        );
    });

    it('keeps a same-timestamp higher-seq urgent cache-only projection after flushing a queued non-urgent patch', async () => {
        replaceActiveSessionListRows([
            {
                id: 's-cache-same-timestamp',
                seq: 10,
                createdAt: 1,
                updatedAt: 1_000,
                active: false,
                activeAt: 1,
                archivedAt: null,
                lastViewedSessionSeq: 10,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { path: '/tmp', host: 'localhost' },
                latestTurnStatus: null,
                latestTurnStatusObservedAt: null,
                hasUnreadMessages: false,
                hasPendingPermissionRequests: false,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            },
        ]);

        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption,
            artifactDataKeys: new Map(),
            applySessions: vi.fn(),
            fetchSessions: vi.fn(),
            applyMessages: vi.fn(),
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 10),
            markSessionMaterializedMaxSeq: vi.fn(),
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildUpdateSessionUpdate({
                id: 's-cache-same-timestamp',
                seq: 20,
                createdAt: 2_000,
                body: {
                    // A status change is urgent; only its observation timestamp queues here.
                    latestTurnStatusObservedAt: 2_000,
                },
            }),
        });

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-same-timestamp']).find(Boolean)).toEqual(
            expect.objectContaining({ seq: 10, latestTurnStatus: null, hasPendingPermissionRequests: false }),
        );

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildUpdateSessionUpdate({
                id: 's-cache-same-timestamp',
                seq: 21,
                createdAt: 2_000,
                body: {
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 2_000,
                    pendingPermissionRequestCount: 1,
                    pendingRequestObservedAt: 2_000,
                },
            }),
        });

        expect(Object.values(storage.getState().sessionListRowsByServerId).map((rows) => rows['s-cache-same-timestamp']).find(Boolean)).toEqual(
            expect.objectContaining({
                updatedAt: 2_000,
                latestTurnStatus: 'in_progress',
                hasPendingPermissionRequests: true,
                pendingRequestObservedAt: 2_000,
            }),
        );
    });

    it('drops queued off-screen new-message applies when the session is deleted', async () => {
        storage.setState((prev) => ({
            ...prev,
            sessions: {
                ...prev.sessions,
                's-offscreen': { ...buildSession('s-offscreen'), encryptionMode: 'plain' },
            },
            settings: {
                ...prev.settings,
                transcriptStreamingCoalesceEnabled: true,
                transcriptStreamingCoalesceWindowMs: 50,
                transcriptStreamingCoalesceMaxBatchSize: 1_000,
            },
        }));

        const applyMessages = vi.fn();
        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption: {
                getSessionEncryption: () => null,
                getMachineEncryption: () => null,
                removeSessionEncryption: () => {},
                decryptEncryptionKey: async () => null as Uint8Array | null,
                initializeMachines: async () => {},
            } as any,
            artifactDataKeys: new Map(),
            applySessions: vi.fn(),
            fetchSessions: vi.fn(),
            applyMessages,
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 1),
            markSessionMaterializedMaxSeq: vi.fn(),
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainNewMessageUpdate({
                sessionId: 's-offscreen',
                messageId: 'm2',
                messageSeq: 2,
                text: 'queued before delete',
            }),
        });

        expect(applyMessages).not.toHaveBeenCalled();

        await handleUpdateContainer({
            ...baseParams,
            updateData: {
                id: 'u_delete',
                seq: 200,
                createdAt: 2_000,
                body: {
                    t: 'delete-session',
                    sid: 's-offscreen',
                },
            } as ApiUpdateContainer,
        });

        await vi.runAllTimersAsync();

        expect(applyMessages).not.toHaveBeenCalled();
    });

    it('drops queued new-message work when the socket generation guard becomes stale', async () => {
        markSessionSurfaceVisible('s1');
        storage.setState((prev) => ({
            ...prev,
            sessions: {
                ...prev.sessions,
                s1: { ...buildSession('s1'), encryptionMode: 'plain' },
            },
            settings: {
                ...prev.settings,
                transcriptStreamingCoalesceEnabled: true,
                transcriptStreamingCoalesceWindowMs: 50,
                transcriptStreamingCoalesceMaxBatchSize: 1_000,
            },
        }));

        let shouldContinue = true;
        const applyMessages = vi.fn();
        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption: {
                getSessionEncryption: () => null,
                getMachineEncryption: () => null,
                removeSessionEncryption: () => {},
                decryptEncryptionKey: async () => null as Uint8Array | null,
                initializeMachines: async () => {},
            } as any,
            artifactDataKeys: new Map(),
            applySessions: vi.fn(),
            fetchSessions: vi.fn(),
            applyMessages,
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => 1),
            markSessionMaterializedMaxSeq: vi.fn(),
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            shouldContinue: () => shouldContinue,
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainNewMessageUpdate({ sessionId: 's1', messageId: 'm2', messageSeq: 2, text: 'leading' }),
        });
        socketApplyFrame.flushNow();
        await handleUpdateContainer({
            ...baseParams,
            updateData: buildPlainNewMessageUpdate({ sessionId: 's1', messageId: 'm3', messageSeq: 3, text: 'queued' }),
        });

        expect(applyMessages).toHaveBeenCalledTimes(1);

        shouldContinue = false;
        await vi.advanceTimersByTimeAsync(storage.getState().settings.transcriptStreamingCoalesceWindowMs);

        expect(applyMessages).toHaveBeenCalledTimes(1);
    });

    it('does not let a queued new-message overwrite a newer message-updated payload', async () => {
        markSessionSurfaceVisible('s1');
        storage.setState((prev) => ({
            ...prev,
            sessions: {
                ...prev.sessions,
                s1: { ...buildSession('s1'), encryptionMode: 'plain' },
            },
            settings: {
                ...prev.settings,
                transcriptStreamingCoalesceEnabled: true,
                transcriptStreamingCoalesceWindowMs: 50,
                transcriptStreamingCoalesceMaxBatchSize: 1_000,
            },
        }));

        const appliedTexts = new Map<string, string>();
        const sessionReceivedMessages = new Map<string, Map<string, number>>();
        const applyMessages = vi.fn((_sessionId: string, messages: Array<{ id: string; content: { type: 'text'; text: string } }>) => {
            for (const message of messages) {
                appliedTexts.set(message.id, message.content.text);
            }
        });
        let materializedMaxSeq = 1;
        const markSessionMaterializedMaxSeq = vi.fn((sessionId: string, seq: number) => {
            if (sessionId === 's1') {
                materializedMaxSeq = Math.max(materializedMaxSeq, Math.trunc(seq));
            }
        });

        const baseParams: Omit<Parameters<typeof handleUpdateContainer>[0], 'updateData'> = {
            encryption: {
                getSessionEncryption: () => null,
                getMachineEncryption: () => null,
                removeSessionEncryption: () => {},
                decryptEncryptionKey: async () => null as Uint8Array | null,
                initializeMachines: async () => {},
            } as any,
            artifactDataKeys: new Map(),
            applySessions: vi.fn(),
            fetchSessions: vi.fn(),
            applyMessages: applyMessages as any,
            sessionReceivedMessages,
            onSessionVisible: vi.fn(),
            isSessionMessagesLoaded: vi.fn(() => true),
            getSessionMaterializedMaxSeq: vi.fn(() => materializedMaxSeq),
            markSessionMaterializedMaxSeq,
            onMessageGapDetected: vi.fn(),
            assumeUsers: vi.fn(async () => {}),
            applyTodoSocketUpdates: vi.fn(async () => {}),
            invalidateMachines: vi.fn(),
            invalidateSessions: vi.fn(),
            invalidateArtifacts: vi.fn(),
            invalidateFriends: vi.fn(),
            invalidateFeed: vi.fn(),
            invalidateAutomations: vi.fn(),
            invalidateTodos: vi.fn(),
            log: { log: vi.fn() },
        };

        await handleUpdateContainer({
            ...baseParams,
            updateData: {
                id: 'u_leading',
                seq: 101,
                createdAt: 1_001,
                body: {
                    t: 'new-message',
                    delivery: 'full' as const,
                    sid: 's1',
                    message: {
                        id: 'm1',
                        seq: 2,
                        localId: null,
                        createdAt: 1_001,
                        updatedAt: 1_001,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'leading text' } } },
                    },
                },
            } as ApiUpdateContainer,
        });
        socketApplyFrame.flushNow();
        expect(appliedTexts.get('m1')).toBe('leading text');
        expect(applyMessages).toHaveBeenCalledTimes(1);

        await handleUpdateContainer({
            ...baseParams,
            updateData: {
                id: 'u_new',
                seq: 102,
                createdAt: 1_002,
                body: {
                    t: 'new-message',
                    delivery: 'full' as const,
                    sid: 's1',
                    message: {
                        id: 'm2',
                        seq: 3,
                        localId: null,
                        createdAt: 1_002,
                        updatedAt: 1_002,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'stale text' } } },
                    },
                },
            } as ApiUpdateContainer,
        });

        expect(applyMessages).toHaveBeenCalledTimes(1);
        // Admission to the existing new-message queue is not transcript apply,
        // and therefore cannot publish page/socket currentness.
        expect(sessionReceivedMessages.get('s1')?.get('m2')).toBeUndefined();

        await handleUpdateContainer({
            ...baseParams,
            updateData: {
                id: 'u_updated',
                seq: 103,
                createdAt: 1_003,
                body: {
                    t: 'message-updated',
                    delivery: 'full' as const,
                    sid: 's1',
                    message: {
                        id: 'm2',
                        seq: 3,
                        localId: null,
                        sidechainId: null,
                        createdAt: 1_002,
                        updatedAt: 1_003,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'fresh text' } } },
                    },
                },
            } as ApiUpdateContainer,
        });

        expect(appliedTexts.get('m2')).toBe('fresh text');
        expect(sessionReceivedMessages.get('s1')?.get('m2')).toBe(1_003);

        await vi.advanceTimersByTimeAsync(storage.getState().settings.transcriptStreamingCoalesceWindowMs);

        expect(appliedTexts.get('m2')).toBe('fresh text');
        expect(sessionReceivedMessages.get('s1')?.get('m2')).toBe(1_003);
    });
});
