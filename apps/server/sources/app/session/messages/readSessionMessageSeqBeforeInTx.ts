import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/** Use the highest original message sequence strictly before a rule's inception. */
export async function readSessionMessageSeqBeforeInTx(
    tx: Pick<Tx, 'sessionMessage'>, sessionIds: readonly string[], before: Date, publicationCeilings?: ReadonlyMap<string, number>,
): Promise<ReadonlyMap<string, number>> {
    const seqBySessionId = new Map<string, number>();
    // The creation cutoff and Prisma's OFFSET bind share the portable budget.
    for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: publicationCeilings?.size ? 2 : 1, fixedBindings: 2 })) {
        const unrestricted = [];
        const published = [];
        for (const sessionId of ids) {
            const ceiling = publicationCeilings?.get(sessionId);
            if (ceiling === undefined) unrestricted.push(sessionId);
            else published.push({ sessionId, seq: { lte: ceiling } });
        }
        const sessionWhere = published.length ? { OR: [
            ...published,
            ...(unrestricted.length ? [{ sessionId: { in: unrestricted } }] : []),
        ] } : { sessionId: { in: unrestricted } };
        const cutoffs = await tx.sessionMessage.groupBy({ by: ['sessionId'],
            where: { ...sessionWhere, createdAt: { lt: before } }, _max: { seq: true } });
        for (const cutoff of cutoffs) seqBySessionId.set(cutoff.sessionId, cutoff._max.seq ?? 0);
    }
    return seqBySessionId;
}
