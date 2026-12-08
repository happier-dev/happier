import { getDbProviderFromEnv } from "@/storage/prisma";
import { inTx, type ResolvedTransactionResult, type Tx } from "@/storage/inTx";
import { AsyncLock } from "@/utils/runtime/lock";

const postgresVoiceWrites = new AsyncLock();

/** Queue local contenders before they take a snapshot or occupy a connection.
 * The transaction still provides isolation from writers in other processes.
 */
export function inHostedVoiceWrite<T>(
    write: (tx: Tx) => Promise<T>,
    { serializeLocally = true }: { serializeLocally?: boolean } = {},
): Promise<ResolvedTransactionResult<T>> {
    const transact = () => inTx(write, { isolationLevel: "Serializable" });
    return serializeLocally && getDbProviderFromEnv(process.env, "postgres") === "postgres"
        ? postgresVoiceWrites.inLock(transact)
        : transact();
}
