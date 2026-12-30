import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests, selectsField } from '@/testkit/observeSqliteRequests';
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { sessionRoutes } from "./sessionRoutes";
import { deriveSessionSystemRecordAddressKeys } from '@/app/session/systemRecords/sessionSystemRecordAddressKeys';
import { encodeSessionSystemRecordRevision } from '@/app/session/systemRecords/sessionSystemRecordRevision';
import { inTx } from '@/storage/inTx';
import { writeHistoricalSessionMessageBatchInTx } from '@/app/session/sessionTranscriptWrite';
import { parseSessionMessageRole } from '@/app/session/messageRole/resolveSessionMessageRole';

describe("session historical transcript import route (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-historical-import-route-",
            initAuth: false,
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.sessionTurnMutationReceipt.deleteMany(),
            () => db.sessionTurn.deleteMany(),
            () => db.sessionPendingMessage.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.sessionSystemRecord.deleteMany(),
            () => db.sessionGrant.deleteMany({ where: { principalKind: 'account' } }),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function createFixture(params?: Readonly<{
        currentStorageState?: string;
        encryptionMode?: 'plain' | 'e2ee';
    }>) {
        const account = await db.account.create({
            data: {
                publicKey: `historical-import-route-${crypto.randomUUID()}`,
                encryptionMode: params?.encryptionMode ?? "plain",
            },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `historical-import-route-${crypto.randomUUID()}`,
                encryptionMode: params?.encryptionMode ?? "plain",
                metadata: JSON.stringify({}),
                currentStorageState: params?.currentStorageState ?? "hosted",
            },
            select: { id: true },
        });
        return { account, session };
    }

    it('imports a hosted batch with one message insert request and no duplicate writes on replay', async () => {
        const { account, session } = await createFixture();
        await db.accountSessionReadState.create({ data: {
            accountId: account.id, sessionId: session.id, lastViewedSessionSeq: 0,
        } });
        const items = Array.from({ length: 8 }, (_, index) => ({
            localId: `hosted-import:${index}`,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Imported ${index}` } } },
        }));
        const inserts: string[] = [];
        const stopObserving = observeSqliteRequests({ before: ({ model, action }) => {
            if (model === 'SessionMessage' && (action === 'createOne' || action === 'createMany')) inserts.push(action);
        } });
        try {
            await withAuthenticatedTestApp((app) => sessionRoutes(app), async (app) => {
                const post = () => app.inject({
                    method: 'POST',
                    url: `/v2/sessions/${session.id}/transcript/import`,
                    headers: { 'content-type': 'application/json', 'x-test-user-id': account.id },
                    payload: { items },
                });
                const first = await post();
                expect(first.statusCode).toBe(200);
                expect(first.json()).toEqual({ imported: 8, cursor: 8 });
                expect(inserts).toEqual(['createMany']);
                const replay = await post();
                expect(replay.statusCode).toBe(200);
                expect(replay.json()).toEqual(first.json());
                expect(inserts).toEqual(['createMany']);
            });
        } finally {
            stopObserving();
        }
        const rows = await db.sessionMessage.findMany({
            where: { sessionId: session.id }, select: { localId: true, seq: true, createdAt: true }, orderBy: { seq: 'asc' },
        });
        expect(rows.map(({ localId, seq }) => ({ localId, seq })))
            .toEqual(items.map(({ localId }, index) => ({ localId, seq: index + 1 })));
        expect(await db.accountSessionReadState.findFirstOrThrow({
            where: { accountId: account.id, sessionId: session.id }, select: { lastViewedSessionSeq: true, unreadSince: true },
        })).toEqual({ lastViewedSessionSeq: 0, unreadSince: rows[0].createdAt });
    });

    it('reads active followers once for a mixed batch and zero times on replay', async () => {
        const { session, account } = await createFixture();
        const follower = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const where = { accountId: follower.id, sessionId: session.id };
        await db.sessionGrant.create({ data: {
            ...where, principalKind: 'account', accessLevel: 'view', createdByAccountId: account.id,
        } });
        await db.accountSessionFollow.create({ data: where });
        await db.accountSessionReadState.create({ data: { ...where, lastViewedSessionSeq: 0 } });

        const silent = (id: string) => ({
            localId: id,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id,
                data: { type: 'context-compaction', phase: 'completed', trigger: 'idle' } } } },
        });
        const ordinary = (id: string) => ({
            localId: id,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: id } } },
        });
        const items = [silent('silent-1'), silent('silent-2'), ordinary('first-unread'),
            ordinary('later-unread'), silent('silent-3')];
        let followerLookups = 0;
        const stopObserving = observeSqliteRequests({ before: request => {
            if (request.model === 'AccountSessionFollow' && request.action === 'findMany'
                && selectsField(request, 'accountId')) followerLookups++;
        } });
        try {
            await withAuthenticatedTestApp(sessionRoutes, async app => {
                const post = () => app.inject({
                    method: 'POST', url: `/v2/sessions/${session.id}/transcript/import`,
                    headers: { 'x-test-user-id': account.id }, payload: { items },
                });
                const first = await post();
                expect(first.statusCode, first.body).toBe(200);
                expect(first.json()).toEqual({ imported: 5, cursor: 5 });
                expect.soft(followerLookups).toBe(1);

                followerLookups = 0;
                const replay = await post();
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toEqual(first.json());
                expect(followerLookups).toBe(0);
            });
        } finally {
            stopObserving();
        }

        const firstUnread = await db.sessionMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: session.id, localId: 'first-unread' } },
            select: { seq: true, createdAt: true },
        });
        expect(firstUnread.seq).toBe(3);
        expect(await db.accountSessionReadState.findFirstOrThrow({
            where, select: { lastViewedSessionSeq: true, unreadSince: true },
        })).toEqual({ lastViewedSessionSeq: 2, unreadSince: firstUnread.createdAt });
    });

    it('binds every fork acknowledgement in one unchanged native row only to current child records', async () => {
        const { account, session } = await createFixture({ encryptionMode: 'e2ee' });
        const references = [];
        for (const itemId of ['child-first', 'child-second']) {
            const record = await db.sessionSystemRecord.create({ data: {
                accountId: account.id, sessionId: session.id, ownerKind: 'host', pluginId: null,
                namespace: 'surface', kind: 'item.v1', localId: itemId,
                ...deriveSessionSystemRecordAddressKeys({ ownerKind: 'host', pluginId: null, namespace: 'surface', localId: itemId }),
                content: { t: 'encrypted', c: 'child-item-sealed' }, version: 1,
            } });
            references.push({ v: 1 as const, itemId,
                itemRevision: encodeSessionSystemRecordRevision({ id: record.id, version: record.version }),
                sourceAddress: { serverId: 'origin-home', sessionId: 'parent-session' },
                sourceItemId: itemId.replace('child-', ''), sourceItemRevision: null });
        }
        const surfaceItemReference = { v: 1, references };
        const submitted = { v: 1, references: [references[0], { ...references[0], itemId: 'missing-child', sourceItemId: 'missing' }, references[1]] };
        await withAuthenticatedTestApp((app) => sessionRoutes(app), async (app) => {
            const response = await app.inject({ method: 'POST', url: `/v3/sessions/${session.id}/transcript/import`,
                headers: { 'content-type': 'application/json', 'x-test-user-id': account.id },
                payload: { items: [{ localId: 'fork-row', content: { t: 'encrypted', c: 'child-message-sealed' }, surfaceItemReference: submitted }] },
            });
            expect(response.statusCode).toBe(200);
        });
        await expect(db.sessionMessage.count({ where: { sessionId: session.id } })).resolves.toBe(1);
        await expect(db.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId: session.id, localId: 'fork-row' } },
            select: { sessionId: true, content: true, surfaceItemReference: true } })).resolves.toEqual({
            sessionId: session.id, content: { t: 'encrypted', c: 'child-message-sealed' }, surfaceItemReference,
        });
    });

    it('enriches an unsettled fork retry without rewriting or duplicating its original native row', async () => {
        const { account, session } = await createFixture({ encryptionMode: 'e2ee' });
        const content = { t: 'encrypted' as const, c: 'original-native-row' };
        const record = await db.sessionSystemRecord.create({ data: {
            accountId: account.id, sessionId: session.id, ownerKind: 'host', pluginId: null,
            namespace: 'surface', kind: 'item.v1', localId: 'child-visual',
            ...deriveSessionSystemRecordAddressKeys({ ownerKind: 'host', pluginId: null, namespace: 'surface', localId: 'child-visual' }),
            content: { t: 'encrypted', c: 'child-copy' }, version: 1,
        } });
        const member = { v: 1 as const, itemId: 'child-visual', itemRevision: encodeSessionSystemRecordRevision(record),
            sourceAddress: { serverId: 'origin-home', sessionId: 'parent-session' },
            sourceItemId: 'parent-visual', sourceItemRevision: null };
        const surfaceItemReference = { v: 1 as const, references: [member] };
        await withAuthenticatedTestApp((app) => sessionRoutes(app), async (app) => {
            const post = (epoch: 2 | 3, association?: typeof surfaceItemReference) => app.inject({
                method: 'POST', url: `/v${epoch}/sessions/${session.id}/transcript/import`,
                headers: { 'content-type': 'application/json', 'x-test-user-id': account.id },
                payload: { items: [{ localId: 'native-result', content,
                    ...(association ? { surfaceItemReference: association } : {}) }] },
            });
            expect((await post(2)).statusCode).toBe(200);
            const before = await db.sessionMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: session.id, localId: 'native-result' } },
            });
            const retryWrite = () => inTx((tx) => writeHistoricalSessionMessageBatchInTx(tx, {
                sessionId: session.id, writeAuthority: 'hosted', storagePolicy: 'optional',
                items: [{ localId: 'native-result', sidechainId: null, content, surfaceItemReference,
                    messageRole: parseSessionMessageRole(before.messageRole),
                    ...(before.transcriptObservationProvenance ? { transcriptObservationProvenance: before.transcriptObservationProvenance } : {}) }],
            }));
            expect(await retryWrite()).toMatchObject({ ok: true, didWrite: true, firstSeq: before.seq, lastSeq: before.seq });
            expect(await retryWrite()).toMatchObject({ ok: true, didWrite: false, firstSeq: before.seq, lastSeq: before.seq });
            expect((await post(3, surfaceItemReference)).statusCode).toBe(200);
            const after = await db.sessionMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: session.id, localId: 'native-result' } },
            });
            expect(after).toMatchObject({ id: before.id, seq: before.seq, content, surfaceItemReference });
            expect(after.rowRevision).toBeGreaterThan(before.rowRevision);
            const secondRecord = await db.sessionSystemRecord.create({ data: {
                accountId: account.id, sessionId: session.id, ownerKind: 'host', pluginId: null,
                namespace: 'surface', kind: 'item.v1', localId: 'child-second',
                ...deriveSessionSystemRecordAddressKeys({ ownerKind: 'host', pluginId: null, namespace: 'surface', localId: 'child-second' }),
                content: { t: 'encrypted', c: 'second-child-copy' }, version: 1,
            } });
            const secondMember = { ...member, itemId: 'child-second',
                itemRevision: encodeSessionSystemRecordRevision(secondRecord), sourceItemId: 'parent-second' };
            const completed = { v: 1 as const, references: [secondMember, member] };
            expect((await post(3, completed)).statusCode).toBe(200);
            // Older omission cannot withdraw a grant already admitted by the current owner.
            expect((await post(2)).statusCode).toBe(200);
            await expect(db.sessionMessage.findUnique({ where: { id: before.id },
                select: { content: true, surfaceItemReference: true } })).resolves.toEqual({ content, surfaceItemReference: completed });
            // A later partial retry augments rather than erasing its previously admitted sibling.
            expect((await post(3, { v: 1, references: [secondMember] })).statusCode).toBe(200);
            await expect(db.sessionMessage.findUnique({ where: { id: before.id },
                select: { content: true, surfaceItemReference: true } })).resolves.toEqual({ content, surfaceItemReference: completed });
            await expect(db.sessionMessage.count({ where: { sessionId: session.id } })).resolves.toBe(1);
        });
    });

    it("writes an action import through the historical batch with closed history provenance and no input, Pending, turn, attention, badge, or participant effects", async () => {
        const { account, session } = await createFixture();

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app) => {
                const response = await app.inject({
                    method: "POST",
                    url: `/v2/sessions/${session.id}/transcript/import`,
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                    },
                    payload: {
                        items: [
                            {
                                localId: "history:user",
                                content: {
                                    t: "plain",
                                    v: { role: "user", content: { type: "text", text: "source fact" } },
                                },
                            },
                            {
                                localId: "history:agent",
                                content: {
                                    t: "plain",
                                    v: { role: "agent", content: { type: "text", text: "history reply" } },
                                },
                            },
                        ],
                    },
                });

                expect(response.statusCode).toBe(200);
                expect(response.json()).toEqual({ imported: 2, cursor: 2 });
            },
        );

        await expect(db.sessionMessage.findMany({
            where: { sessionId: session.id },
            orderBy: { seq: "asc" },
            select: {
                localId: true,
                seq: true,
                messageRole: true,
                inputAdmissionReceipt: true,
                requestEqualityEvidenceV1: true,
                transcriptObservationProvenance: true,
            },
        })).resolves.toEqual([
            {
                localId: "history:user",
                seq: 1,
                messageRole: "user",
                inputAdmissionReceipt: null,
                requestEqualityEvidenceV1: null,
                transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
            },
            {
                localId: "history:agent",
                seq: 2,
                messageRole: "agent",
                inputAdmissionReceipt: null,
                requestEqualityEvidenceV1: null,
                transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
            },
        ]);
        await expect(db.sessionPendingMessage.count({ where: { sessionId: session.id } })).resolves.toBe(0);
        await expect(db.sessionTurn.count({ where: { sessionId: session.id } })).resolves.toBe(0);
        await expect(db.accountChange.count({ where: { accountId: account.id } })).resolves.toBe(0);
        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: {
                seq: true,
                pendingCount: true,
                pendingBlockedCount: true,
                pendingQueueSeq: true,
                latestTurnId: true,
                latestReadyEventSeq: true,
                lastViewedSessionSeq: true,
            },
        })).resolves.toEqual({
            seq: 2,
            pendingCount: 0,
            pendingBlockedCount: 0,
            pendingQueueSeq: 0,
            latestTurnId: null,
            latestReadyEventSeq: null,
            lastViewedSessionSeq: null,
        });
    });

    it.each([
        "machine_only",
        "server_partial",
        "snapshot_complete",
        "legacy_external_unknown",
    ])("rejects direct adapter writes while External Sessions storage is %s", async (currentStorageState) => {
        const { account, session } = await createFixture({ currentStorageState });

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app) => {
                const response = await app.inject({
                    method: "POST",
                    url: `/v2/sessions/${session.id}/transcript/import`,
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                    },
                    payload: {
                        items: [{
                            localId: `history:${currentStorageState}`,
                            content: {
                                t: "plain",
                                v: { role: "agent", content: { type: "text", text: "must remain operation-owned" } },
                            },
                        }],
                    },
                });

                expect(response.statusCode).toBe(400);
                expect(response.json()).toMatchObject({
                    error: "Invalid parameters",
                    code: "external_session_operation_required",
                });
            },
        );

        await expect(db.sessionMessage.count({ where: { sessionId: session.id } })).resolves.toBe(0);
        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { seq: true, currentStorageState: true },
        })).resolves.toEqual({ seq: 0, currentStorageState });
    });

    /**
     * The reserved Agent-transition divider namespace, attacked from the weakest
     * authority this route accepts.
     *
     * `/transcript/import` authorizes ordinary edit/admin collaborators, not just
     * the Session owner, and takes any non-empty `localId`. A collaborator who
     * could plant `agent-transition:<inputLocalId>` would permanently conflict
     * with the owner-only transition on that Session — a durable denial of the
     * feature caused by a non-owner. Both storage modes are exercised because the
     * server can decrypt neither an E2EE divider nor an E2EE forgery: the guard
     * must be a localId decision, never a content decision.
     */
    async function createSharedEditorFixture(params?: Readonly<{ encryptionMode?: string }>) {
        const owner = await db.account.create({
            data: {
                publicKey: `historical-import-owner-${crypto.randomUUID()}`,
                encryptionMode: params?.encryptionMode ?? "plain",
            },
            select: { id: true },
        });
        const collaborator = await db.account.create({
            data: {
                publicKey: `historical-import-editor-${crypto.randomUUID()}`,
                encryptionMode: params?.encryptionMode ?? "plain",
            },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `historical-import-shared-${crypto.randomUUID()}`,
                encryptionMode: params?.encryptionMode ?? "plain",
                metadata: JSON.stringify({}),
                currentStorageState: "hosted",
            },
            select: { id: true },
        });
        await db.sessionGrant.create({
            data: { principalKind: 'account',
                sessionId: session.id,
                createdByAccountId: owner.id,
                accountId: collaborator.id,
                accessLevel: "edit",
            },
        });
        return { owner, collaborator, session };
    }

    it("refuses a shared editor's reserved divider localId on a plaintext Session", async () => {
        const { owner, collaborator, session } = await createSharedEditorFixture();

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app) => {
                // Control: the same collaborator CAN import ordinary history, so
                // the refusal below is the namespace, not the authorization.
                const allowed = await app.inject({
                    method: "POST",
                    url: `/v2/sessions/${session.id}/transcript/import`,
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": collaborator.id,
                    },
                    payload: {
                        items: [{
                            localId: "history:collaborator",
                            content: {
                                t: "plain",
                                v: { role: "user", content: { type: "text", text: "ordinary" } },
                            },
                        }],
                    },
                });
                expect(allowed.statusCode).toBe(200);

                const attack = await app.inject({
                    method: "POST",
                    url: `/v2/sessions/${session.id}/transcript/import`,
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": collaborator.id,
                    },
                    payload: {
                        items: [{
                            localId: "agent-transition:victim-local-id",
                            content: {
                                t: "plain",
                                v: { role: "agent", content: { type: "text", text: "forged divider" } },
                            },
                        }],
                    },
                });

                expect(attack.statusCode).toBe(400);
                expect(attack.json()).toEqual({
                    error: "Invalid parameters",
                    code: "session_message_reserved_local_id",
                });
            },
        );

        await expect(db.sessionMessage.findMany({
            where: { sessionId: session.id },
            select: { localId: true },
        })).resolves.toEqual([{ localId: "history:collaborator" }]);
        await expect(db.accountChange.count({ where: { accountId: owner.id } })).resolves.toBe(0);
    });

    it("refuses a shared editor's reserved divider localId on an E2EE Session", async () => {
        const { session, collaborator } = await createSharedEditorFixture({ encryptionMode: "e2ee" });

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app) => {
                const attack = await app.inject({
                    method: "POST",
                    url: `/v2/sessions/${session.id}/transcript/import`,
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": collaborator.id,
                    },
                    payload: {
                        items: [{
                            localId: "agent-transition:victim-local-id",
                            content: { t: "encrypted", c: "b3BhcXVlLWZvcmdlZC1kaXZpZGVy" },
                        }],
                    },
                });

                expect(attack.statusCode).toBe(400);
                expect(attack.json()).toEqual({
                    error: "Invalid parameters",
                    code: "session_message_reserved_local_id",
                });
            },
        );

        await expect(db.sessionMessage.count({ where: { sessionId: session.id } })).resolves.toBe(0);
    });

    it("atomically rejects a two-item import when a later historical identity conflicts", async () => {
        const { account, session } = await createFixture();
        await db.sessionMessage.create({
            data: {
                sessionId: session.id,
                localId: "history:existing",
                seq: 1,
                messageRole: "agent",
                content: { t: "plain", v: { role: "agent", content: { type: "text", text: "original" } } },
            },
        });
        await db.session.update({
            where: { id: session.id },
            data: { seq: 1 },
        });

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            async (app) => {
                const response = await app.inject({
                    method: "POST",
                    url: `/v2/sessions/${session.id}/transcript/import`,
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                    },
                    payload: {
                        items: [
                            {
                                localId: "history:new",
                                content: {
                                    t: "plain",
                                    v: { role: "user", content: { type: "text", text: "must not persist" } },
                                },
                            },
                            {
                                localId: "history:existing",
                                content: {
                                    t: "plain",
                                    v: { role: "agent", content: { type: "text", text: "conflict" } },
                                },
                            },
                        ],
                    },
                });

                expect(response.statusCode).toBe(400);
                expect(response.json()).toMatchObject({
                    error: "Invalid parameters",
                    code: "stable-item-conflict",
                });
            },
        );

        await expect(db.sessionMessage.findMany({
            where: { sessionId: session.id },
            orderBy: { seq: "asc" },
            select: { localId: true, seq: true },
        })).resolves.toEqual([{ localId: "history:existing", seq: 1 }]);
        await expect(db.sessionPendingMessage.count({ where: { sessionId: session.id } })).resolves.toBe(0);
        await expect(db.sessionTurn.count({ where: { sessionId: session.id } })).resolves.toBe(0);
        await expect(db.accountChange.count({ where: { accountId: account.id } })).resolves.toBe(0);
        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: {
                seq: true,
                pendingCount: true,
                pendingBlockedCount: true,
                pendingQueueSeq: true,
                latestTurnId: true,
                latestReadyEventSeq: true,
                lastViewedSessionSeq: true,
            },
        })).resolves.toEqual({
            seq: 1,
            pendingCount: 0,
            pendingBlockedCount: 0,
            pendingQueueSeq: 0,
            latestTurnId: null,
            latestReadyEventSeq: null,
            lastViewedSessionSeq: null,
        });
    });
});
