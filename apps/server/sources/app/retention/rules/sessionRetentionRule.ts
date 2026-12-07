import { db } from '@/storage/db';
import { activityCache } from '@/app/presence/sessionCache';
import type { Prisma } from '@prisma/client';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { removeSessionCloudCopyInTx } from '@/app/session/delete/removeSessionCloudCopyInTx';
import { retentionEligibleSessionWhere } from '@/app/retention/retentionEligibleSessionWhere';
import type { InactiveSessionRetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';
import { inTx } from '@/storage/inTx';
import { readElapsedSessionRetentionNoticeAccounts, type SessionRetentionNoticeIdentity } from '@/app/retention/sessionRetentionNoticeDelivery';

export async function pruneInactiveSessionsOnce(params: {
    mode: InactiveSessionRetentionPolicy['mode'];
    cutoff: Date;
    batchSize: number;
    dryRun: boolean;
    afterSessionId?: string;
    sessionWhere?: Prisma.SessionWhereInput;
    now?: Date;
    notice: SessionRetentionNoticeIdentity | null;
}): Promise<{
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

    const elapsedNoticeAccounts = params.notice
        ? await readElapsedSessionRetentionNoticeAccounts(params.notice, [...new Set(candidates.map(candidate => candidate.accountId))], params.now ?? new Date())
        : new Set<string>();
    let deleted = 0;
    for (const candidate of candidates) {
        if (!elapsedNoticeAccounts.has(candidate.accountId)) continue;
        if (activityCache.isSessionObservedActive(candidate.id)) {
            continue;
        }
        const removed = params.mode === 'remove_cloud_copy'
            ? await inTx(tx => removeSessionCloudCopyInTx(tx, {
                sessionId: candidate.id, eligible, now: params.now ?? new Date(),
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
        candidatesExamined: candidates.length,
        hasMore: candidates.length === limit,
        nextSessionId: candidates[candidates.length - 1]?.id ?? null,
    };
}

export async function runSessionRetentionRule(params: {
    mode: InactiveSessionRetentionPolicy['mode'];
    cutoff: Date;
    batchSize: number;
    dryRun: boolean;
    afterSessionId?: string;
    maxDeletesPerRulePerRun: number;
    sessionWhere?: Prisma.SessionWhereInput;
    now?: Date;
    notice: SessionRetentionNoticeIdentity | null;
}): Promise<{
    deleted: number;
    candidatesExamined: number;
    hasMore: boolean;
    nextSessionId: string | null;
}> {
    const limit = Math.max(1, Math.min(params.batchSize, params.maxDeletesPerRulePerRun));
    return await pruneInactiveSessionsOnce({
        mode: params.mode,
        cutoff: params.cutoff,
        batchSize: limit,
        dryRun: params.dryRun,
        afterSessionId: params.afterSessionId,
        sessionWhere: params.sessionWhere,
        now: params.now,
        notice: params.notice,
    });
}
