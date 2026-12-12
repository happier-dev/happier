import { inTx, type Tx } from "@/storage/inTx";
import { getActiveDbProvider } from "@/storage/prisma";

/** Hold the row that owns Session mutation ordering without altering its timestamps. */
export async function lockPostgresSessionForWriteInTx(tx: Tx, sessionId: string, expectedOwnerAccountId?: string): Promise<string | undefined> {
    const ownerFilter = expectedOwnerAccountId ?? null;
    const [session] = await tx.$queryRaw<{ accountId: string }[]>`
        SELECT "accountId" FROM "Session"
        WHERE "id" = ${sessionId} AND (${ownerFilter}::text IS NULL OR "accountId" = ${ownerFilter})
        FOR NO KEY UPDATE
    `;
    return session?.accountId;
}

/** Take the Session lock before its children. Hot send paths let Account cursor updates wait on the current row. */
export async function inSessionWriteTx<T>(
    sessionId: string,
    write: (tx: Tx) => Promise<T>,
    options: Readonly<{
        deadlineAtMs?: number;
        postgresIsolationLevel?: "ReadCommitted";
        sharedWriterAccountId?: string;
        expectedOwnerAccountId?: string;
        publisherMachine?: Readonly<{ accountId: string; machineId: string }>;
    }> = {},
): Promise<T> {
    if (getActiveDbProvider() !== "postgres") return await inTx(write, { deadlineAtMs: options.deadlineAtMs });
    return await inTx(async tx => {
        const ownerAccountId = await lockPostgresSessionForWriteInTx(tx, sessionId, options.expectedOwnerAccountId);
        const writerAccountId = options.sharedWriterAccountId;
        if (ownerAccountId && writerAccountId && writerAccountId !== ownerAccountId) {
            // Older servers can update the grant without locking Session. Guard the grant through the send.
            await tx.$queryRaw`
                SELECT "id" FROM "SessionShare"
                WHERE "sessionId" = ${sessionId} AND "sharedWithUserId" = ${writerAccountId}
                FOR SHARE
            `;
        }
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
    }, { deadlineAtMs: options.deadlineAtMs, postgresIsolationLevel: options.postgresIsolationLevel });
}
