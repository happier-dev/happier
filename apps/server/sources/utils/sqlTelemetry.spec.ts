import { AsyncLocalStorage } from "node:async_hooks";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Fastify as HappierFastify } from "@/app/api/types";
import { enableMonitoring } from "@/app/api/utils/enableMonitoring";
import { inTx } from "@/storage/inTx";
import { db, initDbPostgres, initDbSqlite, prismaRuntime, shutdownDbClient } from "@/storage/prisma";
import { createPrismaDriverAdapter } from "@/storage/prismaDriverAdapters";
import { log } from "@/utils/logging/log";
import {
    captureSqlTelemetry,
    readSqlTelemetrySummary,
    recordSqlOrmOperation,
    withSqlTelemetryScope,
} from "@/utils/sqlTelemetry";

// The logger is an output boundary. Fastify, the transaction owner and SQLite are real.
vi.mock("@/utils/logging/log", () => ({
    log: vi.fn(),
    warn: vi.fn(),
    logger: { isLevelEnabled: () => true },
}));

async function createApp(enabled: string) {
    vi.stubEnv("HAPPIER_SQL_TELEMETRY", enabled);
    vi.stubEnv("HAPPIER_WEB_LATENCY_TRACE", "0");
    vi.stubEnv("HAPPIER_DB_PROVIDER", "sqlite");
    vi.stubEnv("DATABASE_URL", "file::memory:");
    await initDbSqlite();
    await db.$executeRawUnsafe('CREATE TABLE "Session" ("id" TEXT PRIMARY KEY)');
    const app = Fastify();
    enableMonitoring(app as unknown as HappierFastify);
    app.get("/queries", async () => {
        await inTx(async tx => {
            for (const id of ["session-secret-one", "session-secret-two", "session-secret-three"]) {
                await tx.session.findUnique({ where: { id }, select: { id: true } });
            }
            await tx.$queryRawUnsafe("SELECT 'raw-secret-literal'");
        });
        return { ok: true };
    });
    app.get("/empty", async () => ({ ok: true }));
    return app;
}

