import type { Prisma } from '@prisma/client';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { storageSql, storedDateTimestamp } from '@/storage/storageSql';
import { hostedRealtimeBridgeProviderId } from '@/voice/providers/hostedRealtimeBridge';
import { unmeteredVoiceGrant } from './hostedVoiceBillingSeconds';

type Numeric = number | bigint | Prisma.Decimal | null;

function storedNow(now: Date): Date | number {
    return getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? now.getTime() : now;
}

function billedSecondsSql(seconds: Prisma.Sql, purpose: Prisma.Sql): Prisma.Sql {
    const { sql } = storageSql();
    const rate = HAPPIER_CLOUD_PLANS_CATALOG_V1.voice.dictationRateMultiplier;
    // Infer a numeric parameter in PostgreSQL before multiplying by integer seconds.
    return sql.sql`(CASE WHEN ${purpose} = 'dictation'
        THEN CEIL(${seconds} * (${rate} * 1.0))
        ELSE ${seconds} END)`;
}

// Expiry ends an unclaimed lease. A claimed bridge lease can report usage up to its
// reservation until settlement, so only its settlement releases the unused part.
export function holdsVoiceReservationSql(now: Date): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    return sql.sql`(lease.${id('expiresAt')} > ${storedNow(now)} OR (
        lease.${id('providerId')} = ${hostedRealtimeBridgeProviderId}
        AND lease.${id('claimedAt')} IS NOT NULL))`;
}

/** An unsettled lease holds its full reservation until expiry, or until settlement once claimed. */
export function unsettledVoiceDurationSql(now: Date): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    return sql.sql`(CASE WHEN ${holdsVoiceReservationSql(now)} THEN lease.${id('reservedSeconds')}
        ELSE COALESCE(lease.${id('attestedDurationSeconds')}, 0) END)`;
}

function unsettledChargeSql(now: Date) {
    const { sql, identifier: id } = storageSql();
    const reserved = sql.sql`lease.${id('reservedSeconds')}`;
    const purpose = sql.sql`lease.${id('purpose')}`;
    const raw = unsettledVoiceDurationSql(now);
    const billed = sql.sql`(CASE WHEN lease.${id('grantedBy')} = ${unmeteredVoiceGrant}
        THEN 0 ELSE ${billedSecondsSql(raw, purpose)} END)`;
    const monthlyReservation = sql.sql`(${billedSecondsSql(reserved, purpose)} - lease.${id('packReservedSeconds')})`;
    const monthly = sql.sql`(CASE WHEN ${monthlyReservation} < ${billed}
        THEN ${monthlyReservation} ELSE ${billed} END)`;
    return { monthly, pack: sql.sql`(${billed} - ${monthly})` };
}

function conversationChargeSql(): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    return sql.sql`(CASE WHEN conversation.${id('providerId')} = ${hostedRealtimeBridgeProviderId}
        AND conversation.${id('billedUnits')} IS NOT NULL
        THEN conversation.${id('billedUnits')} ELSE conversation.${id('durationSeconds')} END)`;
}

function conversationScopeSql(accountId: Prisma.Sql | undefined, period: string): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    return sql.sql`
        FROM ${id('VoiceConversation')} conversation
        LEFT JOIN ${id('VoiceSessionLease')} linkedLease ON linkedLease.${id('id')} = conversation.${id('leaseId')}
        WHERE (conversation.${id('grantPeriodKey')} = ${period}
            OR (conversation.${id('grantPeriodKey')} IS NULL AND linkedLease.${id('periodKey')} = ${period}))
          ${accountId === undefined ? sql.sql`` : sql.sql`AND conversation.${id('accountId')} = ${accountId}`}`;
}

function unsettledScopeSql(accountId: Prisma.Sql | undefined, period: string, now: Date, currentPeriodOnly: boolean): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    return sql.sql`
        FROM ${id('VoiceSessionLease')} lease
        WHERE NOT EXISTS (SELECT 1 FROM ${id('VoiceConversation')} completed
            WHERE completed.${id('leaseId')} = lease.${id('id')})
          ${accountId === undefined ? sql.sql`` : sql.sql`AND lease.${id('accountId')} = ${accountId}`}
          ${currentPeriodOnly ? sql.sql`AND lease.${id('periodKey')} = ${period}` : sql.sql``}
          AND (${holdsVoiceReservationSql(now)}
            OR (lease.${id('periodKey')} = ${period} AND lease.${id('attestedDurationSeconds')} > 0)
            OR (lease.${id('packReservedSeconds')} > 0 AND lease.${id('attestedDurationSeconds')} > 0))`;
}

