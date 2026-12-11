import { afterEach, expect, it, vi } from "vitest";

import { installDbModuleMock, inTxPostgresControlStatementMock } from "@/app/api/testkit/dbMocks";
import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";

type BoundaryTx = typeof inTxPostgresControlStatementMock;
const transaction = vi.fn(async (write: (tx: BoundaryTx) => Promise<unknown>) =>
    write({ ...inTxPostgresControlStatementMock }));
installDbModuleMock({ db: { $transaction: transaction } });

const { inHostedVoiceWrite } = await import("./inHostedVoiceWrite");
const env = snapshotEnv();
afterEach(() => restoreEnv(env));

it("admits another Account's transaction while keeping the same Account's transaction queued", async () => {
    applyEnvValues({ HAPPIER_DB_PROVIDER: "postgres" });
    const accountA = { accountId: "account-a" };
    const accountB = { accountId: "account-b" };
    const firstStarted = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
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
