import { emptyHostedVoiceProviderUsage, hostedVoiceProviderModalityUsageSchema, hostedVoiceProviderUsageReportSchema,
    hostedVoiceProviderUsageSchema, voiceHeartbeatIntervalMs, voiceHeartbeatGraceMs,
    hostedVoiceConversationChangedType, type HostedVoiceProviderUsage } from "@happier-dev/protocol/voice/hostedVoice";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { afterTx, type Tx } from "@/storage/inTx";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";

/** The Account's live conversations, excluding reservations, dictation and ended claims awaiting settlement. */
export function isRunningHostedVoiceConversationLease(
    lease: Readonly<{
        providerId: string | null;
        purpose: string;
        claimedAt: number | null;
        providerConversationId: string | null;
        endedAt: number | null;
        expiresAt: number;
        lastHeartbeatAt: number | null;
    }>,
    now: Date,
): boolean {
    if (
        lease.providerId !== hostedRealtimeBridgeProviderId
        || lease.purpose !== "conversation"
        || lease.claimedAt === null
        || lease.providerConversationId === null
        || lease.endedAt !== null
        || !(lease.expiresAt > now.getTime())
    ) {
        return false;
    }
    const heartbeatMs = lease.lastHeartbeatAt ?? lease.claimedAt;
    return heartbeatMs > hostedVoiceHeartbeatCutoff(now).getTime();
}

export function wakeHostedVoiceConversationAfterCommit(
    tx: Tx, leases: readonly Readonly<{ accountId: string; purpose: string }>[],
): void {
    const accounts = new Set(leases.filter(lease => lease.purpose === "conversation").map(lease => lease.accountId));
    if (accounts.size === 0) return;
    afterTx(tx, async () => {
        for (const userId of accounts) await eventRouter.emitEphemeral({
            userId,
            payload: { type: hostedVoiceConversationChangedType },
            recipientFilter: { type: "user-scoped-only" },
        });
    });
}

/** Ends an Account's leases that no call has claimed. A claimed lease belongs to settlement. */
export async function endUnclaimedHostedVoiceLeases(
    tx: Tx, owner: Readonly<{ accountId: string; leaseId?: string }>, now: Date,
): Promise<number> {
    // Claiming also requires an unexpired lease, so a claim and this write exclude each other.
    const { count } = await tx.voiceSessionLease.updateMany({
        where: {
            ...(owner.leaseId === undefined ? {} : { id: owner.leaseId }),
            accountId: owner.accountId,
            claimedAt: null,
            providerConversationId: null,
            expiresAt: { gt: now },
            conversation: null,
        },
        data: { expiresAt: now },
    });
    return count;
}

/** The Account's calls that occupy its concurrency limit, unclaimed starts aside. */
export async function readClaimedHostedVoiceLeaseIds(tx: Tx, accountId: string, now: Date): Promise<string[]> {
    const leases = await tx.voiceSessionLease.findMany({
        where: { accountId, providerConversationId: { not: null }, expiresAt: { gt: now }, conversation: null },
        select: { id: true },
    });
    return leases.map(lease => lease.id);
}

/**
 * Ends a call at Home using its last attestation. Receipt time governs reachability, and the
 * bridge's billable deadline governs how far Home can extend a recent attestation.
 */
export function endRunningHostedVoiceLease(
    lease: Readonly<{ claimedAt: Date; lastHeartbeatAt: Date | null; expiresAt: Date;
        attestedDurationSeconds: number; reservedSeconds: number; providerUsage: unknown }>,
    now: Date,
): Readonly<{ endedAt: Date; attestedDurationSeconds: number }> {
    const lastContactMs = (lease.lastHeartbeatAt ?? lease.claimedAt).getTime();
    const endedAtMs = Math.min(now.getTime(), lease.expiresAt.getTime(), lastContactMs + voiceHeartbeatGraceMs);
    const billableThroughMs = readHostedVoiceUsageCoverage(lease.providerUsage).billableThroughMs ?? endedAtMs;
    const unreportedSeconds = now.getTime() - lastContactMs <= voiceHeartbeatIntervalMs
        ? Math.max(0, Math.floor((Math.min(endedAtMs, billableThroughMs) - lastContactMs) / 1_000))
        : 0;
    return {
        endedAt: new Date(endedAtMs),
        attestedDurationSeconds: Math.min(lease.reservedSeconds, lease.attestedDurationSeconds + unreportedSeconds),
    };
}

