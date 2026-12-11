import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';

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

/**
 * Batched multi-cutoff lookup for Account follow rules with distinct inception
 * timestamps: computes MAX(CASE WHEN createdAt < cutoff THEN seq END) across all
 * cutoffs in one portable GROUP BY scan per chunk instead of R scans.
 */
export async function readSessionMessageSeqBeforeCutoffsInTx(
    tx: Pick<Tx, 'sessionMessage'> & Partial<Pick<Tx, '$queryRaw'>>,
    sessionIds: readonly string[],
    cutoffsMs: readonly number[],
): Promise<ReadonlyMap<number, ReadonlyMap<string, number>>> {
    const result = new Map<number, Map<string, number>>();
    const uniqueSessionIds = [...new Set(sessionIds)];
    const uniqueCutoffs = [...new Set(cutoffsMs)].sort((a, b) => a - b);
    for (const cutoff of uniqueCutoffs) result.set(cutoff, new Map<string, number>());
    if (uniqueSessionIds.length === 0 || uniqueCutoffs.length === 0) return result;
    if (uniqueCutoffs.length === 1 || typeof tx.$queryRaw !== 'function') {
        for (const cutoff of uniqueCutoffs) {
            const perSession = await readSessionMessageSeqBeforeInTx(tx, uniqueSessionIds, new Date(cutoff));
            const target = result.get(cutoff)!;
            for (const [sid, seq] of perSession) target.set(sid, seq);
        }
        return result;
    }

    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const sqlite = provider === 'sqlite';
    const { sql, identifier, mysql } = storageSql();
    const table = identifier('SessionMessage');
    const sidCol = identifier('sessionId');
    const createdAtCol = identifier('createdAt');
    const seqCol = identifier('seq');
    const timestamp = (ms: number) => {
        const at = new Date(ms);
        return sqlite
            ? sql.sql`${ms}`
            : mysql
                ? sql.sql`${at}`
                : sql.sql`CAST(${at.toISOString()} AS TIMESTAMP)`;
    };

    // Reserve bind room for sessionIds while batching cutoffs safely under provider limits.
    for (const cutoffChunk of portableQueryChunks({ values: uniqueCutoffs, bindingsPerValue: 2, fixedBindings: 100 })) {
        const maxCutoff = cutoffChunk[cutoffChunk.length - 1]!;
        const aggregates = sql.join(
            cutoffChunk.map((cutoff, idx) =>
                sql.sql`MAX(CASE WHEN ${createdAtCol} < ${timestamp(cutoff)} THEN ${seqCol} END) AS ${identifier(`c_${idx}`)}`),
            ', ',
        );
        for (const sidChunk of portableQueryChunks({
            values: uniqueSessionIds,
            bindingsPerValue: 1,
            fixedBindings: cutoffChunk.length + 2,
        })) {
            const rows = await tx.$queryRaw<Array<Record<string, unknown>>>(sql.sql`
                SELECT ${sidCol} AS ${identifier('session_id')}, ${aggregates}
                FROM ${table}
                WHERE ${sidCol} IN (${sql.join(sidChunk.map((id) => sql.sql`${id}`))})
                  AND ${createdAtCol} < ${timestamp(maxCutoff)}
                GROUP BY ${sidCol}
            `);
            for (const row of rows) {
                const sid = row['session_id'];
                if (typeof sid !== 'string') continue;
                for (let idx = 0; idx < cutoffChunk.length; idx++) {
                    const raw = row[`c_${idx}`];
                    if (raw === null || raw === undefined) continue;
                    const seq = Number(raw);
                    if (Number.isFinite(seq) && seq > 0) {
                        result.get(cutoffChunk[idx]!)!.set(sid, seq);
                    }
                }
            }
        }
    }
    return result;
}
