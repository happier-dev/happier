import { db } from '@/storage/db';
import type { HostedDataViewDeliveryOutcome, Prisma } from '@prisma/client';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { z } from 'zod';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { resolveWorkerLeaseExpiresAt, workerLeaseActiveWhere, workerLeaseExpiredWhere } from '@/app/workers/workerLeaseContract';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { acquireSessionManagerHomeFenceInTx } from '@/app/session/follow/sessionManagerFence';
import { publishHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { disableAutomationInTx } from './automationCrudService';
import { admitHomeViewCheckCrossingInTx, readHomeViewCheckTriggerCandidatesInTx } from './automationEventAdmissionService';
import { homeViewCheckStartsSubjectKind } from './homeViewCheckTrigger';
import { HostedDataViewInboxNoticeSchema, type HostedDataViewInboxNotice } from '@/app/dataViews/hostedDataViewInboxNotice';
import { BrokerPermissionRefV1Schema, type BrokerPermissionRefV1 } from '@happier-dev/protocol/broker/brokerPermissionReferenceV1';
import { resolveArtifactPublicationAdmissionIntent } from '@/app/artifacts/artifactAccessService';
import { settleCloudWorkflowTemplateOutputInTx, type CloudWorkflowTemplateOutput } from '@/app/workflows/settleCloudWorkflowTemplateOutput';
import { CloudGrowthLearningOccurrenceSchema, isVerifiedCloudGrowthJobKind, readCloudSeoCrawlTarget } from '@/app/growth/verifiedCloudGrowthJobs';
import { AutomationCloudDeploymentVersionEffectTargetSchema, AutomationCloudGscTargetSchema, DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND,
    type AutomationCloudDeploymentVersionEffectTarget, type AutomationCloudGrowthTarget } from '@happier-dev/protocol/automations/automationApiV3';
import { createHostedGrowthStore, readGrowthPlacementForAdmissionInTx, readScheduledSocialPostInTx,
    hasActiveScheduledSocialRunInTx, repairScheduledSocialPostReceiptInTx, type GscSnapshot } from '@/app/growth/growthStore';
import { decryptString, encryptString } from '@/modules/encrypt';
import { publicationTimeFields, recordedPublicationTime, retainedScheduledPublication, selectedScheduledDraft, selectedScheduledOutcome } from '@happier-dev/plugins-social/scheduled-posts';
import { HOSTED_SQL_CONCURRENCY_UNAVAILABLE, readHostedSqlConcurrency } from './automationValidation';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { updateRowsFromValuesInTx, type RowValueUpdate } from '@/storage/updateRowsFromValues';
import { workflowRunSqlEnumList, workflowRunSqlIdentifier } from '@/app/workflows/workflowRunAttention';
import { StoredCloudMediaHandoffsSchema, type StoredCloudMediaHandoff } from './automationCloudMediaHandoffs';
import { retainHostedDataViewResultInTx } from '@/app/dataViews/hostedDataViewRunProjection';
import {
    hasUnsettledCloudCrawlReservation, settleCloudGrowthOccurrenceUsageBatchInTx,
    settleCloudGrowthOccurrenceUsageInTx, stoppedCloudCrawlWhere,
} from './automationCloudGrowthUsage';
import { automationRunItemSelect } from './automationPersistenceSelect';
import { decodeAutomationRunCause, projectAutomationOriginRun } from './automationRunCauseCodec';
import type { AutomationRunItem } from './automationTypes';
import type { GrowthRow } from '@happier-dev/protocol/growth/growthPlacementV1';
import { applyAutomationRunTerminalEffectsTx, applyBatchAutomationRunTerminalEffectsTx } from './automationRunSucceeded';
import { parseAutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { decideWorkflowMetricAlertObservation, type MetricAnomalyEvaluation } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { WorkflowAlertConditionStateV1Schema, type WorkflowAlertConditionStateV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readDeploymentCredentialCustody } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { hostedAlertObservationEvent, hostedAlertReadingEvent } from '@/app/dataViews/hostedDataViewAlertRunEvents';
import { projectBrokerDataViewReadingV1, type BrokerDataViewSealedReadingV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { HomeViewCheckInvestigationV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { WorkflowCheckReadingV1Schema, type WorkflowCheckReadingV1, type WorkflowCheckToldNoticeV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { readHostedDataViewDeliveryBindingInTx } from '@/app/dataViews/hostedDataViewPublication';
import { readCurrentHostedChannelsArmInTx, readCurrentPlainHostedDataViewDeliveryInTx, readPlainHostedDataViewDeliverySubject } from './automationArmingGrant';
import { validateAutomationStoredContentEnvelopeOuterForMode } from './automationStoredContentRead';
import { AutomationPluginEventOccurrenceEvidenceV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1, DeploymentReceiptChangedEventV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';

import type { SignedBrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { CLOUD_AUTOMATION_LEASE_MS } from './cloudAutomationLease';
import { readHostedDeploymentVersionOccurrenceKind } from './deploymentVersionCloseOccurrence';
import { readCloudSocialRunTarget } from './automationCloudSocialTarget';
export { CLOUD_AUTOMATION_LEASE_MS } from './cloudAutomationLease';

type CloudClaimBase = Readonly<{
    runId: string;
    automationId: string;
    requesterAccountId: string;
    attempt: number;
    leaseExpiresAt: Date;
}>;

type ScheduledCloudCause = Readonly<{
    triggerId: string;
    causeTriggerRevision: number;
    causeScheduledFor: number;
    occurrenceKey: string;
}>;

export type CloudAutomationClaim = CloudClaimBase & (
    Readonly<{ jobKind: 'seo_crawl'; siteId: string; placementRevision: number;
        seoTarget: Extract<AutomationCloudGrowthTarget, { jobKind: 'seo_crawl' }>; schedule: ScheduledCloudCause | null;
        deployment: ReturnType<typeof readCloudSeoDeployment> }>
    | (Readonly<{ causeScheduledFor: number; occurrenceKey: string; triggerRevision?: number;
        manual?: true; socialBrokerPress?: SignedBrokerPressV1 }> &
    Readonly<{ jobKind: 'social_publish'; siteId: string; scheduledPostId: string;
        teamId: string | null; additionalScheduledPostIds?: readonly string[];
        recoveryOnly?: true; replayingBroker?: true; mediaHandoffs: readonly StoredCloudMediaHandoff[] }>
    )
    | ScheduledCloudCause & (
    Readonly<{ jobKind: 'gsc_sync'; siteId: string; gscTarget: Extract<AutomationCloudGrowthTarget, { jobKind: 'gsc_sync' }> | null }>
    | Readonly<{ jobKind: 'data_view_run'; dataViewId: string; dataViewRevision: number }>
    | Readonly<{ jobKind: 'workflow_template'; occurrence: z.infer<typeof CloudGrowthLearningOccurrenceSchema> }>
    | Readonly<{ jobKind: typeof DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND; target: AutomationCloudDeploymentVersionEffectTarget }>)
);

const claimableCloudJobKinds = ['social_publish', 'gsc_sync', 'seo_crawl', 'data_view_run', 'workflow_template', DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND] as const;

const cloudRunExpiryWhere: Prisma.AutomationRunWhereInput = {
    OR: [
        { cloudJobKind: { in: [...claimableCloudJobKinds] }, state: { in: ['claimed', 'running'] } },
        stoppedCloudCrawlWhere,
    ],
};

const cloudRunSelect = {
    id: true, accountId: true, automationId: true, cloudSiteId: true, cloudJobKind: true,
    cloudScheduledPostId: true, cloudTeamId: true, cloudMediaHandoffs: true, cloudGrowthTarget: true,
    cloudDataViewId: true, cloudDataViewRevision: true,
    state: true, dueAt: true, leaseExpiresAt: true, claimedByWorkerId: true,
    attempt: true, revision: true, triggerId: true, causeTriggerRevision: true,
    causeKind: true, causeTriggerKind: true, causeScheduledFor: true, occurrenceKey: true, triggerEvidenceEnvelope: true,
    admittedPresetPlacement: true,
} as const;

function readCloudSeoDeployment(raw: string | null) {
    if (raw === null) return null;
    const outer = validateAutomationStoredContentEnvelopeOuterForMode({ raw, mode: 'plain' });
    if (outer.kind !== 'available' || outer.envelope.t !== 'plain') return null;
    const evidence = AutomationPluginEventOccurrenceEvidenceV1Schema.safeParse(outer.envelope.v);
    const source = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
    if (!evidence.success || evidence.data.eventRef.pluginId !== source.pluginId || evidence.data.eventRef.localId !== source.localId) {
        return null;
    }
    const deployment = DeploymentReceiptChangedEventV1Schema.safeParse(evidence.data.payload);
    return deployment.success && deployment.data.state === 'succeeded' ? deployment.data : null;
}

/**
 * Serialize the Home-wide SQL admission count across Cloud workers. Callers take it before any
 * Account lock: on MySQL it is the HomeSettings row, and every Home writer locks HomeSettings
 * before Accounts.
 */
async function lockHostedSqlAdmissionInTx(tx: Tx): Promise<void> {
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    if (provider === 'postgres') {
        await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', 'hosted-sql-admission');
    } else if (provider === 'mysql') {
        // The Home fence locks the HomeSettings singleton atomically, creating it on first use.
        await acquireSessionManagerHomeFenceInTx(tx);
    }
    // SQLite takes its writer reservation at transaction start.
}

async function readActiveHostedSqlCountsInTx(tx: Tx, accountId: string, now: Date) {
    const id = workflowRunSqlIdentifier;
    const [row] = await tx.$queryRaw<Array<{ total: bigint | number | string; tenant: bigint | number | string }>>(prismaRuntime.sql`
        SELECT COUNT(*) AS ${id('total')},
            COALESCE(SUM(CASE WHEN r.${id('accountId')} = ${accountId} THEN 1 ELSE 0 END), 0) AS ${id('tenant')}
        FROM ${id('AutomationRun')} r
        JOIN ${id('DataView')} v ON v.${id('id')} = r.${id('cloudDataViewId')}
        WHERE r.${id('cloudJobKind')} = 'data_view_run'
            AND r.${id('state')} IN (${workflowRunSqlEnumList('AutomationRunState', ['claimed', 'running'])})
            AND r.${id('leaseExpiresAt')} > ${now}
            AND v.${id('sourceKind')} = 'database_query'`);
    return { total: Number(row?.total ?? 0), tenant: Number(row?.tenant ?? 0) };
}

function retiresManualSocialSchedule(input: Readonly<{
    state: string; errorCode: string | null;
    run?: Readonly<{ cloudJobKind: string | null; causeKind: string | null; cloudGrowthTarget: unknown }>;
}>) {
    return input.run?.cloudJobKind === 'social_publish' && input.run.causeKind === 'manual'
        && input.run.cloudGrowthTarget === null && (input.state === 'succeeded' || (input.state === 'outcome_uncertain'
            && (input.errorCode === 'social_outcome_unknown'
                || input.errorCode === 'cloud_effect_outcome_unknown')));
}

const socialPublicationReceiptSchema = z.object({
    outcome: z.looseObject({ status: z.enum(['published', 'partial', 'outcome_unknown']),
        posts: z.array(z.object({ id: z.string().min(1), url: z.string().min(1), cid: z.string().optional() })) }),
    historyError: z.object({ code: z.string().min(1) }), publishedAt: z.number().int().nonnegative().optional(),
});
const socialReceiptKeyPath = (accountId: string, runId: string, postId?: string) =>
    ['storage', 'growth', accountId, 'social-publication-receipt', runId, ...(postId ? [postId] : [])];
const socialReceiptEventType = (postId?: string) => postId ? `social_publication_receipt:${postId}` : 'social_publication_receipt';

function openCloudSocialPublicationReceipt(accountId: string, runId: string, payload: unknown, postId?: string) {
    const { sealed } = z.object({ sealed: z.string() }).parse(payload);
    const { outcome, historyError, publishedAt } = socialPublicationReceiptSchema.parse(JSON.parse(decryptString(
        socialReceiptKeyPath(accountId, runId, postId), decodeBase64(sealed))));
    return { outcome: { ...outcome, ...publicationTimeFields(outcome, undefined, publishedAt) }, historyError };
}

async function readCloudSocialPublicationReceiptInTx(tx: Tx, accountId: string, runId: string, postId?: string) {
    const event = await tx.automationRunEvent.findFirst({ where: { runId, type: socialReceiptEventType(postId) },
        select: { payload: true } });
    return event ? openCloudSocialPublicationReceipt(accountId, runId, event.payload, postId) : null;
}

/** Persist the provider result before a failed scheduled-row projection can be lost to worker death. */
export async function retainCloudSocialPublicationReceipt({ requesterAccountId: accountId, runId, workerId, attempt, publication, postId }: Readonly<{
    requesterAccountId: string; runId: string; workerId: string; attempt: number; publication: unknown; postId?: string;
}>) {
    const parsed = z.looseObject({
        status: z.enum(['published', 'partial', 'outcome_unknown']),
        posts: z.array(z.object({ id: z.string(), url: z.string(), cid: z.string().optional() })),
        historyError: z.object({ code: z.string() }),
        publishedAt: z.number().optional(),
    }).parse(publication);
    const { historyError, publishedAt, ...outcome } = parsed;
    const receipt = socialPublicationReceiptSchema.parse({
        outcome, historyError, ...publicationTimeFields(outcome, undefined, publishedAt),
    });
    return inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId, runIds: [runId] });
        const now = new Date();
        const active = await tx.automationRun.findFirst({ where: { id: runId, accountId,
            cloudJobKind: 'social_publish', claimedByWorkerId: workerId, attempt,
            state: 'running', leaseExpiresAt: workerLeaseActiveWhere(now) },
            select: { causeKind: true, cloudScheduledPostId: true, cloudGrowthTarget: true, admittedPresetPlacement: true } });
        const target = active && readCloudSocialRunTarget(active);
        if (!target || (target.postIds.length > 1 ? postId === undefined || !target.postIds.includes(postId) : postId !== undefined)) {
            return false;
        }
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
        if (fence.status !== 'ready') return false;
        if (await readCloudSocialPublicationReceiptInTx(tx, accountId, runId, postId)) return true;
        await tx.automationRunEvent.create({ data: { runId, ts: now,
            type: socialReceiptEventType(postId), payload: { sealed: encodeBase64(encryptString(
                socialReceiptKeyPath(accountId, runId, postId), JSON.stringify(receipt))) } } });
        return true;
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'automation-cloud-settle' });
}

async function repairCloudSocialGroupReceiptsInTx(tx: Tx, runId: string, run: Readonly<{
    accountId: string; automationId: string | null; cloudSiteId: string | null; cloudTeamId: string | null; causeTriggerRevision: number | null;
}>, postIds: readonly string[]) {
    if (!run.cloudSiteId || !run.automationId) return false;
    const types = new Map(postIds.map(id => [socialReceiptEventType(id), id]));
    const events = await tx.automationRunEvent.findMany({
        where: { runId, type: { in: [...types.keys()] } }, select: { type: true, payload: true },
    });
    for (const event of events) {
        const id = types.get(event.type);
        if (id === undefined) continue;
        const receipt = openCloudSocialPublicationReceipt(run.accountId, runId, event.payload, id);
        if (!await repairScheduledSocialPostReceiptInTx(tx, run.accountId, {
            id, automationId: run.automationId, siteId: run.cloudSiteId, teamId: run.cloudTeamId,
            triggerRevision: run.causeTriggerRevision, outcome: receipt.outcome,
        })) return false;
    }
    return true;
}

async function settleCloudRunInTx(params: {
    tx: Tx; runId: string; accountId: string;
    previousState: 'queued' | 'claimed' | 'running'; state: 'cancelled' | 'failed' | 'succeeded' | 'outcome_uncertain';
    errorCode: string | null; now: Date; revision: number;
    run?: Readonly<{ automationId: string | null; causeKind: string | null; cloudJobKind: string | null; cloudGrowthTarget: unknown }>;
    deliveryOutcome?: HostedDataViewDeliveryOutcome;
    socialPublicationUsage?: Parameters<typeof applyAutomationRunTerminalEffectsTx>[0]['socialPublicationUsage'];
    heldLease?: Readonly<{ workerId: string; attempt: number }>;
    retainCrawlReservation?: boolean;
    projection?: Readonly<{ ciphertext: Uint8Array; rowCount: number }>;
    workflowOutput?: Awaited<ReturnType<typeof settleCloudWorkflowTemplateOutputInTx>> & { ok: true };
}) {
    const updated = await params.tx.automationRun.updateMany({
        where: { id: params.runId, accountId: params.accountId,
            state: params.previousState, revision: params.revision,
            ...(params.heldLease ? { claimedByWorkerId: params.heldLease.workerId, attempt: params.heldLease.attempt,
                leaseExpiresAt: workerLeaseActiveWhere(new Date()) } : {}) },
        data: { state: params.state, errorCode: params.errorCode, finishedAt: params.now,
            ...(params.retainCrawlReservation ? {} : { leaseExpiresAt: null }), revision: { increment: 1 },
            ...(params.deliveryOutcome === undefined ? {} : { hostedDataViewDeliveryOutcome: params.deliveryOutcome }),
            ...params.workflowOutput?.runData,
            ...(params.projection ? { dataViewResultCiphertext: new Uint8Array(params.projection.ciphertext),
                dataViewResultRowCount: params.projection.rowCount } : {}) },
    });
    if (updated.count !== 1) return false;
    await applyAutomationRunTerminalEffectsTx({ tx: params.tx, accountId: params.accountId,
        runId: params.runId, previousState: params.previousState, state: params.state, now: params.now,
        socialPublicationUsage: params.socialPublicationUsage });
    if (params.run?.automationId && retiresManualSocialSchedule(params)) {
        await disableAutomationInTx(params.tx, { accountId: params.accountId,
            automationId: params.run.automationId });
    }
    return true;
}

const CLOUD_CLAIM_SCAN_BATCH_SIZE = 25;
const cloudClaimDataViewPrefetchSelect = {
    id: true,
    accountId: true,
    sourceKind: true,
    revision: true,
    invalidatedAt: true,
} as const;

type CloudRunCandidate = Prisma.AutomationRunGetPayload<{ select: typeof cloudRunSelect }>;
type PrefetchedCloudClaimDataView = Prisma.DataViewGetPayload<{ select: typeof cloudClaimDataViewPrefetchSelect }>;
type CloudClaimTxOutcome =
    | Readonly<{ kind: 'claimed'; claim: CloudAutomationClaim }>
    | Readonly<{
        kind: 'skip';
        unreadyAccount?: true;
        sqlCap?: Readonly<{ tenantCapped: boolean; globalCapped: boolean }>;
    }>;

async function readMatchingSocialDraftOutcomeInTx(
    tx: Tx,
    run: Pick<Prisma.AutomationRunGetPayload<{ select: typeof cloudRunSelect }>, 'accountId' | 'automationId' | 'cloudSiteId' | 'cloudTeamId'>,
    postId: string,
    revision: number | undefined,
    scheduledFor: number | undefined,
) {
    const { value: saved } = await readScheduledSocialPostInTx(tx, run.accountId, postId).catch(() => null) ?? {};
    if (!saved || saved.automationId !== run.automationId || saved.siteId !== run.cloudSiteId
        || (saved.teamId ?? null) !== run.cloudTeamId) return null;
    const draft = revision === undefined ? saved : selectedScheduledDraft(saved, revision);
    if (!draft || draft.scheduledAt !== scheduledFor) return null;
    const outcome = selectedScheduledOutcome(saved, revision);
    const status = outcome && typeof outcome === 'object' && !Array.isArray(outcome)
        && 'status' in outcome ? outcome.status : null;
    const brokerPinned = draft.brokerPublication !== undefined;
    const brokerEffect = brokerPinned && (status === 'published' || status === 'partial' || status === 'outcome_unknown');
    return { outcome, status, brokerPinned, brokerEffect };
}

/** Claims one durable Cloud occurrence; the frozen Run remains the execution authority. */
export async function claimNextCloudAutomationRun(params: { workerId: string }): Promise<CloudAutomationClaim | null> {
    const visited = new Set<string>();
    const unreadyAccountIds = new Set<string>();
    const sqlCappedAccountIds = new Set<string>();
    const prefetchedDataViews = new Map<string, PrefetchedCloudClaimDataView | null>();
    let globalSqlCapped = false;
    let queuedBuffer: CloudRunCandidate[] = [];
    let leasedBuffer: CloudRunCandidate[] = [];
    let queuedCursor: Readonly<{ dueAt: Date; id: string }> | null = null;
    let leasedCursor: Readonly<{ leaseExpiresAt: Date; id: string }> | null = null;
    let queuedExhausted = false;
    let leasedExhausted = false;

    const refillBuffers = async (now: Date) => {
        const needsQueued = queuedBuffer.length === 0 && !queuedExhausted;
        const needsLeased = leasedBuffer.length === 0 && !leasedExhausted;
        if (!needsQueued && !needsLeased) return;
        const [queuedRows, leasedRows] = await Promise.all([
            needsQueued
                ? db.automationRun.findMany({
                    where: {
                        cloudJobKind: { in: [...claimableCloudJobKinds] },
                        state: 'queued',
                        dueAt: { lte: now },
                        ...(queuedCursor
                            ? { OR: [{ dueAt: { gt: queuedCursor.dueAt } }, { dueAt: queuedCursor.dueAt, id: { gt: queuedCursor.id } }] }
                            : {}),
                    },
                    orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
                    take: CLOUD_CLAIM_SCAN_BATCH_SIZE,
                    select: cloudRunSelect,
                })
                : Promise.resolve(null),
            needsLeased
                ? db.automationRun.findMany({
                    where: {
                        AND: cloudRunExpiryWhere,
                        leaseExpiresAt: workerLeaseExpiredWhere(now),
                        ...(leasedCursor
                            ? {
                                OR: [
                                    { leaseExpiresAt: { gt: leasedCursor.leaseExpiresAt } },
                                    { leaseExpiresAt: leasedCursor.leaseExpiresAt, id: { gt: leasedCursor.id } },
                                ],
                            }
                            : {}),
                    },
                    orderBy: [{ leaseExpiresAt: 'asc' }, { id: 'asc' }],
                    take: CLOUD_CLAIM_SCAN_BATCH_SIZE,
                    select: cloudRunSelect,
                })
                : Promise.resolve(null),
        ]);
        if (queuedRows !== null) {
            if (queuedRows.length < CLOUD_CLAIM_SCAN_BATCH_SIZE) queuedExhausted = true;
            if (queuedRows.length > 0) {
                const last = queuedRows[queuedRows.length - 1]!;
                queuedCursor = { dueAt: last.dueAt, id: last.id };
                queuedBuffer = queuedRows;
            }
        }
        if (leasedRows !== null) {
            if (leasedRows.length < CLOUD_CLAIM_SCAN_BATCH_SIZE) leasedExhausted = true;
            if (leasedRows.length > 0) {
                const last = leasedRows[leasedRows.length - 1]!;
                if (last.leaseExpiresAt !== null) {
                    leasedCursor = { leaseExpiresAt: last.leaseExpiresAt, id: last.id };
                } else {
                    leasedExhausted = true;
                }
                leasedBuffer = leasedRows;
            }
        }
    };

    const prefetchBufferedDataViews = async (currentCandidate: CloudRunCandidate) => {
        const missingIds = new Set<string>();
        const collect = (run: CloudRunCandidate) => {
            if (run.cloudJobKind === 'data_view_run' && run.cloudDataViewId !== null && !prefetchedDataViews.has(run.cloudDataViewId)) {
                missingIds.add(run.cloudDataViewId);
            }
        };
        collect(currentCandidate);
        for (const run of queuedBuffer) collect(run);
        for (const run of leasedBuffer) collect(run);
        if (missingIds.size === 0) return;
        const orderedIds = [...missingIds];
        for (const id of orderedIds) prefetchedDataViews.set(id, null);
        for (const chunk of portableQueryChunks({ values: orderedIds, bindingsPerValue: 1 })) {
            const rows = await db.dataView.findMany({
                where: { id: { in: [...chunk] } },
                select: cloudClaimDataViewPrefetchSelect,
            });
            for (const row of rows) prefetchedDataViews.set(row.id, row);
        }
    };

    while (true) {
        const now = new Date();
        await refillBuffers(now);
        const queued = queuedBuffer[0] ?? null;
        const leased = leasedBuffer[0] ?? null;
        const candidate = queued && leased
            ? queued.dueAt.getTime() <= (leased.leaseExpiresAt?.getTime() ?? Infinity)
                ? queuedBuffer.shift()!
                : leasedBuffer.shift()!
            : queued
                ? queuedBuffer.shift()!
                : leased
                    ? leasedBuffer.shift()!
                    : null;
        if (!candidate) return null;
        if (visited.has(candidate.id) || unreadyAccountIds.has(candidate.accountId)) continue;
        if (candidate.cloudJobKind === 'data_view_run' && candidate.cloudDataViewId !== null
            && (globalSqlCapped || sqlCappedAccountIds.has(candidate.accountId))) {
            if (!prefetchedDataViews.has(candidate.cloudDataViewId)) {
                await prefetchBufferedDataViews(candidate);
            }
            const prefetched = prefetchedDataViews.get(candidate.cloudDataViewId);
            if (prefetched && prefetched.accountId === candidate.accountId
                && prefetched.sourceKind === 'database_query'
                && prefetched.invalidatedAt === null
                && prefetched.revision === candidate.cloudDataViewRevision) {
                visited.add(candidate.id);
                continue;
            }
        }
        visited.add(candidate.id);
        const outcome: CloudClaimTxOutcome = await inTx(async (tx): Promise<CloudClaimTxOutcome> => {
            if (candidate.cloudJobKind === 'data_view_run') await lockHostedSqlAdmissionInTx(tx);
            await acquireWorkflowPublicationLocksInTx(tx, { accountId: candidate.accountId, runIds: [candidate.id],
                ...(candidate.automationId ? { automationIds: [candidate.automationId] } : {}) });
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, candidate.accountId, 'content');
            if (fence.status !== 'ready') return { kind: 'skip' as const, unreadyAccount: true as const };
            const run = await tx.automationRun.findFirst({ where: { id: candidate.id, accountId: candidate.accountId },
                select: cloudRunSelect });
            if (run?.cloudJobKind === 'seo_crawl' && (run.state === 'cancelled' || run.state === 'failed')) {
                if (run.leaseExpiresAt !== null && run.leaseExpiresAt <= now) {
                    await settleCloudGrowthOccurrenceUsageInTx(tx, run.id, run.accountId, false, 'stopped_crawl');
                }
                return { kind: 'skip' as const };
            }
            const scheduledCause = run?.causeKind === 'trigger' && run.causeTriggerKind === 'schedule'
                && run.triggerId !== null && run.causeTriggerRevision !== null
                && run.causeScheduledFor !== null && run.occurrenceKey !== null
                ? { triggerId: run.triggerId, causeTriggerRevision: run.causeTriggerRevision,
                    causeScheduledFor: run.causeScheduledFor.getTime(), occurrenceKey: run.occurrenceKey } : null;
            const manualSeo = run?.cloudJobKind === 'seo_crawl' && run.causeKind === 'manual' && run.triggerId === null;
            const deployedSeo = run?.cloudJobKind === 'seo_crawl' && run.causeKind === 'trigger'
                && run.causeTriggerKind === 'pluginEvent' ? readCloudSeoDeployment(run.triggerEvidenceEnvelope) : null;
            const manualSocial = run?.cloudJobKind === 'social_publish' && run.causeKind === 'manual'
                && run.triggerId === null && run.occurrenceKey !== null;
            const manualSocialRow = manualSocial && run.cloudScheduledPostId
                ? await readScheduledSocialPostInTx(tx, run.accountId, run.cloudScheduledPostId) : null;
            const manualDraftRevision = manualSocialRow?.value.activeDraftRevision;
            const manualOutcome = manualSocialRow?.value.outcome;
            const cancelled = !!manualOutcome && typeof manualOutcome === 'object' && 'status' in manualOutcome
                && manualOutcome.status === 'cancelled';
            const socialDraftRevision = scheduledCause?.causeTriggerRevision ?? (!cancelled ? manualDraftRevision : undefined);
            const socialCause = scheduledCause ?? (manualSocialRow && run?.occurrenceKey
                ? { causeScheduledFor: manualSocialRow.value.scheduledAt, occurrenceKey: run.occurrenceKey, manual: true as const }
                : null);
            const socialTarget = run?.cloudJobKind === 'social_publish' ? readCloudSocialRunTarget(run) : null;
            const socialBrokerPress = socialTarget?.press;
            const socialPostIds = socialTarget?.postIds ?? null;
            const groupedSocial = socialPostIds !== null && socialPostIds.length > 1;
            const learning = run?.cloudJobKind === 'workflow_template'
                ? CloudGrowthLearningOccurrenceSchema.safeParse(run.cloudGrowthTarget) : null;
            if (!run || (run.cloudJobKind !== 'social_publish' && run.cloudJobKind !== 'gsc_sync'
                && run.cloudJobKind !== 'seo_crawl' && run.cloudJobKind !== 'data_view_run' && run.cloudJobKind !== 'workflow_template'
                && run.cloudJobKind !== DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND)
                || (run.cloudJobKind === 'data_view_run'
                    ? run.cloudDataViewId === null || run.cloudDataViewRevision === null
                    : run.cloudJobKind !== 'workflow_template' && run.cloudJobKind !== DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND
                        && (run.cloudSiteId === null || !isVerifiedCloudGrowthJobKind(run.cloudJobKind)))
                || run.automationId === null
                || (scheduledCause === null && !manualSeo && !deployedSeo && !socialCause)
                || !((run.state === 'queued' && run.dueAt <= now)
                    || ((run.state === 'claimed' || run.state === 'running')
                        && run.leaseExpiresAt !== null && run.leaseExpiresAt <= now))) {
                return { kind: 'skip' as const };
            }
            const previousState = run.state === 'queued' ? 'queued'
                : run.state === 'claimed' ? 'claimed' : 'running';
            let recoveryOnly = false;
            let replayingBroker = false;
            if (run.state !== 'queued' && groupedSocial
                && !await repairCloudSocialGroupReceiptsInTx(tx, run.id, run, socialPostIds)) return { kind: 'skip' as const };
            const recoveringSocial = run.state !== 'queued';
            if (!recoveringSocial && scheduledCause && socialPostIds
                && await hasActiveScheduledSocialRunInTx(tx, run.accountId, socialPostIds, run.automationId, 'manual')) {
                // The admitted press can settle History before the due occurrence reads it.
                return { kind: 'skip' as const };
            }
            if (run.cloudJobKind === 'social_publish' && !groupedSocial && (recoveringSocial || scheduledCause)) {
                const retainedReceipt = recoveringSocial
                    ? await readCloudSocialPublicationReceiptInTx(tx, run.accountId, run.id) : null;
                if (retainedReceipt) {
                    if (!run.cloudScheduledPostId || !run.cloudSiteId || !await repairScheduledSocialPostReceiptInTx(
                        tx, run.accountId, { id: run.cloudScheduledPostId, automationId: run.automationId,
                            siteId: run.cloudSiteId, teamId: run.cloudTeamId,
                            triggerRevision: run.causeTriggerRevision, outcome: retainedReceipt.outcome,
                            ...(socialBrokerPress ? { press: socialBrokerPress.request } : {}) })) return { kind: 'skip' as const };
                    await settleCloudRunInTx({ tx, runId: run.id, accountId: run.accountId, previousState,
                        state: retainedReceipt.outcome.status === 'published' ? 'succeeded' : 'outcome_uncertain',
                        errorCode: retainedReceipt.outcome.status === 'partial' ? 'social_partial'
                            : retainedReceipt.outcome.status === 'outcome_unknown' ? 'social_outcome_unknown' : null,
                        now, revision: run.revision, run });
                    return { kind: 'skip' as const };
                }
                const receipt = run.cloudScheduledPostId ? await readMatchingSocialDraftOutcomeInTx(
                    tx, run, run.cloudScheduledPostId, socialDraftRevision, socialCause?.causeScheduledFor,
                ) : null;
                const { outcome, status } = receipt ?? {};
                const errorCode = status === 'failed' && outcome && typeof outcome === 'object'
                    && 'code' in outcome && typeof outcome.code === 'string' ? outcome.code : null;
                // A due permission can't repeat or continue work published by a separate press.
                replayingBroker = recoveringSocial && receipt?.brokerPinned === true
                    && outcome == null && (!manualSocial || !!socialBrokerPress);
                recoveryOnly = recoveringSocial && (retainedScheduledPublication(outcome) !== undefined || replayingBroker);
                const settledState = !recoveringSocial && !receipt?.brokerEffect ? null
                    : status === 'published' ? 'succeeded'
                        : status === 'failed' && errorCode ? 'failed'
                            : (status === 'partial' || ((status === 'outcome_unknown' || run.state === 'running') && !recoveryOnly))
                                ? 'outcome_uncertain' : null;
                if (settledState !== null) {
                    await settleCloudRunInTx({ tx, runId: run.id, accountId: run.accountId,
                        previousState, state: settledState,
                        errorCode: status === 'partial' ? 'social_partial'
                            : settledState === 'outcome_uncertain' ? 'cloud_effect_outcome_unknown' : errorCode,
                        now, revision: run.revision, run });
                    return { kind: 'skip' as const };
                }
            }
            // Growth consumes its frozen admitted Run even after the future schedule is edited or disabled.
            const frozenCloud = run.cloudJobKind !== 'data_view_run';
            const automation = frozenCloud ? null : await tx.automation.findFirst({ where: { id: run.automationId, accountId: run.accountId },
                select: { enabled: true, deletedAt: true, cloudJobKind: true,
                    cloudDataViewId: true, cloudDataViewRevision: true } });
            const trigger = !frozenCloud && scheduledCause
                ? await tx.automationTrigger.findFirst({ where: { id: scheduledCause.triggerId,
                    automationId: run.automationId }, select: { revision: true, enabled: true, deletedAt: true } })
                : null;
            const handoffs = StoredCloudMediaHandoffsSchema.safeParse(run.cloudMediaHandoffs ?? []);
            const gscTarget = run.cloudJobKind === 'gsc_sync'
                ? AutomationCloudGscTargetSchema.safeParse(run.cloudGrowthTarget) : null;
            const versionTarget = run.cloudJobKind === DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND
                ? AutomationCloudDeploymentVersionEffectTargetSchema.safeParse(run.cloudGrowthTarget) : null;
            const seoTarget = run.cloudJobKind === 'seo_crawl' ? readCloudSeoCrawlTarget(run.cloudGrowthTarget) : null;
            const seoPlacement = seoTarget && await readGrowthPlacementForAdmissionInTx(tx, run.accountId, seoTarget.siteId);
            const socialClaim = socialCause && socialPostIds
                ? { ...socialCause, scheduledPostId: socialPostIds[0] }
                : null;
            const current = handoffs.success && (run.cloudJobKind === 'social_publish'
                ? socialClaim !== null
                    && (!manualSocial || (manualSocialRow?.value.automationId === run.automationId
                        && manualSocialRow.value.siteId === run.cloudSiteId
                        && (manualSocialRow.value.teamId ?? null) === run.cloudTeamId
                        && handoffs.data.every(({ handoff }) => handoff.binding.scheduledAt === socialClaim.causeScheduledFor)))
                : run.cloudJobKind === 'workflow_template'
                    ? learning?.success === true && scheduledCause !== null && handoffs.data.length === 0
                        && learning.data.target.siteId === run.cloudSiteId
                        && learning.data.accepted.source.automationId === run.automationId
                : run.cloudJobKind === 'gsc_sync'
                    ? gscTarget?.success === true && gscTarget.data.siteId === run.cloudSiteId
                : run.cloudJobKind === 'seo_crawl'
                    ? seoTarget?.siteId === run.cloudSiteId && seoPlacement?.placement.kind === 'cloud'
                : run.cloudJobKind === DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND
                    ? versionTarget?.success === true && scheduledCause !== null
                        && readHostedDeploymentVersionOccurrenceKind(versionTarget.data, scheduledCause.triggerId, scheduledCause.causeScheduledFor) !== null
                        && run.cloudSiteId === null
                : automation?.enabled === true && automation.deletedAt === null
                && automation.cloudJobKind === run.cloudJobKind
                && automation.cloudDataViewId === run.cloudDataViewId
                && automation.cloudDataViewRevision === run.cloudDataViewRevision
                && trigger?.enabled === true && trigger.deletedAt === null
                && trigger.revision === scheduledCause?.causeTriggerRevision);
            if (!current) {
                await settleCloudRunInTx({ tx, runId: run.id, accountId: run.accountId,
                    previousState, state: recoveryOnly ? 'outcome_uncertain' : 'failed',
                    errorCode: recoveryOnly ? 'cloud_effect_outcome_unknown' : 'cloud_occurrence_superseded',
                    now, revision: run.revision });
                return { kind: 'skip' as const };
            }
            if (run.cloudJobKind === 'data_view_run') {
                const view = await tx.dataView.findFirst({ where: { id: run.cloudDataViewId!, accountId: run.accountId },
                    select: { revision: true, invalidatedAt: true, sourceKind: true } });
                if (!view || view.revision !== run.cloudDataViewRevision || view.invalidatedAt !== null) {
                    await settleCloudRunInTx({ tx, runId: run.id, accountId: run.accountId,
                        previousState, state: 'failed', errorCode: 'data_view_revision_invalidated',
                        now, revision: run.revision });
                    return { kind: 'skip' as const };
                }
                if (view.sourceKind === 'database_query') {
                    const cap = readHostedSqlConcurrency();
                    if (cap === undefined) {
                        await settleCloudRunInTx({ tx, runId: run.id, accountId: run.accountId,
                            previousState, state: 'failed', errorCode: HOSTED_SQL_CONCURRENCY_UNAVAILABLE,
                            now, revision: run.revision });
                        return { kind: 'skip' as const };
                    }
                    const active = await readActiveHostedSqlCountsInTx(tx, run.accountId, now);
                    if (active.tenant >= 1 || active.total >= cap) {
                        return {
                            kind: 'skip' as const,
                            sqlCap: { tenantCapped: active.tenant >= 1, globalCapped: active.total >= cap },
                        };
                    }
                }
            }
            const leaseExpiresAt = resolveWorkerLeaseExpiresAt({ now, leaseDurationMs: CLOUD_AUTOMATION_LEASE_MS });
            const updated = await tx.automationRun.updateMany({ where: {
                id: run.id, revision: run.revision, state: run.state,
                ...(run.state === 'queued' ? {} : { leaseExpiresAt: workerLeaseExpiredWhere(now) }),
            }, data: { state: 'claimed', claimedAt: now, claimedByWorkerId: params.workerId,
                leaseExpiresAt, attempt: { increment: 1 }, revision: { increment: 1 } } });
            if (updated.count !== 1) return { kind: 'skip' as const };
            if (previousState !== 'queued' && (run.cloudJobKind === 'gsc_sync' || run.cloudJobKind === 'seo_crawl')) {
                await settleCloudGrowthOccurrenceUsageInTx(tx, run.id, run.accountId, false, 'reclaimed');
            }
            await tx.automationRunEvent.create({ data: { runId: run.id, ts: now, type: 'claimed' } });
            const base = { runId: run.id, automationId: run.automationId, requesterAccountId: run.accountId,
                attempt: run.attempt + 1, leaseExpiresAt };
            const claim: CloudAutomationClaim = versionTarget?.success
                ? { ...base, ...scheduledCause!, jobKind: DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND, target: versionTarget.data }
                : learning?.success
                ? { ...base, ...scheduledCause!, jobKind: 'workflow_template', occurrence: learning.data }
                : seoTarget && seoPlacement
                ? { ...base, jobKind: 'seo_crawl', siteId: seoTarget.siteId, seoTarget,
                    placementRevision: seoPlacement.revision, schedule: scheduledCause, deployment: deployedSeo }
                : socialClaim
                    ? { ...base, ...socialClaim, jobKind: 'social_publish', siteId: run.cloudSiteId!,
                        ...(socialDraftRevision === undefined ? {} : { triggerRevision: socialDraftRevision }),
                        teamId: run.cloudTeamId,
                        ...(socialBrokerPress ? { socialBrokerPress } : {}),
                        mediaHandoffs: handoffs.data!, ...(recoveryOnly ? { recoveryOnly: true as const } : {}),
                        ...(replayingBroker ? { replayingBroker: true as const } : {}),
                        ...(groupedSocial ? { additionalScheduledPostIds: socialPostIds.slice(1) } : {}) }
                    : run.cloudJobKind === 'gsc_sync'
                        ? { ...base, ...scheduledCause!, jobKind: 'gsc_sync', siteId: run.cloudSiteId!,
                            gscTarget: gscTarget?.success ? gscTarget.data : null }
                        : { ...base, ...scheduledCause!, jobKind: 'data_view_run', dataViewId: run.cloudDataViewId!,
                            dataViewRevision: run.cloudDataViewRevision! };
            return { kind: 'claimed' as const, claim };
        }, { isolationLevel: 'ReadCommitted', transactionClass: 'automation-cloud-claim' });
        if (outcome.kind === 'claimed') return outcome.claim;
        if (outcome.unreadyAccount) unreadyAccountIds.add(candidate.accountId);
        if (outcome.sqlCap) {
            if (outcome.sqlCap.tenantCapped) sqlCappedAccountIds.add(candidate.accountId);
            if (outcome.sqlCap.globalCapped) globalSqlCapped = true;
        }
    }
    return null;
}

export type CloudDataViewClaim = Extract<CloudAutomationClaim, { jobKind: 'data_view_run' }>;

type CloudDataViewLeaseInput = Readonly<{
    claim: CloudDataViewClaim;
    workerId: string;
    now: Date;
    templateVersion?: number;
}>;

function activeCloudDataViewRunWhere(input: CloudDataViewLeaseInput): Prisma.AutomationRunWhereInput {
    const { claim, workerId, now, templateVersion } = input;
    return {
        id: claim.runId, accountId: claim.requesterAccountId, automationId: claim.automationId,
        cloudJobKind: claim.jobKind, cloudDataViewId: claim.dataViewId, cloudDataViewRevision: claim.dataViewRevision,
        causeKind: 'trigger', causeTriggerKind: 'schedule', triggerId: claim.triggerId,
        causeTriggerRevision: claim.causeTriggerRevision, causeScheduledFor: new Date(claim.causeScheduledFor),
        occurrenceKey: claim.occurrenceKey, attempt: claim.attempt, claimedByWorkerId: workerId,
        state: 'running', leaseExpiresAt: workerLeaseActiveWhere(now),
        automation: { is: { enabled: true, deletedAt: null, cloudJobKind: claim.jobKind,
            cloudDataViewId: claim.dataViewId, cloudDataViewRevision: claim.dataViewRevision,
            ...(templateVersion === undefined ? {} : { templateVersion }) } },
    };
}

/** Re-read the exact running attempt at the point it requests authority for an outward effect. */
export async function readActiveCloudDataViewLeaseInTx(tx: Tx, input: CloudDataViewLeaseInput): Promise<Date | null> {
    const run = await tx.automationRun.findFirst({
        where: activeCloudDataViewRunWhere(input),
        select: { leaseExpiresAt: true },
    });
    return run?.leaseExpiresAt ?? null;
}

const hostedViewCustodyRequired = { kind: 'refused', code: 'offline_delivery_requires_home_custody' } as const;
const hostedAlertRetryEvent = 'hosted_data_view_alert_retry';
const hostedAlertRetryKeyPath = (accountId: string, runId: string) =>
    ['storage', 'dataViews', accountId, 'alert-retry', runId];
const hostedAlertReplaySchema = z.union([
    z.tuple([WorkflowAlertConditionStateV1Schema, z.string()]),
    z.pipe(WorkflowAlertConditionStateV1Schema, z.transform(observation => [observation, undefined] as const)),
]);

/** Retain the delivery input before the worker can create custody or call the provider. */
export async function retainHostedDataViewDeliveryInput(input: Readonly<{
    claim: CloudDataViewClaim; workerId: string; templateVersion: number; signal: AbortSignal;
}> & (Readonly<{ alert: readonly [WorkflowAlertConditionStateV1, string] }>
    | Readonly<{ projection: Readonly<{ ciphertext: Uint8Array; rowCount: number }> }>)): Promise<boolean> {
    const { claim } = input;
    const { requesterAccountId: accountId, automationId, runId } = claim;
    return inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId, automationIds: [automationId], runIds: [runId] });
        const now = new Date();
        const where = activeCloudDataViewRunWhere({ ...input, now });
        const run = await tx.automationRun.findFirst({ where, select: { startedAt: true } });
        if (!run?.startedAt) return false;
        if ('projection' in input) {
            if (!await retainHostedDataViewResultInTx(tx, {
                id: claim.dataViewId, accountId, revision: claim.dataViewRevision, runStartedAt: run.startedAt,
            })) return false;
            const updated = await tx.automationRun.updateMany({ where, data: {
                dataViewResultCiphertext: new Uint8Array(input.projection.ciphertext),
                dataViewResultRowCount: input.projection.rowCount,
            } });
            return updated.count === 1;
        }
        await tx.automationRunEvent.create({
            data: { runId, ts: now, type: hostedAlertRetryEvent, payload: { sealed: encodeBase64(encryptString(
                hostedAlertRetryKeyPath(accountId, runId), JSON.stringify(input.alert),
            )) } },
        });
        return true;
    }, { transactionClass: 'automation-cloud-view-alert', signal: input.signal });
}

