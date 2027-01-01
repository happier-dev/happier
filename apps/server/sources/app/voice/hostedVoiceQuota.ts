import type { HostedVoiceBalance } from "@happier-dev/protocol/voice/hostedVoice";
import { readHostedAccountLimitsInTx, type HostedAccountLimitsResult } from "@/app/plans/accountPlanEntitlement";
import { readPlansFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { parseIntEnv } from "@/config/env";
import type { Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { storageSql } from "@/storage/storageSql";
import { holdsVoiceReservationSql, readVoiceMonthlyConversationTotalsInTx, readVoiceUnsettledRowsInTx, unsettledVoiceDurationSql } from './voiceMonthlyUsageSql';
import { readVoicePackBalanceInTx } from "./voicePackLedger";
import { isVoicePackCheckoutReady, readVoicePacksConfig } from "./voicePacksConfig";
import { resolveVoiceQuotaWindow } from "./voiceQuotaWindow";
import { unmeteredVoiceGrant } from "./hostedVoiceBillingSeconds";
import { isRunningHostedVoiceConversationLease } from "./hostedVoiceLeaseLifecycle";

/** Internal operator cost projection; it never enters a public balance or feature payload. */
export function readHostedVoiceProviderDollarCapSeconds(env: NodeJS.ProcessEnv): number | null {
    const dollars = Number(env.VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX);
    const dollarsPerMinute = Number(env.VOICE_PROVIDER_USD_PER_MINUTE);
    if (!Number.isFinite(dollars) || dollars <= 0 || !Number.isFinite(dollarsPerMinute) || dollarsPerMinute <= 0) return null;
    const seconds = Math.floor(dollars / dollarsPerMinute * 60);
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

function dailyUnsettledVoiceLeasesSql(since: Date | number, now: Date, accountId?: string) {
    const { sql, identifier: id } = storageSql();
    const account = accountId === undefined ? sql.empty : sql.sql`AND lease.${id('accountId')} = ${accountId}`;
    // Leases expire at or after creation. Bound the indexed expiry range to this
    // day so a previously claimed lease cannot carry its reservation indefinitely.
    return sql.sql`
        FROM ${id('VoiceSessionLease')} lease
        WHERE lease.${id('expiresAt')} >= ${since}
          AND (lease.${id('createdAt')} >= ${since} OR ${holdsVoiceReservationSql(now)})
          ${account}
          AND NOT EXISTS (SELECT 1 FROM ${id('VoiceConversation')} completed
              WHERE completed.${id('leaseId')} = lease.${id('id')})`;
}

/**
 * A settled call counts on the day it ended. `createdAt` is the settlement time, never
 * earlier than the end, so it bounds the indexed read; old rows carry only that time.
 */
function settledVoiceSinceSql(since: Date | number) {
    const { sql, identifier: id } = storageSql();
    return sql.sql`${id('createdAt')} >= ${since} AND (${id('endedAt')} IS NULL OR ${id('endedAt')} >= ${since})`;
}

export async function readDailyHostedVoiceUsage(tx: Tx, now: Date, accountId?: string): Promise<number> {
    const { dayStart } = resolveVoiceQuotaWindow(now);
    const { sql, identifier: id } = storageSql();
    const sqlite = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite';
    const account = accountId === undefined ? sql.empty : sql.sql`AND ${id('accountId')} = ${accountId}`;
    const since = sqlite ? dayStart.getTime() : dayStart;
    // The operator's spend cap measures raw provider time, independent of the customer bucket.
    const [row] = await tx.$queryRaw<Array<{ used: number | bigint }>>(sql.sql`
        SELECT (SELECT COALESCE(SUM(${id('durationSeconds')}), 0)
            FROM ${id('VoiceConversation')} WHERE ${settledVoiceSinceSql(since)} ${account})
          + (SELECT COALESCE(SUM(${unsettledVoiceDurationSql(now)}), 0)
            ${dailyUnsettledVoiceLeasesSql(since, now, accountId)}) AS ${id('used')}`);
    return Number(row?.used ?? 0);
}

export async function readDailyHostedVoiceUsagePair(
    tx: Tx, now: Date, accountId: string,
): Promise<Readonly<{ accountUsed: number; globalUsed: number }>> {
    const { dayStart } = resolveVoiceQuotaWindow(now);
    const { sql, identifier: id } = storageSql();
    const sqlite = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite';
    const since = sqlite ? dayStart.getTime() : dayStart;
    const unsettled = unsettledVoiceDurationSql(now);
    const [row] = await tx.$queryRaw<Array<{ accountUsed: number | bigint; globalUsed: number | bigint }>>(sql.sql`
        SELECT
            conv.${id('accountUsed')} + lease.${id('accountUsed')} AS ${id('accountUsed')},
            conv.${id('globalUsed')} + lease.${id('globalUsed')} AS ${id('globalUsed')}
        FROM (
            SELECT
                COALESCE(SUM(CASE WHEN ${id('accountId')} = ${accountId} THEN ${id('durationSeconds')} ELSE 0 END), 0) AS ${id('accountUsed')},
                COALESCE(SUM(${id('durationSeconds')}), 0) AS ${id('globalUsed')}
            FROM ${id('VoiceConversation')}
            WHERE ${settledVoiceSinceSql(since)}
        ) conv,
        (
            SELECT
                COALESCE(SUM(CASE WHEN lease.${id('accountId')} = ${accountId} THEN ${unsettled} ELSE 0 END), 0) AS ${id('accountUsed')},
                COALESCE(SUM(${unsettled}), 0) AS ${id('globalUsed')}
            ${dailyUnsettledVoiceLeasesSql(since, now)}
        ) lease`);
    return {
        accountUsed: Number(row?.accountUsed ?? 0),
        globalUsed: Number(row?.globalUsed ?? 0),
    };
}

type VoiceEntitlement = Extract<HostedAccountLimitsResult, { ok: true }>;

function isDefaultSelfHostedVoice(env: NodeJS.ProcessEnv, entitlement: VoiceEntitlement): boolean {
    const minutes = env.VOICE_FREE_MINUTES_PER_MONTH;
    return entitlement.selfHosted && (minutes === undefined || minutes.trim() === "0");
}

/** Checkout eligibility needs the configured offer and the Account entitlement. */
export function resolveHostedVoicePackOffers(env: NodeJS.ProcessEnv, entitlement: HostedAccountLimitsResult) {
    const config = readVoicePacksConfig(env);
    const packs = config.ok ? config.config?.packs ?? [] : [];
    const packCheckoutReady = packs.length > 0 && isVoicePackCheckoutReady(env);
    const packOffers = entitlement.ok && readPlansFeatureEnv(env).plansEnabled && !isDefaultSelfHostedVoice(env, entitlement)
        && !entitlement.voiceBillingBlocked && packCheckoutReady
        ? packs.map(({ minutes, amountMinor, currency }) => ({ minutes, amountMinor, currency: currency.toUpperCase() }))
        : [];
    return { packCheckoutReady, packOffers };
}

export async function readHostedVoiceQuota(tx: Tx, accountId: string, env: NodeJS.ProcessEnv, now: Date,
    admittedEntitlement?: HostedAccountLimitsResult,
    preloaded?: Readonly<{ monthlyGrantSeconds?: number }>) {
    const entitlement = admittedEntitlement ?? await readHostedAccountLimitsInTx(tx, accountId, env, now);
    if (!entitlement.ok) return entitlement;

    // Resolve monthly minutes from the effective plan limits, including the base tier during retention grace.
    const voiceMinutes = !entitlement.voiceBillingBlocked ? (entitlement.limits.voiceMinutesPerMonth ?? 0) : 0;
    const included = voiceMinutes * 60;
    const maxSessionSeconds = Math.max(30, parseIntEnv(env.VOICE_MAX_SESSION_SECONDS, 20 * 60));
    // The default self-hosted lease renews each session. Explicit monthly
    // allowances on self-hosted Homes use the same meter as plan allowances.
    const selfHostedDefault = isDefaultSelfHostedVoice(env, entitlement);
    const { periodKey, resetsAt } = resolveVoiceQuotaWindow(now);
    const monthlyGrantSeconds = selfHostedDefault || entitlement.voiceBillingBlocked ? 0
        : preloaded?.monthlyGrantSeconds !== undefined ? preloaded.monthlyGrantSeconds
        : (await tx.usageGrant.aggregate({
            where: { ownerKind: 'account', ownerId: accountId, meter: 'voice_seconds', period: periodKey,
                status: { in: ['applied', 'redeemed'] }, expiresAt: { gt: now } },
            _sum: { amount: true },
        }))._sum.amount ?? 0;
    const monthlyIncludedSeconds = selfHostedDefault ? 0
        : Number.isSafeInteger(included) && included >= 0
            ? included + monthlyGrantSeconds : 0;
    const grantedBy = selfHostedDefault ? unmeteredVoiceGrant
        : entitlement.plan && !entitlement.inGrace && !entitlement.voiceBillingBlocked ? "subscription" : "free";
    const freeSessionsPerMonth = grantedBy === "subscription" ? 0 : Math.max(0, parseIntEnv(env.VOICE_FREE_SESSIONS_PER_MONTH, 0));
    const countedGrants: readonly string[] = entitlement.selfHosted ? ["free", unmeteredVoiceGrant] : ["free"];
    const conversation = monthlyIncludedSeconds > 0 || freeSessionsPerMonth > 0
        ? await readVoiceMonthlyConversationTotalsInTx(tx, accountId, periodKey, countedGrants)
        : { used: 0, free: 0, legacyUnknown: 0, linkedFree: 0 };
    // Include pack exposure from prior months and active leases straddling a UTC boundary.
    const unsettled = await readVoiceUnsettledRowsInTx(tx, accountId, periodKey, now);
    let activeSessions = 0;
    let hasRunningConversation = false;
    let monthlyUsedSeconds = conversation.used;
    let freeSessions = conversation.free;

    for (const lease of unsettled) {
        const active = lease.expiresAt > now.getTime();
        if (active) activeSessions++;
        if (!hasRunningConversation && isRunningHostedVoiceConversationLease(lease, now)) {
            hasRunningConversation = true;
        }
        if (lease.periodKey === periodKey) {
            monthlyUsedSeconds += lease.monthlySeconds;
            if (countedGrants.includes(lease.grantedBy)) freeSessions++;
        }
    }
    if (freeSessionsPerMonth > 0 && conversation.legacyUnknown > 0) {
        freeSessions += conversation.linkedFree;
    }
    const monthlySessionLimitReached = freeSessionsPerMonth > 0 && freeSessions >= freeSessionsPerMonth;
    const monthlyRemainingSeconds = monthlySessionLimitReached ? 0 : Math.max(0, monthlyIncludedSeconds - monthlyUsedSeconds);
    const { balance: packRemainingSeconds, nextExpiry, hasPackCreditHistory } = await readVoicePackBalanceInTx(tx, accountId, now,
        unsettled.map(lease => ({ leaseId: lease.id, seconds: lease.packSeconds, admittedAt: lease.createdAt })));
    const hasExtraAllowance = packRemainingSeconds > 0 || (monthlyGrantSeconds > 0 && monthlyRemainingSeconds > 0);
    const maxConcurrentSessions = Math.max(
        entitlement.limits.voiceConcurrentSessions ?? 1,
        hasExtraAllowance ? 1 : 0,
    );
    // Preserve unspent pack credit while billing blocks new sessions.
    const remainingSeconds = entitlement.voiceBillingBlocked ? 0 : monthlyRemainingSeconds + packRemainingSeconds;
    const admissionSeconds = entitlement.voiceBillingBlocked || (selfHostedDefault && monthlySessionLimitReached)
        ? 0 : selfHostedDefault ? maxSessionSeconds : remainingSeconds;
    const { packCheckoutReady, packOffers } = resolveHostedVoicePackOffers(env, entitlement);
    const balance: HostedVoiceBalance = {
        remainingSeconds,
        monthlyIncludedSeconds,
        ...(selfHostedDefault && { sessionLimitSeconds: maxSessionSeconds }),
        maxConcurrentSessions,
        packRemainingSeconds,
        ...(nextExpiry && { packNextExpiry: { at: nextExpiry.at.toISOString(), amount: nextExpiry.amount } }),
        resetsAt: resetsAt.toISOString(),
        planId: entitlement.plan?.id ?? null,
        canPurchaseTopUp: packOffers.length > 0,
        ...(packOffers.length > 0 && { packOffers }),
        ...(entitlement.selfHosted && !entitlement.voiceBillingBlocked
            && monthlySessionLimitReached && admissionSeconds === 0
            ? { depletionCause: "monthly_session_limit" as const }
            : {}),
        status: selfHostedDefault ? (admissionSeconds > 0 ? "ready" : "depleted")
            : monthlyIncludedSeconds === 0 && !hasPackCreditHistory ? "no_minutes_on_plan"
            : remainingSeconds === 0 ? "depleted"
            : remainingSeconds < maxSessionSeconds && remainingSeconds < monthlyIncludedSeconds ? "low" : "ready",
    };
    return { ok: true as const, balance, admissionSeconds, periodKey, grantedBy, maxSessionSeconds, maxConcurrentSessions,
        selfHosted: entitlement.selfHosted, hasRunningConversation,
        activeSessions, monthlyGrantSeconds, monthlyUsedSeconds, monthlyRemainingSeconds, monthlySessionLimitReached, packCheckoutReady };
}
