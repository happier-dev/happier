import { db } from '@/storage/db';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { resolveWorkerLeaseExpiresAt, workerLeaseActiveWhere, workerLeaseExpiredWhere } from '@/app/workers/workerLeaseContract';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { publishHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import { isVerifiedCloudGrowthJobKind } from '@/app/growth/verifiedCloudGrowthJobs';
import { AutomationCloudGscTargetSchema, type AutomationCloudGrowthTarget } from '@happier-dev/protocol/automations/automationApiV3';
import { readScheduledSocialPostInTx } from '@/app/growth/growthStore';
import { StoredCloudMediaHandoffsSchema, type StoredCloudMediaHandoff } from './automationCloudMediaHandoffs';
import { applyAutomationRunTerminalEffectsTx } from './automationRunSucceeded';

export const CLOUD_AUTOMATION_LEASE_MS = 30_000;

export type CloudAutomationClaim = Readonly<{
    runId: string;
    automationId: string;
    requesterAccountId: string;
    siteId: string;
    jobKind: 'social_publish' | 'gsc_sync';
    gscTarget: Extract<AutomationCloudGrowthTarget, { jobKind: 'gsc_sync' }> | null;
    scheduledPostId: string | null;
    teamId: string | null;
    mediaHandoffs: readonly StoredCloudMediaHandoff[];
    triggerId: string;
    causeTriggerRevision: number;
    causeScheduledFor: number;
    occurrenceKey: string;
    attempt: number;
    leaseExpiresAt: Date;
}>;

const cloudRunSelect = {
    id: true, accountId: true, automationId: true, cloudSiteId: true, cloudJobKind: true,
    cloudScheduledPostId: true, cloudTeamId: true, cloudMediaHandoffs: true, cloudGscTarget: true,
    state: true, dueAt: true, leaseExpiresAt: true, claimedByWorkerId: true,
    attempt: true, revision: true, triggerId: true, causeTriggerRevision: true,
    causeScheduledFor: true, occurrenceKey: true,
} as const;

async function settleCloudRunInTx(params: {
    tx: Tx; runId: string; accountId: string;
    previousState: 'queued' | 'claimed' | 'running'; state: 'cancelled' | 'failed' | 'succeeded' | 'outcome_uncertain';
    errorCode: string | null; now: Date; revision: number;
}) {
    const updated = await params.tx.automationRun.updateMany({
        where: { id: params.runId, accountId: params.accountId,
            state: params.previousState, revision: params.revision },
        data: { state: params.state, errorCode: params.errorCode, finishedAt: params.now,
            leaseExpiresAt: null, revision: { increment: 1 } },
    });
    if (updated.count !== 1) return false;
    await applyAutomationRunTerminalEffectsTx({ tx: params.tx, accountId: params.accountId,
        runId: params.runId, previousState: params.previousState, state: params.state, now: params.now });
    return true;
}

/** Claims one durable Cloud occurrence; the frozen Run remains the execution authority. */
export async function claimNextCloudAutomationRun(params: { workerId: string }): Promise<CloudAutomationClaim | null> {
    const visited = new Set<string>();
    while (true) {
        const now = new Date();
        const [queued, leased] = await Promise.all([
            db.automationRun.findFirst({ where: { cloudJobKind: { in: ['social_publish', 'gsc_sync'] },
                state: 'queued', dueAt: { lte: now }, id: { notIn: [...visited] } },
            orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], select: cloudRunSelect }),
            db.automationRun.findFirst({ where: { cloudJobKind: { in: ['social_publish', 'gsc_sync'] },
                state: { in: ['claimed', 'running'] }, leaseExpiresAt: workerLeaseExpiredWhere(now),
                id: { notIn: [...visited] } },
            orderBy: [{ leaseExpiresAt: 'asc' }, { id: 'asc' }], select: cloudRunSelect }),
        ]);
        const candidate = queued && leased
            ? queued.dueAt.getTime() <= (leased.leaseExpiresAt?.getTime() ?? Infinity) ? queued : leased
            : queued ?? leased;
        if (!candidate) return null;
        visited.add(candidate.id);
        const outcome = await inTx(async tx => {
            await acquireWorkflowPublicationLocksInTx(tx, { accountId: candidate.accountId, runIds: [candidate.id],
                ...(candidate.automationId ? { automationIds: [candidate.automationId] } : {}) });
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, candidate.accountId, 'content');
            if (fence.status !== 'ready') return { kind: 'skip' as const };
            const run = await tx.automationRun.findFirst({ where: { id: candidate.id, accountId: candidate.accountId },
                select: cloudRunSelect });
            if (!run || run.cloudSiteId === null
                || (run.cloudJobKind !== 'social_publish' && run.cloudJobKind !== 'gsc_sync')
                || !isVerifiedCloudGrowthJobKind(run.cloudJobKind)
                || run.automationId === null
                || run.triggerId === null || run.causeTriggerRevision === null
                || run.causeScheduledFor === null || run.occurrenceKey === null
                || !((run.state === 'queued' && run.dueAt <= now)
                    || ((run.state === 'claimed' || run.state === 'running')
                        && run.leaseExpiresAt !== null && run.leaseExpiresAt <= now))) {
                return { kind: 'skip' as const };
            }
            const previousState = run.state === 'queued' ? 'queued'
                : run.state === 'claimed' ? 'claimed' : 'running';
            if (run.state === 'running' && run.cloudJobKind === 'social_publish') {
                let receipt: Awaited<ReturnType<typeof readScheduledSocialPostInTx>> = null;
                if (run.cloudScheduledPostId) {
                    try { receipt = await readScheduledSocialPostInTx(tx, run.accountId, run.cloudScheduledPostId); }
                    catch { /* An unreadable receipt cannot prove the provider outcome. */ }
                }
                const saved = receipt?.value;
                const matching = saved?.automationId === run.automationId && saved.siteId === run.cloudSiteId
                    && (saved.teamId ?? null) === run.cloudTeamId
                    && saved.scheduledAt === run.causeScheduledFor.getTime();
                const outcome = matching && saved ? saved.outcome : null;
                const status = outcome && typeof outcome === 'object' && !Array.isArray(outcome)
                    && 'status' in outcome ? outcome.status : null;
                const errorCode = status === 'failed' && outcome && typeof outcome === 'object'
                    && 'code' in outcome && typeof outcome.code === 'string' ? outcome.code : null;
                const settledState = status === 'published' ? 'succeeded'
                    : status === 'failed' && errorCode ? 'failed' : 'outcome_uncertain';
                await settleCloudRunInTx({ tx, runId: run.id, accountId: run.accountId,
                    previousState: 'running', state: settledState,
                    errorCode: settledState === 'outcome_uncertain' ? 'cloud_effect_outcome_unknown' : errorCode,
                    now, revision: run.revision });
                return { kind: 'skip' as const };
            }
            const automation = await tx.automation.findFirst({ where: { id: run.automationId, accountId: run.accountId },
                select: { enabled: true, deletedAt: true, cloudSiteId: true, cloudJobKind: true,
                    cloudScheduledPostId: true, cloudTeamId: true, cloudMediaHandoffs: true, cloudGscTarget: true } });
            const trigger = await tx.automationTrigger.findFirst({ where: { id: run.triggerId,
                automationId: run.automationId }, select: { revision: true, enabled: true, deletedAt: true } });
            const handoffs = StoredCloudMediaHandoffsSchema.safeParse(run.cloudMediaHandoffs ?? []);
            const gscTarget = run.cloudJobKind === 'gsc_sync'
                ? AutomationCloudGscTargetSchema.safeParse(run.cloudGscTarget) : null;
            const current = automation?.enabled === true && automation.deletedAt === null
                && automation.cloudSiteId === run.cloudSiteId && automation.cloudJobKind === run.cloudJobKind
                && automation.cloudScheduledPostId === run.cloudScheduledPostId
                && automation.cloudTeamId === run.cloudTeamId
                && JSON.stringify(automation.cloudMediaHandoffs ?? []) === JSON.stringify(run.cloudMediaHandoffs ?? [])
                && JSON.stringify(automation.cloudGscTarget) === JSON.stringify(run.cloudGscTarget)
                && (run.cloudJobKind === 'social_publish'
                    ? run.cloudScheduledPostId !== null && run.cloudGscTarget === null
                    : gscTarget?.success === true && gscTarget.data.siteId === run.cloudSiteId
                        && run.cloudScheduledPostId === null && run.cloudTeamId === null && handoffs.data?.length === 0)
                && trigger?.enabled === true && trigger.deletedAt === null
                && trigger.revision === run.causeTriggerRevision && handoffs.success;
            if (!current) {
                await settleCloudRunInTx({ tx, runId: run.id, accountId: run.accountId,
                    previousState, state: 'failed', errorCode: 'cloud_occurrence_superseded',
                    now, revision: run.revision });
                return { kind: 'skip' as const };
            }
            const leaseExpiresAt = resolveWorkerLeaseExpiresAt({ now, leaseDurationMs: CLOUD_AUTOMATION_LEASE_MS });
            const updated = await tx.automationRun.updateMany({ where: {
                id: run.id, revision: run.revision, state: run.state,
                ...(run.state === 'queued' ? {} : { leaseExpiresAt: workerLeaseExpiredWhere(now) }),
            }, data: { state: 'claimed', claimedAt: now, claimedByWorkerId: params.workerId,
                leaseExpiresAt, attempt: { increment: 1 }, revision: { increment: 1 } } });
            if (updated.count !== 1) return { kind: 'skip' as const };
            await tx.automationRunEvent.create({ data: { runId: run.id, ts: now, type: 'claimed' } });
            return { kind: 'claimed' as const, claim: {
                runId: run.id, automationId: run.automationId, requesterAccountId: run.accountId,
                siteId: run.cloudSiteId, jobKind: run.cloudJobKind, scheduledPostId: run.cloudScheduledPostId,
                gscTarget: gscTarget?.success ? gscTarget.data : null,
                teamId: run.cloudTeamId, mediaHandoffs: handoffs.data!, triggerId: run.triggerId,
                causeTriggerRevision: run.causeTriggerRevision, causeScheduledFor: run.causeScheduledFor.getTime(),
                occurrenceKey: run.occurrenceKey, attempt: run.attempt + 1, leaseExpiresAt,
            } satisfies CloudAutomationClaim };
        }, { isolationLevel: 'ReadCommitted', transactionClass: 'automation-cloud-claim' });
        if (outcome.kind === 'claimed') return outcome.claim;
    }
    return null;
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

