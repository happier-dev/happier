import { resolveEffectiveRetentionDomains } from '@/app/retention/config/retentionPolicyState';
import type { RetentionRule } from '@/app/retention/runtime/retentionRuleRegistry';
import { retainByAccountTier } from '@/app/retention/runtime/retentionTierBatches';
import { isSessionRetentionEnforcing, RETENTION_DAY_MS } from '@/app/retention/retentionNotice';
import { readElapsedSessionRetentionNoticeAccounts, resolveSessionRetentionNoticeIdentity } from '@/app/retention/sessionRetentionNoticeDelivery';
import type { LimitTable } from '@/app/plans/accountLimits';
import { expireSessionMessageToolOutputAtRevision } from '@/app/session/sessionMessageRevisionWrite';
import { db } from '@/storage/db';

export function createSessionToolOutputRetentionRule(table?: LimitTable): RetentionRule {
    const id = 'toolOutputs';
    const cloud = table?.ok === true && table.cloudCatalog;
    return retainByAccountTier(id, 'toolOutputRetentionDays', table, policy => {
        const domain = resolveEffectiveRetentionDomains(policy).toolOutputs;
        return domain.mode === 'delete_older_than' ? domain.days : null;
    }, ({ days, sessionRetentionDays, sessionWhere }) => {
        let after: { createdAt: Date; id: string } | undefined;
        return async ({ policy, batchSize, maxCandidatesPerRulePerRun, shouldContinue, dryRun, now, scanCursor }) => {
            const preview = dryRun || (cloud && !isSessionRetentionEnforcing(policy, now));
            const notice = cloud && sessionRetentionDays != null
                ? resolveSessionRetentionNoticeIdentity(policy, sessionRetentionDays)
                : null;
            if (cloud && !preview && !notice) return { id, deleted: 0, hasMore: false };
            if (scanCursor) {
                const separator = scanCursor.indexOf(':');
                const createdAt = new Date(Number(scanCursor.slice(0, separator)));
                const id = scanCursor.slice(separator + 1);
                if (separator > 0 && id && Number.isFinite(createdAt.getTime())) after = { createdAt, id };
            }
            const cutoff = new Date(now.getTime() - days * RETENTION_DAY_MS);
            const take = Math.min(batchSize, maxCandidatesPerRulePerRun ?? batchSize);
            const rows = await db.sessionMessage.findMany({
                where: {
                    createdAt: after ? { gte: after.createdAt, lt: cutoff } : { lt: cutoff },
                    ...(after ? {
                        OR: [
                            { createdAt: { gt: after.createdAt } },
                            { createdAt: after.createdAt, id: { gt: after.id } },
                        ],
                    } : {}),
                    ...(sessionWhere ? { session: sessionWhere } : {}),
                    toolOutputBytes: { not: null },
                    toolOutputExpiredAfterDays: null,
                },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take,
                select: {
                    id: true, sessionId: true, seq: true, rowRevision: true, createdAt: true, updatedAt: true,
                    session: cloud && !preview ? { select: { accountId: true } } : false,
                },
            });
            const elapsedNoticeAccounts = notice && !preview
                ? await readElapsedSessionRetentionNoticeAccounts(notice, [...new Set(rows.map(row => row.session.accountId))], now)
                : null;

            let examined = 0;
            let deleted = 0;
            for (const row of rows) {
                if (shouldContinue?.() === false) break;
                if (preview || ((!elapsedNoticeAccounts || elapsedNoticeAccounts.has(row.session.accountId))
                    && await expireSessionMessageToolOutputAtRevision({ ...row, cutoff, now, days, sessionWhere }))) {
                    deleted += 1;
                }
                after = { createdAt: row.createdAt, id: row.id };
                examined += 1;
            }
            return { id, deleted, removed: preview ? 0 : deleted, candidatesExamined: examined, hasMore: examined < rows.length || rows.length === take,
                nextScanCursor: after ? `${after.createdAt.getTime()}:${after.id}` : undefined };
        };
    }, ({ dryRun, policy, now }) => !dryRun && (!cloud || isSessionRetentionEnforcing(policy, now)));
}