const brokerDeliveryRearmRequired = { kind: 'refused', code: 'data_view_rearm_required' } as const;

export async function readHostedDataViewDeliveryForClaim(input: Readonly<{ claim: CloudDataViewClaim; workerId: string }>) {
    const { claim } = input;
    const { runId, automationId, requesterAccountId: accountId, dataViewId, dataViewRevision } = claim;
    return inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId, automationIds: [automationId], runIds: [runId] });
        const now = new Date();
        const run = await tx.automationRun.findFirst({
            where: activeCloudDataViewRunWhere({ ...input, now }),
            select: { dataViewResultCiphertext: true, automation: { select: { templateVersion: true, templateCiphertext: true, name: true } } },
        });
        if (!run?.automation) return hostedViewCustodyRequired;
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
        if (fence.status !== 'ready') return hostedViewCustodyRequired;

        const { templateVersion, templateCiphertext } = run.automation;
        const observation = parseAutomationObservationOnlyDefinitionV1(templateCiphertext);
        const pin = observation?.brokerDelivery;
        if (pin) {
            if (!pin.input) return brokerDeliveryRearmRequired;
            const prior = await readPreviousHostedDataViewAlertObservation(tx, claim, pin.permission);
            return { kind: 'broker' as const, pin: { ...pin, input: pin.input },
                brokerDeliveryReview: observation.brokerDeliveryReview,
                previousObservation: prior?.observation ?? null, inboxOwed: prior?.inboxOwed ?? [],
                plainName: fence.account.currentness.encryptionMode === 'plain' ? run.automation.name : undefined };
        }
        const ready = await (async () => {
            if (fence.account.currentness.encryptionMode === 'plain') {
                const subject = readPlainHostedDataViewDeliverySubject(observation);
                if (!subject) return { kind: 'sourceOnly' } as const;
                if (readDeploymentCredentialCustody() === 'broker') return brokerDeliveryRearmRequired;
                return readCurrentPlainHostedDataViewDeliveryInTx(tx, {
                    accountId, target: { dataViewId, revision: dataViewRevision }, subject,
                });
            }
            const binding = await readHostedDataViewDeliveryBindingInTx(tx, { accountId, dataViewId, dataViewRevision });
            if (!binding) return { kind: 'sourceOnly' } as const;
            if (readDeploymentCredentialCustody() === 'broker') return brokerDeliveryRearmRequired;
            const arm = await readCurrentHostedChannelsArmInTx(tx, { accountId, automationId, dataViewId, dataViewRevision });
            if (!arm?.custody) return null;
            return arm.intent === 'alert'
                ? { intent: arm.intent, condition: arm.condition, destination: arm.destination }
                : { intent: arm.intent, destination: arm.destination };
        })();
        if (!ready) return hostedViewCustodyRequired;
        if ('kind' in ready) return ready;
        const recoverCustody = fence.account.currentness.encryptionMode === 'e2ee';
        if (ready.intent === 'digest') {
            return { kind: 'ready' as const, templateVersion, ...ready, recoverCustody,
                retry: claim.attempt > 1 ? run.dataViewResultCiphertext ?? undefined : undefined };
        }

        const priorAttempt = claim.attempt > 1 ? await tx.automationRunEvent.findFirst({
            where: { runId, type: hostedAlertRetryEvent }, select: { payload: true },
        }) : null;
        const retry = priorAttempt ? hostedAlertReplaySchema.parse(JSON.parse(decryptString(
            hostedAlertRetryKeyPath(accountId, runId), decodeBase64(z.object({ sealed: z.string() }).parse(priorAttempt.payload).sealed),
        ))) : undefined;
        return { kind: 'ready' as const, templateVersion, ...ready, recoverCustody, retry };
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'automation-cloud-view-alert' });
}

