import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { MAX_CRAWL_CONCURRENCY } from '@happier-dev/plugins-seo/hosted';

import { readCloudSeoCrawlTarget, selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';
import { reserveHostedGrowthUsageInTx, type HostedGrowthMetric } from '@/app/plans/accountPlanEntitlement';
import { addSettledHostedUsageBucketInTx, MAX_HOSTED_USAGE_BUCKET_UNITS, reserveHostedUsageBucketInTx, settleHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { prismaRuntime } from '@/storage/prisma';
import { readCloudSocialRunTarget } from './automationCloudSocialTarget';
import { workerLeaseActiveWhere } from '@/app/workers/workerLeaseContract';

export type CloudGrowthAttempt = Readonly<{
    runId: string; accountId: string; workerId: string; attempt: number;
}>;

const reservationBucket = z.strictObject({
    ownerKind: z.enum(['account', 'team']),
    ownerId: z.string().min(1),
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});
const occurrenceReservation = reservationBucket.extend({ units: z.number().int().positive().max(MAX_HOSTED_USAGE_BUCKET_UNITS).optional() });
const crawlReservation = reservationBucket.extend({
    reservedPages: z.number().int().positive().max(MAX_HOSTED_USAGE_BUCKET_UNITS),
    usedPages: z.number().int().nonnegative(),
}).refine(value => value.usedPages <= value.reservedPages);

export async function lockActiveGrowthRunInTx(tx: Tx, attempt: CloudGrowthAttempt) {
    await acquireWorkflowPublicationLocksInTx(tx, { accountId: attempt.accountId, runIds: [attempt.runId] });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, attempt.accountId, 'content');
    if (fence.status !== 'ready') return null;
    return tx.automationRun.findFirst({
        where: { id: attempt.runId, accountId: attempt.accountId, state: 'running',
            claimedByWorkerId: attempt.workerId, attempt: attempt.attempt, leaseExpiresAt: workerLeaseActiveWhere(new Date()) },
        select: { cloudJobKind: true, cloudTeamId: true, cloudGrowthTarget: true, cloudGrowthUsageReservation: true,
            causeKind: true, cloudScheduledPostId: true, admittedPresetPlacement: true },
    });
}

export async function reserveCloudGrowthOccurrenceUsage(
    attempt: CloudGrowthAttempt, env: NodeJS.ProcessEnv, signal?: AbortSignal,
) {
    return await inTx(async tx => {
        const run = await lockActiveGrowthRunInTx(tx, attempt);
        if (run?.cloudJobKind !== 'gsc_sync' && run?.cloudJobKind !== 'social_publish' && run?.cloudJobKind !== 'seo_crawl') {
            return { ok: false as const, error: 'growth_job_cancelled' };
        }
        const target = run.cloudJobKind === 'seo_crawl' ? readCloudSeoCrawlTarget(run.cloudGrowthTarget) : null;
        if (run.cloudJobKind === 'seo_crawl' && !target) return { ok: false as const, error: 'invalid_input' };
        if (run.cloudGrowthUsageReservation !== null) {
            const reservedPages = target ? crawlReservation.parse(run.cloudGrowthUsageReservation).reservedPages : null;
            return { ok: true as const, reservedPages, reserveMorePages: undefined };
        }
        const units = run.cloudJobKind === 'social_publish' && run.causeKind === 'manual'
            ? readCloudSocialRunTarget(run)?.postIds.length ?? 1 : 1;
        const reservation = await reserveHostedGrowthUsageInTx(tx, {
            accountId: attempt.accountId, teamId: run.cloudTeamId, env, now: new Date(),
            metric: selectVerifiedCloudGrowthJob(run.cloudJobKind).metric, units,
            upTo: target ? Math.min(MAX_CRAWL_CONCURRENCY, Math.max(
                target.maxPages ?? MAX_CRAWL_CONCURRENCY, target.noSitemapPageLimit ?? 0,
            )) : undefined,
        });
        if (!reservation.ok) return reservation;
        const { ownerKind, ownerId, period } = reservation.bucket;
        const reservedPages = target ? reservation.reservedUnits : null;
        await tx.automationRun.update({ where: { id: attempt.runId }, data: {
            cloudGrowthUsageReservation: { ownerKind, ownerId, period, ...(units > 1 ? { units } : {}),
                ...(reservedPages === null ? {} : { reservedPages, usedPages: 0 }) },
        }, select: { id: true } });
        const baseLimit = 'baseLimit' in reservation ? reservation.baseLimit : undefined;
        const reserveMorePages = target && baseLimit !== undefined
            ? (upTo: number) => extendCloudSeoCrawlReservation(attempt, baseLimit, upTo, signal)
            : undefined;
        return { ok: true as const, reservedPages, reserveMorePages };
    }, { isolationLevel: 'ReadCommitted', signal, transactionClass: 'hosted-growth-usage' });
}

async function extendCloudSeoCrawlReservation(
    attempt: CloudGrowthAttempt, limit: number, upTo: number, signal?: AbortSignal,
) {
    return inTx(async tx => {
        const run = await lockActiveGrowthRunInTx(tx, attempt);
        if (run?.cloudJobKind !== 'seo_crawl' || run.cloudGrowthUsageReservation === null) {
            throw new PluginError({ code: 'growth_job_cancelled' });
        }
        const previous = crawlReservation.parse(run.cloudGrowthUsageReservation);
        const { ownerKind, ownerId, period } = previous;
        const extra = await reserveHostedUsageBucketInTx(tx, {
            ownerKind, ownerId, period, metric: 'growth_crawl_pages', accountId: attempt.accountId,
            delta: 1, upTo, limit,
        });
        if (!extra.ok) return previous.reservedPages;
        const reservedPages = previous.reservedPages + extra.reservedUnits;
        // The crawler requests a new batch after finishing the previous one.
        await tx.automationRun.update({ where: { id: attempt.runId }, data: {
            cloudGrowthUsageReservation: { ...previous, reservedPages, usedPages: previous.reservedPages },
        }, select: { id: true } });
        return reservedPages;
    }, { isolationLevel: 'ReadCommitted', signal, transactionClass: 'hosted-growth-usage' });
}

/** Record the pages observed by this crawl attempt before its lease expires. */
export async function recordCloudSeoCrawlPageProgress(attempt: CloudGrowthAttempt, total: number, signal: AbortSignal) {
    return await inTx(async tx => {
        const run = await lockActiveGrowthRunInTx(tx, attempt);
        if (run?.cloudJobKind !== 'seo_crawl' || run.cloudGrowthUsageReservation === null) return false;
        const reservation = crawlReservation.parse(run.cloudGrowthUsageReservation);
        if (total <= reservation.usedPages) return true;
        const progress = crawlReservation.parse({ ...reservation, usedPages: total });
        await tx.automationRun.update({ where: { id: attempt.runId }, data: { cloudGrowthUsageReservation: progress }, select: { id: true } });
        return true;
    }, { isolationLevel: 'ReadCommitted', signal, transactionClass: 'hosted-growth-usage' });
}

export function hasUnsettledCloudCrawlReservation(run: Readonly<{
    cloudJobKind: string | null; state: string; leaseExpiresAt: Date | null; cloudGrowthUsageReservation: unknown;
}>) {
    return run.cloudJobKind === 'seo_crawl' && run.state === 'running'
        && run.leaseExpiresAt !== null && run.cloudGrowthUsageReservation !== null;
}

export const stoppedCloudCrawlWhere: Prisma.AutomationRunWhereInput = {
    cloudJobKind: 'seo_crawl',
    state: { in: ['cancelled', 'failed'] },
};

/** Finish a stopped attempt against its original reservation, or acknowledge a replay of recorded pages. */
export async function reconcileStoppedCloudSeoCrawlPages(attempt: CloudGrowthAttempt, observedPages: number) {
    if (!Number.isSafeInteger(observedPages) || observedPages < 0) return false;
    return inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: attempt.accountId, runIds: [attempt.runId] });
        const run = await tx.automationRun.findFirst({ where: {
            ...stoppedCloudCrawlWhere,
            id: attempt.runId, accountId: attempt.accountId,
            claimedByWorkerId: attempt.workerId, attempt: attempt.attempt,
        }, select: { leaseExpiresAt: true } });
        if (!run) return false;
        if (run.leaseExpiresAt !== null) {
            return settleCloudGrowthOccurrenceUsageInTx(tx, attempt.runId, attempt.accountId, false, 'stopped_crawl', observedPages);
        }
        const event = await tx.automationRunEvent.findFirst({ where: {
            runId: attempt.runId, type: 'seo_crawl_progress',
        }, select: { payload: true } });
        const progress = z.object({ pagesVisited: z.number() }).safeParse(event?.payload);
        return progress.success && observedPages <= progress.data.pagesVisited;
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'hosted-growth-usage' });
}

