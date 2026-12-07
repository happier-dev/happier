import { afterEach, describe, expect, it, vi } from "vitest";
import { PrismaClientKnownRequestError } from "@prisma/client/runtime/client";

import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";
import { installDbModuleMock, inTxPostgresControlStatementMock } from "../app/api/testkit/dbMocks";

const transactionBoundary = () => ({ ...inTxPostgresControlStatementMock });
const transaction = vi.fn(async (fn: any, _opts?: any) => fn(transactionBoundary()));
const logMock = vi.fn();

installDbModuleMock({
    db: {
        $transaction: transaction,
    },
});

vi.mock("@/utils/logging/log", () => ({
    log: (...args: any[]) => logMock(...args),
    logger: { isLevelEnabled: () => false },
}));

const inTxModule = await import("./inTx");
const { inTx, inReadSnapshot, afterTx, getTransactionContext } = inTxModule;

describe("W18-B inTx hot-path V8 CPU cost contracts", () => {
    const envSnapshot = snapshotEnv();

    afterEach(() => {
        vi.restoreAllMocks();
        restoreEnv(envSnapshot);
        inTxModule.forgetPostgresOperatorStatementTimeoutForTests();
        transaction.mockReset();
        transaction.mockImplementation(async (fn: any, _opts?: any) => fn(transactionBoundary()));
        logMock.mockClear();
    });

    it("passes unique transaction clients directly without an outer Proxy wrapper while preserving WeakMap context isolation", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        const boundaryTx = transactionBoundary();
        let receivedTx: unknown;
        const ran: string[] = [];

        transaction.mockImplementationOnce(async (fn: any) => fn(boundaryTx));

        await inTx(async (tx) => {
            receivedTx = tx;
            expect(getTransactionContext(tx)).toBeDefined();
            afterTx(tx, () => ran.push("committed"));
        });

        // No outer Proxy wrapper on the happy path: callback receives the exact transaction client.
        expect(receivedTx).toBe(boundaryTx);
        expect(ran).toEqual(["committed"]);
        // Context is cleaned up once the transaction settles.
        expect(getTransactionContext(boundaryTx as any, { optional: true })).toBeUndefined();
        expect(() => afterTx(boundaryTx as any, () => {})).toThrow(/outside inTx/);
    });

    it("isolates concurrent transaction proxies sharing one backing target and concurrent identical mock clients", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });

        // Case 1: two distinct Proxy objects over the same backing target (Prisma's real shape).
        const sharedBackingTarget = { ...inTxPostgresControlStatementMock };
        const proxyA = new Proxy(sharedBackingTarget, {});
        const proxyB = new Proxy(sharedBackingTarget, {});
        let callIndex = 0;
        transaction.mockImplementation(async (fn: any) => fn(callIndex++ === 0 ? proxyA : proxyB));

        let releaseA!: () => void;
        let releaseB!: () => void;
        const holdA = new Promise<void>((resolve) => { releaseA = resolve; });
        const holdB = new Promise<void>((resolve) => { releaseB = resolve; });
        let enteredBoth = 0;
        let bothReady!: () => void;
        const ready = new Promise<void>((resolve) => { bothReady = resolve; });
        const fired: string[] = [];
        let ctxA: object | undefined;
        let ctxB: object | undefined;

        const txA = inTx(async (tx) => {
            ctxA = getTransactionContext(tx);
            afterTx(tx, () => fired.push("A"));
            if (++enteredBoth === 2) bothReady();
            await holdA;
        }, { transactionClass: "tx-a" });
        const txB = inTx(async (tx) => {
            ctxB = getTransactionContext(tx);
            afterTx(tx, () => fired.push("B"));
            if (++enteredBoth === 2) bothReady();
            await holdB;
        }, { transactionClass: "tx-b" });

        await ready;
        expect(ctxA).toBeDefined();
        expect(ctxB).toBeDefined();
        expect(ctxA).not.toBe(ctxB);
        releaseA();
        await txA;
        expect(fired).toEqual(["A"]);
        releaseB();
        await txB;
        expect(fired).toEqual(["A", "B"]);

        // Case 2: defensive fallback when a test mock reuses the exact same object concurrently.
        const identicalMock = transactionBoundary();
        transaction.mockImplementation(async (fn: any) => fn(identicalMock));
        let rel1!: () => void;
        let rel2!: () => void;
        const h1 = new Promise<void>((r) => { rel1 = r; });
        const h2 = new Promise<void>((r) => { rel2 = r; });
        let bothMock = 0;
        let mockReady!: () => void;
        const mReady = new Promise<void>((r) => { mockReady = r; });
        const mockFired: string[] = [];
        let mCtx1: object | undefined;
        let mCtx2: object | undefined;

        const m1 = inTx(async (tx) => {
            mCtx1 = getTransactionContext(tx);
            afterTx(tx, () => mockFired.push("m1"));
            if (++bothMock === 2) mockReady();
            await h1;
        });
        const m2 = inTx(async (tx) => {
            mCtx2 = getTransactionContext(tx);
            afterTx(tx, () => mockFired.push("m2"));
            if (++bothMock === 2) mockReady();
            await h2;
        });

        await mReady;
        expect(mCtx1).toBeDefined();
        expect(mCtx2).toBeDefined();
        expect(mCtx1).not.toBe(mCtx2);
        rel1();
        await m1;
        expect(mockFired).toEqual(["m1"]);
        rel2();
        await m2;
        expect(mockFired).toEqual(["m1", "m2"]);
    });

    it("does not read retry-only database transaction env vars on the happy path and preserves callSite on rollback", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });

        // Track retry-only env reads via a getter on process.env? process.env doesn't allow custom getters,
        // so assert through readDatabaseTransactionTimeoutsFromEnv vs readDatabaseTransactionConfigFromEnv directly
        // AND verify inTx rollback still logs callSite and honors live HAPPIER_DB_TX_MAX_RETRIES changes.
        const { readDatabaseTransactionTimeoutsFromEnv } = await import("@/config/databaseTransactions");
        const accessedKeys: string[] = [];
        const trackedEnv = new Proxy<Record<string, string | undefined>>({}, {
            get(target, prop) {
                if (typeof prop === "string") accessedKeys.push(prop);
                return target[prop as string];
            },
        });
        const timeouts = readDatabaseTransactionTimeoutsFromEnv(trackedEnv, "postgres");
        expect(timeouts).toEqual({ timeoutMs: 15_000, maxWaitMs: 10_000 });
        expect(accessedKeys).not.toContain("HAPPIER_DB_TX_MAX_RETRIES");
        expect(accessedKeys).not.toContain("HAPPIER_DB_TX_RETRY_BASE_DELAY_MS");
        expect(accessedKeys).not.toContain("HAPPIER_DB_TX_TOTAL_RETRY_BUDGET_MS");
        expect(accessedKeys.length).toBeLessThanOrEqual(4);

        // inReadSnapshot returns caller value directly without projecting transactionResult.
        const marker = inTxModule.transactionResult(() => "should-not-resolve");
        const snap = await inReadSnapshot(async () => marker);
        expect(snap).toBe(marker);

        // Rollback still records accurate callSite and honors live HAPPIER_DB_TX_MAX_RETRIES=0.
        process.env.HAPPIER_DB_TX_MAX_RETRIES = "0";
        await expect(inTx(async () => {
            throw new PrismaClientKnownRequestError("Transaction failed due to a write conflict or a deadlock.", {
                code: "P2034",
                clientVersion: "6.19.2",
            });
        })).rejects.toBeInstanceOf(inTxModule.TransactionConflictExhaustedError);

        expect(logMock).toHaveBeenCalledWith(
            expect.objectContaining({
                module: "storage-tx",
                event: "transaction-rollback",
                callSite: expect.stringMatching(/inTxHotPathCost\.spec\.ts:\d+:\d+/),
            }),
            expect.any(String),
        );
    });
});
