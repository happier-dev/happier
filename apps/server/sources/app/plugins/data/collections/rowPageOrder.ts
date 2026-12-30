import { mergeResourceGrantArmPages } from '@/app/teams/resourceGrantAccess';
import type { Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';

/** Merge the bounded candidates using the same physical ID order as the seek queries. */
export async function mergeCollectionRowPagesInTx<Row extends Readonly<{ id: string }>>(
    tx: Tx,
    pages: readonly (readonly Row[])[],
    direction: 'asc' | 'desc',
    take: number,
    readTime?: (row: Row) => number,
): Promise<Row[]> {
    const nonempty = pages.filter(page => page.length > 0);
    if (nonempty.length <= 1) return nonempty[0]?.slice(0, take) ?? [];

    const { dialect, sql } = storageSql();
    if (dialect !== 'postgres') {
        const sign = direction === 'asc' ? 1 : -1;
        return mergeResourceGrantArmPages(nonempty, (left, right) => {
            const time = readTime ? readTime(left) - readTime(right) : 0;
            const id = left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
            return sign * (time || id);
        }, take);
    }

    // The physical ID column uses the database's default collation. Sort only
    // the already-fetched keys, leaving each arm's indexed seek unchanged.
    const rowsById = new Map(nonempty.flat().map(row => [row.id, row]));
    const keys = JSON.stringify([...rowsById.values()].map(row => ({ id: row.id, timestamp: readTime?.(row) })));
    const order = sql.raw(direction === 'asc' ? 'ASC' : 'DESC');
    const ordered = await tx.$queryRaw<{ id: string }[]>(sql.sql`
        SELECT id FROM jsonb_to_recordset(${keys}::jsonb) AS collection_page_keys(id text, timestamp bigint)
        ORDER BY timestamp ${order}, id ${order}
        LIMIT ${take}
    `);
    return ordered.map(({ id }) => rowsById.get(id)!);
}
