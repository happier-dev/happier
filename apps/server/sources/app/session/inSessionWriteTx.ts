import { inTx, type Tx } from "@/storage/inTx";
import { getActiveDbProvider } from "@/storage/prisma";

/** Hold the row that owns Session mutation ordering without altering its timestamps. */
export async function lockPostgresSessionForWriteInTx(tx: Tx, sessionId: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${sessionId} FOR NO KEY UPDATE`;
}

/** Guard reads of Session state while letting Account cursor updates wait on the current row. */
export async function inSessionWriteTx<T>(
    sessionId: string,
    write: (tx: Tx) => Promise<T>,
    options: Readonly<{ deadlineAtMs?: number }> = {},
): Promise<T> {
    if (getActiveDbProvider() !== "postgres") return await inTx(write, options);
    return await inTx(async tx => {
        await lockPostgresSessionForWriteInTx(tx, sessionId);
        return await write(tx);
    }, { ...options, postgresIsolationLevel: "ReadCommitted" });
}