export async function settleCloudAutomationRun(params: { runId: string; workerId: string; attempt: number;
    outcome: { kind: 'succeeded' | 'failed' | 'outcome_uncertain'; errorCode?: string } }): Promise<boolean> {
    return inTx(async tx => {
        const now = new Date();
        const run = await tx.automationRun.findFirst({ where: { id: params.runId, cloudJobKind: { not: null },
            claimedByWorkerId: params.workerId, attempt: params.attempt, state: 'running',
            leaseExpiresAt: workerLeaseActiveWhere(now) }, select: { accountId: true, revision: true } });
        if (!run) return false;
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: run.accountId, runIds: [params.runId] });
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, run.accountId, 'content');
        if (fence.status !== 'ready') return false;
        const settled = await settleCloudRunInTx({ tx, runId: params.runId, accountId: run.accountId,
            previousState: 'running', state: params.outcome.kind, errorCode: params.outcome.errorCode ?? null,
            now, revision: run.revision });
        if (settled) afterTx(tx, () => publishHomeWorkerWake('growth'));
        return settled;
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'automation-cloud-settle' });
}

/** A committed Cloud edit retires old due work under the definition publication lock. */
export async function invalidateCloudAutomationRunsInTx(tx: Tx, input: {
    accountId: string; automationId: string; now: Date;
}): Promise<void> {
    const runs = await tx.automationRun.findMany({ where: { accountId: input.accountId,
        automationId: input.automationId, cloudJobKind: { not: null },
        state: { in: ['queued', 'claimed', 'running'] } },
        select: { id: true, state: true, cloudJobKind: true, revision: true } });
    const invalidatedIds: string[] = [];
    for (const run of runs) {
        if (run.state !== 'queued' && run.state !== 'claimed' && run.state !== 'running') continue;
        const uncertain = run.state === 'running' && run.cloudJobKind === 'social_publish';
        const invalidated = await settleCloudRunInTx({ tx, runId: run.id, accountId: input.accountId,
            previousState: run.state, state: uncertain ? 'outcome_uncertain' : 'failed',
            errorCode: uncertain ? 'cloud_effect_outcome_unknown' : 'cloud_occurrence_superseded',
            now: input.now, revision: run.revision });
        if (invalidated) invalidatedIds.push(run.id);
    }
    for (const runId of invalidatedIds) afterTx(tx, () => publishHomeWorkerWake('growth', runId));
}

