import type { Prisma } from '@prisma/client';

import { TeamMembershipStatus, TeamRole } from '@/storage/enums.generated';
import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { storageSql, storedDateTimestamp } from '@/storage/storageSql';
import type { LimitTable } from './accountLimits';

type ResolvedLimitTable = Extract<LimitTable, { ok: true }>;
const DAY_MS = 86_400_000;

function storedInstant(date: Date): Date | number {
    return getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? date.getTime() : date;
}

export function paidTeamGraceCutoff(table: ResolvedLimitTable, now: Date): Date {
    return new Date(now.getTime() - table.graceDays * DAY_MS);
}

/** Candidate is the winning Team only when the personal plan cannot outrank it. */
export function winningTeamJoinSql(table: LimitTable, now: Date): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    const teamTier = table.ok && table.config?.teams
        ? table.plans.get(table.config.teams.limitsFromPlanId) : undefined;
    if (!table.ok || !teamTier) return sql.sql``;
    const teamRank = table.planOrder.indexOf(teamTier.id);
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
            ORDER BY eligible.${id('paidSeats')} DESC, member.${id('teamId')} ASC
            LIMIT 1
        )`;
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
}>;

/** The Account page and one-Account entitlement use one indexed SQL Team winner. */
export async function readAccountEntitlementSqlRowsInTx(tx: Tx, input: Readonly<{
    table: LimitTable; now: Date; accountId?: string; afterAccountId?: string; take: number;
    planId?: string; source?: string;
}>): Promise<AccountEntitlementSqlRow[]> {
    const { sql, identifier: id } = storageSql();
    const hasTeam = input.table.ok && Boolean(input.table.config?.teams
        && input.table.plans.has(input.table.config.teams.limitsFromPlanId));
    const rows = await tx.$queryRaw<Array<{
        accountId: string; plan: string | null; planSource: string | null;
        planEndsAt: Date | bigint | number | string | null;
        planRenews: boolean | number | bigint; supporterRing: boolean | number | bigint;
        planVoiceBillingBlocked: boolean | number | bigint;
        teamId: string | null; teamPaidSeats: number | bigint | null;
        teamPlanEndsAt: Date | bigint | number | string | null;
        teamPlanVoiceBillingBlocked: boolean | number | bigint | null;
    }>>(sql.sql`
        SELECT account.${id('id')} AS ${id('accountId')}, account.${id('plan')},
            account.${id('planSource')}, account.${id('planEndsAt')}, account.${id('planRenews')},
            account.${id('supporterRing')}, account.${id('planVoiceBillingBlocked')},
            ${hasTeam ? sql.sql`candidate.${id('id')}` : sql.sql`NULL`} AS ${id('teamId')},
            ${hasTeam ? sql.sql`candidate.${id('paidSeats')}` : sql.sql`NULL`} AS ${id('teamPaidSeats')},
            ${hasTeam ? sql.sql`candidate.${id('planEndsAt')}` : sql.sql`NULL`} AS ${id('teamPlanEndsAt')},
            ${hasTeam ? sql.sql`candidate.${id('planVoiceBillingBlocked')}` : sql.sql`NULL`}
                AS ${id('teamPlanVoiceBillingBlocked')}
        FROM ${id('Account')} account ${winningTeamJoinSql(input.table, input.now)}
        WHERE 1 = 1
          ${input.accountId === undefined ? sql.sql`` : sql.sql`AND account.${id('id')} = ${input.accountId}`}
          ${input.afterAccountId === undefined ? sql.sql`` : sql.sql`AND account.${id('id')} > ${input.afterAccountId}`}
          ${input.planId === undefined ? sql.sql`` : sql.sql`AND account.${id('plan')} = ${input.planId}`}
          ${input.source === undefined ? sql.sql`` : sql.sql`AND account.${id('planSource')} = ${input.source}`}
        ORDER BY account.${id('id')} ASC LIMIT ${input.take}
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
    }));
}
