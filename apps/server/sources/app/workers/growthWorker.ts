import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { publishHostedSocial, type HostedSocialMedia } from '@happier-dev/plugins-social/hosted';
import { randomUUID } from 'node:crypto';

import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { mintGrowthWorkerSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readHostedWorkerSavedSecretInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { startHostedGrowthMediaDelivery, type AdmittedJobMedia } from '@/app/growth/hostedGrowthMediaDelivery';
import { selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';
import { reserveHostedGrowthUsageInTx } from '@/app/plans/accountPlanEntitlement';
import { settleHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

type SeoCrawlJob = Readonly<{
    requesterAccountId: string;
    siteId: string;
    crawlId: string;
    baseUrl: string;
    maxPages: number;
    signal: AbortSignal;
}>;
type GscSyncJob = Readonly<{
    requesterAccountId: string;
    siteId: string;
    gscProperty: string;
    secret: Readonly<{ resourceId: string; revision: number }>;
    signal: AbortSignal;
}>;

type GrowthFailure = Readonly<{ ok: false; error: string }>;
type SeoCrawlEntry = ReturnType<typeof selectVerifiedCloudGrowthJob<'seo_crawl'>>;
type CrawlResult = (Readonly<{ ok: true; value: Awaited<ReturnType<SeoCrawlEntry['execute']>> }>
    | GrowthFailure) & Readonly<{ usageSettlementError?: 'usage_settlement_failed' }>;
type GscSyncEntry = ReturnType<typeof selectVerifiedCloudGrowthJob<'gsc_sync'>>;
type GscSyncResult = (Readonly<{ ok: true; value: Awaited<ReturnType<GscSyncEntry['execute']>> }>
    | GrowthFailure) & Readonly<{ usageSettlementError?: 'usage_settlement_failed' }>;
type SocialPublishJob = Omit<Parameters<typeof publishHostedSocial>[0], 'growthMediaDelivery'> & Readonly<{
    requesterAccountId?: string;
    occurrenceSignal: AbortSignal;
    admittedMedia: ReadonlyMap<HostedSocialMedia, Pick<AdmittedJobMedia, 'media' | 'key'>>;
}>;
type SocialPublishResult = (GrowthFailure | Readonly<{ ok: true; value: Awaited<ReturnType<typeof publishHostedSocial>> }>)
    & Readonly<{ usageSettlementError?: 'usage_settlement_failed' }>;
export type HostedGrowthJob = (Readonly<{ kind: 'seo_crawl' }> & SeoCrawlJob)
    | (Readonly<{ kind: 'gsc_sync' }> & GscSyncJob)
    | (Readonly<{ kind: 'social_publish' }> & SocialPublishJob);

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
    const running = new Set<Promise<unknown>>();
    const { issueGrowthMediaDeliveryGrant } = startHostedGrowthMediaDelivery(env);

    async function run<T>(jobSignal: AbortSignal, execute: (signal: AbortSignal) => Promise<T>): Promise<T | GrowthFailure> {
        const signal = AbortSignal.any([controller.signal, jobSignal]);
        if (signal.aborted) return { ok: false, error: 'growth_job_cancelled' };
        const pending = execute(signal);
        running.add(pending);
        try {
            return await pending;
        } catch (error) {
            return growthFailure(error, signal);
        } finally {
            running.delete(pending);
        }
    }

    return {
        crawl: (job: SeoCrawlJob) => run(job.signal, signal => executeSeoCrawl(job, env, signal)),
        syncGsc: (job: GscSyncJob) => run(job.signal, signal => executeGscSync(job, env, signal)),
        publish: ({ requesterAccountId, signal, occurrenceSignal, admittedMedia, ...job }: SocialPublishJob) =>
            run<SocialPublishResult>(AbortSignal.any([signal, occurrenceSignal]), async attemptSignal => {
                let bucket: Awaited<ReturnType<typeof reserveHostedGrowthUsageInTx>> | undefined;
                if (requesterAccountId) {
                    bucket = await inTx(tx => reserveHostedGrowthUsageInTx(tx, {
                        accountId: requesterAccountId, env, now: new Date(), metric: 'growth_social_jobs', units: 1,
                    }), { isolationLevel: 'ReadCommitted', signal: attemptSignal, transactionClass: 'hosted-growth-usage' });
                    if (!bucket.ok) return bucket;
                }
                const grants: ReturnType<typeof issueGrowthMediaDeliveryGrant>[] = [];
                const provider = job.provider === 'facebook-pages' ? 'facebook' : job.provider;
                let result: SocialPublishResult;
                let settledUnits = 0;
                try {
                    const value = await publishHostedSocial({
                        ...job,
                        signal: attemptSignal,
                        growthMediaDelivery(attachment) {
                            const admitted = admittedMedia.get(attachment);
                            if (!admitted || admitted.media.binding.provider !== provider) return Promise.resolve(undefined);
                            const pending = issueGrowthMediaDeliveryGrant({ ...admitted, signal: attemptSignal, occurrenceSignal });
                            grants.push(pending);
                            return pending.then(grant => {
                                attemptSignal.throwIfAborted();
                                return grant?.url;
                            });
                        },
                    });
                    settledUnits = 1;
                    result = { ok: true, value };
                } catch (error) {
                    result = growthFailure(error, attemptSignal);
                } finally {
                    // The adapter may request several URLs in parallel before one of them fails.
                    const revoked = await Promise.allSettled(grants.map(async pending => {
                        const grant = await pending.catch(() => null);
                        await grant?.revoke();
                    }));
                    if (revoked.some(entry => entry.status === 'rejected')) {
                        warn({ module: 'growth-worker' }, 'Failed to revoke a Growth media grant');
                    }
                }
                if (bucket?.ok) {
                    try {
                        await inTx(tx => settleHostedUsageBucketInTx(tx, {
                            ...bucket.bucket, reservedDelta: 1, settledDelta: settledUnits,
                        }), { isolationLevel: 'ReadCommitted', transactionClass: 'hosted-growth-usage' });
                    } catch {
                        return { ...result, usageSettlementError: 'usage_settlement_failed' };
                    }
                }
                return result;
            }),
        async stop() {
            controller.abort();
            await Promise.allSettled(running);
        },
    };
}

/** Execute one consented Search Console sync for the requester's Cloud site. */
async function executeGscSync(job: GscSyncJob, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<GscSyncResult> {
    const entry = selectVerifiedCloudGrowthJob('gsc_sync');
    const parsed = entry.input.safeParse({ kind: 'gsc_sync', gscProperty: job.gscProperty, secret: job.secret });
    if (!parsed.success) return { ok: false, error: 'invalid_input' };
    const store = createHostedGrowthStore(job.requesterAccountId);
    const placement = await store.readPlacement(job.siteId);
    if (placement?.placement.kind !== 'cloud') return { ok: false, error: 'placement_conflict' };
    const grant = await inReadSnapshot(async tx => {
        const minted = await mintGrowthWorkerSecretUseInTx(tx, {
            requesterAccountId: job.requesterAccountId, resourceId: parsed.data.secret.resourceId,
            expectedRevision: parsed.data.secret.revision, purpose: 'growth_gsc_sync', jobId: randomUUID(),
            expiresAt: new Date(Date.now() + 30_000),
        });
        return minted.ok ? readHostedWorkerSavedSecretInTx(tx, minted.value) : minted;
    });
    if (!grant.ok) return grant;
    const reservation = await inTx(tx => reserveHostedGrowthUsageInTx(tx, {
        accountId: job.requesterAccountId, env, now: new Date(), metric: entry.metric, units: 1,
    }), { isolationLevel: 'ReadCommitted', signal, transactionClass: 'hosted-growth-usage' });
    if (!reservation.ok) return reservation;
    let settled = 0;
    let result: GscSyncResult;
    try {
        signal.throwIfAborted();
        const previous = await store.readSiteRow(job.siteId, 'site', `gsc-sync-state:${job.gscProperty}`);
        const previousValue = previous?.value;
        const latestFinalDate = previousValue && typeof previousValue === 'object' && !Array.isArray(previousValue)
            && 'latestFinalDate' in previousValue && typeof previousValue.latestFinalDate === 'string'
            ? previousValue.latestFinalDate : undefined;
        const { exchangeGscServiceAccountToken, parseHostedGscServiceAccount } = await import('@happier-dev/plugins-seo/hosted');
        const { createFetchPluginHttpRuntime } = await import('@happier-dev/cli-common/plugins/http');
        const serviceAccount = parseHostedGscServiceAccount(grant.value.secretValue);
        const accessToken = await exchangeGscServiceAccountToken({ ...serviceAccount,
            http: createFetchPluginHttpRuntime(globalThis.fetch), signal });
        const value = await entry.execute(parsed.data, accessToken, signal, latestFinalDate);
        signal.throwIfAborted();
        const rows = [
            { kind: 'site' as const, id: `gsc-sync-state:${job.gscProperty}`,
                value: { property: job.gscProperty, latestFinalDate: value.latestFinalDate } },
            ...value.daily.map(({ keys, ...metrics }) => {
                const date = keys[0]!; // The hosted parser requires exactly one date key.
                return { kind: 'gscDay' as const,
                    id: `${job.gscProperty}:${date}`, value: { property: job.gscProperty, date, ...metrics } };
            }),
            ...(['query', 'page'] as const).flatMap(dimension => value[dimension === 'query' ? 'queries' : 'pages']
                .map(({ keys, ...metrics }) => {
                    const key = keys[0]!; // The hosted parser requires exactly one dimension key.
                    return { kind: 'gscDimension' as const,
                        id: JSON.stringify([job.gscProperty, dimension, key]),
                        value: { property: job.gscProperty, dimension, key, windowStart: value.windowStart,
                            windowEnd: value.windowEnd, ...metrics } };
                })),
        ];
        const written = await store.writeGscSnapshot(job.siteId, placement.revision, job.gscProperty, rows);
        if (written.ok) settled = 1;
        result = written.ok ? { ok: true, value } : written;
    } catch (error) {
        result = growthFailure(error, signal);
    }
    try {
        await inTx(tx => settleHostedUsageBucketInTx(tx, {
            ...reservation.bucket, reservedDelta: 1, settledDelta: settled,
        }), { isolationLevel: 'ReadCommitted', transactionClass: 'hosted-growth-usage' });
    } catch {
        return { ...result, usageSettlementError: 'usage_settlement_failed' };
    }
    return result;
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
    return active?.crawl(job) ?? Promise.resolve({ ok: false, error: 'growth_worker_unavailable' });
}

/** Dispatch any verified hosted Growth job through the active growth_worker lifecycle. */
export function runHostedGrowthJob(job: HostedGrowthJob): Promise<CrawlResult | GscSyncResult | SocialPublishResult> {
    if (job.kind === 'seo_crawl') return runHostedGrowthSeoCrawl(job);
    if (job.kind === 'gsc_sync') return active?.syncGsc(job) ?? Promise.resolve({ ok: false, error: 'growth_worker_unavailable' });
    return active?.publish(job) ?? Promise.resolve({ ok: false, error: 'growth_worker_unavailable' });
}