/** Drive quota discovery from the same current-month charge sources as the quota read. */
export function voiceMonthlyUsageAccountIdsSql(period: string, now: Date): Prisma.Sql {
    const { sql, identifier: id } = storageSql();
    return sql.sql`SELECT conversation.${id('accountId')} ${conversationScopeSql(undefined, period)}
        UNION ALL SELECT lease.${id('accountId')} ${unsettledScopeSql(undefined, period, now, true)}`;
}

/** Correlated expression for the same current-month charge used by the live Voice quota read. */
export function voiceMonthlyUsedSql(accountId: Prisma.Sql, period: string, now: Date): Prisma.Sql {
    const { sql } = storageSql();
    const charge = unsettledChargeSql(now);
    return sql.sql`(
        (SELECT COALESCE(SUM(${conversationChargeSql()}), 0) ${conversationScopeSql(accountId, period)})
        + (SELECT COALESCE(SUM(${charge.monthly}), 0)
            ${unsettledScopeSql(accountId, period, now, true)})
    )`;
}

/** Settled rows use persisted billed units; legacy rows use their recorded duration. */
export async function readVoiceMonthlyConversationTotalsInTx(tx: Tx, accountId: string, period: string, countedGrants: readonly string[]) {
    const { sql, identifier: id } = storageSql();
    const account = sql.sql`${accountId}`;
    const grants = sql.join([...countedGrants]);
    const [row] = await tx.$queryRaw<Array<{
        used: Numeric; free: Numeric; legacyUnknown: Numeric; linkedFree: Numeric;
    }>>(sql.sql`
        SELECT COALESCE(SUM(${conversationChargeSql()}), 0) AS ${id('used')},
            COALESCE(SUM(CASE WHEN conversation.${id('grantedBy')} IN (${grants}) THEN 1 ELSE 0 END), 0) AS ${id('free')},
            COALESCE(SUM(CASE WHEN conversation.${id('grantedBy')} IS NULL
                AND NOT (conversation.${id('providerId')} = ${hostedRealtimeBridgeProviderId}
                    AND conversation.${id('billedUnits')} IS NOT NULL)
                THEN 1 ELSE 0 END), 0) AS ${id('legacyUnknown')},
            COALESCE(SUM(CASE WHEN conversation.${id('grantedBy')} IS NULL
                AND conversation.${id('grantPeriodKey')} IS NULL
                AND linkedLease.${id('grantedBy')} IN (${grants}) THEN 1 ELSE 0 END), 0) AS ${id('linkedFree')}
        ${conversationScopeSql(account, period)}
    `);
    return { used: Number(row?.used ?? 0), free: Number(row?.free ?? 0),
        legacyUnknown: Number(row?.legacyUnknown ?? 0), linkedFree: Number(row?.linkedFree ?? 0) };
}

/** One row per unsettled lease, with charge and pack split computed by the shared SQL expression. */
export async function readVoiceUnsettledRowsInTx(tx: Tx, accountId: string, period: string, now: Date) {
    const { sql, identifier: id } = storageSql();
    const charge = unsettledChargeSql(now);
    const rows = await tx.$queryRaw<Array<{
        id: string; expiresAt: Date | bigint | number | string; createdAt: Date | bigint | number | string;
        grantedBy: string; periodKey: string;
        providerId: string | null; purpose: string;
        claimedAt: Date | bigint | number | string | null;
        providerConversationId: string | null;
        endedAt: Date | bigint | number | string | null;
        lastHeartbeatAt: Date | bigint | number | string | null;
        monthlySeconds: Numeric; packSeconds: Numeric;
    }>>(sql.sql`
        SELECT lease.${id('id')}, lease.${id('expiresAt')}, lease.${id('createdAt')},
            lease.${id('grantedBy')}, lease.${id('periodKey')},
            lease.${id('providerId')}, lease.${id('purpose')},
            lease.${id('claimedAt')}, lease.${id('providerConversationId')},
            lease.${id('endedAt')}, lease.${id('lastHeartbeatAt')},
            ${charge.monthly} AS ${id('monthlySeconds')}, ${charge.pack} AS ${id('packSeconds')}
        ${unsettledScopeSql(sql.sql`${accountId}`, period, now, false)}
    `);
    return rows.map(row => ({ id: row.id, expiresAt: storedDateTimestamp(row.expiresAt),
        createdAt: new Date(storedDateTimestamp(row.createdAt)), grantedBy: row.grantedBy,
        periodKey: row.periodKey, providerId: row.providerId, purpose: row.purpose,
        claimedAt: row.claimedAt === null ? null : storedDateTimestamp(row.claimedAt),
        providerConversationId: row.providerConversationId,
        endedAt: row.endedAt === null ? null : storedDateTimestamp(row.endedAt),
        lastHeartbeatAt: row.lastHeartbeatAt === null ? null : storedDateTimestamp(row.lastHeartbeatAt),
        monthlySeconds: Number(row.monthlySeconds ?? 0),
        packSeconds: Number(row.packSeconds ?? 0) }));
}
