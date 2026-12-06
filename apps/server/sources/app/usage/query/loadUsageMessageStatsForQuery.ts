import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import type { UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import {
    buildSessionMessagesPublicationWhere,
    resolveSessionTranscriptPublicationCeiling,
    SESSION_TRANSCRIPT_PUBLICATION_SELECT,
} from "@/app/session/sessionTranscriptPublicationPolicy";
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { inTx, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';

export type UsageMessageCounts = {
    messageCount: number;
};

/** Only private transcript demands admit Session message counts into a query snapshot. */
export function hasUsageMessageCountDemand(request: UsageAnalyticsQueryRequest): boolean {
    return request.population !== 'public_eligible_personal' && request.filters?.execution === undefined
        && (request.includeMessageStats === true || request.includeInsights === true);
}

export function getUsageMessageCountRangeKey(request: UsageAnalyticsQueryRequest): string {
    return JSON.stringify(request.dateRange ?? {});
}

/** One broad demand makes its range broad. Other ranges keep their own Session scope. */
export async function loadUsageBatchMessageCountsInTx(
    tx: Tx,
    accountId: string,
    queries: readonly UsageAnalyticsQueryRequest[],
): Promise<Map<string, ReadonlyMap<string, number>>> {
    const ranges = new Map<string, { dateRange: UsageAnalyticsQueryRequest['dateRange']; sessionIds: Set<string> | undefined }>();
    for (const query of queries) {
        if (!hasUsageMessageCountDemand(query)) continue;
        const key = getUsageMessageCountRangeKey(query);
        const ids = query.filters?.sessionIds;
        const range = ranges.get(key);
        if (!range) ranges.set(key, { dateRange: query.dateRange, sessionIds: ids?.length ? new Set(ids) : undefined });
        else if (!ids?.length) range.sessionIds = undefined;
        else if (range.sessionIds) for (const id of ids) range.sessionIds.add(id);
    }

    const counts = new Map<string, ReadonlyMap<string, number>>();
    for (const [key, { dateRange, sessionIds }] of ranges) {
        counts.set(key, await loadUsageMessageCountsBySessionInTx(tx, accountId,
            { dateRange }, sessionIds && [...sessionIds]));
    }
    return counts;
}

function toObservedAtFilter(request: Pick<UsageAnalyticsQueryRequest, 'dateRange'>) {
    if (!request.dateRange) {
        return undefined;
    }

    return {
        gte: request.dateRange.startMs !== undefined ? new Date(request.dateRange.startMs) : undefined,
        lt: request.dateRange.endMs !== undefined ? new Date(request.dateRange.endMs) : undefined,
    };
}

export async function loadUsageMessageStatsForQuery(
    accountId: string,
    request: UsageAnalyticsQueryRequest,
    sessionIds: string[],
): Promise<UsageMessageCounts> {
    const counts = await inTx(tx => loadUsageMessageCountsBySessionInTx(tx, accountId, request, sessionIds), { readOnly: true });
    return { messageCount: [...counts.values()].reduce((total, count) => total + count, 0) };
}

/** Candidate Sessions can be filtered after accounting reconciliation without another DB read. */
export async function loadUsageMessageCountsBySessionInTx(
    tx: Tx,
    accountId: string,
    request: Pick<UsageAnalyticsQueryRequest, 'dateRange'>,
    sessionIds?: string[],
): Promise<ReadonlyMap<string, number>> {
    if (sessionIds?.length === 0) {
        return new Map();
    }

    const dateFilter = toObservedAtFilter(request);
    const readPublications = (ids: readonly string[] | undefined) => tx.session.findMany({
        where: {
            id: ids === undefined ? undefined : { in: [...ids] },
            accountId,
            OR: [
                { usageEvents: { some: { observedAt: dateFilter,
                    scope: { not: usageRetentionBoundaryScope },
                    source: { notIn: [...TEAM_CREDENTIAL_ONLY_USAGE_SOURCES] } } } },
                { usageReports: { some: { updatedAt: dateFilter } } },
            ],
        },
        select: withSessionContentSelect({
            id: true,
            ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
        }),
    }).then(decodeSessionStoredContent);
    // The lookup binds the Account, LIMIT/OFFSET, both date bounds per relation,
    // and the excluded sources. The candidate filter can exceed that budget too.
    const publicationIdChunks = sessionIds === undefined ? [undefined] : portableQueryChunks({
        values: [...new Set(sessionIds)], bindingsPerValue: 1,
        fixedBindings: 8 + TEAM_CREDENTIAL_ONLY_USAGE_SOURCES.length,
    });
    const counts = new Map<string, number>();
    const postgres = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres';
    // A distinct publication ceiling can bind both a Session id and sequence.
    // Prisma also binds LIMIT and OFFSET alongside the Account and date bounds.
    for (const ids of publicationIdChunks) {
        const publications = await readPublications(ids);
        if (postgres) {
            const pgIds: string[] = [];
            const pgCeilings: Array<number | null> = [];
            for (const row of publications) {
                const ceiling = resolveSessionTranscriptPublicationCeiling(row);
                if (ceiling === 0) continue;
                pgIds.push(row.id);
                pgCeilings.push(ceiling);
            }
            if (pgIds.length === 0) continue;
            const startSql = dateFilter?.gte === undefined ? prismaRuntime.empty
                : prismaRuntime.sql`AND m."createdAt" >= CAST(${dateFilter.gte.toISOString()} AS timestamp)`;
            const endSql = dateFilter?.lt === undefined ? prismaRuntime.empty
                : prismaRuntime.sql`AND m."createdAt" < CAST(${dateFilter.lt.toISOString()} AS timestamp)`;
            const grouped = await tx.$queryRaw<Array<{ sessionId: string; count: number }>>(prismaRuntime.sql`SELECT m."sessionId", COUNT(*)::int AS count
                FROM "SessionMessage" m
                JOIN unnest(CAST(${pgIds} AS text[]), CAST(${pgCeilings} AS int[])) AS s("sessionId", ceiling)
                    ON m."sessionId" = s."sessionId"
                    AND (s.ceiling IS NULL OR m."seq" <= s.ceiling)
                WHERE TRUE ${startSql} ${endSql}
                GROUP BY m."sessionId"`);
            for (const row of grouped) counts.set(row.sessionId, Number(row.count));
            continue;
        }
        for (const rows of portableQueryChunks({ values: publications, bindingsPerValue: 2, fixedBindings: 5 })) {
            const grouped = await tx.sessionMessage.groupBy({
                by: ['sessionId'],
                _count: { _all: true },
                where: {
                    ...buildSessionMessagesPublicationWhere(rows),
                    createdAt: dateFilter,
                },
            });
            for (const row of grouped) counts.set(row.sessionId, row._count._all);
        }
    }
    return counts;
}
