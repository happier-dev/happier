import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { sessionPendingRoutes } from "@/app/api/routes/session/pendingRoutes";
import { registerPublicShareOwnerRoutes } from "@/app/api/routes/share/registerPublicShareOwnerRoutes";
import { shareRoutes } from "@/app/api/routes/share/shareRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { mutateSessionDraft } from "@/app/account/sessionDrafts/sessionDraftService";
import { markAccountChanged } from "@/app/changes/markAccountChanged";

import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { expireSessionPublisherCandidates } from "@/app/presence/sessionPublisherPresenceTimeout";
import { applyReleasedUiV021SessionEnd } from "@/app/session/compatibility/applyReleasedUiV021SessionEnd";
import { deleteOwnedSession } from "@/app/session/delete/deleteOwnedSession";
import { removeSessionCloudCopyInTx } from "@/app/session/delete/removeSessionCloudCopyInTx";
import { materializeNextPendingMessageForCurrentPublisherInTx } from "@/app/session/pending/materializeNextPendingMessage";
import {
    blockPendingDelivery,
    discardPendingMessage,
    enqueuePendingMessage,
    readPendingCustodyDeliveryStatusesInTx,
    resolveAcceptedPendingDelivery,
} from "@/app/session/pending/pendingMessageService";
import { publishSessionReadyProjectionUpdate } from "@/app/session/ready/publishSessionReadyProjectionUpdate";
import {
    applySessionReadCursorOperation,
    applySessionTurnMutation,
    createSessionMessage,
    patchSession,
    reassertSessionLatestTurnStatus,
    updateSessionAgentState,
    updateSessionMetadata,
} from "@/app/session/sessionWriteService";
import { lockShareableSessionInTx } from "@/app/share/lockShareableSessionInTx";
import { db, initDbPostgres } from "@/storage/db";
import { afterTx, inTx } from "@/storage/inTx";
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

    afterEach(() => { vi.unstubAllEnvs(); });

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
                    ...scope, tx, trustedPublisherFence: { ...binding, publisherGeneration: current.publisherGeneration },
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

    it.each(["share update", "share revocation with a draft", "cloud-copy retention"] as const)("reserves shared-session Account cursors in order during %s", async mutation => {
        const [first, second] = (await Promise.all([
            db.account.create({ data: { publicKey: randomUUID() } }),
            db.account.create({ data: { publicKey: randomUUID() } }),
        ])).sort((a, b) => a.id < b.id ? -1 : 1);
        const [owner, recipient] = mutation === "share revocation with a draft" ? [first, second] : [second, first];
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: "{}" },
        });
        const share = await db.sessionShare.create({ data: {
            sessionId: session.id, sharedByUserId: owner.id, sharedWithUserId: recipient.id, accessLevel: "edit",
        } });
        if (mutation === "share revocation with a draft") {
            await expect(mutateSessionDraft({
                accountId: recipient.id,
                address: { kind: "session", sessionId: session.id },
                expectedRevision: "absent",
                content: { t: "encrypted", c: "opaque-existing-session-draft" },
            })).resolves.toMatchObject({ status: "updated" });
        }
        let change: Promise<{ statusCode: number } | boolean> | undefined;
        try {
            await inTx(async tx => {
                await tx.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${first.id} FOR NO KEY UPDATE`;
                change = mutation === "cloud-copy retention"
                    ? inTx(tx => removeSessionCloudCopyInTx(tx, {
                        sessionId: session.id, eligible: { active: false, cloudCopyLeftAt: null }, now: new Date(),
                    }))
                    : app.inject({
                        method: mutation === "share update" ? "PATCH" : "DELETE",
                        url: `/v1/sessions/${session.id}/shares/${share.id}`,
                        headers: { "x-test-user-id": owner.id },
                        ...(mutation === "share update" ? { payload: { accessLevel: "view" } } : {}),
                    }).then(result => result);
                void change.catch(() => undefined);
                await expect.poll(async () => {
                    const [waiting] = await db.$queryRaw<{ count: bigint }[]>`
                        SELECT COUNT(*) AS count FROM pg_stat_activity
                        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%UPDATE%"Account"%'
                    `;
                    return Number(waiting.count);
                }).toBeGreaterThan(0);
                await expect(tx.$queryRaw`
                    SELECT "id" FROM "Account" WHERE "id" = ${second.id} FOR NO KEY UPDATE NOWAIT
                `).resolves.toHaveLength(1);
            });
        } finally {
            await Promise.allSettled([change]);
        }
        if (mutation === "cloud-copy retention") {
            await expect(change).resolves.toBe(true);
        } else {
            await expect(change).resolves.toMatchObject({ statusCode: 200 });
        }
        if (mutation !== "share update") {
            expect(await db.sessionShare.count({ where: { sessionId: session.id } })).toBe(0);
        }
        if (mutation === "share revocation with a draft") {
            const draftChange = await db.accountChange.findFirstOrThrow({ where: { accountId: recipient.id, kind: "account" } });
            expect(draftChange.hint).toMatchObject({ status: "deleted" });
        }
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

    it("lets an older pending edit finish before claiming its row during a rolling update", async () => {
        const { scope, binding, socket, publisher } = await createRegisteredPublisher();
        const localId = randomUUID();
        await expect(postPendingMessage(scope, localId)).resolves.toMatchObject({ statusCode: 200 });
        const legacyRowWritten = latch();
        const legacyMayUpdateSession = latch();
        let olderPid: number | undefined;
        const olderEdit = db.$transaction(async tx => {
            // v0.2.28 edits the queue row before publishing its Session version.
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            olderPid = pid;
            await tx.sessionPendingMessage.update({
                where: { sessionId_localId: { sessionId: scope.sessionId, localId } },
                data: { content: { t: "encrypted", c: "edited by the older server" } },
            });
            legacyRowWritten.resolve();
            await legacyMayUpdateSession.promise;
            // Count a blocking cycle as a failure before PostgreSQL can abort and retry the writer.
            await tx.$executeRaw`SET LOCAL lock_timeout = 650`;
            await tx.session.update({
                where: { id: scope.sessionId }, data: { pendingVersion: { increment: 1 } },
            });
        }, { isolationLevel: "Serializable", timeout: 6_000 });
        void olderEdit.catch(() => undefined);
        let claim: ReturnType<typeof publisher.runAsCurrentPublisherInTx> | undefined;
        try {
            await Promise.race([legacyRowWritten.promise, olderEdit]);
            await db.$transaction(async barrier => {
                const [{ pid }] = await barrier.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
                await barrier.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${scope.sessionId} FOR NO KEY UPDATE`;
                const waiters = async () => {
                    const [waiting] = await db.$queryRaw<{ count: bigint }[]>`
                        SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname = current_database()
                            AND ${pid} = ANY(pg_blocking_pids(pid))
                    `;
                    return Number(waiting.count);
                };
                claim = publisher.runAsCurrentPublisherInTx({
                    socket, binding, deadlineAtMs: Date.now() + 5_000,
                    action: (current, tx) => materializeNextPendingMessageForCurrentPublisherInTx({
                        ...scope, tx, trustedPublisherFence: { ...binding, publisherGeneration: current.publisherGeneration },
                        deliveryTiming: "after_foreground_ready", foregroundState: "ready",
                    }),
                });
                void claim.catch(() => undefined);
                await expect.poll(waiters, { interval: 20 }).toBe(1);
                legacyMayUpdateSession.resolve();
                await expect.poll(async () => {
                    const [{ blocked }] = await db.$queryRaw<{ blocked: boolean }[]>`
                        SELECT cardinality(pg_blocking_pids(${olderPid}::integer)) > 0 AS blocked
                    `;
                    return blocked;
                }, { interval: 20, timeout: 550 }).toBe(true);
            });
            await expect(olderEdit).resolves.toBeUndefined();
            await expect(claim).resolves.toMatchObject({
                status: "current", value: { ok: true, didMaterialize: true, message: {
                    localId, content: { t: "encrypted", c: "edited by the older server" },
                } },
            });
        } finally {
            legacyMayUpdateSession.resolve();
            await Promise.allSettled([olderEdit, claim]);
        }
    });

    it("reads only selected Pending work and held statuses even with a thousand queued rows", async () => {
        const { scope, binding, socket, publisher } = await createRegisteredPublisher();
        const pending = { sessionId: scope.sessionId, content: { t: "encrypted" as const, c: "ciphertext" }, messageRole: "user" };
        const held = randomUUID();
        await db.sessionPendingMessage.create({ data: {
            ...pending, position: 0, localId: held, deliveryState: "delivering", providerAction: "interrupt_and_send",
            requestedAction: { v: 1, kind: "send_now" },
        } });
        const claim = async (position: number) => {
            const localId = randomUUID();
            await db.sessionPendingMessage.create({ data: {
                ...pending, position, localId, requestedAction: { v: 1, kind: "send_now" },
            } });
            await db.session.update({ where: { id: scope.sessionId }, data: { pendingCount: position + 1 } });
            const reads: { rows: number; bodies: number }[] = [];
            const response = await publisher.runAsCurrentPublisherInTx({
                socket, binding, deadlineAtMs: Date.now() + 5_000,
                action: async (current, tx) => {
                    // Measure rows returned by Prisma on the same live PostgreSQL transaction as the claim.
                    const model = new Proxy(tx.sessionPendingMessage, { get(delegate, property, receiver) {
                        const read = Reflect.get(delegate, property, receiver);
                        if (property !== "findFirst" && property !== "findMany" && property !== "findUniqueOrThrow") return read;
                        return async (query: unknown) => {
                            const result: unknown = await Reflect.apply(read, delegate, [query]);
                            const rows = Array.isArray(result) ? result : result ? [result] : [];
                            reads.push({ rows: rows.length, bodies: rows.filter(row => "content" in row).length });
                            return result;
                        };
                    } });
                    const observed = new Proxy(tx, { get(client, property, receiver) {
                        return property === "sessionPendingMessage" ? model : Reflect.get(client, property, receiver);
                    } });
                    return {
                        claim: await materializeNextPendingMessageForCurrentPublisherInTx({
                            ...scope, tx: observed, trustedPublisherFence: { ...binding, publisherGeneration: current.publisherGeneration },
                            deliveryTiming: "after_foreground_ready", foregroundState: "active_steerable", acceptedCustodyLocalIds: [held],
                        }),
                        held: await readPendingCustodyDeliveryStatusesInTx(observed, scope.sessionId, [held]),
                    };
                },
            });
            expect(response).toMatchObject({ status: "current", value: {
                claim: { ok: true, didMaterialize: true, message: { localId, providerAction: "interrupt_and_send" } },
                held: [{ localId: held, deliveryStatus: { status: "delivering" } }],
            } });
            await db.sessionPendingMessage.delete({ where: { sessionId_localId: { sessionId: scope.sessionId, localId } } });
            return reads;
        };
        const short = await claim(1);
        await db.sessionPendingMessage.createMany({
            data: Array.from({ length: 1_000 }, (_, i) => ({
                ...pending, position: i + 1, localId: randomUUID(), requestedAction: { v: 1, kind: "enqueue" },
            })),
        });
        const backlog = await claim(1_001);
        expect(backlog).toEqual(short);
        expect(backlog.reduce((total, read) => total + read.bodies, 0)).toBe(1);
        expect(backlog.every(read => read.rows <= 1)).toBe(true);
    });

    it("claims the row revision committed by an older server's role backfill", async () => {
        const { scope, binding, socket, publisher } = await createRegisteredPublisher();
        const localId = randomUUID();
        await expect(postPendingMessage(scope, localId)).resolves.toMatchObject({ statusCode: 200 });
        const where = { sessionId_localId: { sessionId: scope.sessionId, localId } };
        await db.sessionPendingMessage.update({ where, data: { messageRole: null } });
        let backfill: Date | undefined;
        const claim = await publisher.runAsCurrentPublisherInTx({
            socket, binding, deadlineAtMs: Date.now() + 5_000,
            action: (current, tx) => {
                // Observe the real Prisma boundary so the predecessor commits between candidate read and lock.
                const pending = new Proxy(tx.sessionPendingMessage, { get(model, property, receiver) {
                    if (property !== "findFirst") return Reflect.get(model, property, receiver);
                    return async (query: NonNullable<Parameters<typeof model.findFirst>[0]>) => {
                        const row = await model.findFirst(query);
                        if (row && query.select?.requestedAction && !backfill) {
                            backfill = new Date(Date.now() + 1);
                            await db.sessionPendingMessage.update({ where, data: { messageRole: "user", updatedAt: backfill } });
                        }
                        return row;
                    };
                } });
                const observed = new Proxy(tx, { get(client, property, receiver) {
                    return property === "sessionPendingMessage" ? pending : Reflect.get(client, property, receiver);
                } });
                return materializeNextPendingMessageForCurrentPublisherInTx({
                    ...scope, tx: observed, trustedPublisherFence: { ...binding, publisherGeneration: current.publisherGeneration },
                    deliveryTiming: "after_foreground_ready", foregroundState: "ready",
                });
            },
        });
        expect(backfill).toBeInstanceOf(Date);
        expect(claim).toMatchObject({ status: "current", value: { ok: true, didMaterialize: true, message: {
            localId, messageRole: "user", updatedAt: backfill,
        } } });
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
                    ...scope, tx, trustedPublisherFence: { ...binding, publisherGeneration: current.publisherGeneration },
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

    async function createClaimedDelivery() {
        const registered = await createRegisteredPublisher();
        const { scope, binding, socket, publisher } = registered;
        const localId = randomUUID();
        await expect(postPendingMessage(scope, localId)).resolves.toMatchObject({ statusCode: 200 });
        const claim = await publisher.runAsCurrentPublisherInTx({
            socket, binding, deadlineAtMs: Date.now() + 5_000,
            action: async (current, tx) => {
                const trustedPublisherFence = { ...binding, publisherGeneration: current.publisherGeneration };
                const materialized = await materializeNextPendingMessageForCurrentPublisherInTx({
                    ...scope, tx, trustedPublisherFence,
                    deliveryTiming: "after_foreground_ready", foregroundState: "ready",
                });
                return { materialized, trustedPublisherFence };
            },
        });
        if (claim.status !== "current" || !claim.value.materialized.ok) throw new Error("Expected a claimed delivery");
        return { ...registered, localId, trustedPublisherFence: claim.value.trustedPublisherFence };
    }

    async function waitForBlockedBy(pid: number) {
        await expect.poll(async () => {
            const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
                SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname = current_database()
                    AND ${pid}::integer = ANY(pg_blocking_pids(pid))
            `;
            return Number(count);
        }).toBeGreaterThan(0);
    }

    // Each entry prepares a session-state write and returns the call that has to survive contention.
    const stateWrites = {
        "delivery acceptance": async () => {
            const { scope, localId, trustedPublisherFence } = await createClaimedDelivery();
            return { scope, expected: { ok: true, didResolve: true, didWrite: true },
                write: () => resolveAcceptedPendingDelivery({ ...scope, localId, trustedPublisherFence }) };
        },
        "delivery block": async () => {
            const { scope, localId } = await createClaimedDelivery();
            return { scope, expected: { ok: true, didUpdate: true },
                write: () => blockPendingDelivery({ ...scope, localId, reason: "terminal_composer_draft" }) };
        },
        "pending discard": async () => {
            const scope = await createAccountAndSession();
            const localId = randomUUID();
            await expect(postPendingMessage(scope, localId)).resolves.toMatchObject({ statusCode: 200 });
            return { scope, expected: { ok: true }, write: () => discardPendingMessage({ ...scope, localId }) };
        },
        "turn status": async () => {
            const scope = await createAccountAndSession();
            return { scope, expected: { ok: true, didApply: true, latestTurnStatus: "in_progress" },
                write: () => applySessionTurnMutation({ actorUserId: scope.actorUserId, mutation: {
                    v: 1, sessionId: scope.sessionId, mutationId: randomUUID(), action: "begin", turnId: randomUUID(), observedAt: Date.now(),
                } }) };
        },
        "turn status reassertion": async () => {
            const scope = await createAccountAndSession();
            return { scope, expected: { ok: true, didApply: true }, write: () => reassertSessionLatestTurnStatus({
                ...scope, latestTurnStatus: "completed", latestTurnStatusObservedAt: Date.now(),
            }) };
        },
        "metadata": async () => {
            const scope = await createAccountAndSession();
            return { scope, expected: { ok: true, version: 1 },
                write: () => updateSessionMetadata({ ...scope, expectedVersion: 0, metadataCiphertext: "next" }) };
        },
        "agent state": async () => {
            const scope = await createAccountAndSession();
            return { scope, expected: { ok: true, version: 1 },
                write: () => updateSessionAgentState({ ...scope, expectedVersion: 0, agentStateCiphertext: "next" }) };
        },
        "session patch": async () => {
            const scope = await createAccountAndSession();
            return { scope, expected: { ok: true, metadata: { version: 1 } },
                write: () => patchSession({ ...scope, metadata: { ciphertext: "next", expectedVersion: 0 } }) };
        },
        "read cursor": async () => {
            const scope = await createAccountAndSession();
            await db.session.update({ where: { id: scope.sessionId }, data: { seq: 3 } });
            return { scope, expected: { ok: true, didChange: true, lastViewedSessionSeq: 3 },
                write: () => applySessionReadCursorOperation({ ...scope, operation: { kind: "mark-read" } }) };
        },
        "ready projection": async () => {
            const scope = await createAccountAndSession();
            return { scope, expected: [{ accountId: scope.actorUserId }], write: () => publishSessionReadyProjectionUpdate({
                sessionId: scope.sessionId, readyProjection: { latestReadyEventSeq: 1, latestReadyEventAt: Date.now() },
            }) };
        },
        "runtime activity": async () => {
            const { scope, binding, socket, publisher } = await createRegisteredPublisher();
            return { scope, expected: { status: "applied" }, write: () => publisher.publishSnapshot({
                socket, binding, completeSnapshot: { state: "active", activeCount: 1 },
            }) };
        },
        "publisher registration": async () => {
            const { scope, binding, publisher } = await createRegisteredPublisher();
            return { scope, expected: { status: "registered" }, write: () => publisher.registerPublisher({
                socket: {}, binding, completeActivitySnapshot: { state: "idle", activeCount: 0 },
            }) };
        },
        "publisher reactivation": async () => {
            const { scope, socket, publisher } = await createRegisteredPublisher();
            await db.session.update({ where: { id: scope.sessionId }, data: { active: false } });
            return { scope, expected: { status: "touched" }, write: () => publisher.touchPublisher({ socket }) };
        },
        "publisher close": async () => {
            const { scope, socket, publisher } = await createRegisteredPublisher();
            return { scope, expected: { status: "closed" }, write: () => publisher.closePublisher({ socket }) };
        },
        "publisher disconnect": async () => {
            const { scope, socket, publisher } = await createRegisteredPublisher();
            return { scope, expected: { status: "applied" }, write: () => publisher.forgetDisconnectedPublisher({ socket }) };
        },
        "released UI stop": async () => {
            const { scope } = await createRegisteredPublisher();
            return { scope, expected: { status: "applied" }, write: () => applyReleasedUiV021SessionEnd({
                accountId: scope.actorUserId, sessionId: scope.sessionId, observedAt: Date.now() + 1_000,
            }) };
        },
        "publisher timeout": async () => {
            const { scope } = await createRegisteredPublisher();
            const { lastActiveAt } = await db.session.findUniqueOrThrow({ where: { id: scope.sessionId } });
            return { scope, expected: [{ status: "expired" }], write: () => expireSessionPublisherCandidates({
                candidates: [{ sessionId: scope.sessionId, observedFence: lastActiveAt }], observedBefore: lastActiveAt,
            }) };
        },
    };

    it.each(Object.keys(stateWrites) as (keyof typeof stateWrites)[])("commits %s after another session of the Account commits first, without a replay", async kind => {
        const { scope, expected, write } = await stateWrites[kind]();
        const cursorHeld = latch();
        const release = latch();
        let holderPid = 0;
        const otherSession = inTx(async tx => {
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            holderPid = pid;
            await markAccountChanged(tx, { accountId: scope.actorUserId, kind: "account", entityId: scope.actorUserId });
            cursorHeld.resolve();
            await release.promise;
        });
        // A lost race must not be hidden by the retry loop: production exhausts it under sustained contention.
        vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "0");
        let result: ReturnType<typeof write> | undefined;
        try {
            await Promise.race([cursorHeld.promise, otherSession]);
            result = write();
            void result.catch(() => undefined);
            await waitForBlockedBy(holderPid);
        } finally {
            release.resolve();
            await Promise.allSettled([otherSession, result]);
        }
        await expect(otherSession).resolves.toBeUndefined();
        await expect(result).resolves.toMatchObject(expected);
    });

    it("lets an older server finish with a claimed row before a successor publisher blocks it", async () => {
        const { scope, binding, publisher, localId } = await createClaimedDelivery();
        const rowWritten = latch();
        const mayUpdateSession = latch();
        let olderPid = 0;
        const olderWrite = db.$transaction(async tx => {
            // v0.2.28 changes the queue row before the Session.
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            olderPid = pid;
            await tx.sessionPendingMessage.update({
                where: { sessionId_localId: { sessionId: scope.sessionId, localId } }, data: { updatedAt: new Date() },
            });
            rowWritten.resolve();
            await mayUpdateSession.promise;
            // Fail before PostgreSQL's one-second deadlock check can pick a victim and hide the cycle.
            await tx.$executeRaw`SET LOCAL lock_timeout = 650`;
            await tx.session.update({ where: { id: scope.sessionId }, data: { pendingVersion: { increment: 1 } } });
        }, { timeout: 6_000 });
        void olderWrite.catch(() => undefined);
        // The older write outlasts the default backoff on a slow machine.
        vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "20");
        let registration: ReturnType<typeof publisher.registerPublisher> | undefined;
        try {
            await Promise.race([rowWritten.promise, olderWrite]);
            registration = publisher.registerPublisher({
                socket: {}, binding, completeActivitySnapshot: { state: "idle", activeCount: 0 },
            });
            void registration.catch(() => undefined);
            // Give the successor time to reach the row. It must not queue behind it while holding the Session.
            await new Promise(resolve => setTimeout(resolve, 250));
            const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
                SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname = current_database()
                    AND ${olderPid}::integer = ANY(pg_blocking_pids(pid))
            `;
            expect(Number(count)).toBe(0);
        } finally {
            mayUpdateSession.resolve();
            await Promise.allSettled([olderWrite, registration]);
        }
        await expect(olderWrite).resolves.toBeUndefined();
        await expect(registration).resolves.toMatchObject({ status: "registered" });
        await expect(db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId: scope.sessionId, localId } }))
            .resolves.toMatchObject({ deliveryState: "blocked" });
    });

    it("keeps an older server's change to a past turn that is still uncommitted", async () => {
        const scope = await createAccountAndSession();
        const [past, current] = [randomUUID(), randomUUID()];
        const observedAt = Date.now();
        const mutate = (mutation: Record<string, unknown>) => applySessionTurnMutation({
            actorUserId: scope.actorUserId, mutation: { v: 1, sessionId: scope.sessionId, mutationId: randomUUID(), ...mutation },
        });
        for (const [offset, turnId] of [past, current].entries()) {
            await expect(mutate({ action: "begin", turnId, observedAt: observedAt + offset, transcriptAnchors: { startUserMessageSeq: offset + 1 } }))
                .resolves.toMatchObject({ ok: true, didApply: true });
        }
        const where = { sessionId_turnId: { sessionId: scope.sessionId, turnId: past } };
        const rowWritten = latch();
        const release = latch();
        let olderPid = 0;
        const olderWrite = db.$transaction(async tx => {
            // v0.2.29 changes SessionTurn first, and leaves Session untouched when the turn is not current.
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            olderPid = pid;
            await tx.sessionTurn.update({ where, data: { transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 1, userMessageSeqs: [7] }) } });
            rowWritten.resolve();
            await release.promise;
        }, { timeout: 6_000 });
        void olderWrite.catch(() => undefined);
        vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "20");
        let append: ReturnType<typeof mutate> | undefined;
        try {
            await Promise.race([rowWritten.promise, olderWrite]);
            append = mutate({ action: "append_transcript_anchors", turnId: past, observedAt: observedAt + 2, transcriptAnchors: { userMessageSeqs: [9] } });
            void append.catch(() => undefined);
            // Waiting on the turn while holding the Session would deadlock with an older change to the current turn.
            await new Promise(resolve => setTimeout(resolve, 250));
            const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
                SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname = current_database()
                    AND ${olderPid}::integer = ANY(pg_blocking_pids(pid))
            `;
            expect.soft(Number(count)).toBe(0);
        } finally {
            release.resolve();
            await Promise.allSettled([olderWrite, append]);
        }
        await expect(olderWrite).resolves.toBeUndefined();
        await expect(append).resolves.toMatchObject({ ok: true, didApply: true });
        const stored = await db.sessionTurn.findUniqueOrThrow({ where, select: { transcriptAnchorsJson: true } });
        expect(JSON.parse(stored.transcriptAnchorsJson ?? "{}")).toMatchObject({ userMessageSeqs: [7, 9] });
    });

    it("does not let a late turn status overwrite a newer one that commits while it waits", async () => {
        const scope = await createAccountAndSession();
        const newer = latch();
        const release = latch();
        let newerPid = 0;
        const newerWrite = inTx(async tx => {
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            newerPid = pid;
            await tx.session.update({
                where: { id: scope.sessionId }, data: { latestTurnStatus: "completed", latestTurnStatusObservedAt: 2_000n },
            });
            newer.resolve();
            await release.promise;
        });
        let late: ReturnType<typeof reassertSessionLatestTurnStatus> | undefined;
        try {
            await Promise.race([newer.promise, newerWrite]);
            late = reassertSessionLatestTurnStatus({ ...scope, latestTurnStatus: "in_progress", latestTurnStatusObservedAt: 1_000 });
            await waitForBlockedBy(newerPid);
        } finally {
            release.resolve();
            await Promise.allSettled([newerWrite, late]);
        }
        await expect(late).resolves.toMatchObject({ ok: true, didApply: false, latestTurnStatus: "completed" });
    });

    it("refuses a collaborator's state write once an older server's share downgrade commits", async () => {
        const owner = await createAccountAndSession();
        const editor = await db.account.create({ data: { publicKey: randomUUID() } });
        const grant = { sessionId: owner.sessionId, sharedWithUserId: editor.id };
        await db.sessionShare.create({ data: { ...grant, sharedByUserId: owner.actorUserId, accessLevel: "edit" } });
        const downgradeWritten = latch();
        const release = latch();
        let downgradePid = 0;
        const downgrade = inTx(async tx => {
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            downgradePid = pid;
            await tx.sessionShare.update({ where: { sessionId_sharedWithUserId: grant }, data: { accessLevel: "view" } });
            downgradeWritten.resolve();
            await release.promise;
        });
        let update: ReturnType<typeof updateSessionAgentState> | undefined;
        try {
            await Promise.race([downgradeWritten.promise, downgrade]);
            update = updateSessionAgentState({
                actorUserId: editor.id, sessionId: owner.sessionId, expectedVersion: 0, agentStateCiphertext: "next",
            });
            await waitForBlockedBy(downgradePid);
        } finally {
            release.resolve();
            await Promise.allSettled([downgrade, update]);
        }
        await expect(update).resolves.toEqual({ ok: false, error: "forbidden" });
        await expect(db.session.findUniqueOrThrow({ where: { id: owner.sessionId } })).resolves.toMatchObject({ agentStateVersion: 0 });
    });

    it("refuses a delivery acceptance once the publisher's machine revocation commits", async () => {
        const { scope, binding, localId, trustedPublisherFence } = await createClaimedDelivery();
        const revoked = latch();
        const release = latch();
        let revokerPid = 0;
        const revocation = inTx(async tx => {
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            revokerPid = pid;
            await tx.machine.update({
                where: { accountId_id: { accountId: binding.accountId, id: binding.machineId } }, data: { revokedAt: new Date() },
            });
            revoked.resolve();
            await release.promise;
        });
        let acceptance: ReturnType<typeof resolveAcceptedPendingDelivery> | undefined;
        try {
            await Promise.race([revoked.promise, revocation]);
            acceptance = resolveAcceptedPendingDelivery({ ...scope, localId, trustedPublisherFence });
            await waitForBlockedBy(revokerPid);
        } finally {
            release.resolve();
            await Promise.allSettled([revocation, acceptance]);
        }
        await expect(acceptance).resolves.toEqual({ ok: false, error: "forbidden" });
        await expect(db.sessionMessage.count({ where: { sessionId: scope.sessionId } })).resolves.toBe(0);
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

    it("excludes a recipient whose share an older server revokes before publication", async () => {
        const owner = await createAccountAndSession();
        const collaborator = await db.account.create({ data: { publicKey: randomUUID() } });
        const currentRecipient = await db.account.create({ data: { publicKey: randomUUID() } });
        const sessionId = owner.sessionId;
        const createShare = (sharedWithUserId: string) => ({
            sessionId, sharedWithUserId, sharedByUserId: owner.actorUserId, accessLevel: "view" as const,
        });
        await db.sessionShare.create({ data: createShare(currentRecipient.id) });
        const revokedShare = await db.sessionShare.create({ data: createShare(collaborator.id) });

        const legacyWritePublished = latch();
        const release = latch();
        const concurrentTxEntered = latch();
        const releaseConcurrentTx = latch();
        let legacyCommitEffect = false;
        let legacyPid: number | undefined;
        const legacyShareChange = inTx(async tx => {
            // The released share deletion updates the grant and Account rows without taking a Session write lock.
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            legacyPid = pid;
            await tx.sessionShare.delete({ where: { id: revokedShare.id } });
            await markAccountChanged(tx, { accountId: owner.actorUserId, kind: "share", entityId: sessionId });
            await markAccountChanged(tx, { accountId: collaborator.id, kind: "share", entityId: sessionId });
            await markAccountChanged(tx, { accountId: collaborator.id, kind: "session", entityId: sessionId });
            legacyWritePublished.resolve();
            await release.promise;
            afterTx(tx, () => { legacyCommitEffect = true; });
        });
        void legacyShareChange.catch(() => undefined);

        let send: ReturnType<typeof createSessionMessage> | undefined;
        let concurrentTx: Promise<void> | undefined;
        try {
            await Promise.race([legacyWritePublished.promise, legacyShareChange]);
            send = createSessionMessage({ ...owner, localId: randomUUID(), ciphertext: "new transcript message" });
            await expect.poll(async () => {
                const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
                    SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname = current_database()
                        AND ${legacyPid}::integer = ANY(pg_blocking_pids(pid))
                `;
                return Number(count);
            }).toBe(1);
            concurrentTx = inTx(async tx => {
                await tx.$queryRaw`SELECT 1`;
                concurrentTxEntered.resolve();
                await releaseConcurrentTx.promise;
            });
            void concurrentTx.catch(() => undefined);
            await Promise.race([concurrentTxEntered.promise, concurrentTx]);
            release.resolve();
            await legacyShareChange;
            const result = await send;
            expect(result).toMatchObject({ ok: true, didWrite: true });
            if (!result.ok) throw new Error("Expected transcript write to succeed");
            expect({ recipients: result.participantCursors.map(cursor => cursor.accountId).sort(), legacyCommitEffect })
                .toEqual({ recipients: [owner.actorUserId, currentRecipient.id].sort(), legacyCommitEffect: true });
            const change = await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId: collaborator.id, kind: "session", entityId: sessionId,
            } } });
            expect(change.hint).toBeNull();
        } finally {
            release.resolve();
            releaseConcurrentTx.resolve();
            await Promise.allSettled([legacyShareChange, send, concurrentTx]);
        }
    });

    it("commits an older owner-first share downgrade and a newer send to another session", async () => {
        const owner = await db.account.create({ data: { id: `z-owner-${randomUUID()}`, publicKey: randomUUID() } });
        const collaborator = await db.account.create({ data: { id: `a-viewer-${randomUUID()}`, publicKey: randomUUID() } });
        const [sharing, sending] = await Promise.all(Array.from({ length: 2 }, async () => db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: "{}" },
        })));
        await db.sessionShare.createMany({ data: [sharing, sending].map(session => ({
            sessionId: session.id, sharedByUserId: owner.id, sharedWithUserId: collaborator.id, accessLevel: "edit",
        })) });
        const grantWhere = { sessionId_sharedWithUserId: { sessionId: sharing.id, sharedWithUserId: collaborator.id } };
        const ownerCursorWritten = latch();
        const release = latch();
        let legacyPid: number | undefined;
        const downgrade = inTx(async tx => {
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            legacyPid = pid;
            await tx.sessionShare.update({ where: grantWhere, data: { accessLevel: "view" } });
            // v0.2.28 publishes the actor first, even when the recipient sorts earlier.
            await markAccountChanged(tx, { accountId: owner.id, kind: "share", entityId: sharing.id });
            ownerCursorWritten.resolve();
            await release.promise;
            await markAccountChanged(tx, { accountId: collaborator.id, kind: "share", entityId: sharing.id });
            await markAccountChanged(tx, { accountId: collaborator.id, kind: "session", entityId: sharing.id });
        });
        void downgrade.catch(() => undefined);

        const localId = randomUUID();
        let send: ReturnType<typeof createSessionMessage> | undefined;
        try {
            await Promise.race([ownerCursorWritten.promise, downgrade]);
            send = createSessionMessage({ actorUserId: owner.id, sessionId: sending.id, localId, ciphertext: "new transcript message" });
            await expect.poll(async () => {
                const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
                    SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname = current_database()
                        AND ${legacyPid}::integer = ANY(pg_blocking_pids(pid))
                `;
                return Number(count);
            }).toBe(1);
            release.resolve();
            await downgrade;
            await expect(send).resolves.toMatchObject({ ok: true, didWrite: true });
            await expect(db.sessionShare.findUniqueOrThrow({ where: grantWhere })).resolves.toMatchObject({ accessLevel: "view" });
            await expect(db.sessionMessage.count({ where: { sessionId: sending.id, localId } })).resolves.toBe(1);
            await expect(db.account.findUniqueOrThrow({ where: { id: owner.id } })).resolves.toMatchObject({ seq: 2 });
            await expect(db.account.findUniqueOrThrow({ where: { id: collaborator.id } })).resolves.toMatchObject({ seq: 3 });
        } finally {
            release.resolve();
            await Promise.allSettled([downgrade, send]);
        }
    });
});
