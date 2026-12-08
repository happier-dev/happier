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

const { db } = await import("@/storage/db");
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

    it("resolves user-wrapped new Proxy(tx, ...) via WeakMap-miss fallback with zero outer Proxy on happy path", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        const boundaryTx = transactionBoundary();
        let receivedTx: unknown;
        let observedTx!: typeof boundaryTx;
        const ran: string[] = [];
        let deferredOutsideCheck!: Promise<void>;

        transaction.mockImplementationOnce(async (fn: any) => fn(boundaryTx));

        await inTx(async (tx) => {
            receivedTx = tx;
            // Happy path still hands the exact transaction client without an outer Proxy.
            expect(tx).toBe(boundaryTx);

            const observed = new Proxy(tx, {
                get(target, property) {
                    return Reflect.get(target, property, target);
                },
            });
            observedTx = observed as any;

            const receiverObserved = new Proxy(tx, {
                get(target, property, receiver) {
                    const value: unknown = Reflect.get(target, property, receiver);
                    return typeof value === "function" ? value.bind(target) : value;
                },
            });

            const directCtx = getTransactionContext(tx);
            expect(getTransactionContext(observed)).toBe(directCtx);
            expect(getTransactionContext(observed, { optional: true })).toBe(directCtx);
            expect(getTransactionContext(receiverObserved)).toBe(directCtx);

            afterTx(observed, () => ran.push("observed-committed"));
            afterTx(receiverObserved, () => ran.push("receiver-observed-committed"));

            // Unrelated proxies and root `db` must still fail closed inside inTx.
            const unrelatedProxy = new Proxy({}, {}) as any;
            expect(getTransactionContext(unrelatedProxy, { optional: true })).toBeUndefined();
            expect(() => getTransactionContext(unrelatedProxy)).toThrow(/inTx/);
            expect(() => afterTx(unrelatedProxy, () => {})).toThrow(/outside inTx/);

            expect(getTransactionContext(db as any, { optional: true })).toBeUndefined();
            expect(() => getTransactionContext(db as any)).toThrow(/inTx/);
            expect(() => afterTx(db as any, () => {})).toThrow(/outside inTx/);

            // Schedule a continuation that inherits the ALS frame but executes after commit.
            deferredOutsideCheck = new Promise<void>((resolve) => {
                setTimeout(() => {
                    expect(getTransactionContext(observed, { optional: true })).toBeUndefined();
                    expect(() => afterTx(observed, () => {})).toThrow(/outside inTx/);
                    resolve();
                }, 0);
            });
        }, { transactionClass: "proxy-fallback" });

        expect(receivedTx).toBe(boundaryTx);
        expect(ran).toEqual(["observed-committed", "receiver-observed-committed"]);
        expect(getTransactionContext(observedTx as any, { optional: true })).toBeUndefined();
        expect(() => afterTx(observedTx as any, () => {})).toThrow(/outside inTx/);
        await deferredOutsideCheck;
    });

    it("resolves outer observed Proxy accurately inside nested inTx even when Prisma proxies share a backing target", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        const sharedBackingTarget = { ...inTxPostgresControlStatementMock };
        const outerPrismaProxy = new Proxy(sharedBackingTarget, {});
        const innerPrismaProxy = new Proxy(sharedBackingTarget, {});
        let callIndex = 0;
        transaction.mockImplementation(async (fn: any) => fn(callIndex++ === 0 ? outerPrismaProxy : innerPrismaProxy));

        const fired: string[] = [];
        let outerCtx: object | undefined;
        let innerCtx: object | undefined;

        await inTx(async (outerTx) => {
            expect(outerTx).toBe(outerPrismaProxy);
            outerCtx = getTransactionContext(outerTx);
            const observedOuter = new Proxy(outerTx, {
                get(target, property) {
                    return Reflect.get(target, property, target);
                },
            });

            await inTx(async (innerTx) => {
                innerCtx = getTransactionContext(innerTx);
                expect(innerCtx).not.toBe(outerCtx);

                const observedInner = new Proxy(innerTx, {
                    get(target, property) {
                        return Reflect.get(target, property, target);
                    },
                });

                expect(getTransactionContext(observedOuter)).toBe(outerCtx);
                expect(getTransactionContext(observedInner)).toBe(innerCtx);

                afterTx(observedOuter, () => fired.push("outer-from-inner"));
                afterTx(observedInner, () => fired.push("inner"));

                const unrelatedProxy = new Proxy({}, {}) as any;
                expect(getTransactionContext(unrelatedProxy, { optional: true })).toBeUndefined();
            }, { transactionClass: "nested-inner" });

            // Inner transaction committed first; outer callback must not have fired yet.
            expect(fired).toEqual(["inner"]);
            expect(getTransactionContext(observedOuter)).toBe(outerCtx);
            afterTx(observedOuter, () => fired.push("outer-after-inner"));
        }, { transactionClass: "nested-outer" });

        expect(fired).toEqual(["inner", "outer-from-inner", "outer-after-inner"]);
    });

    it("handles non-extensible transaction mocks safely without throwing during Proxy probing", async () => {
        applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
        const frozenTx = Object.freeze({ ...inTxPostgresControlStatementMock });
        transaction.mockImplementationOnce(async (fn: any) => fn(frozenTx));

        await inTx(async (tx) => {
            // Direct lookup still works via WeakMap.
            expect(getTransactionContext(tx)).toBeDefined();
            // Probing a Proxy over a non-extensible target fails closed cleanly instead of throwing TypeError.
            const wrappedFrozen = new Proxy(tx, {});
            expect(getTransactionContext(wrappedFrozen, { optional: true })).toBeUndefined();
        });
    });
});
