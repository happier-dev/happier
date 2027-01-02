import { classifyInboxSessionCandidate } from '@/activity/presentation/buildInboxSessionPresentation';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { createSessionAccessFixture, createSessionViewerFixture } from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { resolveSessionViewerProjectionUpdate } from '@/sync/domains/session/readState/sessionViewer';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiUpdateContainer } from '@/sync/api/types/apiTypes';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import { registerSessionRealtimeTranscriptConsumer } from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import { setActiveServer } from '@/sync/domains/server/serverRuntime';
import { Encryption } from '@/sync/encryption/encryption';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { fetchAndApplyPendingMessagesV2 } from '@/sync/engine/pending/pendingQueueV2';
import { handleEphemeralSocketUpdate, handleUpdateContainer } from './socket';

/**
 * The pending -> committed handover ACROSS THE SOCKET, which is where its two halves actually race.
 *
 * The server settles a materialization as one transaction and publishes it as two bodies, in this
 * order (`apps/server/sources/app/session/pending/acceptedPendingSettlementCoordinator.ts`):
 * the committed `new-message` first, then `pending-changed` reporting the queue empty. The client
 * receives them in that order and must not invert it: `pending-changed` with `pendingCount === 0`
 * retires the pending rows, and if it runs before the committed twin is applied, the transcript
 * publishes a frame carrying NEITHER row for that utterance — the measured iOS excursion in
 * `.project/reviews/2026-08-01-send-transition/U2-app-data-revert.md` (44 rows -> 43 with the
 * pre-send tail -> 44).
 *
 * Inversion is the default without a barrier: socket events are dispatched without awaiting the
 * previous handler, the `new-message` path always yields (it awaits the stored-message read, plus a
 * decrypt for an e2ee session) and may hand its message to the apply coalescer, while the
 * `pending-changed` branch runs straight through. These tests drive both halves the way the socket
 * does — the message handler is started and NOT awaited before the pending body is handled.
 */

const SESSION_ID = 'session-crossover';
const LOCAL_ID = 'utterance-crossover';

const initialStorageState = storage.getState();
type HandleUpdateContainerParams = Parameters<typeof handleUpdateContainer>[0];

function buildSession(id: string): Session {
    return {
        id,
        seq: 1,
        createdAt: 1_000,
        updatedAt: 1_000,
        active: true,
        activeAt: 1_000,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        encryptionMode: 'plain',
    };
}

function durableServerPendingRow(): PendingMessage {
    return {
        id: LOCAL_ID,
        localId: LOCAL_ID,
        createdAt: 1_000,
        updatedAt: 1_000,
        source: 'server_pending',
        pendingDeliveryStatus: 'server_delivering',
        text: 'hello',
        rawRecord: { role: 'user', content: { type: 'text', text: 'hello' } },
    } as PendingMessage;
}

function buildCommittedTwinUpdate(params: Readonly<{ id: string; seq: number; localId: string | null }>): ApiUpdateContainer {
    return {
        id: `update-${params.id}`,
        seq: params.seq,
        createdAt: 2_000,
        body: {
            t: 'new-message',
            delivery: 'full' as const,
            sid: SESSION_ID,
            message: {
                id: params.id,
                seq: params.seq,
                localId: params.localId,
                createdAt: 2_000,
                updatedAt: 2_000,
                content: {
                    t: 'plain',
                    v: {
                        role: 'user',
                        content: { type: 'text', text: 'hello' },
                    },
                },
            },
        },
    } as ApiUpdateContainer;
}

function buildPendingChangedUpdate(params: Readonly<{ seq: number; pendingCount: number; pendingVersion: number }>): ApiUpdateContainer {
    return {
        id: `update-pending-${params.seq}`,
        seq: params.seq,
        createdAt: 2_100,
        body: {
            t: 'pending-changed',
            sid: SESSION_ID,
            sessionId: SESSION_ID,
            pendingVersion: params.pendingVersion,
            pendingCount: params.pendingCount,
        },
    } as ApiUpdateContainer;
}

function buildEmptyQueueUpdate(seq: number): ApiUpdateContainer {
    return buildPendingChangedUpdate({ seq, pendingCount: 0, pendingVersion: 4 });
}