/** Two heartbeat intervals give a disconnected socket a short opportunity to reconnect. */
export const voiceReconnectWindowMs = 2 * voiceHeartbeatIntervalMs;

/** Hosted provider binding for an admitted visual conversation. Older leases have no visual binding. */
export const hostedVoiceImageInputBindingRef = "hosted-image-input";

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

const modalityFields = Object.keys(
    hostedVoiceProviderModalityUsageSchema.shape,
) as (keyof typeof hostedVoiceProviderModalityUsageSchema.shape)[];

function readStoredProviderUsage(stored: unknown): HostedVoiceProviderUsage {
    if (stored === null) return emptyHostedVoiceProviderUsage;
    const usage = hostedVoiceProviderUsageReportSchema.parse(stored);
    if (hostedVoiceProviderUsageSchema.safeParse(usage).success) return usage;
    for (const field of modalityFields) delete usage[field];
    return { ...usage, llmUsageIncomplete: true };
}

function readHostedVoiceUsageCoverage(stored: unknown): {
    billableThroughMs?: number | null;
    earlierSocketUnreported?: true;
} {
    if (stored === null || typeof stored !== "object") return {};
    return {
        ...("billableThroughMs" in stored ? {
            billableThroughMs: typeof stored.billableThroughMs === "number" ? stored.billableThroughMs : null,
        } : {}),
        ...("earlierSocketUnreported" in stored ? { earlierSocketUnreported: true } : {}),
    };
}

export function storeHostedVoiceProviderUsage(
    stored: unknown,
    usage: HostedVoiceProviderUsage,
    report: { type: "reconnect" } | { type: "heartbeat"; billableThroughMs: number | null } | { type: "close" },
) {
    const coverage = readHostedVoiceUsageCoverage(stored);
    // Null on reconnect means the previous socket never reported. A heartbeat leaves its final report outstanding.
    const earlierSocketUnreported = coverage.earlierSocketUnreported
        || (report.type === "reconnect" && (stored === null || coverage.billableThroughMs !== undefined));
    return {
        ...usage,
        ...(earlierSocketUnreported ? { earlierSocketUnreported } : {}),
        ...(report.type === "close" ? {} : { billableThroughMs: report.type === "heartbeat" ? report.billableThroughMs : null }),
    };
}

export function readSettledHostedVoiceProviderUsage(stored: unknown): HostedVoiceProviderUsage | undefined {
    if (stored === null) return undefined;
    const usage = readStoredProviderUsage(stored);
    const { billableThroughMs, earlierSocketUnreported } = readHostedVoiceUsageCoverage(stored);
    if (billableThroughMs === undefined && !earlierSocketUnreported) return usage;
    const { modelRequestCount: _partialModelRequestCount, ...partialUsage } = usage;
    return { ...partialUsage, llmUsageIncomplete: true };
}

/** Cumulative reports can arrive out of order; a fenced socket can only add observed usage. */
export function mergeHostedVoiceProviderUsage(stored: unknown, reported?: HostedVoiceProviderUsage): HostedVoiceProviderUsage {
    const storedUsage = readStoredProviderUsage(stored);
    if (!reported) return storedUsage;
    const { modelRequestCount, ...previous } = storedUsage;
    const aggregate = {
        inputTokens: Math.max(previous.inputTokens, reported.inputTokens),
        // A report from a bridge without the counter leaves the full call total unknown.
        ...(reported.modelRequestCount !== undefined
            ? { modelRequestCount: Math.max(modelRequestCount ?? 0, reported.modelRequestCount) } : {}),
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
    const fallback = { ...previous, ...aggregate, llmUsageIncomplete: true };
    if (!hostedVoiceProviderUsageSchema.safeParse(reported).success) return fallback;

    const merged = { ...previous, ...aggregate };
    for (const field of modalityFields) {
        const count = reported[field];
        if (count !== undefined) merged[field] = Math.max(previous[field] ?? 0, count);
    }
    // Individually valid reports can disagree on the breakdown of the same
    // aggregate. Keep the last usable breakdown and mark the report incomplete.
    return hostedVoiceProviderUsageSchema.safeParse(merged).success
        ? merged
        : fallback;
}
