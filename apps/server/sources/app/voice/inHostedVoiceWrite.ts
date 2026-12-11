import { getDbProviderFromEnv } from "@/storage/prisma";
import { db } from "@/storage/db";
import { inTx, type ResolvedTransactionResult, type Tx } from "@/storage/inTx";

type QueuedWrite = Readonly<{ capped: boolean; start: () => void }>;
type AccountWrites = {
    accountId: string;
    running: boolean;
    pending?: { ordered: Set<QueuedWrite>; uncapped: Set<QueuedWrite> };
};

const accountWrites = new Map<string, AccountWrites>();
const idleAccountsWaitingForCap = new Set<AccountWrites>();
let cappedMintRunning = false;

function dispatchAccountWrite(account: AccountWrites): void {
    if (account.running) return;
    const pending = account.pending;
    const first = pending?.ordered.values().next().value;
    if (!pending || !first) {
        accountWrites.delete(account.accountId);
        return;
    }

    // Keep a blocked mint in its original position. The uncapped index lets lease writes
    // continue while the cap is occupied without scanning the Account queue.
    const next = first.capped && cappedMintRunning ? pending.uncapped.values().next().value : first;
    if (!next) {
        idleAccountsWaitingForCap.add(account);
        return;
    }

    idleAccountsWaitingForCap.delete(account);
    pending.ordered.delete(next);
    pending.uncapped.delete(next);
    if (pending.ordered.size === 0) account.pending = undefined;
    next.start();
}

async function runAccountWrite<T>(account: AccountWrites, capped: boolean, write: () => Promise<T>): Promise<T> {
    account.running = true;
    if (capped) cappedMintRunning = true;
    try {
        return await write();
    } finally {
        account.running = false;
        if (capped) {
            cappedMintRunning = false;
            const nextCappedAccount = idleAccountsWaitingForCap.values().next().value;
            if (nextCappedAccount) dispatchAccountWrite(nextCappedAccount);
        }
        dispatchAccountWrite(account);
    }
}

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

    const existing = accountWrites.get(accountId);
    const account: AccountWrites = existing ?? { accountId, running: false };
    if (!existing) {
        accountWrites.set(accountId, account);
        if (!globalMintCap || !cappedMintRunning) return runAccountWrite(account, globalMintCap, transact);
    }

    return new Promise<ResolvedTransactionResult<T>>((resolve, reject) => {
        const pending = account.pending ??= { ordered: new Set(), uncapped: new Set() };
        const write: QueuedWrite = {
            capped: globalMintCap,
            start: () => { void runAccountWrite(account, globalMintCap, transact).then(resolve, reject); },
        };
        pending.ordered.add(write);
        if (!globalMintCap) pending.uncapped.add(write);
        dispatchAccountWrite(account);
    });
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
