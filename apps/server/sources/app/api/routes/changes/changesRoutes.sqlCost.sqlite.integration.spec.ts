import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { captureAccountStoredContentCompatibilityForHttpRequest } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { currentAccountStoredContentCompatibilityHeaders } from "../../testkit/accountStoredContentCompatibility";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { changesRoutes } from "./changesRoutes";

const CURRENT_HEADERS = currentAccountStoredContentCompatibilityHeaders;

describe("GET /v2/changes SQL & transaction cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-changes-sql-cost-",
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: "1" },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("serves caught-up V4, legacy, and session-filtered reads in 1 SQL statement and 0 transactions", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" },
        });
        const kvCursor = await inTx(tx => markAccountChanged(tx, {
            accountId: account.id, kind: "kv", entityId: "self", hint: { keys: ["alpha"] },
        })).then(pub => pub.resolveCursor());
        const latestCursor = await inTx(tx => markAccountChanged(tx, {
            accountId: account.id, kind: "session", entityId: session.id,
        })).then(pub => pub.resolveCursor());
        expect(latestCursor).toBeGreaterThan(kvCursor);

        await withAuthenticatedTestApp((app) => {
            app.addHook("preHandler", async (request: Parameters<typeof captureAccountStoredContentCompatibilityForHttpRequest>[0]) => {
                captureAccountStoredContentCompatibilityForHttpRequest(request);
            });
            changesRoutes(app);
        }, async (app) => {
            // Warm up SQLite read-snapshot client initialization before measuring steady-state cost.
            await app.inject({
                method: "GET",
                url: `/v2/changes?after=${latestCursor}`,
                headers: { "x-test-user-id": account.id, ...CURRENT_HEADERS },
            });

            // 1. V4 full feed caught up at current seq
            const v4 = await captureSqlTelemetry(() => app.inject({
                method: "GET",
                url: `/v2/changes?after=${latestCursor}`,
                headers: { "x-test-user-id": account.id, ...CURRENT_HEADERS },
            }));
            expect(v4.result.statusCode).toBe(200);
            expect(v4.result.json()).toEqual({
                changes: [],
                nextCursor: latestCursor,
                full: false,
                sessionAccessWitness: { v: 1, throughCursor: latestCursor, entries: [] },
            });
            expect(v4.summary?.sqlCount).toBe(1);
            expect(v4.summary?.ormCount).toBe(1);
            expect(v4.summary?.txCount).toBe(0);

            // 2. Legacy (pre-V4) client caught up at current seq
            const legacy = await captureSqlTelemetry(() => app.inject({
                method: "GET",
                url: `/v2/changes?after=${latestCursor}`,
                headers: { "x-test-user-id": account.id },
            }));
            expect(legacy.result.statusCode).toBe(200);
            expect(legacy.result.json()).toEqual({
                changes: [],
                nextCursor: latestCursor,
            });
            expect(legacy.summary?.sqlCount).toBe(1);
            expect(legacy.summary?.ormCount).toBe(1);
            expect(legacy.summary?.txCount).toBe(0);

            // 3. Session-filtered V4 read caught up at current seq
            const filtered = await captureSqlTelemetry(() => app.inject({
                method: "GET",
                url: `/v2/changes?after=${latestCursor}&sessionId=${session.id}`,
                headers: { "x-test-user-id": account.id, ...CURRENT_HEADERS },
            }));
            expect(filtered.result.statusCode).toBe(200);
            expect(filtered.result.json()).toEqual({
                changes: [],
                nextCursor: latestCursor,
                full: false,
                sessionAccessWitness: { v: 1, throughCursor: latestCursor, entries: [] },
            });
            expect(filtered.summary?.sqlCount).toBe(1);
            expect(filtered.summary?.ormCount).toBe(1);
            expect(filtered.summary?.txCount).toBe(0);

            // 4. Newly published change after caught-up read is immediately visible.
            const nextCursor = await inTx(tx => markAccountChanged(tx, {
                accountId: account.id, kind: "machine", entityId: "m-1",
            })).then(pub => pub.resolveCursor());
            const afterWrite = await app.inject({
                method: "GET",
                url: `/v2/changes?after=${latestCursor}`,
                headers: { "x-test-user-id": account.id, ...CURRENT_HEADERS },
            });
            expect(afterWrite.statusCode).toBe(200);
            expect(afterWrite.json()).toMatchObject({
                changes: [{ cursor: nextCursor, kind: "machine", entityId: "m-1" }],
                nextCursor,
                full: false,
            });
        });
    });

    it("opens 0 transactions and issues 3 SQL statements for non-session V4 change pages", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        await inTx(tx => markAccountChanged(tx, {
            accountId: account.id, kind: "kv", entityId: "self", hint: { keys: ["k1"] },
        }));
        const lastCursor = await inTx(tx => markAccountChanged(tx, {
            accountId: account.id, kind: "machine", entityId: "m-1",
        })).then(pub => pub.resolveCursor());

        await withAuthenticatedTestApp((app) => {
            app.addHook("preHandler", async (request: Parameters<typeof captureAccountStoredContentCompatibilityForHttpRequest>[0]) => {
                captureAccountStoredContentCompatibilityForHttpRequest(request);
            });
            changesRoutes(app);
        }, async (app) => {
            // Warm up SQLite read-snapshot client initialization.
            await app.inject({
                method: "GET",
                url: `/v2/changes?after=${lastCursor}`,
                headers: { "x-test-user-id": account.id, ...CURRENT_HEADERS },
            });

            const measured = await captureSqlTelemetry(() => app.inject({
                method: "GET",
                url: "/v2/changes?after=0&limit=50",
                headers: { "x-test-user-id": account.id, ...CURRENT_HEADERS },
            }));
            expect(measured.result.statusCode).toBe(200);
            expect(measured.result.json()).toMatchObject({
                changes: [
                    expect.objectContaining({ kind: "kv", entityId: "self" }),
                    expect.objectContaining({ kind: "machine", entityId: "m-1" }),
                ],
                nextCursor: lastCursor,
                full: false,
                sessionAccessWitness: { v: 1, throughCursor: lastCursor, entries: [] },
            });
            // account.findUnique + accountChange.findMany + currentAccount.findUnique = 3 SQL, 0 TX.
            expect(measured.summary?.sqlCount).toBe(3);
            expect(measured.summary?.ormCount).toBe(3);
            expect(measured.summary?.txCount).toBe(0);
        });
    });

    it("preserves cursor-gone checks and session access witness when session rows are present", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" },
        });
        const sessionCursor = await inTx(tx => markAccountChanged(tx, {
            accountId: account.id, kind: "session", entityId: session.id,
        })).then(pub => pub.resolveCursor());

        await withAuthenticatedTestApp((app) => {
            app.addHook("preHandler", async (request: Parameters<typeof captureAccountStoredContentCompatibilityForHttpRequest>[0]) => {
                captureAccountStoredContentCompatibilityForHttpRequest(request);
            });
            changesRoutes(app);
        }, async (app) => {
            // Warm up read-snapshot connection.
            await app.inject({
                method: "GET",
                url: `/v2/changes?after=${sessionCursor}`,
                headers: { "x-test-user-id": account.id, ...CURRENT_HEADERS },
            });

            const withSession = await captureSqlTelemetry(() => app.inject({
                method: "GET",
                url: "/v2/changes?after=0&limit=50",
                headers: { "x-test-user-id": account.id, ...CURRENT_HEADERS },
            }));
            expect(withSession.result.statusCode).toBe(200);
            expect(withSession.result.json()).toMatchObject({
                changes: [expect.objectContaining({
                    cursor: sessionCursor,
                    kind: "session",
                    entityId: session.id,
                    hint: expect.objectContaining({ pendingExecutionRunIds: [] }),
                })],
                nextCursor: sessionCursor,
                full: false,
                sessionAccessWitness: {
                    v: 1,
                    throughCursor: sessionCursor,
                    entries: [{ sessionId: session.id, cursor: sessionCursor, status: "available" }],
                },
            });
            expect(withSession.summary?.txCount).toBe(1);

            // Future cursor -> 410 in 1 SQL, 0 TX.
            const future = await captureSqlTelemetry(() => app.inject({
                method: "GET",
                url: `/v2/changes?after=${sessionCursor + 10}`,
                headers: { "x-test-user-id": account.id, ...CURRENT_HEADERS },
            }));
            expect(future.result.statusCode).toBe(410);
            expect(future.summary?.sqlCount).toBe(1);
            expect(future.summary?.txCount).toBe(0);

            // Behind changesFloor -> 410 in 1 SQL, 0 TX.
            await db.account.update({ where: { id: account.id }, data: { changesFloor: sessionCursor } });
            const behind = await captureSqlTelemetry(() => app.inject({
                method: "GET",
                url: "/v2/changes?after=0",
                headers: { "x-test-user-id": account.id, ...CURRENT_HEADERS },
            }));
            expect(behind.result.statusCode).toBe(410);
            expect(behind.summary?.sqlCount).toBe(1);
            expect(behind.summary?.txCount).toBe(0);
        });
    });
});
