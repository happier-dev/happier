import { voiceHeartbeatGraceMs, voiceHeartbeatIntervalMs } from "@happier-dev/protocol/voice/hostedVoice";
import { completeVoiceSession } from "@/app/api/routes/voice/voiceSessionComplete";
import { db } from "@/storage/db";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { storageSql } from "@/storage/storageSql";
import { log } from "@/utils/logging/log";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { hostedVoiceLeaseHeartbeatWhere, voiceReconnectWindowMs } from "./hostedVoiceLeaseLifecycle";
import { inHostedVoiceWrite } from "./inHostedVoiceWrite";

/** Bounded sweep batch size so stale/expired lease storms never hold Serializable locks across unbounded sets. */
export const HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE = 100;
const MAX_TIMEOUT_MS = 2_147_483_647;

export type HostedVoiceLeaseSweepResult = Readonly<{
    hasRemaining: boolean;
    nextSweepAt: Date | null;
}>;

/** Recover lost callback/crashed bridge claims and return the exact earliest remaining deadline. */
export async function sweepHostedVoiceLeasesWithNextDeadline(now = new Date()): Promise<HostedVoiceLeaseSweepResult> {
    const unsettled = { providerId: hostedRealtimeBridgeProviderId, conversation: null };
    const claimed = { claimedAt: { not: null }, providerConversationId: { not: null } };
    // Read stale candidates outside the Serializable write lock so steady-state sweeps
    // with zero stale leases open zero Serializable transactions and cause zero SSI contention.
    const stale = await db.voiceSessionLease.findMany({
        where: { ...unsettled, endedAt: null, claimedAt: { not: null }, ...hostedVoiceLeaseHeartbeatWhere(now, "stale") },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
        take: HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE,
        select: { id: true, providerConversationId: true, lastHeartbeatAt: true, claimedAt: true, expiresAt: true },
    });
    if (stale.length) {
        const { sql, identifier: id } = storageSql();
        const provider = getDbProviderFromEnv(process.env, 'postgres');
        const timestamp = (date: Date) => provider === 'sqlite' ? date.getTime() : date;
        const matchesObservedValue = (column: string, value: string | Date | null) => value === null
            ? sql.sql`${id(column)} IS NULL`
            : sql.sql`${id(column)} = ${value instanceof Date ? timestamp(value) : value}`;
        const candidates = stale.flatMap(lease => {
            const heartbeatAt = lease.lastHeartbeatAt ?? lease.claimedAt;
            if (!heartbeatAt) return [];
            const deadline = new Date(Math.min(lease.expiresAt.getTime(), heartbeatAt.getTime() + voiceHeartbeatGraceMs));
            const storedDeadline = provider === 'postgres' ? sql.sql`CAST(${deadline} AS TIMESTAMP)` : sql.sql`${timestamp(deadline)}`;
            return [{
                deadline: sql.sql`WHEN ${lease.id} THEN ${storedDeadline}`,
                unchanged: sql.sql`(${id('id')} = ${lease.id}
                    AND ${matchesObservedValue('providerConversationId', lease.providerConversationId)}
                    AND ${matchesObservedValue('lastHeartbeatAt', lease.lastHeartbeatAt)}
                    AND ${matchesObservedValue('claimedAt', lease.claimedAt)})`,
            }];
        });
        // This cross-Account batch already compares the observed lease state in its UPDATE.
        if (candidates.length) await inHostedVoiceWrite(async tx => {
            await tx.$executeRaw(sql.sql`
                UPDATE ${id('VoiceSessionLease')}
                SET ${id('endedAt')} = CASE ${id('id')} ${sql.join(candidates.map(candidate => candidate.deadline), ' ')} END
                WHERE ${id('providerId')} = ${hostedRealtimeBridgeProviderId}
                  AND ${id('endedAt')} IS NULL
                  AND (${sql.join(candidates.map(candidate => candidate.unchanged), ' OR ')})
                  AND NOT EXISTS (SELECT 1 FROM ${id('VoiceConversation')} completed
                      WHERE completed.${id('leaseId')} = ${id('VoiceSessionLease')}.${id('id')})`);
        }, { accountId: null });
    }
    const ready = await db.voiceSessionLease.findMany({
        where: { ...unsettled, ...claimed, endedAt: { not: null }, OR: [
            { expiresAt: { lte: now } },
            { endedAt: { lte: new Date(now.getTime() - voiceReconnectWindowMs) } },
        ] },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
        take: HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE,
        select: { id: true, accountId: true, providerConversationId: true },
    });
    let hadSettlementRefusal = false;
    for (const lease of ready) {
        if (!lease.providerConversationId) continue;
        const result = await completeVoiceSession({ userId: lease.accountId, leaseId: lease.id,
            providerConversationId: lease.providerConversationId });
        if (!result.ok) {
            hadSettlementRefusal = true;
            log({ module: "voice", level: "warn", reason: result.reason }, "Voice lease sweep settlement refused");
        }
    }
    const retryAtMs = now.getTime() + voiceHeartbeatIntervalMs;
    if (stale.length === HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE || ready.length === HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE) {
        return {
            hasRemaining: true,
            nextSweepAt: new Date(hadSettlementRefusal ? retryAtMs : now.getTime()),
        };
    }
    // Unclaimed reservations can still be claimed before expiry (and /claim calls wake());
    // compute the exact earliest recovery deadline across all remaining leases in one SQL aggregate.
    const { sql, identifier: id } = storageSql();
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const nowValue = provider === 'sqlite' ? now.getTime() : now;
    const parseTimestamp = (value: Date | number | bigint | string | null | undefined): number | null => {
        if (value === null || value === undefined) return null;
        if (value instanceof Date) return value.getTime();
        if (typeof value === 'bigint') return Number(value);
        if (typeof value === 'number') return Number.isFinite(value) ? value : null;
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
    };
    const [remaining] = await db.$queryRaw<Array<{
        remainingCount: number | bigint;
        minEndedAt: Date | number | bigint | string | null;
        minLastHeartbeatAt: Date | number | bigint | string | null;
        minClaimedOnlyAt: Date | number | bigint | string | null;
        minRelevantExpiresAt: Date | number | bigint | string | null;
    }>>(sql.sql`
        SELECT
            COUNT(*) AS ${id('remainingCount')},
            MIN(CASE WHEN ${id('claimedAt')} IS NOT NULL AND ${id('providerConversationId')} IS NOT NULL
                AND ${id('endedAt')} IS NOT NULL THEN ${id('endedAt')} END) AS ${id('minEndedAt')},
            MIN(CASE WHEN ${id('claimedAt')} IS NOT NULL AND ${id('providerConversationId')} IS NOT NULL
                AND ${id('endedAt')} IS NULL AND ${id('lastHeartbeatAt')} IS NOT NULL THEN ${id('lastHeartbeatAt')} END) AS ${id('minLastHeartbeatAt')},
            MIN(CASE WHEN ${id('claimedAt')} IS NOT NULL AND ${id('providerConversationId')} IS NOT NULL
                AND ${id('endedAt')} IS NULL AND ${id('lastHeartbeatAt')} IS NULL THEN ${id('claimedAt')} END) AS ${id('minClaimedOnlyAt')},
            MIN(CASE WHEN (${id('claimedAt')} IS NULL OR ${id('providerConversationId')} IS NULL)
                AND ${id('expiresAt')} > ${nowValue} THEN ${id('expiresAt')}
                WHEN ${id('claimedAt')} IS NOT NULL AND ${id('providerConversationId')} IS NOT NULL
                AND ${id('endedAt')} IS NOT NULL THEN ${id('expiresAt')} END) AS ${id('minRelevantExpiresAt')}
        FROM ${id('VoiceSessionLease')} lease
        WHERE lease.${id('providerId')} = ${hostedRealtimeBridgeProviderId}
          AND NOT EXISTS (SELECT 1 FROM ${id('VoiceConversation')} completed
              WHERE completed.${id('leaseId')} = lease.${id('id')})
          AND ((lease.${id('claimedAt')} IS NOT NULL AND lease.${id('providerConversationId')} IS NOT NULL)
              OR lease.${id('expiresAt')} > ${nowValue})`);
    const remainingCount = Number(remaining?.remainingCount ?? 0);
    if (remainingCount === 0) {
        return { hasRemaining: false, nextSweepAt: null };
    }
    let nextDeadlineMs = Number.POSITIVE_INFINITY;
    const minEndedAtMs = parseTimestamp(remaining?.minEndedAt);
    if (minEndedAtMs !== null) nextDeadlineMs = Math.min(nextDeadlineMs, minEndedAtMs + voiceReconnectWindowMs);
    const minLastHeartbeatAtMs = parseTimestamp(remaining?.minLastHeartbeatAt);
    if (minLastHeartbeatAtMs !== null) nextDeadlineMs = Math.min(nextDeadlineMs, minLastHeartbeatAtMs + voiceHeartbeatGraceMs);
    const minClaimedOnlyAtMs = parseTimestamp(remaining?.minClaimedOnlyAt);
    if (minClaimedOnlyAtMs !== null) nextDeadlineMs = Math.min(nextDeadlineMs, minClaimedOnlyAtMs + voiceHeartbeatGraceMs);
    const minRelevantExpiresAtMs = parseTimestamp(remaining?.minRelevantExpiresAt);
    if (minRelevantExpiresAtMs !== null) nextDeadlineMs = Math.min(nextDeadlineMs, minRelevantExpiresAtMs);
    if (!Number.isFinite(nextDeadlineMs)) nextDeadlineMs = retryAtMs;
    if (hadSettlementRefusal && nextDeadlineMs <= now.getTime()) {
        nextDeadlineMs = retryAtMs;
    }
    return { hasRemaining: true, nextSweepAt: new Date(nextDeadlineMs) };
}