function buildBaseParams(overrides: Partial<Omit<HandleUpdateContainerParams, 'updateData'>> = {}) {
    return {
        encryption: {
            getSessionEncryption: () => null,
            getMachineEncryption: () => null,
            removeSessionEncryption: () => {},
            decryptEncryptionKey: vi.fn(async () => null as Uint8Array | null),
            initializeMachines: vi.fn(async () => {}),
        } as unknown as HandleUpdateContainerParams['encryption'],
        artifactDataKeys: new Map(),
        applySessions: vi.fn(),
        fetchSessions: vi.fn(),
        applyMessages: (sessionId: string, messages: any) => storage.getState().applyMessages(sessionId, messages),
        onSessionVisible: vi.fn(),
        isSessionMessagesLoaded: vi.fn(() => true),
        getSessionMaterializedMaxSeq: vi.fn(() => 1),
        markSessionMaterializedMaxSeq: vi.fn(),
        onMessageGapDetected: vi.fn(),
        markSessionKnownRemoteSeq: vi.fn(),
        markSessionTranscriptDeferred: vi.fn(),
        markSessionTranscriptStale: vi.fn(),
        assumeUsers: vi.fn(async () => {}),
        invalidateMachines: vi.fn(),
        invalidateSessions: vi.fn(),
        invalidateArtifacts: vi.fn(),
        invalidateFriends: vi.fn(),
        invalidateFeed: vi.fn(),
        invalidateAutomations: vi.fn(),
        log: { log: vi.fn() },
        ...overrides,
    };
}

/** Does this published state carry a row — pending OR committed — for the utterance? */
function carriesTheUtterance(state: ReturnType<typeof storage.getState>): boolean {
    const pending = state.sessionPending[SESSION_ID]?.messages ?? [];
    if (pending.some((message) => (message.localId ?? message.id) === LOCAL_ID)) return true;
    const messagesById = state.sessionMessages[SESSION_ID]?.messagesById ?? {};
    return Object.values(messagesById).some((message: any) => message?.localId === LOCAL_ID);
}

