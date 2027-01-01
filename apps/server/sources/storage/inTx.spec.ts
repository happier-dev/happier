import { afterEach, describe, expect, it, vi } from "vitest";
import { PrismaClientKnownRequestError } from "@prisma/client/runtime/client";
import { DriverAdapterError } from "@prisma/driver-adapter-utils";

import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";
import { installDbModuleMock, inTxPostgresControlStatementMock } from "../app/api/testkit/dbMocks";
import { withWebLatencyTrace } from "@/utils/webLatencyTrace";
import { initDbPostgres, prismaRuntime, shutdownDbClient } from "@/storage/prisma";
import { register } from "@/app/monitoring/metrics/registry";
import { registerDatabasePoolStatsReader } from "@/app/monitoring/metrics/databaseDriverMetrics";
import type { Tx } from "./inTx";

// PostgreSQL command execution is the database boundary, including LOCAL settings.
const transactionBoundary = () => ({ ...inTxPostgresControlStatementMock });
const transaction = vi.fn(async (fn: any, _opts?: any) => fn(transactionBoundary()));
const delayMock = vi.fn(async () => {});
const recordDatabaseTransactionRetry = vi.fn();

installDbModuleMock({
    db: {
        $transaction: transaction,
    },
});

/** Prisma 7 driver-failure metadata exactly as @prisma/adapter-pg attaches it to raw-query errors. */
function pgDriverMeta(sqlState: string, message?: string) {
    return { driverAdapterError: { cause: {
        kind: sqlState === "40001" || sqlState === "40P01" ? "TransactionWriteConflict" : "postgres",
        originalCode: sqlState,
        ...(message === undefined ? {} : { originalMessage: message }),
    } } };
}
vi.hoisted(() => vi.stubEnv("METRICS_ENABLED", "true"));

const logMock = vi.fn();

vi.mock("@/utils/runtime/delay", () => ({ delay: delayMock }));
vi.mock("@/utils/logging/log", () => ({
    log: (...args: any[]) => logMock(...args),
    logger: { isLevelEnabled: () => true },
}));
vi.mock("@/app/monitoring/metrics/sessionWriteMetrics", () => ({
    recordDatabaseTransactionRetry: (...args: any[]) => recordDatabaseTransactionRetry(...args),
}));

// `installDbModuleMock` uses `vi.doMock`, which is not hoisted, so `./inTx`
// has to load after the mocks above — but it must not load inside a case
// either. Paying the file's first transform inside a case's 20 s test budget
// is what made the first case time out under host load and leave its still
// running `inTx` to land an extra `$transaction` call in the next case. The
// module reads retry settings per call, while Prisma owns the initialized
// pool's lifetime, so one load here during collection serves every case.
const inTxModule = await import("./inTx");
const { inTx, afterTx, transactionResult } = inTxModule;