/** Recover lost callback/crashed bridge claims; settlement stays with the completion owner. */
export async function sweepHostedVoiceLeases(now = new Date()): Promise<boolean> {
    return (await sweepHostedVoiceLeasesWithNextDeadline(now)).hasRemaining;
}

/** Recover missed bridge callbacks at each lease's exact earliest deadline, independently of private ingress. */
export function startHostedVoiceLeaseSweeper(): { wake: (deadlineMs?: number) => void; stop: () => Promise<void> } {
    let active: Promise<void> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let scheduledAtMs = Number.POSITIVE_INFINITY;
    let stopped = false;
    let wakeRequestedAtMs = Number.POSITIVE_INFINITY;

    const clearTimer = () => {
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
        scheduledAtMs = Number.POSITIVE_INFINITY;
    };
    const scheduleAt = (targetAtMs: number) => {
        if (stopped || active) return;
        const nowMs = Date.now();
        const boundedTargetAtMs = Number.isFinite(targetAtMs) ? targetAtMs : nowMs + voiceHeartbeatIntervalMs;
        if (timer !== undefined && scheduledAtMs <= boundedTargetAtMs) return;
        clearTimer();
        const delayMs = Math.max(0, Math.min(MAX_TIMEOUT_MS, Math.trunc(boundedTargetAtMs - nowMs)));
        scheduledAtMs = nowMs + delayMs;
        timer = setTimeout(() => {
            timer = undefined;
            scheduledAtMs = Number.POSITIVE_INFINITY;
            run();
        }, delayMs);
        timer.unref?.();
    };
    const run = () => {
        if (stopped || active) return;
        clearTimer();
        wakeRequestedAtMs = Number.POSITIVE_INFINITY;
        let nextSweepAtMs = Number.POSITIVE_INFINITY;
        active = sweepHostedVoiceLeasesWithNextDeadline()
            .then(result => {
                nextSweepAtMs = result.nextSweepAt?.getTime() ?? Number.POSITIVE_INFINITY;
            })
            .catch(() => {
                nextSweepAtMs = Date.now() + voiceHeartbeatIntervalMs;
                log({ module: "voice", level: "warn" }, "Voice lease sweep failed; the next heartbeat sweep will retry");
            })
            .finally(() => {
                active = null;
                const targetAtMs = Math.min(nextSweepAtMs, wakeRequestedAtMs);
                if (Number.isFinite(targetAtMs)) scheduleAt(targetAtMs);
            });
    };
    run();
    return {
        wake(deadlineMs = Date.now()) {
            if (stopped) return;
            // A commit after the active pass's snapshot must survive until it rearms.
            wakeRequestedAtMs = Math.min(wakeRequestedAtMs, deadlineMs);
            scheduleAt(wakeRequestedAtMs);
        },
        async stop() {
            stopped = true;
            clearTimer();
            await active;
        },
    };
}
