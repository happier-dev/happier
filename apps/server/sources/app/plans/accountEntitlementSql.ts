import type { HomeBillingEntitlementIssueV1 } from '@happier-dev/protocol/home/governance';
import { planBillingSourceFilterValues, SANDBOX_PLAN_SOURCES } from '@happier-dev/protocol/plans/accountPlanV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type { Prisma } from '@prisma/client';

import { TeamMembershipStatus, TeamRole } from '@/storage/enums.generated';
import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { storageSql, storedDateTimestamp } from '@/storage/storageSql';
import { resolveLimitTable, type LimitTable } from './accountLimits';
import { nearLimitAccountCandidatesSql, nearLimitPredicateSql } from './nearLimitAccounts';

type ResolvedLimitTable = Extract<LimitTable, { ok: true }>;
const DAY_MS = 86_400_000;

function storedInstant(date: Date): Date | number {
    return getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? date.getTime() : date;
}

function activeTeamPeriodSql(alias: 'eligible' | 'candidate', now: Date): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    const end = sql.sql`${sql.raw(alias)}.${id('planEndsAt')}`;
    return sql.sql`(${end} IS NULL OR ${end} > ${storedInstant(now)})`;
}

function activeQuotaTeamIdSql(hasTeam: boolean, now: Date): Prisma.Sql | null {
    if (!hasTeam) return null;
    const { sql, identifier: id } = storageSql();
    return sql.sql`(CASE WHEN ${activeTeamPeriodSql('candidate', now)} THEN candidate.${id('id')} END)`;
}

export function paidTeamGraceCutoff(table: ResolvedLimitTable, now: Date): Date {
    return new Date(now.getTime() - table.graceDays * DAY_MS);
}

/** Candidate is the winning Team only when the personal plan cannot outrank it. */
export function winningTeamJoinSql(table: LimitTable, now: Date): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    if (!table.ok || !table.teamPlan) return sql.sql``;
    const teamRank = table.planOrder.indexOf(table.teamPlan.id);
    const higherPlans = table.planOrder.slice(teamRank);
    const knownPlans = table.planOrder;
    const current = storedInstant(now);
    const cutoff = storedInstant(paidTeamGraceCutoff(table, now));
    const mayInherit = sql.sql`(account.${id('plan')} IS NULL OR
        (account.${id('plan')} IN (${sql.join(knownPlans)})
         AND (account.${id('plan')} NOT IN (${sql.join(higherPlans)})
           OR (account.${id('planEndsAt')} IS NOT NULL AND account.${id('planEndsAt')} <= ${current}))))`;
    return sql.sql`
        LEFT JOIN ${id('Team')} candidate ON candidate.${id('id')} = (
            SELECT member.${id('teamId')} FROM ${id('TeamMembership')} member
            JOIN ${id('Team')} eligible ON eligible.${id('id')} = member.${id('teamId')}
            WHERE ${mayInherit}
              AND member.${id('accountId')} = account.${id('id')}
              AND member.${id('status')} = ${TeamMembershipStatus.active}
              AND member.${id('role')} <> ${TeamRole.guest}
              AND eligible.${id('archivedAt')} IS NULL
              AND eligible.${id('paidSeats')} > 0
              AND (eligible.${id('planEndsAt')} IS NULL OR eligible.${id('planEndsAt')} > ${cutoff})
              AND (${activeTeamPeriodSql('eligible', now)}
                   OR account.${id('plan')} IS NULL OR account.${id('planEndsAt')} <= ${current})
            ORDER BY CASE WHEN ${activeTeamPeriodSql('eligible', now)} THEN 0 ELSE 1 END,
                     eligible.${id('paidSeats')} DESC, member.${id('teamId')} ASC
            LIMIT 1
        )`;
}

/** Accounts whose effective allowance is funded by this Team. Start with its indexed membership scope. */
export function winningTeamAccountIdsSql(table: ResolvedLimitTable, teamId: string, now: Date): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    return sql.sql`
        SELECT account.${id('id')} AS ${id('accountId')}
        FROM ${id('TeamMembership')} poolMember
        JOIN ${id('Account')} account ON account.${id('id')} = poolMember.${id('accountId')}
        ${winningTeamJoinSql(table, now)}
        WHERE poolMember.${id('teamId')} = ${teamId} AND candidate.${id('id')} = ${teamId}
    `;
}

