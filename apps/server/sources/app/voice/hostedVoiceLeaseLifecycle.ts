import { emptyHostedVoiceProviderUsage, hostedVoiceProviderUsageSchema, voiceHeartbeatIntervalMs, voiceHeartbeatGraceMs,
    type HostedVoiceProviderUsage } from "@happier-dev/protocol/voice/hostedVoice";

/** Two heartbeat intervals give a disconnected socket a short opportunity to reconnect. */
export const voiceReconnectWindowMs = 2 * voiceHeartbeatIntervalMs;

export function getHostedVoiceLeaseRecoveryDeadlineMs(
    lease: Readonly<{
        expiresAt?: Date | null;
        claimedAt?: Date | null;
        lastHeartbeatAt?: Date | null;
        endedAt?: Date | null;
    }>,
    fallbackMs = Number.POSITIVE_INFINITY,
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

/** A delayed heartbeat must not revive a claim whose bridge has already lost its grace. */
export function hostedVoiceHeartbeatCutoff(now: Date): Date {
    return new Date(now.getTime() - voiceHeartbeatGraceMs);
}

export function hostedVoiceLeaseHeartbeatWhere(now: Date, state: "live" | "stale") {
    const cutoff = hostedVoiceHeartbeatCutoff(now);
    const boundary = state === "live" ? { gt: cutoff } : { lte: cutoff };
    return { OR: [
        { lastHeartbeatAt: boundary },
        { lastHeartbeatAt: null, claimedAt: boundary },
    ] };
}

/** Cumulative reports can arrive out of order; a fenced socket can only add observed usage. */
export function mergeHostedVoiceProviderUsage(stored: unknown, reported?: HostedVoiceProviderUsage): HostedVoiceProviderUsage {
    const previous = stored === null ? emptyHostedVoiceProviderUsage : hostedVoiceProviderUsageSchema.parse(stored);
    if (!reported) return previous;
    return {
        inputTokens: Math.max(previous.inputTokens, reported.inputTokens),
        outputTokens: Math.max(previous.outputTokens, reported.outputTokens),
        cachedInputTokens: Math.max(previous.cachedInputTokens, reported.cachedInputTokens),
        ...(previous.interruptedInputTokens !== undefined || reported.interruptedInputTokens !== undefined
            ? { interruptedInputTokens: Math.max(previous.interruptedInputTokens ?? 0, reported.interruptedInputTokens ?? 0) } : {}),
        ...(previous.interruptedOutputTokens !== undefined || reported.interruptedOutputTokens !== undefined
            ? { interruptedOutputTokens: Math.max(previous.interruptedOutputTokens ?? 0, reported.interruptedOutputTokens ?? 0) } : {}),
        sttAudioBytes: Math.max(previous.sttAudioBytes, reported.sttAudioBytes),
        ttsCharacters: Math.max(previous.ttsCharacters, reported.ttsCharacters),
        llmUsageIncomplete: previous.llmUsageIncomplete || reported.llmUsageIncomplete,
    };
}
