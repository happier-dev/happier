import type { Prisma } from '@prisma/client';
import type { AccountLimitsV1 } from '@happier-dev/protocol';

import { getDbProviderFromEnv } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';
import { voiceMonthlyUsageAccountIdsSql, voiceMonthlyUsedSql } from '@/app/voice/voiceMonthlyUsageSql';
import { formatUtcUsagePeriod, MAX_HOSTED_USAGE_BUCKET_UNITS,
    RESETTABLE_HOSTED_USAGE_BUCKET_METRICS } from './hostedUsageBucket';
import type { LimitTable } from './accountLimits';
import { bucketLimit, bucketLimitIsPooledPerSeat, isPersonalAccountQuotaMeter } from './planQuotaSnapshot';

type ResolvedLimitTable = Extract<LimitTable, { ok: true }>;

function storedInstant(now: Date): Date | number {
    return getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? now.getTime() : now;
}

function operationalLimitSql(table: ResolvedLimitTable, now: Date,
    value: (limits: AccountLimitsV1) => number, teamValue: (limits: AccountLimitsV1, inGrace: boolean) => Prisma.Sql): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    const current = storedInstant(now);
    const personalCases = [...table.plans].map(([planId, plan]) => sql.sql`
        WHEN account.${id('plan')} = ${planId}
          AND (account.${id('planEndsAt')} IS NULL OR account.${id('planEndsAt')} > ${current})
        THEN (0 + ${value(plan.limits)})`);
    const personal = sql.sql`(CASE ${sql.join(personalCases, ' ')} ELSE (0 + ${value(table.base)}) END)`;
    if (!table.teamPlan) return personal;
    return sql.sql`(CASE WHEN candidate.${id('id')} IS NOT NULL THEN
        CASE WHEN candidate.${id('planEndsAt')} IS NULL OR candidate.${id('planEndsAt')} > ${current}
            THEN ${teamValue(table.teamPlan.limits, false)} ELSE ${teamValue(table.base, true)} END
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

/** Accounts that can cross a usage threshold this period, including Team pools. */
export function nearLimitAccountCandidatesSql(now: Date, hasTeam: boolean): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    const period = formatUtcUsagePeriod(now);
    const buckets = sql.sql`FROM ${id('HostedUsageBucket')} bucket
        WHERE bucket.${id('period')} = ${period}
          AND bucket.${id('metric')} IN (${sql.join(RESETTABLE_HOSTED_USAGE_BUCKET_METRICS)})`;
    return sql.sql`
        SELECT bucket.${id('ownerId')} ${buckets} AND bucket.${id('ownerKind')} = 'account'
        ${hasTeam ? sql.sql`UNION ALL SELECT member.${id('accountId')} FROM ${id('TeamMembership')} member
            JOIN (SELECT bucket.${id('ownerId')} ${buckets} AND bucket.${id('ownerKind')} = 'team'
                AND bucket.${id('metric')} IN (${sql.join(RESETTABLE_HOSTED_USAGE_BUCKET_METRICS.filter(metric => !isPersonalAccountQuotaMeter(metric)))})
            ) teamUsage
                ON teamUsage.${id('ownerId')} = member.${id('teamId')}` : sql.sql``}
        UNION ALL ${voiceMonthlyUsageAccountIdsSql(period, now)}
    `;
}

export function nearLimitPredicateSql(table: ResolvedLimitTable, now: Date, hasTeam: boolean): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    if (table.plans.size === 0) return sql.sql`FALSE`;
    const clamp = sql.raw(getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? 'MIN' : 'LEAST');
    const period = formatUtcUsagePeriod(now);
    const accountId = sql.sql`account.${id('id')}`;
    const bucketPredicates = RESETTABLE_HOSTED_USAGE_BUCKET_METRICS.map(metric => {
        const personal = isPersonalAccountQuotaMeter(metric);
        const usesPool = hasTeam && !personal;
        const ownerKind = usesPool
            ? sql.sql`(CASE WHEN candidate.${id('id')} IS NOT NULL THEN 'team' ELSE 'account' END)` : sql.sql`'account'`;
        const ownerId = usesPool
            ? sql.sql`COALESCE(candidate.${id('id')}, ${accountId})` : accountId;
        const base = operationalLimitSql(table, now, limits => bucketLimit(limits, metric, false) ?? 0, limits => {
            const value = bucketLimit(limits, metric, false) ?? 0;
            return !personal && bucketLimitIsPooledPerSeat(metric)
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
    const voiceBlocked = hasTeam ? sql.sql`(CASE WHEN candidate.${id('id')} IS NOT NULL
        THEN candidate.${id('planVoiceBillingBlocked')}
        ELSE account.${id('planVoiceBillingBlocked')} END)` : sql.sql`account.${id('planVoiceBillingBlocked')}`;
    const voiceGrant = grantAmountSql(sql.sql`'account'`, sql.sql`account.${id('id')}`, 'voice_seconds', period, now);
    const voiceLimit = sql.sql`(CASE WHEN ${voiceBlocked} THEN 0 ELSE ${voiceBase} + ${voiceGrant} END)`;
    const voiceUsed = voiceMonthlyUsedSql(sql.sql`account.${id('id')}`, period, now);
    return sql.sql`(account.${id('plan')} IS NULL OR account.${id('plan')} IN (${sql.join([...table.plans.keys()])}))
        AND (${sql.join(bucketPredicates, ' OR ')} OR (${voiceLimit} > 0 AND ${voiceUsed} * 5 > ${voiceLimit} * 4))`;
}
