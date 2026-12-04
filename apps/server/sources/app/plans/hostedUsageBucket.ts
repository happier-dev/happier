import type { Tx } from '@/storage/inTx';

export type HostedUsageBucketMetric =
    | 'hosted_ingress_events'
    | 'server_monitor_probes'
    | 'analytics_crawl_pages'
    | 'growth_social_jobs'
    | 'analytics_events';

export type HostedUsageBucketKey = Readonly<{
    ownerKind: 'account' | 'team';
    ownerId: string;
    /** UTC billing period `YYYY-MM`. */
    period: string;
    metric: HostedUsageBucketMetric;
}>;

export type HostedUsageBucketRecord = HostedUsageBucketKey & Readonly<{
    reserved: number;
    settled: number;
}>;

export function formatUtcUsagePeriod(now: Date): string {
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
}

export type HostedUsageBucketReserveResult =
    | Readonly<{ ok: true; bucket: HostedUsageBucketRecord }>
    | Readonly<{ ok: false; error: 'bucket_limit_exceeded'; limit: number; used: number }>;

/**
 * Reads the current durable `HostedUsageBucket` row for `(ownerKind, ownerId, period, metric)`,
 * returning `{ reserved: 0, settled: 0 }` when no usage has been recorded for the period yet.
 */
export async function readHostedUsageBucketInTx(
    tx: Tx,
    key: HostedUsageBucketKey,
): Promise<HostedUsageBucketRecord> {
    const row = await tx.hostedUsageBucket.findUnique({
        where: {
            ownerKind_ownerId_period_metric: {
                ownerKind: key.ownerKind,
                ownerId: key.ownerId,
                period: key.period,
                metric: key.metric,
            },
        },
        select: { ownerKind: true, ownerId: true, period: true, metric: true, reserved: true, settled: true },
    });
    if (!row) return { ...key, reserved: 0, settled: 0 };
    return {
        ownerKind: key.ownerKind,
        ownerId: key.ownerId,
        period: row.period,
        metric: key.metric,
        reserved: row.reserved,
        settled: row.settled,
    };
}

/**
 * Reserves `delta` units, or settles them immediately if admission itself consumes them.
 * The caller serializes competing admissions for the bucket inside `tx`.
 * Creates the row on first use and refuses if `reserved + settled + delta > limit`.
 */
export async function reserveHostedUsageBucketInTx(
    tx: Tx,
    input: Readonly<{
        ownerKind: 'account' | 'team';
        ownerId: string;
        metric: HostedUsageBucketMetric;
        delta: number;
        limit: number;
        settleImmediately?: true;
        now?: Date;
        period?: string;
    }>,
): Promise<HostedUsageBucketReserveResult> {
    const delta = Math.max(0, Math.floor(input.delta));
    const limit = Math.max(0, Math.floor(input.limit));
    const period = input.period ?? formatUtcUsagePeriod(input.now ?? new Date());
    const key: HostedUsageBucketKey = {
        ownerKind: input.ownerKind,
        ownerId: input.ownerId,
        period,
        metric: input.metric,
    };
    const current = await readHostedUsageBucketInTx(tx, key);
    const used = current.reserved + current.settled;
    if (delta === 0) return { ok: true, bucket: current };
    if (used + delta > limit) {
        return { ok: false, error: 'bucket_limit_exceeded', limit, used };
    }
    const counter = input.settleImmediately ? 'settled' : 'reserved';
    const updated = await tx.hostedUsageBucket.upsert({
        where: {
            ownerKind_ownerId_period_metric: {
                ownerKind: key.ownerKind,
                ownerId: key.ownerId,
                period: key.period,
                metric: key.metric,
            },
        },
        create: {
            ownerKind: key.ownerKind,
            ownerId: key.ownerId,
            period: key.period,
            metric: key.metric,
            reserved: 0,
            settled: 0,
            [counter]: delta,
        },
        update: {
            [counter]: { increment: delta },
        },
        select: { reserved: true, settled: true },
    });
    return { ok: true, bucket: { ...key, reserved: updated.reserved, settled: updated.settled } };
}

/**
 * Moves `reservedDelta` out of `reserved` and adds `settledDelta` to `settled` atomically.
 * Settlement after erasure leaves the bucket absent.
 */
export async function settleHostedUsageBucketInTx(
    tx: Tx,
    input: Readonly<{
        ownerKind: 'account' | 'team';
        ownerId: string;
        metric: HostedUsageBucketMetric;
        reservedDelta: number;
        settledDelta: number;
        now?: Date;
        period?: string;
    }>,
): Promise<HostedUsageBucketRecord> {
    const period = input.period ?? formatUtcUsagePeriod(input.now ?? new Date());
    const key: HostedUsageBucketKey = {
        ownerKind: input.ownerKind,
        ownerId: input.ownerId,
        period,
        metric: input.metric,
    };
    const current = await readHostedUsageBucketInTx(tx, key);
    if (current.reserved === 0) return current;
    const reserved = Math.max(0, current.reserved - Math.max(0, Math.floor(input.reservedDelta)));
    const settled = current.settled + Math.max(0, Math.floor(input.settledDelta));
    const updated = await tx.hostedUsageBucket.updateMany({
        where: key,
        data: { reserved, settled },
    });
    return updated.count ? { ...key, reserved, settled } : { ...key, reserved: 0, settled: 0 };
}

/** Releases previously reserved units without settling (e.g. aborted before work ran). */
export async function releaseHostedUsageBucketInTx(
    tx: Tx,
    input: Readonly<{
        ownerKind: 'account' | 'team';
        ownerId: string;
        metric: HostedUsageBucketMetric;
        reservedDelta: number;
        now?: Date;
        period?: string;
    }>,
): Promise<HostedUsageBucketRecord> {
    return await settleHostedUsageBucketInTx(tx, { ...input, settledDelta: 0 });
}