type ParsedCloudGrowthSettlement = Readonly<{
    ownerKind: 'account' | 'team';
    ownerId: string;
    period: string;
    metric: HostedGrowthMetric;
    reservedDelta: number;
    settledDelta: number;
    crawlUsedPages: number | null;
}>;

function parseCloudGrowthSettlement(
    run: Readonly<{ cloudJobKind: string | null; cloudGrowthUsageReservation: unknown }>,
    settled: boolean,
): ParsedCloudGrowthSettlement {
    if (run.cloudJobKind !== 'gsc_sync' && run.cloudJobKind !== 'social_publish' && run.cloudJobKind !== 'seo_crawl') {
        throw new Error('Invalid Cloud Growth reservation job kind');
    }
    const crawl = run.cloudJobKind === 'seo_crawl' ? crawlReservation.parse(run.cloudGrowthUsageReservation) : null;
    const reservation = crawl ?? occurrenceReservation.parse(run.cloudGrowthUsageReservation);
    const { ownerKind, ownerId, period } = reservation;
    const units = 'units' in reservation ? reservation.units ?? 1 : 1;
    return {
        ownerKind,
        ownerId,
        period,
        metric: selectVerifiedCloudGrowthJob(run.cloudJobKind).metric,
        reservedDelta: crawl?.reservedPages ?? units,
        settledDelta: crawl?.usedPages ?? (settled ? units : 0),
        crawlUsedPages: crawl ? crawl.usedPages : null,
    };
}

