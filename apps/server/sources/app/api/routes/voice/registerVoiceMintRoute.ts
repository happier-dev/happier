import { randomBytes } from "node:crypto";
import { z } from "zod/mini";
import {
    defaultHappierVoicePersonaId, defaultHostedVoicePurpose, happierVoicePersonaIdSchema, hostedVoicePurposeSchema,
} from "@happier-dev/protocol/voice/hostedVoice";
import { log } from "@/utils/logging/log";
import { afterTx, type Tx } from "@/storage/inTx";
import { inHostedVoiceWrite } from "@/app/voice/inHostedVoiceWrite";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { parseIntEnv } from "@/config/env";
import { createHostedRealtimeBridge, hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { isResolvedServerFeatureEnabledForGating, resolveServerFeaturesForGating } from "@/app/features/catalog/serverFeatureGate";
import { pruneExpiredVoiceSessionLeases } from "@/app/voice/pruneExpiredVoiceSessionLeases";
import type { ServerRoleVoiceMint } from "@/app/workers/serverRoleWork";
import type { VoiceMintRateLimitHandler } from "./voiceMintRateLimit";
import { voiceSessionCorrelationIdSchema } from "./voiceSessionLifecycleSchemas";
import { type Fastify } from "../../types";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { readDailyHostedVoiceUsage, readHostedVoiceProviderDollarCapSeconds, readHostedVoiceQuota } from "@/app/voice/hostedVoiceQuota";
import { hostedVoiceBilledSeconds, hostedVoiceMaxDurationSeconds } from "@/app/voice/hostedVoiceBillingSeconds";

type VoiceDenyReason =
    | "voice_disabled"
    | "quota_exceeded"
    | "voice_balance_depleted"
    | "voice_global_cap_reached"
    | "too_many_sessions"
    | "misconfigured"
    | "upstream_error";

function createVoiceProviderBindingNonce(): string {
    return randomBytes(32).toString("base64url");
}

/**
 * Serializes concurrent mint transactions for one account so the
 * concurrency and quota reads share the same Serializable admission.
 *
 * Postgres: takes a transaction-scoped advisory lock keyed by the account id so
 * every concurrent mint for the same account is ordered, while different
 * accounts proceed in parallel. The lock auto-releases at commit/rollback.
 *
 * SQLite: writes are already globally serialized by the single-writer model, so
 * no extra lock is required.
 */
async function lockAccountForMint(tx: Tx, accountId: string): Promise<void> {
    const raw = tx as { $executeRawUnsafe?: (query: string, ...values: unknown[]) => Promise<unknown> };
    if (typeof raw.$executeRawUnsafe !== "function") return;
    // Hash the account id into the bigint transaction-lock key. The fixed seed
    // scopes that hash to Voice minting without narrowing it to PostgreSQL's
    // incompatible two-int4 advisory-lock overload.
    await raw.$executeRawUnsafe(
        `SELECT pg_advisory_xact_lock(hashtextextended($2, $1::bigint))`,
        0x766f6963, // "voic"
        accountId,
    );
}

export function registerVoiceMintRoute(
    app: Fastify,
    path: "/v1/voice/token" | "/v1/voice/lease/mint",
    mintRateLimit: VoiceMintRateLimitHandler | undefined,
    voiceBridgeCallbacksReady: ServerRoleVoiceMint["voiceBridgeCallbacksReady"],
    onLeaseCommitted?: () => void,
): void {
    app.post(path, {
        ...(mintRateLimit ? { onRequest: mintRateLimit } : null),
        preHandler: app.authenticate,
        config: {
            // The shared handler is installed explicitly by `voiceRoutes`.
            // Disable Fastify's automatic per-route limiter so these aliases
            // cannot acquire separate child stores.
            rateLimit: false,
        },
        schema: {
            body: z.looseObject({
                sessionId: z.optional(voiceSessionCorrelationIdSchema),
                personaId: z.optional(happierVoicePersonaIdSchema),
                purpose: z.optional(hostedVoicePurposeSchema),
            }),
            response: {
                200: z.object({
                    allowed: z.boolean(),
                    token: z.string(),
                    leaseId: z.string(),
                    bindingNonce: z.string(),
                    expiresAtMs: z.number(),
                    endpointUrl: z.string(),
                    personaId: happierVoicePersonaIdSchema,
                    purpose: hostedVoicePurposeSchema,
                    reservedSeconds: z.number().check(z.int(), z.minimum(1)),
                }),
                403: z.object({
                    allowed: z.boolean(),
                    reason: z.string(),
                }),
                429: z.object({
                    allowed: z.boolean(),
                    reason: z.string(),
                }),
                503: z.object({
                    allowed: z.boolean(),
                    reason: z.string(),
                }),
            },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const userId = request.userId; // CUID from JWT
        const {
            sessionId = null, personaId = defaultHappierVoicePersonaId, purpose = defaultHostedVoicePurpose,
        } = request.body ?? {};

        log({ module: "voice" }, "Voice token request");

        const env = requestHomeEnv;

        const serverFeatures = resolveServerFeaturesForGating(env);
        const voiceCaps = serverFeatures.capabilities.voice;
        const happierVoiceEnabled = isResolvedServerFeatureEnabledForGating(serverFeatures, "voice.happierVoice");
        if (!happierVoiceEnabled) {
            if (voiceCaps.disabledByBuildPolicy === true) {
                return reply.code(403).send({ allowed: false, reason: "voice_disabled" satisfies VoiceDenyReason });
            }
            if (voiceCaps.requested === true && voiceCaps.configured !== true) {
                return reply.code(503).send({ allowed: false, reason: "misconfigured" satisfies VoiceDenyReason });
            }
            return reply.code(403).send({ allowed: false, reason: "voice_disabled" satisfies VoiceDenyReason });
        }

        const bridge = createHostedRealtimeBridge(env);
        if (!bridge) {
            return reply.code(503).send({ allowed: false, reason: "misconfigured" satisfies VoiceDenyReason });
        }
        const disconnected = new AbortController();
        const abort = () => disconnected.abort();
        reply.raw.once("close", abort);
        const signal = AbortSignal.any([request.signal, disconnected.signal]);
        let ready: boolean;
        try {
            ready = await voiceBridgeCallbacksReady(signal);
        } finally {
            reply.raw.off("close", abort);
        }
        if (!ready || signal.aborted) {
            return reply.code(503).send({ allowed: false, reason: "misconfigured" satisfies VoiceDenyReason });
        }

        const maxMinutesPerDay = Math.max(0, parseIntEnv(env.VOICE_MAX_MINUTES_PER_DAY, 0));
        const globalMaxMinutesPerDay = Math.max(0, parseIntEnv(process.env.VOICE_GLOBAL_MAX_MINUTES_PER_DAY, 0));
        const providerDollarCapSeconds = readHostedVoiceProviderDollarCapSeconds(process.env);
        const globalCapSeconds = Math.min(globalMaxMinutesPerDay > 0 ? globalMaxMinutesPerDay * 60 : Infinity,
            providerDollarCapSeconds ?? Infinity);
        const isPostgres = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres";

        // Best-effort cleanup stays off the mint critical path.
        const now = new Date();
        const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        void pruneExpiredVoiceSessionLeases({ accountId: userId, cutoff, now }).catch(() => {});

        try {
            const result = await inHostedVoiceWrite(async (tx) => {
                if (isPostgres) await lockAccountForMint(tx, userId);
                const now = new Date();
                const quota = await readHostedVoiceQuota(tx, userId, env, now);
                if (!quota.ok) {
                    if (quota.error === "plan_config_unavailable") {
                        return { ok: false as const, statusCode: 503 as const, reason: "misconfigured" satisfies VoiceDenyReason };
                    }
                    return { ok: false as const, statusCode: 403 as const, reason: "quota_exceeded" satisfies VoiceDenyReason };
                }

                if (!quota.selfHosted && providerDollarCapSeconds === null) {
                    return { ok: false as const, statusCode: 503 as const, reason: "misconfigured" satisfies VoiceDenyReason };
                }

                const { periodKey, maxSessionSeconds, maxConcurrentSessions, admissionSeconds } = quota;
                const depleted = { ok: false as const, statusCode: 403 as const, reason: "voice_balance_depleted" satisfies VoiceDenyReason };
                if (admissionSeconds <= 0) {
                    return quota.monthlySessionLimitReached
                        ? { ok: false as const, statusCode: 403 as const, reason: "quota_exceeded" satisfies VoiceDenyReason }
                        : depleted;
                }

                const dailyRemainingSeconds = maxMinutesPerDay > 0
                    ? maxMinutesPerDay * 60 - await readDailyHostedVoiceUsage(tx, now, userId)
                    : maxSessionSeconds;
                const accountRemainingSeconds = Math.min(maxSessionSeconds,
                    hostedVoiceMaxDurationSeconds(admissionSeconds, purpose), dailyRemainingSeconds);
                if (accountRemainingSeconds <= 0) return depleted;

                if (quota.activeSessions >= maxConcurrentSessions) {
                    return { ok: false as const, statusCode: 429 as const, reason: "too_many_sessions" satisfies VoiceDenyReason };
                }

                // Serializable admission makes this census and its new reservation one
                // operation across accounts. Settlement transfers usage under the same isolation.
                const reservedSeconds = Number.isFinite(globalCapSeconds)
                    ? Math.min(accountRemainingSeconds, globalCapSeconds - await readDailyHostedVoiceUsage(tx, now))
                    : accountRemainingSeconds;
                if (reservedSeconds <= 0) {
                    return { ok: false as const, statusCode: 503 as const, reason: "voice_global_cap_reached" satisfies VoiceDenyReason };
                }

                const bindingNonce = createVoiceProviderBindingNonce();
                const billedSeconds = hostedVoiceBilledSeconds(reservedSeconds, purpose);
                const packReservedSeconds = quota.balance.sessionLimitSeconds === undefined
                    ? Math.max(0, billedSeconds - quota.monthlyRemainingSeconds) : 0;
                const expiresAt = new Date(Date.now() + reservedSeconds * 1000);
                const { id: leaseId } = await tx.voiceSessionLease.create({
                    data: {
                        accountId: userId,
                        sessionId,
                        periodKey,
                        grantedBy: billedSeconds === packReservedSeconds ? "pack" : quota.grantedBy,
                        providerId: hostedRealtimeBridgeProviderId,
                        providerBindingNonce: bindingNonce,
                        reservedSeconds,
                        purpose,
                        packReservedSeconds,
                        expiresAt,
                        createdAt: now,
                    },
                    select: { id: true },
                });
                if (onLeaseCommitted) afterTx(tx, onLeaseCommitted);
                return { ok: true as const, leaseId, bindingNonce, expiresAt, reservedSeconds };
            }, { accountId: userId, globalMintCap: Number.isFinite(globalCapSeconds) });

            if (!result.ok) {
                return reply.code(result.statusCode).send({ allowed: false, reason: result.reason });
            }

            return reply.send({
                allowed: true,
                token: bridge.mintLease(result.leaseId, result.expiresAt, { personaId, purpose }),
                personaId,
                purpose,
                leaseId: result.leaseId,
                bindingNonce: result.bindingNonce,
                expiresAtMs: result.expiresAt.getTime(),
                endpointUrl: bridge.endpointUrl,
                reservedSeconds: result.reservedSeconds,
            });
        } catch {
            log({ module: "voice" }, "Failed to mint hosted voice session lease");
            return reply.code(503).send({ allowed: false, reason: "upstream_error" satisfies VoiceDenyReason });
        }
    });
}