describe("request SQL telemetry", () => {
    afterEach(async () => {
        await shutdownDbClient();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        vi.clearAllMocks();
    });

    it("allocates no SQL scope and installs no Prisma extension or driver observer by default", async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", undefined);
        vi.stubEnv("HAPPIER_WEB_LATENCY_TRACE", "0");
        vi.stubEnv("HAPPIER_STACK_SHARED_DB_SOURCE_STACK", undefined);
        // No connection is opened. Inspect the real Prisma extension list at construction.
        vi.stubEnv("DATABASE_URL", "postgresql://localhost/happier_sql_telemetry_unused");
        initDbPostgres();
        const extensions: { getAllQueryCallbacks: (model: string, operation: string) => unknown[] } =
            Reflect.get(db, "_extensions");
        expect(extensions.getAllQueryCallbacks("Session", "findUnique")).toHaveLength(0);

        const createAdapter = () => createPrismaDriverAdapter("sqlite", "file::memory:", { sqliteBusyTimeoutMs: 0 });
        const disabled = createAdapter();
        const runScope = vi.spyOn(AsyncLocalStorage.prototype, "run");
        expect(withSqlTelemetryScope(readSqlTelemetrySummary)).toBeUndefined();
        expect(runScope).not.toHaveBeenCalled();

        // Construct both adapters around the same real binding. An accidental
        // observer on the disabled adapter would increment this enabled scope.
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        const enabled = createAdapter();
        const withoutObserver = await disabled.factory.connect();
        const withObserver = await enabled.factory.connect();
        try {
            const statement = { sql: "SELECT 1", args: [], argTypes: [] };
            const { summary } = await captureSqlTelemetry(async () => {
                await withoutObserver.queryRaw(statement);
                expect(readSqlTelemetrySummary()?.sqlCount).toBe(0);
                await withObserver.queryRaw(statement);
            });
            expect(summary?.sqlCount).toBe(1);
        } finally {
            await Promise.all([withoutObserver.dispose(), withObserver.dispose()]);
        }
    });

    it("uses sorted structural keys and leaves JSON operands opaque at the suspect threshold", async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        const models = prismaRuntime.dmmf.datamodel.models;
        const { summary } = await captureSqlTelemetry(() => {
            recordSqlOrmOperation("Account", "update", {
                where: { id: "first-input-id" },
                data: { avatar: { sessionId: "first-secret", unknownKey: true }, seq: { increment: 10 } },
            }, models);
            recordSqlOrmOperation("Account", "update", {
                data: { seq: { increment: 20 }, avatar: { publicKey: "second-secret" } },
                where: { id: "second-input-id" },
            }, models);
            expect(readSqlTelemetrySummary()?.n1).toEqual([]);
            recordSqlOrmOperation("Account", "update", {
                data: { seq: { increment: 30 }, avatar: { where: { id: "third-secret" } } },
                where: { id: "third-input-id", unknownInputKey: 123 },
            }, models);
        });
        expect(summary?.n1).toEqual([{
            shape: "Account.update:data[avatar,seq,seq.increment]:where[id]",
            count: 3,
            callSite: expect.stringMatching(/^utils\/sqlTelemetry\.spec\.ts:\d+:\d+$/u),
        }]);
    });

    it("leaves headers and logging inactive for a truthy flag other than 1", async () => {
        const app = await createApp("true");
        try {
            const reply = await app.inject("/queries");
            expect(reply.json()).toEqual({ ok: true });
            expect(reply.headers["x-happier-sql-stats"]).toBeUndefined();
            expect(reply.headers["x-happier-sql-n1"]).toBeUndefined();
            expect(vi.mocked(log)).not.toHaveBeenCalledWith(
                expect.objectContaining({ module: "sql-telemetry" }), expect.anything(),
            );
        } finally {
            await app.close();
        }
    });

    it("logs physical SQLite fingerprints with a source site and no SQL operands", async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        const app = await createApp("1");
        try {
            const reply = await app.inject("/queries");
            expect(reply.statusCode).toBe(200);
            const record = vi.mocked(log).mock.calls.map(([fields]) => fields)
                .find(fields => fields?.module === "sql-telemetry" && fields.sqlCount === 7);
            expect(record).toMatchObject({
                sqlFingerprints: expect.arrayContaining([
                    expect.objectContaining({ verb: "SELECT", table: "Session", count: 3,
                        callSite: expect.stringMatching(/^utils\/sqlTelemetry\.spec\.ts:/u),
                        fingerprint: expect.stringMatching(/^[a-f0-9]{24}$/u) }),
                    expect.objectContaining({ verb: "BEGIN", table: null, count: 1 }),
                    expect.objectContaining({ verb: "COMMIT", table: null, count: 1 }),
                ]),
            });
            expect(JSON.stringify(record)).not.toMatch(/session-secret|raw-secret/);
        } finally {
            await app.close();
        }
    });

    it("counts ORM operations, physical statements and interactive transactions, isolated by request", async () => {
        const app = await createApp("1");
        try {
            const [busy, empty] = await Promise.all([app.inject("/queries"), app.inject("/empty")]);
            expect(busy.json()).toEqual({ ok: true });
            // Four Prisma operations, plus SQLite PRAGMA query_only, BEGIN and COMMIT.
            expect(busy.headers["x-happier-sql-stats"]).toBe("orm=4;sql=7;tx=1");
            expect(busy.headers["x-happier-sql-n1"]).toBe(
                '[{"shape":"Session.findUnique:select[id]:where[id]","count":3}]',
            );
            expect(empty.headers["x-happier-sql-stats"]).toBe("orm=0;sql=0;tx=0");
            expect(empty.headers["x-happier-sql-n1"]).toBeUndefined();

            const records = vi.mocked(log).mock.calls
                .map(([fields]) => fields)
                .filter(fields => fields?.module === "sql-telemetry");
            expect(records).toEqual(expect.arrayContaining([
                expect.objectContaining({ level: "trace", ormCount: 4, sqlCount: 7, txCount: 1 }),
                expect.objectContaining({ level: "trace", ormCount: 0, sqlCount: 0, txCount: 0 }),
            ]));
            expect(JSON.stringify({ records, headers: busy.headers })).not.toMatch(/session-secret|raw-secret/);
        } finally {
            await app.close();
        }
    });
});
