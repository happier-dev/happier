import type { Prisma } from '@prisma/client';
import type { UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { legacyUsageReportCanonicalOrder } from '../legacyUsageReportSchema';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { ScopedUsageEventDbRow, ScopedUsageEvidenceDbRow } from './scopedUsageEventRow';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';

export const usageEventSelect = {
    id: true,
    sessionId: true,
    observedAt: true,
    createdAt: true,
    agentId: true,
    backendMode: true,
    modelId: true,
    projectKey: true,
    workspaceId: true,
    machineId: true,
    source: true,
    scope: true,
    isCumulative: true,
    turnId: true,
    metadata: true,
    requestCount: true,
    teamCredentialResourceId: true,
    teamCredentialActorAccountId: true,
    teamCredentialExternalApiKeyId: true,
    teamCredentialSourceCredentialId: true,
    brokerMachineId: true,
    credentialDeliveryMode: true,
    inputTokens: true,
    outputTokens: true,
    reasoningTokens: true,
    cacheReadTokens: true,
    cacheWriteTokens: true,
    totalTokens: true,
    reportedCostUsd: true,
    estimatedCostUsd: true,
    invoiceCostUsd: true,
    billingContext: true,
    costSource: true,
    currency: true,
    costBreakdown: true,
    contextUsedTokens: true,
    contextWindowTokens: true,
} as const satisfies Prisma.UsageEventSelect;

export const usageReportSelect = {
    id: true, sessionId: true, key: true, data: true, createdAt: true, updatedAt: true,
} as const satisfies Prisma.UsageReportSelect;

export type UsageQueryEvent = Omit<Prisma.UsageEventGetPayload<{ select: typeof usageEventSelect }>, 'metadata'>
    & Pick<ScopedUsageEventDbRow, 'metadata' | 'accountingEvidence'>;

export const usageEventEvidenceSelect = {
    id: true, sessionId: true, observedAt: true, createdAt: true, agentId: true, backendMode: true,
    modelId: true, projectKey: true, workspaceId: true, machineId: true, source: true, metadata: true,
    scope: true, isCumulative: true, teamCredentialResourceId: true, teamCredentialActorAccountId: true,
    teamCredentialExternalApiKeyId: true, teamCredentialSourceCredentialId: true,
} as const satisfies Record<Exclude<keyof ScopedUsageEvidenceDbRow, 'accountingEvidence'>, true>;

function usageEventWhere(accountId: string, endMs: number | undefined, includeLaterBoundaries: boolean): Prisma.UsageEventWhereInput {
    const beforeEnd = endMs === undefined ? {} : { observedAt: { lt: new Date(endMs) } };
    const time = endMs !== undefined && includeLaterBoundaries
        ? { OR: [beforeEnd, { scope: usageRetentionBoundaryScope }] } : beforeEnd;
    return { accountId, ...time, source: { notIn: [...TEAM_CREDENTIAL_ONLY_USAGE_SOURCES] } };
}

function usageEventReadSql(accountId: string, endMs: number | undefined,
    select: typeof usageEventSelect | typeof usageEventEvidenceSelect, includeLaterBoundaries: boolean,
    eventIds?: readonly string[], days?: readonly number[]) {
    const columns = prismaRuntime.join(Object.keys(select).map(key => key === 'metadata'
        // Root text admits both JSON objects and stored JSON strings through the canonical parser.
        ? prismaRuntime.raw('"metadata" #>> \'{}\' AS "metadata"') : prismaRuntime.raw(`"${key}"`)));
    // Timestamp-without-time-zone bounds must not depend on the connection's time zone.
    const beforeEnd = endMs === undefined ? null : prismaRuntime.sql`"observedAt" < CAST(${new Date(endMs).toISOString()} AS timestamp)`;
    const end = beforeEnd === null ? prismaRuntime.empty : includeLaterBoundaries
        ? prismaRuntime.sql`AND (${beforeEnd} OR "scope" = ${usageRetentionBoundaryScope})` : prismaRuntime.sql`AND ${beforeEnd}`;
    // One array bind uses the existing primary key without a provider parameter-count ceiling.
    const ids = eventIds === undefined ? prismaRuntime.empty
        : prismaRuntime.sql`AND "id" = ANY(CAST(${[...eventIds]} AS text[]))`;
    const containers = days === undefined ? prismaRuntime.empty : prismaRuntime.sql`AND (${prismaRuntime.join(days.map(day =>
        prismaRuntime.sql`("observedAt" >= CAST(${new Date(day).toISOString()} AS timestamp)
            AND "observedAt" < CAST(${new Date(day + 86_400_000).toISOString()} AS timestamp))`), ' OR ')})`;
    return prismaRuntime.sql`SELECT ${columns} FROM "UsageEvent"
        WHERE "accountId" = ${accountId} ${end} ${ids} ${containers}
          AND "source" NOT IN (${prismaRuntime.join([...TEAM_CREDENTIAL_ONLY_USAGE_SOURCES])})
        ORDER BY "observedAt" ASC`;
}

/** Subjects are selected while the read is open, so only these few fields are handled there; the rest waits. */
function toUsageEventEvidence({ id, sessionId, observedAt, createdAt, agentId, backendMode, modelId, projectKey, workspaceId, machineId,
    source, metadata, scope, isCumulative, teamCredentialResourceId, teamCredentialActorAccountId, teamCredentialExternalApiKeyId,
    teamCredentialSourceCredentialId }: UsageQueryEvent): Required<Omit<ScopedUsageEvidenceDbRow, 'accountingEvidence'>> {
    return { id, sessionId, observedAt, createdAt, agentId, backendMode, modelId, projectKey, workspaceId, machineId,
        source, metadata, scope, isCumulative, teamCredentialResourceId, teamCredentialActorAccountId, teamCredentialExternalApiKeyId,
        teamCredentialSourceCredentialId };
}

/** Indexed portable capture for observations and special compatibility arms. `bodies` are the rows read in full. */
export async function loadBoundedUsageEventEvidence(tx: Tx, accountId: string, dates: readonly {
    startMs: number; endMs?: number;
}[], endMs: number | undefined, includeBodies: boolean): Promise<{ evidence: ScopedUsageEvidenceDbRow[]; bodies: UsageQueryEvent[] }> {
    const earliestStart = new Date(Math.min(...dates.map(date => date.startMs)));
    const select = usageEventEvidenceSelect;
    const base = usageEventWhere(accountId, endMs, false);
    const read = (where: Prisma.UsageEventWhereInput) => tx.usageEvent.findMany({ where, select });
    const windowRows: ScopedUsageEvidenceDbRow[] = [];
    const bodies: UsageQueryEvent[] = [];
    for (const windows of portableQueryChunks({ values: dates, bindingsPerValue: 2,
        fixedBindings: 4 + TEAM_CREDENTIAL_ONLY_USAGE_SOURCES.length })) {
        const where: Prisma.UsageEventWhereInput = { ...base, observedAt: { gte: new Date(Math.min(...windows.map(date => date.startMs))),
            ...(endMs === undefined ? {} : { lt: new Date(endMs) }) },
            OR: windows.map(date => ({ observedAt: { gte: new Date(date.startMs),
                ...(date.endMs === undefined ? {} : { lt: new Date(date.endMs) }) } })) };
        if (includeBodies) for (const row of await tx.usageEvent.findMany({ where, select: usageEventSelect })) bodies.push(row);
        else for (const row of await read(where)) windowRows.push(row);
    }
    const bridges = await read({ ...base, source: 'legacy_usage_report' });
    const boundaries = await read({ ...usageEventWhere(accountId, undefined, false),
        scope: usageRetentionBoundaryScope, observedAt: { gte: earliestStart } });
    return { evidence: [...new Map([...bodies.map(toUsageEventEvidence), ...windowRows, ...bridges, ...boundaries].map(row => [row.id, row])).values()], bodies };
}

/** Follow indexed replay links without asking for unrelated token and cost bodies. */
export async function loadLinkedUsageEventEvidence<Value>(tx: Tx, accountId: string, endMs: number | undefined,
    values: readonly Value[], where: (chunk: Value[]) => Prisma.UsageEventWhereInput): Promise<ScopedUsageEvidenceDbRow[]> {
    const rows: ScopedUsageEvidenceDbRow[] = [];
    const base = usageEventWhere(accountId, endMs, false);
    for (const chunk of portableQueryChunks({ values, bindingsPerValue: 1,
        fixedBindings: 4 + TEAM_CREDENTIAL_ONLY_USAGE_SOURCES.length })) {
        rows.push(...await tx.usageEvent.findMany({ where: { AND: [base, where([...chunk])] }, select: usageEventEvidenceSelect }));
    }
    return rows;
}

/**
 * IDs already admitted within this snapshot identify bodies by primary key. A body `captured` before is not read again.
 * MySQL reads the whole table for a list of IDs alone; with the Account beside it, it uses the key.
 */
export async function loadAdmittedUsageEventBodies(tx: Tx, accountId: string, eventIds: readonly string[],
    captured: readonly UsageQueryEvent[]): Promise<UsageQueryEvent[]> {
    const admitted = new Set(eventIds);
    const rows = captured.filter(row => admitted.has(row.id));
    for (const row of rows) admitted.delete(row.id);
    for (const ids of portableQueryChunks({ values: [...admitted], bindingsPerValue: 1, fixedBindings: 2 })) {
        rows.push(...await tx.usageEvent.findMany({ where: { accountId, id: { in: [...ids] } }, select: usageEventSelect }));
    }
    return rows.sort((left, right) => left.observedAt.getTime() - right.observedAt.getTime());
}

/** JSON-derived replay identities still need exact evidence from retained history. */
export async function loadUsageEventEvidenceForQuery(tx: Tx, accountId: string,
    request: Pick<UsageAnalyticsQueryRequest, 'dateRange'>): Promise<ScopedUsageEvidenceDbRow[]> {
    const endMs = request.dateRange?.endMs;
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres') {
        return await tx.$queryRaw<ScopedUsageEvidenceDbRow[]>(usageEventReadSql(accountId, endMs, usageEventEvidenceSelect, true));
    }
    return await tx.usageEvent.findMany({ where: usageEventWhere(accountId, endMs, true),
        orderBy: { observedAt: 'asc' }, select: usageEventEvidenceSelect });
}