describe("inTx", () => {
    const envSnapshot = snapshotEnv();

    afterEach(() => {
        vi.restoreAllMocks();
        restoreEnv(envSnapshot);
        inTxModule.forgetPostgresOperatorStatementTimeoutForTests();
        transaction.mockReset();
        transaction.mockImplementation(async (fn: any, _opts?: any) => fn(transactionBoundary()));
        delayMock.mockClear();
        logMock.mockClear();
        recordDatabaseTransactionRetry.mockClear();
    });

    it("keeps transaction admission within the initialized pool budget until database reinitialization", async () => {
        applyEnvValues({
            HAPPIER_DB_PROVIDER: "postgres",
            DATABASE_URL: "postgresql://test:test@localhost:5432/test?connection_limit=3&pool_timeout=7.5",
            HAPPIER_DB_CONNECTION_LIMIT: "2",
            HAPPY_DB_CONNECTION_LIMIT: undefined,
        });
        initDbPostgres();
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let entered!: () => void;
        const ready = new Promise<void>(resolve => { entered = resolve; });
        const holder = inTx(async () => { entered(); await held; });
        try {
            await ready;
            // The native pool still has two slots. A later environment edit
            // must not let transactions consume its reserved discovery slot.
            process.env.HAPPIER_DB_CONNECTION_LIMIT = "5";
            await expect(inTx(async () => "unexpected admission", { maxWaitMs: 20 }))
                .rejects.toBeInstanceOf(inTxModule.TransactionAcquisitionUnavailableError);
            expect(logMock.mock.calls).toEqual([[expect.objectContaining({
                phase: "local-admission",
                pool: { totalCount: 0, idleCount: 0, waitingCount: 0, max: 2, pool_timeout: 7.5 },
            }), "Database transaction acquisition is unavailable"]]);
        } finally {
            release();
            await holder;
            await shutdownDbClient();
        }

        process.env.HAPPIER_DB_CONNECTION_LIMIT = "3";
        initDbPostgres();
        let releaseReinitialized!: () => void;
        const heldReinitialized = new Promise<void>(resolve => { releaseReinitialized = resolve; });
        let reinitializedEntries = 0;
        const readers = [0, 1].map(() => inTx(async () => {
            reinitializedEntries++;
            await heldReinitialized;
        }));
        try {
            await vi.waitFor(() => expect(reinitializedEntries).toBe(2));
        } finally {
            releaseReinitialized();
            await Promise.all(readers);
            await shutdownDbClient();
        }
    });

    it("exports local wait separately from driver wait, and only times admitted attempts", async () => {
        applyEnvValues({
            HAPPIER_DB_PROVIDER: "postgres",
            DATABASE_URL: "postgresql://test:test@localhost:5432/test?connection_limit=2",
            HAPPIER_DB_CONNECTION_LIMIT: "2",
        });
        initDbPostgres();
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        let clockMs = 1_000;
        vi.spyOn(performance, "now").mockImplementation(() => clockMs);
        const metrics = () => register.metrics();
        const histogramSum = async () => Number((await metrics())
            .match(/^database_transaction_admission_wait_ms_sum (.+)$/m)?.[1]);
        const histogramCount = async () => Number((await metrics())
            .match(/^database_transaction_admission_wait_ms_count (.+)$/m)?.[1]);
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const holder = inTx(async () => { await held; });
        const waiting = inTx(async () => "admitted", { maxWaitMs: 5_000 });
        const expired = inTx(async () => "expired", { maxWaitMs: 20 });
        const expiresWithoutAdmission = expect(expired).rejects.toBeInstanceOf(inTxModule.TransactionAcquisitionUnavailableError);
        try {
            expect(await metrics()).toMatch(/^database_transaction_admission_waiting 2$/m);
            expect(await metrics()).toMatch(/^prisma_client_queries_wait 0$/m);
            const beforeSum = await histogramSum();
            const beforeCount = await histogramCount();
            await vi.advanceTimersByTimeAsync(20);
            await expiresWithoutAdmission;
            expect(await metrics()).toMatch(/^database_transaction_admission_waiting 1$/m);
            clockMs += 250;
            release();
            await expect(waiting).resolves.toBe("admitted");
            expect(await metrics()).toMatch(/^database_transaction_admission_waiting 0$/m);
            expect(await histogramSum()).toBe(beforeSum + 250);
            expect(await histogramCount()).toBe(beforeCount + 1);
        } finally {
            release();
            await Promise.allSettled([holder, waiting, expired, expiresWithoutAdmission]);
            vi.useRealTimers();
            await shutdownDbClient();
        }
    });

    it("resolves an explicit transaction result once before commit and exposes it after commit", async () => {
        const phases: string[] = [];
        transaction.mockImplementationOnce(async fn => {
            const result = await fn(transactionBoundary());
            phases.push("commit");
            return result;
        });
        const project = vi.fn(() => {
            phases.push("project");
            return { cursor: 7 };
        });

        await expect(inTx(async tx => {
            afterTx(tx, () => { phases.push("after-commit"); });
            phases.push("domain");
            return transactionResult(project);
        })).resolves.toEqual({ cursor: 7 });

        expect(project).toHaveBeenCalledTimes(1);
        expect(phases).toEqual(["domain", "project", "commit", "after-commit"]);
    });

    it("rolls back a failing transaction result without running after-commit work", async () => {
        let committed = false;
        transaction.mockImplementationOnce(async fn => {
            const result = await fn(transactionBoundary());
            committed = true;
            return result;
        });
        const afterCommit = vi.fn();
        const failure = new Error("publication result unavailable");

        await expect(inTx(async tx => {
            afterTx(tx, afterCommit);
            return transactionResult(() => { throw failure; });
        })).rejects.toBe(failure);

        expect(committed).toBe(false);
        expect(afterCommit).not.toHaveBeenCalled();
    });

    it("preserves ordinary function and object transaction results", async () => {
        const ordinaryFunction = vi.fn(() => "caller-owned");
        const ordinaryObject = { resolve: ordinaryFunction };

        await expect(inTx(async () => ordinaryFunction)).resolves.toBe(ordinaryFunction);
        await expect(inTx(async () => ordinaryObject)).resolves.toBe(ordinaryObject);
        expect(ordinaryFunction).not.toHaveBeenCalled();
    });

    it("reports a failed after-commit callback instead of discarding it", async () => {
        const later = vi.fn();
        const failure = new Error("eviction publication failed");

        await expect(inTx(async (tx) => {
            afterTx(tx, () => { throw failure; });
            afterTx(tx, later);
            return "committed";
        })).resolves.toBe("committed");

        // The commit stands and later callbacks still run, but the failure is
        // observable rather than swallowed.
        expect(later).toHaveBeenCalledTimes(1);
        expect(logMock).toHaveBeenCalledWith(
            expect.objectContaining({ module: "storage-tx" }),
            expect.stringContaining("after-commit callback failed"),
            failure,
        );
    });

    it("reports a rejected after-commit callback once, without an unhandled rejection", async () => {
        const failure = new Error("publication read failed");
        const unhandled = vi.fn();
        process.on("unhandledRejection", unhandled);
        const order: string[] = [];
        try {
            await expect(inTx(async (tx) => {
                afterTx(tx, async () => { order.push("first"); throw failure; });
                afterTx(tx, () => { order.push("later"); });
                return "committed";
            })).resolves.toBe("committed");
            // Node raises an unhandled rejection once the current microtasks are done.
            await new Promise((resolve) => setImmediate(resolve));
        } finally {
            process.off("unhandledRejection", unhandled);
        }

        expect(order).toEqual(["first", "later"]);
        expect(unhandled).not.toHaveBeenCalled();
        const reported = logMock.mock.calls.filter((call) => call[1] === "after-commit callback failed");
        expect(reported).toEqual([[expect.objectContaining({ module: "storage-tx" }), "after-commit callback failed", failure]]);
    });

    it.each(["23b2ed82-2ef7-4e4e-af0f-f64d599a08c6", "req-142h"])("attributes transaction timings to their owner without losing request correlation (%s)", async (requestId) => {
        applyEnvValues({ HAPPIER_WEB_LATENCY_TRACE: "1", HAPPIER_DB_PROVIDER: "postgres" });
        await expect(withWebLatencyTrace(requestId, () => inTx(async (tx) => {
            expect(inTxModule.getTransactionContext(tx, { optional: true })?.requestId).toBe(requestId);
            return "committed";
        }, {
            transactionClass: "qualified-provider-account-usage.write",
        }))).resolves.toBe("committed");

        for (const phase of ["db.transaction.callback", "db.transaction.attempt"]) {
            expect(logMock).toHaveBeenCalledWith(expect.objectContaining({
                phase, requestId, transactionClass: "qualified-provider-account-usage.write",
                elapsedMs: expect.any(Number),
            }), "[web-latency]");
        }
    });

    it("carries the transaction owner on a request-deadline error", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        vi.spyOn(Date, "now").mockReturnValue(1_000);

        await expect(inTx(async () => "unreachable", {
            deadlineAtMs: 1_000,
            transactionClass: "workflow-pull-run-origin-delivery",
        })).rejects.toMatchObject({
            name: "TransactionDeadlineExceededError",
            transactionClass: "workflow-pull-run-origin-delivery",
        });
        expect(transaction).not.toHaveBeenCalled();
    });

    it.each([
        { code: "P2028", message: "A query cannot be executed on an expired transaction.", isolationLevel: "RepeatableRead", readOnly: true, outcome: "deadline-exceeded" },
        { code: "P2034", message: "Transaction failed due to a write conflict or a deadlock.", isolationLevel: "Serializable", readOnly: false, outcome: "conflict-exhausted" },
    ] as const)("distinguishes $code rollback diagnostics at the actual isolation policy", async failure => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "0" });
        await expect(inTx(async () => { throw new PrismaClientKnownRequestError(failure.message, {
            code: failure.code, clientVersion: "6.19.2",
        }); }, { isolationLevel: failure.isolationLevel, readOnly: failure.readOnly, transactionClass: "measured-owner" }))
            .rejects.toBeInstanceOf(failure.code === "P2028" ? inTxModule.TransactionDeadlineExceededError : inTxModule.TransactionConflictExhaustedError);
        expect(logMock).toHaveBeenCalledWith(expect.objectContaining({ event: "transaction-rollback", prismaCode: failure.code,
            isolationLevel: failure.isolationLevel, readOnly: failure.readOnly, transactionClass: "measured-owner", attempts: 1, outcome: failure.outcome }),
        failure.code === "P2028" ? "Database transaction deadline expired" : "Database transaction rollback recovery exhausted");
    });

    it.each([
        { message: "canceling statement due to statement timeout", expected: "database_transaction_timeout" },
        { message: "canceling statement due to user request", expected: "database_transaction_conflict_exhausted" },
    ])("projects a cancelled single-statement read ($message) as the transaction owner does", async ({ message, expected }) => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        const cancelled = Object.assign(new Error("private SQL contents"), { code: "P2010", meta: pgDriverMeta("57014", message) });
        const failure = await inTx(async () => { throw cancelled; }, { readOnly: true, singleStatementRead: true }).catch(error => error);
        const { readDatabaseErrorCode } = await import("./transactionErrors");
        expect(readDatabaseErrorCode(failure)).toBe(expected);
        expect(transaction).not.toHaveBeenCalled();
    });

    it("leaves other single-statement read failures to the global storage projection", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        const unavailable = Object.assign(new Error("private SQL contents"), { code: "P2024" });
        await expect(inTx(async () => { throw unavailable; }, { readOnly: true, singleStatementRead: true })).rejects.toBe(unavailable);
    });

    it.each([
        ["prepare", { prepare: async () => async () => {} }],
        ["deadlineAtMs", { deadlineAtMs: Date.now() + 1_000 }],
        ["timeoutMs", { timeoutMs: 1_000 }],
        ["maxWaitMs", { maxWaitMs: 1_000 }],
    ] as const)("refuses %s on a single-statement read before reading", async (_name, extra) => {
        for (const provider of ["postgres", "sqlite"]) {
            applyEnvValues({ HAPPIER_DB_PROVIDER: provider });
            const read = vi.fn(async () => "value");
            await expect(inTx(read, { readOnly: true, singleStatementRead: true, ...extra })).rejects.toThrow(/singleStatementRead/);
            expect(read).not.toHaveBeenCalled();
        }
    });

    it("uses read-committed transactions by default", async () => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_PROVIDER: undefined,
        });

        const result = await inTx(async () => 123);

        expect(result).toBe(123);
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(transaction.mock.calls[0]!.length).toBe(2);
        expect(transaction.mock.calls[0]![1]).toEqual(expect.objectContaining({ isolationLevel: "ReadCommitted" }));
    });

    it.each([0, 60])("preserves the initial stricter SQL budget through callback work (callback work: %s ms)", async callbackWorkMs => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        let clock = 1_000;
        vi.spyOn(Date, "now").mockImplementation(() => clock);
        const budgets: number[] = [];
        let appliedBudget = 50;
        let queryBudget: number | undefined;
        transaction.mockImplementation(async fn => fn({
            ...transactionBoundary(),
            async $queryRaw() { clock += 2; return [{ statement_timeout: "50ms" }]; },
            async $executeRawUnsafe(query: string) {
                appliedBudget = Number(query.split(" = ")[1]);
                budgets.push(appliedBudget);
                clock += 2;
                return 0;
            },
            $queryRawUnsafe() {
                // The persistent Prisma boundary is lazy: no SQL before await.
                return { then(resolve: (rows: unknown[]) => unknown, reject?: (reason: unknown) => unknown) {
                    return Promise.resolve().then(() => { queryBudget = appliedBudget; return [{ value: 1 }]; }).then(resolve, reject);
                } };
            },
        }));
        await expect(inTx(async tx => {
            // The stricter operator limit is the one budget set at transaction start.
            expect(budgets).toEqual([50]);
            clock += callbackWorkMs;
            return await tx.$queryRawUnsafe("SELECT 1 AS value");
        }, { timeoutMs: 100, readOnly: true })).resolves.toEqual([{ value: 1 }]);
        expect(budgets).toEqual([50]);
        expect(queryBudget).toBe(50);
    });

    it("discovers the operator SQL limit once, then frames each transaction with a single budget statement", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        vi.spyOn(Date, "now").mockReturnValue(1_000);
        const statements: string[] = [];
        transaction.mockImplementation(async fn => fn({
            ...transactionBoundary(),
            async $queryRaw(query: TemplateStringsArray) {
                statements.push(query.join("?"));
                return [{ statement_timeout: "0" }];
            },
            async $executeRawUnsafe(query: string) { statements.push(query); return 0; },
        }));
        for (let index = 0; index < 3; index++) await inTx(async () => index, { timeoutMs: 1234 });
        expect(statements).toEqual([
            "SHOW statement_timeout", "SET LOCAL statement_timeout = 1234",
            "SET LOCAL statement_timeout = 1234",
            "SET LOCAL statement_timeout = 1234",
        ]);
    });

    it("passes the resolved statement budget into the PostgreSQL transaction frame after discovery so the adapter can combine SET LOCAL with BEGIN", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        vi.spyOn(Date, "now").mockReturnValue(1_000);
        const statements: string[] = [];
        const adapters = await import("./prismaDriverAdapters");
        const framedTimeouts: Array<number | undefined> = [];
        const frameSpy = vi.spyOn(adapters, "runWithPostgresTransactionFrame").mockImplementation(async (options, fn) => {
            framedTimeouts.push(options.statementTimeoutMs);
            const frame = {
                readOnly: options.readOnly,
                statementTimeoutMs: options.statementTimeoutMs,
                claimed: true,
                appliedReadOnly: options.readOnly,
                // Simulate the PostgreSQL adapter applying `BEGIN ...; SET LOCAL statement_timeout = N` in one round-trip.
                appliedStatementTimeoutMs: options.statementTimeoutMs,
            };
            return fn(frame);
        });
        try {
            transaction.mockImplementation(async fn => fn({
                ...transactionBoundary(),
                async $queryRaw(query: TemplateStringsArray) {
                    statements.push(query.join("?"));
                    return [{ statement_timeout: "500ms" }];
                },
                async $executeRawUnsafe(query: string) { statements.push(query); return 0; },
            }));
            await inTx(async () => 1, { timeoutMs: 1_234 });
            await inTx(async () => 2, { timeoutMs: 1_234 });
            await inTx(async () => 3, { timeoutMs: 250 });
            expect(framedTimeouts).toEqual([undefined, 500, 250]);
            // Only the first transaction runs SHOW + SET LOCAL; subsequent transactions emit zero separate SET LOCAL calls.
            expect(statements).toEqual(["SHOW statement_timeout", "SET LOCAL statement_timeout = 500"]);
        } finally {
            frameSpy.mockRestore();
        }
    });

    it("refuses an attempt that expires during budget discovery before invoking its callback", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "0" });
        let clock = 1_000;
        vi.spyOn(Date, "now").mockImplementation(() => clock);
        transaction.mockImplementation(async fn => fn({
            ...transactionBoundary(),
            async $queryRaw() { clock += 100; return [{ statement_timeout: "0" }]; },
        }));
        const callback = vi.fn(async () => "must not run");
        await expect(inTx(callback, { timeoutMs: 100 }))
            .rejects.toBeInstanceOf(inTxModule.TransactionDeadlineExceededError);
        expect(callback).not.toHaveBeenCalled();
    });

    it.each([false, true])("orders an optional prepared fence before the first callback read (prepare: %s)", async prepared => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        vi.spyOn(Date, "now").mockReturnValue(1_000);
        const statements: string[] = [];
        transaction.mockImplementation(async fn => {
            statements.push("begin");
            return fn({
                ...transactionBoundary(),
                async $queryRaw(query: TemplateStringsArray) {
                    statements.push(query.join("?"));
                    return [{ statement_timeout: "0" }];
                },
                async $executeRawUnsafe(query: string) { statements.push(query); return 0; },
                $queryRawUnsafe(query: string) {
                    return { then(resolve: (rows: unknown[]) => unknown, reject?: (reason: unknown) => unknown) {
                        return Promise.resolve().then(() => { statements.push(query); return []; }).then(resolve, reject);
                    } };
                },
            });
        });
        await expect(inTx(async tx => {
            await tx.$queryRawUnsafe("callback read");
            return "committed";
        }, {
            isolationLevel: "Serializable", timeoutMs: 1234, maxWaitMs: 234,
            ...(prepared ? { prepare: async () => {
                statements.push("prepare");
                return async (tx: Tx) => { await tx.$queryRawUnsafe("fence"); };
            } } : {}),
        })).resolves.toBe("committed");
        expect(statements).toEqual([
            ...(prepared ? ["prepare"] : []), "begin", "SHOW statement_timeout",
            "SET LOCAL statement_timeout = 1234", ...(prepared ? ["fence"] : []), "callback read",
        ]);
        expect(transaction.mock.calls[0]![1]).toEqual({ isolationLevel: "Serializable", timeout: 1234, maxWait: 234 });
    });

    it("prepares a fresh fence on replay before admitting the callback", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        const admitted: number[] = [];
        const fenced: number[] = [];
        let preparations = 0;
        await expect(inTx(async () => {
            admitted.push(preparations);
            return "committed";
        }, { prepare: async () => {
            const attempt = ++preparations;
            return async () => {
                fenced.push(attempt);
                if (attempt === 1) throw new inTxModule.TransactionReplayRequiredError("session-account-audience-changed");
            };
        } })).resolves.toBe("committed");
        expect(fenced).toEqual([1, 2]);
        expect(admitted).toEqual([2]);
        expect(delayMock).toHaveBeenCalledTimes(1);
    });

    it("charges preparation time to the original request deadline", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
        const callback = vi.fn(async () => "unreachable");
        const fence = vi.fn(async () => {});
        await expect(inTx(callback, { deadlineAtMs: 2_000, prepare: async () => {
            now.mockReturnValue(2_000);
            return fence;
        } })).rejects.toBeInstanceOf(inTxModule.TransactionDeadlineExceededError);
        expect(transaction).not.toHaveBeenCalled();
        expect(fence).not.toHaveBeenCalled();
        expect(callback).not.toHaveBeenCalled();
    });

    it("charges preparation to the derived maxWait plus timeout deadline without a caller deadline", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
        const callback = vi.fn(async () => "unreachable");
        await expect(inTx(callback, { maxWaitMs: 100, timeoutMs: 100, prepare: async () => {
            now.mockReturnValue(1_200);
            return async () => {};
        } })).rejects.toBeInstanceOf(inTxModule.TransactionDeadlineExceededError);
        expect(transaction).not.toHaveBeenCalled();
        expect(callback).not.toHaveBeenCalled();
    });

    it("refuses conflict backoff beyond the derived operation deadline", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_RETRY_BASE_DELAY_MS: "200",
            HAPPIER_DB_TX_RETRY_JITTER_FACTOR: "0" });
        const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
        const conflict = Object.assign(new Error("Rolled back"), { code: "P2034" });
        transaction.mockImplementationOnce(async () => { now.mockReturnValue(1_100); throw conflict; });
        await expect(inTx(async () => "must not replay", { maxWaitMs: 100, timeoutMs: 100 }))
            .rejects.toMatchObject({ name: "TransactionConflictExhaustedError", cause: conflict });
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(delayMock).not.toHaveBeenCalled();
    });

    it.each([undefined, 10_000])("settles native PostgreSQL transaction expiry without replay (deadline: %s)", async deadlineAtMs => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        vi.spyOn(Date, "now").mockReturnValue(1_000);
        let attempts = 0;
        const published: number[] = [];
        const expired = new PrismaClientKnownRequestError("A query cannot be executed on an expired transaction.", {
            code: "P2028", clientVersion: "6.19.2",
        });
        transaction.mockImplementation(async fn => fn({
            ...transactionBoundary(),
            async $queryRawUnsafe() { throw expired; },
        }));
        await expect(inTx(async tx => {
            const attempt = ++attempts;
            afterTx(tx, () => published.push(attempt));
            await tx.$queryRawUnsafe("expired read");
            return "committed";
        }, { timeoutMs: 1_000, ...(deadlineAtMs === undefined ? {} : { deadlineAtMs }) }))
            .rejects.toMatchObject({ name: "TransactionDeadlineExceededError", cause: expired });
        expect(attempts).toBe(1);
        expect(published).toEqual([]);
        expect(delayMock).not.toHaveBeenCalled();
    });

    it.each(["postgres", "sqlite"])("does not begin preparation after an expired deadline on %s", async provider => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: provider });
        vi.spyOn(Date, "now").mockReturnValue(2_000);
        const prepare = vi.fn(async () => async () => {});
        await expect(inTx(async () => "unreachable", {
            deadlineAtMs: 2_000, prepare,
        })).rejects.toBeInstanceOf(inTxModule.TransactionDeadlineExceededError);
        expect(prepare).not.toHaveBeenCalled();
        expect(transaction).not.toHaveBeenCalled();
    });

    it("passes configured transaction timeout options without isolationLevel on SQLite", async () => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: "sqlite",
            HAPPIER_DB_TX_TIMEOUT_MS: "12000",
            HAPPIER_DB_TX_MAX_WAIT_MS: "7000",
        });

        const result = await inTx(async () => 456);

        expect(result).toBe(456);
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(transaction.mock.calls[0]!.length).toBe(2);
        expect(transaction.mock.calls[0]![1]).toEqual(
            expect.objectContaining({
                maxWait: 7000,
                timeout: 12000,
            }),
        );
        expect(transaction.mock.calls[0]![1]).not.toEqual(
            expect.objectContaining({ isolationLevel: expect.anything() }),
        );
    });

    it("preserves explicit serializable isolation for cross-row invariants", async () => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_PROVIDER: undefined,
        });

        const result = await inTx(async () => 321, { isolationLevel: "Serializable" });

        expect(result).toBe(321);
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(transaction.mock.calls[0]![1]).toEqual(
            expect.objectContaining({ isolationLevel: "Serializable" }),
        );
    });

    it("caps transaction acquisition and execution inside an absolute request deadline", async () => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_PROVIDER: "postgres",
            HAPPIER_DB_TX_TIMEOUT_MS: "10000",
            HAPPIER_DB_TX_MAX_WAIT_MS: "5000",
        });
        vi.spyOn(Date, "now").mockReturnValue(1_000);

        await expect(inTx(async () => 123, { deadlineAtMs: 10_000 })).resolves.toBe(123);

        expect(transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
            maxWait: expect.any(Number),
            timeout: expect.any(Number),
        }));
        const options = transaction.mock.calls[0]![1] as { maxWait: number; timeout: number };
        expect(options.maxWait + options.timeout).toBeLessThanOrEqual(9_000);
    });

    it("retries P2034 and eventually succeeds", async () => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_PROVIDER: undefined,
        });
        transaction
            .mockRejectedValueOnce(Object.assign(new Error("retry me"), { code: "P2034" }))
            .mockImplementationOnce(async (fn: any, _opts?: any) => fn(transactionBoundary()));

        const result = await inTx(async () => 789);

        expect(result).toBe(789);
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(delayMock).toHaveBeenCalledTimes(1);
        expect(recordDatabaseTransactionRetry).toHaveBeenCalledWith("postgres");
    });

    it.each([
        new PrismaClientKnownRequestError(
            'Raw query failed. Code: `40001`. Message: `could not serialize access due to read/write dependencies among transactions`',
            { code: "P2010", clientVersion: "6.19.2", meta: pgDriverMeta("40001", "could not serialize access due to read/write dependencies among transactions") },
        ),
        ...["40001", "40P01"].map(code => new PrismaClientKnownRequestError(
            `Raw query failed. Code: \`${code}\`. Message: \`transaction conflict\``,
            { code: "P2010", clientVersion: "6.19.2", meta: pgDriverMeta(code, "transaction conflict") },
        )),
        // A conflict detected at COMMIT reaches the caller as the adapter's own error, unwrapped.
        new DriverAdapterError({ kind: "TransactionWriteConflict", originalCode: "40001",
            originalMessage: "could not serialize access due to read/write dependencies among transactions" }),
    ])("replays PostgreSQL conflicts without publishing rolled-back afterTx effects: %s", async (failure) => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        let attempts = 0;
        const published: number[] = [];

        await expect(inTx(async tx => {
            const attempt = ++attempts;
            afterTx(tx, () => published.push(attempt));
            if (attempt === 1) throw failure;
            return "committed";
        })).resolves.toBe("committed");

        expect(attempts).toBe(2);
        expect(published).toEqual([2]);
        expect(delayMock).toHaveBeenCalledTimes(1);
    });

    it("replays a PostgreSQL snapshot only until it has published data", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        const failure = new PrismaClientKnownRequestError("Raw query failed", {
            code: "P2010", clientVersion: "7.10.1", meta: pgDriverMeta("40001"),
        });
        let published: string | undefined;
        const canReplay = () => published === undefined;

        transaction.mockRejectedValueOnce(failure);
        await expect(inTxModule.inReadSnapshot(async () => "complete", { canReplay })).resolves.toBe("complete");

        transaction.mockImplementationOnce(async fn => {
            await fn(transactionBoundary());
            throw failure;
        });
        await expect(inTxModule.inReadSnapshot(async () => {
            published = "published summary";
            return "complete";
        }, { canReplay })).rejects.toMatchObject({
            name: "TransactionConflictExhaustedError",
            code: "database_transaction_conflict_exhausted",
            cause: failure,
        });
        expect(published).toBe("published summary");
    });

    it("replays a MySQL deadlock reported by a raw statement", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "mysql", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        let attempts = 0;
        const published: number[] = [];

        await expect(inTx(async tx => {
            const attempt = ++attempts;
            afterTx(tx, () => published.push(attempt));
            // The metadata exactly as @prisma/adapter-mariadb attaches it.
            if (attempt === 1) throw new PrismaClientKnownRequestError("Raw query failed. Code: `1213`.", { code: "P2010", clientVersion: "7.10.1",
                meta: { driverAdapterError: { cause: { kind: "TransactionWriteConflict", originalCode: "1213",
                    originalMessage: "Deadlock found when trying to get lock; try restarting transaction" } } } });
            return "committed";
        })).resolves.toBe("committed");

        expect(published).toEqual([2]);
    });

    it("preserves the retry budget and exposes one typed PostgreSQL conflict after exhaustion", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        const failure = new PrismaClientKnownRequestError("Raw query failed", {
            code: "P2010", clientVersion: "7.10.1", meta: pgDriverMeta("40001"),
        });
        let attempts = 0;
        const published = vi.fn();
        await expect(inTx(async tx => {
            attempts++;
            afterTx(tx, published);
            throw failure;
        })).rejects.toMatchObject({
            name: "TransactionConflictExhaustedError",
            code: "database_transaction_conflict_exhausted",
            cause: failure,
        });
        expect(attempts).toBe(2);
        expect(published).not.toHaveBeenCalled();
        expect(delayMock).toHaveBeenCalledTimes(1);
    });

    it.each([
        { reason: "session-account-audience-changed", exhausted: false },
        { reason: "session-account-audience-changed", exhausted: true },
        { reason: "public-profile-changed", exhausted: false },
        { reason: "public-profile-changed", exhausted: true },
    ] satisfies readonly { reason: import("./inTx").TransactionReplayReason; exhausted: boolean }[])(
        "replays $reason under the existing retry budget (exhausted: $exhausted)", async ({ reason, exhausted }) => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        let attempts = 0;
        const published: number[] = [];
        const operation = inTx(async tx => {
            const attempt = ++attempts;
            afterTx(tx, () => published.push(attempt));
            if (exhausted || attempt === 1) throw new inTxModule.TransactionReplayRequiredError(reason);
            return "committed";
        });

        if (exhausted) {
            await expect(operation).rejects.toMatchObject({
                name: "TransactionConflictExhaustedError", code: "database_transaction_conflict_exhausted",
            });
            expect(published).toEqual([]);
        } else {
            await expect(operation).resolves.toBe("committed");
            expect(published).toEqual([2]);
        }
        expect(attempts).toBe(2);
        expect(delayMock).toHaveBeenCalledTimes(1);
    });

    it.each([
        { meta: { ...pgDriverMeta("40001", "ERROR: could not serialize access due to read/write dependencies among transactions\nDETAIL: private query contents"), modelName: "Session" },
            failedStatementRelation: "Session", driverMessage: "could not serialize access due to read/write dependencies among transactions" },
        { meta: pgDriverMeta("40001", "ERROR: could not serialize access due to concurrent update"),
            failedStatementRelation: undefined, driverMessage: "could not serialize access due to concurrent update" },
        { meta: pgDriverMeta("40001", "private query contents"), failedStatementRelation: undefined, driverMessage: undefined },
    ])("reports rollback transaction class and content-free last driver diagnostics (%j)", async ({ meta, failedStatementRelation, driverMessage }) => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        const failure = new PrismaClientKnownRequestError("private query contents", {
            code: "P2010", clientVersion: "6.19.2", meta,
        });
        let attempts = 0;
        await expect(inTx(async () => {
            if (++attempts === 1) throw new PrismaClientKnownRequestError("earlier deadlock", {
                code: "P2010", clientVersion: "6.19.2", meta: pgDriverMeta("40P01", "deadlock detected"),
            });
            throw failure;
        }, { transactionClass: "pending-input-admission" }))
            .rejects.toMatchObject({ code: "database_transaction_conflict_exhausted" });
        const diagnostic = logMock.mock.calls.find(([context]) => context.module === "storage-tx" && context.event === "transaction-rollback");
        expect(diagnostic).toBeDefined();
        expect(diagnostic![0]).toMatchObject({
            transactionClass: "pending-input-admission", provider: "postgres", sqlState: "40001", outcome: "conflict-exhausted", attempts: 2,
        });
        expect(diagnostic![0].failedStatementRelation).toBe(failedStatementRelation);
        expect(diagnostic![0].driverErrorCode).toBe("40001");
        expect(diagnostic![0].driverErrorMessage).toBe(driverMessage);
        expect(diagnostic![0].conflictingRelation).toBeUndefined();
        expect(JSON.stringify(diagnostic)).not.toContain("private query contents");
    });

    it.each([
        { kind: "acquisition-unavailable", message: "Unable to start a transaction in the given time. private query contents" },
        { kind: "expired-timeout", message: "Transaction already closed: A query cannot be executed on an expired transaction. private query contents" },
        { kind: "transaction-not-found", message: "Transaction not found. private query contents" },
    ])("distinguishes content-free P2028 subtype $kind at exhaustion", async ({ kind, message }) => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "0" });
        const failure = new prismaRuntime.PrismaClientKnownRequestError("private wrapper contents", {
            code: "P2028", clientVersion: "6.19.2", meta: { error: message },
        });
        if (kind === "acquisition-unavailable") transaction.mockRejectedValue(failure);
        await expect(inTx(async () => { throw failure; }, { transactionClass: "teams.restore" }))
            .rejects.toMatchObject({ cause: failure });
        const diagnostic = logMock.mock.calls.find(([context]) => context.module === "storage-tx" && context.prismaCode === "P2028");
        expect(diagnostic?.[0]).toMatchObject({
            transactionClass: "teams.restore", prismaTransactionErrorKind: kind, attempts: 1,
            outcome: kind === "acquisition-unavailable" ? "acquisition-unavailable" : kind === "expired-timeout" ? "deadline-exceeded" : "conflict-exhausted",
        });
        expect(JSON.stringify(logMock.mock.calls)).not.toContain("private");
    });

    it.each([
        { provider: "postgres", code: "42601" },
        { provider: "mysql", code: "40001" },
        { provider: "sqlite", code: "40P01" },
    ])("does not retry unrelated raw-query failures on $provider ($code)", async ({ provider, code }) => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: provider });
        const failure = new PrismaClientKnownRequestError("Raw query failed", {
            code: "P2010", clientVersion: "7.10.1", meta: pgDriverMeta(code),
        });
        const published = vi.fn();
        await expect(inTx(async tx => {
            afterTx(tx, published);
            throw failure;
        })).rejects.toBe(failure);
        expect(published).not.toHaveBeenCalled();
        expect(delayMock).not.toHaveBeenCalled();
    });

    it.each([
        "A query cannot be executed on an expired transaction.",
        "A batch query cannot be executed on an expired transaction.",
        "A commit cannot be executed on an expired transaction.",
    ])("settles a transaction that Prisma expired whichever operation found it (%s)", async operation => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        const expired = new PrismaClientKnownRequestError("Expired", {
            code: "P2028", clientVersion: "6.19.2",
            meta: { error: `Transaction already closed: ${operation} The timeout for this transaction was 15000 ms, however 31000 ms passed since the start of the transaction.` },
        });
        let attempts = 0;
        const published: number[] = [];
        await expect(inTx(async tx => {
            const attempt = ++attempts;
            afterTx(tx, () => published.push(attempt));
            if (attempt === 1) throw expired;
            return "committed";
        })).rejects.toMatchObject({ name: "TransactionDeadlineExceededError", code: "database_transaction_timeout",
            transactionOutcome: "rolled_back", cause: expired });
        expect(attempts).toBe(1);
        expect(published).toEqual([]);
        expect(delayMock).not.toHaveBeenCalled();
    });

    it.each([
        { sqlState: "57014", message: undefined, timeout: false },
        { sqlState: "57014", message: "canceling statement due to user request", timeout: false },
        { sqlState: "57014", message: "canceling statement due to statement timeout", timeout: true },
        { sqlState: "55P03", message: undefined, timeout: false },
        { sqlState: "55P03", message: "could not obtain lock on row in relation private_relation", timeout: false },
        { sqlState: "55P03", message: "canceling statement due to lock timeout", timeout: true },
    ])("settles PostgreSQL $sqlState ($message) without generic in-place replay", async ({ sqlState, message, timeout }) => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        const cancelled = new PrismaClientKnownRequestError("Raw query failed", {
            code: "P2010", clientVersion: "6.19.2", meta: pgDriverMeta(sqlState, message),
        });
        let attempts = 0;
        const published: number[] = [];
        await expect(inTx(async tx => {
            const attempt = ++attempts;
            afterTx(tx, () => published.push(attempt));
            if (attempt === 1) throw cancelled;
            return "committed";
        })).rejects.toMatchObject({
            name: timeout ? "TransactionDeadlineExceededError" : "TransactionConflictExhaustedError",
            code: timeout ? "database_transaction_timeout" : "database_transaction_conflict_exhausted",
            cause: cancelled,
        });
        expect(attempts).toBe(1);
        expect(published).toEqual([]);
        expect(delayMock).not.toHaveBeenCalled();
        expect(logMock).toHaveBeenCalledWith(expect.objectContaining({ event: "transaction-rollback", sqlState }),
            timeout ? "Database transaction deadline expired" : "Database transaction rollback recovery exhausted");
    });

    it("retries repeated postgres P2034 conflicts until a later attempt succeeds", async () => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_PROVIDER: undefined,
            HAPPIER_DB_TX_RETRY_JITTER_FACTOR: "0",
        });
        transaction
            .mockRejectedValueOnce(Object.assign(new Error("retry me 1"), { code: "P2034" }))
            .mockRejectedValueOnce(Object.assign(new Error("retry me 2"), { code: "P2034" }))
            .mockRejectedValueOnce(Object.assign(new Error("retry me 3"), { code: "P2034" }))
            .mockRejectedValueOnce(Object.assign(new Error("retry me 4"), { code: "P2034" }))
            .mockRejectedValueOnce(Object.assign(new Error("retry me 5"), { code: "P2034" }))
            .mockRejectedValueOnce(Object.assign(new Error("retry me 6"), { code: "P2034" }))
            .mockRejectedValueOnce(Object.assign(new Error("retry me 7"), { code: "P2034" }))
            .mockRejectedValueOnce(Object.assign(new Error("retry me 8"), { code: "P2034" }))
            .mockImplementationOnce(async (fn: any, _opts?: any) => fn(transactionBoundary()));

        const result = await inTx(async () => 1337);

        expect(result).toBe(1337);
        expect(transaction).toHaveBeenCalledTimes(9);
        expect(delayMock).toHaveBeenCalledTimes(8);
        expect(delayMock.mock.calls).toEqual([[200], [400], [800], [1600], [3200], [5000], [5000], [5000]]);
    });

    it.each(["postgres", "mysql", "sqlite"].flatMap(provider => ["P2028", "P2024"].map(code => ({ provider, code }))))("preserves the $provider acquisition policy for $code before callback entry", async ({ provider, code }) => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_PROVIDER: provider,
        });
        const acquisitionError = Object.assign(
            new Error("Transaction API error: Unable to start a transaction in the given time."),
            { code, meta: { error: "Unable to start a transaction in the given time." } },
        );
        transaction
            .mockRejectedValueOnce(acquisitionError)
            .mockImplementationOnce(async (fn: any, _opts?: any) => fn(transactionBoundary()));
        const transactionBody = vi.fn(async () => 790);

        if (provider === "postgres") {
            await expect(inTx(transactionBody)).rejects.toMatchObject({ name: "TransactionAcquisitionUnavailableError", cause: acquisitionError });
            expect(transaction).toHaveBeenCalledTimes(1);
            expect(transactionBody).not.toHaveBeenCalled();
            expect(delayMock).not.toHaveBeenCalled();
        } else {
            await expect(inTx(transactionBody)).resolves.toBe(790);
            expect(transaction).toHaveBeenCalledTimes(2);
            expect(transactionBody).toHaveBeenCalledTimes(1);
            expect(delayMock).toHaveBeenCalledTimes(1);
        }
    });

    it.each(["P2028", "P2024"])("reports exhausted transaction acquisition %s as typed unavailability with the original cause", async (code) => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_PROVIDER: "postgres",
            HAPPIER_DB_TX_MAX_RETRIES: "0",
        });
        const acquisitionError = Object.assign(
            new Error("Transaction API error: Unable to start a transaction in the given time."),
            { code, meta: { error: "Unable to start a transaction in the given time." } },
        );
        transaction.mockRejectedValue(acquisitionError);
        const transactionBody = vi.fn(async () => 791);

        const rejection = await inTxModule.inTx(transactionBody).catch((error: unknown) => error);

        expect(rejection).toBeInstanceOf(inTxModule.TransactionAcquisitionUnavailableError);
        expect(rejection).toMatchObject({ code: "P2028", cause: acquisitionError });
        expect(transactionBody).not.toHaveBeenCalled();
    });

    it.each([
        { code: "P2028", callerDeadline: false },
        { code: "P2024", callerDeadline: false },
        { code: "P2028", callerDeadline: true },
    ])("logs one PostgreSQL pool snapshot when $code maps a failed start (caller deadline: $callerDeadline)", async ({ code, callerDeadline }) => {
        applyEnvValues({ HAPPY_DB_PROVIDER: undefined, HAPPIER_DB_PROVIDER: "postgres", HAPPIER_WEB_LATENCY_TRACE: undefined });
        // Stand in for the pg driver boundary. The mapping and request context are real.
        registerDatabasePoolStatsReader(() => ({ open: 8, idle: 0, waiting: 5, max: 8, poolTimeoutSeconds: 2.5 }));
        const requestId = "req-142h";
        const privateDetail = "private-statement-argument";
        const acquisitionError = Object.assign(new Error("Unable to start a transaction in the given time."), {
            code, meta: { error: `Unable to start a transaction in the given time. ${privateDetail}` },
        });
        transaction.mockRejectedValue(acquisitionError);
        const transactionBody = vi.fn(async () => 791);
        try {
            await expect(withWebLatencyTrace(requestId, () => inTx(transactionBody, {
                ...(callerDeadline ? { deadlineAtMs: Date.now() + 10_000 } : {}),
            }))).rejects.toBeInstanceOf(callerDeadline
                ? inTxModule.TransactionDeadlineExceededError : inTxModule.TransactionAcquisitionUnavailableError);
            expect(transactionBody).not.toHaveBeenCalled();
            expect(logMock.mock.calls).toEqual([[expect.objectContaining({
                module: "storage-tx", level: "warn", event: "transaction-acquisition", phase: "transaction-start",
                requestId, prismaCode: code,
                pool: { totalCount: 8, idleCount: 0, waitingCount: 5, max: 8, pool_timeout: 2.5 },
            }), "Database transaction acquisition is unavailable"]]);
            expect(JSON.stringify(logMock.mock.calls)).not.toContain(privateDetail);
        } finally {
            registerDatabasePoolStatsReader(null);
        }
    });

    it.each(["P2028", "P2024"])("does not classify %s thrown after the callback starts as transaction acquisition", async (code) => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_PROVIDER: "postgres",
        });
        const operationError = Object.assign(
            new Error("Transaction API error: Unable to start a transaction in the given time."),
            { code, meta: { error: "Unable to start a transaction in the given time." } },
        );
        const transactionBody = vi.fn(async () => {
            throw operationError;
        });

        await expect(inTx(transactionBody)).rejects.toBe(operationError);

        expect(transaction).toHaveBeenCalledTimes(1);
        expect(transactionBody).toHaveBeenCalledTimes(1);
        expect(delayMock).not.toHaveBeenCalled();
    });

    it.each(["postgres", "mysql", "sqlite"])("reports an explicitly expired Prisma transaction as timeout after recovery on %s", async (provider) => {
        applyEnvValues({ HAPPY_DB_PROVIDER: undefined, HAPPIER_DB_PROVIDER: provider, HAPPIER_DB_TX_MAX_RETRIES: "0" });
        const failure = new PrismaClientKnownRequestError("Expired query", {
            code: "P2028", clientVersion: "6.19.2",
            meta: { error: "Transaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 15000 ms, however 15048 ms passed since the start of the transaction." },
        });
        const body = vi.fn(async () => { throw failure; });
        const result = await inTx(body).catch((error: unknown) => error);
        expect(result).toBeInstanceOf(inTxModule.TransactionDeadlineExceededError);
        expect(result).toMatchObject({ code: "database_transaction_timeout", cause: failure });
        expect(body).toHaveBeenCalledTimes(1);
        expect(delayMock).not.toHaveBeenCalled();
    });

    it.each(["Transaction already closed", "A query cannot be executed on a committed transaction."])("does not infer rollback from an unclassified P2028 (%s)", async (message) => {
        applyEnvValues({ HAPPY_DB_PROVIDER: undefined, HAPPIER_DB_PROVIDER: "postgres" });
        const failure = Object.assign(new Error(message), { code: "P2028" });
        await expect(inTx(async () => { throw failure; })).rejects.toBe(failure);
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(delayMock).not.toHaveBeenCalled();
    });

    it.each([false, true])("settles missing native transactions according to callback completion (completed: %s)", async completed => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        const failure = new prismaRuntime.PrismaClientKnownRequestError("Transaction API error", {
            code: "P2028", clientVersion: "6.19.2",
            meta: { error: "Transaction not found. Transaction ID is invalid, refers to an old closed transaction Prisma doesn't have information about anymore, or was obtained before disconnecting." },
        });
        const published: number[] = [];
        let attempts = 0;
        transaction.mockImplementation(async fn => {
            attempts += 1;
            if (completed) {
                await fn({ ...transactionBoundary(), $queryRawUnsafe: async () => [] });
                throw failure;
            }
            return fn({ ...transactionBoundary(),
                $queryRawUnsafe: async () => { if (attempts === 1) throw failure; return []; },
            });
        });
        const result = inTx(async tx => {
            afterTx(tx, () => { published.push(attempts); });
            await tx.$queryRawUnsafe("callback read");
            return "committed";
        });
        if (completed) {
            await expect(result).rejects.toBe(failure);
            expect(attempts).toBe(1);
            expect(published).toEqual([]);
        } else {
            await expect(result).rejects.toMatchObject({ name: "TransactionConflictExhaustedError", cause: failure });
            expect(attempts).toBe(1);
            expect(published).toEqual([]);
        }
    });

    it("does not replay an unstructured PostgreSQL message that cannot prove a concurrency abort", async () => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: undefined,
            HAPPIER_DB_PROVIDER: undefined,
        });
        const failure = new Error("could not serialize access due to read/write dependencies among transactions");
        transaction
            .mockRejectedValueOnce(failure)
            .mockImplementationOnce(async (fn: any, _opts?: any) => fn(transactionBoundary()));

        await expect(inTx(async () => 4242)).rejects.toBe(failure);
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(delayMock).not.toHaveBeenCalled();
        expect(recordDatabaseTransactionRetry).not.toHaveBeenCalled();
    });

    it("retries sqlite P1008 socket timeout and eventually succeeds", async () => {
        restoreEnv(envSnapshot);
        applyEnvValues({ HAPPY_DB_PROVIDER: "sqlite" });
        transaction
            .mockRejectedValueOnce(Object.assign(new Error("Socket timeout"), { code: "P1008" }))
            .mockImplementationOnce(async (fn: any) => fn(transactionBoundary()));

        const result = await inTx(async () => 9001);

        expect(result).toBe(9001);
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(delayMock).toHaveBeenCalledTimes(1);
    });

    it("retries sqlite P2024 connection pool timeouts and preserves retry metrics", async () => {
        restoreEnv(envSnapshot);
        applyEnvValues({ HAPPY_DB_PROVIDER: "sqlite" });
        transaction
            .mockRejectedValueOnce(Object.assign(new Error("Timed out fetching a new connection"), { code: "P2024" }))
            .mockImplementationOnce(async (fn: any) => fn(transactionBoundary()));

        const result = await inTx(async () => 9002);

        expect(result).toBe(9002);
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(delayMock).toHaveBeenCalledTimes(1);
        expect(recordDatabaseTransactionRetry).toHaveBeenCalledWith("sqlite");
    });

    it.each([
        { code: "P2034", message: "Transaction rolled back after a write conflict" },
        { code: "P2028", message: "Unable to start a transaction in the given time." },
        { code: "P2024", message: "Timed out fetching a new connection from the connection pool." },
        { code: "P2028", message: "A query cannot be executed on an expired transaction." },
    ])("does not claim definite no-effect after an earlier ambiguous SQLite attempt ($code)", async ({ code, message }) => {
        restoreEnv(envSnapshot);
        applyEnvValues({ HAPPY_DB_PROVIDER: undefined, HAPPIER_DB_PROVIDER: "sqlite", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        const uncertainCompletion = Object.assign(new Error("SQLite completion socket timeout"), { code: "P1008" });
        // The first callback actually ran; its driver then loses the completion
        // result. A later rollback/acquisition failure cannot erase that fact.
        transaction
            .mockImplementationOnce(async fn => { await fn(transactionBoundary()); throw uncertainCompletion; })
            .mockRejectedValueOnce(Object.assign(new Error(message), { code }));

        await expect(inTx(async () => "request-effect")).rejects.toBe(uncertainCompletion);
        expect(transaction).toHaveBeenCalledTimes(2);
        expect(delayMock).toHaveBeenCalledTimes(1);
    });

    it("does not start a sqlite retry that would exceed the configured total retry budget", async () => {
        restoreEnv(envSnapshot);
        applyEnvValues({
            HAPPY_DB_PROVIDER: "sqlite",
            HAPPIER_DB_TX_TOTAL_RETRY_BUDGET_MS: "1",
            HAPPIER_DB_TX_RETRY_BASE_DELAY_MS: "100",
            HAPPIER_DB_TX_RETRY_JITTER_FACTOR: "0",
            HAPPIER_DB_TX_TIMEOUT_MS: "10000",
            HAPPIER_DB_TX_MAX_WAIT_MS: "5000",
        });
        const timeoutError = Object.assign(new Error("Socket timeout"), { code: "P1008" });
        transaction
            .mockRejectedValueOnce(timeoutError)
            .mockImplementationOnce(async (fn: any) => fn(transactionBoundary()));


        // A socket timeout is retryable by the existing SQLite owner but does
        // not establish rollback. Preserve its cause rather than claiming a
        // certain conflict refusal when the recovery budget is exhausted.
        await expect(inTx(async () => 9003)).rejects.toBe(timeoutError);
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(delayMock).not.toHaveBeenCalled();
        expect(recordDatabaseTransactionRetry).not.toHaveBeenCalled();
    });

    it.each([false, true])("retains the typed SQLite deadline and earlier ambiguous cause (callback entered: %s)", async (callbackEntered) => {
        applyEnvValues({ HAPPY_DB_PROVIDER: undefined, HAPPIER_DB_PROVIDER: "sqlite", HAPPIER_DB_TX_MAX_RETRIES: "1" });
        const uncertainCompletion = Object.assign(new Error("Socket timeout"), { code: "P1008" });
        const finalFailure = Object.assign(new Error(callbackEntered ? "Transaction is already closed" : "Unable to start a transaction"), { code: "P2028" });
        transaction.mockRejectedValueOnce(uncertainCompletion);
        if (callbackEntered) {
            transaction.mockImplementationOnce(async fn => { await fn(transactionBoundary()); throw finalFailure; });
        } else {
            transaction.mockRejectedValueOnce(finalFailure);
        }

        const result = inTx(async () => "request-effect", { deadlineAtMs: Date.now() + 60_000 });
        await expect(result).rejects.toMatchObject({
            name: "TransactionDeadlineExceededError", cause: uncertainCompletion,
        });
        await expect(result).rejects.not.toMatchObject({ transactionOutcome: 'rolled_back' });
    });

    it("preserves confirmed SQL rollback even when the caller supplied a longer deadline", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        const failure = new PrismaClientKnownRequestError("Raw query failed", {
            code: "P2010", clientVersion: "7.10.1", meta: pgDriverMeta("57014"),
        });
        await expect(inTx(async () => { throw failure; }, { deadlineAtMs: Date.now() + 60_000 }))
            .rejects.toMatchObject({ name: "TransactionConflictExhaustedError", cause: failure });
        expect(delayMock).not.toHaveBeenCalled();
    });

    it("falls back to SET TRANSACTION READ ONLY when the transport did not apply read-only in BEGIN", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        const rawStatements: string[] = [];
        transaction.mockImplementationOnce(async fn => fn({
            ...transactionBoundary(),
            async $executeRaw(query: TemplateStringsArray) {
                rawStatements.push(query.join("?").trim());
                return 0;
            },
        }));
        await expect(inTx(async () => "ok", { readOnly: true, isolationLevel: "RepeatableRead" })).resolves.toBe("ok");
        expect(rawStatements).toEqual(["SET TRANSACTION READ ONLY"]);
    });
});
