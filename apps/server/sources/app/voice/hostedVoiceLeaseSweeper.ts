import { voiceHeartbeatGraceMs, voiceHeartbeatIntervalMs } from "@happier-dev/protocol/voice/hostedVoice";
import { completeVoiceSession } from "@/app/api/routes/voice/voiceSessionComplete";
import { db } from "@/storage/db";
import { log } from "@/utils/logging/log";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { hostedVoiceLeaseHeartbeatWhere, voiceReconnectWindowMs } from "./hostedVoiceLeaseLifecycle";
import { inHostedVoiceWrite } from "./inHostedVoiceWrite";

/** Bounded sweep batch size so stale/expired lease storms never hold Serializable locks across unbounded sets. */
export const HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE = 100;

/** Recover lost callback/crashed bridge claims; settlement stays with the completion owner. */
export async function sweepHostedVoiceLeases(now = new Date()): Promise<boolean> {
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
    if (stale.length > 0) {
        await inHostedVoiceWrite(async tx => {
            for (const lease of stale) {
                const lastHeartbeatAt = lease.lastHeartbeatAt ?? lease.claimedAt;
                if (!lastHeartbeatAt) continue;
                await tx.voiceSessionLease.updateMany({
                    where: { ...unsettled, id: lease.id, providerConversationId: lease.providerConversationId,
                        lastHeartbeatAt: lease.lastHeartbeatAt, endedAt: null },
                    data: { endedAt: new Date(Math.min(lease.expiresAt.getTime(), lastHeartbeatAt.getTime() + voiceHeartbeatGraceMs)) },
                });
            }
        });
    }
    const ready = await db.voiceSessionLease.findMany({
        where: { ...unsettled, ...claimed, OR: [
            { expiresAt: { lte: now } },
            { endedAt: { lte: new Date(now.getTime() - voiceReconnectWindowMs) } },
        ] },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
        take: HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE,
        select: { id: true, accountId: true, providerConversationId: true },
    });
    for (const lease of ready) {
        if (!lease.providerConversationId) continue;
        const result = await completeVoiceSession({ userId: lease.accountId, leaseId: lease.id,
            providerConversationId: lease.providerConversationId });
        if (!result.ok) {
            log({ module: "voice", level: "warn", reason: result.reason }, "Voice lease sweep settlement refused");
        }
    }
    if (stale.length === HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE || ready.length === HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE) {
        return true;
    }
    // Unclaimed reservations can still be claimed before expiry; only a claim needs settlement.
    const remaining = await db.voiceSessionLease.findFirst({
        where: { ...unsettled, OR: [claimed, { expiresAt: { gt: now } }] },
        select: { id: true },
    });
    return remaining !== null;
}

/** Recover missed bridge callbacks on the heartbeat cadence, independently of private ingress. */
export function startHostedVoiceLeaseSweeper(): { wake: () => void; stop: () => Promise<void> } {
    let active: Promise<void> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let wakeRequested = false;

    const schedule = () => {
        if (stopped || timer || active) return;
        timer = setTimeout(() => {
            timer = undefined;
            run();
        }, voiceHeartbeatIntervalMs);
        timer.unref?.();
    };
    const run = () => {
        wakeRequested = false;
        active = sweepHostedVoiceLeases()
            .then(hasWork => { wakeRequested ||= hasWork; })
            .catch(() => {
                wakeRequested = true;
                log({ module: "voice", level: "warn" }, "Voice lease sweep failed; the next heartbeat sweep will retry");
            })
            .finally(() => {
                active = null;
                if (wakeRequested) schedule();
            });
    };
    run();
    return {
        wake() {
            // A commit can land after the active sweep has read its last lease.
            wakeRequested = true;
            schedule();
        },
        async stop() {
            stopped = true;
            clearTimeout(timer);
            await active;
        },
    };
}
