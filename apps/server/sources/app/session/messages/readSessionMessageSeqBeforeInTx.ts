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

/**
 * Batched per-session cutoff lookup when each distinct source session carries its
 * own earliest rule-inception timestamp. Each sessionId must appear at most once.
 */
export async function readSessionMessageSeqBeforeBySessionInTx(
    tx: Pick<Tx, 'sessionMessage'>,
    entries: readonly Readonly<{ sessionId: string; before: Date }>[],
    publicationCeilings?: ReadonlyMap<string, number>,
): Promise<ReadonlyMap<string, number>> {
    const seqBySessionId = new Map<string, number>();
    if (entries.length === 0) return seqBySessionId;
    const bindingsPerValue = publicationCeilings?.size ? 3 : 2;
    for (const chunk of portableQueryChunks({ values: entries, bindingsPerValue, fixedBindings: 1 })) {
        const predicates = chunk.map(({ sessionId, before }) => {
            const ceiling = publicationCeilings?.get(sessionId);
            return ceiling === undefined
                ? { sessionId, createdAt: { lt: before } }
                : { sessionId, createdAt: { lt: before }, seq: { lte: ceiling } };
        });
        const where = predicates.length === 1 ? predicates[0]! : { OR: predicates };
        const cutoffs = await tx.sessionMessage.groupBy({
            by: ['sessionId'],
            where,
            _max: { seq: true },
        });
        for (const cutoff of cutoffs) seqBySessionId.set(cutoff.sessionId, cutoff._max.seq ?? 0);
    }
    return seqBySessionId;
}
