import { voiceHeartbeatGraceMs, voiceHeartbeatIntervalMs } from "@happier-dev/protocol/voice/hostedVoice";
import { completeVoiceSession } from "@/app/api/routes/voice/voiceSessionComplete";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { log } from "@/utils/logging/log";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { hostedVoiceLeaseHeartbeatWhere, voiceReconnectWindowMs } from "./hostedVoiceLeaseLifecycle";

/** Recover lost callback/crashed bridge claims; settlement stays with the completion owner. */
export async function sweepHostedVoiceLeases(now = new Date()): Promise<void> {
    const active = { providerId: hostedRealtimeBridgeProviderId, conversation: null };
    await inTx(async tx => {
        const stale = await tx.voiceSessionLease.findMany({
            where: { ...active, endedAt: null, claimedAt: { not: null }, ...hostedVoiceLeaseHeartbeatWhere(now, "stale") },
            select: { id: true, providerConversationId: true, lastHeartbeatAt: true, claimedAt: true, expiresAt: true },
        });
        for (const lease of stale) {
            const lastHeartbeatAt = lease.lastHeartbeatAt ?? lease.claimedAt;
            if (!lastHeartbeatAt) continue;
            await tx.voiceSessionLease.updateMany({
                where: { ...active, id: lease.id, providerConversationId: lease.providerConversationId,
                    lastHeartbeatAt: lease.lastHeartbeatAt, endedAt: null },
                data: { endedAt: new Date(Math.min(lease.expiresAt.getTime(), lastHeartbeatAt.getTime() + voiceHeartbeatGraceMs)) },
            });
        }
    }, { isolationLevel: "Serializable" });
    const ready = await db.voiceSessionLease.findMany({
        where: { ...active, providerConversationId: { not: null }, claimedAt: { not: null }, OR: [
            { expiresAt: { lte: now } },
            { endedAt: { lte: new Date(now.getTime() - voiceReconnectWindowMs) } },
        ] },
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
}

/** Recover missed bridge callbacks on the heartbeat cadence, independently of private ingress. */
export function startHostedVoiceLeaseSweeper(): { stop: () => Promise<void> } {
    let active: Promise<void> | null = null;
    const run = () => {
        if (active) return;
        active = sweepHostedVoiceLeases().catch(() => {
            log({ module: "voice", level: "warn" }, "Voice lease sweep failed; the next heartbeat sweep will retry");
        }).finally(() => { active = null; });
    };
    const timer = setInterval(run, voiceHeartbeatIntervalMs);
    timer.unref();
    run();
    return {
        async stop() {
            clearInterval(timer);
            await active;
        },
    };
}
