import type { AccessKey, Session, UsageEvent } from '@prisma/client';

import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { prismaRuntime, type DbProvider } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';

type SessionRow = Pick<Session, 'id' | 'externalIdentityTag'>;
type BindingRow = Pick<AccessKey, 'machineId' | 'sessionId'>;
type MysqlReplayRow = Omit<UsageEvent, 'metadata' | 'isCumulative'> & {
    metadata: string | null;
    isCumulative: 0 | 1;
};

/** Read the facts a native batch uses until its outer transaction commits. */
export function nativeUsageBatchReader(tx: Tx, provider: DbProvider, accountId: string) {
    // The local backends serialize writers before the first batch read.
    if (provider === 'sqlite' || provider === 'pglite') {
        return {
            readSessions: async (ids: readonly string[]): Promise<SessionRow[]> => {
                const uniqueIds = [...new Set(ids)];
                const rows: SessionRow[] = [];
                for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                    rows.push(...await tx.session.findMany({
                        where: { accountId, id: { in: [...chunk] } }, select: { id: true, externalIdentityTag: true },
                    }));
                }
                return rows;
            },
            readMachines: async (ids: readonly string[]): Promise<{ id: string }[]> => {
                const uniqueIds = [...new Set(ids)];
                const rows: { id: string }[] = [];
                for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                    rows.push(...await tx.machine.findMany({
                        where: { accountId, id: { in: [...chunk] } }, select: { id: true },
                    }));
                }
                return rows;
            },
            readBindings: async (pairs: readonly BindingRow[]): Promise<BindingRow[]> => {
                const rows: BindingRow[] = [];
                for (const chunk of portableQueryChunks({ values: pairs, bindingsPerValue: 2, fixedBindings: 1 })) {
                    rows.push(...await tx.accessKey.findMany({
                        where: { accountId, OR: [...chunk] }, select: { machineId: true, sessionId: true },
                    }));
                }
                return rows;
            },
            readReplays: async (keys: readonly string[]): Promise<UsageEvent[]> => {
                const uniqueKeys = [...new Set(keys)];
                const rows: UsageEvent[] = [];
                for (const chunk of portableQueryChunks({ values: uniqueKeys, bindingsPerValue: 1 })) {
                    rows.push(...await tx.usageEvent.findMany({
                        where: { idempotencyKey: { in: [...chunk] } },
                    }));
                }
                return rows;
            },
        };
    }

    const { identifier: column, mysql } = storageSql();
    const { join, raw, sql, UsageEventScalarFieldEnum } = prismaRuntime;
    const lock = raw(mysql ? 'LOCK IN SHARE MODE' : 'FOR KEY SHARE');
    const owned = sql`${column('accountId')} = ${accountId}`;
    const replayColumns = mysql ? join(Object.values(UsageEventScalarFieldEnum).map(field => {
        const name = column(field);
        // MySQL reports raw booleans as integers. Read JSON as text explicitly
        // so MySQL and MariaDB both round-trip the same Prisma values below.
        return field === UsageEventScalarFieldEnum.metadata ? sql`CAST(${name} AS CHAR) AS ${name}` : name;
    })) : raw('*');

    return {
        readSessions: (ids: readonly string[]) => tx.$queryRaw<SessionRow[]>(sql`
            SELECT ${column('id')}, ${column('externalIdentityTag')} FROM ${column('Session')}
            WHERE ${owned} AND ${column('id')} IN (${join([...ids])}) ${lock}`),
        readMachines: (ids: readonly string[]) => tx.$queryRaw<{ id: string }[]>(sql`
            SELECT ${column('id')} FROM ${column('Machine')}
            WHERE ${owned} AND ${column('id')} IN (${join([...ids])}) ${lock}`),
        readBindings: (pairs: readonly BindingRow[]) => tx.$queryRaw<BindingRow[]>(sql`
            SELECT ${column('machineId')}, ${column('sessionId')} FROM ${column('AccessKey')}
            WHERE ${owned} AND (${join(pairs.map(({ machineId, sessionId }) =>
                sql`(${column('machineId')} = ${machineId} AND ${column('sessionId')} = ${sessionId})`), ' OR ')}) ${lock}`),
        async readReplays(keys: readonly string[]): Promise<UsageEvent[]> {
            const query = sql`
                SELECT ${replayColumns} FROM ${column('UsageEvent')}
                WHERE ${column('idempotencyKey')} IN (${join([...keys])}) ${lock}`;
            if (!mysql) return tx.$queryRaw<UsageEvent[]>(query);
            const rows = await tx.$queryRaw<MysqlReplayRow[]>(query);
            return rows.map(row => ({
                ...row,
                isCumulative: Boolean(row.isCumulative),
                // The database JSON column guarantees well-formed JSON text.
                metadata: row.metadata === null ? null : JSON.parse(row.metadata),
            }));
        },
    };
}
