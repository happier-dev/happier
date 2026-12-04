import type { AccountLimitsV1, PlanDefinitionV1 } from '@happier-dev/protocol';
import type { Prisma } from '@prisma/client';

import type { Tx } from '@/storage/inTx';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';

import { isSandboxPlanSource, SANDBOX_PLAN_SOURCES, writeAccountPlanStateInTx } from './accountPlanState';

import { resolveAccountPlan, resolveLimitTable, UNLIMITED_ACCOUNT_LIMITS, type LimitTable } from './accountLimits';

type ResolvedLimitTable = Extract<LimitTable, { ok: true }>;
const DAY_MS = 86_400_000;

function paidTeamWhere(table: ResolvedLimitTable, now: Date): Prisma.TeamWhereInput {
    return {
        archivedAt: null,
        paidSeats: { gt: 0 },
        OR: [{ planEndsAt: null }, { planEndsAt: { gt: new Date(now.getTime() - table.graceDays * DAY_MS) } }],
    };
}

export type TeamLimitScalingDimension = 'personal' | 'workspace_base' | 'pooled_per_seat';

/**
 * Canonical Team scaling dimension for every `AccountLimitsV1` field:
 * - `personal`: per-Account allowance (never multiplied by `paidSeats`)
 * - `workspace_base`: per-Team workspace base allowance (never multiplied by `paidSeats`;
 *   scaled separately by purchased slots/packs)
 * - `pooled_per_seat`: Team pool scaled linearly by `paidSeats`
 */
export const TEAM_LIMIT_SCALING_DIMENSION: Readonly<Record<keyof AccountLimitsV1, TeamLimitScalingDimension>> = Object.freeze({
    sessionRetentionDays: 'personal',
    subagentRetentionDays: 'personal',
    toolOutputRetentionDays: 'personal',
    pinnedSessions: 'personal',
    voiceMinutesPerMonth: 'personal',
    voiceConcurrentSessions: 'personal',
    hostedHomesMax: 'workspace_base',
    includedManagedServers: 'workspace_base',
    includedServerMonitors: 'workspace_base',
    artifactStorageBytes: 'pooled_per_seat',
    automationConcurrentRuns: 'pooled_per_seat',
});

function scaleOptionalLimit(limit: number | null | undefined, seats: number): number | null {
    if (limit === undefined || limit === null) return null;
    const scaled = limit * seats;
    return Number.isSafeInteger(scaled) ? scaled : Number.MAX_SAFE_INTEGER;
}

/**
 * Applies per-seat pooling ONLY to `pooled_per_seat` limits (`artifactStorageBytes`,
 * `automationConcurrentRuns`). `workspace_base` limits (`hostedHomesMax`,
 * `includedManagedServers`, `includedServerMonitors`) and `personal` limits stay unmultiplied.
 */
export function poolTeamLimitsBySeats(limits: AccountLimitsV1, paidSeats: number): AccountLimitsV1 {
    const seats = Math.max(0, Math.floor(paidSeats));
    return {
        ...limits,
        artifactStorageBytes: scaleOptionalLimit(limits.artifactStorageBytes, seats),
        ...(limits.automationConcurrentRuns !== undefined
            ? { automationConcurrentRuns: scaleOptionalLimit(limits.automationConcurrentRuns, seats) }
            : {}),
    };
}

export async function readAccountPlanEntitlementInTx(tx: Tx, accountId: string, table: LimitTable, now: Date) {
    const account = await tx.account.findUnique({
        where: { id: accountId },
        select: { plan: true, planSource: true, planEndsAt: true, planRenews: true, planVoiceBillingBlocked: true, supporterRing: true },
    });
    if (!account) return null;
    const resolved = resolveAccountPlan({ account, table, now });
    const teamTier = table.ok && table.config?.teams ? table.plans.get(table.config.teams.limitsFromPlanId) : undefined;
    if (!table.ok || !teamTier) {
        return { account, resolved, team: null };
    }
    // Unknown personal plan ID stays unresolved (fail-safe for retention, fail-closed for hosted spend).
    const isUnknownPersonalPlan = account.plan !== null && !table.plans.has(account.plan);
    if (isUnknownPersonalPlan) {
        return { account, resolved, team: null };
    }
    // Highest live plan wins by `table.planOrder` rank: if personal live plan is already >= teamTier, keep personal.
    const teamTierRank = table.planOrder.indexOf(teamTier.id);
    const personalRank = resolved.plan ? table.planOrder.indexOf(resolved.plan.id) : -1;
    if (personalRank >= teamTierRank) {
        return { account, resolved, team: null };
    }
    const membership = await tx.teamMembership.findFirst({
        where: { accountId, status: 'active', team: paidTeamWhere(table, now) },
        orderBy: [{ team: { paidSeats: 'desc' } }, { teamId: 'asc' }],
        select: { team: { select: { id: true, paidSeats: true, planEndsAt: true, planVoiceBillingBlocked: true } } },
    });
    if (!membership) return { account, resolved, team: null };
    const { team } = membership;
    const teamResolved = resolveAccountPlan({ account: { plan: teamTier.id, planEndsAt: team.planEndsAt }, table, now });
    return { account, resolved: teamResolved, team };
}