/** Call inside the transaction that changes the Run's lease or terminal state. */
export async function settleCloudGrowthOccurrenceUsageInTx(
    tx: Tx, runId: string, accountId: string, settled: boolean,
    disposition: 'terminal' | 'reclaimed' | 'stopped_social' | 'stopped_crawl' = 'terminal',
    observedPages?: number,
): Promise<boolean> {
    const run = await tx.automationRun.findUnique({ where: { id: runId },
        select: { cloudJobKind: true, cloudGrowthUsageReservation: true, leaseExpiresAt: true },
    });
    if (!run || run.cloudGrowthUsageReservation === null) return false;
    const finishingStoppedCrawl = disposition === 'stopped_crawl';
    if (run.cloudJobKind === 'seo_crawl' && disposition === 'terminal' && run.leaseExpiresAt !== null) return false;
    const parsed = parseCloudGrowthSettlement(run, settled);
    const settledDelta = Math.max(parsed.settledDelta, observedPages ?? 0);
    if (settledDelta > parsed.reservedDelta) return false;
    await settleHostedUsageBucketInTx(tx, {
        ownerKind: parsed.ownerKind, ownerId: parsed.ownerId, period: parsed.period,
        accountId, metric: parsed.metric,
        reservedDelta: parsed.reservedDelta, settledDelta,
    });
    if (parsed.crawlUsedPages !== null && disposition !== 'reclaimed') await tx.automationRunEvent.create({ data: {
        runId, type: 'seo_crawl_progress', payload: { pagesVisited: settledDelta },
    } });
    // A stopped Broker publication can still report its result against the original bucket.
    if (disposition === 'stopped_social' && !settled) return true;
    await tx.automationRun.update({ where: { id: runId }, data: {
        cloudGrowthUsageReservation: prismaRuntime.DbNull,
        ...(finishingStoppedCrawl ? { leaseExpiresAt: null } : {}),
    }, select: { id: true } });
    return true;
}

export async function reconcileStoppedCloudSocialPublication(attempt: CloudGrowthAttempt, published: boolean) {
    return inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: attempt.accountId, runIds: [attempt.runId] });
        const run = await tx.automationRun.findFirst({ where: {
            id: attempt.runId, accountId: attempt.accountId, cloudJobKind: 'social_publish', causeKind: 'trigger',
            claimedByWorkerId: attempt.workerId, attempt: attempt.attempt, state: 'outcome_uncertain',
        }, select: { cloudJobKind: true, cloudGrowthUsageReservation: true } });
        if (!run?.cloudGrowthUsageReservation) return;
        const { ownerKind, ownerId, period, metric, settledDelta } = parseCloudGrowthSettlement(run, published);
        if (settledDelta && !await addSettledHostedUsageBucketInTx(tx, {
            ownerKind, ownerId, period, metric, units: settledDelta, accountId: attempt.accountId,
        })) return;
        await tx.automationRun.update({ where: { id: attempt.runId }, data: {
            cloudGrowthUsageReservation: prismaRuntime.DbNull,
        }, select: { id: true } });
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'hosted-growth-usage' });
}

