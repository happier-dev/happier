import { z } from 'zod/mini';
import type { DatabaseStatementResultV1 } from '@happier-dev/plugin-sdk/database';
import type { WorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { AnalyticsViewSeriesResult } from '@happier-dev/plugins-analytics-views/view-series';

export type HostedViewAlertSeriesRequest = Readonly<{
    scheduledFor: number;
    seasonality: WorkflowSeriesCondition['seasonality'];
}>;

export type HostedDataViewEffectLimits = Readonly<{ rowLimit: number; outputBytesLimit: number }>;
export const HOSTED_DATA_VIEW_LIMITS = {
    rowLimit: 1000,
    outputBytesLimit: 65_536,
    queryTimeoutMs: 20_000,
} as const satisfies HostedDataViewEffectLimits & Readonly<{ queryTimeoutMs: number }>;

export type HostedDataViewDeadlines = Readonly<{ leaseExpiresAt?: Date; queryExpiresAt: Date }>;

export type HostedDataViewEffectRefusal = Readonly<{
    status: number;
    body: Readonly<{ ok: false; code: string; cleanupCode?: 'database_cleanup_failed' }>;
}>;

export type HostedDataViewEffectResult<P> = HostedDataViewEffectRefusal | Readonly<{
    status: 200;
    body: Readonly<{
        ok: true;
        projection: P;
        rowCount: number;
        sourceRevision?: number;
        metricSeries?: AnalyticsViewSeriesResult;
        cleanupCode?: 'database_cleanup_failed';
    }>;
}>;

export function refuseHostedDataViewEffect(status: number, code: string): HostedDataViewEffectRefusal {
    return { status, body: { ok: false, code } };
}

export function resolveHostedDataViewDeadline({ leaseExpiresAt, queryExpiresAt }: HostedDataViewDeadlines): Readonly<{
    remainingMs: number;
    refusal: HostedDataViewEffectRefusal;
}> {
    const leaseDeadline = leaseExpiresAt?.getTime() ?? Infinity;
    const queryDeadline = queryExpiresAt.getTime();
    return {
        remainingMs: Math.min(leaseDeadline, queryDeadline) - Date.now(),
        refusal: queryDeadline < leaseDeadline
            ? refuseHostedDataViewEffect(504, 'data_view_query_timeout')
            : refuseHostedDataViewEffect(409, 'data_view_lease_expired'),
    };
}

export function validHostedDataViewEffectLimits({ rowLimit, outputBytesLimit }: HostedDataViewEffectLimits): boolean {
    return Number.isSafeInteger(rowLimit) && rowLimit >= 1 && rowLimit <= HOSTED_DATA_VIEW_LIMITS.rowLimit
        && Number.isSafeInteger(outputBytesLimit) && outputBytesLimit >= 1 && outputBytesLimit <= HOSTED_DATA_VIEW_LIMITS.outputBytesLimit;
}

/** Keep a table's first rows, as many as `accept` takes, and mark a shortened one as incomplete. */
export function fitHostedTable<T>(table: DatabaseStatementResultV1, accept: (table: DatabaseStatementResultV1) => T | null): T | null {
    let kept = accept(table);
    if (kept) return kept;
    let low = 1;
    let high = table.rows.length - 1;
    while (low <= high) {
        const count = Math.floor((low + high) / 2);
        const accepted = accept({ ...table, rows: table.rows.slice(0, count), completeness: { complete: false, reason: 'response_envelope' } });
        if (accepted) {
            kept = accepted;
            low = count + 1;
        } else high = count - 1;
    }
    return kept;
}

export const HostedDataViewStoredProjectionV1Schema = z.strictObject({
    v: z.literal(1),
    sourceKind: z.enum(['database_query', 'analytics_view']),
    projection: z.unknown(),
    sourceRevision: z.optional(z.number().check(z.int(), z.positive())),
    reportSnapshot: z.optional(z.unknown()),
});

export type HostedDataViewRunProjection = Omit<z.output<typeof HostedDataViewStoredProjectionV1Schema>, 'v'>;

export function serializeHostedDataViewRunProjection(projection: HostedDataViewRunProjection): string {
    return JSON.stringify({ v: 1, ...projection });
}

export function hostedDataViewProjectionBytes(projection: HostedDataViewRunProjection): number {
    return Buffer.byteLength(serializeHostedDataViewRunProjection(projection));
}