type ArmedHostedDataViewDelivery = Extract<Awaited<ReturnType<typeof readHostedDataViewDeliveryForClaim>>, { kind: 'ready' }>;
export type ArmedHostedDataViewAlert = Extract<ArmedHostedDataViewDelivery, { intent: 'alert' }>;
export type ArmedHostedDataViewDigest = Extract<ArmedHostedDataViewDelivery, { intent: 'digest' }>;

const hostedAlertObservationKeyPath = (accountId: string, runId: string) =>
    ['storage', 'dataViews', accountId, 'alert-observation', runId];

export async function decideHostedDataViewAlertObservation(input: Readonly<{
    claim: CloudDataViewClaim;
    condition: ArmedHostedDataViewAlert['condition'];
    evaluation: MetricAnomalyEvaluation;
    periodTo?: number;
}>) {
    const { claim, evaluation, periodTo } = input;
    if (periodTo === undefined || (evaluation.kind !== 'anomaly' && evaluation.kind !== 'normal')) {
        return { kind: 'skip' } as const;
    }
    const prior = (await readPreviousHostedDataViewAlertObservation(db, claim))?.observation ?? null;
    return decideWorkflowMetricAlertObservation({ ...input, prior, now: Date.now() });
}

async function readPreviousHostedDataViewAlertObservation(reader: Pick<Tx, 'automationRun'>,
    claim: CloudDataViewClaim, permission?: BrokerPermissionRefV1) {
    const previous = await reader.automationRun.findFirst({
        where: {
            accountId: claim.requesterAccountId, automationId: claim.automationId, triggerId: claim.triggerId,
            cloudJobKind: claim.jobKind, events: { some: { type: hostedAlertObservationEvent } },
        },
        orderBy: [{ finishedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, causeTriggerRevision: true, cloudDataViewId: true, cloudDataViewRevision: true,
            events: { where: { type: hostedAlertObservationEvent }, select: { payload: true }, take: 1 } },
    });
    if (!previous) return null;
    const { sealed, sealedInboxOwed } = z.object({
        sealed: z.string(), sealedInboxOwed: z.string().optional(),
    }).parse(previous.events[0]?.payload);
    const keyPath = hostedAlertObservationKeyPath(claim.requesterAccountId, previous.id);
    const observation = WorkflowAlertConditionStateV1Schema.parse(JSON.parse(decryptString(keyPath, decodeBase64(sealed))));
    const inboxOwed = permission && sealedInboxOwed !== undefined && previous.causeTriggerRevision === claim.causeTriggerRevision
        && previous.cloudDataViewId === claim.dataViewId && previous.cloudDataViewRevision === claim.dataViewRevision
        ? z.strictObject({ permission: BrokerPermissionRefV1Schema, notices: z.array(HostedDataViewInboxNoticeSchema) })
            .parse(JSON.parse(decryptString(keyPath, decodeBase64(sealedInboxOwed))))
        : null;
    return { observation, inboxOwed: inboxOwed !== null && permission
        && inboxOwed.permission.permissionId === permission.permissionId
        && inboxOwed.permission.permissionDigest === permission.permissionDigest ? inboxOwed.notices : [] };
}

export async function heartbeatCloudAutomationRun(params: { runId: string; workerId: string; attempt: number }): Promise<boolean> {
    const now = new Date();
    const updated = await db.automationRun.updateMany({ where: { id: params.runId, cloudJobKind: { not: null },
        claimedByWorkerId: params.workerId, attempt: params.attempt, state: { in: ['claimed', 'running'] },
        leaseExpiresAt: workerLeaseActiveWhere(now) },
    data: { leaseExpiresAt: resolveWorkerLeaseExpiresAt({ now, leaseDurationMs: CLOUD_AUTOMATION_LEASE_MS }) } });
    return updated.count === 1;
}

export async function startCloudAutomationRun(params: { runId: string; workerId: string; attempt: number }): Promise<boolean> {
    const now = new Date();
    const updated = await db.automationRun.updateMany({ where: { id: params.runId, cloudJobKind: { not: null },
        claimedByWorkerId: params.workerId, attempt: params.attempt, state: 'claimed',
        leaseExpiresAt: workerLeaseActiveWhere(now) },
    data: { state: 'running', startedAt: now,
        leaseExpiresAt: resolveWorkerLeaseExpiresAt({ now, leaseDurationMs: CLOUD_AUTOMATION_LEASE_MS }),
        revision: { increment: 1 } } });
    return updated.count === 1;
}

export type CloudAutomationRunOutcome =
    | Readonly<{ kind: 'succeeded'; errorCode?: string; deliveryOutcome?: HostedDataViewDeliveryOutcome;
        alertObservation?: WorkflowAlertConditionStateV1 }>
    | Readonly<{ kind: 'failed' | 'outcome_uncertain'; errorCode?: string; alertObservation?: WorkflowAlertConditionStateV1 }>
    | Readonly<{ kind: 'retry'; dueAt: number; alertObservation?: WorkflowAlertConditionStateV1; errorCode?: string }>;

async function recordRetriedHostedDataViewInboxInTx(tx: Tx, input: Readonly<{
    run: Pick<CloudRunCandidate, 'accountId' | 'automationId' | 'triggerId' | 'causeTriggerRevision'
        | 'cloudDataViewId' | 'cloudDataViewRevision'>;
    toldByRunId: ReadonlyMap<string, true | WorkflowCheckToldNoticeV1>;
    encryptionMode: 'plain' | 'e2ee';
}>): Promise<void> {
    const { toldByRunId, encryptionMode, run: {
        accountId, automationId, triggerId, causeTriggerRevision, cloudDataViewId, cloudDataViewRevision,
    } } = input;
    const rows: RowValueUpdate[] = [];
    for (const runIds of portableQueryChunks({ values: [...toldByRunId.keys()], bindingsPerValue: 1, fixedBindings: 8 })) {
        const events = await tx.automationRunEvent.findMany({
            where: { runId: { in: [...runIds] }, type: hostedAlertObservationEvent, run: {
                accountId, automationId, triggerId, causeTriggerRevision, cloudDataViewId, cloudDataViewRevision, cloudJobKind: 'data_view_run',
            } },
            select: { id: true, runId: true, payload: true },
        });
        for (const event of events) {
            const told = toldByRunId.get(event.runId);
            const payload = readRecord(event.payload);
            const reading = WorkflowCheckReadingV1Schema.safeParse(payload.reading).data;
            if (told === undefined || reading?.told !== false) continue;
            const updated = projectBrokerDataViewReadingV1({ ...reading, told }, encryptionMode);
            rows.push({ where: { id: event.id }, set: { payload: JSON.stringify({ ...payload, reading: updated }) } });
        }
    }
    if (!await updateRowsFromValuesInTx(tx, { table: 'AutomationRunEvent', setTypes: { payload: 'jsonb' }, rows })) {
        throw new Error('Inbox retry lost its original check reading while settling');
    }
}

export async function settleCloudAutomationRun(params: { runId: string; workerId: string; attempt: number;
    outcome: CloudAutomationRunOutcome;
    socialPublicationUsage?: 'used' | 'unused';
    projection?: Readonly<{ ciphertext: Uint8Array; rowCount: number }>;
    reading?: WorkflowCheckReadingV1;
    sealedReading?: BrokerDataViewSealedReadingV1;
    investigation?: HomeViewCheckInvestigationV1;
    dataViewInboxOwed?: readonly HostedDataViewInboxNotice[];
    dataViewInboxOwedPermission?: BrokerPermissionRefV1;
    dataViewInboxTold?: ReadonlyMap<string, true | WorkflowCheckToldNoticeV1>;
    growth?: Readonly<{ placementRevision: number; onCommitted?: () => Promise<void> } & (
        { kind: 'seo_crawl'; rows: readonly GrowthRow[] } | { kind: 'gsc_sync'; snapshot: GscSnapshot }
    )>;
    workflowOutput?: CloudWorkflowTemplateOutput;
    /** Prepare the Environment and publication audience before locking Accounts and the Run. */
    deploymentVersionClose?: Readonly<{
        writesNotice: boolean;
        prepare: (tx: Tx) => Promise<Readonly<{ accountIds: readonly string[]; apply: () => Promise<void> }> | null>;
    }>;
}): Promise<boolean> {
    const settlement = await inTx(async tx => {
        const now = new Date();
        const run = await tx.automationRun.findFirst({ where: { id: params.runId, cloudJobKind: { not: null },
            claimedByWorkerId: params.workerId, attempt: params.attempt, state: 'running',
            leaseExpiresAt: workerLeaseActiveWhere(now) }, select: { accountId: true, revision: true,
            cloudDataViewId: true, cloudDataViewRevision: true, startedAt: true, cloudJobKind: true,
            cloudSiteId: true, cloudScheduledPostId: true, cloudTeamId: true, cloudGrowthTarget: true,
            triggerId: true, causeTriggerRevision: true, automationId: true, causeKind: true,
            admittedPresetPlacement: true } });
        if (!run) return false;
        const isVersionClose = run.cloudJobKind === DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND;
        if (params.deploymentVersionClose) {
            if (!isVersionClose || (params.outcome.kind !== 'succeeded' && params.outcome.kind !== 'failed')) return false;
        } else if (isVersionClose && params.outcome.kind === 'succeeded') return false;
        const preparedVersionClose = await params.deploymentVersionClose?.prepare(tx);
        const check = run.cloudJobKind === 'data_view_run' && params.outcome.kind !== 'retry'
            && params.outcome.alertObservation && params.investigation !== undefined && run.automationId && run.triggerId && run.causeTriggerRevision !== null
            ? { automationId: run.automationId, triggerId: AutomationTriggerIdSchema.parse(run.triggerId), triggerRevision: run.causeTriggerRevision,
                investigation: params.investigation }
            : null;
        const crossingCandidates = check ? await readHomeViewCheckTriggerCandidatesInTx(tx, run.accountId, check) : [];
        const intent = check ? 'exclusive' : params.workflowOutput?.document || params.deploymentVersionClose?.writesNotice
            ? await resolveArtifactPublicationAdmissionIntent(tx) : 'content';
        const retainSourceLock = check || retiresManualSocialSchedule({ state: params.outcome.kind,
            errorCode: params.outcome.errorCode ?? null, run });
        const dataViewInboxTold = run.cloudJobKind === 'data_view_run' ? params.dataViewInboxTold : undefined;
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: run.accountId,
            runIds: [params.runId, ...(dataViewInboxTold?.keys() ?? [])],
            additionalAccountIds: preparedVersionClose?.accountIds,
            automationIds: [...(run.automationId && retainSourceLock ? [run.automationId] : []),
                ...crossingCandidates.map(trigger => trigger.automationId)] }, { intent });
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, run.accountId, intent);
        if (fence.status !== 'ready') return false;
        const socialTarget = run.cloudJobKind === 'social_publish' ? readCloudSocialRunTarget(run) : null;
        const postIds = socialTarget?.postIds;
        const grouped = postIds && postIds.length > 1;
        if (grouped && !await repairCloudSocialGroupReceiptsInTx(tx, params.runId, run, postIds)) return false;
        const socialReceipt = postIds && !grouped
            ? await readCloudSocialPublicationReceiptInTx(tx, run.accountId, params.runId) : null;
        if (socialReceipt) {
            if (!run.automationId || !run.cloudScheduledPostId || !run.cloudSiteId || !await repairScheduledSocialPostReceiptInTx(
                tx, run.accountId, { id: run.cloudScheduledPostId, automationId: run.automationId,
                    siteId: run.cloudSiteId, teamId: run.cloudTeamId,
                    triggerRevision: run.causeTriggerRevision, outcome: socialReceipt.outcome,
                    ...(socialTarget?.press ? { press: socialTarget.press.request } : {}) })) return false;
        }
        const retainProjection = params.projection && run.cloudDataViewId && run.cloudDataViewRevision !== null
            && run.startedAt && await retainHostedDataViewResultInTx(tx, {
                id: run.cloudDataViewId, accountId: run.accountId, revision: run.cloudDataViewRevision,
                runStartedAt: run.startedAt,
            });
        if (params.outcome.kind === 'retry') {
            if (run.cloudJobKind !== 'data_view_run' && run.cloudJobKind !== 'social_publish' && !isVersionClose) return false;
            const deferred = await tx.automationRun.updateMany({
                where: { id: params.runId, accountId: run.accountId, state: 'running', revision: run.revision,
                    leaseExpiresAt: workerLeaseActiveWhere(new Date()) },
                data: { state: 'queued', claimedByWorkerId: null, leaseExpiresAt: null, revision: { increment: 1 },
                    dueAt: new Date(params.outcome.dueAt),
                    ...(isVersionClose ? { errorCode: params.outcome.errorCode ?? null } : {}),
                    ...(retainProjection && params.projection ? {
                        dataViewResultCiphertext: new Uint8Array(params.projection.ciphertext),
                        dataViewResultRowCount: params.projection.rowCount,
                    } : {}) },
            });
            if (deferred.count !== 1) return false;
            if (params.outcome.alertObservation) await tx.automationRunEvent.create({
                data: { runId: params.runId, ts: now, type: hostedAlertRetryEvent, payload: { sealed: encodeBase64(encryptString(
                    hostedAlertRetryKeyPath(run.accountId, params.runId), JSON.stringify(params.outcome.alertObservation),
                )) } },
            });
            afterTx(tx, () => publishHomeWorkerWake('growth'));
            return true;
        }
        let outcome = socialReceipt
            ? socialReceipt.outcome.status === 'published' ? { kind: 'succeeded' as const }
                : { kind: 'outcome_uncertain' as const, errorCode: socialReceipt.outcome.status === 'partial'
                    ? 'social_partial' : 'social_outcome_unknown' }
            : params.outcome;
        const growth = params.growth;
        if (growth) {
            if (run.cloudJobKind !== growth.kind || run.cloudSiteId === null) return false;
            const active = await tx.automationRun.count({ where: { id: params.runId, cloudJobKind: growth.kind,
                claimedByWorkerId: params.workerId, attempt: params.attempt, state: 'running',
                leaseExpiresAt: workerLeaseActiveWhere(new Date()) } });
            if (active !== 1) return false;
            const store = createHostedGrowthStore(run.accountId);
            const stored = growth.kind === 'seo_crawl'
                ? await store.writeCrawlRowsInTx(tx, run.cloudSiteId, growth.placementRevision, params.runId, growth.rows)
                : await store.writeGscSnapshotInTx(tx, run.cloudSiteId, growth.placementRevision, growth.snapshot);
            if (!stored.ok) outcome = { kind: 'failed', errorCode: stored.error };
        }
        let workflowOutput;
        if (params.workflowOutput && outcome.kind === 'succeeded') {
            if (run.cloudJobKind !== 'workflow_template') return false;
            const active = await tx.automationRun.count({ where: { id: params.runId, revision: run.revision,
                claimedByWorkerId: params.workerId, attempt: params.attempt, state: 'running',
                leaseExpiresAt: workerLeaseActiveWhere(new Date()) } });
            if (active !== 1) return false;
            const saved = await settleCloudWorkflowTemplateOutputInTx(tx, {
                accountId: run.accountId, runId: params.runId, output: params.workflowOutput,
            });
            if (saved.ok) workflowOutput = saved;
            else outcome = { kind: 'failed', errorCode: saved.error };
        }
        const settled = await settleCloudRunInTx({ tx, runId: params.runId, accountId: run.accountId,
            ...(isVersionClose ? { heldLease: { workerId: params.workerId, attempt: params.attempt } } : {}),
            previousState: 'running', state: outcome.kind, errorCode: outcome.errorCode ?? null,
            now, revision: run.revision, run, workflowOutput, projection: retainProjection ? params.projection : undefined,
            socialPublicationUsage: params.socialPublicationUsage,
            deliveryOutcome: run.cloudJobKind === 'data_view_run' && outcome.kind === 'succeeded'
                && params.outcome.kind === 'succeeded' ? params.outcome.deliveryOutcome : undefined });
        if (!settled && (growth || workflowOutput)) throw new Error('Cloud effect lost its Run while settling');
        if (settled) await preparedVersionClose?.apply();
        if (settled && run.cloudJobKind === 'data_view_run' && (params.outcome.alertObservation || params.reading)) {
            const observation = params.outcome.alertObservation;
            const { encryptionMode } = fence.account.currentness;
            const reading = params.reading && projectBrokerDataViewReadingV1(params.reading, encryptionMode);
            const inboxOwed = encryptionMode === 'plain' ? params.dataViewInboxOwed
                : params.dataViewInboxOwed?.map(({ originRunId, kind, time }) => ({ originRunId, kind, time }));
            await tx.automationRunEvent.create({ data: { runId: params.runId, ts: now,
                type: observation ? hostedAlertObservationEvent : hostedAlertReadingEvent,
                payload: {
                    ...(observation ? { sealed: encodeBase64(encryptString(
                        hostedAlertObservationKeyPath(run.accountId, params.runId), JSON.stringify(observation),
                    )) } : {}),
                    ...(observation && params.dataViewInboxOwedPermission && inboxOwed?.length ? { sealedInboxOwed: encodeBase64(encryptString(
                        hostedAlertObservationKeyPath(run.accountId, params.runId),
                        JSON.stringify({ permission: params.dataViewInboxOwedPermission, notices: inboxOwed }),
                    )) } : {}),
                    ...(reading ? { reading, ...(params.sealedReading ? { sealedReading: params.sealedReading } : {}) } : {}),
                },
            } });
        }
        if (settled && dataViewInboxTold?.size) {
            await recordRetriedHostedDataViewInboxInTx(tx, {
                run, toldByRunId: dataViewInboxTold, encryptionMode: fence.account.currentness.encryptionMode,
            });
        }
        if (settled && check && run.cloudDataViewId !== null && run.cloudDataViewRevision !== null) {
            const account = await tx.account.findUniqueOrThrow({
                where: { id: run.accountId }, select: { encryptionModeUpdatedAt: true },
            });
            const source = await tx.automationTrigger.findFirst({
                where: { id: check.triggerId, automationId: check.automationId, revision: check.triggerRevision,
                    kind: 'schedule', enabled: true, deletedAt: null,
                    subjectKind: homeViewCheckStartsSubjectKind, subjectKey: String(account.encryptionModeUpdatedAt.getTime()),
                    automation: { accountId: run.accountId, enabled: true, deletedAt: null, cloudJobKind: 'data_view_run',
                        cloudDataViewId: run.cloudDataViewId, cloudDataViewRevision: run.cloudDataViewRevision },
                },
                select: { id: true },
            });
            const view = source && await tx.dataView.findFirst({
                where: { id: run.cloudDataViewId, accountId: run.accountId, revision: run.cloudDataViewRevision,
                    sourceKind: 'broker_delivery', invalidatedAt: null },
                select: { viewArtifactId: true },
            });
            if (view) await admitHomeViewCheckCrossingInTx({
                tx, accountId: run.accountId, accountFence: fence, now,
                source: { automationId: check.automationId, triggerId: check.triggerId, viewId: view.viewArtifactId,
                    viewRevision: run.cloudDataViewRevision },
                investigation: check.investigation,
            });
        }
        if (settled) afterTx(tx, () => publishHomeWorkerWake('growth'));
        if (settled && growth && outcome.kind === 'succeeded') return 'growth_committed' as const;
        return settled;
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'automation-cloud-settle' });
    if (settlement === 'growth_committed') await params.growth?.onCommitted?.();
    return settlement !== false;
}

