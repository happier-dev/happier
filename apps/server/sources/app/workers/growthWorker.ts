import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { HostedWorkerSecretPurposeV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentSchemaV1';
import { growthRowSchema, type GrowthRow } from '@happier-dev/protocol/growth/growthPlacementV1';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { randomUUID } from 'node:crypto';

import { CLOUD_AUTOMATION_LEASE_MS, claimNextCloudAutomationRun, heartbeatCloudAutomationRun,
    readNextCloudAutomationRunDeadline, settleCloudAutomationRun, startCloudAutomationRun,
    type CloudAutomationClaim } from '@/app/automations/automationCloudClaimService';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { exchangeGscOAuthGrant, readGscOAuthWebClient } from '@/app/growth/gscOAuth';
import { mintDataViewSecretUseInTx, mintGrowthWorkerSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import type { GrowthWorkerSecretPurpose } from '@/app/account/savedSecrets/admittedSecretUse';
import { readHostedWorkerMaterialInTx, readHostedWorkerSavedSecretInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { acquireHostedQualifiedCredential } from '@/app/growth/hostedQualifiedConnectedAccount';
import { gscServiceRef } from '@happier-dev/plugins-seo/identity';
import { acquireHostedSocialCredential } from '@/app/growth/hostedSocialCredential';
import { startHostedGrowthMediaDelivery } from '@/app/growth/hostedGrowthMediaDelivery';
import { selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';
import { reserveHostedGrowthUsageInTx } from '@/app/plans/accountPlanEntitlement';
import { settleHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';
import { subscribeHomeWorkerWake } from './homeWorkerWake';
import { executeClaimedScheduledSocial } from './hostedScheduledSocialExecution';
import { resolveEqualJitterRetryDelayMs } from './retryBackoff';
import { db } from '@/storage/db';
import { runHostedAnalyticsViewSource } from '@/app/dataViews/hostedAnalyticsViewSource';
import { createHostedAnalyticsService } from '@/app/deployments/hostedAnalyticsService';
import { runHostedDatabaseViewSource } from '@/app/dataViews/hostedDatabaseViewSource';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { readHostedDatabaseNetworkPolicy } from '@/app/home/settings/hostedDatabaseNetworkPolicy';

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
    jobId?: string;
    gscProperty: string;
    connectedAccountId?: string;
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
type SocialPublishJob = Readonly<{
    claim: CloudAutomationClaim;
    signal: AbortSignal;
    occurrenceSignal: AbortSignal;
}>;
type SocialPublishResult = (GrowthFailure | Readonly<{ ok: true; value: Awaited<ReturnType<typeof executeClaimedScheduledSocial>> }>)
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

function growthPurpose(value: string): GrowthWorkerSecretPurpose | null {
    const parsed = HostedWorkerSecretPurposeV1Schema.safeParse(value);
    return parsed.success && parsed.data.startsWith('growth_') ? parsed.data as GrowthWorkerSecretPurpose : null;
}

export function startGrowthWorker(options: { env?: NodeJS.ProcessEnv; redisEnabled?: boolean } = {}) {
    if (active) throw new Error('Growth worker is already running');
    const worker = createGrowthWorker(options.env ?? process.env, options.redisEnabled ?? false);
    active = worker;
    return {
        async stop() {
            await worker.stop();
            if (active === worker) active = undefined;
        },
    };
}

function createGrowthWorker(env: NodeJS.ProcessEnv, redisEnabled: boolean) {
    const hostedAnalyticsService = createHostedAnalyticsService(env);
    const controller = new AbortController();
    const running = new Set<Promise<unknown>>();
    const { issueGrowthMediaDeliveryGrant } = startHostedGrowthMediaDelivery(env);
    const workerId = randomUUID();
    const dueJobs = new Set<Promise<void>>();
    const activeOccurrences = new Map<string, AbortController>();
    let activeDrain: Promise<void> | null = null;
    let cancelDeadline: (() => void) | null = null;
    let dirty = false;
    let consecutiveFailures = 0;
    let unsubscribeWake = () => {};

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

    async function executeDue(claim: CloudAutomationClaim): Promise<void> {
        const occurrence = new AbortController();
        activeOccurrences.set(claim.runId, occurrence);
        const signal = AbortSignal.any([controller.signal, occurrence.signal]);
        let cancelHeartbeat: (() => void) | null = null;
        const heartbeat = async () => {
            if (signal.aborted) return;
            try {
                const retained = await heartbeatCloudAutomationRun({
                    runId: claim.runId, workerId, attempt: claim.attempt,
                });
                if (!retained) occurrence.abort();
                else if (!signal.aborted) cancelHeartbeat = armDeadlineTimer(
                    Date.now() + CLOUD_AUTOMATION_LEASE_MS / 2, () => { void heartbeat(); }, { unref: true });
            } catch (error) {
                occurrence.abort();
                warn({ module: 'growth-worker', runId: claim.runId, errorName: error instanceof Error ? error.name : 'unknown' },
                    'Could not renew Cloud Automation lease');
            }
        };
        try {
            if (signal.aborted || !await startCloudAutomationRun({
                runId: claim.runId, workerId, attempt: claim.attempt,
            }) || signal.aborted) return;
            cancelHeartbeat = armDeadlineTimer(Date.now() + CLOUD_AUTOMATION_LEASE_MS / 2,
                () => { void heartbeat(); }, { unref: true });
            if (claim.jobKind === 'gsc_sync') {
                const target = claim.gscTarget;
                const result = target ? await worker.syncGsc({
                    requesterAccountId: claim.requesterAccountId, siteId: claim.siteId,
                    jobId: claim.runId, gscProperty: target.gscProperty,
                    connectedAccountId: target.connectedAccountId, secret: target.secret, signal,
                }) : { ok: false as const, error: 'invalid_input' };
                if (signal.aborted) return;
                await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                    outcome: result.ok
                        ? { kind: 'succeeded', ...(result.usageSettlementError ? { errorCode: result.usageSettlementError } : {}) }
                        : { kind: 'failed', errorCode: result.error },
                });
                return;
            }
            if (claim.jobKind === 'data_view_run') {
                const view = await db.dataView.findFirst({ where: {
                    id: claim.dataViewId, accountId: claim.requesterAccountId,
                } });
                if (!view || view.invalidatedAt || view.revision !== claim.dataViewRevision) {
                    await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                        outcome: { kind: 'failed', errorCode: 'data_view_revision_invalidated' } });
                    return;
                }
                let result;
                if (view.sourceKind === 'analytics_view') {
                    result = await runHostedAnalyticsViewSource({ view, expectedRevision: claim.dataViewRevision, analyticsService: hostedAnalyticsService,
                        requesterAccountId: claim.requesterAccountId, env, signal, leaseExpiresAt: claim.leaseExpiresAt });
                } else if (view.sourceKind === 'database_query') {
                    const credential = await inReadSnapshot(async tx => {
                        const minted = await mintDataViewSecretUseInTx(tx, {
                            runId: claim.runId, requesterAccountId: claim.requesterAccountId,
                            workerIdentity: workerId, expiresAt: claim.leaseExpiresAt,
                        });
                        return minted.ok ? readHostedWorkerSavedSecretInTx(tx, minted.value) : minted;
                    });
                    const networkPolicy = credential.ok && (view.engine === 'postgresql' || view.engine === 'mysql')
                        ? readHostedDatabaseNetworkPolicy(await readHomeConfigEnv(env), view.engine)
                        : undefined;
                    result = credential.ok
                        ? await runHostedDatabaseViewSource({ view, expectedRevision: claim.dataViewRevision,
                            secretValue: credential.value.secretValue, signal, leaseExpiresAt: claim.leaseExpiresAt,
                            networkPolicy })
                        : { status: 409 as const, body: { ok: false as const, code: credential.error } };
                } else {
                    result = { status: 400 as const, body: { ok: false as const, code: 'invalid_data_view_source' } };
                }
                if (signal.aborted) return;
                const cleanupCode = 'cleanupCode' in result.body && typeof result.body.cleanupCode === 'string'
                    ? result.body.cleanupCode : null;
                if (cleanupCode) {
                    warn({ module: 'growth-worker', runId: claim.runId, code: cleanupCode },
                        'Data View cleanup failed');
                }
                await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                    outcome: result.body.ok ? { kind: 'succeeded',
                        ...(cleanupCode ? { errorCode: cleanupCode } : {}) }
                        : { kind: 'failed', errorCode: result.body.code },
                    ...(result.body.ok ? { projection: { ciphertext: result.body.projectionCiphertext,
                        rowCount: result.body.rowCount } } : {}),
                });
                return;
            }
            const result = await worker.publish({ claim, signal, occurrenceSignal: occurrence.signal });
            if (signal.aborted) return;
            const usageSettlementError = 'usageSettlementError' in result
                && typeof result.usageSettlementError === 'string' ? result.usageSettlementError : null;
            if (usageSettlementError) warn({ module: 'growth-worker', runId: claim.runId },
                'Cloud Social usage settlement failed');
            const outcome = result.ok
                ? result.value.status === 'published'
                    ? { kind: 'succeeded' as const, ...(usageSettlementError ? { errorCode: usageSettlementError } : {}) }
                    : { kind: 'outcome_uncertain' as const, errorCode: result.value.status === 'partial'
                        ? 'social_partial' : 'social_outcome_unknown' }
                : { kind: (claim.recoveryOnly && result.error !== 'verified_unsent')
                    || result.error === 'growth_execution_failed' || result.error === 'growth_job_cancelled'
                    ? 'outcome_uncertain' as const : 'failed' as const, errorCode: result.error };
            await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt, outcome });
        } finally {
            cancelHeartbeat?.();
            if (activeOccurrences.get(claim.runId) === occurrence) activeOccurrences.delete(claim.runId);
        }
    }

    async function drainDue(): Promise<void> {
        do {
            dirty = false;
            while (!controller.signal.aborted) {
                const claim = await claimNextCloudAutomationRun({ workerId });
                if (!claim || controller.signal.aborted) break;
                const pending = executeDue(claim).catch((error: unknown) => {
                    if (!controller.signal.aborted) warn({ module: 'growth-worker', runId: claim.runId,
                        errorName: error instanceof Error ? error.name : 'unknown' }, 'Cloud occurrence failed');
                }).finally(() => {
                    dueJobs.delete(pending);
                    wake();
                });
                dueJobs.add(pending);
            }
            if (controller.signal.aborted) return;
            const deadline = await readNextCloudAutomationRunDeadline();
            if (dirty) continue;
            consecutiveFailures = 0;
            if (deadline) cancelDeadline = armDeadlineTimer(
                Math.max(deadline.getTime(), Date.now() + (deadline.getTime() <= Date.now() ? CLOUD_AUTOMATION_LEASE_MS / 2 : 0)),
                wake, { unref: true });
            return;
        } while (!controller.signal.aborted);
    }

    function wake(runId?: string): void {
        if (controller.signal.aborted) return;
        if (runId) activeOccurrences.get(runId)?.abort();
        dirty = true;
        cancelDeadline?.();
        cancelDeadline = null;
        if (activeDrain) return;
        activeDrain = Promise.resolve().then(drainDue).catch((error: unknown) => {
            if (controller.signal.aborted) return;
            dirty = false;
            warn({ module: 'growth-worker', errorName: error instanceof Error ? error.name : 'unknown' },
                'Could not scan Cloud occurrences');
            cancelDeadline = armDeadlineTimer(Date.now() + resolveEqualJitterRetryDelayMs({
                attempt: ++consecutiveFailures,
                baseCapMs: CLOUD_AUTOMATION_LEASE_MS / 6,
                maxCapMs: CLOUD_AUTOMATION_LEASE_MS * 2,
            }), wake, { unref: true });
        }).finally(() => {
            activeDrain = null;
            if (dirty && !cancelDeadline) wake();
        });
    }

    const worker = {
        crawl: (job: SeoCrawlJob) => run(job.signal, signal => executeSeoCrawl(job, env, signal)),
        syncGsc: (job: GscSyncJob) => run(job.signal, signal => executeGscSync(job, env, signal)),
        publish: ({ claim, signal, occurrenceSignal }: SocialPublishJob) =>
            run<SocialPublishResult>(AbortSignal.any([signal, occurrenceSignal]), async attemptSignal => {
                const bucket = claim.recoveryOnly ? null : await inTx(tx => reserveHostedGrowthUsageInTx(tx, {
                    accountId: claim.requesterAccountId, teamId: claim.teamId,
                    env, now: new Date(), metric: 'growth_social_jobs', units: 1,
                }), { isolationLevel: 'ReadCommitted', signal: attemptSignal, transactionClass: 'hosted-growth-usage' });
                if (bucket && !bucket.ok) return bucket;
                let result: SocialPublishResult;
                let settledUnits = 0;
                try {
                    const value = await executeClaimedScheduledSocial({
                        claim, env,
                        signal: attemptSignal,
                        occurrenceSignal,
                        issueGrowthMediaDeliveryGrant,
                        async acquireGrant(row, purpose, acquisitionSignal) {
                            const selectedPurpose = growthPurpose(purpose);
                            if (!selectedPurpose || !row.cloudCredential) throw new PluginError({ code: 'cloud_credential_missing' });
                            const credential = await acquireHostedSocialCredential({
                                requesterAccountId: claim.requesterAccountId,
                                expectedTeamId: row.teamId ?? null,
                                expectedAccountRef: row.account,
                                resourceId: row.cloudCredential.resourceId,
                                expectedRevision: row.cloudCredential.revision,
                                purpose: selectedPurpose,
                                jobId: claim.runId,
                                expiresAt: new Date(Date.now() + CLOUD_AUTOMATION_LEASE_MS),
                                signal: acquisitionSignal,
                            });
                            if (!credential.ok) throw new PluginError({ code: credential.error });
                            return credential.value.grant;
                        },
                    });
                    settledUnits = 1;
                    result = { ok: true, value };
                } catch (error) {
                    result = growthFailure(error, attemptSignal);
                }
                if (!bucket) return result;
                try {
                    await inTx(tx => settleHostedUsageBucketInTx(tx, {
                        ...bucket.bucket, accountId: claim.requesterAccountId,
                        reservedDelta: 1, settledDelta: settledUnits,
                    }), { isolationLevel: 'ReadCommitted', transactionClass: 'hosted-growth-usage' });
                } catch {
                    return { ...result, usageSettlementError: 'usage_settlement_failed' };
                }
                return result;
            }),
        async stop() {
            controller.abort();
            unsubscribeWake();
            cancelDeadline?.();
            await activeDrain;
            await Promise.allSettled([...running, ...dueJobs]);
        },
    };
    unsubscribeWake = subscribeHomeWorkerWake('growth', wake, redisEnabled);
    queueMicrotask(wake);
    return worker;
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
            expectedRevision: parsed.data.secret.revision, purpose: 'growth_gsc_sync', jobId: job.jobId ?? randomUUID(),
            expiresAt: new Date(Date.now() + 30_000),
        });
        return minted.ok ? readHostedWorkerMaterialInTx(tx, minted.value) : minted;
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
        const { exchangeGscServiceAccountToken, parseHostedGscCredential } = await import('@happier-dev/plugins-seo/hosted');
        const { createFetchPluginHttpRuntime } = await import('@happier-dev/cli-common/plugins/http');
        let accessToken: string;
        if ('ref' in grant.value) {
            const ref = grant.value.ref;
            if (ref.service.pluginId !== gscServiceRef.pluginId || ref.service.localId !== gscServiceRef.localId
                || !job.connectedAccountId || ref.accountId !== job.connectedAccountId) {
                throw new PluginError({ code: 'cloud_credential_missing' });
            }
            const { invokeHostedGscCredential } = await import('@happier-dev/plugins-seo/hosted');
            const client = readGscOAuthWebClient(env);
            const acquired = await acquireHostedQualifiedCredential({
                ownerAccountId: grant.value.ownerAccountId, ref, jobId: job.jobId ?? randomUUID(), signal,
                invoke: value => invokeHostedGscCredential({ ...value,
                    ...(client ? { exchangeConfidentialOAuth: async ({ clientId, grant: oauthGrant }, options) => {
                        if (client.clientId !== clientId) throw new PluginError({ code: 'reconnect_required' });
                        return exchangeGscOAuthGrant({ client, grant: oauthGrant, fetcher: globalThis.fetch,
                            signal: options?.signal ?? signal });
                    } } : {}),
                }),
            });
            if (!acquired.ok) throw new PluginError({ code: acquired.error });
            accessToken = acquired.value;
        } else {
            const credential = parseHostedGscCredential(grant.value.secretValue);
            if (credential.kind === 'oauth') throw new PluginError({ code: 'reauth_required' });
            accessToken = await exchangeGscServiceAccountToken({ ...credential,
                http: createFetchPluginHttpRuntime(globalThis.fetch), signal });
        }
        const value = await entry.execute(parsed.data, accessToken, signal, latestFinalDate);
        signal.throwIfAborted();
        const syncedAt = Date.now();
        const rows = [
            { kind: 'site' as const, id: `gsc-sync-state:${job.gscProperty}`,
                value: { property: job.gscProperty, latestFinalDate: value.latestFinalDate, syncedAt } },
            ...value.daily.map(({ keys, ...metrics }) => {
                const date = keys[0]!; // The hosted parser requires exactly one date key.
                return { kind: 'gscDay' as const,
                    id: `${job.gscProperty}:${date}`, value: { property: job.gscProperty, date, syncedAt, ...metrics } };
            }),
            ...(['query', 'page'] as const).flatMap(dimension => value[dimension === 'query' ? 'queries' : 'pages']
                .map(({ keys, ...metrics }) => {
                    const key = keys[0]!; // The hosted parser requires exactly one dimension key.
                    return { kind: 'gscDimension' as const,
                        id: JSON.stringify([job.gscProperty, dimension, key]),
                        value: { property: job.gscProperty, dimension, key, windowStart: value.windowStart,
                            windowEnd: value.windowEnd, syncedAt, ...metrics } };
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
            ...reservation.bucket, accountId: job.requesterAccountId,
            reservedDelta: 1, settledDelta: settled,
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
        const startedAt = Date.now();
        const value = await entry.execute(parsed.data, signal, total => { used = total; });
        signal.throwIfAborted();
        const finishedAt = Date.now();
        const rows: GrowthRow[] = [{
            kind: 'crawl', id: job.crawlId,
            value: {
                header: { servingUrl: parsed.data.baseUrl, trigger: 'manual', environmentId: null,
                    deploymentId: null, receiptRevision: null, deploymentObservedAt: null, commitSha: null,
                    startedAt, finishedAt },
                summary: {
                    state: value.state, failureCode: value.failureCode, discovery: value.discovery,
                    sitemapStatus: value.sitemapStatus, truncated: value.truncated, pagesTotal: value.pages.length,
                    robots: value.robots, llms: value.llms,
                },
            },
        }, ...value.pages.map(page => growthRowSchema.parse({
            kind: 'crawlPage', id: JSON.stringify([job.crawlId, page.url]),
            value: { crawlId: job.crawlId, page: JSON.parse(JSON.stringify(page)) as unknown },
        })), ...[...value.links].flatMap(([sourceUrl, targets]) => targets.map(targetUrl => ({
            kind: 'crawlLink' as const, id: JSON.stringify([job.crawlId, sourceUrl, targetUrl]),
            value: { crawlId: job.crawlId, sourceUrl, targetUrl },
        })))];
        const written = await store.writeCrawlRows(job.siteId, placement.revision, job.crawlId, rows);
        result = written.ok ? { ok: true, value } : written;
    } catch (error) {
        result = growthFailure(error, signal);
    }
    try {
        await inTx(tx => settleHostedUsageBucketInTx(tx, {
            ...reservation.bucket, accountId: job.requesterAccountId,
            reservedDelta: parsed.data.maxPages, settledDelta: used,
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
