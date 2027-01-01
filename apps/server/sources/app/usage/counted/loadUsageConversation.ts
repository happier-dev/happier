import { setImmediate } from 'node:timers/promises';
import type { Prisma } from '@prisma/client';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { legacyUsageReportCanonicalOrder, readLegacyUsageReportKey } from '../legacyUsageReportSchema';
import { usageEventSelect, usageReportSelect, type UsageQueryEvent } from '../query/loadUsageEventsForQuery';
import { legacyReportBridgeKey, resolveUsageLegacyReportRows, type UsageLegacyBridgeFact } from '../query/projectUsageAnalyticsPopulation';
import { createScopedUsageEventRowNormalizer, createScopedUsageEvidenceRowNormalizer } from '../query/scopedUsageEventRow';
import { inUsageAnalyticsSlices } from '../query/usageAnalyticsSlices';
import { countedEventSubject, type UsageCountSubject } from './usageCountedSubject';

type NativeSubject = Extract<UsageCountSubject, readonly ['native' | 'native-stream', ...unknown[]]>;

export function usageCountNativeIdsSql(accountId: string, subject: NativeSubject) {
    const { sql, identifier, dialect } = storageSql();
    const metadata = identifier('metadata');
    const postgres = dialect === 'postgres';
    const table = identifier('UsageEvent');
    const owner = sql.sql`${identifier('accountId')} = ${accountId}`;
    if (dialect === 'mysql') {
        const indexPrefix = (value: string) => Array.from(value).slice(0, 191).join('');
        const match = subject.length === 6
            ? sql.sql`${identifier('countedNativeKey')} = ${indexPrefix(subject[5])} AND ${identifier('countedNativeRoot')} = ${indexPrefix(subject[4])}`
            : subject[0] === 'native-stream'
                ? sql.sql`${identifier('countedProducerKey')} = ${subject[1]}`
                : sql.sql`${identifier('countedProducerId')} = ${indexPrefix(subject[3])}`;
        return sql.sql`SELECT id FROM ${table} WHERE ${owner} AND ${match}`;
    }
    const sqliteType = sql.sql`CASE WHEN json_valid(${metadata}) THEN json_type(${metadata}) END`;
    const object = postgres ? sql.sql`jsonb_typeof(${metadata}) = 'object'`
        : sql.sql`${sqliteType} = 'object'`;
    const string = postgres ? sql.sql`jsonb_typeof(${metadata}) = 'string'`
        : sql.sql`${sqliteType} = 'text'`;

    // Use the same expressions as the provider indexes for ordinary JSON objects.
    const objectMatch = () => {
        const value = (...path: string[]) => {
            if (postgres) return sql.sql`((${metadata}) #>> ${sql.raw("'{"+path.join(',')+"}'")})`;
            const key = sql.raw("'$."+path.join('.')+"'");
            return sql.sql`json_extract(${metadata}, ${key})`;
        };
        if (subject.length === 6) {
            const native = value('accountingSubject', 'nativeSessionKey');
            const root = value('accountingSubject', 'sourceRootKey');
            return sql.sql`${native} = ${subject[5]} AND ${root} = ${subject[4]}`;
        }
        const streamKey = value('usageAccounting', 'nativeSessionKey');
        const streamId = value('usageAccounting', 'nativeSessionId');
        const key = subject[0] === 'native-stream';
        if (postgres) {
            const indexed = sql.sql`COALESCE('key:' || ${streamKey}, 'id:' || regexp_replace(${streamId}, '[^a-zA-Z0-9]', '', 'g'))`;
            const producer = key ? 'key:' + subject[1] : 'id:' + subject[3].replace(/[^a-zA-Z0-9]/g, '');
            return sql.sql`(${streamKey} IS NOT NULL OR ${streamId} IS NOT NULL) AND ${indexed} = ${producer}`;
        }
        return key ? sql.sql`${streamKey} = ${subject[1]}` : sql.sql`${streamId} = ${subject[3]}`;
    };
    const nativeKey = subject.length === 6 ? subject[5] : subject[0] === 'native-stream' ? subject[1] : subject[3];
    const escapedKey = JSON.stringify(nativeKey).slice(1, -1);
    const stringMatch = postgres ? sql.sql`strpos(${metadata} #>> '{}', ${escapedKey}) > 0`
        : sql.sql`instr(json_extract(${metadata}, '$'), ${escapedKey}) > 0`;
    return sql.sql`
        SELECT id FROM ${table} WHERE ${owner} AND ${object} AND ${objectMatch()}
        UNION ALL
        SELECT id FROM ${table} WHERE ${owner} AND ${string} AND ${stringMatch}`;
}

