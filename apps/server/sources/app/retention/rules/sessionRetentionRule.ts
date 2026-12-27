import { db } from '@/storage/db';
import { activityCache } from '@/app/presence/sessionCache';
import type { Prisma } from '@prisma/client';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { removeSessionCloudCopyInTx } from '@/app/session/delete/removeSessionCloudCopyInTx';
import { retentionEligibleSessionWhere } from '@/app/retention/retentionEligibleSessionWhere';
import type { InactiveSessionRetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import type { LimitTable } from '@/app/plans/accountLimits';
import { readAccountPlanEntitlementsInTx } from '@/app/plans/accountPlanEntitlement';
import { readElapsedSessionRetentionNoticeAccounts, type SessionRetentionNoticeIdentity } from '@/app/retention/sessionRetentionNoticeDelivery';

type SessionRetentionBatch = {
    mode: InactiveSessionRetentionPolicy['mode'];
    cutoff: Date;
    batchSize: number;
    dryRun: boolean;
    afterSessionId?: string;
    sessionWhere?: Prisma.SessionWhereInput;
    now?: Date;
    notice: SessionRetentionNoticeIdentity | null;
    limitTable?: Extract<LimitTable, { ok: true }>;
    shouldContinue?: () => boolean;
};

export async function pruneInactiveSessionsOnce(params: SessionRetentionBatch): Promise<{
    deleted: number;
    candidatesExamined: number;
    hasMore: boolean;
    nextSessionId: string | null;
}> {
    const limit = Math.max(1, params.batchSize);
    const eligible = retentionEligibleSessionWhere(params.cutoff, params.mode, params.sessionWhere);
    const candidates = await db.session.findMany({
        where: {
            ...eligible,
            ...(params.afterSessionId ? { id: { gt: params.afterSessionId } } : null),
        },
        orderBy: { id: 'asc' },
        take: limit,
        select: {
            id: true,
            accountId: true,
        },
    });

    if (params.dryRun) {
        return {
            deleted: candidates.length,
            candidatesExamined: candidates.length,
            hasMore: candidates.length === limit,
            nextSessionId: candidates[candidates.length - 1]?.id ?? null,
        };
    }

    const now = params.now ?? new Date();
    const elapsedNoticeAccounts = params.notice
        ? await readElapsedSessionRetentionNoticeAccounts(params.notice, [...new Set(candidates.map(candidate => candidate.accountId))], now)
        : new Set<string>();
    const { limitTable } = params;
    const entitlements = limitTable && elapsedNoticeAccounts.size > 0
        ? await inReadSnapshot(tx => readAccountPlanEntitlementsInTx(
            tx, [...elapsedNoticeAccounts], limitTable, now, { includeVoiceBilling: false },
        ))
        : null;

    let deleted = 0;
    let candidatesExamined = 0;
    let nextSessionId: string | null = null;
    for (const candidate of candidates) {
        if (params.shouldContinue?.() === false) break;
        candidatesExamined++;
        nextSessionId = candidate.id;
        if (!elapsedNoticeAccounts.has(candidate.accountId)) continue;
        if (entitlements && entitlements.get(candidate.accountId)?.resolved.graceEndsAt !== null) continue;
        if (activityCache.isSessionObservedActive(candidate.id)) {
            continue;
        }
        const removed = params.mode === 'remove_cloud_copy'
            ? await inTx(tx => removeSessionCloudCopyInTx(tx, {
                sessionId: candidate.id, eligible, now,
            }), { isolationLevel: 'ReadCommitted', transactionClass: 'session-cloud-copy-retention' })
            : (await deleteOwnedSession({
                sessionId: candidate.id, reason: 'retention_policy', sessionWhereGuard: eligible,
            })).ok;
        if (removed) {
            deleted += 1;
        }
    }
    return {
        deleted,
        candidatesExamined,
        hasMore: candidatesExamined < candidates.length || candidates.length === limit,
        nextSessionId,
    };
}

export async function runSessionRetentionRule(params: SessionRetentionBatch & {
    maxDeletesPerRulePerRun: number;
}) {
    const { maxDeletesPerRulePerRun, ...batch } = params;
    const batchSize = Math.max(1, Math.min(batch.batchSize, maxDeletesPerRulePerRun));
    return await pruneInactiveSessionsOnce({ ...batch, batchSize });
}
