import { AUTOMATION_SHARED_CHART_CHECK_NOTICE_FAILED, DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND } from '@happier-dev/protocol/automations/automationApiV3';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS } from '@happier-dev/protocol/auth/accountDirectory';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import type { WorkflowCheckToldNoticeV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { randomUUID } from 'node:crypto';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import type { HostedGscSyncBasis } from '@happier-dev/plugins-seo/hosted';

import { CLOUD_AUTOMATION_LEASE_MS, claimNextCloudAutomationRun, heartbeatCloudAutomationRun,
    readActiveCloudDataViewLeaseInTx, readHostedDataViewDeliveryForClaim, readNextCloudAutomationRunDeadline, retainCloudSocialPublicationReceipt,
    settleCloudAutomationRun, startCloudAutomationRun,
    type CloudAutomationClaim, type CloudAutomationRunOutcome } from '@/app/automations/automationCloudClaimService';
import type { CloudGrowthAttempt } from '@/app/automations/automationCloudGrowthUsage';
import type { GscSnapshot } from '@/app/growth/growthStore';
import type { GrowthWorkerSecretPurpose } from '@/app/account/savedSecrets/admittedSecretUse';
import type { startHostedGrowthMediaDelivery } from '@/app/growth/hostedGrowthMediaDelivery';
import type { selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';
import type { executeClaimedScheduledSocial } from './hostedScheduledSocialExecution';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';
import { subscribeHomeWorkerWake } from './homeWorkerWake';
import { resolveEqualJitterRetryDelayMs } from './retryBackoff';
import { db } from '@/storage/db';
import { tellSharedChartCheckRecipients } from '@/app/automations/sharedChartCheckNotices';

type GscSyncClaim = Extract<CloudAutomationClaim, { jobKind: 'gsc_sync' }>;

type GrowthFailure = Readonly<{ ok: false; error: string }>;
type GscSyncEntry = ReturnType<typeof selectVerifiedCloudGrowthJob<'gsc_sync'>>;
type GscSyncResult = Readonly<{ ok: true; value: Awaited<ReturnType<GscSyncEntry['execute']>> }> | GrowthFailure;
type SocialPublishJob = Readonly<{
    claim: Extract<CloudAutomationClaim, { jobKind: 'social_publish' }>;
    workerId: string;
    signal: AbortSignal;
    occurrenceSignal: AbortSignal;
    reportScheduledPublication?(published: boolean): void;
}>;
type SocialPublishResult = GrowthFailure | Readonly<{ ok: true; value: Awaited<ReturnType<typeof executeClaimedScheduledSocial>> }>;
type SocialOccurrenceOutcome = ({ kind: 'succeeded' } | { kind: 'failed' | 'outcome_uncertain'; errorCode: string })
    & { retainedSocialPublication?: true };
let active: ReturnType<typeof createGrowthWorker> | undefined;

function growthFailure(error: unknown, signal: AbortSignal) {
    return {
        ok: false,
        error: isPluginError(error) ? error.code : signal.aborted ? 'growth_job_cancelled' : 'growth_execution_failed',
    } as const;
}

function socialOccurrenceOutcome(result: SocialPublishResult, recovering: boolean): SocialOccurrenceOutcome {
    if (result.ok) {
        return result.value.status === 'published' ? { kind: 'succeeded' }
            : { kind: 'outcome_uncertain', errorCode: result.value.status === 'partial' ? 'social_partial' : 'social_outcome_unknown' };
    }
    return {
        kind: (recovering && result.error !== 'verified_unsent')
            || result.error === 'growth_execution_failed' || result.error === 'growth_job_cancelled'
            || result.error === 'social_partial' || result.error === 'cloud_effect_outcome_unknown'
            || result.error === 'broker_operation_outcome_uncertain'
            ? 'outcome_uncertain' : 'failed',
        errorCode: result.error,
    };
}

async function growthPurpose(value: string): Promise<GrowthWorkerSecretPurpose | null> {
    const { HostedWorkerSecretPurposeV1Schema } = await import('@happier-dev/protocol/account/settings/savedSecretResourceContentSchemaV1');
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
    let growthMediaDeliveryPromise: Promise<ReturnType<typeof startHostedGrowthMediaDelivery>> | undefined;
    const getGrowthMediaDelivery = () => growthMediaDeliveryPromise ??= import('@/app/growth/hostedGrowthMediaDelivery')
        .then(({ startHostedGrowthMediaDelivery }) => startHostedGrowthMediaDelivery(env));
    const concurrency = readServerConfig(env, SERVER_CONFIG.HAPPIER_GROWTH_WORKER_CONCURRENCY);
    const controller = new AbortController();
    const running = new Set<Promise<unknown>>();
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
        const crawlProgress: { current: { attempt: CloudGrowthAttempt; usedPages: number; persistedPages: number } | null } = {
            current: null,
        };
        const heartbeat = async () => {
            if (signal.aborted) return;
            try {
                const progress = crawlProgress.current;
                if (progress && progress.usedPages > progress.persistedPages) {
                    const usedPages = progress.usedPages;
                    const { recordCloudSeoCrawlPageProgress } = await import('@/app/automations/automationCloudGrowthUsage');
                    if (!await recordCloudSeoCrawlPageProgress(progress.attempt, usedPages, signal)) {
                        occurrence.abort();
                        return;
                    }
                    progress.persistedPages = Math.max(progress.persistedPages, usedPages);
                }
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
            if (claim.jobKind === DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND) {
                const { executeHostedDeploymentVersionClose } = await import('@/app/deployments/deploymentVersionCloseService');
                await executeHostedDeploymentVersionClose(claim, { workerId, signal });
                return;
            }
            if (claim.jobKind === 'workflow_template') {
                const { executeCloudGrowthLearning } = await import('@/app/growth/verifiedCloudGrowthJobs');
                const identity = { runId: claim.runId, workerId, attempt: claim.attempt };
                const result = await executeCloudGrowthLearning({ occurrence: claim.occurrence,
                    requesterAccountId: claim.requesterAccountId, invokedAtMs: claim.causeScheduledFor, env, signal })
                    .then(output => ({ ok: true as const, output }), error => growthFailure(error, signal));
                if (signal.aborted) return;
                await settleCloudAutomationRun(result.ok
                    ? { ...identity, outcome: { kind: 'succeeded' }, workflowOutput: result.output }
                    : { ...identity, outcome: { kind: 'failed', errorCode: result.error } });
                return;
            }
            if (claim.jobKind === 'seo_crawl') {
                const [
                    { reconcileStoppedCloudSeoCrawlPages, recordCloudSeoCrawlPageProgress, reserveCloudGrowthOccurrenceUsage },
                    { selectVerifiedCloudGrowthJob },
                ] = await Promise.all([
                    import('@/app/automations/automationCloudGrowthUsage'),
                    import('@/app/growth/verifiedCloudGrowthJobs'),
                ]);
                const attempt = { runId: claim.runId, accountId: claim.requesterAccountId, workerId, attempt: claim.attempt };
                const result = await run(signal, async attemptSignal => {
                    const reservation = await reserveCloudGrowthOccurrenceUsage(attempt, env, attemptSignal);
                    if (!reservation.ok) return reservation;
                    if (reservation.reservedPages === null) return { ok: false as const, error: 'invalid_input' };
                    crawlProgress.current = { attempt, usedPages: 0, persistedPages: 0 };
                    try {
                        const { baseUrl, maxPages, noSitemapPageLimit, indexNowKey } = claim.seoTarget;
                        const deployment = claim.deployment;
                        let commitSha: string | null = null;
                        if (deployment) {
                            const { readPlainDeploymentReceiptCommitInTx } = await import('@/app/deployments/deploymentStoredContent');
                            commitSha = await inReadSnapshot(tx =>
                                readPlainDeploymentReceiptCommitInTx(tx, attempt.accountId, deployment.deploymentId), { signal: attemptSignal });
                        }
                        const startedAt = Date.now();
                        const input = { kind: 'seo_crawl' as const, baseUrl, maxPages, noSitemapPageLimit };
                        const value = await selectVerifiedCloudGrowthJob('seo_crawl')
                            .execute(input, reservation.reservedPages, attemptSignal, total => {
                                const progress = crawlProgress.current;
                                if (progress) progress.usedPages = Math.max(progress.usedPages, total);
                            }, reservation.reserveMorePages);
                        attemptSignal.throwIfAborted();
                        const { cloudCrawlRows, createCrawlRecord } = await import('@happier-dev/plugins-seo/hosted');
                        const crawl = createCrawlRecord(claim.runId, {
                            servingUrl: baseUrl, trigger: deployment ? 'deploy' : claim.schedule ? 'schedule' : 'manual',
                            environmentId: deployment?.environmentId ?? null, deploymentId: deployment?.deploymentId ?? null,
                            receiptRevision: deployment?.receiptRevision ?? null, deploymentObservedAt: deployment?.observedAt ?? null,
                            commitSha, startedAt, finishedAt: Date.now(),
                        }, value);
                        return { ok: true as const, value, crawl, rows: cloudCrawlRows(crawl), indexNowKey };
                    } catch (error) {
                        return growthFailure(error, attemptSignal);
                    }
                });
                const progress = crawlProgress.current;
                if (progress && !signal.aborted && progress.usedPages > progress.persistedPages) {
                    try {
                        if (!await recordCloudSeoCrawlPageProgress(attempt, progress.usedPages, signal)) occurrence.abort();
                    } catch (error) {
                        if (!signal.aborted) throw error;
                    }
                }
                if (signal.aborted) {
                    if (progress) await reconcileStoppedCloudSeoCrawlPages(attempt, progress.usedPages);
                    return;
                }
                const deployment = claim.deployment;
                const indexNowKey = result.ok ? result.indexNowKey : null;
                const onCommitted = result.ok && deployment ? async () => {
                    const postCommitSignal = controller.signal;
                    if (postCommitSignal.aborted) return;
                    const retained = await (async () => {
                        try {
                            const [{ createHostedGrowthStore }, seo] = await Promise.all([
                                import('@/app/growth/growthStore'), import('@happier-dev/plugins-seo/hosted'),
                            ]);
                            const comparison = await seo.readHostedDeployComparison(claim.siteId, result.crawl,
                                createHostedGrowthStore(attempt.accountId), postCommitSignal);
                            return { comparison, projectNotice: seo.projectHostedCriticalRegressionNotice };
                        } catch (error) {
                            if (!postCommitSignal.aborted) warn({ module: 'growth-worker', runId: claim.runId,
                                errorName: error instanceof Error ? error.name : 'unknown' }, 'Could not compare the retained SEO crawl');
                            return null;
                        }
                    })();
                    if (!retained || postCommitSignal.aborted) return;
                    const { comparison, projectNotice } = retained;
                    const notify = async () => {
                        try {
                            const notice = projectNotice(comparison);
                            if (notice) await deliverGrowthNotice(attempt.accountId, claim.runId, postCommitSignal, notice);
                        } catch (error) {
                            if (postCommitSignal.aborted) return;
                            warn({ module: 'growth-worker', runId: claim.runId,
                                errorName: error instanceof Error ? error.name : 'unknown' }, 'Could not deliver critical SEO notice');
                        }
                    };
                    const indexNow = async () => {
                        if (!result.indexNowKey) return;
                        try {
                            const { publishHostedDeployIndexNow } = await import('@/app/growth/hostedIndexNow');
                            await publishHostedDeployIndexNow({ accountId: attempt.accountId, siteId: claim.siteId,
                                placementRevision: claim.placementRevision, deploymentId: deployment.deploymentId,
                                comparison, baseUrl: claim.seoTarget.baseUrl, key: result.indexNowKey,
                                signal: postCommitSignal });
                        } catch (error) {
                            if (postCommitSignal.aborted) return;
                            warn({ module: 'growth-worker', runId: claim.runId,
                                errorName: error instanceof Error ? error.name : 'unknown' }, 'Could not settle IndexNow receipt');
                        }
                    };
                    await Promise.all([notify(), indexNow()]);
                } : undefined;
                const settled = await settleCloudAutomationRun({ ...attempt, outcome: result.ok
                    ? result.value.state === 'succeeded' ? { kind: 'succeeded' }
                        : { kind: 'failed', errorCode: result.value.failureCode ?? 'growth_execution_failed' }
                    : { kind: 'failed', errorCode: result.error },
                ...(result.ok ? { growth: { kind: 'seo_crawl', placementRevision: claim.placementRevision, rows: result.rows, onCommitted } } : {}) });
                if (!settled && progress) await reconcileStoppedCloudSeoCrawlPages(attempt, progress.usedPages);
                return;
            }
            if (claim.jobKind === 'gsc_sync') {
                const result = await run(signal, attemptSignal => executeGscSync(claim, env, attemptSignal,
                    { runId: claim.runId, accountId: claim.requesterAccountId, workerId, attempt: claim.attempt }));
                if (signal.aborted) return;
                await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                    outcome: result.ok
                        ? { kind: 'succeeded' }
                        : { kind: 'failed', errorCode: result.error },
                    ...(result.ok ? { growth: { kind: 'gsc_sync', placementRevision: result.placementRevision,
                        snapshot: result.snapshot,
                        onCommitted: async () => {
                            const { projectSearchDecayNotice } = await import('@happier-dev/plugins-seo/hosted');
                            const notice = projectSearchDecayNotice(claim.siteId, result.decay);
                            if (notice) await deliverGrowthNotice(claim.requesterAccountId, claim.runId, signal, notice);
                            if (result.decay?.kind === 'unavailable' && !signal.aborted) {
                                warn({ module: 'growth-worker', runId: claim.runId, errorCode: result.decay.code },
                                    'Could not compare finalized Search Console clicks');
                            }
                        },
                    } } : {}),
                });
                return;
            }
            if (claim.jobKind === 'data_view_run') {
                const [view, delivery] = await Promise.all([
                    db.dataView.findFirst({
                        where: { id: claim.dataViewId, accountId: claim.requesterAccountId },
                        select: {
                            id: true,
                            accountId: true,
                            viewArtifactId: true,
                            revision: true,
                            invalidatedAt: true,
                            sourceKind: true,
                            rowLimit: true,
                            outputBytesLimit: true,
                        },
                    }),
                    readHostedDataViewDeliveryForClaim({ claim, workerId }),
                ]);
                if (!view || view.invalidatedAt || view.revision !== claim.dataViewRevision) {
                    await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                        outcome: { kind: 'failed', errorCode: 'data_view_revision_invalidated' } });
                    return;
                }
                if (signal.aborted) return;
                if (delivery.kind === 'refused') {
                    await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                        outcome: { kind: 'failed', errorCode: delivery.code } });
                    return;
                }
                const tellAfterOwnerNotice = async (outcome: CloudAutomationRunOutcome): Promise<CloudAutomationRunOutcome> => {
                    if (outcome.kind !== 'succeeded' || outcome.deliveryOutcome !== 'delivered'
                        || !outcome.alertObservation || signal.aborted) return outcome;
                    try {
                        if (await readActiveCloudDataViewLeaseInTx(db, { claim, workerId, now: new Date() })) {
                            await tellSharedChartCheckRecipients({
                                automationId: claim.automationId, triggerId: claim.triggerId, occurrenceId: claim.runId,
                                occurredAtMs: claim.causeScheduledFor, expectedChartArtifactId: view.viewArtifactId,
                                kind: outcome.alertObservation.signal === 'recovered' ? 'recovered' : 'noticed',
                            });
                        }
                        return outcome;
                    } catch {
                        warn({ module: 'growth-worker', runId: claim.runId, code: AUTOMATION_SHARED_CHART_CHECK_NOTICE_FAILED },
                            'Shared Chart Check notice failed');
                        return { ...outcome, errorCode: outcome.errorCode ?? AUTOMATION_SHARED_CHART_CHECK_NOTICE_FAILED };
                    }
                };
                if (delivery.kind === 'broker') {
                    const { runBrokerHostedDataViewDelivery } = await import('@/app/dataViews/runBrokerHostedDataViewDelivery');
                    const result = await runBrokerHostedDataViewDelivery(claim, delivery, env, signal);
                    if (signal.aborted) return;
                    if (result.cleanupCode) {
                        warn({ module: 'growth-worker', runId: claim.runId, code: result.cleanupCode },
                            'Data View cleanup failed');
                    }
                    let outcome = result.outcome;
                    const observed = outcome.alertObservation;
                    const noticeKind = result.privateAlertDecision;
                    const crossingTimes = result.privateAlertCrossings;
                    const notices = [...delivery.inboxOwed];
                    if (observed && (noticeKind === 'deliver' || noticeKind === 'deliverRecovery')) {
                        notices.push({
                            originRunId: claim.runId,
                            kind: noticeKind,
                            time: crossingTimes?.at(-1) ?? observed.lastObservedPeriodTo,
                            facts: result.privateAlertFacts,
                            metricCurve: result.privateAlertMetricCurve,
                        });
                    }
                    if (result.privateAlertMissingUpdatesSince !== undefined) {
                        notices.push({ originRunId: claim.runId, kind: 'missingUpdates', time: result.privateAlertMissingUpdatesSince });
                    }
                    const inboxOwed: typeof notices = [];
                    const attempted = new Set<string>();
                    const inboxErrorCode = 'hosted_data_view_alert_inbox_not_delivered';
                    let inboxRefused = false;
                    let phoneFailed = false;
                    let delivered = false;
                    const toldByRunId = new Map<string, true | WorkflowCheckToldNoticeV1>();
                    let numericDelivered = result.privateAlertChannelDelivered === true;
                    for (const effect of notices) {
                        const key = `${effect.kind}:${effect.time}`;
                        if (attempted.has(key)) continue;
                        attempted.add(key);
                        if (signal.aborted) return;
                        const { publishHomeDataViewNotice } = await import('./homeMonitorNotices');
                        const notice = await publishHomeDataViewNotice({
                            accountId: claim.requesterAccountId, automationId: claim.automationId, triggerId: claim.triggerId,
                            runId: claim.runId, artifactId: view.viewArtifactId, revision: view.revision,
                            plainName: delivery.plainName, ...effect,
                        });
                        if (notice.kind === 'inbox_retry' || notice.kind === 'inbox_refused') {
                            inboxOwed.push(effect);
                            inboxRefused = true;
                        } else if (notice.kind === 'delivered' || notice.kind === 'phone_failed') {
                            delivered = true;
                            numericDelivered ||= effect.kind !== 'missingUpdates';
                            phoneFailed ||= notice.kind === 'phone_failed';
                            if (!toldByRunId.has(effect.originRunId)) toldByRunId.set(effect.originRunId, notice.told);
                        }
                    }
                    const told = toldByRunId.get(claim.runId) ?? false;
                    toldByRunId.delete(claim.runId);
                    const alertObservation = observed ?? (notices.length > 0 ? delivery.previousObservation ?? undefined : undefined);
                    if (alertObservation) {
                        outcome = { ...outcome, alertObservation: numericDelivered
                            ? { ...alertObservation, lastDeliveredAt: Date.now() } : alertObservation };
                    }
                    if (outcome.kind === 'succeeded') {
                        if (inboxRefused && !delivered && !result.privateAlertChannelDelivered) {
                            outcome = { kind: 'failed', errorCode: inboxErrorCode, alertObservation: outcome.alertObservation };
                        } else {
                            outcome = { ...outcome,
                                deliveryOutcome: delivered ? 'delivered' : outcome.deliveryOutcome,
                                errorCode: inboxRefused ? inboxErrorCode : outcome.errorCode
                                    ?? (phoneFailed ? 'hosted_data_view_alert_phone_not_delivered' : undefined) };
                        }
                    }
                    if (noticeKind === 'deliver' || noticeKind === 'deliverRecovery') {
                        outcome = await tellAfterOwnerNotice(outcome);
                    }
                    if (!signal.aborted) await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                        outcome, projection: result.projection,
                        reading: result.reading && { ...result.reading, told }, sealedReading: result.sealedReading,
                        investigationPeriod: result.investigationPeriod, dataViewInboxOwed: inboxOwed,
                        dataViewInboxOwedPermission: delivery.pin.permission, dataViewInboxTold: toldByRunId });
                    return;
                }
                if (view.sourceKind === 'broker_delivery') {
                    await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                        outcome: { kind: 'failed', errorCode: 'data_view_rearm_required' } });
                    return;
                }
                if (delivery.kind === 'ready' && delivery.retry) {
                    let outcome;
                    if (delivery.intent === 'alert') {
                        const { runArmedHostedDataViewAlert } = await import('./hostedWorkerExecution');
                        outcome = await runArmedHostedDataViewAlert({ claim, workerId, alert: delivery, signal });
                    } else {
                        const [{ readHostedDataViewReport }, { runArmedHostedDataViewDigest }] = await Promise.all([
                            import('@/app/dataViews/hostedDataViewReport'),
                            import('./hostedWorkerExecution'),
                        ]);
                        const report = readHostedDataViewReport(view, new Uint8Array(delivery.retry));
                        outcome = report ? await runArmedHostedDataViewDigest({ claim, workerId, digest: delivery, report, signal })
                            : { kind: 'failed' as const, errorCode: 'data_view_result_unavailable' };
                    }
                    if (!signal.aborted) await settleCloudAutomationRun({
                        runId: claim.runId, workerId, attempt: claim.attempt, outcome: await tellAfterOwnerNotice(outcome),
                    });
                    return;
                }
                if (delivery.kind === 'ready' && delivery.recoverCustody && claim.attempt > 1) {
                    const { recoverUnpreparedHostedDataViewDelivery } = await import('./hostedWorkerExecution');
                    const outcome = await recoverUnpreparedHostedDataViewDelivery({ claim, workerId, signal, delivery });
                    if (signal.aborted) return;
                    if (outcome) {
                        await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt, outcome });
                        return;
                    }
                }
                const source = await db.dataView.findFirst({
                    where: { id: view.id, accountId: view.accountId, revision: claim.dataViewRevision, invalidatedAt: null },
                    select: { hostedSourceCiphertext: true },
                });
                if (!source) {
                    await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                        outcome: { kind: 'failed', errorCode: 'data_view_revision_invalidated' } });
                    return;
                }
                if (signal.aborted) return;
                const { runPrivateHostedDataView } = await import('@/app/dataViews/runPrivateHostedDataView');
                const result = await runPrivateHostedDataView(
                    { ...view, hostedSourceCiphertext: source.hostedSourceCiphertext },
                    claim,
                    env,
                    signal,
                    delivery.kind === 'ready' && delivery.intent === 'digest',
                );
                if (signal.aborted) return;
                const cleanupCode = result.cleanupCode;
                if (cleanupCode) {
                    warn({ module: 'growth-worker', runId: claim.runId, code: cleanupCode },
                        'Data View cleanup failed');
                }
                let outcome;
                const projection: Parameters<typeof settleCloudAutomationRun>[0]['projection'] = result.ok
                    ? { ciphertext: result.projectionCiphertext, rowCount: result.rowCount } : undefined;
                if (!result.ok) {
                    outcome = { kind: result.code === 'broker_operation_outcome_uncertain' ? 'outcome_uncertain' as const : 'failed' as const,
                        errorCode: result.code };
                } else if (delivery.kind === 'ready' && delivery.intent === 'alert') {
                    const { runArmedHostedDataViewAlert } = await import('./hostedWorkerExecution');
                    outcome = await runArmedHostedDataViewAlert({ claim, workerId, alert: delivery, series: result.metricSeries, signal });
                } else if (delivery.kind === 'ready') {
                    if (result.reportSnapshot) {
                        const { runArmedHostedDataViewDigest } = await import('./hostedWorkerExecution');
                        outcome = await runArmedHostedDataViewDigest({
                            claim, workerId, digest: delivery, report: result.reportSnapshot, signal, projection,
                        });
                    } else {
                        outcome = { kind: 'failed' as const, errorCode: 'data_view_result_unavailable' };
                    }
                } else {
                    outcome = { kind: 'succeeded' as const };
                }
                if (signal.aborted) return;
                const delivered = await tellAfterOwnerNotice(outcome);
                await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                    outcome: delivered.kind === 'succeeded' && cleanupCode
                        ? { ...delivered, errorCode: delivered.errorCode ?? cleanupCode } : delivered,
                    projection,
                });
                return;
            }
            const publication: { broker?: boolean } = {};
            const result = await worker.publish({ claim, workerId, signal, occurrenceSignal: occurrence.signal,
                reportScheduledPublication: published => { publication.broker = published; },
            });
            const settled = !signal.aborted && result && await settleCloudAutomationRun({
                runId: claim.runId, workerId, attempt: claim.attempt,
                outcome: 'ok' in result ? socialOccurrenceOutcome(result, claim.recoveryOnly === true) : result,
                socialPublicationUsage: publication.broker === true ? 'used'
                    : publication.broker === false || 'retainedSocialPublication' in result ? 'unused' : undefined,
            });
            if (!settled && publication.broker !== undefined) {
                const { reconcileStoppedCloudSocialPublication } = await import('@/app/automations/automationCloudGrowthUsage');
                await reconcileStoppedCloudSocialPublication({
                    runId: claim.runId, accountId: claim.requesterAccountId, workerId, attempt: claim.attempt,
                }, publication.broker);
            }
        } finally {
            cancelHeartbeat?.();
            if (activeOccurrences.get(claim.runId) === occurrence) activeOccurrences.delete(claim.runId);
        }
    }

    async function drainDue(): Promise<void> {
        do {
            dirty = false;
            while (!controller.signal.aborted) {
                if (dueJobs.size >= concurrency) return;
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
        publish: ({ claim, workerId, signal, occurrenceSignal, reportScheduledPublication }: SocialPublishJob) =>
            run<SocialOccurrenceOutcome | { kind: 'retry'; dueAt: number } | GrowthFailure | undefined>(AbortSignal.any([signal, occurrenceSignal]), async attemptSignal => {
                if (!claim.recoveryOnly || claim.replayingBroker) {
                    const { reserveCloudGrowthOccurrenceUsage } = await import('@/app/automations/automationCloudGrowthUsage');
                    const reservation = await reserveCloudGrowthOccurrenceUsage({
                        runId: claim.runId, accountId: claim.requesterAccountId, workerId, attempt: claim.attempt,
                    }, env, attemptSignal);
                    if (!reservation.ok) return reservation;
                }
                try {
                    const [
                        { executeClaimedScheduledSocial, executeBrokerScheduledSocialIfPinned },
                        { createHostedGrowthStore },
                        { acquireHostedSocialCredential },
                        { issueGrowthMediaDeliveryGrant, acquireMediaBody },
                    ] = await Promise.all([
                        import('./hostedScheduledSocialExecution'),
                        import('@/app/growth/growthStore'),
                        import('@/app/growth/hostedSocialCredential'),
                        getGrowthMediaDelivery(),
                    ]);
                    const postIds = [claim.scheduledPostId, ...(claim.additionalScheduledPostIds ?? [])];
                    const posts = await createHostedGrowthStore(claim.requesterAccountId)
                        .readScheduledSocialPosts(postIds, { siteId: claim.siteId, teamId: claim.teamId });
                    const retainReceipt = (postId: string, publication: unknown) => retainCloudSocialPublicationReceipt({
                        requesterAccountId: claim.requesterAccountId, runId: claim.runId, workerId, attempt: claim.attempt,
                        publication, ...(claim.additionalScheduledPostIds ? { postId } : {}),
                    });
                    const brokerResults = await executeBrokerScheduledSocialIfPinned({
                        claim, env, signal: attemptSignal, occurrenceSignal, issueGrowthMediaDeliveryGrant, acquireMediaBody,
                        postIds, posts, retainReceipt, reportScheduledPublication, workerSignal: controller.signal,
                    }).catch((error: unknown) => {
                        if (!isPluginError(error) || error.code !== 'not_due') throw error;
                        return 'not_due' as const;
                    });
                    if (brokerResults === 'not_due') {
                        return { kind: 'retry', dueAt: Date.now() + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS };
                    }
                    const group: { outcome: SocialOccurrenceOutcome; publication: 'none' | 'retained' | 'fresh' } = {
                        outcome: { kind: 'succeeded' }, publication: 'none',
                    };
                    const addOutcome = (settled: SocialOccurrenceOutcome, retained = false) => {
                        if (settled.kind === 'succeeded' && group.publication !== 'fresh') {
                            group.publication = retained ? 'retained' : 'fresh';
                        }
                        if (group.outcome.kind === 'succeeded' || settled.kind === 'outcome_uncertain' && group.outcome.kind !== 'outcome_uncertain') {
                            group.outcome = settled;
                        }
                    };
                    if (brokerResults) {
                        for (const result of brokerResults) {
                            if (result.status === 'failed') {
                                addOutcome(socialOccurrenceOutcome({ ok: false, error: result.code }, claim.recoveryOnly === true));
                            } else if (result.status === 'published') {
                                addOutcome({ kind: 'succeeded' });
                            } else {
                                addOutcome({ kind: 'outcome_uncertain', errorCode: result.status === 'partial' ? 'social_partial' : 'social_outcome_unknown' });
                            }
                        }
                    } else {
                        for (const scheduledPostId of postIds) {
                            attemptSignal.throwIfAborted();
                            const result = await executeClaimedScheduledSocial({
                                claim: { ...claim, scheduledPostId }, env,
                                signal: attemptSignal,
                                saved: posts.get(scheduledPostId),
                                occurrenceSignal,
                                issueGrowthMediaDeliveryGrant,
                                acquireMediaBody,
                                async acquireGrant(row, purpose, acquisitionSignal) {
                                    const selectedPurpose = await growthPurpose(purpose);
                                    if (!selectedPurpose || !row.cloudCredential) throw new PluginError({ code: 'cloud_credential_missing' });
                                    const credential = await acquireHostedSocialCredential({
                                        requesterAccountId: claim.requesterAccountId,
                                        expectedTeamId: row.teamId ?? null,
                                        expectedAccountRef: row.account,
                                        resourceId: row.cloudCredential.resourceId,
                                        purpose: selectedPurpose,
                                        jobId: claim.runId,
                                        expiresAt: new Date(Date.now() + CLOUD_AUTOMATION_LEASE_MS),
                                        signal: acquisitionSignal,
                                    });
                                    if (!credential.ok) throw new PluginError({ code: credential.error });
                                    return credential.value.grant;
                                },
                            }).then(value => ({ ok: true as const, value }), error => growthFailure(error, attemptSignal));
                            if (result.ok && result.value.status === 'cancelled') continue;
                            if (result.ok && 'historyError' in result.value && !await retainReceipt(scheduledPostId, result.value)) return;
                            addOutcome(socialOccurrenceOutcome(result, claim.recoveryOnly === true),
                                result.ok && 'retained' in result.value);
                        }
                    }
                    if (brokerResults?.length && brokerResults.every(result => 'retained' in result && result.retained)) {
                        return { ...group.outcome, retainedSocialPublication: true };
                    }
                    const outcome = group.publication !== 'none' && group.outcome.kind === 'failed'
                        ? { kind: 'outcome_uncertain' as const, errorCode: 'social_partial' } : group.outcome;
                    // A replacement attempt can read a retained publication from this same Run.
                    if (claim.attempt === 1 && group.publication === 'retained' && group.outcome.kind !== 'outcome_uncertain') {
                        return { ...outcome, retainedSocialPublication: true };
                    }
                    return outcome;
                } catch (error) {
                    return growthFailure(error, attemptSignal);
                } finally {
                    const mediaDelivery = await growthMediaDeliveryPromise?.catch(() => undefined);
                    await mediaDelivery?.revokeOccurrenceMediaDeliveryGrants(occurrenceSignal);
                }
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

async function deliverGrowthNotice(accountId: string, runId: string, signal: AbortSignal,
    notice: Readonly<{ itemId: string; type: 'update'; title: string; body: string }>) {
    if (signal.aborted) return;
    try {
        const [{ writeAccountNotice }, { SEO_PLUGIN_ID }] = await Promise.all([
            import('@/app/activity/writeAccountNotice'), import('@happier-dev/seo-protocol/v1'),
        ]);
        await writeAccountNotice({
            accountId, title: notice.title, logModule: 'growth-worker',
            body: { v: 1, source: { kind: 'plugin', pluginId: SEO_PLUGIN_ID, itemId: notice.itemId },
                type: notice.type, resolved: false, body: notice.body },
        });
    } catch (error) {
        if (!signal.aborted) warn({ module: 'growth-worker', runId,
            errorName: error instanceof Error ? error.name : 'unknown' }, 'Could not deliver SEO notice');
    }
}

/** Execute one consented Search Console sync for the requester's Cloud site. */
async function executeGscSync(claim: GscSyncClaim, env: NodeJS.ProcessEnv, signal: AbortSignal,
    attempt: CloudGrowthAttempt): Promise<GrowthFailure | Readonly<{
        ok: true; placementRevision: number; snapshot: GscSnapshot;
        decay: Awaited<ReturnType<GscSyncEntry['execute']>>['decay'];
    }>> {
    const target = claim.gscTarget;
    if (!target) return { ok: false, error: 'invalid_input' };
    const { siteId, requesterAccountId } = claim;
    const { gscProperty, secret, broker } = target;
    if (!broker && (!secret || secret.issuer === 'private_broker' || isHappierCloudCredentialDeployment(env))) {
        return { ok: false, error: 'gsc_rearm_required' };
    }
    const [{ createHostedGrowthStore }, { reserveCloudGrowthOccurrenceUsage }, { selectVerifiedCloudGrowthJob }] = await Promise.all([
        import('@/app/growth/growthStore'),
        import('@/app/automations/automationCloudGrowthUsage'),
        import('@/app/growth/verifiedCloudGrowthJobs'),
    ]);
    const entry = selectVerifiedCloudGrowthJob('gsc_sync');
    const store = createHostedGrowthStore(requesterAccountId);
    const placement = await store.readPlacement(siteId);
    if (placement?.placement.kind !== 'cloud') return { ok: false, error: 'placement_conflict' };
    let sync: (basis: HostedGscSyncBasis) => Promise<GscSyncResult>;
    if (broker) {
        sync = basis => runBrokerGscSync(claim, target, broker, env, signal, basis);
    } else {
        const parsed = entry.input.safeParse({ kind: 'gsc_sync', gscProperty, secret });
        if (!parsed.success) return { ok: false, error: 'invalid_input' };
        const grant = await readHomeGscCredential(claim, parsed.data.secret);
        if (!grant.ok) return grant;
        sync = basis => runHomeGscSync(entry, parsed.data, target.connectedAccountId, grant.value, attempt.runId, env, signal, basis);
    }
    const reservation = await reserveCloudGrowthOccurrenceUsage(attempt, env, signal);
    if (!reservation.ok) return reservation;
    try {
        signal.throwIfAborted();
        const { queryPageDimensions, readHostedGscSyncBasis } = await import('@happier-dev/plugins-seo/hosted');
        const basis = await readHostedGscSyncBasis({ listSiteRows: store.listSiteRows }, siteId, gscProperty, Date.now(), signal);
        const result = await sync(basis);
        if (!result.ok) return result;
        const { value } = result;
        signal.throwIfAborted();
        const snapshot: GscSnapshot = {
            property: gscProperty, window: { windowStart: value.windowStart, windowEnd: value.windowEnd },
            latestFinalDate: value.latestFinalDate, syncedAt: Date.now(),
            daily: value.daily.map(({ keys, ...metrics }) => ({ date: keys[0]!, ...metrics })),
            // The hosted parser requires exactly one key per row for all three dimensions.
            dimensions: [
                ...value.queries.map(({ keys, ...metrics }) => ({ dimension: 'query' as const, key: keys[0]!, ...metrics })),
                ...value.pages.map(({ keys, ...metrics }) => ({ dimension: 'page' as const, key: keys[0]!, ...metrics })),
            ],
            queryPages: value.queryPages === undefined ? undefined
                : queryPageDimensions(value.queryPages, value.windowStart, value.windowEnd),
            deployPages: value.deployPages?.map(({ windowStart, windowEnd, pages }) => ({
                window: { windowStart, windowEnd }, pages: pages.map(({ keys, ...metrics }) => ({ key: keys[0]!, ...metrics })),
            })),
        };
        return { ok: true, placementRevision: placement.revision, snapshot, decay: value.decay };
    } catch (error) {
        return growthFailure(error, signal);
    }
}

type GscTarget = NonNullable<GscSyncClaim['gscTarget']>;

async function readHomeGscCredential(claim: GscSyncClaim, { resourceId }: NonNullable<GscTarget['secret']>) {
    const [{ mintGrowthWorkerSecretUseInTx }, { readHostedWorkerMaterialInTx }] = await Promise.all([
        import('@/app/account/savedSecrets/admittedSecretUse'),
        import('@/app/account/savedSecrets/savedSecretResourceService'),
    ]);
    return inTx(async tx => {
        const minted = await mintGrowthWorkerSecretUseInTx(tx, {
            requesterAccountId: claim.requesterAccountId, resourceId, purpose: 'growth_gsc_sync', jobId: claim.runId,
            expiresAt: new Date(Date.now() + 30_000),
        });
        return minted.ok ? readHostedWorkerMaterialInTx(tx, minted.value) : minted;
    });
}

type HomeGscMaterial = Extract<Awaited<ReturnType<typeof readHomeGscCredential>>, { ok: true }>['value'];

async function runHomeGscSync(entry: GscSyncEntry, job: Parameters<GscSyncEntry['execute']>[0],
    connectedAccountId: string, material: HomeGscMaterial, runId: string, env: NodeJS.ProcessEnv,
    signal: AbortSignal, basis: HostedGscSyncBasis): Promise<GscSyncResult> {
    const [{ exchangeGscServiceAccountToken, parseHostedGscCredential }, { createFetchPluginHttpRuntime }] = await Promise.all([
        import('@happier-dev/plugins-seo/hosted'),
        import('@happier-dev/cli-common/plugins/http'),
    ]);
    let accessToken: string;
    if ('ref' in material) {
        const [{ gscServiceRef }, { exchangeGscOAuthGrant, readGscOAuthWebClient }, { acquireHostedQualifiedCredential }, { readHomeEffectiveEnv }] = await Promise.all([
            import('@happier-dev/plugins-seo/identity'),
            import('@/app/growth/gscOAuth'),
            import('@/app/account/connectedAccounts/hostedQualifiedConnectedAccount'),
            import('@/app/features/catalog/serverFeatureGate'),
        ]);
        const ref = material.ref;
        if (ref.service.pluginId !== gscServiceRef.pluginId || ref.service.localId !== gscServiceRef.localId
            || ref.accountId !== connectedAccountId) {
            throw new PluginError({ code: 'cloud_credential_missing' });
        }
        const { invokeHostedGscCredential } = await import('@happier-dev/plugins-seo/hosted');
        const client = readGscOAuthWebClient(await readHomeEffectiveEnv({ env }));
        const acquired = await acquireHostedQualifiedCredential({
            ownerAccountId: material.ownerAccountId, ref, jobId: runId,
            refreshOwnerId: `hosted-growth:${runId}`, signal,
            materialize: async value => {
                const material = await invokeHostedGscCredential({ ...value, operation: 'materialize' });
                return typeof material === 'string' ? material : null;
            },
            refresh: async value => {
                const result = await invokeHostedGscCredential({
                    ...value, operation: 'refresh',
                    stagedCredentials: (key, credential) => value.stagedCredentials.set(key, credential),
                    ...(client ? { exchangeConfidentialOAuth: async ({ clientId, grant: oauthGrant }, options) => {
                        if (client.clientId !== clientId) throw new PluginError({ code: 'reconnect_required' });
                        return exchangeGscOAuthGrant({ client, grant: oauthGrant, fetcher: globalThis.fetch,
                            signal: options?.signal ?? signal });
                    } } : {}),
                });
                if (typeof result === 'string') throw new Error('Connected Account refresh returned material instead of a health result');
                return result;
            },
        });
        if (!acquired.ok) throw new PluginError({ code: acquired.error });
        accessToken = acquired.value;
    } else {
        const credential = parseHostedGscCredential(material.secretValue);
        if (credential.kind === 'oauth') throw new PluginError({ code: 'reauth_required' });
        accessToken = await exchangeGscServiceAccountToken({ ...credential,
            http: createFetchPluginHttpRuntime(globalThis.fetch), signal });
    }
    return { ok: true, value: await entry.execute(job, accessToken, signal, basis) };
}

async function runBrokerGscSync(claim: GscSyncClaim, target: GscTarget, broker: NonNullable<GscTarget['broker']>,
    env: NodeJS.ProcessEnv, signal: AbortSignal,
    { latestFinalDate, deployDays, coveredDeployPageStarts }: HostedGscSyncBasis): Promise<GscSyncResult> {
    const [{ readCurrentServerIdentityId }, { submitPrivateBrokerRequest }, { hostedGscSyncSnapshotSchema },
        { SEO_ACTION_IDS, seoActionId }, { BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema }, { BrokerScheduledJobV1Schema }] = await Promise.all([
        import('@/app/serverIdentity/serverIdentity'),
        import('@/app/deployments/privateBroker/submitPrivateBrokerOperation'),
        import('@happier-dev/plugins-seo/hosted'),
        import('@happier-dev/plugins-seo/identity'),
        import('@happier-dev/protocol/broker/brokerJobV1'),
        import('@happier-dev/protocol/broker/brokerPermissionV1'),
    ]);
    const homeId = await readCurrentServerIdentityId(env);
    if (!homeId) return { ok: false, error: 'broker_operation_unavailable' };
    const input = BrokerScheduledJobV1Schema.parse({
        occurrence: { v: 1, brokerId: broker.brokerId, homeId, kind: 'schedule', permission: broker.permission,
            ownerAccountId: claim.requesterAccountId, actionId: seoActionId(SEO_ACTION_IDS.gscSync), scheduledFor: claim.causeScheduledFor },
        input: { property: target.gscProperty, accountId: target.connectedAccountId },
        runtime: {
            ...(latestFinalDate ? { latestFinalDate } : {}),
            ...(deployDays.length ? { deployDays, coveredDeployPageStarts } : {}),
        },
    });
    const answer = await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, input, BrokerJobSuccessV1Schema, signal, env);
    if (!answer.ok) return { ok: false, error: answer.errorCode ?? 'broker_operation_unavailable' };
    const snapshot = hostedGscSyncSnapshotSchema.safeParse(answer.result);
    return snapshot.success ? { ok: true, value: snapshot.data } : { ok: false, error: 'gsc_invalid_response' };
}