async function loadUsageConversationEvents(tx: Tx, accountId: string, subject: UsageCountSubject, signal?: AbortSignal): Promise<UsageQueryEvent[]> {
    if (subject[0] === 'native-stream' || subject[0] === 'native') {
        const ids = (await tx.$queryRaw<{ id: string }[]>(usageCountNativeIdsSql(accountId, subject))).map(row => row.id);
        const rows: UsageQueryEvent[] = [];
        const { dialect } = storageSql();
        if (dialect === 'sqlite') {
            // Embedded reads decode bodies on this thread. Keep each page below the measured event-loop budget.
            const pageSize = 190;
            for (let offset = 0; offset < ids.length; offset += pageSize) {
                if (offset > 0) await setImmediate();
                signal?.throwIfAborted();
                // Keep the Account check as a residual filter so SQLite seeks the known IDs
                // instead of reading the Account's event history for every page.
                const page = await tx.usageEvent.findMany({
                    where: { id: { in: ids.slice(offset, offset + pageSize) }, NOT: { accountId: { not: accountId } } },
                    select: usageEventSelect,
                });
                rows.push(...page);
            }
        } else {
            // Keep the Account predicate so MySQL uses its indexes for retained ID batches.
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 2 })) {
                signal?.throwIfAborted();
                rows.push(...await tx.usageEvent.findMany({ where: { accountId, id: { in: [...chunk] } }, select: usageEventSelect }));
            }
        }
        return rows;
    }
    let where: Prisma.UsageEventWhereInput;
    if (subject[0] === 'unidentified') where = { id: subject[1] };
    else if (subject[0] === 'report') where = { sessionId: subject[1], source: 'legacy_usage_report' };
    else where = { sessionId: subject[1] };
    return tx.usageEvent.findMany({ where: { accountId, ...where }, select: usageEventSelect });
}

export async function runUsageCountSlices<T>(prepare: (shouldYield: () => boolean) => Generator<void, T, void>): Promise<T> {
    const steps = inUsageAnalyticsSlices(prepare);
    let next = steps.next();
    while (!next.done) {
        await setImmediate();
        next = steps.next();
    }
    return next.value;
}

export async function loadUsageConversation(tx: Tx, accountId: string, subject: UsageCountSubject, signal?: AbortSignal) {
    const candidates = await loadUsageConversationEvents(tx, accountId, subject, signal);
    const subjectKey = JSON.stringify(subject);
    const normalize = createScopedUsageEvidenceRowNormalizer();
    const { ownEvents, sessionIds } = await runUsageCountSlices(function* (shouldYield) {
        const ownEvents: UsageQueryEvent[] = [];
        const sessionIds = new Set<string>();
        for (const row of candidates) {
            if (JSON.stringify(countedEventSubject(row, normalize)) === subjectKey) {
                ownEvents.push(row);
                if (row.sessionId !== null) sessionIds.add(row.sessionId);
            }
            if (shouldYield()) yield;
        }
        return { ownEvents, sessionIds };
    });
    if (subject[0] === 'report' && subject[1] !== null) sessionIds.add(subject[1]);
    const reports: Prisma.UsageReportGetPayload<{ select: typeof usageReportSelect }>[] = [];
    const peers: UsageQueryEvent[] = [];
    for (const chunk of portableQueryChunks({ values: [...sessionIds], bindingsPerValue: 1, fixedBindings: 1 })) {
        const where = { accountId, sessionId: { in: [...chunk] } };
        const linkedReports = await tx.usageReport.findMany({ where, orderBy: legacyUsageReportCanonicalOrder, select: usageReportSelect });
        const linkedBridges = await tx.usageEvent.findMany({ where: { ...where, source: 'legacy_usage_report' }, select: usageEventSelect });
        reports.push(...linkedReports);
        const linkedIds = [...new Set([...linkedReports, ...linkedBridges].flatMap(row => row.sessionId === null ? [] : [row.sessionId]))];
        if (linkedIds.length > 0) {
            peers.push(...await tx.usageEvent.findMany({ where: { accountId, sessionId: { in: linkedIds } }, select: usageEventSelect }));
        }
    }
    if (subject[0] === 'report' && subject[1] === null && subject[2] !== null) {
        reports.push(...await tx.usageReport.findMany({ where: { accountId, sessionId: null, key: subject[2] },
            orderBy: legacyUsageReportCanonicalOrder, select: usageReportSelect }));
    }
    return { subject, ownEvents, peers, reports };
}

export function* normalizeUsageConversation({ subject, ownEvents, peers, reports }:
    Awaited<ReturnType<typeof loadUsageConversation>>, shouldYield: () => boolean) {
    const normalize = createScopedUsageEventRowNormalizer();
    const scoped: ReturnType<typeof normalize>[] = [];
    const seen = new Set<string>();
    const ownedIds = new Set<string>();
    const bridges: UsageLegacyBridgeFact[] = [];
    for (const rows of [ownEvents, peers]) {
        for (const event of rows) {
            if (rows === ownEvents) ownedIds.add(event.id);
            if (!seen.has(event.id)) {
                seen.add(event.id);
                const row = normalize(event);
                if (countedEventSubject(row) !== undefined) {
                    scoped.push(row);
                    if (row.source === 'legacy_usage_report') {
                        bridges.push({ sessionId: row.sessionId, key: readLegacyUsageReportKey(row.metadata) });
                    }
                }
            }
            if (shouldYield()) yield;
        }
    }
    if (subject[0] === 'report') {
        const ownReportKey = legacyReportBridgeKey(subject[1], subject[2]);
        for (const report of reports) {
            if (legacyReportBridgeKey(report.sessionId, report.key) === ownReportKey) ownedIds.add(`legacy-report:${report.id}`);
            if (shouldYield()) yield;
        }
    }
    for (const row of resolveUsageLegacyReportRows(reports, bridges)) {
        scoped.push(row);
        if (shouldYield()) yield;
    }
    return { rows: scoped, ownedIds };
}
