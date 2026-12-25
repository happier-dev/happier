import type { Prisma } from '@prisma/client';
import { PendingRequestedActionV1StoredSchema, type PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { lockProviderAccountUsageCurrentRecord } from '@/app/api/routes/connect/providerAccountUsage/daySummaryPendingStorage';
import { readProviderAccountUsageHistoryWitnessRow } from '@/app/api/routes/connect/providerAccountUsage/recordStorage';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import type { TransactionClient } from '@/storage/prisma';

export const queuedPrimaryPendingWhere = {
    status: 'queued', deliveryState: null, targetExecutionRunId: null,
} satisfies Prisma.SessionPendingMessageWhereInput;

export function pendingResetStartActionWhere() {
    return jsonPathEquals(['kind'], 'reset_start');
}

/** Hold admission and detail pruning serialize on the same record. */
export async function admitPendingResetWitness(accountId: string,
    reset: Extract<PendingRequestedActionV1, { kind: 'reset_start' }>['reset'], tx: TransactionClient): Promise<boolean> {
    const key = { accountId, recordId: reset.recordId };
    await lockProviderAccountUsageCurrentRecord(key, tx);
    return await readProviderAccountUsageHistoryWitnessRow({ ...key, witness: reset.witness }, tx) !== null;
}

/** Another person's computer goes by the hold's time, so a hold without one would wait there forever. */
export function canPendingResetEndOnMachine(input: Readonly<{ accountId: string; custodianAccountId: string;
    reset: Extract<PendingRequestedActionV1, { kind: 'reset_start' }>['reset'] }>): boolean {
    return input.custodianAccountId === input.accountId || input.reset.resetAtMs !== undefined;
}

/** Unreleased bindings keep their exact readings while Pending owns the input. */
export async function readOwnedPendingResetWitnesses(
    key: Readonly<{ accountId: string; recordId: string }>,
    tx: Pick<TransactionClient, 'sessionPendingMessage'>,
): Promise<ReadonlyMap<string, number>> {
    const rows = await tx.sessionPendingMessage.findMany({
        where: { ...queuedPrimaryPendingWhere, session: { accountId: key.accountId },
            requestedAction: jsonPathEquals(['reset', 'recordId'], key.recordId) },
        select: { requestedAction: true },
    });
    const witnesses = new Map<string, number>();
    for (const row of rows) {
        const action = PendingRequestedActionV1StoredSchema.safeParse(row.requestedAction);
        if (action.success && action.data.kind === 'reset_start') {
            const { id, observedAtMs } = action.data.reset.witness;
            witnesses.set(id, observedAtMs);
        }
    }
    return witnesses;
}
