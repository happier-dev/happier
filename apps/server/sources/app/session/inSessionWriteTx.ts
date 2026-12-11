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
    options: Readonly<{
        deadlineAtMs?: number;
        publisherMachine?: Readonly<{ accountId: string; machineId: string }>;
    }> = {},
): Promise<T> {
    if (getActiveDbProvider() !== "postgres") return await inTx(write, { deadlineAtMs: options.deadlineAtMs });
    return await inTx(async tx => {
        await lockPostgresSessionForWriteInTx(tx, sessionId);
        const machine = options.publisherMachine;
        if (machine) {
            // Keep the machine authority read by the publisher checks current through commit.
            // Concurrent publications can share this lock; machine revocation and replacement update this row.
            await tx.$queryRaw`
                SELECT "id" FROM "Machine"
                WHERE "accountId" = ${machine.accountId} AND "id" = ${machine.machineId}
                FOR SHARE
            `;
        }
        return await write(tx);
    }, { deadlineAtMs: options.deadlineAtMs, postgresIsolationLevel: "ReadCommitted" });
}
