import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sessionPendingRoutes } from "@/app/api/routes/session/pendingRoutes";
import { registerPublicShareOwnerRoutes } from "@/app/api/routes/share/registerPublicShareOwnerRoutes";
import { shareRoutes } from "@/app/api/routes/share/shareRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { markAccountChanged } from "@/app/changes/markAccountChanged";

import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { deleteOwnedSession } from "@/app/session/delete/deleteOwnedSession";
import { materializeNextPendingMessageForCurrentPublisherInTx } from "@/app/session/pending/materializeNextPendingMessage";
import { enqueuePendingMessage } from "@/app/session/pending/pendingMessageService";
import { createSessionMessage } from "@/app/session/sessionWriteService";
import { lockShareableSessionInTx } from "@/app/share/lockShareableSessionInTx";
import { db, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";

function latch() {
    let resolve!: () => void;
    const promise = new Promise<void>(complete => { resolve = complete; });
    return { promise, resolve };
}

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("PostgreSQL session message contention", () => {
    let app: FastifyInstance;

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL for DB contract test");
        initDbPostgres();
        await db.$connect();
        const testApp = createAuthenticatedTestApp();
        sessionPendingRoutes(testApp);
        registerPublicShareOwnerRoutes(testApp);
        shareRoutes(testApp);
        app = testApp;
        await app.ready();
    });

    afterAll(async () => {
        await app?.close();
        await db.$disconnect();
    });

    async function createAccountAndSession() {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), metadata: "{}" },
        });
        return { actorUserId: account.id, sessionId: session.id };
    }

    function postPendingMessage(scope: { actorUserId: string; sessionId: string }, localId: string) {
        return app.inject({
            method: "POST",
            url: `/v2/sessions/${scope.sessionId}/pending`,
            headers: { "x-test-user-id": scope.actorUserId },
            payload: { localId, ciphertext: "user", messageRole: "user", requestedAction: { v: 1, kind: "enqueue" } },
        });
    }

    it("commits an unrelated send while an Account is waiting or retrying", async () => {
        const hotspot = await createAccountAndSession();
        const unrelated = await createAccountAndSession();
        const cursorRead = latch();
        const concurrentCommit = latch();
        const retryEntered = latch();
        const release = latch();
        let attempts = 0;
        const conflicting = inTx(async tx => {
            attempts++;
            await tx.account.findUniqueOrThrow({ where: { id: hotspot.actorUserId } });
            if (attempts === 1) {
                cursorRead.resolve();
                await concurrentCommit.promise;
            } else {
                retryEntered.resolve();
                await release.promise;
            }
            await tx.account.update({ where: { id: hotspot.actorUserId }, data: { seq: { increment: 1 } } });
        });
        let send: ReturnType<typeof postPendingMessage> | undefined;
        try {
            await cursorRead.promise;
            await db.account.update({ where: { id: hotspot.actorUserId }, data: { seq: { increment: 1 } } });
            concurrentCommit.resolve();
            await retryEntered.promise;
            const localId = randomUUID();
            send = postPendingMessage(unrelated, localId);
            // Keep the first Account paused and read the actual outcome of the second send.
            // A short positive observation window distinguishes a completed local DB write from
            // an admission dependency on a held retry. The hold is released on either outcome.
            let timer: ReturnType<typeof setTimeout> | undefined;
            const held = new Promise<"waiting">(resolve => { timer = setTimeout(() => resolve("waiting"), 1_500); });
            try {
                await expect(Promise.race([send, held])).resolves.toMatchObject({ statusCode: 200 });
                expect(await db.sessionPendingMessage.count({ where: { sessionId: unrelated.sessionId, localId } })).toBe(1);
            } finally {
                clearTimeout(timer);
            }
        } finally {
            concurrentCommit.resolve();
            release.resolve();
            await Promise.all([conflicting, send]);
        }
    });

    it.each([
        ["send", "session-locked"],
        ["send", "predecessor"],
        ["edit", "session-locked"],
    ] as const)("rechecks pending %s access after an in-flight %s share downgrade", async (operation, writer) => {
        const owner = await createAccountAndSession();
        const editor = await db.account.create({ data: { publicKey: randomUUID() } });
        const localId = randomUUID();
        await db.sessionShare.create({ data: {
            sessionId: owner.sessionId,
            sharedByUserId: owner.actorUserId,
            sharedWithUserId: editor.id,
            accessLevel: "edit",
        } });
        if (operation === "edit") await expect(postPendingMessage(owner, localId)).resolves.toMatchObject({ statusCode: 200 });
        const downgradeWritten = latch();
        const release = latch();
        const downgrade = inTx(async tx => {
            if (writer === "session-locked") {
                await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${owner.sessionId} FOR NO KEY UPDATE`;
            }
            await tx.sessionShare.update({
                where: { sessionId_sharedWithUserId: { sessionId: owner.sessionId, sharedWithUserId: editor.id } },
                data: { accessLevel: "view" },
            });
            await markAccountChanged(tx, { accountId: owner.actorUserId, kind: "share", entityId: owner.sessionId });
            await markAccountChanged(tx, { accountId: editor.id, kind: "share", entityId: owner.sessionId });
            downgradeWritten.resolve();
            await release.promise;
        });
        let send: ReturnType<typeof postPendingMessage> | undefined;
        try {
            await downgradeWritten.promise;
            send = operation === "send"
                ? postPendingMessage({ actorUserId: editor.id, sessionId: owner.sessionId }, localId)
                : app.inject({
                    method: "PATCH",
                    url: `/v2/sessions/${owner.sessionId}/pending/${localId}`,
                    headers: { "x-test-user-id": editor.id },
                    payload: { ciphertext: "edited", messageRole: "user" },
                });
            // Wait until the mutation blocks while the grant and cursor updates are uncommitted.
            await expect.poll(async () => {
                const waiting = await db.$queryRaw<{ count: bigint }[]>`
                    SELECT COUNT(*) AS count FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock'
                      AND (query LIKE ${writer === "session-locked" ? '%FOR NO KEY UPDATE%' : '%FOR SHARE%'}
                           OR query LIKE '%UPDATE%"Account"%')
                `;
                return Number(waiting[0]?.count);
            }).toBeGreaterThan(0);
        } finally {
            release.resolve();
            await downgrade;
            await send;
        }
        await expect(send).resolves.toMatchObject({ statusCode: 403 });
        expect((await send)?.json()).toEqual({ error: "forbidden" });
        const pending = await db.sessionPendingMessage.findUnique({
            where: { sessionId_localId: { sessionId: owner.sessionId, localId } },
            select: { content: true },
        });
        expect(pending).toEqual(operation === "edit" ? { content: { t: "encrypted", c: "user" } } : null);
    });

    it("waits for the Session before editing a pending row a publisher is about to claim", async () => {
        const { scope, binding, socket, publisher } = await createRegisteredPublisher();
        const localId = randomUUID();
        await expect(postPendingMessage(scope, localId)).resolves.toMatchObject({ statusCode: 200 });
        const publisherEntered = latch();
        const allowClaim = latch();
        const claim = publisher.runAsCurrentPublisherInTx({
            socket, binding, deadlineAtMs: Date.now() + 6_000,
            action: async (current, tx) => {
                publisherEntered.resolve();
                await allowClaim.promise;
                return await materializeNextPendingMessageForCurrentPublisherInTx({
                    ...scope, tx, trustedPublisherFence: { ...binding, committedFence: current.committedFence },
                    deliveryTiming: "after_foreground_ready", foregroundState: "ready",
                });
            },
        });
        let edit: ReturnType<typeof postPendingMessage> | undefined;
        try {
            await Promise.race([publisherEntered.promise, claim]);
            edit = app.inject({
                method: "PATCH",
                url: `/v2/sessions/${scope.sessionId}/pending/${localId}`,
                headers: { "x-test-user-id": scope.actorUserId },
                payload: { ciphertext: "edited", messageRole: "user" },
            });
            await expect.poll(async () => {
                const [waiting] = await db.$queryRaw<{ count: bigint }[]>`
                    SELECT COUNT(*) AS count FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%"Session"%'
                `;
                return Number(waiting.count);
            }).toBeGreaterThan(0);
            // The edit may wait on the Session but must leave the pending row available to the publisher.
            await expect(db.$queryRaw`
                SELECT "id" FROM "SessionPendingMessage" WHERE "sessionId" = ${scope.sessionId} AND "localId" = ${localId}
                FOR NO KEY UPDATE NOWAIT
            `).resolves.toHaveLength(1);
        } finally {
            allowClaim.resolve();
            await Promise.allSettled([claim, edit]);
        }
        await expect(claim).resolves.toMatchObject({
            status: "current", value: { ok: true, didMaterialize: true, message: { localId } },
        });
        await expect(edit).resolves.toMatchObject({ statusCode: 409 });
    });

    it("waits for the Session before reserving its Account cursor for deletion", async () => {
        const scope = await createAccountAndSession();
        let deletion: ReturnType<typeof deleteOwnedSession> | undefined;
        try {
            await inTx(async tx => {
                await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${scope.sessionId} FOR NO KEY UPDATE`;
                deletion = deleteOwnedSession({
                    sessionId: scope.sessionId, ownerAccountId: scope.actorUserId, reason: "user_request",
                });
                await expect.poll(async () => {
                    const [waiting] = await db.$queryRaw<{ count: bigint }[]>`
                        SELECT COUNT(*) AS count FROM pg_stat_activity
                        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%"Session"%'
                    `;
                    return Number(waiting.count);
                }).toBeGreaterThan(0);
                await expect(tx.$queryRaw`
                    SELECT "id" FROM "Account" WHERE "id" = ${scope.actorUserId} FOR NO KEY UPDATE NOWAIT
                `).resolves.toHaveLength(1);
            });
        } finally {
            await Promise.allSettled([deletion]);
        }
        await expect(deletion).resolves.toBe(true);
    });

    it("rejects deletion by another account without waiting for the Session lock", async () => {
        const scope = await createAccountAndSession();
        const other = await db.account.create({ data: { publicKey: randomUUID() } });
        let deletion: ReturnType<typeof deleteOwnedSession> | undefined;
        try {
            await inTx(async tx => {
                await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${scope.sessionId} FOR NO KEY UPDATE`;
                deletion = deleteOwnedSession({
                    sessionId: scope.sessionId, ownerAccountId: other.id, reason: "user_request",
                });
                let timer: ReturnType<typeof setTimeout> | undefined;
                const waiting = new Promise(resolve => { timer = setTimeout(() => resolve("waiting"), 1_500); });
                try {
                    await expect(Promise.race([deletion, waiting])).resolves.toBe(false);
                } finally {
                    clearTimeout(timer);
                }
            });
        } finally {
            await Promise.allSettled([deletion]);
        }
    });

    it("reserves shared-session Account cursors in the same order during share changes and sends", async () => {
        const [recipient, owner] = (await Promise.all([
            db.account.create({ data: { publicKey: randomUUID() } }),
            db.account.create({ data: { publicKey: randomUUID() } }),
        ])).sort((a, b) => a.id < b.id ? -1 : 1);
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: "{}" },
        });
        const share = await db.sessionShare.create({ data: {
            sessionId: session.id, sharedByUserId: owner.id, sharedWithUserId: recipient.id, accessLevel: "edit",
        } });
        let change: ReturnType<typeof postPendingMessage> | undefined;
        try {
            await inTx(async tx => {
                await tx.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${recipient.id} FOR NO KEY UPDATE`;
                change = app.inject({
                    method: "PATCH",
                    url: `/v1/sessions/${session.id}/shares/${share.id}`,
                    headers: { "x-test-user-id": owner.id },
                    payload: { accessLevel: "view" },
                });
                await expect.poll(async () => {
                    const [waiting] = await db.$queryRaw<{ count: bigint }[]>`
                        SELECT COUNT(*) AS count FROM pg_stat_activity
                        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%UPDATE%"Account"%'
                    `;
                    return Number(waiting.count);
                }).toBeGreaterThan(0);
                await expect(tx.$queryRaw`
                    SELECT "id" FROM "Account" WHERE "id" = ${owner.id} FOR NO KEY UPDATE NOWAIT
                `).resolves.toHaveLength(1);
            });
        } finally {
            await Promise.allSettled([change]);
        }
        await expect(change).resolves.toMatchObject({ statusCode: 200 });
    });

    it("rejects sends from a view-only collaborator while the Session row is locked", async () => {
        const owner = await createAccountAndSession();
        const viewer = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.sessionShare.create({ data: {
            sessionId: owner.sessionId,
            sharedByUserId: owner.actorUserId,
            sharedWithUserId: viewer.id,
            accessLevel: "view",
        } });
        let sends: Promise<{ pendingStatus: number; transcript: Awaited<ReturnType<typeof createSessionMessage>> }> | undefined;
        try {
            await inTx(async tx => {
                await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${owner.sessionId} FOR NO KEY UPDATE`;
                const scope = { actorUserId: viewer.id, sessionId: owner.sessionId };
                const pending = postPendingMessage(scope, randomUUID());
                const transcript = createSessionMessage({ ...scope, localId: randomUUID(), ciphertext: "user" });
                sends = Promise.all([pending, transcript]).then(([response, result]) => ({
                    pendingStatus: response.statusCode,
                    transcript: result,
                }));
                let timer: ReturnType<typeof setTimeout> | undefined;
                const waiting = new Promise(resolve => { timer = setTimeout(() => resolve("waiting"), 1_500); });
                try {
                    await expect(Promise.race([sends, waiting])).resolves.toEqual({
                        pendingStatus: 403, transcript: { ok: false, error: "forbidden" },
                    });
                } finally {
                    clearTimeout(timer);
                }
            });
        } finally {
            await Promise.allSettled([sends]);
        }
    });

    it("updates public-share settings after waiting for the first share to commit", async () => {
        const scope = await createAccountAndSession();
        await db.session.update({ where: { id: scope.sessionId }, data: { encryptionMode: "plain" } });
        const shareWritten = latch();
        const commitShare = latch();
        const creating = inTx(async tx => {
            expect(await lockShareableSessionInTx(tx, scope.sessionId)).not.toBeNull();
            await tx.publicSessionShare.create({ data: {
                sessionId: scope.sessionId,
                createdByUserId: scope.actorUserId,
                tokenHash: createHash("sha256").update(randomUUID()).digest(),
            } });
            shareWritten.resolve();
            await commitShare.promise;
        });
        let updated: PromiseLike<{ statusCode: number }> | undefined;
        try {
            await Promise.race([shareWritten.promise, creating]);
            updated = app.inject({
                method: "POST",
                url: `/v1/sessions/${scope.sessionId}/public-share`,
                headers: { "x-test-user-id": scope.actorUserId },
                payload: { maxUses: 5, isConsentRequired: true },
            });
            await expect.poll(async () => {
                const [waiting] = await db.$queryRaw<{ count: bigint }[]>`
                    SELECT COUNT(*) AS count FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%"Session"%'
                `;
                return Number(waiting.count);
            }).toBeGreaterThan(0);
            commitShare.resolve();
            await expect(updated).resolves.toMatchObject({ statusCode: 200 });
        } finally {
            commitShare.resolve();
            await creating;
            await updated;
        }
        await expect(db.publicSessionShare.findUniqueOrThrow({
            where: { sessionId: scope.sessionId }, select: { maxUses: true, isConsentRequired: true },
        })).resolves.toEqual({ maxUses: 5, isConsentRequired: true });
    });

    async function createRegisteredPublisher() {
        const scope = await createAccountAndSession();
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: scope.actorUserId, metadata: "{}" },
        });
        const binding = { accountId: scope.actorUserId, machineId: machine.id, sessionId: scope.sessionId };
        await db.accessKey.create({ data: { ...binding, data: "encrypted" } });
        const socket = {};
        const publisher = createSessionPublisherPresence();
        await expect(publisher.registerPublisher({
            socket, binding, completeActivitySnapshot: { state: "idle", activeCount: 0 },
        })).resolves.toMatchObject({ status: "registered" });
        return { scope, binding, socket, publisher };
    }

    it("holds the current publisher's machine authority through the transaction", async () => {
        const { binding, socket, publisher } = await createRegisteredPublisher();
        const actionEntered = latch();
        const releaseAction = latch();
        const action = publisher.runAsCurrentPublisherInTx({
            socket, binding, deadlineAtMs: Date.now() + 6_000,
            action: async () => {
                actionEntered.resolve();
                await releaseAction.promise;
            },
        });
        let revoke: Promise<unknown> | undefined;
        try {
            await Promise.race([actionEntered.promise, action]);
            revoke = db.machine.update({
                where: { accountId_id: { accountId: binding.accountId, id: binding.machineId } },
                data: { revokedAt: new Date() },
            }).then(result => result);
            await expect.poll(async () => {
                const [waiting] = await db.$queryRaw<{ count: bigint }[]>`
                    SELECT COUNT(*) AS count FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%UPDATE%"Machine"%'
                `;
                return Number(waiting.count);
            }).toBeGreaterThan(0);
        } finally {
            releaseAction.resolve();
            await Promise.allSettled([action, revoke]);
        }
        await expect(action).resolves.toMatchObject({ status: "current" });
        await expect(publisher.resolveCurrentPublisher({ socket, binding })).resolves.toMatchObject({
            status: "rejected", reason: "unauthorized",
        });
    });

    it.each(["Session", "Account"])("releases a publisher claim on deadline while its %s row is still locked", async lockedRow => {
        const { scope, binding, socket, publisher } = await createRegisteredPublisher();

        const localId = randomUUID();
        await expect(postPendingMessage(scope, localId)).resolves.toMatchObject({ statusCode: 200 });
        const claim = (deadlineAtMs: number) => publisher.runAsCurrentPublisherInTx({
            socket,
            binding,
            deadlineAtMs,
            action: async (current, tx) => {
                if (lockedRow === "Account") {
                    // Exercise the driver error from a model update whose SQL deadline precedes Prisma's.
                    await tx.$executeRaw`SET LOCAL statement_timeout = 150`;
                }
                return await materializeNextPendingMessageForCurrentPublisherInTx({
                    ...scope, tx, trustedPublisherFence: { ...binding, committedFence: current.committedFence },
                    deliveryTiming: "after_foreground_ready", foregroundState: "ready",
                });
            },
        });
        let attempted: ReturnType<typeof claim> | undefined;
        try {
            await inTx(async tx => {
                if (lockedRow === "Session") {
                    await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${scope.sessionId} FOR NO KEY UPDATE`;
                } else {
                    await tx.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${scope.actorUserId} FOR NO KEY UPDATE`;
                }
                attempted = claim(Date.now() + (lockedRow === "Session" ? 450 : 2_500));
                let timer: ReturnType<typeof setTimeout> | undefined;
                const stillWaiting = new Promise(resolve => {
                    timer = setTimeout(() => resolve("still waiting"), 1_500);
                });
                try {
                    await expect(Promise.race([attempted, stillWaiting])).rejects.toMatchObject({
                        name: "TransactionDeadlineExceededError",
                    });
                } finally {
                    clearTimeout(timer);
                }
            });
        } finally {
            await Promise.allSettled([attempted]);
        }
        expect(await db.sessionPendingMessage.findFirstOrThrow({
            where: { sessionId: scope.sessionId, localId }, select: { deliveryState: true },
        })).toEqual({ deliveryState: null });
        await expect(claim(Date.now() + 5_000)).resolves.toMatchObject({
            status: "current", value: { ok: true, didMaterialize: true, message: { localId } },
        });
    });

    it("durably publishes concurrent sends to the owners and recipients of shared Sessions", async () => {
        const first = await createAccountAndSession();
        const second = await createAccountAndSession();
        const accounts = [first.actorUserId, second.actorUserId];
        const extraSessions = await Promise.all(accounts.flatMap(accountId => Array.from({ length: 2 }, async () => {
            const session = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: "{}" } });
            return { actorUserId: accountId, sessionId: session.id };
        })));
        const scopes = [first, second, ...extraSessions];
        const sessions = scopes.map(scope => scope.sessionId);
        await db.sessionShare.createMany({ data: scopes.map(scope => ({
            sessionId: scope.sessionId,
            sharedByUserId: scope.actorUserId,
            sharedWithUserId: scope.actorUserId === first.actorUserId ? second.actorUserId : first.actorUserId,
            accessLevel: "edit",
        })) });
        const results = await Promise.all(Array.from({ length: 48 }, (_, index) => {
            const params = {
                ...scopes[index % scopes.length]!,
                localId: randomUUID(),
                ciphertext: "message",
            };
            return index < 36
                ? createSessionMessage(params)
                : enqueuePendingMessage({ ...params, messageRole: "user", requestedAction: { v: 1, kind: "enqueue" } });
        }));
        expect(results.every(result => result.ok && result.didWrite)).toBe(true);
        expect(await db.sessionMessage.count({ where: { sessionId: { in: sessions } } })).toBe(36);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: { in: sessions } } })).toBe(12);
        for (const accountId of accounts) {
            expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } }))
                .toEqual({ seq: 48 });
            const changes = await db.accountChange.findMany({
                where: { accountId, kind: "session" },
                orderBy: { cursor: "desc" },
                select: { cursor: true, entityId: true },
            });
            expect(changes.map(change => change.entityId).sort()).toEqual([...sessions].sort());
            expect(changes[0]?.cursor).toBe(48);
        }
    });
});
