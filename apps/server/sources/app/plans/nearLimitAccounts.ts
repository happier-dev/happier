import type { Prisma } from '@prisma/client';
import type { AccountLimitsV1 } from '@happier-dev/protocol';

import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';
import { voiceMonthlyUsedSql } from '@/app/voice/voiceMonthlyUsageSql';
import { formatUtcUsagePeriod, MAX_HOSTED_USAGE_BUCKET_UNITS,
    RESETTABLE_HOSTED_USAGE_BUCKET_METRICS } from './hostedUsageBucket';
import { resolveLimitTable, type LimitTable } from './accountLimits';
import { effectivePlanColumnsSql, winningTeamJoinSql } from './accountEntitlementSql';
import { withTeamAnalyticsPoolLimit } from './accountPlanEntitlement';
import { bucketLimit, bucketLimitIsPooledPerSeat } from './planQuotaSnapshot';

type ResolvedLimitTable = Extract<LimitTable, { ok: true }>;

function storedInstant(now: Date): Date | number {
    return getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? now.getTime() : now;
}

function operationalLimitSql(table: ResolvedLimitTable, now: Date,
    value: (limits: AccountLimitsV1) => number, teamValue: (limits: AccountLimitsV1) => Prisma.Sql): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    const current = storedInstant(now);
    const personalCases = [...table.plans].map(([planId, plan]) => sql.sql`
        WHEN account.${id('plan')} = ${planId}
          AND (account.${id('planEndsAt')} IS NULL OR account.${id('planEndsAt')} > ${current})
        THEN (0 + ${value(plan.limits)})`);
    const personal = sql.sql`(CASE ${sql.join(personalCases, ' ')} ELSE (0 + ${value(table.base)}) END)`;
    const teamId = table.config?.teams?.limitsFromPlanId;
    const teamTier = teamId ? table.plans.get(teamId) : undefined;
    if (!teamTier) return personal;
    return sql.sql`(CASE WHEN candidate.${id('id')} IS NOT NULL THEN
        CASE WHEN candidate.${id('planEndsAt')} IS NULL OR candidate.${id('planEndsAt')} > ${current}
            THEN ${teamValue(teamTier.limits)} ELSE ${teamValue(table.base)} END
        ELSE ${personal} END)`;
}

function grantAmountSql(ownerKind: Prisma.Sql, ownerId: Prisma.Sql,
    meter: string, period: string, now: Date): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    return sql.sql`(SELECT COALESCE(SUM(usageGrant.${id('amount')}), 0) FROM ${id('UsageGrant')} usageGrant
        WHERE usageGrant.${id('ownerKind')} = ${ownerKind} AND usageGrant.${id('ownerId')} = ${ownerId}
          AND usageGrant.${id('meter')} = ${meter} AND usageGrant.${id('period')} = ${period}
          AND usageGrant.${id('status')} IN ('applied', 'redeemed')
          AND usageGrant.${id('expiresAt')} > ${storedInstant(now)})`;
}

