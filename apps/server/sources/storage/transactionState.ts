import type { TransactionClient } from "@/storage/prisma";

const transactionState = Symbol();

type TransactionState = {
    afterCommit: Array<() => void>;
    postgresReadCommitted: boolean;
};

type ManagedTransaction = TransactionClient & { [transactionState]?: TransactionState };

export function attachTransactionState(tx: TransactionClient, state: TransactionState): void {
    (tx as ManagedTransaction)[transactionState] = state;
}

export function readTransactionState(tx: TransactionClient): TransactionState | undefined {
    return (tx as ManagedTransaction)[transactionState];
}
