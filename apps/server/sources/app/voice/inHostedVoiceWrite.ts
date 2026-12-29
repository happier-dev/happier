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
    { accountId, globalMintCap = false, leaseId, locksLease = false }: {
        accountId: string | null;
        globalMintCap?: boolean;
    } & ({ leaseId: string; locksLease?: never } | { leaseId?: never; locksLease?: boolean }),
): Promise<ResolvedTransactionResult<T>> {
    const postgres = getDbProviderFromEnv(process.env, "postgres") === "postgres";
    const transact = () => {
        if (postgres && leaseId !== undefined) {
            // Settlement reads the lease and its conversation after taking the same row lock as bridge reports.
            return inTx<T>(async tx => {
                await tx.$queryRaw`SELECT "id" FROM "VoiceSessionLease" WHERE "id" = ${leaseId} FOR NO KEY UPDATE`;
                return write(tx);
            }, { isolationLevel: "ReadCommitted" });
        }
        return inTx(write, { isolationLevel: postgres && locksLease ? "ReadCommitted" : "Serializable" });
    };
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

function readLeaseForWrite(tx: Tx, leaseId: string, heartbeat: boolean) {
    return tx.voiceSessionLease.findFirst({
        where: { id: leaseId, ...(heartbeat ? { conversation: null } : {}) },
        select: {
            providerId: true, providerConversationId: true, claimedAt: true, endedAt: true, expiresAt: true,
            lastHeartbeatAt: true, reservedSeconds: true, attestedDurationSeconds: true, providerUsage: true,
            accountId: true, purpose: true,
        },
    });
}

type LeaseWriteRow = NonNullable<Awaited<ReturnType<typeof readLeaseForWrite>>>;

/** Callbacks carry a lease ID. Resolve its immutable Account before opening the write transaction. */
export async function inHostedVoiceLeaseWrite(
    leaseId: string,
    callback: "heartbeat" | "close",
    write: (tx: Tx, lease: LeaseWriteRow) => Promise<boolean>,
): Promise<boolean> {
    // Close also accepts a recorded report to make duplicate delivery idempotent.
    const heartbeat = callback === "heartbeat";
    if (getDbProviderFromEnv(process.env, "postgres") !== "postgres") {
        return inHostedVoiceWrite(async tx => {
            const lease = await readLeaseForWrite(tx, leaseId, heartbeat);
            return lease ? write(tx, lease) : false;
        }, { accountId: null });
    }
    const lease = await db.voiceSessionLease.findUnique({ where: { id: leaseId }, select: { accountId: true } });
    if (!lease) return false;
    return inHostedVoiceWrite(async tx => {
        // The locking read supplies the usage snapshot for reports across replicas.
        const [locked] = await tx.$queryRaw<LeaseWriteRow[]>`
            SELECT lease."providerId", lease."providerConversationId", lease."claimedAt", lease."endedAt",
                lease."expiresAt", lease."lastHeartbeatAt", lease."reservedSeconds",
                lease."attestedDurationSeconds", lease."providerUsage", lease."accountId", lease."purpose"
            FROM "VoiceSessionLease" AS lease WHERE lease."id" = ${leaseId}
                AND (NOT ${heartbeat} OR NOT EXISTS (
                    SELECT 1 FROM "VoiceConversation" AS conversation WHERE conversation."leaseId" = lease."id"
                ))
            FOR NO KEY UPDATE OF lease
        `;
        return locked ? write(tx, locked) : false;
    }, { accountId: lease.accountId, locksLease: true });
}
