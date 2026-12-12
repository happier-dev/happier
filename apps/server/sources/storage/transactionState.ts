import type { TransactionClient } from "@/storage/prisma";

type TransactionState = {
    afterCommit: Array<() => void>;
    postgresReadCommitted: boolean;
};

// Native Prisma transaction proxies can share their backing target. Each proxy is its own transaction.
const transactionStates = new WeakMap<TransactionClient, TransactionState>();

export function attachTransactionState(tx: TransactionClient, state: TransactionState): void {
    transactionStates.set(tx, state);
}

export function readTransactionState(tx: TransactionClient): TransactionState | undefined {
    return transactionStates.get(tx);
}
