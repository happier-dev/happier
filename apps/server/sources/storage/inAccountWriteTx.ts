import { inTx, type Tx } from "@/storage/inTx";
import { getActiveDbProvider } from "@/storage/prisma";

/** Hold the row that owns the account cursor. Every writer that publishes an account change updates it. */
export async function lockPostgresAccountForWriteInTx(tx: Tx, accountId: string): Promise<void> {
    if (getActiveDbProvider() !== "postgres") return;
    await tx.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${accountId} FOR NO KEY UPDATE`;
}

/**
 * Take the Account lock before the first read, so a write that ends in an account change waits for
 * concurrent writers instead of being aborted by them. Under Serializable, a busy account can use up
 * every retry and drop the write.
 *
 * Reads that decide the write must target rows whose writers also update the Account row, or lock
 * those rows themselves.
 */
export async function inAccountWriteTx<T>(accountId: string, write: (tx: Tx) => Promise<T>): Promise<T> {
    return await inTx(async (tx) => {
        await lockPostgresAccountForWriteInTx(tx, accountId);
        return await write(tx);
    }, { postgresIsolationLevel: "ReadCommitted" });
}
