import { computeSessionLeavesAt } from '@happier-dev/protocol';
import { readAccountPlanEntitlementInTx } from '@/app/plans/accountPlanEntitlement';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import type { Tx } from '@/storage/inTx';

import { readRetentionPolicyFromEnv } from './config/readRetentionPolicyFromEnv';
import type { InactiveSessionRetentionPolicy } from './config/retentionPolicyTypes';
import { retentionEligibleSessionWhere } from './retentionEligibleSessionWhere';
import { resolveRetentionNoticeRule, RETENTION_DAY_MS } from './retentionNotice';
import { readSessionRetentionNoticeDeadline } from './sessionRetentionNoticeDelivery';

export async function readAccountLeavingNoticeInTx(tx: Tx, accountId: string, now: Date, env: NodeJS.ProcessEnv) {
    const policy = readRetentionPolicyFromEnv(env);
    const { mode } = policy.domains.sessions;
    if (!policy.enabled || mode === 'keep_forever' || policy.startsAt === undefined) return null;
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
    if (!rule) return null;
    const notice = { mode, startsAt: policy.startsAt, noticeDays: rule.noticeDays, retentionDays: rule.retentionDays };
    const { deadline, recorded } = await readSessionRetentionNoticeDeadline(notice, accountId, now, tx);
    return { rule: { ...rule, floorAt: Math.max(rule.floorAt, deadline) }, notice, recorded };
}

export function latestActivityMs(updatedAt: Date, lastActiveAt: Date) {
    return Math.max(updatedAt.getTime(), lastActiveAt.getTime());
}

export type AccountLeavingNotice = NonNullable<Awaited<ReturnType<typeof readAccountLeavingNoticeInTx>>>;

export type AccountLeavingNoticeReader = () => Promise<AccountLeavingNotice | null>;

/** Lazily resolves the Account's retention notice at most once within one listing transaction. */
export function createTxAccountLeavingNoticeReader(
    tx: Tx,
    accountId: string,
    now: Date,
    env: NodeJS.ProcessEnv | undefined,
): AccountLeavingNoticeReader {
    let resolved: Promise<AccountLeavingNotice | null> | undefined;
    return () => {
        if (!env) return Promise.resolve(null);
        return resolved ??= readAccountLeavingNoticeInTx(tx, accountId, now, env);
    };
}

function accountLeavingCutoffMs(admission: AccountLeavingNotice, now: Date): number {
    const { rule } = admission;
    return now.getTime() + (rule.noticeDays - rule.retentionDays) * RETENTION_DAY_MS + 1;
}

export function accountLeavingSessionWhere(admission: AccountLeavingNotice, accountId: string, now: Date) {
    const cutoff = new Date(accountLeavingCutoffMs(admission, now));
    return { accountId, ...retentionEligibleSessionWhere(cutoff, admission.notice.mode) };
}

type ProjectableLeavingSessionRow = Readonly<{
    id: string;
    ownerAccountId?: string;
    active?: boolean;
    updatedAt?: number;
    activeAt?: number;
    cloudCopyLeftAt?: number | null;
    currentStorageState?: string;
    viewer?: Readonly<{
        relevance?: Readonly<{
            reasons?: readonly string[];
        }>;
    }>;
}>;

function isLeavingSessionStructuralCandidate(
    row: ProjectableLeavingSessionRow,
    accountId: string,
    mode: InactiveSessionRetentionPolicy['mode'],
): boolean {
    if (row.ownerAccountId !== undefined && row.ownerAccountId !== accountId) return false;
    if (row.active === true) return false;
    if (row.viewer?.relevance?.reasons?.includes('pinned_by_me') === true) return false;
    if (mode === 'remove_cloud_copy') {
        if (row.cloudCopyLeftAt != null) return false;
        if (
            row.currentStorageState !== undefined
            && row.currentStorageState !== 'hosted'
            && row.currentStorageState !== 'snapshot_complete'
        ) {
            return false;
        }
    }
    return true;
}

function isLeavingSessionCutoffCandidate(row: ProjectableLeavingSessionRow, cutoffMs: number): boolean {
    // Only `hosted` rows have an unbounded publication ceiling, so their projected
    // `updatedAt` and `activeAt` equal DB `updatedAt` and `lastActiveAt`. Non-hosted
    // rows (such as `snapshot_complete`) project observation/creation timestamps and
    // must remain checked against DB timestamps in `tx.session.findMany`.
    if (row.currentStorageState !== 'hosted') return true;
    if (typeof row.updatedAt === 'number' && row.updatedAt >= cutoffMs) return false;
    if (typeof row.activeAt === 'number' && row.activeAt >= cutoffMs) return false;
    return true;
}

export async function projectAccountLeavingSessionDeadlinesInTx<Row extends ProjectableLeavingSessionRow>(
    tx: Tx,
    sessions: Row[],
    accountId: string,
    now: Date,
    env: NodeJS.ProcessEnv | undefined,
    readLeavingNotice?: AccountLeavingNoticeReader,
): Promise<Row[]> {
    if (!env || sessions.length === 0) return sessions;
    const policy = readRetentionPolicyFromEnv(env);
    const { mode } = policy.domains.sessions;
    if (!policy.enabled || mode === 'keep_forever' || policy.startsAt === undefined) return sessions;
    const structuralCandidates = sessions.filter(row => isLeavingSessionStructuralCandidate(row, accountId, mode));
    if (structuralCandidates.length === 0) return sessions;
    const admission = readLeavingNotice
        ? await readLeavingNotice()
        : await readAccountLeavingNoticeInTx(tx, accountId, now, env);
    if (!admission) return sessions;
    const cutoffMs = accountLeavingCutoffMs(admission, now);
    const cutoffCandidates = structuralCandidates.filter(row => isLeavingSessionCutoffCandidate(row, cutoffMs));
    if (cutoffCandidates.length === 0) return sessions;
    const candidates = await tx.session.findMany({
        where: { ...accountLeavingSessionWhere(admission, accountId, now), id: { in: cutoffCandidates.map(row => row.id) } },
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
