import type { Tx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/prisma';
import { readTransactionState } from '@/storage/transactionState';

export type AccountScopedKvMutation = Readonly<{
    key: string;
    value: Uint8Array<ArrayBuffer> | null;
    expectedVersion: number;
}>;

export type AccountScopedKvRow = Readonly<{
    key: string;
    value: Uint8Array<ArrayBuffer> | null;
    version: number;
    createdAt: Date;
    updatedAt: Date;
}>;

export type AccountScopedKvMutationResult =
    | Readonly<{ status: 'updated'; rows: readonly AccountScopedKvRow[] }>
    | Readonly<{ status: 'conflict'; rows: readonly AccountScopedKvRow[] }>;

/** A concurrent write won after validation. The caller must let the transaction roll back. */
export class AccountScopedKvWriteConflictError extends Error {}

const ACCOUNT_SCOPED_KV_ROW_SELECT = {
    key: true,
    value: true,
    version: true,
    createdAt: true,
    updatedAt: true,
} as const;

/**
 * Canonical UserKVStore CAS primitive. Callers own domain validation and change publication.
 * Every requested row is checked before the first write, so the batch is all-or-nothing.
 * Read Committed also guards the write itself because a row may change after validation.
 */
export async function mutateAccountScopedKvRowsInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        mutations: readonly AccountScopedKvMutation[];
    }>,
): Promise<AccountScopedKvMutationResult> {
    const currentRows: AccountScopedKvRow[] = [];
    let hasConflict = false;

    for (const mutation of params.mutations) {
        const current = await tx.userKVStore.findUnique({
            where: { accountId_key: { accountId: params.accountId, key: mutation.key } },
            select: ACCOUNT_SCOPED_KV_ROW_SELECT,
        });
        if (current) currentRows.push(current);
        if ((current?.version ?? -1) !== mutation.expectedVersion) hasConflict = true;
    }

    if (hasConflict) return { status: 'conflict', rows: currentRows };

    const guardVersion = readTransactionState(tx)?.postgresReadCommitted === true;
    const updatedRows: AccountScopedKvRow[] = [];
    for (const mutation of params.mutations) {
        const creating = mutation.expectedVersion === -1;
        try {
            const row = creating
                ? await tx.userKVStore.create({
                    data: {
                        accountId: params.accountId,
                        key: mutation.key,
                        value: mutation.value,
                        version: 0,
                    },
                    select: ACCOUNT_SCOPED_KV_ROW_SELECT,
                })
                : await tx.userKVStore.update({
                    where: {
                        accountId_key: { accountId: params.accountId, key: mutation.key },
                        ...(guardVersion ? { version: mutation.expectedVersion } : {}),
                    },
                    data: {
                        value: mutation.value,
                        version: mutation.expectedVersion + 1,
                    },
                    select: ACCOUNT_SCOPED_KV_ROW_SELECT,
                });
            updatedRows.push(row);
        } catch (error) {
            if (guardVersion && isPrismaErrorCode(error, creating ? 'P2002' : 'P2025')) {
                throw new AccountScopedKvWriteConflictError('Account KV revision changed before the write', { cause: error });
            }
            throw error;
        }
    }

    return { status: 'updated', rows: updatedRows };
}
