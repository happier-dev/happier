import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';

export const MAX_HOSTED_USAGE_BUCKET_UNITS = 2_147_483_647;

export type HostedUsageBucketMetric =
    | 'hosted_ingress_events'
    | 'server_monitor_probes'
    | 'growth_crawl_pages'
    | 'growth_gsc_syncs'
    | 'growth_social_jobs'
    | 'growth_speed_crux_requests'
    | 'growth_speed_psi_requests'
    | 'analytics_events';

export const RESETTABLE_HOSTED_USAGE_BUCKET_METRICS = [
    'hosted_ingress_events', 'growth_crawl_pages', 'growth_gsc_syncs', 'growth_social_jobs', 'analytics_events',
] as const satisfies readonly HostedUsageBucketMetric[];

export function utcUsagePeriodExpiresAt(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** Current-period grant amounts for a set of owners under one meter and period. */
export async function readHostedUsageGrantAmountsInTx(
    tx: Tx,
    input: Readonly<{ ownerKind: 'account' | 'team'; ownerIds: readonly string[]; period: string; metric: HostedUsageBucketMetric }>,
    now: Date,
): Promise<Map<string, number>> {
    const amounts = new Map<string, number>();
    const uniqueOwnerIds = [...new Set(input.ownerIds)];
    if (uniqueOwnerIds.length === 0
        || input.metric === 'server_monitor_probes'
        || input.metric === 'growth_speed_crux_requests'
        || input.metric === 'growth_speed_psi_requests') {
        return amounts;
    }
    for (const chunk of portableQueryChunks({ values: uniqueOwnerIds, bindingsPerValue: 1, fixedBindings: 6 })) {
        const grouped = await tx.usageGrant.groupBy({
            by: ['ownerId'],
            where: {
                ownerKind: input.ownerKind,
                ownerId: { in: [...chunk] },
                meter: input.metric,
                period: input.period,
                status: { in: ['applied', 'redeemed'] },
                expiresAt: { gt: now },
            },
            _sum: { amount: true },
        });
        for (const row of grouped) {
            amounts.set(row.ownerId, row._sum.amount ?? 0);
        }
    }
    return amounts;
}

/** Current-period grant amount for the bucket and entitlement preflight. */
export async function readHostedUsageGrantAmountInTx(tx: Tx, key: HostedUsageBucketKey, now: Date): Promise<number> {
    const amounts = await readHostedUsageGrantAmountsInTx(tx, {
        ownerKind: key.ownerKind,
        ownerIds: [key.ownerId],
        period: key.period,
        metric: key.metric,
    }, now);
    return amounts.get(key.ownerId) ?? 0;
}

export async function readHostedUsageEffectiveLimitInTx(tx: Tx, key: HostedUsageBucketKey,
    baseLimit: number, now: Date): Promise<number> {
    return Math.min(MAX_HOSTED_USAGE_BUCKET_UNITS,
        Math.max(0, Math.floor(baseLimit)) + await readHostedUsageGrantAmountInTx(tx, key, now));
}

export type HostedUsageBucketKey = Readonly<{
    ownerKind: 'account' | 'team';
    ownerId: string;
    /** UTC billing month or the start of a fixed UTC provider-request window. */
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

export function formatUtcUsageWindow(now: Date, windowSeconds: number): string {
    const windowMs = windowSeconds * 1_000;
    return new Date(Math.floor(now.getTime() / windowMs) * windowMs).toISOString();
}

export type HostedUsageBucketReserveResult =
    | Readonly<{ ok: true; bucket: HostedUsageBucketRecord; reservedUnits: number }>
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
 * Atomically reserves `delta` units (or settles them immediately when `settleImmediately: true`)
 * under `Read Committed` isolation across PostgreSQL, SQLite, and MySQL.
 *
 * Uses an idempotent 0/0 row seed followed by a single conditional SQL `UPDATE` whose `WHERE`
 * clause enforces `(reserved + settled + delta) <= limit` under the row write lock, so concurrent
 * transactions can never exceed `limit` or lose updates.
 */
export async function reserveHostedUsageBucketInTx(
    tx: Tx,
    input: Readonly<{
        ownerKind: 'account' | 'team';
        ownerId: string;
        metric: HostedUsageBucketMetric;
        delta: number;
        upTo?: number;
        limit: number;
        settleImmediately?: true;
        now?: Date;
        period?: string;
        accountId?: string;
    }>,
): Promise<HostedUsageBucketReserveResult> {
    const now = input.now ?? new Date();
    const minimum = Math.max(0, Math.floor(input.delta));
    const baseLimit = Math.max(0, Math.floor(input.limit));
    const period = input.period ?? formatUtcUsagePeriod(now);
    const key: HostedUsageBucketKey = {
        ownerKind: input.ownerKind,
        ownerId: input.ownerId,
        period,
        metric: input.metric,
    };
    const effectiveLimit = await readHostedUsageEffectiveLimitInTx(tx, key, baseLimit, now);
    if (minimum === 0) {
        return { ok: true, bucket: await readHostedUsageBucketInTx(tx, key), reservedUnits: 0 };
    }
    let delta = minimum;
    const maximum = input.upTo ?? minimum;
    if (minimum > effectiveLimit || maximum > minimum) {
        const current = await readHostedUsageBucketInTx(tx, key);
        const used = current.reserved + current.settled;
        if (effectiveLimit - used < minimum) {
            return { ok: false, error: 'bucket_limit_exceeded', limit: effectiveLimit, used };
        }
        delta = Math.min(maximum, effectiveLimit - used);
    }

    const { sql, identifier: id, mysql } = storageSql();
    // Seed a 0/0 row idempotently so the conditional UPDATE below always has a row to lock.
    if (mysql) {
        await tx.$executeRaw(sql.sql`
            INSERT IGNORE INTO ${id('HostedUsageBucket')}
                (${id('ownerKind')}, ${id('ownerId')}, ${id('period')}, ${id('metric')}, ${id('reserved')}, ${id('settled')}, ${id('createdAt')}, ${id('updatedAt')})
            VALUES (${key.ownerKind}, ${key.ownerId}, ${key.period}, ${key.metric}, 0, 0, ${now}, ${now})
        `);
    } else {
        await tx.$executeRaw(sql.sql`
            INSERT INTO ${id('HostedUsageBucket')}
                (${id('ownerKind')}, ${id('ownerId')}, ${id('period')}, ${id('metric')}, ${id('reserved')}, ${id('settled')}, ${id('createdAt')}, ${id('updatedAt')})
            VALUES (${key.ownerKind}, ${key.ownerId}, ${key.period}, ${key.metric}, 0, 0, ${now}, ${now})
            ON CONFLICT (${id('ownerKind')}, ${id('ownerId')}, ${id('period')}, ${id('metric')}) DO NOTHING
        `);
    }

    const counterCol = id(input.settleImmediately ? 'settled' : 'reserved');
    const reserve = (units: number) => tx.$executeRaw(sql.sql`
        UPDATE ${id('HostedUsageBucket')}
        SET ${counterCol} = ${counterCol} + ${units},
            ${id('updatedAt')} = ${now}
        WHERE ${id('ownerKind')} = ${key.ownerKind}
          AND ${id('ownerId')} = ${key.ownerId}
          AND ${id('period')} = ${key.period}
          AND ${id('metric')} = ${key.metric}
          AND (${id('reserved')} + ${id('settled')} + ${units}) <= ${effectiveLimit}
    `);

    let updatedCount = await reserve(delta);
    let bucket = await readHostedUsageBucketInTx(tx, key);
    if (updatedCount === 0 && delta > minimum) {
        // A concurrent reservation may leave a smaller batch available.
        const remaining = effectiveLimit - bucket.reserved - bucket.settled;
        if (remaining >= minimum) {
            delta = Math.min(maximum, remaining);
            updatedCount = await reserve(delta);
            bucket = await readHostedUsageBucketInTx(tx, key);
        }
    }
    if (updatedCount === 0) {
        return { ok: false, error: 'bucket_limit_exceeded', limit: effectiveLimit, used: bucket.reserved + bucket.settled };
    }
    if (input.ownerKind === 'team' && input.accountId) {
        await tx.hostedUsageAttribution.upsert({
            where: { ownerKind_ownerId_period_metric_accountId: { ...key, accountId: input.accountId } },
            create: { ...key, accountId: input.accountId,
                reserved: input.settleImmediately ? 0 : delta, settled: input.settleImmediately ? delta : 0 },
            update: { [input.settleImmediately ? 'settled' : 'reserved']: { increment: delta } },
            select: { accountId: true },
        });
    }
    return { ok: true, bucket, reservedUnits: delta };
}

/**
 * Moves `reservedDelta` out of `reserved` and adds `settledDelta` to `settled` in one atomic
 * SQL-side `UPDATE` (no read-modify-write lost updates under `Read Committed`).
 * Settlement after erasure affects 0 rows and leaves the bucket absent.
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
        accountId?: string;
    }>,
): Promise<HostedUsageBucketRecord> {
    const now = input.now ?? new Date();
    const period = input.period ?? formatUtcUsagePeriod(now);
    const reservedDelta = Math.max(0, Math.floor(input.reservedDelta));
    const settledDelta = Math.max(0, Math.floor(input.settledDelta));
    const key: HostedUsageBucketKey = {
        ownerKind: input.ownerKind,
        ownerId: input.ownerId,
        period,
        metric: input.metric,
    };

    const { sql, identifier: id } = storageSql();
    const updatedCount = await tx.$executeRaw(sql.sql`
        UPDATE ${id('HostedUsageBucket')}
        SET ${id('reserved')} = CASE WHEN ${id('reserved')} > ${reservedDelta} THEN ${id('reserved')} - ${reservedDelta} ELSE 0 END,
            ${id('settled')} = ${id('settled')} + ${settledDelta},
            ${id('updatedAt')} = ${now}
        WHERE ${id('ownerKind')} = ${key.ownerKind}
          AND ${id('ownerId')} = ${key.ownerId}
          AND ${id('period')} = ${key.period}
          AND ${id('metric')} = ${key.metric}
          AND ${id('reserved')} > 0
    `);

    if (updatedCount > 0 && input.ownerKind === 'team' && input.accountId) {
        await tx.hostedUsageAttribution.upsert({
            where: { ownerKind_ownerId_period_metric_accountId: { ...key, accountId: input.accountId } },
            create: { ...key, accountId: input.accountId, reserved: 0, settled: settledDelta },
            update: { reserved: { decrement: reservedDelta }, settled: { increment: settledDelta } },
            select: { accountId: true },
        });
    }

    return await readHostedUsageBucketInTx(tx, key);
}

/** Charge a bounded observation that arrived after its reservation was terminally released. */
export async function addSettledHostedUsageBucketInTx(tx: Tx, input: Readonly<{
    ownerKind: 'account' | 'team'; ownerId: string; period: string;
    metric: HostedUsageBucketMetric; accountId: string; units: number;
}>): Promise<boolean> {
    if (!Number.isSafeInteger(input.units) || input.units <= 0 || input.units > MAX_HOSTED_USAGE_BUCKET_UNITS) {
        throw new Error('Invalid hosted usage correction');
    }
    const key = { ownerKind: input.ownerKind, ownerId: input.ownerId, period: input.period, metric: input.metric };
    const updated = await tx.hostedUsageBucket.updateMany({ where: key, data: { settled: { increment: input.units } } });
    if (updated.count === 0) return false;
    if (input.ownerKind === 'team') {
        await tx.hostedUsageAttribution.upsert({
            where: { ownerKind_ownerId_period_metric_accountId: { ...key, accountId: input.accountId } },
            create: { ...key, accountId: input.accountId, reserved: 0, settled: input.units },
            update: { settled: { increment: input.units } },
            select: { accountId: true },
        });
    }
    return true;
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
        accountId?: string;
    }>,
): Promise<HostedUsageBucketRecord> {
    return await settleHostedUsageBucketInTx(tx, { ...input, settledDelta: 0 });
}

/**
 * Refunds previously settled units when downstream durable storage rejects or partially accepts a
 * single-step (`settleImmediately: true`) batch. Clamps at 0 under `Read Committed` and leaves
 * erased buckets absent.
 */
export async function releaseSettledHostedUsageBucketInTx(
    tx: Tx,
    input: Readonly<{
        ownerKind: 'account' | 'team';
        ownerId: string;
        metric: HostedUsageBucketMetric;
        delta: number;
        now?: Date;
        period?: string;
        accountId?: string;
    }>,
): Promise<HostedUsageBucketRecord> {
    const now = input.now ?? new Date();
    const period = input.period ?? formatUtcUsagePeriod(now);
    const delta = Math.max(0, Math.floor(input.delta));
    const key: HostedUsageBucketKey = {
        ownerKind: input.ownerKind,
        ownerId: input.ownerId,
        period,
        metric: input.metric,
    };
    if (delta === 0) return await readHostedUsageBucketInTx(tx, key);

    const { sql, identifier: id } = storageSql();
    const updatedCount = await tx.$executeRaw(sql.sql`
        UPDATE ${id('HostedUsageBucket')}
        SET ${id('settled')} = CASE WHEN ${id('settled')} > ${delta} THEN ${id('settled')} - ${delta} ELSE 0 END,
            ${id('updatedAt')} = ${now}
        WHERE ${id('ownerKind')} = ${key.ownerKind}
          AND ${id('ownerId')} = ${key.ownerId}
          AND ${id('period')} = ${key.period}
          AND ${id('metric')} = ${key.metric}
          AND ${id('settled')} > 0
    `);

    if (updatedCount > 0 && input.ownerKind === 'team' && input.accountId) {
        await tx.$executeRaw(sql.sql`
            UPDATE ${id('HostedUsageAttribution')}
            SET ${id('settled')} = CASE WHEN ${id('settled')} > ${delta} THEN ${id('settled')} - ${delta} ELSE 0 END,
                ${id('updatedAt')} = ${now}
            WHERE ${id('ownerKind')} = ${key.ownerKind}
              AND ${id('ownerId')} = ${key.ownerId}
              AND ${id('period')} = ${key.period}
              AND ${id('metric')} = ${key.metric}
              AND ${id('accountId')} = ${input.accountId}
              AND ${id('settled')} > 0
        `);
    }

    return await readHostedUsageBucketInTx(tx, key);
}