/** Count the persistent Machines paid for by one Team using the same entitlement winner as registration. */
export async function countTeamRegisteredMachinesInTx(
    tx: Tx, table: ResolvedLimitTable, teamId: string, now: Date,
): Promise<number> {
    const { sql, identifier: id } = storageSql();
    const [row] = await tx.$queryRaw<Array<{ count: number | bigint }>>(sql.sql`
        SELECT COUNT(*) AS count
        FROM ${id('Machine')} machine
        WHERE machine.${id('accountId')} IN (${winningTeamAccountIdsSql(table, teamId, now)})
          AND machine.${id('kind')} = 'persistent'
          AND machine.${id('revokedAt')} IS NULL AND machine.${id('replacedByMachineId')} IS NULL
    `);
    return Number(row.count);
}

/** Effective fields use the same selected Team candidate as entitlement and quota reads. */
export function effectivePlanColumnsSql(table: ResolvedLimitTable, now: Date): Readonly<{
    planId: Prisma.Sql; source: Prisma.Sql; endsAt: Prisma.Sql;
}> {
    const { sql, identifier: id } = storageSql();
    const current = storedInstant(now);
    const graceCutoff = storedInstant(paidTeamGraceCutoff(table, now));
    const knownPlans = [...table.plans.keys()];
    const personalIsEffective = knownPlans.length === 0 ? sql.sql`FALSE` : sql.sql`
        account.${id('plan')} IN (${sql.join(knownPlans)}) AND (
            account.${id('planEndsAt')} IS NULL OR account.${id('planEndsAt')} > ${current} OR
            (account.${id('planEndsAt')} > ${graceCutoff}
                AND (account.${id('planSource')} IS NULL OR
                    account.${id('planSource')} NOT IN (${sql.join([...SANDBOX_PLAN_SOURCES])})))
        )`;
    const winningValue = (teamValue: Prisma.Sql, personalValue: Prisma.Sql) => table.teamPlan
        ? sql.sql`CASE WHEN candidate.${id('id')} IS NOT NULL THEN ${teamValue}
            ELSE ${personalValue} END` : personalValue;
    const personalValue = (column: string) => sql.sql`CASE WHEN ${personalIsEffective}
        THEN account.${id(column)} ELSE NULL END`;
    return {
        planId: table.teamPlan ? winningValue(sql.sql`${table.teamPlan.id}`, personalValue('plan')) : personalValue('plan'),
        source: winningValue(sql.sql`'team'`, personalValue('planSource')),
        endsAt: winningValue(sql.sql`candidate.${id('planEndsAt')}`, personalValue('planEndsAt')),
    };
}

/** Apply the same Team and personal winner to projected personal coverage without changing the Account. */
export async function readProjectedEffectiveAccountPlanIdInTx(tx: Tx, input: Readonly<{
    table: ResolvedLimitTable;
    accountId: string;
    now: Date;
    personal: Readonly<{ planId: string; source: string; endsAt: Date | null }> | null;
}>): Promise<string | null> {
    const { sql, identifier: id, mysql } = storageSql();
    const { planId } = effectivePlanColumnsSql(input.table, input.now);
    // MySQL can infer binary output from the bound Team plan and the projected NULL personal plan.
    const projectedPlanId = mysql ? sql.sql`CAST(${planId} AS CHAR)` : planId;
    const personal = input.personal;
    // The impossible branch supplies the Account column's native database type for the projected date or NULL.
    const planEndsAt = personal?.endsAt ? storedInstant(personal.endsAt) : sql.sql`NULL`;
    const [row] = await tx.$queryRaw<ReadonlyArray<{ planId: string | null }>>(sql.sql`
        SELECT ${projectedPlanId} AS ${id('planId')}
        FROM (SELECT persistedAccount.${id('id')}, ${personal?.planId ?? sql.sql`NULL`} AS ${id('plan')},
                ${personal?.source ?? sql.sql`NULL`} AS ${id('planSource')},
                CASE WHEN FALSE THEN persistedAccount.${id('planEndsAt')} ELSE ${planEndsAt} END AS ${id('planEndsAt')}
              FROM ${id('Account')} persistedAccount WHERE persistedAccount.${id('id')} = ${input.accountId}) account
        ${winningTeamJoinSql(input.table, input.now)}
    `);
    return row?.planId ?? null;
}

