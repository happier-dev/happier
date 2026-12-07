import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { admitCurrentSessionPublication } from '@/app/api/socket/currentSessionPublicationAdmission';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { readCommittedSessionMessageInTx } from '@/app/session/messages/readCommittedSessionMessage';
import { issueSessionMessageActionReference } from '@/app/session/sessionMessageActionLookup';
import { findV2SessionListRows, V2_SESSION_LIST_ORDER_BY } from '@/app/session/listing/page';
import {
    advanceCaughtUpViewerReadCursorsInTx,
    applyViewerReadCursorOperation,
    stampViewerUnreadEntryInTx,
} from '@/app/session/personal/readState';
import { reconcileSessionPendingQueueStateInTx } from '@/app/session/pending/reconcileSessionPendingQueueState';
import type { ClientConnection } from '@/app/events/eventPayloadTypes';

describe('W16-F SQLite fallback parity and deduplicated Session reads', () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-w16f-sqlite-' });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('preserves SQLite fallback parity across Cuts 1-5 and eliminates duplicate Session reads in readCommittedSessionMessageInTx and action-reference/resolve', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const peer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: {
                accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
                currentStorageState: 'hosted', seq: 3, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 1,
            },
        });
        await db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: session.id,
                createdByAccountId: owner.id,
                accountId: peer.id,
                accessLevel: 'view',
            },
        });
        const localId = `loc-${randomUUID()}`;
        const message = await db.sessionMessage.create({
            data: {
                sessionId: session.id,
                seq: 3,
                localId,
                messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'hello' } } },
            },
        });
        await db.accountSessionReadState.create({
            data: { accountId: owner.id, sessionId: session.id, lastViewedSessionSeq: 2, unreadSince: null },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id, localId: `p-${randomUUID()}`, position: 1, status: 'queued',
                deliveryState: 'blocked', content: { t: 'plain', v: {} }, requestedAction: { v: 1, kind: 'enqueue' },
            },
        });

        // Cut 1 SQLite parity
        const socket = {
            id: `sock-${randomUUID()}`,
            connected: true,
            data: {
                userId: owner.id,
                clientType: 'session-scoped',
                sessionId: session.id,
                machineId: 'm1',
                sessionScopedBinding: { sessionId: session.id, machineId: 'm1', proof: 'machine-access-key' },
            },
            once: vi.fn(),
        } as unknown as Socket;
        const connection: ClientConnection = { connectionType: 'session-scoped', socket, userId: owner.id, sessionId: session.id };
        const admitted = await admitCurrentSessionPublication({
            socket,
            connection,
            sessionId: session.id,
            parse: () => ({ ok: true }),
            opensSegment: () => true,
        });
        expect(admitted?.recipientAccountIds).toEqual([owner.id, peer.id].sort());

        // Cut 2 SQLite parity
        const listed = await findV2SessionListRows({
            userId: owner.id,
            orderBy: V2_SESSION_LIST_ORDER_BY,
            where: { archivedAt: null },
            take: 10,
            authentication,
        });
        expect(listed.map(r => r.id)).toContain(session.id);

        // Cut 3 SQLite parity
        const stamped = await inTx(tx => stampViewerUnreadEntryInTx(tx, {
            sessionId: session.id,
            visibleSessionSeq: 3,
            at: new Date(),
            ownerAccountId: owner.id,
            activelyFollowingAccountIds: [],
        }));
        expect(stamped).toBe(1);
        const advanced = await inTx(tx => advanceCaughtUpViewerReadCursorsInTx(tx, {
            sessionId: session.id,
            previousVisibleSeq: 2,
            nextVisibleSeq: 3,
            ownerAccountId: owner.id,
            activelyFollowingAccountIds: [],
        }));
        expect(advanced).toBe(1);
        const markUnread = await applyViewerReadCursorOperation({
            accountId: owner.id,
            sessionId: session.id,
            operation: { kind: 'mark-unread' },
            authentication,
        });
        expect(markUnread.ok).toBe(true);

        // Cut 4 SQLite: readCommittedSessionMessageInTx must read Session exactly ONCE (not twice!)
        let committedSessionReads = 0;
        const stopCommitted = observeSqliteRequests({
            before: request => {
                if (request.model === 'Session') committedSessionReads++;
            },
        });
        let committed;
        try {
            committed = await inTx(tx => readCommittedSessionMessageInTx(tx, {
                accountId: owner.id,
                sessionId: session.id,
                localId,
                authentication,
            }), { readOnly: true });
        } finally {
            stopCommitted();
        }
        expect(committed.row?.id).toBe(message.id);
        expect(committedSessionReads).toBe(1);

        // Cut 4 SQLite: POST action-reference/resolve must read Session exactly ONCE (not twice!)
        const ref = issueSessionMessageActionReference({
            sessionId: session.id,
            messageId: message.id,
            updatedAt: message.updatedAt,
        });
        expect(ref).not.toBeNull();
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            let resolveSessionReads = 0;
            const stopResolve = observeSqliteRequests({
                before: request => {
                    if (request.model === 'Session') resolveSessionReads++;
                },
            });
            let response;
            try {
                response = await app.inject({
                    method: 'POST',
                    url: `/v1/sessions/${session.id}/messages/action-reference/resolve`,
                    headers: { 'x-test-user-id': owner.id },
                    payload: ref!,
                });
            } finally {
                stopResolve();
            }
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ status: 'available', message: { messageId: message.id, seq: 3 } });
            expect(resolveSessionReads).toBe(1);
        });

        // Cut 5 SQLite parity
        const reconciled = await inTx(tx => reconcileSessionPendingQueueStateInTx(tx, session.id));
        expect(reconciled).toEqual({ pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 2, didRepair: true });
    });
});
