import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

beforeAll(loadSyncSingletonForTests);

import type { Encryption } from '@/sync/encryption/encryption';
import { settleSentMessageRow, showSentMessage } from '@/components/sessions/composer/sentMessageCustody';
import { projectAcceptedNewSessionFirstTurn, projectLaunchingNewSessionFirstTurn } from '@/components/sessions/new/navigation/presentCreatedNewSession';
import { storage } from '@/sync/domains/state/storage';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { sync } from '@/sync/sync';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { hasUncommittedLocalOutboundProjection } from '@/sync/store/domains/pending';

import { enqueuePendingMessageV2, fetchAndApplyPendingMessagesV2 } from './pendingQueueV2';
import {
    buildSession,
    createPendingQueueEncryption,
    currentPendingEnqueueAck,
    encryptRawRecordForPending,
    resetPendingQueueState,
} from './pendingQueueV2.testHelpers';

/**
 * A Direct Session's Home stores no message row, and its list leaves out what the Agent has taken
 * (`buildVisiblePendingDiscardedWhere`). So an accepted message that a later read no longer names was taken.
 */

const sessionId = 'direct-session';
const scope = { serverId: 'server-a', accountId: 'account-a' } as const;
/** The id the App and the computer both derive for a Session's first message. */
const FIRST = buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: `create:v1:${'a'.repeat(43)}` });

type HomeRow = Readonly<{ localId: string }> & Record<string, unknown>;

const rawRecord = (text: string) => ({ role: 'user' as const, content: { type: 'text' as const, text }, meta: {} });

const projectFirstMessage = () => projectAcceptedNewSessionFirstTurn({ sessionId, localId: FIRST, text: FIRST, authorScope: scope });

const listedSession = () =>
    readSessionListRowForServerId(storage.getState().sessionListRowsByServerId, scope.serverId, sessionId);

const shownLocalIds = () => (storage.getState().sessionPending[sessionId]?.messages ?? []).map(message => message.localId);