/** A committed Cloud edit retires old due work under the definition publication lock. */
export async function invalidateCloudAutomationRunsInTx(tx: Tx, input: {
    accountId: string; automationId: string; now: Date;
    /** The change doesn't end work that has started; its worker settles it. */
    keepRunning?: boolean;
}): Promise<void> {
    const rows = await tx.automationRun.findMany({
        where: {
            accountId: input.accountId,
            automationId: input.automationId,
            cloudJobKind: { not: null },
            state: { in: input.keepRunning ? ['queued', 'claimed'] : ['queued', 'claimed', 'running'] },
        },
        select: {
            ...automationRunItemSelect,
            cloudGrowthUsageReservation: true,
        },
        orderBy: { id: 'asc' },
    });
    if (rows.length === 0) return;

    type CandidateEntry = Readonly<{
        run: AutomationRunItem;
        previousState: 'queued' | 'claimed' | 'running';
        blockReplyHandoff: boolean;
        cloudGrowthUsageReservation: unknown;
    }>;
    const partitions = new Map<string, {
        state: 'queued' | 'claimed' | 'running';
        revision: number;
        blockReplyHandoff: boolean;
        retainCrawlReservation: boolean;
        entries: CandidateEntry[];
    }>();
    for (const row of rows) {
        if (row.state !== 'queued' && row.state !== 'claimed' && row.state !== 'running') continue;
        // Social scheduling changes affect future occurrences; the admitted Run owns this publication.
        if (row.cloudJobKind === 'social_publish') continue;
        const run = projectAutomationOriginRun(row);
        if (!run) continue;
        const blockReplyHandoff = decodeAutomationRunCause(run).kind === 'conversation'
            && run.replyHandoffState === 'awaitingResult';
        const retainCrawlReservation = hasUnsettledCloudCrawlReservation(row);
        const key = `${row.state}:${row.revision}:${blockReplyHandoff ? 1 : 0}:${retainCrawlReservation ? 1 : 0}`;
        let bucket = partitions.get(key);
        if (!bucket) {
            bucket = { state: row.state, revision: row.revision, blockReplyHandoff, retainCrawlReservation, entries: [] };
            partitions.set(key, bucket);
        }
        bucket.entries.push({
            run,
            previousState: row.state,
            blockReplyHandoff,
            cloudGrowthUsageReservation: row.cloudGrowthUsageReservation,
        });
    }
    if (partitions.size === 0) return;

    const settledEntries: Array<{
        run: AutomationRunItem;
        previousState: 'queued' | 'claimed' | 'running';
        cloudGrowthUsageReservation: unknown;
    }> = [];
    for (const bucket of partitions.values()) {
        for (const chunk of portableQueryChunks({ values: bucket.entries, bindingsPerValue: 1, fixedBindings: 12 })) {
            const ids = chunk.map((entry) => entry.run.id);
            const updated = await tx.automationRun.updateMany({
                where: {
                    id: { in: ids },
                    accountId: input.accountId,
                    state: bucket.state,
                    revision: bucket.revision,
                },
                data: {
                    state: 'failed',
                    errorCode: 'cloud_occurrence_superseded',
                    finishedAt: input.now,
                    ...(bucket.retainCrawlReservation ? {} : { leaseExpiresAt: null }),
                    revision: { increment: 1 },
                    updatedAt: input.now,
                    ...(bucket.blockReplyHandoff
                        ? { replyHandoffState: 'blocked', replyHandoffDueAt: null }
                        : {}),
                },
            });
            if (updated.count === 0) continue;
            let transitionedIds: ReadonlySet<string> | null = null;
            if (updated.count < chunk.length) {
                const confirmed = await tx.automationRun.findMany({
                    where: {
                        id: { in: ids },
                        accountId: input.accountId,
                        state: 'failed',
                        errorCode: 'cloud_occurrence_superseded',
                        finishedAt: input.now,
                        revision: bucket.revision + 1,
                    },
                    select: { id: true },
                });
                transitionedIds = new Set(confirmed.map((row) => row.id));
            }
            for (const entry of chunk) {
                if (transitionedIds && !transitionedIds.has(entry.run.id)) continue;
                settledEntries.push({
                    run: {
                        ...entry.run,
                        state: 'failed',
                        errorCode: 'cloud_occurrence_superseded',
                        finishedAt: input.now,
                        leaseExpiresAt: bucket.retainCrawlReservation ? entry.run.leaseExpiresAt : null,
                        revision: entry.run.revision + 1,
                        updatedAt: input.now,
                        ...(entry.blockReplyHandoff
                            ? { replyHandoffState: 'blocked' as const, replyHandoffDueAt: null }
                            : {}),
                    },
                    previousState: entry.previousState,
                    cloudGrowthUsageReservation: entry.cloudGrowthUsageReservation,
                });
            }
        }
    }
    if (settledEntries.length === 0) return;
    settledEntries.sort((left, right) => (left.run.id < right.run.id ? -1 : left.run.id > right.run.id ? 1 : 0));

    const growthRuns = settledEntries
        .filter((entry) => (entry.run.cloudJobKind === 'gsc_sync' || entry.run.cloudJobKind === 'seo_crawl')
            && entry.run.leaseExpiresAt === null && entry.cloudGrowthUsageReservation !== null)
        .map((entry) => ({
            id: entry.run.id,
            cloudJobKind: entry.run.cloudJobKind,
            cloudGrowthUsageReservation: entry.cloudGrowthUsageReservation,
        }));
    if (growthRuns.length > 0) {
        await settleCloudGrowthOccurrenceUsageBatchInTx(tx, {
            accountId: input.accountId,
            runs: growthRuns,
            settled: false,
            disposition: 'terminal',
        });
    }

    await applyBatchAutomationRunTerminalEffectsTx({
        tx,
        accountId: input.accountId,
        state: 'failed',
        now: input.now,
        entries: settledEntries.map((entry) => ({
            run: entry.run,
            previousState: entry.previousState,
        })),
    });

    const invalidatedIds = settledEntries.map((entry) => entry.run.id);
    afterTx(tx, () => {
        for (const runId of invalidatedIds) publishHomeWorkerWake('growth', runId);
    });
}

