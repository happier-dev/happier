import { PostgresWriteReplayRequiredError, tryPostgresWriteLockInTx, type Tx } from "@/storage/inTx";
import { getActiveDbProvider } from "@/storage/prisma";

/** Older replicas write Pending before Session. Yield the Session lock if they already hold a target row. */
export async function lockPendingWriteTargetsInTx(
    tx: Tx,
    sessionId: string,
    targets?: Readonly<{ localIds: readonly string[] }> | Readonly<{ observed: { localId: string; updatedAt: Date } }>,
): Promise<void> {
    if (getActiveDbProvider() !== "postgres") return;
    const observedRow = targets && "observed" in targets ? targets.observed : undefined;
    const ids = targets && "localIds" in targets ? targets.localIds : observedRow ? [observedRow.localId] : undefined;
    if (ids?.length === 0) return;
    const [locked] = await tryPostgresWriteLockInTx(() => tx.$queryRaw<{ updatedAt: Date | null }[]>`
        SELECT MAX("updatedAt") AS "updatedAt" FROM (
            SELECT "updatedAt" FROM "SessionPendingMessage"
            WHERE "sessionId" = ${sessionId} AND (${ids === undefined} OR "localId" = ANY(${ids ?? []}::text[]))
            ORDER BY "localId" FOR NO KEY UPDATE NOWAIT
        ) AS locked_pending
    `);
    // The released message-role backfill can update this row without writing Session.
    if (observedRow && locked.updatedAt?.getTime() !== observedRow.updatedAt.getTime()) {
        throw new PostgresWriteReplayRequiredError("Pending row changed before the write lock was acquired");
    }
}
