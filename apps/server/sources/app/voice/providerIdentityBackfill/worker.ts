import { VoiceProviderConversationIdentityCollisionError } from "@/app/api/routes/voice/voiceProviderConversationIdentity";
import { log, warn } from "@/utils/logging/log";

import { runVoiceProviderIdentityBackfill } from "./run";

/** Start the predecessor-data upgrade on the serving database and end when its batches drain. */
export function startVoiceProviderIdentityBackfillWorker(): { done: Promise<void>; stop: () => Promise<void> } {
    const controller = new AbortController();
    const done = runVoiceProviderIdentityBackfill({ signal: controller.signal }).then(result => {
        if (result.conversationsProcessed > 0 || result.leasesProcessed > 0) {
            log({ module: "voice-provider-identity-backfill", ...result }, "Voice provider identities upgraded");
        }
    }).catch((error: unknown) => {
        const reason = error instanceof VoiceProviderConversationIdentityCollisionError ? "collision" : "upgrade_failed";
        warn({ module: "voice-provider-identity-backfill", reason }, "Voice provider identity upgrade stopped; the next start resumes it");
    });
    return { done, stop: async () => { controller.abort(); await done; } };
}