async function readSocialPublicationUsageAtStopInTx(tx: Tx, runId: string, run: Readonly<{
    accountId: string; automationId: string | null; cloudSiteId: string | null; cloudTeamId: string | null;
    cloudScheduledPostId: string | null; cloudGrowthTarget: unknown; causeKind: string | null;
    causeTriggerRevision: number | null; startedAt: Date | null; admittedPresetPlacement: unknown;
}>) {
    const target = readCloudSocialRunTarget(run);
    if (!target || target.press || !run.automationId || !run.cloudSiteId || !run.startedAt) return;
    const startedAt = run.startedAt.getTime();
    const grouped = target.postIds.length > 1;
    let confirmed = false;
    let pendingBroker = false;
    for (const id of target.postIds) {
        const saved = (await readScheduledSocialPostInTx(tx, run.accountId, id))?.value;
        const revision = run.causeTriggerRevision ?? saved?.activeDraftRevision;
        const draft = saved && (revision === undefined ? saved : selectedScheduledDraft(saved, revision));
        const matchesRun = saved && saved.automationId === run.automationId && saved.siteId === run.cloudSiteId
            && (saved.teamId ?? null) === run.cloudTeamId;
        if (draft?.brokerPublication) {
            pendingBroker ||= matchesRun === true && run.causeKind === 'trigger';
            continue;
        }
        if (saved && draft && matchesRun) {
            const publishedAt = recordedPublicationTime(selectedScheduledOutcome(saved, revision));
            if (publishedAt !== undefined && publishedAt >= startedAt) {
                confirmed = true;
                continue;
            }
        }

        const receipt = await readCloudSocialPublicationReceiptInTx(tx, run.accountId, runId, grouped ? id : undefined);
        // The retained receipt belongs to this run even if its first post predates the run.
        if (!receipt || 'brokerOperationId' in receipt.outcome || receipt.outcome.posts.length === 0) continue;
        confirmed = true;
        await repairScheduledSocialPostReceiptInTx(tx, run.accountId, {
            id, automationId: run.automationId, siteId: run.cloudSiteId, teamId: run.cloudTeamId,
            triggerRevision: run.causeTriggerRevision, outcome: receipt.outcome,
        });
    }
    if (confirmed) return 'used' as const;
    if (pendingBroker) return 'pending_broker' as const;
}

