import { z } from 'zod';

import { selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';
import { reserveHostedGrowthUsageInTx } from '@/app/plans/accountPlanEntitlement';
import { settleHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { inTx, type Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { workerLeaseActiveWhere } from '@/app/workers/workerLeaseContract';

export type CloudGrowthAttempt = Readonly<{
    runId: string; accountId: string; workerId: string; attempt: number;
}>;

const storedReservation = z.strictObject({
    ownerKind: z.enum(['account', 'team']),
    ownerId: z.string().min(1),
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});

export async function reserveCloudGrowthOccurrenceUsage(
    attempt: CloudGrowthAttempt, env: NodeJS.ProcessEnv, signal?: AbortSignal,
) {
    return await inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: attempt.accountId, runIds: [attempt.runId] });
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, attempt.accountId, 'content');
        if (fence.status !== 'ready') return { ok: false as const, error: 'growth_job_cancelled' };
        const now = new Date();
        const run = await tx.automationRun.findFirst({
            where: { id: attempt.runId, accountId: attempt.accountId, state: 'running',
                claimedByWorkerId: attempt.workerId, attempt: attempt.attempt, leaseExpiresAt: workerLeaseActiveWhere(now) },
            select: { cloudJobKind: true, cloudTeamId: true, cloudGrowthUsageReservation: true },
        });
        if (run?.cloudJobKind !== 'gsc_sync' && run?.cloudJobKind !== 'social_publish') {
            return { ok: false as const, error: 'growth_job_cancelled' };
        }
        if (run.cloudGrowthUsageReservation !== null) return { ok: true as const };
        const reservation = await reserveHostedGrowthUsageInTx(tx, {
            accountId: attempt.accountId, teamId: run.cloudTeamId, env, now,
            metric: selectVerifiedCloudGrowthJob(run.cloudJobKind).metric, units: 1,
        });
        if (!reservation.ok) return reservation;
        const { ownerKind, ownerId, period } = reservation.bucket;
        await tx.automationRun.update({ where: { id: attempt.runId }, data: {
            cloudGrowthUsageReservation: { ownerKind, ownerId, period },
        } });
        return { ok: true as const };
    }, { isolationLevel: 'ReadCommitted', signal, transactionClass: 'hosted-growth-usage' });
}

/** Call inside the transaction that changes the Run's lease or terminal state. */
export async function settleCloudGrowthOccurrenceUsageInTx(
    tx: Tx, runId: string, accountId: string, settled: boolean,
): Promise<void> {
    const run = await tx.automationRun.findUnique({ where: { id: runId },
        select: { cloudJobKind: true, cloudGrowthUsageReservation: true },
    });
    if (!run || run.cloudGrowthUsageReservation === null) return;
    if (run.cloudJobKind !== 'gsc_sync' && run.cloudJobKind !== 'social_publish') {
        throw new Error('Invalid Cloud Growth reservation job kind');
    }
    const reservation = storedReservation.parse(run.cloudGrowthUsageReservation);
    await settleHostedUsageBucketInTx(tx, {
        ...reservation, accountId, metric: selectVerifiedCloudGrowthJob(run.cloudJobKind).metric,
        reservedDelta: 1, settledDelta: settled ? 1 : 0,
    });
    await tx.automationRun.update({ where: { id: runId }, data: { cloudGrowthUsageReservation: prismaRuntime.DbNull } });
}

/** Account erasure already holds the exclusive Account fence, ahead of the FK cascade. */
export async function releaseErasedAccountCloudGrowthUsageInTx(tx: Tx, accountId: string): Promise<void> {
    const runs = await tx.automationRun.findMany({ where: {
        accountId, cloudGrowthUsageReservation: { not: prismaRuntime.DbNull },
    }, select: { id: true }, orderBy: { id: 'asc' } });
    for (const { id } of runs) await settleCloudGrowthOccurrenceUsageInTx(tx, id, accountId, false);
}