export async function cancelCloudAutomationRunInTx(tx: Tx, input: {
    accountId: string; runId: string; now: Date;
}): Promise<boolean> {
    const run = await tx.automationRun.findFirst({ where: { id: input.runId,
        accountId: input.accountId, cloudJobKind: { not: null } },
        select: { state: true, cloudJobKind: true, revision: true } });
    if (!run || (run.state !== 'queued' && run.state !== 'claimed' && run.state !== 'running')) return false;
    const uncertain = run.state === 'running' && run.cloudJobKind === 'social_publish';
    const cancelled = await settleCloudRunInTx({ tx, runId: input.runId, accountId: input.accountId,
        previousState: run.state, state: uncertain ? 'outcome_uncertain' : 'cancelled',
        errorCode: uncertain ? 'cloud_effect_outcome_unknown' : null, now: input.now, revision: run.revision });
    if (cancelled) afterTx(tx, () => publishHomeWorkerWake('growth', input.runId));
    return cancelled;
}

export async function readNextCloudAutomationRunDeadline(): Promise<Date | null> {
    const [queued, leased] = await Promise.all([
        db.automationRun.findFirst({
            where: { cloudJobKind: { in: ['social_publish', 'gsc_sync'] }, state: 'queued' },
            orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], select: { dueAt: true },
        }),
        db.automationRun.findFirst({ where: { cloudJobKind: { in: ['social_publish', 'gsc_sync'] }, state: { in: ['claimed', 'running'] },
            leaseExpiresAt: { not: null } }, orderBy: [{ leaseExpiresAt: 'asc' }, { id: 'asc' }],
            select: { leaseExpiresAt: true } }),
    ]);
    const deadlines = [queued?.dueAt, leased?.leaseExpiresAt]
        .filter((date): date is Date => date !== null && date !== undefined);
    return deadlines.length ? new Date(Math.min(...deadlines.map(date => date.getTime()))) : null;
}
