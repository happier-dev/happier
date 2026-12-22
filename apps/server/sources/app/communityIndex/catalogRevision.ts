import { randomUUID } from 'node:crypto';

import { makeHttpEntityTag } from '@/app/api/utils/httpEntityTag';
import type { Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';

const catalogRevisionKey = 'community-index.catalog-revision.v1';

export async function readCommunityIndexCatalogTagInTx(tx: Tx): Promise<string | null> {
    const revision = await tx.simpleCache.findUnique({ where: { key: catalogRevisionKey }, select: { value: true } });
    return revision ? makeHttpEntityTag(`${catalogRevisionKey}:${revision.value}`) : null;
}

/** Advance in the transaction that changes the discovery representation. A cold read only initializes a missing row. */
export async function writeCommunityIndexCatalogRevisionInTx(tx: Tx, change: 'initialize' | 'advance'): Promise<void> {
    const revision = randomUUID();
    const { sql, identifier, mysql } = storageSql();
    const table = identifier('SimpleCache');
    const key = identifier('key');
    const value = identifier('value');
    const updatedAt = identifier('updatedAt');
    const conflict = mysql
        ? change === 'initialize' ? sql.sql`ON DUPLICATE KEY UPDATE ${key} = ${key}`
            : sql.sql`ON DUPLICATE KEY UPDATE ${value} = ${revision}, ${updatedAt} = CURRENT_TIMESTAMP`
        : change === 'initialize' ? sql.sql`ON CONFLICT (${key}) DO NOTHING`
            : sql.sql`ON CONFLICT (${key}) DO UPDATE SET ${value} = EXCLUDED.${value}, ${updatedAt} = EXCLUDED.${updatedAt}`;
    await tx.$executeRaw(sql.sql`INSERT INTO ${table} (${key}, ${value}, ${updatedAt})
        VALUES (${catalogRevisionKey}, ${revision}, CURRENT_TIMESTAMP) ${conflict}`);
}
