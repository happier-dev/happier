import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { sessionPendingRoutes } from "./pendingRoutes";

describe("W98B-3 GET /v2/sessions/:sessionId/pending?projection=localIds cost & contract", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w98b3-pending-localids-",
            initAuth: true,
            sqliteConnectionLimit: 2,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv();
        process.env.HAPPIER_FEATURE_SESSIONS__ENABLED = "1";
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.sessionPendingMessage.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.session.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedSessionWithPendingMessages() {
        const owner = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" },
            select: { id: true },
        });
        const stranger = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                tag: `w98b3-${randomUUID()}`,
                accountId: owner.id,
                metadata: JSON.stringify({ path: "/tmp/w98b3", host: "localhost" }),
                pendingCount: 10,
                pendingVersion: 17,
            },
            select: { id: true },
        });

        const ciphertext32KiB = "A".repeat(32 * 1024);
        const positions = [9, 2, 7, 0, 5, 1, 8, 3, 6, 4];
        const seededQueued: Array<{ localId: string; position: number }> = [];
        for (let i = 0; i < positions.length; i += 1) {
            const localId = `queued-pos-${positions[i]}-${i}`;
            seededQueued.push({ localId, position: positions[i] });
            await db.sessionPendingMessage.create({
                data: {
                    sessionId: session.id,
                    localId,
                    content: { t: "encrypted", c: ciphertext32KiB },
                    status: "queued",
                    messageRole: "user",
                    authorAccountId: owner.id,
                    requestedAction: { v: 1, kind: "enqueue" },
                    position: positions[i],
                },
            });
        }
        const expectedQueuedLocalIds = [...seededQueued]
            .sort((a, b) => a.position - b.position)
            .map((row) => row.localId);

        const visibleDiscardedLocalId = "discarded-visible-1";
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                localId: visibleDiscardedLocalId,
                content: { t: "encrypted", c: ciphertext32KiB },
                status: "discarded",
                discardedAt: new Date("2026-12-13T10:00:00.000Z"),
                discardedReason: "manual",
                messageRole: "user",
                authorAccountId: owner.id,
                requestedAction: { v: 1, kind: "enqueue" },
                position: 99,
            },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                localId: "discarded-hidden-1",
                content: { t: "encrypted", c: ciphertext32KiB },
                status: "discarded",
                discardedAt: new Date("2026-12-13T10:05:00.000Z"),
                discardedReason: "resent_as_new",
                messageRole: "user",
                authorAccountId: owner.id,
                requestedAction: { v: 1, kind: "enqueue" },
                position: 100,
            },
        });

        return { owner, stranger, session, expectedQueuedLocalIds, visibleDiscardedLocalId, ciphertext32KiB };
    }

    it("drops HTTP wire size >99% (320+ KiB -> <1 KiB), omits content from SQL SELECT & JSON, preserves ordering/ETag/auth, and leaves default GET unchanged", async () => {
        const { owner, stranger, session, expectedQueuedLocalIds, visibleDiscardedLocalId, ciphertext32KiB } =
            await seedSessionWithPendingMessages();
        const ownerHeaders = { "x-test-user-id": owner.id };

        await withAuthenticatedTestApp((app) => {
            sessionPendingRoutes(app);
        }, async (app) => {
            // 1) Full GET baseline (must remain unchanged)
            const fullObserved: Array<{ model?: string; action: string; args: unknown }> = [];
            const stopFull = observeSqliteRequests({
                before: (request) => {
                    fullObserved.push({ model: request.model, action: request.action, args: request.args });
                },
            });
            const fullBefore = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending`,
                headers: ownerHeaders,
            });
            stopFull();

            expect(fullBefore.statusCode).toBe(200);
            const fullBytes = Buffer.byteLength(fullBefore.body, "utf8");
            expect(fullBytes).toBeGreaterThan(320 * 1024);
            const fullBody = fullBefore.json() as { pending: Array<Record<string, unknown>> };
            expect(fullBody.pending.map((row) => row.localId)).toEqual(expectedQueuedLocalIds);
            expect(fullBody.pending[0]?.content).toEqual({ t: "encrypted", c: ciphertext32KiB });
            const fullSelect = (
                fullObserved.find((req) => req.model === "SessionPendingMessage" && req.action === "findMany")?.args as
                    | { select?: Record<string, unknown> }
                    | undefined
            )?.select;
            expect(fullSelect?.content).toBe(true);

            // 2) Projected GET (?projection=localIds)
            const projectedObserved: Array<{ model?: string; action: string; args: unknown; result?: unknown }> = [];
            const stopProjected = observeSqliteRequests({
                after: (request, result) => {
                    projectedObserved.push({ model: request.model, action: request.action, args: request.args, result });
                },
            });
            const projected = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending?projection=localIds`,
                headers: ownerHeaders,
            });
            stopProjected();

            expect(projected.statusCode).toBe(200);
            expect(typeof projected.headers.etag).toBe("string");
            const projectedBytes = Buffer.byteLength(projected.body, "utf8");
            const reductionPct = ((fullBytes - projectedBytes) / fullBytes) * 100;
            console.log(
                `W98B3_METRICS full_bytes=${fullBytes} projected_bytes=${projectedBytes} reduction_pct=${reductionPct.toFixed(2)}`,
            );
            expect(projectedBytes).toBeLessThan(1024);
            expect(reductionPct).toBeGreaterThan(99);

            const projectedBody = projected.json() as { pending: Array<Record<string, unknown>>; pendingVersion?: unknown };
            expect(projectedBody).toEqual({
                pending: expectedQueuedLocalIds.map((localId) => ({ localId })),
            });
            expect("pendingVersion" in projectedBody).toBe(false);
            expect(projected.body).not.toContain(ciphertext32KiB.slice(0, 64));
            for (const row of projectedBody.pending) {
                expect(Object.keys(row)).toEqual(["localId"]);
            }

            // SQL SELECT must omit content (strictly { localId: true }) and skip Account hydration
            const pendingSelectCalls = projectedObserved.filter(
                (req) => req.model === "SessionPendingMessage" && req.action === "findMany",
            );
            expect(pendingSelectCalls).toHaveLength(1);
            const projectedSelect = (pendingSelectCalls[0]?.args as { select?: Record<string, unknown> } | undefined)?.select;
            expect(projectedSelect).toEqual({ localId: true });
            expect(projectedSelect?.content).toBeUndefined();
            const returnedDbRows = pendingSelectCalls[0]?.result as Array<Record<string, unknown>>;
            expect(returnedDbRows).toHaveLength(10);
            for (const row of returnedDbRows) {
                expect(Object.keys(row)).toEqual(["localId"]);
            }
            const accountLookups = projectedObserved.filter((req) => req.model === "Account");
            expect(accountLookups).toHaveLength(0);

            // ETag / 304 Not Modified still works on projected GET
            const projected304 = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending?projection=localIds`,
                headers: { ...ownerHeaders, "if-none-match": String(projected.headers.etag) },
            });
            expect(projected304.statusCode).toBe(304);
            expect(Buffer.byteLength(projected304.body, "utf8")).toBe(0);

            // 3) Projected GET with includeDiscarded=true preserves pendingVersion & visible-discarded filter while omitting content
            const discardedObserved: Array<{ model?: string; action: string; args: unknown }> = [];
            const stopDiscarded = observeSqliteRequests({
                before: (request) => {
                    discardedObserved.push({ model: request.model, action: request.action, args: request.args });
                },
            });
            const projectedDiscarded = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending?includeDiscarded=true&projection=localIds`,
                headers: ownerHeaders,
            });
            stopDiscarded();

            expect(projectedDiscarded.statusCode).toBe(200);
            expect(Buffer.byteLength(projectedDiscarded.body, "utf8")).toBeLessThan(1024);
            expect(projectedDiscarded.json()).toEqual({
                pending: [...expectedQueuedLocalIds, visibleDiscardedLocalId].map((localId) => ({ localId })),
                pendingVersion: 17,
            });
            const discardedSelects = discardedObserved
                .filter((req) => req.model === "SessionPendingMessage" && req.action === "findMany")
                .map((req) => (req.args as { select?: Record<string, unknown> } | undefined)?.select);
            expect(discardedSelects).toEqual([{ localId: true }, { localId: true }]);

            // 4) Auth, restricted-credential, and validation parity
            const invalidProjection = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending?projection=unknown`,
                headers: ownerHeaders,
            });
            expect(invalidProjection.statusCode).toBe(400);

            const unauthenticated = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending?projection=localIds`,
            });
            expect(unauthenticated.statusCode).toBe(401);

            const restrictedFull = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending`,
                headers: { "x-test-user-id": owner.id, "x-test-auth-token-kind": "account_directory" },
            });
            const restrictedProjected = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending?projection=localIds`,
                headers: { "x-test-user-id": owner.id, "x-test-auth-token-kind": "account_directory" },
            });
            expect(restrictedFull.statusCode).toBe(403);
            expect(restrictedProjected.statusCode).toBe(403);

            const strangerFull = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending`,
                headers: { "x-test-user-id": stranger.id },
            });
            const strangerProjected = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending?projection=localIds`,
                headers: { "x-test-user-id": stranger.id },
            });
            expect(strangerFull.statusCode).toBe(404);
            expect(strangerProjected.statusCode).toBe(404);

            // 5) Default GET after projected GET remains byte-for-byte identical
            const fullAfter = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/pending`,
                headers: ownerHeaders,
            });
            expect(fullAfter.statusCode).toBe(200);
            expect(fullAfter.body).toBe(fullBefore.body);
            expect(fullAfter.headers.etag).toBe(fullBefore.headers.etag);
        });
    });

    it("supports ?projection=localIds on execution-run pending route while preserving targetPendingState and omitting content from SQL SELECT", async () => {
        const { owner, session, ciphertext32KiB } = await seedSessionWithPendingMessages();
        const runId = "run_w98b3_projection_1";
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                targetExecutionRunId: runId,
                localId: "run-queued-2",
                content: { t: "encrypted", c: ciphertext32KiB },
                status: "queued",
                deliveryState: "blocked",
                deliveryBlockedReason: "runtime_config_blocked",
                messageRole: "user",
                authorAccountId: owner.id,
                requestedAction: { v: 1, kind: "enqueue" },
                position: 2,
            },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                targetExecutionRunId: runId,
                localId: "run-queued-1",
                content: { t: "encrypted", c: ciphertext32KiB },
                status: "queued",
                messageRole: "user",
                authorAccountId: owner.id,
                requestedAction: { v: 1, kind: "enqueue" },
                position: 1,
            },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                targetExecutionRunId: runId,
                localId: "run-discarded-visible",
                content: { t: "encrypted", c: ciphertext32KiB },
                status: "discarded",
                discardedAt: new Date("2026-12-13T10:00:00.000Z"),
                discardedReason: "manual",
                messageRole: "user",
                authorAccountId: owner.id,
                requestedAction: { v: 1, kind: "enqueue" },
                position: 9,
            },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                targetExecutionRunId: runId,
                localId: "run-discarded-hidden",
                content: { t: "encrypted", c: ciphertext32KiB },
                status: "discarded",
                discardedAt: new Date("2026-12-13T10:05:00.000Z"),
                discardedReason: "resent_as_new",
                messageRole: "user",
                authorAccountId: owner.id,
                requestedAction: { v: 1, kind: "enqueue" },
                position: 10,
            },
        });

        await withAuthenticatedTestApp((app) => {
            sessionPendingRoutes(app);
        }, async (app) => {
            const runObserved: Array<{ model?: string; action: string; args: unknown }> = [];
            const stop = observeSqliteRequests({
                before: (request) => {
                    runObserved.push({ model: request.model, action: request.action, args: request.args });
                },
            });
            const res = await app.inject({
                method: "GET",
                url: `/v2/sessions/${session.id}/execution-runs/${runId}/pending?includeDiscarded=true&projection=localIds`,
                headers: { "x-test-user-id": owner.id },
            });
            stop();

            expect(res.statusCode).toBe(200);
            expect(Buffer.byteLength(res.body, "utf8")).toBeLessThan(1024);
            expect(res.json()).toEqual({
                pending: [
                    { localId: "run-queued-1" },
                    { localId: "run-queued-2" },
                    { localId: "run-discarded-visible" },
                ],
                recipient: { kind: "execution_run", runId },
                pendingCount: 2,
                pendingBlockedCount: 1,
                pendingVersion: 17,
            });
            const findManySelects = runObserved
                .filter((req) => req.model === "SessionPendingMessage" && req.action === "findMany")
                .map((req) => (req.args as { select?: Record<string, unknown> } | undefined)?.select);
            expect(findManySelects).toEqual([
                { localId: true, deliveryState: true, deliveryBlockedReason: true },
                { localId: true },
            ]);
            expect(findManySelects.every((sel) => sel?.content === undefined)).toBe(true);
            const countCalls = runObserved.filter(
                (req) => req.model === "SessionPendingMessage" && req.action === "count",
            );
            expect(countCalls).toHaveLength(0);
            const accountLookups = runObserved.filter((req) => req.model === "Account");
            expect(accountLookups).toHaveLength(0);
        });
    });

    it("omits pm.\"content\" and author_profiles from the Postgres single-statement fast path SQL when projection=localIds", async () => {
        const { owner, session } = await seedSessionWithPendingMessages();
        const executedSql: string[] = [];
        const previousProvider = process.env.HAPPIER_DB_PROVIDER;
        process.env.HAPPIER_DB_PROVIDER = "postgres";

        const originalQueryRawUnsafe = db.$queryRawUnsafe;
        (db as unknown as { $queryRawUnsafe: (...args: unknown[]) => Promise<unknown> }).$queryRawUnsafe = async (
            sql: unknown,
        ) => {
            executedSql.push(String(sql));
            return [
                {
                    id: session.id,
                    primaryTeamId: null,
                    accountId: owner.id,
                    seq: 0,
                    currentStorageState: "hosted",
                    acceptedThroughServerSeq: null,
                    materializationPublicationId: null,
                    materializedThroughSourceAt: null,
                    publishedThroughServerSeq: null,
                    metadataLayoutVersion: 1,
                    latestTurnId: null,
                    updatedAt: new Date("2026-12-13T10:00:00.000Z"),
                    accountStatus: "active",
                    session_pendingVersion: 17,
                    grants: [],
                    pm_localId: "pg-local-1",
                },
                {
                    id: session.id,
                    primaryTeamId: null,
                    accountId: owner.id,
                    seq: 0,
                    currentStorageState: "hosted",
                    acceptedThroughServerSeq: null,
                    materializationPublicationId: null,
                    materializedThroughSourceAt: null,
                    publishedThroughServerSeq: null,
                    metadataLayoutVersion: 1,
                    latestTurnId: null,
                    updatedAt: new Date("2026-12-13T10:00:00.000Z"),
                    accountStatus: "active",
                    session_pendingVersion: 17,
                    grants: null,
                    pm_localId: "pg-local-2",
                },
            ];
        };

        try {
            await withAuthenticatedTestApp((app) => {
                sessionPendingRoutes(app);
            }, async (app) => {
                const res = await app.inject({
                    method: "GET",
                    url: `/v2/sessions/${session.id}/pending?projection=localIds`,
                    headers: { "x-test-user-id": owner.id },
                });
                expect(res.statusCode).toBe(200);
                expect(res.json()).toEqual({
                    pending: [{ localId: "pg-local-1" }, { localId: "pg-local-2" }],
                });
                expect(executedSql).toHaveLength(1);
                expect(executedSql[0]).toContain('pm."localId"');
                expect(executedSql[0]).toContain('ORDER BY pm."position" ASC, pm."createdAt" ASC, pm."localId" ASC');
                expect(executedSql[0]).toContain('ORDER BY pm."updatedAt" DESC, pm."createdAt" DESC');
                expect(executedSql[0]).toContain('pm."discardedReason" <> ALL($6::text[])');
                expect(executedSql[0]).not.toContain('pm."content"');
                expect(executedSql[0]).not.toContain("author_profiles");
            });
        } finally {
            (db as unknown as { $queryRawUnsafe: unknown }).$queryRawUnsafe = originalQueryRawUnsafe;
            if (previousProvider === undefined) {
                delete process.env.HAPPIER_DB_PROVIDER;
            } else {
                process.env.HAPPIER_DB_PROVIDER = previousProvider;
            }
        }
    });
});
