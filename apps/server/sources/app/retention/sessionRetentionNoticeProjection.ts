import { computeSessionLeavesAt } from '@happier-dev/protocol';
import { readAccountPlanEntitlementInTx } from '@/app/plans/accountPlanEntitlement';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import type { Tx } from '@/storage/inTx';

import { readRetentionPolicyFromEnv } from './config/readRetentionPolicyFromEnv';
import { retentionEligibleSessionWhere } from './retentionEligibleSessionWhere';
import { resolveRetentionNoticeRule, RETENTION_DAY_MS } from './retentionNotice';
import { readSessionRetentionNoticeDeadline } from './sessionRetentionNoticeDelivery';

export async function readAccountLeavingNoticeInTx(tx: Tx, accountId: string, now: Date, env: NodeJS.ProcessEnv) {
    const policy = readRetentionPolicyFromEnv(env);
    const { mode } = policy.domains.sessions;
    if (!policy.enabled || mode === 'keep_forever') return null;
    const table = resolveLimitTable(env);
    if (!table.ok) return null;
    const entitlement = await readAccountPlanEntitlementInTx(tx, accountId, table, now);
    if (!entitlement) return null;
    const { resolved } = entitlement;
    const graceEndsAt = resolved.graceEndsAt?.getTime() ?? null;
    const remainingGrace = graceEndsAt === null ? null : graceEndsAt - now.getTime();
    const noticeDays = policy.noticeDays!;
    const rule = resolveRetentionNoticeRule({
        policy,
        now,
        graceEndsAt: graceEndsAt ?? resolved.previousGraceEndsAt?.getTime(),
        retentionDays: remainingGrace !== null && remainingGrace <= noticeDays * RETENTION_DAY_MS
            ? table.base.sessionRetentionDays
            : resolved.limits.sessionRetentionDays,
    });
    if (!rule || policy.startsAt === undefined) return null;
    const notice = { mode, startsAt: policy.startsAt, noticeDays: rule.noticeDays, retentionDays: rule.retentionDays };
    const { deadline, recorded } = await readSessionRetentionNoticeDeadline(notice, accountId, now, tx);
    return { rule: { ...rule, floorAt: Math.max(rule.floorAt, deadline) }, notice, recorded };
}

export function latestActivityMs(updatedAt: Date, lastActiveAt: Date) {
    return Math.max(updatedAt.getTime(), lastActiveAt.getTime());
}

type AccountLeavingNotice = NonNullable<Awaited<ReturnType<typeof readAccountLeavingNoticeInTx>>>;

export function accountLeavingSessionWhere(admission: AccountLeavingNotice, accountId: string, now: Date) {
    const { rule } = admission;
    const cutoff = new Date(now.getTime() + (rule.noticeDays - rule.retentionDays) * RETENTION_DAY_MS + 1);
    return { accountId, ...retentionEligibleSessionWhere(cutoff, admission.notice.mode) };
}

export async function projectAccountLeavingSessionDeadlinesInTx<Row extends { id: string }>(
    tx: Tx,
    sessions: Row[],
    accountId: string,
    now: Date,
    env: NodeJS.ProcessEnv | undefined,
): Promise<Row[]> {
    if (!env || sessions.length === 0) return sessions;
    const admission = await readAccountLeavingNoticeInTx(tx, accountId, now, env);
    if (!admission) return sessions;
    const candidates = await tx.session.findMany({
        where: { ...accountLeavingSessionWhere(admission, accountId, now), id: { in: sessions.map(row => row.id) } },
        select: { id: true, updatedAt: true, lastActiveAt: true },
    });
    if (candidates.length === 0) return sessions;
    const deadlines = new Map(candidates.map(row => [
        row.id, computeSessionLeavesAt(latestActivityMs(row.updatedAt, row.lastActiveAt), admission.rule),
    ]));
    return sessions.map(row => {
        const cloudCopyLeavesAt = deadlines.get(row.id);
        return cloudCopyLeavesAt === undefined ? row : { ...row, cloudCopyLeavesAt };
    });
}