export type AccountEntitlementSqlRow = Readonly<{
    accountId: string;
    plan: string | null;
    planSource: string | null;
    planEndsAt: Date | null;
    planRenews: boolean;
    supporterRing: boolean;
    planVoiceBillingBlocked: boolean;
    teamId: string | null;
    teamPaidSeats: number | null;
    teamPlanEndsAt: Date | null;
    teamPlanVoiceBillingBlocked: boolean | null;
    teamPlanCancellationScheduled: boolean | null;
    effectivePlanId: string | null;
    effectivePlanSource: string | null;
    effectivePlanEndsAt: Date | null;
    nearLimit: boolean;
    planConfigAvailable: boolean;
}>;

type AccountEntitlementSelection = Readonly<{
    now: Date; accountId?: string; afterAccountId?: string;
    planId?: string; source?: string; accountIds?: readonly string[]; nearLimit?: boolean;
    billingQueueIssueAccountIds?: readonly string[];
    billingQueueEntitlementIssue?: HomeBillingEntitlementIssueV1;
    includeNearLimit?: boolean;
}>;

function billingQueueSelectionSql(
    table: ResolvedLimitTable, now: Date, effective: ReturnType<typeof effectivePlanColumnsSql>, billingIds: readonly string[],
    hasTeam: boolean, planConfigAvailable: Prisma.Sql, selection?: AccountEntitlementSelection['billingQueueEntitlementIssue'],
) {
    const { sql, identifier: id } = storageSql();
    const accountId = sql.sql`account.${id('id')}`;
    const ordinaryBillingIssue = billingIds.length
        ? sql.sql`${accountId} IN (${sql.join(billingIds)})` : sql.sql`FALSE`;
    if (table.plans.size === 0) return { candidate: ordinaryBillingIssue, issue: ordinaryBillingIssue, includeNearLimit: false };

    const current = storedInstant(now);
    const planUnavailable = sql.sql`NOT ${planConfigAvailable}`;
    const paidPeriodEnded = sql.sql`account.${id('planEndsAt')} <= ${current}`;
    const expiryCandidates = sql.sql`
        SELECT account.${id('id')} FROM ${id('Account')} account
        WHERE account.${id('plan')} IS NOT NULL AND (${planUnavailable} OR ${paidPeriodEnded})
        ${hasTeam ? sql.sql`
            UNION ALL SELECT member.${id('accountId')} FROM ${id('Team')} team
            JOIN ${id('TeamMembership')} member ON member.${id('teamId')} = team.${id('id')}
            WHERE team.${id('planEndsAt')} <= ${current} AND team.${id('planEndsAt')} > ${storedInstant(paidTeamGraceCutoff(table, now))}
        ` : sql.sql``}
    `;
    const includeNearLimit = selection === undefined || selection === 'near_limit';
    const candidates = [
        ...(selection !== 'near_limit' ? [expiryCandidates] : []),
        ...(includeNearLimit ? [nearLimitAccountCandidatesSql(now, hasTeam)] : []),
        ...(billingIds.length ? [sql.sql`SELECT account.${id('id')} FROM ${id('Account')} account WHERE ${ordinaryBillingIssue}`] : []),
    ];
    // An effective plan with a past deadline is still inside the owner's grace window.
    const inGrace = sql.sql`${effective.endsAt} <= ${current}`;
    return {
        candidate: sql.sql`${accountId} IN (${sql.join(candidates, ' UNION ALL ')})`,
        includeNearLimit,
        issue: selection === 'near_limit' ? sql.sql`FALSE`
            : selection === 'grace' ? inGrace
                : selection === 'quota_unavailable' ? planUnavailable
                    : sql.sql`(${ordinaryBillingIssue} OR ${planUnavailable} OR ${inGrace})`,
    };
}

