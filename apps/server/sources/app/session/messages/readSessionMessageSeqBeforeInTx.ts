import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/** Use the highest original message sequence strictly before a rule's inception. */
export async function readSessionMessageSeqBeforeInTx(tx: Pick<Tx, 'sessionMessage'>, sessionIds: readonly string[], before: Date): Promise<ReadonlyMap<string, number>> {
    const seqBySessionId = new Map<string, number>();
    // The creation cutoff and Prisma's OFFSET bind share the portable budget.
    for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const cutoffs = await tx.sessionMessage.groupBy({ by: ['sessionId'],
            where: { sessionId: { in: [...ids] }, createdAt: { lt: before } }, _max: { seq: true } });
        for (const cutoff of cutoffs) seqBySessionId.set(cutoff.sessionId, cutoff._max.seq ?? 0);
    }
    return seqBySessionId;
}