export async function cancelCloudAutomationRunInTx(tx: Tx, input: {
    accountId: string; runId: string; now: Date;
}): Promise<boolean> {
    const run = await tx.automationRun.findFirst({ where: { id: input.runId,
        accountId: input.accountId, cloudJobKind: { not: null } },
        select: { accountId: true, state: true, cloudJobKind: true, revision: true, cloudGrowthUsageReservation: true,
            leaseExpiresAt: true, startedAt: true, automationId: true, causeKind: true, causeTriggerRevision: true, cloudSiteId: true,
            cloudTeamId: true, cloudScheduledPostId: true, cloudGrowthTarget: true, admittedPresetPlacement: true } });
    if (!run || run.cloudJobKind === DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND
        || (run.state !== 'queued' && run.state !== 'claimed' && run.state !== 'running')) return false;
    const uncertain = run.state === 'running' && run.cloudJobKind === 'social_publish';
    const socialPublicationUsage = uncertain && run.cloudGrowthUsageReservation !== null
        ? await readSocialPublicationUsageAtStopInTx(tx, input.runId, run) : undefined;
    const cancelled = await settleCloudRunInTx({ tx, runId: input.runId, accountId: input.accountId,
        previousState: run.state, state: uncertain ? 'outcome_uncertain' : 'cancelled',
        errorCode: uncertain ? 'cloud_effect_outcome_unknown' : null, now: input.now, revision: run.revision,
        retainCrawlReservation: hasUnsettledCloudCrawlReservation(run), socialPublicationUsage });
    if (cancelled) afterTx(tx, () => publishHomeWorkerWake('growth', input.runId));
    return cancelled;
}

export async function readNextCloudAutomationRunDeadline(): Promise<Date | null> {
    const [queued, leased] = await Promise.all([
        db.automationRun.findFirst({
            where: { cloudJobKind: { in: [...claimableCloudJobKinds] }, state: 'queued' },
            orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], select: { dueAt: true },
        }),
        db.automationRun.findFirst({ where: { ...cloudRunExpiryWhere, leaseExpiresAt: { not: null } }, orderBy: [{ leaseExpiresAt: 'asc' }, { id: 'asc' }],
            select: { leaseExpiresAt: true } }),
    ]);
    const deadlines = [queued?.dueAt, leased?.leaseExpiresAt]
        .filter((date): date is Date => date !== null && date !== undefined);
    return deadlines.length ? new Date(Math.min(...deadlines.map(date => date.getTime()))) : null;
}
