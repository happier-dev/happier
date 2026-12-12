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

function computeLeaseNextDeadlineMs(
    lease: Readonly<{
        expiresAt?: Date | null;
        claimedAt?: Date | null;
        lastHeartbeatAt?: Date | null;
        endedAt?: Date | null;
    }>,
    fallbackMs: number,
): number {
    let deadlineMs = lease.expiresAt instanceof Date ? lease.expiresAt.getTime() : Number.POSITIVE_INFINITY;
    if (lease.endedAt instanceof Date) {
        deadlineMs = Math.min(deadlineMs, lease.endedAt.getTime() + voiceReconnectWindowMs);
    } else if (lease.claimedAt instanceof Date) {
        const heartbeatAt = lease.lastHeartbeatAt instanceof Date ? lease.lastHeartbeatAt : lease.claimedAt;
        // A live bridge can report its final duration just after the hard deadline.
        deadlineMs = heartbeatAt.getTime() + voiceHeartbeatGraceMs;
    }
    return Number.isFinite(deadlineMs) ? deadlineMs : fallbackMs;
}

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
    // arm directly for the exact earliest deadline across remaining leases instead of polling every 15s.
    const earliestByExpiry = await db.voiceSessionLease.findFirst({
        where: { ...unsettled, OR: [claimed, { expiresAt: { gt: now } }] },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
        select: { id: true, expiresAt: true, claimedAt: true, lastHeartbeatAt: true, endedAt: true },
    });
    if (earliestByExpiry === null) {
        return { hasRemaining: false, nextSweepAt: null };
    }
    let nextDeadlineMs = computeLeaseNextDeadlineMs(earliestByExpiry, retryAtMs);
    const [earliestEnded, earliestHeartbeated, earliestClaimedOnly, earliestRelevantExpiry] = await Promise.all([
        db.voiceSessionLease.findFirst({
            where: { ...unsettled, ...claimed, endedAt: { not: null } },
            orderBy: [{ endedAt: "asc" }, { id: "asc" }],
            select: { endedAt: true, expiresAt: true },
        }),
        db.voiceSessionLease.findFirst({
            where: { ...unsettled, ...claimed, endedAt: null, lastHeartbeatAt: { not: null } },
            orderBy: [{ lastHeartbeatAt: "asc" }, { id: "asc" }],
            select: { lastHeartbeatAt: true, claimedAt: true, expiresAt: true },
        }),
        db.voiceSessionLease.findFirst({
            where: { ...unsettled, ...claimed, endedAt: null, lastHeartbeatAt: null },
            orderBy: [{ claimedAt: "asc" }, { id: "asc" }],
            select: { claimedAt: true, expiresAt: true },
        }),
        earliestByExpiry.claimedAt && !earliestByExpiry.endedAt
            ? db.voiceSessionLease.findFirst({
                where: { ...unsettled, expiresAt: { gt: now }, OR: [{ claimedAt: null }, { ...claimed, endedAt: { not: null } }] },
                orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
                select: { expiresAt: true },
            }) : null,
    ]);
    for (const candidate of [earliestEnded, earliestHeartbeated, earliestClaimedOnly, earliestRelevantExpiry]) {
        if (candidate) {
            nextDeadlineMs = Math.min(nextDeadlineMs, computeLeaseNextDeadlineMs(candidate, retryAtMs));
        }
    }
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
export function startHostedVoiceLeaseSweeper(): { wake: () => void; stop: () => Promise<void> } {
    let active: Promise<void> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let scheduledAtMs = Number.POSITIVE_INFINITY;
    let stopped = false;
    let wakeRequested = false;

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
        wakeRequested = false;
        let nextSweepAtMs: number | null = null;
        active = sweepHostedVoiceLeasesWithNextDeadline()
            .then(result => {
                nextSweepAtMs = result.nextSweepAt ? result.nextSweepAt.getTime() : null;
            })
            .catch(() => {
                nextSweepAtMs = Date.now() + voiceHeartbeatIntervalMs;
                log({ module: "voice", level: "warn" }, "Voice lease sweep failed; the next heartbeat sweep will retry");
            })
            .finally(() => {
                active = null;
                if (stopped) return;
                if (wakeRequested) {
                    scheduleAt(Date.now());
                } else if (nextSweepAtMs !== null) {
                    scheduleAt(nextSweepAtMs);
                }
            });
    };
    run();
    return {
        wake() {
            if (stopped) return;
            // A commit can land after the active sweep has read its last lease,
            // or introduce a deadline earlier than the currently armed timer.
            wakeRequested = true;
            if (!active) scheduleAt(Date.now());
        },
        async stop() {
            stopped = true;
            clearTimer();
            await active;
        },
    };
}
