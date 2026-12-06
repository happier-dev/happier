import type { HostedVoiceBalance } from "@happier-dev/protocol/voice/hostedVoice";
import type { Prisma } from "@prisma/client";
import { readPolarConfig } from "@/app/billing/polarClient";
import { readHostedAccountLimitsInTx } from "@/app/plans/accountPlanEntitlement";
import { parseIntEnv } from "@/config/env";
import type { Tx } from "@/storage/inTx";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { splitHostedVoiceCharge } from "./hostedVoiceBillingSeconds";
import { readVoicePackCreditSecondsInTx } from "./voicePackLedger";
import { readVoicePacksConfig } from "./voicePacksConfig";
import { resolveVoiceQuotaWindow } from "./voiceQuotaWindow";

/** Internal operator cost projection; it never enters a public balance or feature payload. */
export function readHostedVoiceProviderDollarCapSeconds(env: NodeJS.ProcessEnv): number | null {
    const dollars = Number(env.VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX);
    const dollarsPerMinute = Number(env.VOICE_PROVIDER_USD_PER_MINUTE);
    if (!Number.isFinite(dollars) || dollars <= 0 || !Number.isFinite(dollarsPerMinute) || dollarsPerMinute <= 0) return null;
    const seconds = Math.floor(dollars / dollarsPerMinute * 60);
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

export async function readDailyHostedVoiceUsage(tx: Tx, now: Date, accountId?: string): Promise<number> {
    const { dayStart } = resolveVoiceQuotaWindow(now);
    const where = { accountId, createdAt: { gte: dayStart } };
    // The operator's spend cap measures raw provider time, independent of the customer bucket.
    const [completed, active, expired] = await Promise.all([
        tx.voiceConversation.aggregate({ where, _sum: { durationSeconds: true } }),
        tx.voiceSessionLease.aggregate({ where: { ...where, expiresAt: { gt: now }, conversation: null }, _sum: { reservedSeconds: true } }),
        tx.voiceSessionLease.aggregate({ where: { ...where, expiresAt: { lte: now }, conversation: null }, _sum: { attestedDurationSeconds: true } }),
    ]);
    return (completed._sum.durationSeconds ?? 0) + (active._sum.reservedSeconds ?? 0) + (expired._sum.attestedDurationSeconds ?? 0);
}

export async function readHostedVoiceQuota(tx: Tx, accountId: string, env: NodeJS.ProcessEnv, now: Date) {
    const entitlement = await readHostedAccountLimitsInTx(tx, accountId, env, now);
    if (!entitlement.ok) return entitlement;

    // Resolve monthly minutes from the effective plan limits, including the base tier during retention grace.
    const voiceMinutes = !entitlement.voiceBillingBlocked ? (entitlement.limits.voiceMinutesPerMonth ?? 0) : 0;
    const included = voiceMinutes * 60;
    const maxSessionSeconds = Math.max(30, parseIntEnv(env.VOICE_MAX_SESSION_SECONDS, 20 * 60));
    // Self-hosted Voice has no monthly plan meter. Expose one renewable session's
    // budget through the finite balance contract used by mint admission.
    const selfHostedDefault = entitlement.selfHosted && env.VOICE_FREE_MINUTES_PER_MONTH === undefined;
    const { periodKey, resetsAt } = resolveVoiceQuotaWindow(now);
    const reset = selfHostedDefault || entitlement.voiceBillingBlocked ? null : await tx.usageGrant.aggregate({
        where: { ownerKind: 'account', ownerId: accountId, meter: 'voice_seconds', period: periodKey,
            status: { in: ['applied', 'redeemed'] }, expiresAt: { gt: now } },
        _sum: { amount: true },
    });
    const monthlyGrantSeconds = reset?._sum.amount ?? 0;
    const monthlyIncludedSeconds = selfHostedDefault ? maxSessionSeconds
        : Number.isSafeInteger(included) && included >= 0
            ? included + monthlyGrantSeconds : 0;
    const grantedBy = entitlement.plan && !entitlement.inGrace && !entitlement.voiceBillingBlocked ? "subscription" : "free";
    const freeSessionsPerMonth = grantedBy === "free" ? Math.max(0, parseIntEnv(env.VOICE_FREE_SESSIONS_PER_MONTH, 0)) : 0;
    const monthlyWhere: Prisma.VoiceConversationWhereInput = { accountId, OR: [
        { grantPeriodKey: periodKey },
        { grantPeriodKey: null, lease: { periodKey } },
    ] };
    const withMonthlyBilling = { providerId: hostedRealtimeBridgeProviderId, billedUnits: { not: null } };
    const [monthly, legacy, unsettled, packCreditSeconds] = await Promise.all([
        monthlyIncludedSeconds > 0 && !selfHostedDefault ? tx.voiceConversation.groupBy({
            by: ["grantedBy"], where: { ...monthlyWhere, ...withMonthlyBilling },
            _sum: { billedUnits: true }, _count: { _all: true },
        }) : [],
        monthlyIncludedSeconds > 0 && !selfHostedDefault ? tx.voiceConversation.groupBy({
            by: ["grantedBy"], where: { ...monthlyWhere, NOT: withMonthlyBilling },
            _sum: { durationSeconds: true }, _count: { _all: true },
        }) : [],
        // Include pack exposure from prior months and active leases straddling a UTC boundary.
        tx.voiceSessionLease.findMany({
            where: { accountId, conversation: null, OR: [
                { expiresAt: { gt: now } },
                { periodKey, attestedDurationSeconds: { gt: 0 } },
                { packReservedSeconds: { gt: 0 }, attestedDurationSeconds: { gt: 0 } },
            ] },
            select: { expiresAt: true, grantedBy: true, periodKey: true, purpose: true,
                reservedSeconds: true, packReservedSeconds: true, attestedDurationSeconds: true },
        }),
        readVoicePackCreditSecondsInTx(tx, accountId),
    ]);
    let activeSessions = 0;
    let outstandingPackSeconds = 0;
    let monthlyUsedSeconds = monthly.reduce((sum, row) => sum + (row._sum.billedUnits ?? 0), 0)
        + legacy.reduce((sum, row) => sum + (row._sum.durationSeconds ?? 0), 0);
    let freeSessions = (monthly.find(row => row.grantedBy === "free")?._count._all ?? 0)
        + (legacy.find(row => row.grantedBy === "free")?._count._all ?? 0);

    for (const lease of unsettled) {
        const active = lease.expiresAt > now;
        if (active) activeSessions++;
        const rawSeconds = active ? lease.reservedSeconds : lease.attestedDurationSeconds ?? 0;
        const { monthlySeconds, packSeconds } = splitHostedVoiceCharge(lease, rawSeconds);
        outstandingPackSeconds += packSeconds;
        if (lease.periodKey === periodKey) {
            monthlyUsedSeconds += monthlySeconds;
            if (lease.grantedBy === "free") freeSessions++;
        }
    }
    if (freeSessionsPerMonth > 0 && legacy.some(row => row.grantedBy === null)) {
        freeSessions += await tx.voiceConversation.count({ where: {
            accountId, grantedBy: null, grantPeriodKey: null, lease: { grantedBy: "free", periodKey },
        } });
    }
    const monthlySessionLimitReached = freeSessionsPerMonth > 0 && freeSessions >= freeSessionsPerMonth;
    const monthlyRemainingSeconds = selfHostedDefault ? maxSessionSeconds
        : monthlySessionLimitReached ? 0 : Math.max(0, monthlyIncludedSeconds - monthlyUsedSeconds);
    const packRemainingSeconds = Math.max(0, packCreditSeconds - outstandingPackSeconds);
    const maxConcurrentSessions = Math.max(
        entitlement.limits.voiceConcurrentSessions ?? Math.max(1, parseIntEnv(env.VOICE_MAX_CONCURRENT_SESSIONS, 1)),
        packRemainingSeconds > 0 ? 1 : 0,
    );
    // Preserve unspent pack credit while billing blocks new sessions.
    const remainingSeconds = entitlement.voiceBillingBlocked ? 0 : monthlyRemainingSeconds + packRemainingSeconds;
    const packConfig = readVoicePacksConfig(env);
    const packOffers = !entitlement.voiceBillingBlocked && readPolarConfig(env)?.webhookSecret && packConfig.ok
        ? packConfig.config?.packs.map(({ minutes, amountMinor, currency }) => ({ minutes, amountMinor, currency: currency.toUpperCase() }))
        : undefined;
    const balance: HostedVoiceBalance = {
        remainingSeconds,
        monthlyIncludedSeconds,
        packRemainingSeconds,
        resetsAt: resetsAt.toISOString(),
        planId: entitlement.plan?.id ?? null,
        canPurchaseTopUp: Boolean(packOffers?.length),
        ...(packOffers?.length ? { packOffers } : {}),
        status: monthlyIncludedSeconds === 0 && packRemainingSeconds === 0 ? "no_minutes_on_plan"
            : remainingSeconds === 0 ? "depleted"
            : remainingSeconds < maxSessionSeconds && remainingSeconds < monthlyIncludedSeconds ? "low" : "ready",
    };
    return { ok: true as const, balance, periodKey, grantedBy, maxSessionSeconds, maxConcurrentSessions,
        activeSessions, monthlyGrantSeconds, monthlyUsedSeconds, monthlyRemainingSeconds, monthlySessionLimitReached };
}