/** Settles growth usage reservations across a batch of loaded runs in deterministic bucket order. */
export async function settleCloudGrowthOccurrenceUsageBatchInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        runs: readonly Readonly<{ id: string; cloudJobKind: string | null; cloudGrowthUsageReservation: unknown }>[];
        settled: boolean;
        disposition?: 'terminal' | 'reclaimed';
    }>,
): Promise<void> {
    const disposition = params.disposition ?? 'terminal';
    const buckets = new Map<string, {
        ownerKind: 'account' | 'team';
        ownerId: string;
        period: string;
        metric: ParsedCloudGrowthSettlement['metric'];
        reservedDelta: number;
        settledDelta: number;
    }>();
    const crawlProgressEvents: Array<{ runId: string; type: 'seo_crawl_progress'; payload: { pagesVisited: number } }> = [];
    const clearReservationRunIds: string[] = [];

    for (const run of params.runs) {
        if (run.cloudGrowthUsageReservation === null) continue;
        const parsed = parseCloudGrowthSettlement(run, params.settled);
        const bucketKey = `${parsed.ownerKind}\u0000${parsed.ownerId}\u0000${parsed.period}\u0000${parsed.metric}`;
        const existing = buckets.get(bucketKey);
        if (existing) {
            existing.reservedDelta += parsed.reservedDelta;
            existing.settledDelta += parsed.settledDelta;
        } else {
            buckets.set(bucketKey, {
                ownerKind: parsed.ownerKind,
                ownerId: parsed.ownerId,
                period: parsed.period,
                metric: parsed.metric,
                reservedDelta: parsed.reservedDelta,
                settledDelta: parsed.settledDelta,
            });
        }
        if (parsed.crawlUsedPages !== null && disposition === 'terminal') {
            crawlProgressEvents.push({
                runId: run.id,
                type: 'seo_crawl_progress',
                payload: { pagesVisited: parsed.crawlUsedPages },
            });
        }
        if (parsed.crawlUsedPages === null || disposition === 'reclaimed') {
            clearReservationRunIds.push(run.id);
        }
    }

    for (const key of [...buckets.keys()].sort((left, right) => left.localeCompare(right))) {
        const bucket = buckets.get(key)!;
        await settleHostedUsageBucketInTx(tx, {
            ownerKind: bucket.ownerKind,
            ownerId: bucket.ownerId,
            period: bucket.period,
            accountId: params.accountId,
            metric: bucket.metric,
            reservedDelta: bucket.reservedDelta,
            settledDelta: bucket.settledDelta,
        });
    }

    for (const chunk of portableQueryChunks({ values: crawlProgressEvents, bindingsPerValue: 3, fixedBindings: 1 })) {
        await tx.automationRunEvent.createMany({ data: [...chunk] });
    }

    for (const chunk of portableQueryChunks({ values: clearReservationRunIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        await tx.automationRun.updateMany({
            where: { id: { in: [...chunk] } },
            data: { cloudGrowthUsageReservation: prismaRuntime.DbNull },
        });
    }
}

/** Account erasure already holds the exclusive Account fence, ahead of the FK cascade. */
export async function releaseErasedAccountCloudGrowthUsageInTx(tx: Tx, accountId: string): Promise<void> {
    const runs = await tx.automationRun.findMany({
        where: {
            accountId,
            OR: [
                { state: { in: ['queued', 'claimed', 'running'] } },
                { ...stoppedCloudCrawlWhere, leaseExpiresAt: { not: null } },
            ],
            cloudGrowthUsageReservation: { not: prismaRuntime.DbNull },
        },
        select: { id: true, cloudJobKind: true, cloudGrowthUsageReservation: true },
        orderBy: { id: 'asc' },
    });
    if (runs.length === 0) return;
    await settleCloudGrowthOccurrenceUsageBatchInTx(tx, {
        accountId,
        runs,
        settled: false,
        disposition: 'terminal',
    });
}
