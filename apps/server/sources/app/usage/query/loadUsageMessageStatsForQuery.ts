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
/** Only private transcript demands admit Session message counts into a query snapshot. */
export function hasUsageMessageCountDemand(request: UsageAnalyticsQueryRequest): boolean {
    return request.population !== 'public_eligible_personal' && request.filters?.execution === undefined
        && (request.includeMessageStats === true || request.includeInsights === true);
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

/** Read published message counts for the admitted counted Sessions. */
export async function loadUsageMessageCountsBySessionInTx(
    tx: Tx,
    accountId: string,
    request: Pick<UsageAnalyticsQueryRequest, 'dateRange'>,
    sessionIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
    if (sessionIds.length === 0) {
        return new Map();
    }

    const dateFilter = toObservedAtFilter(request);
    const readPublications = (ids: readonly string[]) => tx.session.findMany({
        where: {
            id: { in: [...ids] }, accountId,
        },
        select: { id: true, ...SESSION_TRANSCRIPT_PUBLICATION_SELECT },
    });
    const publicationIdChunks = portableQueryChunks({ values: [...new Set(sessionIds)], bindingsPerValue: 1, fixedBindings: 3 });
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

export type UsageMessageCounts = { messageCount: number };

export async function loadUsageMessageStatsForQuery(accountId: string, request: UsageAnalyticsQueryRequest,
    sessionIds: readonly string[]): Promise<UsageMessageCounts> {
    const counts = await inTx(tx => loadUsageMessageCountsBySessionInTx(tx, accountId, request, sessionIds), { readOnly: true });
    return { messageCount: [...counts.values()].reduce((total, count) => total + count, 0) };
}
