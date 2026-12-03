import type { HostedVoiceBalance } from "@happier-dev/protocol/voice/hostedVoice";
import type { Prisma } from "@prisma/client";
import { readHostedAccountLimitsInTx } from "@/app/plans/accountPlanEntitlement";
import { parseIntEnv } from "@/config/env";
import type { Tx } from "@/storage/inTx";
import { resolveVoiceQuotaWindow } from "./voiceQuotaWindow";

/** Unexpired leases reserve their full grant. After expiry only attested time counts. */
async function readUnsettledVoiceUsage(tx: Tx, where: Prisma.VoiceSessionLeaseWhereInput, now: Date) {
    const active = await tx.voiceSessionLease.groupBy({
        by: ["grantedBy"],
        where: { ...where, expiresAt: { gt: now }, conversation: null },
        _sum: { reservedSeconds: true },
        _count: { _all: true },
    });
    const expired = await tx.voiceSessionLease.groupBy({
        by: ["grantedBy"],
        where: { ...where, expiresAt: { lte: now }, conversation: null, attestedDurationSeconds: { gt: 0 } },
        _sum: { attestedDurationSeconds: true },
        _count: { _all: true },
    });
    return {
        seconds: active.reduce((sum, row) => sum + (row._sum.reservedSeconds ?? 0), 0)
            + expired.reduce((sum, row) => sum + (row._sum.attestedDurationSeconds ?? 0), 0),
        freeSessions: (active.find(row => row.grantedBy === "free")?._count._all ?? 0)
            + (expired.find(row => row.grantedBy === "free")?._count._all ?? 0),
    };
}

export async function readDailyHostedVoiceUsage(tx: Tx, now: Date, accountId?: string): Promise<number> {
    const { dayStart } = resolveVoiceQuotaWindow(now);
    const where = { accountId, createdAt: { gte: dayStart } };
    const completed = await tx.voiceConversation.aggregate({ where, _sum: { durationSeconds: true } });
    const unsettled = await readUnsettledVoiceUsage(tx, where, now);
    return (completed._sum.durationSeconds ?? 0) + unsettled.seconds;
}

export async function readHostedVoiceQuota(tx: Tx, accountId: string, env: NodeJS.ProcessEnv, now: Date) {
    const entitlement = await readHostedAccountLimitsInTx(tx, accountId, env, now);
    if (!entitlement.ok) return entitlement;

    // Generic hosted limits treat null as unlimited. Hosted Voice spends prepaid seconds,
    // and cancelled/grace-period subscribers keep retention grace only (never Voice minutes).
    const voiceMinutes = entitlement.inGrace ? 0 : (entitlement.limits.voiceMinutesPerMonth ?? 0);
    const included = voiceMinutes * 60;
    const monthlyIncludedSeconds = Number.isSafeInteger(included) && included > 0 ? included : 0;
    const { periodKey, resetsAt } = resolveVoiceQuotaWindow(now);
    const grantedBy = entitlement.plan && !entitlement.inGrace ? "subscription" : "free";
    const freeSessionsPerMonth = grantedBy === "free" ? Math.max(0, parseIntEnv(env.VOICE_FREE_SESSIONS_PER_MONTH, 0)) : 0;
    const maxSessionSeconds = Math.max(30, parseIntEnv(env.VOICE_MAX_SESSION_SECONDS, 20 * 60));
    const maxConcurrentSessions = entitlement.limits.voiceConcurrentSessions ?? Math.max(1, parseIntEnv(env.VOICE_MAX_CONCURRENT_SESSIONS, 1));
    let remainingSeconds = monthlyIncludedSeconds;
    let freeSessions = 0;

    if (monthlyIncludedSeconds > 0) {
        const completed = await tx.voiceConversation.groupBy({
            by: ["grantedBy"],
            where: { accountId, OR: [
                { grantPeriodKey: periodKey },
                { grantPeriodKey: null, lease: { periodKey } },
            ] },
            _sum: { durationSeconds: true },
            _count: { _all: true },
        });
        const unsettled = await readUnsettledVoiceUsage(tx, { accountId, periodKey }, now);
        const usedSeconds = completed.reduce((sum, row) => sum + (row._sum.durationSeconds ?? 0), 0) + unsettled.seconds;
        remainingSeconds = Math.max(0, monthlyIncludedSeconds - usedSeconds);
        const legacyFree = freeSessionsPerMonth > 0 && completed.some(row => row.grantedBy === null)
            ? await tx.voiceConversation.count({ where: {
                accountId, grantedBy: null, grantPeriodKey: null, lease: { grantedBy: "free", periodKey },
            } }) : 0;
        freeSessions = (completed.find(row => row.grantedBy === "free")?._count._all ?? 0)
            + unsettled.freeSessions + legacyFree;
    }

    const balance: HostedVoiceBalance = {
        remainingSeconds,
        monthlyIncludedSeconds,
        packRemainingSeconds: 0,
        resetsAt: resetsAt.toISOString(),
        planId: entitlement.plan?.id ?? null,
        canPurchaseTopUp: false,
        status: monthlyIncludedSeconds === 0 ? "no_minutes_on_plan"
            : remainingSeconds === 0 ? "depleted"
            : remainingSeconds < Math.min(monthlyIncludedSeconds, maxSessionSeconds) ? "low" : "ready",
    };
    return { ok: true as const, balance, periodKey, grantedBy, maxSessionSeconds, maxConcurrentSessions, freeSessions, freeSessionsPerMonth };
}