function accountEntitlementSelectionSql(table: LimitTable, input: AccountEntitlementSelection) {
    const { sql, identifier: id, mysql } = storageSql();
    const storedPlan = sql.sql`account.${id('plan')}`;
    // Catalog identifiers use exact matching, including on MySQL's case-insensitive Account column.
    const catalogKey = mysql ? sql.sql`CAST(${storedPlan} AS BINARY)` : storedPlan;
    const planConfigAvailable = !table.ok ? sql.sql`FALSE`
        : table.plans.size === 0 ? sql.sql`TRUE`
            : sql.sql`(${storedPlan} IS NULL OR ${catalogKey} IN (${sql.join([...table.plans.keys()])}))`;
    const hasTeam = table.ok && table.teamPlan !== null;
    const effective = table.ok ? effectivePlanColumnsSql(table, input.now) : null;
    const planMatch = input.planId === undefined || !table.ok || !effective ? sql.sql`FALSE`
        : input.planId === HAPPIER_CLOUD_PLANS_CATALOG_V1.free.id && !table.plans.has(input.planId)
            ? sql.sql`${effective.planId} IS NULL AND ${planConfigAvailable}`
            : sql.sql`${effective.planId} = ${input.planId}`;
    const queue = table.ok && effective && input.billingQueueIssueAccountIds !== undefined
        ? billingQueueSelectionSql(table, input.now, effective, input.billingQueueIssueAccountIds, hasTeam, planConfigAvailable, input.billingQueueEntitlementIssue) : null;
    return { hasTeam, effective, queue, planConfigAvailable, matchingAccounts: sql.sql`
        FROM ${id('Account')} account ${winningTeamJoinSql(table, input.now)}
        WHERE 1 = 1
          ${input.accountId === undefined ? sql.sql`` : sql.sql`AND account.${id('id')} = ${input.accountId}`}
          ${input.afterAccountId === undefined ? sql.sql`` : sql.sql`AND account.${id('id')} > ${input.afterAccountId}`}
          ${input.accountIds === undefined ? sql.sql`` : sql.sql`AND account.${id('id')} IN (${sql.join(input.accountIds)})`}
          ${input.planId === undefined ? sql.sql`` : sql.sql`AND ${planMatch}`}
          ${input.source === undefined ? sql.sql`` : sql.sql`AND ${effective?.source ?? sql.sql`NULL`} IN (${sql.join([...planBillingSourceFilterValues(input.source)])})`}
          ${input.nearLimit ? sql.sql`AND ${table.ok ? nearLimitPredicateSql(table, input.now, activeQuotaTeamIdSql(hasTeam, input.now)) : sql.sql`FALSE`}` : sql.sql``}
          ${queue ? sql.sql`AND ${queue.candidate}` : sql.sql``}
    ` };
}

/** The Account page and one-Account entitlement use one indexed SQL Team winner. */
export async function readAccountEntitlementSqlRowsInTx(tx: Tx, input: AccountEntitlementSelection & Readonly<{
    table: LimitTable; take: number;
}>): Promise<AccountEntitlementSqlRow[]> {
    if (input.accountIds?.length === 0) return [];
    const { sql, identifier: id } = storageSql();
    const { hasTeam, effective, queue, planConfigAvailable, matchingAccounts } = accountEntitlementSelectionSql(input.table, input);
    const nearLimit = input.table.ok && (input.includeNearLimit || queue)
        ? nearLimitPredicateSql(input.table, input.now, activeQuotaTeamIdSql(hasTeam, input.now)) : sql.sql`FALSE`;
    const projection = sql.sql`
        SELECT account.${id('id')} AS ${id('accountId')}, account.${id('plan')},
            account.${id('planSource')}, account.${id('planEndsAt')}, account.${id('planRenews')},
            account.${id('supporterRing')}, account.${id('planVoiceBillingBlocked')},
            ${hasTeam ? sql.sql`candidate.${id('id')}` : sql.sql`NULL`} AS ${id('teamId')},
            ${hasTeam ? sql.sql`candidate.${id('paidSeats')}` : sql.sql`NULL`} AS ${id('teamPaidSeats')},
            ${hasTeam ? sql.sql`candidate.${id('planEndsAt')}` : sql.sql`NULL`} AS ${id('teamPlanEndsAt')},
            ${hasTeam ? sql.sql`candidate.${id('planVoiceBillingBlocked')}` : sql.sql`NULL`}
                AS ${id('teamPlanVoiceBillingBlocked')},
            ${hasTeam ? sql.sql`candidate.${id('planCancellationScheduled')}` : sql.sql`NULL`}
                AS ${id('teamPlanCancellationScheduled')},
            ${effective?.planId ?? sql.sql`NULL`} AS ${id('effectivePlanId')},
            ${effective?.source ?? sql.sql`NULL`} AS ${id('effectivePlanSource')},
            ${effective?.endsAt ?? sql.sql`NULL`} AS ${id('effectivePlanEndsAt')},
            ${nearLimit} AS ${id('nearLimit')},
            ${planConfigAvailable} AS ${id('planConfigAvailable')}
            ${queue ? sql.sql`, ${queue.issue} AS ${id('billingIssue')}` : sql.sql``}
        ${matchingAccounts}
    `;
    const rows = await tx.$queryRaw<Array<{
        accountId: string; plan: string | null; planSource: string | null;
        planEndsAt: Date | bigint | number | string | null;
        planRenews: boolean | number | bigint; supporterRing: boolean | number | bigint;
        planVoiceBillingBlocked: boolean | number | bigint;
        teamId: string | null; teamPaidSeats: number | bigint | null;
        teamPlanEndsAt: Date | bigint | number | string | null;
        teamPlanVoiceBillingBlocked: boolean | number | bigint | null;
        teamPlanCancellationScheduled: boolean | number | bigint | null;
        effectivePlanId: string | null; effectivePlanSource: string | null;
        effectivePlanEndsAt: Date | bigint | number | string | null;
        nearLimit: boolean | number | bigint | null;
        planConfigAvailable: boolean | number | bigint;
    }>>(sql.sql`
        ${queue ? sql.sql`SELECT * FROM (${projection}) qualified
            WHERE ${id('billingIssue')} ${queue.includeNearLimit ? sql.sql`OR ${id('nearLimit')}` : sql.sql``}` : projection}
        ORDER BY ${id('accountId')} ASC LIMIT ${input.take}
    `);
    return rows.map(row => ({
        accountId: row.accountId, plan: row.plan, planSource: row.planSource,
        planEndsAt: row.planEndsAt === null ? null : new Date(storedDateTimestamp(row.planEndsAt)),
        planRenews: Boolean(row.planRenews), supporterRing: Boolean(row.supporterRing),
        planVoiceBillingBlocked: Boolean(row.planVoiceBillingBlocked),
        teamId: row.teamId, teamPaidSeats: row.teamPaidSeats === null ? null : Number(row.teamPaidSeats),
        teamPlanEndsAt: row.teamPlanEndsAt === null ? null : new Date(storedDateTimestamp(row.teamPlanEndsAt)),
        teamPlanVoiceBillingBlocked: row.teamPlanVoiceBillingBlocked === null
            ? null : Boolean(row.teamPlanVoiceBillingBlocked),
        teamPlanCancellationScheduled: row.teamPlanCancellationScheduled === null
            ? null : Boolean(row.teamPlanCancellationScheduled),
        effectivePlanId: row.effectivePlanId,
        effectivePlanSource: row.effectivePlanSource,
        nearLimit: Boolean(row.nearLimit),
        planConfigAvailable: Boolean(row.planConfigAvailable),
        effectivePlanEndsAt: row.effectivePlanEndsAt === null
            ? null : new Date(storedDateTimestamp(row.effectivePlanEndsAt)),
    }));
}

