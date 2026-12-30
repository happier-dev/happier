import { randomUUID } from 'node:crypto';
import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import {
    countedEventSubject, countedReportSubject, isCountedUsageSource, usageCountHead,
    type UsageCountEventIdentity, type UsageCountSubject,
} from './usageCountedSubject';

type UsageReportIdentity = { sessionId: string | null; key: string };
let wake: (() => void) | undefined;

export function onUsageCountWritten(listener: () => void): () => void {
    wake = listener;
    return () => { if (wake === listener) wake = undefined; };
}

export async function writeUsageCountHeads(tx: Tx, heads: readonly ReturnType<typeof usageCountHead>[], firstCount: boolean) {
    const { sql, identifier, mysql } = storageSql();
    const id = identifier('id');
    const written = identifier('written');
    const table = identifier('UsageCountedConversation');
    for (const chunk of portableQueryChunks({ values: [...heads].sort((a, b) => a.id.localeCompare(b.id)), bindingsPerValue: 5 })) {
        const values = chunk.map(head => sql.sql`(${head.id}, ${head.accountId}, ${head.subject}, ${randomUUID()}, 1, 0, ${firstCount})`);
        const conflict = mysql
            ? sql.sql`ON DUPLICATE KEY UPDATE ${written} = ${written} + ${firstCount ? 0 : 1}`
            : firstCount ? sql.sql`ON CONFLICT (${id}) DO NOTHING`
                : sql.sql`ON CONFLICT (${id}) DO UPDATE SET ${written} = ${table}.${written} + 1`;
        await tx.$executeRaw(sql.sql`INSERT INTO ${table}
            (${id}, ${identifier('accountId')}, ${identifier('subject')}, ${identifier('generation')}, ${written}, ${identifier('counted')}, ${identifier('firstCount')})
            VALUES ${sql.join(values)} ${conflict}`);
    }
}

type LinkedUsageIdentity = Omit<UsageCountEventIdentity, 'id'> & { sessionId: string; metadata: string };

export async function readCountedSessionEventIdentities(tx: Tx, accountId: string,
    ids: readonly string[]): Promise<UsageCountEventIdentity[]> {
    const { sql, identifier, dialect } = storageSql();
    const metadata = identifier('metadata');
    const jsonType = dialect === 'postgres' ? sql.sql`jsonb_typeof(${metadata})`
        : dialect === 'mysql' ? sql.sql`JSON_TYPE(${metadata})` : sql.sql`json_type(${metadata})`;
    const retainedString = dialect === 'postgres' ? 'string' : dialect === 'mysql' ? 'STRING' : 'text';
    const value = (...path: string[]) => dialect === 'postgres'
        ? sql.sql`${metadata} #> ${sql.raw("'{"+path.join(',')+"}'")}`
        : sql.sql`JSON_EXTRACT(${metadata}, ${sql.raw("'$."+path.join('.')+"'")})`;
    const hasNativeUsage = sql.sql`${value('usageAccounting', 'nativeSessionKey')} IS NOT NULL
        OR ${value('usageAccounting', 'nativeSessionId')} IS NOT NULL`;
    const identityMetadata = sql.raw(dialect === 'postgres' ? 'jsonb_build_object' : 'JSON_OBJECT');
    const projected = sql.sql`${identityMetadata}('legacyKey', ${value('legacyKey')},
        'accountingSubject', ${value('accountingSubject')},
        'usageAccounting', CASE WHEN ${hasNativeUsage} THEN ${value('usageAccounting')} END)`;
    const textType = sql.raw(dialect === 'mysql' ? 'CHAR' : 'TEXT');
    const ownership = (field: string) => dialect === 'mysql'
        ? sql.sql`${identifier(field)} COLLATE utf8mb4_bin AS ${identifier(field)}`
        : identifier(field);
    const metadataText = sql.sql`CAST(CASE WHEN ${jsonType} = ${retainedString} THEN ${metadata}
        ELSE ${projected} END AS ${textType})`;
    const comparableMetadata = dialect === 'mysql' ? sql.sql`${metadataText} COLLATE utf8mb4_bin` : metadataText;
    const rows = await tx.$queryRaw<LinkedUsageIdentity[]>(sql.sql`
        SELECT DISTINCT ${ownership('sessionId')}, ${ownership('agentId')}, ${ownership('machineId')},
            ${ownership('source')}, ${comparableMetadata} AS metadata
        FROM ${identifier('UsageEvent')}
        WHERE ${identifier('accountId')} = ${accountId} AND ${identifier('sessionId')} IN (${sql.join(ids)})`);
    // These rows have Session IDs, so the raw id can never be the subject's fallback.
    return rows.map(row => ({ ...row, id: row.sessionId, metadata: JSON.parse(row.metadata) as unknown }));
}

/** Note the stored identity before and after the raw mutation, inside its transaction. */
export async function noteUsageWritten(tx: Tx, accountId: string, rows: readonly UsageCountEventIdentity[],
    reports: readonly UsageReportIdentity[] = []): Promise<boolean> {
    const heads = new Map<string, ReturnType<typeof usageCountHead>>();
    const add = (subject: UsageCountSubject | undefined) => {
        if (!subject) return;
        const head = usageCountHead(accountId, subject);
        heads.set(head.id, head);
    };
    for (const row of rows) add(countedEventSubject(row));
    for (const report of reports) add(countedReportSubject(report));
    const sessions = new Set(rows.flatMap(row => row.sessionId && isCountedUsageSource(row.source) ? [row.sessionId] : []));
    for (const report of reports) if (report.sessionId !== null) sessions.add(report.sessionId);
    for (const ids of portableQueryChunks({ values: [...sessions], bindingsPerValue: 1, fixedBindings: 2 })) {
        const where = { accountId, sessionId: { in: [...ids] } };
        const released = await tx.usageReport.findMany({ where, select: { sessionId: true, key: true }, distinct: ['sessionId', 'key'] });
        const coupled = new Set(released.flatMap(report => report.sessionId === null ? [] : [report.sessionId]));
        for (const report of reports) if (report.sessionId && ids.includes(report.sessionId)) coupled.add(report.sessionId);
        for (const row of rows) if (row.source === 'legacy_usage_report' && row.sessionId && ids.includes(row.sessionId)) coupled.add(row.sessionId);
        for (const report of released) add(countedReportSubject(report));
        if (coupled.size > 0) {
            for (const peer of await readCountedSessionEventIdentities(tx, accountId, [...coupled])) {
                add(countedEventSubject(peer));
            }
        }
    }
    await writeUsageCountHeads(tx, [...heads.values()], false);
    if (heads.size > 0 && wake !== undefined) afterTx(tx, () => { wake?.(); });
    return heads.size > 0;
}
