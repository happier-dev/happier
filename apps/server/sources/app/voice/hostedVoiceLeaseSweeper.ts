import { voiceHeartbeatIntervalMs } from "@happier-dev/protocol/voice/hostedVoice";
import { completeVoiceSession } from "@/app/api/routes/voice/voiceSessionComplete";
import { db } from "@/storage/db";
import { log } from "@/utils/logging/log";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";

async function sweepHostedVoiceLeases(): Promise<void> {
    // The hard lease deadline authorizes settlement when the bridge never sends a close.
    const leases = await db.voiceSessionLease.findMany({
        where: {
            providerId: hostedRealtimeBridgeProviderId,
            expiresAt: { lte: new Date() },
            claimedAt: { not: null },
            attestedDurationSeconds: { not: null },
            providerConversationId: { not: null },
            conversation: null,
        },
        select: { id: true, accountId: true, providerConversationId: true },
    });
    for (const lease of leases) {
        if (!lease.providerConversationId) continue;
        const result = await completeVoiceSession({
            userId: lease.accountId,
            leaseId: lease.id,
            providerConversationId: lease.providerConversationId,
        });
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