export async function loadRetainedLegacyUsageReports(tx: Tx, accountId: string,
    request: Pick<UsageAnalyticsQueryRequest, 'dateRange' | 'filters'>) {
    const updatedAt = request.dateRange?.endMs === undefined ? undefined : { lt: new Date(request.dateRange.endMs) };
    const sessionIds = request.filters?.sessionIds?.length ? [...new Set(request.filters.sessionIds)] : undefined;
    if (!sessionIds) {
        return await tx.usageReport.findMany({
            where: { accountId, updatedAt },
            orderBy: legacyUsageReportCanonicalOrder,
            select: usageReportSelect,
        });
    }
    const chunks = portableQueryChunks({
        values: sessionIds,
        bindingsPerValue: 1,
        fixedBindings: 3 + (updatedAt ? 1 : 0),
    });
    if (chunks.length === 1) {
        return await tx.usageReport.findMany({
            where: { accountId, sessionId: { in: [...chunks[0]!] }, updatedAt },
            orderBy: legacyUsageReportCanonicalOrder,
            select: usageReportSelect,
        });
    }
    const rows: Prisma.UsageReportGetPayload<{ select: typeof usageReportSelect }>[] = [];
    for (const chunk of chunks) {
        rows.push(...await tx.usageReport.findMany({
            where: { accountId, sessionId: { in: [...chunk] }, updatedAt },
            orderBy: legacyUsageReportCanonicalOrder,
            select: usageReportSelect,
        }));
    }
    rows.sort((left, right) =>
        right.updatedAt.getTime() - left.updatedAt.getTime()
        || right.createdAt.getTime() - left.createdAt.getTime()
        || (right.id < left.id ? -1 : right.id > left.id ? 1 : 0),
    );
    return rows;
}