/** Bounded effective-plan page for Home People and bulk filters. */
export async function readEffectiveAccountPlanPageInTx(tx: Tx, input: AccountEntitlementSelection & Readonly<{
    env: NodeJS.ProcessEnv; take: number;
}>): Promise<Readonly<{ ok: true; rows: readonly Readonly<{
    accountId: string; effectivePlanId: string | null; effectivePlanSource: string | null;
    effectivePlanEndsAt: Date | null;
}>[]; planOrder: readonly string[] }> | Readonly<{ ok: false; error: 'plan_config_unavailable' }>> {
    const table = resolveLimitTable(input.env, input.now);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    const rows = await readAccountEntitlementSqlRowsInTx(tx, { table, ...input });
    return { ok: true, planOrder: table.planOrder, rows: rows.map(row => ({ accountId: row.accountId,
        effectivePlanId: row.effectivePlanId, effectivePlanSource: row.effectivePlanSource,
        effectivePlanEndsAt: row.effectivePlanEndsAt })) };
}

/** Count the filtered quota recipients and reject unavailable plans before a bulk grant starts. */
export async function countEligibleBulkQuotaRecipientsInTx(tx: Tx, input: AccountEntitlementSelection & Readonly<{
    env: NodeJS.ProcessEnv;
}>) {
    const table = resolveLimitTable(input.env, input.now);
    if (!table.ok) return { ok: false, error: table.error } as const;
    if (input.accountIds?.length === 0) return { ok: true, count: 0 } as const;
    const { sql } = storageSql();
    const { matchingAccounts, planConfigAvailable } = accountEntitlementSelectionSql(table, input);
    const [row] = await tx.$queryRaw<Array<{ count: number | bigint; unavailable: number | bigint }>>(sql.sql`
        SELECT COUNT(*) AS count, COUNT(CASE WHEN NOT ${planConfigAvailable} THEN 1 END) AS unavailable
        ${matchingAccounts}
    `);
    if (Number(row.unavailable) > 0) return { ok: false, error: 'plan_config_unavailable' } as const;
    return { ok: true, count: Number(row.count) } as const;
}
