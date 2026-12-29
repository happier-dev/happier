import { markAccountChangedForPlanInTx } from "@/app/plans/accountPlanState";
import { log } from "@/utils/logging/log";
import { db } from "@/storage/db";
import { inHostedVoiceWrite } from "@/app/voice/inHostedVoiceWrite";
import { isPrismaErrorCode } from "@/storage/prisma";
import { endRunningHostedVoiceLease, wakeHostedVoiceConversationAfterCommit } from "@/app/voice/hostedVoiceLeaseLifecycle";
import { splitHostedVoiceCharge } from "@/app/voice/hostedVoiceBillingSeconds";
import { recordVoicePackDebitInTx } from "@/app/voice/voicePackLedger";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { VoiceProviderConversationIdentityCollisionError, assertVoiceProviderConversationIdentityExactMatch, createVoiceProviderConversationIdentity } from "./voiceProviderConversationIdentity";

class VoiceCompletionConflictError extends Error {
    constructor() {
        super("voice_completion_conflict");
        this.name = "VoiceCompletionConflictError";
    }
}

export type VoiceSessionCompletionResult =
    | Readonly<{ ok: true; durationSeconds: number }>
    | Readonly<{ ok: false; reason: "not_found" | "upstream_error" }>;

const completedConversationSelect = {
    accountId: true,
    providerId: true,
    providerConversationId: true,
    providerConversationKey: true,
    durationSeconds: true,
    grantedBy: true,
    grantPeriodKey: true,
} as const;

function hasCanonicalVoiceSettlement<T extends {
    providerConversationKey: string | null;
    grantedBy: string | null;
    grantPeriodKey: string | null;
}>(row: T | null, key: string): row is T & {
    providerConversationKey: string;
    grantedBy: string;
    grantPeriodKey: string;
} {
    return row?.providerConversationKey === key && row.grantedBy !== null && row.grantPeriodKey !== null;
}

/** Reads the account-scoped settlement context shared by completion and release. */
export async function readVoiceSessionCompletionLease(userId: string, leaseId: string) {
    return await db.voiceSessionLease.findFirst({
        where: { id: leaseId, accountId: userId },
        select: {
            id: true,
            accountId: true,
            providerId: true,
            grantedBy: true,
            periodKey: true,
            providerBindingNonce: true,
            reservedSeconds: true,
            providerConversationId: true,
            conversation: { select: completedConversationSelect },
        },
    });
}