export async function readAccountLimitsInTx(tx: Tx, accountId: string, env: NodeJS.ProcessEnv, now = new Date()) {
    const result = await readAccountPlanEntitlementInTx(tx, accountId, resolveLimitTable(env), now);
    return result?.resolved.limits ?? UNLIMITED_ACCOUNT_LIMITS;
}

export type HostedAccountLimitsResult =
    | Readonly<{
        ok: true;
        plan: PlanDefinitionV1 | null;
        inGrace: boolean;
        /** The selected billing entitlement cannot fund Voice; other limits remain available. */
        voiceBillingBlocked: boolean;
        team: Readonly<{ id: string; paidSeats: number; planEndsAt: Date | null }> | null;
        limits: AccountLimitsV1;
    }>
    | Readonly<{ ok: false; error: 'plan_config_unavailable' | 'account_not_found' }>;

/**
 * Fail-closed limit reader for spend-bearing hosted resources (Voice, Managed Servers,
 * Server Monitors, Hosted Homes). Unset `HAPPIER_PLANS__CONFIG` (self-hosted default)
 * has `table.ok === true` and resolves unlimited (`null`); malformed config or an unknown
 * persisted plan ID fails closed instead of falling back to `UNLIMITED_ACCOUNT_LIMITS`.
 */
