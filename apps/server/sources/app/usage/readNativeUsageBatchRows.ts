import type { AccessKey, Session, UsageEvent } from '@prisma/client';

import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { prismaRuntime, type DbProvider } from '@/storage/prisma';
import { sqlTextSetSubquery, storageSql } from '@/storage/storageSql';

type SessionRow = Pick<Session, 'id' | 'externalIdentityTag'>;
type BindingRow = Pick<AccessKey, 'machineId' | 'sessionId'>;
type MysqlReplayRow = Omit<UsageEvent, 'metadata' | 'isCumulative'> & {
    metadata: string | null;
    isCumulative: 0 | 1;
};

/** Of these conversations, the ones that a Happier Runner of this Home reported at that time, also after their Session was deleted. */
export async function readRunnerUsageThreads(tx: Tx, accountId: string, threads: ReadonlySet<string>,
    fromMs: number, toMs: number): Promise<ReadonlySet<string>> {
    if (threads.size === 0) return new Set();
    const { sql, identifier, dialect } = storageSql();
    const metadata = identifier('metadata');
    const accounting = (field: 'path' | 'nativeSessionKey') => dialect === 'postgres' ? sql.sql`${metadata} -> 'usageAccounting' ->> ${sql.raw(`'${field}'`)}`
        : dialect === 'mysql' ? sql.sql`JSON_UNQUOTE(JSON_EXTRACT(${metadata}, ${sql.raw(`'$.usageAccounting.${field}'`)}))`
            : sql.sql`json_extract(${metadata}, ${sql.raw(`'$.usageAccounting.${field}'`)})`;
    const thread = accounting('nativeSessionKey');
    // MySQL text collations can ignore trailing spaces, even with utf8mb4_bin.
    const match = dialect === 'mysql' ? sql.sql`CAST(${thread} AS BINARY)` : thread;
    const selection = dialect === 'mysql' ? sql.sql`MIN(${thread})` : sql.sql`DISTINCT ${thread}`;
    const group = dialect === 'mysql' ? sql.sql`GROUP BY ${match}` : sql.empty;
    const rows = await tx.$queryRaw<{ thread: string }[]>(sql.sql`
        SELECT ${selection} AS ${identifier('thread')} FROM ${identifier('UsageEvent')}
        WHERE ${identifier('accountId')} = ${accountId}
          AND ${identifier('observedAt')} >= ${new Date(fromMs)} AND ${identifier('observedAt')} <= ${new Date(toMs)}
          AND ${accounting('path')} = 'runtime'
          AND ${match} IN (${sqlTextSetSubquery(dialect, [...threads], 'binary')})
        ${group}`);
    return new Set(rows.map(row => row.thread));
}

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
            readSums: (source: string, quarterKeys: readonly string[]): Promise<UsageEvent[]> => tx.usageEvent.findMany({
                where: { accountId, sessionId: null, source, externalKey: { in: [...quarterKeys] } },
            }),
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

    const readRows = async (where: ReturnType<typeof sql>): Promise<UsageEvent[]> => {
        const query = sql`SELECT ${replayColumns} FROM ${column('UsageEvent')} WHERE ${where} ${lock}`;
        if (!mysql) return tx.$queryRaw<UsageEvent[]>(query);
        const rows = await tx.$queryRaw<MysqlReplayRow[]>(query);
        return rows.map(row => ({
            ...row,
            isCumulative: Boolean(row.isCumulative),
            // The database JSON column guarantees well-formed JSON text.
            metadata: row.metadata === null ? null : JSON.parse(row.metadata),
        }));
    };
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
        readReplays: (keys: readonly string[]) => readRows(sql`${column('idempotencyKey')} IN (${join([...keys])})`),
        readSums: (source: string, quarterKeys: readonly string[]) => readRows(sql`${owned} AND ${column('sessionId')} IS NULL
            AND ${column('source')} = ${source} AND ${column('externalKey')} IN (${join([...quarterKeys])})`),
    };
}
