import { afterEach, expect, it, vi } from "vitest";

import { installDbModuleMock, inTxPostgresControlStatementMock } from "@/app/api/testkit/dbMocks";
import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";

type BoundaryTx = typeof inTxPostgresControlStatementMock;
const transaction = vi.fn(async (write: (tx: BoundaryTx) => Promise<unknown>) =>
    write({
        ...inTxPostgresControlStatementMock,
        async $queryRaw(query, ...values) {
            if (query.join("?").endsWith("FOR NO KEY UPDATE")) return [];
            return inTxPostgresControlStatementMock.$queryRaw(query, ...values);
        },
    }));
installDbModuleMock({ db: { $transaction: transaction } });

const { inHostedVoiceWrite } = await import("./inHostedVoiceWrite");
const env = snapshotEnv();
afterEach(() => restoreEnv(env));

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(settle => { resolve = settle; });
    return { promise, resolve };
}

it("admits another Account's transaction while keeping the same Account's transaction queued", async () => {
    applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
    const accountA = { accountId: "account-a" };
    const accountB = { accountId: "account-b" };
    const firstStarted = deferred();
    const releaseFirst = deferred();
    const first = inHostedVoiceWrite(async () => {
        firstStarted.resolve();
        await releaseFirst.promise;
        return "first";
    }, accountA);
    await firstStarted.promise;
    transaction.mockClear();
    const sameAccount = inHostedVoiceWrite(async () => "same", accountA);
    const otherAccount = inHostedVoiceWrite(async () => "other", accountB);
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(transaction, "writes admitted while the first Account is held").toHaveBeenCalledTimes(1);
        await expect(otherAccount).resolves.toBe("other");
        expect(transaction).toHaveBeenCalledTimes(1);
    } finally {
        releaseFirst.resolve();
        expect(await Promise.all([first, sameAccount, otherAccount])).toEqual(["first", "same", "other"]);
    }
    expect(transaction).toHaveBeenCalledTimes(2);
});

it("admits an Account's lease writes while its capped mint waits for another Account's mint", async () => {
    applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
    const accountA = { accountId: "account-a", globalMintCap: true };
    const accountB = { accountId: "account-b", globalMintCap: true };
    const firstStarted = deferred();
    const releaseFirst = deferred();
    const first = inHostedVoiceWrite(async () => {
        firstStarted.resolve();
        await releaseFirst.promise;
        return "first mint";
    }, accountA);
    await firstStarted.promise;
    transaction.mockClear();
    const second = inHostedVoiceWrite(async () => "second mint", accountB);
    const lease = { accountId: accountB.accountId, leaseId: "lease-b" };
    const heartbeat = inHostedVoiceWrite(async () => "heartbeat", lease);
    const settlement = inHostedVoiceWrite(async () => "settlement", lease);
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(transaction, "lease writes admitted while the global mint lock is held").toHaveBeenCalledTimes(2);
        await expect(Promise.all([heartbeat, settlement])).resolves.toEqual(["heartbeat", "settlement"]);
    } finally {
        releaseFirst.resolve();
        await Promise.all([first, second, heartbeat, settlement]);
    }
    await expect(second).resolves.toBe("second mint");
    expect(transaction).toHaveBeenCalledTimes(3);
});

it("admits another Account's capped mint while a lease write holds the first Account", async () => {
    applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
    const accountA = { accountId: "account-a", globalMintCap: true };
    const accountB = { accountId: "account-b", globalMintCap: true };
    const firstStarted = deferred();
    const releaseFirst = deferred();
    const lease = inHostedVoiceWrite(async () => {
        firstStarted.resolve();
        await releaseFirst.promise;
        return "settlement";
    }, { accountId: accountA.accountId, leaseId: "lease-a" });
    await firstStarted.promise;
    transaction.mockClear();
    const sameAccount = inHostedVoiceWrite(async () => "same mint", accountA);
    const otherAccount = inHostedVoiceWrite(async () => "other mint", accountB);
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(transaction, "capped mints admitted while the first Account is held").toHaveBeenCalledTimes(1);
        await expect(otherAccount).resolves.toBe("other mint");
        expect(transaction).toHaveBeenCalledTimes(1);
    } finally {
        releaseFirst.resolve();
        await Promise.all([lease, sameAccount, otherAccount]);
    }
    await expect(sameAccount).resolves.toBe("same mint");
    expect(transaction).toHaveBeenCalledTimes(2);
});

it("admits a waiting capped mint on its Account turn ahead of later lease writes", async () => {
    applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
    const accountId = "account-a";
    const firstStarted = deferred();
    const releaseFirst = deferred();
    const first = inHostedVoiceWrite(async () => {
        firstStarted.resolve();
        await releaseFirst.promise;
    }, { accountId, leaseId: "first-lease" });
    await firstStarted.promise;

    const order: string[] = [];
    const mint = inHostedVoiceWrite(async () => { order.push("mint"); }, { accountId, globalMintCap: true });
    await new Promise<void>(resolve => setImmediate(resolve));
    const queuedLeases = ["lease-1", "lease-2", "lease-3", "lease-4"].map(leaseId =>
        inHostedVoiceWrite(async () => { order.push(leaseId); }, { accountId, leaseId }));

    releaseFirst.resolve();
    await Promise.all([first, mint, ...queuedLeases]);
    expect(order).toEqual(["mint", "lease-1", "lease-2", "lease-3", "lease-4"]);
});

it("keeps a capped mint ahead of later Account writes when the global cap frees during a lease write", async () => {
    applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
    const globalStarted = deferred();
    const releaseGlobal = deferred();
    const globalMint = inHostedVoiceWrite(async () => {
        globalStarted.resolve();
        await releaseGlobal.promise;
    }, { accountId: "account-a", globalMintCap: true });
    await globalStarted.promise;

    const accountId = "account-b";
    const order: string[] = [];
    const mint = inHostedVoiceWrite(async () => { order.push("mint"); }, { accountId, globalMintCap: true });
    const leaseStarted = deferred();
    const releaseLease = deferred();
    const lease = inHostedVoiceWrite(async () => {
        leaseStarted.resolve();
        await releaseLease.promise;
    }, { accountId, leaseId: "lease-b" });
    await leaseStarted.promise;
    const laterWrites = ["heartbeat", "settlement"].map(leaseId =>
        inHostedVoiceWrite(async () => { order.push(leaseId); }, { accountId, leaseId }));

    releaseGlobal.resolve();
    await globalMint;
    await new Promise<void>(resolve => setImmediate(resolve));
    releaseLease.resolve();
    await Promise.all([lease, mint, ...laterWrites]);
    expect(order).toEqual(["mint", "heartbeat", "settlement"]);
});
