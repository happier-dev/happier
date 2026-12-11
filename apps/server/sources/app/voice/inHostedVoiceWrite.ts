import { getDbProviderFromEnv } from "@/storage/prisma";
import { db } from "@/storage/db";
import { inTx, type ResolvedTransactionResult, type Tx } from "@/storage/inTx";
import { AsyncLock } from "@/utils/runtime/lock";

const accountWrites = new Map<string, { lock: AsyncLock; pending: number }>();
const cappedMints = new AsyncLock();

/** Queue local contenders before they take a snapshot or occupy a connection.
 * The transaction still provides isolation from writers in other processes.
 */
export async function inHostedVoiceWrite<T>(
    write: (tx: Tx) => Promise<T>,
    { accountId, globalMintCap = false, leaseId }: {
        accountId: string | null;
        globalMintCap?: boolean;
        leaseId?: string;
    },
): Promise<ResolvedTransactionResult<T>> {
    const postgres = getDbProviderFromEnv(process.env, "postgres") === "postgres";
    const transact = () => postgres && leaseId !== undefined
        ? inTx<T>(async tx => {
            // These writes read and mutate one lease. Lock it before the reads so
            // overlapping reports across replicas cannot overwrite newer usage.
            await tx.$queryRaw`SELECT "id" FROM "VoiceSessionLease" WHERE "id" = ${leaseId} FOR NO KEY UPDATE`;
            return write(tx);
        }, { isolationLevel: "ReadCommitted" })
        : inTx(write, { isolationLevel: "Serializable" });
    if (accountId === null || !postgres) return transact();

    let active = accountWrites.get(accountId);
    if (!active) {
        active = { lock: new AsyncLock(), pending: 0 };
        accountWrites.set(accountId, active);
    }
    const accountLock = active.lock;
    active.pending++;
    try {
        if (!globalMintCap) return await accountLock.inLock(transact);

        const mint = async () => ({ result: await transact() });
        while (true) {
            // Wait for either permit without holding the other. Start only when the second
            // permit is immediately available.
            const globalTurn = await cappedMints.inLock(() => accountLock.tryInLock(mint));
            if (globalTurn) return globalTurn.result;

            // Use this Account turn before it passes to later lease writes.
            const accountTurn = await accountLock.inLock(() => cappedMints.tryInLock(mint));
            if (accountTurn) return accountTurn.result;
        }
    } finally {
        if (--active.pending === 0) accountWrites.delete(accountId);
    }
}

/** Callbacks carry a lease ID. Resolve its immutable Account before opening the write transaction. */
export async function inHostedVoiceLeaseWrite(
    leaseId: string,
    write: (tx: Tx) => Promise<boolean>,
): Promise<boolean> {
    if (getDbProviderFromEnv(process.env, "postgres") !== "postgres") {
        return inHostedVoiceWrite(write, { accountId: null });
    }
    const lease = await db.voiceSessionLease.findUnique({ where: { id: leaseId }, select: { accountId: true } });
    if (!lease) return false;
    return inHostedVoiceWrite(write, { accountId: lease.accountId, leaseId });
}
