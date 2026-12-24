import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

beforeAll(loadSyncSingletonForTests);

import type { Encryption } from '@/sync/encryption/encryption';
import { projectLocalOutboundUserMessage } from '@/sync/domains/messages/outgoingUserMessage';
import { storage } from '@/sync/domains/state/storage';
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
 * A Direct Session's Home stores no message row. The only thing that tells the App a message was
 * taken is the queue entry the Home keeps: handled, and without its text.
 */

const sessionId = 'direct-session';
const scope = { serverId: 'server-a', accountId: 'account-a' } as const;
const FIRST = 'first-message';

type HomeRow = Readonly<{ localId: string }> & Record<string, unknown>;

const rawRecord = (text: string) => ({ role: 'user' as const, content: { type: 'text' as const, text }, meta: {} });

/** The entry the Home keeps once the Agent has taken the message. */
const takenRow = (localId: string, discardedReason = 'provider_accepted'): HomeRow => ({
    localId, messageRole: 'user', content: null, status: 'discarded', deliveryState: null, deliveryBlockedReason: null,
    deliveryStatus: { status: 'discarded', reason: discardedReason }, position: 0,
    createdAt: 1_000, updatedAt: 2_000, discardedAt: 2_000, discardedReason,
});

function projectFirstMessage(): void {
    projectLocalOutboundUserMessage({ sessionId, localId: FIRST, text: FIRST, rawRecord: rawRecord(FIRST),
        deliveryStatus: 'accepted', authorScope: scope });
}

const shownLocalIds = () => (storage.getState().sessionPending[sessionId]?.messages ?? []).map(message => message.localId);

describe.each(['plain', 'e2ee'] as const)('messages of a Direct Session (%s)', encryptionMode => {
    let encryption: Encryption;
    let revision = 0;

    beforeEach(async () => {
        await resetPendingQueueState(scope);
        revision = 0;
        encryption = await createPendingQueueEncryption({ sessionId });
        storage.getState().applySessions([buildSession({ sessionId,
            overrides: { encryptionMode, currentStorageState: 'machine_only', pendingCount: 0, pendingVersion: 0 } })]);
    });

    const waitingRow = async (localId: string, overrides: Record<string, unknown> = {}): Promise<HomeRow> => ({
        localId, messageRole: 'user', status: 'queued', deliveryState: null, deliveryBlockedReason: null, position: 0,
        content: encryptionMode === 'plain' ? { t: 'plain', v: rawRecord(localId) }
            : { t: 'encrypted', c: await encryptRawRecordForPending({ encryption, sessionId, rawRecord: rawRecord(localId) }) },
        requestedAction: { v: 1, kind: 'enqueue' }, createdAt: 1_000, updatedAt: 1_100, discardedAt: null, discardedReason: null,
        ...overrides,
    });

    /** What a `pending-changed` notice does: the new count and revision, the prune at zero, then the read. */
    async function homeReports(rows: readonly HomeRow[]): Promise<void> {
        revision += 1;
        const pendingCount = rows.filter(row => row.status === 'queued').length;
        storage.getState().applySessions([{ ...storage.getState().sessions[sessionId]!, pendingCount, pendingVersion: revision }]);
        if (pendingCount === 0) storage.getState().pruneServerPendingMessages(sessionId);
        await fetchAndApplyPendingMessagesV2({ sessionId, encryption, outboxScope: scope, isOutboxScopeCurrent: () => true,
            reason: 'session_open', request: async () => Response.json({ pending: rows, pendingCount, pendingVersion: revision }) });
    }

    const send = (localId: string) => enqueuePendingMessageV2({ sessionId, localId, text: localId, encryption, outboxScope: scope,
        serverWireMode: 'pending_input_v5', request: async (_path, init) => currentPendingEnqueueAck(init) });

    it('takes the first message away once the Agent has it', async () => {
        projectFirstMessage();
        await homeReports([await waitingRow(FIRST)]);
        expect(shownLocalIds()).toEqual([FIRST]);
        await homeReports([takenRow(FIRST)]);
        expect(shownLocalIds()).toEqual([]);
    });

    it('takes the first message away when the App never saw it waiting', async () => {
        projectFirstMessage();
        await homeReports([takenRow(FIRST)]);
        expect(shownLocalIds()).toEqual([]);
        // Nothing is left that would keep asking for a stored transcript row.
        expect(hasUncommittedLocalOutboundProjection(storage.getState(), sessionId)).toBe(false);
    });

    it('does not bring the first message back when its start is confirmed after the Agent took it', async () => {
        await homeReports([takenRow(FIRST)]);
        projectFirstMessage();
        expect(shownLocalIds()).toEqual([]);
    });

    it('takes a second and a third message away, one of them sent while the Agent works', async () => {
        projectFirstMessage();
        await homeReports([takenRow(FIRST)]);
        await send('second');
        await homeReports([takenRow(FIRST), await waitingRow('second', { deliveryState: 'delivering' })]);
        await send('third');
        await homeReports([takenRow(FIRST), takenRow('second'), await waitingRow('third')]);
        expect(shownLocalIds()).toEqual(['third']);
        await homeReports([takenRow(FIRST), takenRow('second'), takenRow('third')]);
        expect(shownLocalIds()).toEqual([]);
    });

    it('keeps a message the Agent has not taken', async () => {
        projectFirstMessage();
        // The Home does not know it yet.
        await homeReports([]);
        expect(shownLocalIds()).toEqual([FIRST]);
        // Another message was taken, this one is held back.
        await homeReports([takenRow('other'), await waitingRow(FIRST, { deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' })]);
        expect(shownLocalIds()).toEqual([FIRST]);
    });

    it('keeps a message that ended without being taken among the unsent ones', async () => {
        projectFirstMessage();
        await homeReports([await waitingRow(FIRST, { status: 'discarded', discardedAt: 2_000, discardedReason: 'manual' })]);
        expect(shownLocalIds()).toEqual([]);
        expect(storage.getState().sessionPending[sessionId]?.discarded.map(message => message.localId)).toEqual([FIRST]);
    });
});