describe('socket pending -> committed ordering', () => {
    let home: Awaited<ReturnType<typeof upsertServerProfile>>;
    let unregisterConsumer: (() => void) | null = null;
    let unsubscribe: (() => void) | null = null;

    beforeEach(async () => {
        // Only a saved Home delivers updates; the Session belongs to it.
        home = await upsertServerProfile({ serverUrl: 'https://crossover.example.test', name: 'Crossover' });
        await setActiveServer({ serverId: home.id });
        vi.useFakeTimers();
        storage.setState(initialStorageState, true);
        projectManager.clear();
        unregisterConsumer = registerSessionRealtimeTranscriptConsumer(SESSION_ID);
    });

    afterEach(async () => {
        // Flush the clock-owned coalescer before resetting its store. Otherwise a valid queued
        // Session from the previous fixture can become the next fixture's Session apply base.
        if (vi.isFakeTimers()) {
            await vi.runOnlyPendingTimersAsync();
            vi.useRealTimers();
        }
        unsubscribe?.();
        unsubscribe = null;
        unregisterConsumer?.();
        unregisterConsumer = null;
        storage.setState(initialStorageState, true);
        projectManager.clear();
    });

    function armSession(coalescing: Readonly<{ enabled: boolean; windowMs: number }>) {
        storage.getState().applySessions([{ ...buildSession(SESSION_ID), serverId: home.id }]);
        storage.setState((state: any) => ({
            settings: {
                ...state.settings,
                transcriptStreamingCoalesceEnabled: coalescing.enabled,
                transcriptStreamingCoalesceWindowMs: coalescing.windowMs,
                transcriptStreamingCoalesceMaxBatchSize: 64,
            },
        }));
        storage.getState().upsertPendingMessage(SESSION_ID, durableServerPendingRow());

        const framesWithoutTheUtterance: number[] = [];
        let frame = 0;
        unsubscribe = storage.subscribe((state) => {
            frame += 1;
            if (!carriesTheUtterance(state as any)) framesWithoutTheUtterance.push(frame);
        });
        return framesWithoutTheUtterance;
    }

    it.each(['plain', 'e2ee'] as const)('uses the Home’s %s remaining count in a cold App, both live and on read', async encryptionMode => {
        unregisterConsumer?.();
        unregisterConsumer = null;
        const viewer = createSessionViewerFixture({ readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null }, attention: {
            needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'status_only',
        } });
        const session = { ...buildSession(SESSION_ID), serverId: home.id, encryptionMode, viewer, access: createSessionAccessFixture(), pendingPermissionRequestCount: 2 };
        const row = buildSessionListRenderableFromSession(session);
        const currentRow = () => storage.getState().sessionListRowsByServerId[home.id]![SESSION_ID]!;
        function expectNeedsYou(session: typeof row, expected: boolean) {
            const candidate = buildSessionActivityAttention({ session, requestMachineReachability: 'unreachable' });
            expect.soft(candidate.hasAttention).toBe(expected);
            expect.soft(candidate.workStatus.bucket === 'needs_you').toBe(expected);
            expect.soft(classifyInboxSessionCandidate(candidate).view === 'needs_you').toBe(expected);
        }
        const remaining = () => currentRow().viewer?.remainingNativeRequestCountsV1?.permission;
        storage.setState({ sessionListRowsByServerId: { [home.id]: { [SESSION_ID]: row } } });
        expect(storage.getState().sessions[SESSION_ID]).toBeUndefined();
        expect(storage.getState().sessionPending[SESSION_ID]).toBeUndefined();
        expectNeedsYou(currentRow(), true);

        async function deliver(permission: number, version: number) {
            const updateData = {
                id: 'answer-kept-' + version, seq: version, createdAt: 2_100 + version,
                body: { t: 'pending-changed' as const, sid: SESSION_ID, pendingCount: 0, pendingVersion: version,
                    remainingNativeRequestCountsV1: { permission, userAction: 0, sharedActionConfirmation: 0, agentStateVersion: 1, pendingVersion: version } },
            };
            await handleUpdateContainer({ ...buildBaseParams({ sourceServerId: home.id }), updateData });
        }
        await deliver(1, 2);
        expectNeedsYou(currentRow(), true);
        expect(remaining()).toBe(1);
        await deliver(0, 3);
        expectNeedsYou(currentRow(), false);
        expect(remaining()).toBe(0);
        await deliver(1, 2);
        expectNeedsYou(currentRow(), false);
        // An AgentState write with no retained candidate need not send the newer field.
        await handleUpdateContainer({ ...buildBaseParams({ sourceServerId: home.id }), updateData: {
            id: 'new-unanswered-question', seq: 4, createdAt: 2_104,
            body: { t: 'update-session', id: SESSION_ID, agentState: { version: 2, value: null },
                pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0 },
        } });
        expectNeedsYou(currentRow(), true);
        expect(remaining()).toBe(1);
        // An out-of-order count for the old AgentState cannot quiet the new question.
        await deliver(0, 4);
        expectNeedsYou(currentRow(), true);
        expect(storage.getState().sessionPending[SESSION_ID]).toBeUndefined();

        const newViewer = resolveSessionViewerProjectionUpdate({ ...viewer, remainingNativeRequestCountsV1: { permission: 0, userAction: 0, sharedActionConfirmation: 0, agentStateVersion: 1, pendingVersion: 3 } }, undefined);
        expectNeedsYou({ ...row, viewer: newViewer }, false);
    });

    it('does not retire the pending row before the committed twin it is the receipt for', async () => {
        const framesWithoutTheUtterance = armSession({ enabled: false, windowMs: 0 });
        const params = buildBaseParams();

        // The socket dispatches handlers without awaiting the previous one.
        const committing = handleUpdateContainer({
            ...params,
            updateData: buildCommittedTwinUpdate({ id: 'committed-1', seq: 2, localId: LOCAL_ID }),
        });
        await handleUpdateContainer({ ...params, updateData: buildEmptyQueueUpdate(3) });
        await committing;

        expect(framesWithoutTheUtterance).toEqual([]);
        expect(storage.getState().sessionPending[SESSION_ID]?.messages ?? []).toHaveLength(0);
        expect(carriesTheUtterance(storage.getState())).toBe(true);
    });

    it('materializes messages queued in the apply coalescer before retiring the pending rows', async () => {
        const framesWithoutTheUtterance = armSession({ enabled: true, windowMs: 200 });
        const params = buildBaseParams();

        // A leading message opens the coalescer window, so the twin behind it is queued, not applied.
        await handleUpdateContainer({
            ...params,
            updateData: buildCommittedTwinUpdate({ id: 'unrelated-1', seq: 2, localId: null }),
        });
        const committing = handleUpdateContainer({
            ...params,
            updateData: buildCommittedTwinUpdate({ id: 'committed-1', seq: 3, localId: LOCAL_ID }),
        });
        await handleUpdateContainer({ ...params, updateData: buildEmptyQueueUpdate(4) });
        await committing;

        expect(framesWithoutTheUtterance).toEqual([]);
        expect(storage.getState().sessionPending[SESSION_ID]?.messages ?? []).toHaveLength(0);
        expect(carriesTheUtterance(storage.getState())).toBe(true);
    });

    /**
     * The Agent stores an answer and then sends its last live frame. The Home relays a live frame at
     * once but announces a stored row only after writing it, so the live frame can arrive first. The
     * stored row is then older than the text on screen, but only it knows the answer's place in the
     * conversation.
     */
    it('places a finished answer above the next message when its last live frame overtook the stored answer', async () => {
        armSession({ enabled: true, windowMs: 200 });
        const params = buildBaseParams();
        const answerRecord = (text: string, updatedAtMs: number, segmentState: 'streaming' | 'complete') => ({
            role: 'agent',
            content: { type: 'acp', agentId: 'agent', data: { type: 'message', message: text } },
            meta: {
                happierStreamSegmentV1: {
                    v: 1,
                    segmentKind: 'assistant',
                    segmentLocalId: 'answer-1',
                    segmentState,
                    startedAtMs: 2_000,
                    updatedAtMs,
                },
            },
        });
        const sendLiveAnswer = (tick: number, text: string, updatedAtMs: number, segmentState: 'streaming' | 'complete') => (
            handleEphemeralSocketUpdate({
                update: {
                    type: 'transcript-stream-segment',
                    sessionId: SESSION_ID,
                    message: {
                        localId: 'answer-1',
                        messageRole: 'agent',
                        tick,
                        content: { t: 'plain', v: answerRecord(text, updatedAtMs, segmentState) },
                        createdAt: 2_000,
                        updatedAt: updatedAtMs,
                    },
                },
                addActivityUpdate: () => {},
                addMachineActivityUpdate: () => {},
                getSessionEncryption: () => null,
                getSession: () => storage.getState().sessions[SESSION_ID],
                applyMessages: params.applyMessages,
            })
        );
        const storedAnswer = {
            id: 'update-answer-1',
            seq: 3,
            createdAt: 2_000,
            body: {
                t: 'new-message',
                delivery: 'full' as const,
                sid: SESSION_ID,
                message: {
                    id: 'stored-answer-1',
                    seq: 3,
                    localId: 'answer-1',
                    createdAt: 2_000,
                    updatedAt: 2_100,
                    content: { t: 'plain', v: answerRecord('The answer', 2_100, 'complete') },
                },
            },
        } as ApiUpdateContainer;

        const readConversation = () => {
            const messages = storage.getState().sessionMessages[SESSION_ID]!;
            return messages.messageIdsOldestFirst.map((id) => {
                const message = messages.messagesById[id]!;
                return { kind: message.kind, seq: message.seq ?? null, text: 'text' in message ? message.text : null };
            });
        };

        await handleUpdateContainer({
            ...params,
            updateData: buildCommittedTwinUpdate({ id: 'question-1', seq: 2, localId: null }),
        });
        await sendLiveAnswer(1, 'The ans', 2_050, 'streaming');
        await sendLiveAnswer(2, 'The answer', 2_140, 'complete');
        await vi.advanceTimersByTimeAsync(1_000);
        // Before its stored row arrives, the answer is the newest thing on screen and has no place yet.
        expect(readConversation()).toEqual([
            { kind: 'user-text', seq: 2, text: 'hello' },
            { kind: 'agent-text', seq: null, text: 'The answer' },
        ]);
        await handleUpdateContainer({ ...params, updateData: storedAnswer });
        await handleUpdateContainer({
            ...params,
            updateData: buildCommittedTwinUpdate({ id: 'question-2', seq: 4, localId: null }),
        });
        await vi.advanceTimersByTimeAsync(1_000);

        const settled = [
            { kind: 'user-text', seq: 2, text: 'hello' },
            { kind: 'agent-text', seq: 3, text: 'The answer' },
            { kind: 'user-text', seq: 4, text: 'hello' },
        ];
        expect(readConversation()).toEqual(settled);

        // The same stored answer again changes nothing.
        const before = storage.getState().sessionMessages[SESSION_ID]!.messageIdsOldestFirst;
        await handleUpdateContainer({ ...params, updateData: storedAnswer });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(readConversation()).toEqual(settled);
        expect(storage.getState().sessionMessages[SESSION_ID]!.messageIdsOldestFirst).toBe(before);
    });

    /**
     * The barrier delays only the ROW RETIREMENT. The session-level pending count is a whole-session
     * write through `socketSessionApplyCoalescer`, and the next body builds on the QUEUED session
     * (`getSocketSessionApplyBase`), so deferring that write would let a newer `pending-changed`
     * apply first and then be overwritten by this older, smaller count — a session listed as having
     * an empty queue while a message is still queued in it.
     */
    it('does not let a delayed empty-queue body overwrite a newer pending count', async () => {
        armSession({ enabled: false, windowMs: 0 });
        const params = buildBaseParams({
            applySessions: (sessions: any) => storage.getState().applySessions(sessions),
        });

        const committing = handleUpdateContainer({
            ...params,
            updateData: buildCommittedTwinUpdate({ id: 'committed-1', seq: 2, localId: LOCAL_ID }),
        });
        // The empty-queue body is held by the barrier; the user's NEXT message is queued meanwhile.
        const retiring = handleUpdateContainer({ ...params, updateData: buildEmptyQueueUpdate(3) });
        await handleUpdateContainer({
            ...params,
            updateData: buildPendingChangedUpdate({ seq: 4, pendingCount: 1, pendingVersion: 5 }),
        });
        await retiring;
        await committing;
        await vi.runOnlyPendingTimersAsync();

        const session = storage.getState().sessions[SESSION_ID];
        expect(session?.pendingCount).toBe(1);
        expect(session?.pendingVersion).toBe(5);
    });

    /**
     * The SECOND writer that retires pending rows. `pending-changed` is not the only receipt for a
     * materialization: a pending snapshot captured after the settlement transaction answers with an
     * EMPTY queue, and `SessionPendingMessagesRefresh` re-issues that GET on every `pendingVersion`
     * change — i.e. on the very body that reports the settlement. On a client whose committed twin
     * is still being read/decrypted, that empty response retires the row while the twin has not
     * landed, which is the same void frame from the other transport.
     */
    it('does not let an empty pending snapshot retire the row before the committed twin lands', async () => {
        // The twin is RECEIVED but not yet applied: it sits in the apply coalescer's open window,
        // which is the state a slow client is in for as long as that window lasts.
        const framesWithoutTheUtterance = armSession({ enabled: true, windowMs: 200 });
        const params = buildBaseParams();
        const encryption = await Encryption.create(new Uint8Array(32).fill(6));

        await handleUpdateContainer({
            ...params,
            updateData: buildCommittedTwinUpdate({ id: 'unrelated-1', seq: 2, localId: null }),
        });
        const committing = handleUpdateContainer({
            ...params,
            updateData: buildCommittedTwinUpdate({ id: 'committed-1', seq: 3, localId: LOCAL_ID }),
        });
        await fetchAndApplyPendingMessagesV2({
            sessionId: SESSION_ID,
            encryption,
            outboxScope: { serverId: home.id, accountId: 'account' },
            isOutboxScopeCurrent: () => true,
            request: async () => new Response(
                JSON.stringify({ pending: [] }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        });
        await committing;

        expect(framesWithoutTheUtterance).toEqual([]);
        expect(carriesTheUtterance(storage.getState())).toBe(true);
    });

    it('publishes a queued settlement version before an older pending snapshot can finish', async () => {
        armSession({ enabled: false, windowMs: 0 });
        const params = buildBaseParams({ applySessions: (sessions) => storage.getState().applySessions(sessions) });
        const serverId = home.id;
        const encryption = await Encryption.create(new Uint8Array(32).fill(6));
        vi.useFakeTimers();
        try {
            // The first session apply opens the window; the settlement behind it would be queued.
            await handleUpdateContainer({ ...params, updateData: buildPendingChangedUpdate({ seq: 2, pendingCount: 1, pendingVersion: 3 }) });
            let release!: () => void;
            const gate = new Promise<void>((resolve) => { release = resolve; });
            const oldRefresh = fetchAndApplyPendingMessagesV2({
                sessionId: SESSION_ID, encryption,
                outboxScope: { serverId, accountId: 'account' }, isOutboxScopeCurrent: () => true,
                request: async () => {
                    await gate;
                    return Response.json({ pending: [{
                        localId: LOCAL_ID, status: 'queued', deliveryState: 'delivering', position: 0,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello' } } },
                        createdAt: 1_000, updatedAt: 1_000, discardedAt: null, discardedReason: null,
                    }] });
                },
            });
            await handleUpdateContainer({ ...params, updateData: buildEmptyQueueUpdate(3) });
            const publishedVersion = storage.getState().sessions[SESSION_ID]?.pendingVersion;
            const publishedHome = storage.getState().sessions[SESSION_ID]?.serverId;
            const cachedVersion = storage.getState().sessionListRowsByServerId[serverId]?.[SESSION_ID]?.pendingVersion;
            release();
            await oldRefresh;
            expect(publishedVersion).toBe(4);
            expect({ publishedHome, cachedVersion }).toEqual({ publishedHome: serverId, cachedVersion: 4 });
            expect(storage.getState().sessionPending[SESSION_ID]?.messages ?? []).toEqual([]);
            expect(storage.getState().sessions[SESSION_ID]?.pendingVersion).toBe(4);
        } finally {
            await vi.runOnlyPendingTimersAsync();
            vi.useRealTimers();
        }
    });

    it('still retires the pending rows when no message materialization is in flight', async () => {
        armSession({ enabled: false, windowMs: 0 });
        const params = buildBaseParams();

        await handleUpdateContainer({ ...params, updateData: buildEmptyQueueUpdate(2) });

        expect(storage.getState().sessionPending[SESSION_ID]?.messages ?? []).toHaveLength(0);
    });
});

describe('socket pending-changed receipt scope', () => {
    let unregisterConsumer: (() => void) | null = null;

    beforeEach(() => {
        storage.setState(initialStorageState, true);
        projectManager.clear();
        unregisterConsumer = registerSessionRealtimeTranscriptConsumer(SESSION_ID);
    });

    afterEach(() => {
        unregisterConsumer?.();
        unregisterConsumer = null;
        storage.setState(initialStorageState, true);
        projectManager.clear();
    });

    it.each(['plain', 'e2ee'] as const)('does not withdraw a %s kept answer when the ordinary queue is empty', async mode => {
        const { activatePendingQueueScope, createPendingQueueEncryption, getSessionEncryptionOrThrow } = await import('../pending/pendingQueueV2.testHelpers');
        const { fetchAndApplyPendingMessagesV2 } = await import('../pending/pendingQueueV2');
        const { listWaitingSessionAnswerIds } = await import('../pending/readWaitingSessionAnswer');
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const { socketRpcCodec } = await import('@happier-dev/sync-client');
        const scope = { serverId: 'native-answer.home.test', accountId: 'reader' };
        await activatePendingQueueScope(scope);
        storage.getState().applySessions([{ ...buildSession(SESSION_ID), serverId: scope.serverId, encryptionMode: mode }]);
        const encryption = mode === 'e2ee' ? await createPendingQueueEncryption({ sessionId: SESSION_ID }) : null;
        const localId = 'c'.repeat(32);
        const first = { id: 'first', turnId: 'turn', createdAt: 1 };
        const second = { id: 'second', turnId: 'turn', createdAt: 2 };
        const answer = { id: second.id, turnId: second.turnId, requestCreatedAt: second.createdAt, approved: true, answers: { Build: ['Sideload'] } };
        const content = encryption ? { t: 'encrypted', c: await socketRpcCodec.encodeParams(
            { mode: 'e2ee', cipher: getSessionEncryptionOrThrow({ encryption, sessionId: SESSION_ID }) }, answer,
            { method: `${SESSION_ID}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`, callId: localId },
        ) } : { t: 'plain', v: answer };
        const read = () => fetchAndApplyPendingMessagesV2({
            sessionId: SESSION_ID, outboxScope: scope, encryption,
            request: async () => Response.json({ pendingVersion: 4, pending: [{
                localId, position: 0, createdAt: 2, updatedAt: 2, messageRole: 'user', authorAccountId: scope.accountId,
                requestedAction: { v: 3, kind: 'respond_to_agent' }, status: 'queued', content,
            }] }),
        });
        const answered = () => listWaitingSessionAnswerIds(storage.getState().sessionPending[SESSION_ID]?.messages, [first, second], scope);

        // A prior read can complete before the socket notification. The Home's count excludes native answers.
        await read();
        expect(answered()).toEqual([second.id]);
        await handleUpdateContainer({ ...buildBaseParams(), updateData: buildEmptyQueueUpdate(2) });
        expect(answered()).toEqual([second.id]);
        await read();
        expect(answered()).toEqual([second.id]);
    });

    it('keeps a retained Team refusal when a later message clears the main queue', async () => {
        storage.getState().applySessions([buildSession(SESSION_ID)]);
        storage.getState().upsertPendingMessage(SESSION_ID, {
            ...durableServerPendingRow(),
            id: 'refused-input',
            localId: 'refused-input',
            pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'team_access_removed',
        });
        storage.getState().upsertPendingMessage(SESSION_ID, durableServerPendingRow());
        const params = buildBaseParams();

        await handleUpdateContainer({
            ...params,
            updateData: buildCommittedTwinUpdate({ id: 'later-input', seq: 2, localId: LOCAL_ID }),
        });
        await handleUpdateContainer({ ...params, updateData: buildEmptyQueueUpdate(3) });

        expect(storage.getState().sessionPending[SESSION_ID]?.messages)
            .toMatchObject([{ localId: 'refused-input', pendingDeliveryBlockedReason: 'team_access_removed' }]);
    });

    it('keeps an exact Run-target row when a Run-scoped body reports the main queue empty', async () => {
        storage.getState().applySessions([buildSession(SESSION_ID)]);
        storage.getState().upsertPendingMessage(SESSION_ID, durableServerPendingRow());
        storage.getState().upsertPendingMessage(SESSION_ID, {
            ...durableServerPendingRow(),
            id: 'run-row-1',
            localId: 'run-row-1',
            recipient: { kind: 'execution_run', runId: 'run_a' },
        });
        const params = buildBaseParams();

        await handleUpdateContainer({
            ...params,
            updateData: {
                ...buildEmptyQueueUpdate(2),
                body: {
                    ...(buildEmptyQueueUpdate(2) as { body: Record<string, unknown> }).body,
                    recipient: { kind: 'execution_run', runId: 'run_a' },
                },
            } as ApiUpdateContainer,
        });

        expect((storage.getState().sessionPending[SESSION_ID]?.messages ?? []).map((message) => message.localId))
            .toEqual(['run-row-1']);
    });

    it('keeps two held Run exchanges distinct through socket refresh and reload', async () => {
        const { activatePendingQueueScope } = await import('../pending/pendingQueueV2.testHelpers');
        const { fetchAndApplyPendingMessagesV2 } = await import('../pending/pendingQueueV2');
        const scope = { serverId: 'native-answer.home.test', accountId: 'reader' };
        await activatePendingQueueScope(scope);
        const session = { ...buildSession(SESSION_ID), serverId: scope.serverId, encryptionMode: 'plain' as const };
        storage.getState().applySessions([session]);
        const rows = [
            { localId: 'held-one', recipient: { kind: 'execution_run', runId: 'run_a' },
                autonomousExchangeRoot: { sessionId: 'root-source', localId: 'first-input' } },
            { localId: 'held-two', recipient: { kind: 'execution_run', runId: 'run_b' },
                autonomousExchangeRoot: { sessionId: 'root-source', localId: 'second-input' } },
        ] as const;
        const fetchRow = (row: typeof rows[number]) => fetchAndApplyPendingMessagesV2({
            sessionId: SESSION_ID, recipient: row.recipient, outboxScope: scope, encryption: null,
            request: async () => Response.json({
                pendingVersion: row.localId === 'held-one' ? 4 : 5, pending: [{ ...row, position: 0, createdAt: 1, updatedAt: 1, messageRole: 'user',
                    status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'autonomous_check_in',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: row.localId } } } }],
            }),
        });
        const refreshes: Array<ReturnType<typeof fetchRow>> = [];
        const params = buildBaseParams({
            refreshPendingForRecipient: async (sessionId, recipient) => {
                expect(sessionId).toBe(SESSION_ID);
                const row = rows.find(candidate => candidate.recipient.runId === recipient.runId);
                if (!row) throw new Error('Unexpected refresh recipient');
                const refresh = fetchRow(row);
                refreshes.push(refresh);
                await refresh;
            },
        });
        for (const [index, row] of rows.entries()) {
            const notice = buildPendingChangedUpdate({ seq: index + 2, pendingCount: 0, pendingVersion: index + 4 });
            await handleUpdateContainer({ ...params, updateData: {
                ...notice, body: { ...notice.body, recipient: row.recipient },
            } as ApiUpdateContainer });
        }
        expect(refreshes).toHaveLength(2);
        await Promise.all(refreshes);
        const expected = rows.map(row => ({ localId: row.localId, recipient: row.recipient,
            pendingDeliveryBlockedReason: 'autonomous_check_in', pendingAutonomousExchangeRoot: row.autonomousExchangeRoot }));
        expect(storage.getState().sessionPending[SESSION_ID]?.messages)
            .toEqual(expect.arrayContaining(expected.map(row => expect.objectContaining(row))));
        storage.setState(initialStorageState, true);
        await activatePendingQueueScope(scope);
        storage.getState().applySessions([session]);
        await Promise.all(rows.map(fetchRow));
        expect(storage.getState().sessionPending[SESSION_ID]?.messages)
            .toEqual(expect.arrayContaining(expected.map(row => expect.objectContaining(row))));
    });

    it('refreshes the exact Run target on a recipient-bearing receipt and leaves a main-only receipt to the count', async () => {
        storage.getState().applySessions([buildSession(SESSION_ID)]);
        const refreshPendingForRecipient = vi.fn(async () => undefined);
        const params = buildBaseParams({ refreshPendingForRecipient });

        // The main count never speaks for a Run target; its receipt is the target's own snapshot.
        await handleUpdateContainer({
            ...params,
            updateData: {
                ...buildPendingChangedUpdate({ seq: 2, pendingCount: 0, pendingVersion: 5 }),
                body: {
                    ...(buildPendingChangedUpdate({ seq: 2, pendingCount: 0, pendingVersion: 5 }) as { body: Record<string, unknown> }).body,
                    recipient: { kind: 'execution_run', runId: 'run_a' },
                },
            } as ApiUpdateContainer,
        });
        expect(refreshPendingForRecipient).toHaveBeenCalledTimes(1);
        expect(refreshPendingForRecipient).toHaveBeenCalledWith(SESSION_ID, { kind: 'execution_run', runId: 'run_a' });

        await handleUpdateContainer({
            ...params,
            updateData: buildPendingChangedUpdate({ seq: 3, pendingCount: 1, pendingVersion: 6 }),
        });
        expect(refreshPendingForRecipient).toHaveBeenCalledTimes(1);
    });
});