export async function readHostedAccountLimitsInTx(
    tx: Tx,
    accountId: string,
    env: NodeJS.ProcessEnv,
    now = new Date(),
): Promise<HostedAccountLimitsResult> {
    const table = resolveLimitTable(env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    const entitlement = await readAccountPlanEntitlementInTx(tx, accountId, table, now);
    if (!entitlement) return { ok: false, error: 'account_not_found' };
    if (entitlement.account.plan !== null && !table.plans.has(entitlement.account.plan)) {
        return { ok: false, error: 'plan_config_unavailable' };
    }
    return {
        ok: true,
        plan: entitlement.resolved.plan,
        inGrace: entitlement.resolved.graceEndsAt !== null,
        voiceBillingBlocked: entitlement.resolved.graceEndsAt !== null
            || (entitlement.team ?? entitlement.account).planVoiceBillingBlocked,
        team: entitlement.team,
        limits: entitlement.resolved.limits,
    };
}

export type ResolvedTeamLimits = Readonly<{
    teamId: string;
    paidSeats: number;
    plan: PlanDefinitionV1 | null;
    limits: AccountLimitsV1;
    pooledLimits: AccountLimitsV1;
}>;

/** Resolves Team-scoped limits and seat-pooled workspace quotas from one canonical owner. */
export async function readTeamLimitsInTx(
    tx: Tx,
    teamId: string,
    env: NodeJS.ProcessEnv,
    now = new Date(),
): Promise<ResolvedTeamLimits | null> {
    const table = resolveLimitTable(env);
    if (!table.ok) return null;
    const team = await tx.team.findUnique({
        where: { id: teamId },
        select: { id: true, archivedAt: true, paidSeats: true, planEndsAt: true },
    });
    if (!team || team.archivedAt !== null) return null;
    const teamTier = table.config?.teams ? table.plans.get(table.config.teams.limitsFromPlanId) : undefined;
    const graceCutoff = new Date(now.getTime() - table.graceDays * DAY_MS);
    const hasPaidSeats = team.paidSeats > 0 && (team.planEndsAt === null || team.planEndsAt > graceCutoff);
    if (!teamTier || !hasPaidSeats) {
        return {
            teamId: team.id,
            paidSeats: team.paidSeats,
            plan: null,
            limits: table.base,
            pooledLimits: table.base,
        };
    }
    const resolved = resolveAccountPlan({ account: { plan: teamTier.id, planEndsAt: team.planEndsAt }, table, now });
    return {
        teamId: team.id,
        paidSeats: team.paidSeats,
        plan: resolved.plan,
        limits: resolved.limits,
        pooledLimits: poolTeamLimitsBySeats(resolved.limits, team.paidSeats),
    };
}

export type HostedTeamLimitsResult =
    | Readonly<{ ok: true; value: ResolvedTeamLimits }>
    | Readonly<{ ok: false; error: 'plan_config_unavailable' | 'team_not_found' }>;

/** Fail-closed Team-scoped limit reader for spend-bearing Team workspace resources. */
export async function readHostedTeamLimitsInTx(
    tx: Tx,
    teamId: string,
    env: NodeJS.ProcessEnv,
    now = new Date(),
): Promise<HostedTeamLimitsResult> {
    const table = resolveLimitTable(env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    const resolved = await readTeamLimitsInTx(tx, teamId, env, now);
    if (!resolved) return { ok: false, error: 'team_not_found' };
    return { ok: true, value: resolved };
}

/** Starts ordinary plan grace before a withdrawal removes the Account's paid Team entitlement. */
export async function endTeamPlanForMemberInTx(tx: Tx, accountId: string, teamId?: string): Promise<void> {
    const table = resolveLimitTable(await readHomeEffectiveEnv({ tx }));
    if (!table.ok || !table.config?.teams) return;
    const now = await readTransactionDatabaseTime(tx);
    const entitlement = await readAccountPlanEntitlementInTx(tx, accountId, table, now);
    if (!entitlement?.team || (teamId !== undefined && entitlement.team.id !== teamId) || !entitlement.resolved.plan) return;
    const previousEnd = entitlement.team.planEndsAt;
    await writeAccountPlanStateInTx(tx, accountId, {
        plan: entitlement.resolved.plan.id,
        planSource: 'team',
        planEndsAt: previousEnd && previousEnd < now ? previousEnd : now,
        planRenews: false,
    });
}

/** SQL projection of the plan precedence, used to select eligible sweep rows in bounded batches. */
export function accountTierWhere(tier: string | null, table: ResolvedLimitTable, now: Date): Prisma.AccountWhereInput {
    const graceCutoff = new Date(now.getTime() - table.graceDays * DAY_MS);
    const inheritedPlanId = table.config?.teams?.limitsFromPlanId;
    const inheritedRank = inheritedPlanId ? table.planOrder.indexOf(inheritedPlanId) : -1;
    const paidMembership = inheritedPlanId && inheritedRank >= 0
        ? { status: 'active' as const, team: paidTeamWhere(table, now) }
        : null;
    const base: Prisma.AccountWhereInput = {
        OR: [
            { plan: null },
            { plan: { in: table.planOrder.slice() }, planEndsAt: { lte: graceCutoff } },
            { plan: { in: table.planOrder.slice() }, planSource: { in: [...SANDBOX_PLAN_SOURCES] }, planEndsAt: { lte: now } },
        ],
    };
    if (tier === null) return {
        ...base,
        ...(paidMembership ? { teamMemberships: { none: paidMembership } } : {}),
    };
    const livePersonalWhere = (planIds: string | readonly string[]): Prisma.AccountWhereInput => ({
        plan: typeof planIds === 'string' ? planIds : { in: [...planIds] },
        OR: [
            { planEndsAt: null },
            { planEndsAt: { gt: now } },
            { planEndsAt: { gt: graceCutoff }, OR: [{ planSource: null }, { planSource: { notIn: [...SANDBOX_PLAN_SOURCES] } }] },
        ],
    });
    const personal = livePersonalWhere(tier);
    if (!paidMembership) return personal;
    const tierRank = table.planOrder.indexOf(tier);
    if (tier === inheritedPlanId) {
        const lowerPlans = table.planOrder.slice(0, inheritedRank);
        const lowerOrBase: Prisma.AccountWhereInput = lowerPlans.length > 0
            ? { OR: [base, livePersonalWhere(lowerPlans)] }
            : base;
        return { OR: [personal, { AND: [lowerOrBase, { teamMemberships: { some: paidMembership } }] }] };
    }
    if (tierRank >= 0 && tierRank < inheritedRank) {
        return { AND: [personal, { teamMemberships: { none: paidMembership } }] };
    }
    return personal;
}