/** Keep historical replay evidence while avoiding Prisma's per-row model projection on PostgreSQL. */
export async function loadUsageEventsForQuery(tx: Tx, accountId: string,
    request: Pick<UsageAnalyticsQueryRequest, 'dateRange'>, eventIds?: readonly string[], days?: readonly number[]): Promise<UsageQueryEvent[]> {
    // A range start or dimension filter would remove baselines/overlapping
    // producers before the canonical reconciler has compared their evidence.
    const endMs = request.dateRange?.endMs;
    if (eventIds?.length === 0 || days?.length === 0) return [];
    // Explicit body selections already captured their coverage evidence.
    const includeLaterBoundaries = eventIds === undefined && days === undefined;
    const postgres = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres';
    // Exact emitted binds: Account, optional end and retention scope, excluded sources, and Prisma's
    // LIMIT/OFFSET operands. Raw PostgreSQL SELECTs have no pagination operands;
    // its existing ID array occupies one bind regardless of ID count.
    const fixedBindings = 1 + (endMs === undefined ? 0 : 1 + Number(includeLaterBoundaries))
        + TEAM_CREDENTIAL_ONLY_USAGE_SOURCES.length + (postgres ? 0 : 2);
    const selectedDays = days === undefined ? undefined : [...new Set(days)];
    const minimumIdBindings = Number(eventIds !== undefined);
    const dayPartitions = selectedDays === undefined ? [undefined] : portableQueryChunks({
        values: selectedDays, bindingsPerValue: 2, fixedBindings: fixedBindings + minimumIdBindings,
    });
    // Balance the final short partition with its peers: filling the first day
    // query can otherwise leave just one ID slot for a two-dimensional read.
    const daysPerPartition = selectedDays === undefined ? 0 : Math.ceil(selectedDays.length / dayPartitions.length);
    const rows: UsageQueryEvent[] = [];
    let reads = 0;
    for (let index = 0; index < dayPartitions.length; index++) {
        const selected = selectedDays?.slice(index * daysPerPartition, (index + 1) * daysPerPartition);
        if (postgres) {
            const page = await tx.$queryRaw<UsageQueryEvent[]>(usageEventReadSql(accountId, endMs, usageEventSelect,
                includeLaterBoundaries, eventIds, selected));
            for (const row of page) rows.push(row);
            reads++;
            continue;
        }
        const where: Prisma.UsageEventWhereInput = { ...usageEventWhere(accountId, endMs, includeLaterBoundaries),
            ...(selected === undefined ? {} : { OR: selected.map(day => ({ observedAt: { gte: new Date(day), lt: new Date(day + 86_400_000) } })) }) };
        const idPartitions = eventIds === undefined ? [undefined] : portableQueryChunks({
            values: eventIds, bindingsPerValue: 1, fixedBindings: fixedBindings + 2 * (selected?.length ?? 0),
        });
        for (const ids of idPartitions) {
            const page = await tx.usageEvent.findMany({ where: { ...where, ...(ids === undefined ? {} : { id: { in: [...ids] } }) },
                orderBy: { observedAt: 'asc' }, select: usageEventSelect });
            for (const row of page) rows.push(row);
            reads++;
        }
    }
    return reads < 2 ? rows : rows.sort((left, right) => left.observedAt.getTime() - right.observedAt.getTime());
}
