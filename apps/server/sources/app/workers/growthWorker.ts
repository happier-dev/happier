import { isPluginError } from '@happier-dev/cli-common/plugins/errors';

import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';
import { reserveHostedGrowthUsageInTx } from '@/app/plans/accountPlanEntitlement';
import { settleHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { inTx } from '@/storage/inTx';

export { issueGrowthMediaDeliveryGrant } from '@/app/growth/hostedGrowthMediaDelivery';

type SeoCrawlJob = Readonly<{
    requesterAccountId: string;
    siteId: string;
    crawlId: string;
    baseUrl: string;
    maxPages: number;
    signal: AbortSignal;
}>;

type CrawlResult = (Readonly<{ ok: true; value: Awaited<ReturnType<NonNullable<ReturnType<typeof selectVerifiedCloudGrowthJob>>['execute']>> }>
    | Readonly<{ ok: false; error: string }>) & Readonly<{ usageSettlementError?: 'usage_settlement_failed' }>;

let active: ReturnType<typeof createGrowthWorker> | undefined;

function growthFailure(error: unknown, signal: AbortSignal) {
    return {
        ok: false,
        error: isPluginError(error) ? error.code : signal.aborted ? 'growth_job_cancelled' : 'growth_execution_failed',
    } as const;
}

export function startGrowthWorker(options: { env?: NodeJS.ProcessEnv } = {}) {
    if (active) throw new Error('Growth worker is already running');
    const worker = createGrowthWorker(options.env ?? process.env);
    active = worker;
    return {
        async stop() {
            await worker.stop();
            if (active === worker) active = undefined;
        },
    };
}

function createGrowthWorker(env: NodeJS.ProcessEnv) {
    const controller = new AbortController();
    const running = new Set<Promise<CrawlResult>>();
    return {
        async run(job: SeoCrawlJob): Promise<CrawlResult> {
            const signal = AbortSignal.any([controller.signal, job.signal]);
            if (signal.aborted) return { ok: false, error: 'growth_job_cancelled' };
            const pending = executeSeoCrawl(job, env, signal);
            running.add(pending);
            try {
                return await pending;
            } catch (error) {
                return growthFailure(error, signal);
            } finally {
                running.delete(pending);
            }
        },
        async stop() {
            controller.abort();
            await Promise.allSettled(running);
        },
    };
}

/** Execute the deployed crawl for the requester's Cloud placement and settle its page usage. */
async function executeSeoCrawl(job: SeoCrawlJob, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<CrawlResult> {
    const entry = selectVerifiedCloudGrowthJob('seo_crawl');
    const parsed = entry?.input.safeParse({ kind: 'seo_crawl', baseUrl: job.baseUrl, maxPages: job.maxPages });
    if (!entry || !parsed?.success) return { ok: false, error: 'invalid_input' };

    const store = createHostedGrowthStore(job.requesterAccountId);
    const placement = await store.readPlacement(job.siteId);
    if (placement?.placement.kind !== 'cloud') return { ok: false, error: 'placement_conflict' };

    const reservation = await inTx(tx => reserveHostedGrowthUsageInTx(tx, {
        accountId: job.requesterAccountId, env, now: new Date(), metric: entry.metric, units: parsed.data.maxPages,
    }), { isolationLevel: 'ReadCommitted', signal, transactionClass: 'hosted-growth-usage' });
    if (!reservation.ok) return reservation;

    let used = 0;
    let result: CrawlResult;
    try {
        signal.throwIfAborted();
        const value = await entry.execute(parsed.data, signal, total => { used = total; });
        signal.throwIfAborted();
        const written = await store.writeSiteRows(job.siteId, placement.revision, [{
            kind: 'crawl', id: job.crawlId,
            value: {
                header: { servingUrl: parsed.data.baseUrl },
                summary: {
                    state: value.state, failureCode: value.failureCode, discovery: value.discovery,
                    sitemapStatus: value.sitemapStatus, truncated: value.truncated, pagesTotal: value.pages.length,
                },
            },
        }]);
        result = written.ok ? { ok: true, value } : written;
    } catch (error) {
        result = growthFailure(error, signal);
    }
    try {
        await inTx(tx => settleHostedUsageBucketInTx(tx, {
            ...reservation.bucket, reservedDelta: parsed.data.maxPages, settledDelta: used,
        }), { isolationLevel: 'ReadCommitted', transactionClass: 'hosted-growth-usage' });
    } catch {
        return { ...result, usageSettlementError: 'usage_settlement_failed' };
    }
    return result;
}

export function runHostedGrowthSeoCrawl(job: SeoCrawlJob): Promise<CrawlResult> {
    return active?.run(job) ?? Promise.resolve({ ok: false, error: 'growth_worker_unavailable' });
}
