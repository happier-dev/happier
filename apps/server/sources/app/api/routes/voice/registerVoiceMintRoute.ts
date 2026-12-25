import { randomBytes } from "node:crypto";
import { z } from "zod/mini";
import {
    defaultHappierVoicePersonaId, defaultHostedVoicePurpose, happierVoicePersonaIdSchema, hostedVoiceDeadlineCauseSchema, hostedVoicePurposeSchema,
    type HostedVoiceDeadlineCause,
} from "@happier-dev/protocol/voice/hostedVoice";
import { log } from "@/utils/logging/log";
import { afterTx, type Tx } from "@/storage/inTx";
import { inHostedVoiceWrite } from "@/app/voice/inHostedVoiceWrite";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { parseIntEnv } from "@/config/env";
import { createHostedRealtimeBridge, hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { isResolvedServerFeatureEnabledForGating, resolveServerFeaturesForGating } from "@/app/features/catalog/serverFeatureGate";
import type { ServerRoleVoiceMint } from "@/app/workers/serverRoleWork";
import { resolveVoiceMintRouteRateLimit } from "./voiceMintRateLimit";
import { voiceSessionCorrelationIdSchema } from "./voiceSessionLifecycleSchemas";
import { type Fastify } from "../../types";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { readDailyHostedVoiceUsage, readDailyHostedVoiceUsagePair, readHostedVoiceProviderDollarCapSeconds, readHostedVoiceQuota } from "@/app/voice/hostedVoiceQuota";
import { hostedVoiceBilledSeconds, hostedVoiceMaxDurationSeconds } from "@/app/voice/hostedVoiceBillingSeconds";
import { endUnclaimedHostedVoiceLeases, hostedVoiceImageInputBindingRef } from "@/app/voice/hostedVoiceLeaseLifecycle";

type VoiceDenyReason =
    | "voice_disabled"
    | "quota_exceeded"
    | "voice_no_allowance"
    | "voice_balance_depleted"
    | "voice_daily_cap_reached"
    | "voice_global_cap_reached"
    | "too_many_sessions"
    | "misconfigured"
    | "voice_bridge_unavailable"
    | "plan_config_unavailable"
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
    voiceBridgeCallbacksReady: ServerRoleVoiceMint["voiceBridgeCallbacksReady"],
    onLeaseCommitted?: (deadlineMs: number) => void,
): void {
    app.post("/v1/voice/token", {
        preHandler: app.authenticate,
        config: { rateLimit: resolveVoiceMintRouteRateLimit(process.env) },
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
                    deadlineCause: hostedVoiceDeadlineCauseSchema,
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
            return reply.code(503).send({ allowed: false, reason: "voice_bridge_unavailable" satisfies VoiceDenyReason });
        }

        const maxMinutesPerDay = Math.max(0, parseIntEnv(env.VOICE_MAX_MINUTES_PER_DAY, 0));
        const globalMaxMinutesPerDay = Math.max(0, parseIntEnv(process.env.VOICE_GLOBAL_MAX_MINUTES_PER_DAY, 0));
        const providerDollarCapSeconds = readHostedVoiceProviderDollarCapSeconds(process.env);
        const globalCapSeconds = Math.min(globalMaxMinutesPerDay > 0 ? globalMaxMinutesPerDay * 60 : Infinity,
            providerDollarCapSeconds ?? Infinity);
        const isPostgres = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres";

        try {
            const result = await inHostedVoiceWrite(async (tx) => {
                if (isPostgres) await lockAccountForMint(tx, userId);
                const now = new Date();
                const readAdmission = async () => {
                    const quota = await readHostedVoiceQuota(tx, userId, env, now);
                    if (!quota.ok) {
                        if (quota.error === "plan_config_unavailable") {
                            return { ok: false as const, statusCode: 503 as const, reason: quota.error satisfies VoiceDenyReason };
                        }
                        return { ok: false as const, statusCode: 403 as const, reason: "quota_exceeded" satisfies VoiceDenyReason };
                    }
                    if (!quota.selfHosted && providerDollarCapSeconds === null) {
                        return { ok: false as const, statusCode: 503 as const, reason: "misconfigured" satisfies VoiceDenyReason };
                    }

                    const { periodKey, maxSessionSeconds, maxConcurrentSessions, admissionSeconds } = quota;
                    const atConcurrencyLimit = quota.activeSessions >= maxConcurrentSessions;
                    const occupied = quota.activeSessions > 0 && atConcurrencyLimit;
                    if (admissionSeconds <= 0 && !occupied) {
                        const reason = quota.monthlySessionLimitReached ? "quota_exceeded"
                            : quota.balance.status === "no_minutes_on_plan" ? "voice_no_allowance" : "voice_balance_depleted";
                        return { ok: false as const, statusCode: 403 as const, reason: reason satisfies VoiceDenyReason };
                    }

                    const checkAccountDaily = admissionSeconds > 0 && maxMinutesPerDay > 0;
                    const checkGlobalDaily = Number.isFinite(globalCapSeconds);
                    const dailyPair = checkAccountDaily && checkGlobalDaily && !atConcurrencyLimit
                        ? await readDailyHostedVoiceUsagePair(tx, now, userId)
                        : null;
                    const dailyRemainingSeconds = checkAccountDaily
                        ? maxMinutesPerDay * 60 - (dailyPair ? dailyPair.accountUsed : await readDailyHostedVoiceUsage(tx, now, userId))
                        : Infinity;
                    if (dailyRemainingSeconds <= 0) {
                        return { ok: false as const, statusCode: 403 as const, reason: "voice_daily_cap_reached" satisfies VoiceDenyReason };
                    }

                    if (atConcurrencyLimit) {
                        return { ok: false as const, statusCode: 429 as const, reason: "too_many_sessions" satisfies VoiceDenyReason };
                    }

                    // Serializable admission makes this census and its new reservation one
                    // operation across accounts. Settlement transfers usage under the same isolation.
                    const creditDurationSeconds = hostedVoiceMaxDurationSeconds(admissionSeconds, purpose);
                    const globalRemainingSeconds = checkGlobalDaily
                        ? globalCapSeconds - (dailyPair ? dailyPair.globalUsed : await readDailyHostedVoiceUsage(tx, now))
                        : Infinity;
                    const reservedSeconds = Math.min(maxSessionSeconds, creditDurationSeconds, dailyRemainingSeconds, globalRemainingSeconds);
                    if (reservedSeconds <= 0) {
                        return { ok: false as const, statusCode: 503 as const, reason: "voice_global_cap_reached" satisfies VoiceDenyReason };
                    }
                    const deadlineCause: HostedVoiceDeadlineCause =
                        reservedSeconds === dailyRemainingSeconds ? "voice_daily_cap_reached"
                        : reservedSeconds === globalRemainingSeconds ? "voice_global_cap_reached"
                        : quota.balance.sessionLimitSeconds === undefined && reservedSeconds === creditDurationSeconds ? "voice_balance_depleted"
                        : reservedSeconds === maxSessionSeconds ? "voice_session_cap_reached"
                        : "voice_lease_expired";
                    return { ok: true as const, quota, periodKey, reservedSeconds, deadlineCause };
                };
                let admission = await readAdmission();
                // The answer to an earlier start may never have reached the person. Its lease
                // counts as a call and holds minutes, so it must not refuse the next start.
                if (!admission.ok && admission.reason !== "misconfigured" && admission.reason !== "plan_config_unavailable"
                    && await endUnclaimedHostedVoiceLeases(tx, { accountId: userId }, now) > 0) {
                    admission = await readAdmission();
                }
                if (!admission.ok) return admission;
                const { quota, periodKey, reservedSeconds, deadlineCause } = admission;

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
                        ...(quota.selfHosted && purpose === "conversation" && packReservedSeconds === 0
                            ? { providerBindingRef: hostedVoiceImageInputBindingRef } : {}),
                        reservedSeconds,
                        purpose,
                        packReservedSeconds,
                        expiresAt,
                        createdAt: now,
                    },
                    select: { id: true },
                });
                if (onLeaseCommitted) afterTx(tx, () => onLeaseCommitted(expiresAt.getTime()));
                return { ok: true as const, leaseId, bindingNonce, expiresAt, reservedSeconds, deadlineCause };
            }, { accountId: userId, globalMintCap: Number.isFinite(globalCapSeconds) });

            if (!result.ok) {
                return reply.code(result.statusCode).send({ allowed: false, reason: result.reason });
            }

            return reply.send({
                allowed: true,
                token: bridge.mintLease(result.leaseId, result.expiresAt, { personaId, purpose, deadlineCause: result.deadlineCause }),
                personaId,
                purpose,
                leaseId: result.leaseId,
                bindingNonce: result.bindingNonce,
                expiresAtMs: result.expiresAt.getTime(),
                endpointUrl: bridge.endpointUrl,
                reservedSeconds: result.reservedSeconds,
                deadlineCause: result.deadlineCause,
            });
        } catch {
            log({ module: "voice" }, "Failed to mint hosted voice session lease");
            return reply.code(503).send({ allowed: false, reason: "upstream_error" satisfies VoiceDenyReason });
        }
    });
}