/** Settles provider-attested terminal usage for both completion and release. */
export async function completeVoiceSession(input: Readonly<{
    userId: string;
    leaseId: string;
    providerConversationId: string;
    lease?: Awaited<ReturnType<typeof readVoiceSessionCompletionLease>>;
    /** The person ends this call from another device: a running call ends and settles in one write. */
    endRunning?: boolean;
}>): Promise<VoiceSessionCompletionResult> {
    const { userId, leaseId, providerConversationId } = input;
    const lease = input.lease === undefined ? await readVoiceSessionCompletionLease(userId, leaseId) : input.lease;
    const providerId = lease?.providerId ?? lease?.conversation?.providerId;
    if (!lease?.providerBindingNonce || !providerId) {
        return { ok: false, reason: "not_found" };
    }
    const providerIdentity = createVoiceProviderConversationIdentity({ providerId, providerConversationId });

    // A completed row is already provider-attested durable truth. Retry it from storage so a
    // lost response does not become an upstream failure if the provider is later unavailable.
    // A replay of a retired provider can still read its stored, keyed result.
    try {
        const completedForLease = lease.conversation;
        if (hasCanonicalVoiceSettlement(completedForLease, providerIdentity.providerConversationKey)) {
            assertVoiceProviderConversationIdentityExactMatch({
                expected: providerIdentity,
                stored: {
                    providerId: completedForLease.providerId,
                    providerConversationId: completedForLease.providerConversationId,
                    providerConversationKey: completedForLease.providerConversationKey,
                },
            });
            if (
                completedForLease.accountId !== lease.accountId ||
                completedForLease.grantedBy !== lease.grantedBy ||
                completedForLease.grantPeriodKey !== lease.periodKey
            ) {
                return { ok: false, reason: "not_found" as const };
            }
            return { ok: true, durationSeconds: completedForLease.durationSeconds };
        }
        if (
            completedForLease &&
            (completedForLease.providerId !== providerIdentity.providerId ||
                completedForLease.providerConversationId !== providerIdentity.providerConversationId)
        ) {
            return { ok: false, reason: "not_found" as const };
        }
    } catch (e) {
        if (e instanceof VoiceProviderConversationIdentityCollisionError) {
            log({ module: "voice" }, "Voice provider conversation identity collision");
        }
        return { ok: false, reason: "upstream_error" as const };
    }

    if (lease.providerId !== hostedRealtimeBridgeProviderId) {
        return { ok: false, reason: "not_found" };
    }
    try {
        const result = await inHostedVoiceWrite(async (tx) => {
            // All rejection/conflict reads must finish before the first mutation. Returning a
            // rejection after a write would commit that write in an interactive transaction.
            // Hosted Bridge has always written a digest. A legacy row linked to this lease
            // is already available through the lease relation.
            const currentLease = await tx.voiceSessionLease.findUnique({
                where: { id: lease.id },
                select: {
                    id: true,
                    accountId: true,
                    providerId: true,
                    grantedBy: true,
                    periodKey: true,
                    providerBindingNonce: true,
                    providerConversationId: true,
                    attestedDurationSeconds: true,
                    reservedSeconds: true,
                    packReservedSeconds: true,
                    purpose: true,
                    providerUsage: true,
                    createdAt: true,
                    claimedAt: true,
                    lastHeartbeatAt: true,
                    expiresAt: true,
                    endedAt: true,
                    conversation: { select: { ...completedConversationSelect, id: true } },
                },
            });
            const existingForConversationByKey = await tx.voiceConversation.findUnique({
                where: {
                    providerId_providerConversationKey: {
                        providerId: providerIdentity.providerId,
                        providerConversationKey: providerIdentity.providerConversationKey,
                    },
                },
                select: {
                    id: true,
                    accountId: true,
                    leaseId: true,
                    providerId: true,
                    providerConversationId: true,
                    providerConversationKey: true,
                    durationSeconds: true,
                    grantedBy: true,
                    grantPeriodKey: true,
                },
            });
            if (existingForConversationByKey) {
                assertVoiceProviderConversationIdentityExactMatch({
                    expected: providerIdentity,
                    stored: {
                        providerId: existingForConversationByKey.providerId,
                        providerConversationId: existingForConversationByKey.providerConversationId,
                        providerConversationKey: existingForConversationByKey.providerConversationKey ?? "",
                    },
                });
            }
            const existingForLease = currentLease?.conversation;

            if (
                !currentLease ||
                currentLease.accountId !== lease.accountId ||
                currentLease.providerBindingNonce !== lease.providerBindingNonce ||
                currentLease.providerId !== lease.providerId
            ) {
                return "not_found" as const;
            }
            if (
                existingForConversationByKey &&
                (existingForConversationByKey.accountId !== lease.accountId ||
                    existingForConversationByKey.leaseId !== lease.id ||
                    existingForConversationByKey.providerId !== providerIdentity.providerId ||
                    existingForConversationByKey.providerConversationId !== providerIdentity.providerConversationId ||
                    (existingForConversationByKey.grantedBy !== null &&
                        existingForConversationByKey.grantedBy !== currentLease.grantedBy) ||
                    (existingForConversationByKey.grantPeriodKey !== null &&
                        existingForConversationByKey.grantPeriodKey !== currentLease.periodKey) ||
                    (existingForConversationByKey.providerConversationKey !== null &&
                        existingForConversationByKey.providerConversationKey !== providerIdentity.providerConversationKey))
            ) {
                return "not_found" as const;
            }
            if (
                existingForLease &&
                (existingForLease.accountId !== lease.accountId ||
                    existingForLease.providerId !== providerIdentity.providerId ||
                    existingForLease.providerConversationId !== providerIdentity.providerConversationId ||
                    (existingForLease.grantedBy !== null &&
                        existingForLease.grantedBy !== currentLease.grantedBy) ||
                    (existingForLease.grantPeriodKey !== null &&
                        existingForLease.grantPeriodKey !== currentLease.periodKey) ||
                    (existingForLease.providerConversationKey !== null &&
                        existingForLease.providerConversationKey !== providerIdentity.providerConversationKey))
            ) {
                return "not_found" as const;
            }

            const existingForConversation = existingForConversationByKey ?? existingForLease ?? null;
            // A concurrent completion can commit after the initial replay read.
            if (hasCanonicalVoiceSettlement(existingForConversation, providerIdentity.providerConversationKey)) {
                return { kind: "completed" as const, durationSeconds: existingForConversation.durationSeconds };
            }

            let durationSeconds: number;
            let startedAt: Date | null = null;
            let endedAt: Date | null = null;
            let endedNow: ReturnType<typeof endRunningHostedVoiceLease> | null = null;
            if (existingForConversation) {
                durationSeconds = existingForConversation.durationSeconds;
            } else {
                if (currentLease.providerConversationId !== providerConversationId ||
                    currentLease.claimedAt === null || currentLease.attestedDurationSeconds === null) {
                    return "not_found" as const;
                }
                // The bridge closes at its deadline. Crash recovery records the end
                // once the heartbeat is stale, so expiry alone cannot settle over a final report.
                const { claimedAt, attestedDurationSeconds } = currentLease;
                if (currentLease.endedAt === null && !input.endRunning) {
                    return "upstream_error" as const;
                }
                if (currentLease.endedAt === null) {
                    endedNow = endRunningHostedVoiceLease({ ...currentLease, claimedAt, attestedDurationSeconds }, new Date());
                }
                durationSeconds = endedNow?.attestedDurationSeconds ?? attestedDurationSeconds;
                startedAt = claimedAt;
                endedAt = endedNow?.endedAt ?? currentLease.endedAt;
            }

            const bindLease = await tx.voiceSessionLease.updateMany({
                where: {
                    id: currentLease.id,
                    accountId: currentLease.accountId,
                    providerId: currentLease.providerId,
                    providerBindingNonce: currentLease.providerBindingNonce,
                },
                data: {
                    providerId: providerIdentity.providerId,
                    providerConversationId: providerIdentity.providerConversationId,
                    providerConversationKey: providerIdentity.providerConversationKey,
                    ...endedNow,
                },
            });
            if (bindLease.count !== 1) {
                throw new VoiceCompletionConflictError();
            }

            if (existingForConversation?.providerConversationKey === null) {
                const upgradeLegacyConversation = await tx.voiceConversation.updateMany({
                    where: {
                        id: existingForConversation.id,
                        providerId: providerIdentity.providerId,
                        providerConversationId: providerIdentity.providerConversationId,
                        providerConversationKey: null,
                    },
                    data: {
                        providerConversationKey: providerIdentity.providerConversationKey,
                        grantedBy: currentLease.grantedBy,
                        grantPeriodKey: currentLease.periodKey,
                    },
                });
                if (upgradeLegacyConversation.count !== 1) {
                    throw new VoiceCompletionConflictError();
                }
            } else if (
                existingForConversation &&
                (existingForConversation.grantedBy === null ||
                    existingForConversation.grantPeriodKey === null)
            ) {
                const upgradeLegacyGrant = await tx.voiceConversation.updateMany({
                    where: {
                        id: existingForConversation.id,
                        OR: [
                            { grantedBy: null },
                            { grantPeriodKey: null },
                        ],
                    },
                    data: {
                        grantedBy: existingForConversation.grantedBy ?? currentLease.grantedBy,
                        grantPeriodKey: existingForConversation.grantPeriodKey ?? currentLease.periodKey,
                    },
                });
                if (upgradeLegacyGrant.count !== 1) {
                    throw new VoiceCompletionConflictError();
                }
            } else if (!existingForConversation) {
                const { monthlySeconds, packSeconds } = splitHostedVoiceCharge(currentLease, durationSeconds);
                await recordVoicePackDebitInTx(tx, currentLease.accountId, currentLease.id, packSeconds,
                    currentLease.createdAt);
                await tx.voiceConversation.create({
                    data: {
                        accountId: lease.accountId,
                        leaseId: lease.id,
                        providerId: providerIdentity.providerId,
                        providerConversationId: providerIdentity.providerConversationId,
                        providerConversationKey: providerIdentity.providerConversationKey,
                        startedAt,
                        endedAt,
                        durationSeconds,
                        billedUnits: monthlySeconds,
                        providerUsage: currentLease.providerUsage ?? undefined,
                        grantedBy: currentLease.grantedBy,
                        grantPeriodKey: currentLease.periodKey,
                    },
                });
                await markAccountChangedForPlanInTx(tx, currentLease.accountId);
            }
            if (endedNow) wakeHostedVoiceConversationAfterCommit(tx, [currentLease]);
            return {
                kind: "completed" as const,
                durationSeconds,
            };
        }, { accountId: userId, leaseId });
        if (typeof result === "string") return { ok: false, reason: result };
        return { ok: true, durationSeconds: result.durationSeconds };
    } catch (e) {
        if (e instanceof VoiceProviderConversationIdentityCollisionError) {
            log({ module: "voice" }, "Voice provider conversation identity collision");
            return { ok: false, reason: "upstream_error" as const };
        }
        if (e instanceof VoiceCompletionConflictError || isPrismaErrorCode(e, "P2002")) {
            const winner = await db.voiceConversation.findUnique({
                where: {
                    providerId_providerConversationKey: {
                        providerId: providerIdentity.providerId,
                        providerConversationKey: providerIdentity.providerConversationKey,
                    },
                },
                select: {
                    accountId: true,
                    leaseId: true,
                    providerId: true,
                    providerConversationId: true,
                    providerConversationKey: true,
                    durationSeconds: true,
                },
            }).catch(() => null);
            if (
                winner &&
                winner.accountId === lease.accountId &&
                winner.leaseId === lease.id &&
                winner.providerId === providerIdentity.providerId &&
                winner.providerConversationId === providerIdentity.providerConversationId &&
                winner.providerConversationKey === providerIdentity.providerConversationKey
            ) {
                return { ok: true, durationSeconds: winner.durationSeconds };
            }
            return { ok: false, reason: "not_found" as const };
        }
        log({ module: "voice" }, "Failed to persist voice conversation");
        return { ok: false, reason: "upstream_error" as const };
    }
}