function nearLimitSql(table: ResolvedLimitTable, now: Date): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    const clamp = sql.raw(getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? 'MIN' : 'LEAST');
    const period = formatUtcUsagePeriod(now);
    const ownerKind = sql.sql`(CASE WHEN candidate.${id('id')} IS NOT NULL THEN 'team' ELSE 'account' END)`;
    const ownerId = sql.sql`COALESCE(candidate.${id('id')}, account.${id('id')})`;
    const bucketPredicates = RESETTABLE_HOSTED_USAGE_BUCKET_METRICS.map(metric => {
        const base = operationalLimitSql(table, now, limits => bucketLimit(limits, metric, false) ?? 0, limits => {
            const value = bucketLimit(withTeamAnalyticsPoolLimit(table, limits), metric, false) ?? 0;
            return bucketLimitIsPooledPerSeat(metric)
                ? sql.sql`${value} * candidate.${id('paidSeats')}` : sql.sql`(0 + ${value})`;
        });
        const grants = grantAmountSql(ownerKind, ownerId, metric, period, now);
        const limit = sql.sql`${clamp}(${MAX_HOSTED_USAGE_BUCKET_UNITS}, ${base} + ${grants})`;
        const used = sql.sql`(SELECT COALESCE(bucket.${id('reserved')} + bucket.${id('settled')}, 0)
            FROM ${id('HostedUsageBucket')} bucket WHERE bucket.${id('ownerKind')} = ${ownerKind}
              AND bucket.${id('ownerId')} = ${ownerId} AND bucket.${id('period')} = ${period}
              AND bucket.${id('metric')} = ${metric})`;
        return sql.sql`COALESCE(${used}, 0) * 5 > ${limit} * 4`;
    });
    const voiceBase = operationalLimitSql(table, now, limits => (limits.voiceMinutesPerMonth ?? 0) * 60,
        limits => sql.sql`(0 + ${(limits.voiceMinutesPerMonth ?? 0) * 60})`);
    const voiceBlocked = sql.sql`(CASE WHEN candidate.${id('id')} IS NOT NULL
        THEN candidate.${id('planVoiceBillingBlocked')}
        ELSE account.${id('planVoiceBillingBlocked')} END)`;
    const voiceGrant = grantAmountSql(sql.sql`'account'`, sql.sql`account.${id('id')}`, 'voice_seconds', period, now);
    const voiceLimit = sql.sql`(CASE WHEN ${voiceBlocked} THEN 0 ELSE ${voiceBase} + ${voiceGrant} END)`;
    const voiceUsed = voiceMonthlyUsedSql(sql.sql`account.${id('id')}`, period, now);
    return sql.sql`(${sql.join(bucketPredicates, ' OR ')} OR
        (${voiceLimit} > 0 AND ${voiceUsed} * 5 > ${voiceLimit} * 4))`;
}

type NearLimitPageInput = Readonly<{
    env: NodeJS.ProcessEnv; now: Date; afterAccountId?: string; take: number;
    planId?: string; source?: string; accountIds?: readonly string[];
}>;
type NearLimitBatchInput = Readonly<{
    env: NodeJS.ProcessEnv; now: Date; accountIds: readonly string[];
    take?: never; afterAccountId?: never; planId?: never; source?: never;
}>;

/** Selects near-limit Account IDs with the predicate applied before Account ID cursor and LIMIT. */
function nearLimitAccountIdsSql(table: ResolvedLimitTable, input: NearLimitPageInput | NearLimitBatchInput): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    const hasTeamTier = Boolean(table.config?.teams
        && table.plans.has(table.config.teams.limitsFromPlanId));
    const teamJoin = hasTeamTier ? winningTeamJoinSql(table, input.now)
        : sql.sql`LEFT JOIN ${id('Team')} candidate ON 1 = 0`;
    const effective = effectivePlanColumnsSql(table, input.now);
    return sql.sql`
        SELECT account.${id('id')} FROM ${id('Account')} account ${teamJoin}
        WHERE 1 = 1
          AND (account.${id('plan')} IS NULL OR account.${id('plan')} IN (${sql.join([...table.plans.keys()])}))
          ${input.afterAccountId === undefined ? sql.sql`` : sql.sql`AND account.${id('id')} > ${input.afterAccountId}`}
          ${input.planId === undefined ? sql.sql`` : sql.sql`AND ${effective.planId} = ${input.planId}`}
          ${input.source === undefined ? sql.sql`` : sql.sql`AND ${effective.source} = ${input.source}`}
          ${input.accountIds === undefined ? sql.sql`` : sql.sql`AND account.${id('id')} IN (${sql.join(input.accountIds)})`}
          AND ${nearLimitSql(table, input.now)}
        ORDER BY account.${id('id')} ASC LIMIT ${input.take ?? input.accountIds?.length}
    `;
}

export async function readNearLimitAccountIdsResultInTx(tx: Tx, input: NearLimitPageInput | NearLimitBatchInput):
    Promise<Readonly<{ ok: true; accountIds: string[] }> | Readonly<{ ok: false; error: 'plan_config_unavailable' }>> {
    const table = resolveLimitTable(input.env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    if (table.plans.size === 0 || input.accountIds?.length === 0) return { ok: true, accountIds: [] };
    const rows = await tx.$queryRaw<Array<{ id: string }>>(nearLimitAccountIdsSql(table, input));
    return { ok: true, accountIds: rows.map(row => row.id) };
}