describe.each(['plain', 'e2ee'] as const)('messages of a Direct Session (%s)', encryptionMode => {
    let encryption: Encryption;
    let revision = 0;
    /** The Home's answer to a queue read. Each test starts offline. */
    let home: () => Promise<Response>;

    const read = (options: Pick<Parameters<typeof fetchAndApplyPendingMessagesV2>[0], 'reason' | 'invalidateSnapshot' | 'recipient'>) =>
        fetchAndApplyPendingMessagesV2({ sessionId, encryption, outboxScope: scope, isOutboxScopeCurrent: () => true, ...options,
            request: () => home() });

    beforeEach(async () => {
        await resetPendingQueueState(scope);
        revision = 0;
        home = async () => { throw new TypeError('Network request failed'); };
        // The signed-in connection behind the App's own read; the read itself is the real one.
        vi.spyOn(sync, 'fetchPendingMessages').mockImplementation((_id, _scope, recipient, options) => read({ ...options, recipient }));
        encryption = await createPendingQueueEncryption({ sessionId });
        storage.getState().applySessions([buildSession({ sessionId,
            overrides: { serverId: scope.serverId, encryptionMode, currentStorageState: 'machine_only', pendingCount: 0, pendingVersion: 0 } })]);
    });

    afterEach(() => { vi.restoreAllMocks(); });

    const waitingRow = async (localId: string, overrides: Record<string, unknown> = {}): Promise<HomeRow> => ({
        localId, messageRole: 'user', status: 'queued', deliveryState: null, deliveryBlockedReason: null, position: 0,
        content: encryptionMode === 'plain' ? { t: 'plain', v: rawRecord(localId) }
            : { t: 'encrypted', c: await encryptRawRecordForPending({ encryption, sessionId, rawRecord: rawRecord(localId) }) },
        requestedAction: { v: 1, kind: 'enqueue' }, createdAt: 1_000, updatedAt: 1_100, discardedAt: null, discardedReason: null,
        ...overrides,
    });

    /** What a `pending-changed` notice does: the new count and revision, the prune at zero, then the read. */
    async function homeReports(
        rows: readonly HomeRow[], pendingCount = rows.filter(row => row.status === 'queued').length,
    ): Promise<void> {
        revision += 1;
        storage.getState().applySessions([{ ...storage.getState().sessions[sessionId]!, pendingCount, pendingVersion: revision }]);
        if (pendingCount === 0) storage.getState().pruneServerPendingMessages(sessionId);
        home = async () => Response.json({ pending: rows, pendingCount, pendingVersion: revision });
        await read({ reason: 'session_open' });
    }

    const send = (localId: string) => enqueuePendingMessageV2({ sessionId, localId, text: localId, encryption, outboxScope: scope,
        serverWireMode: 'pending_input_v5', request: async (_path, init) => currentPendingEnqueueAck(init) });

    it('takes the first message away once the Agent has it', async () => {
        projectFirstMessage();
        await homeReports([await waitingRow(FIRST)]);
        expect(shownLocalIds()).toEqual([FIRST]);
        await homeReports([]);
        expect(shownLocalIds()).toEqual([]);
    });

    it('takes the first message away when the App never saw it waiting', async () => {
        projectFirstMessage();
        await homeReports([]);
        expect(shownLocalIds()).toEqual([]);
        // Nothing is left that would keep asking for a stored transcript row.
        expect(hasUncommittedLocalOutboundProjection(storage.getState(), sessionId)).toBe(false);
    });

    it('takes the first message away when its start is confirmed after the Agent took it', async () => {
        projectLaunchingNewSessionFirstTurn({ sessionId, localId: FIRST, text: FIRST });
        await homeReports([]);
        // Until the start is confirmed the App can't tell a taken message from one that never arrived.
        expect(shownLocalIds()).toEqual([FIRST]);
        projectFirstMessage();
        await vi.waitFor(() => expect(shownLocalIds()).toEqual([]));
    });

    it('keeps an accepted message while only a list read before it is known', async () => {
        // Something else went through the queue first, so the App already knows a list without this message.
        await homeReports([]);
        const waiting = await waitingRow(FIRST);
        const olderList = createDeferred<Response>();
        home = () => olderList.promise;
        const olderRead = read({ invalidateSnapshot: true });
        await Promise.resolve();
        // Accepted, and the App is offline before it could read again.
        home = async () => { throw new TypeError('Network request failed'); };
        projectFirstMessage();
        olderList.resolve(Response.json({ pending: [], pendingCount: 0, pendingVersion: revision }));
        await olderRead.catch(() => undefined);
        await vi.waitFor(() => expect(sync.fetchPendingMessages).toHaveBeenCalled());
        expect(shownLocalIds()).toEqual([FIRST]);
        // Online again: the Home names it, then no longer.
        await homeReports([waiting]);
        expect(shownLocalIds()).toEqual([FIRST]);
        await homeReports([]);
        expect(shownLocalIds()).toEqual([]);
    });

    it('keeps a message another device sent until the Home stops naming it', async () => {
        await homeReports([await waitingRow('from-the-phone')]);
        expect(shownLocalIds()).toEqual(['from-the-phone']);
        await read({ invalidateSnapshot: true });
        expect(shownLocalIds()).toEqual(['from-the-phone']);
        await homeReports([]);
        expect(shownLocalIds()).toEqual([]);
    });

    it('takes a second and a third message away, one of them sent while the Agent works', async () => {
        projectFirstMessage();
        await homeReports([]);
        await send('second');
        await homeReports([await waitingRow('second', { deliveryState: 'delivering' })]);
        await send('third');
        await homeReports([await waitingRow('third')]);
        expect(shownLocalIds()).toEqual(['third']);
        await homeReports([]);
        expect(shownLocalIds()).toEqual([]);
    });

    it.each(['team_access_removed', 'unsupported_action'] as const)(
        'clears optimistic activity when the Home blocks the current send (%s)', async (reason) => {
            await send('previous-send');
            const earlierRefusal = await waitingRow('previous-send', {
                deliveryStatus: { status: 'blocked', reason, disposition: 'rejected_before_effect' },
            });
            await send('current-send');
            const currentOptimism = storage.getState().sessions[sessionId]?.optimisticThinkingAt;
            expect(currentOptimism).toEqual(expect.any(Number));

            const queued = await waitingRow('current-send');
            await homeReports([earlierRefusal, queued], 1);
            expect(storage.getState().sessions[sessionId]?.optimisticThinkingAt).toBe(currentOptimism);
            expect(listedSession()?.optimisticThinkingAt).toBe(currentOptimism);

            const blocked = { ...queued, deliveryStatus: earlierRefusal.deliveryStatus };
            await homeReports([earlierRefusal, blocked], 0);
            expect(storage.getState().sessionPending[sessionId]?.messages).toEqual(expect.arrayContaining([
                expect.objectContaining({ localId: 'current-send', pendingDeliveryStatus: 'blocked',
                    pendingDeliveryBlockedReason: reason, pendingDeliveryDisposition: 'rejected_before_effect' }),
            ]));
            expect(storage.getState().sessions[sessionId]?.optimisticThinkingAt).toBeNull();
            expect(listedSession()?.optimisticThinkingAt).toBeNull();
        },
    );

    it('keeps a message the Agent has not taken', async () => {
        projectFirstMessage();
        await homeReports([await waitingRow(FIRST, { deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' })]);
        expect(shownLocalIds()).toEqual([FIRST]);
    });

    it('keeps a message that ended without being taken among the unsent ones', async () => {
        projectFirstMessage();
        await homeReports([await waitingRow(FIRST, { status: 'discarded', discardedAt: 2_000, discardedReason: 'manual' })]);
        expect(shownLocalIds()).toEqual([]);
        expect(storage.getState().sessionPending[sessionId]?.discarded.map(message => message.localId)).toEqual([FIRST]);
    });

    it('keeps an accepted message in an ordinary Session until its transcript row arrives', async () => {
        storage.getState().applySessions([{ ...storage.getState().sessions[sessionId]!, currentStorageState: 'hosted' }]);
        projectFirstMessage();
        await homeReports([]);
        expect(shownLocalIds()).toEqual([FIRST]);
    });

    it('keeps a message sent to a Run while its queue cannot be read, until the Home stops naming it', async () => {
        storage.getState().applySessions([{ ...storage.getState().sessions[sessionId]!, currentStorageState: 'hosted' }]);
        const recipient = { kind: 'execution_run' as const, runId: 'run-1' };
        const message = { lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) }, sessionId, localId: 'to-the-run', recipient };
        showSentMessage(message, { text: 'to-the-run' });
        settleSentMessageRow(message, true);
        await vi.waitFor(() => expect(sync.fetchPendingMessages).toHaveBeenCalled());
        await Promise.allSettled(vi.mocked(sync.fetchPendingMessages).mock.results.map(result => result.value));
        expect(shownLocalIds()).toEqual(['to-the-run']);

        const runQueue = async (pending: readonly HomeRow[]) => {
            revision += 1;
            home = async () => Response.json({ pending, pendingCount: 0, pendingVersion: revision });
            await read({ recipient });
        };
        await runQueue([await waitingRow('to-the-run', { recipient })]);
        expect(shownLocalIds()).toEqual(['to-the-run']);
        await runQueue([]);
        expect(shownLocalIds()).toEqual([]);

        // Taken before this App read the queue again: nothing stays beside the delivered message.
        const taken = { ...message, localId: 'taken-at-once' };
        showSentMessage(taken, { text: 'taken-at-once' });
        home = async () => Response.json({ pending: [], pendingCount: 0, pendingVersion: revision });
        settleSentMessageRow(taken, true);
        await vi.waitFor(() => expect(shownLocalIds()).toEqual([]));
    });
});
