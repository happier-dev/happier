import { z } from "zod/mini";
import { isResolvedServerFeatureEnabledForGating, resolveServerFeaturesForGating } from "@/app/features/catalog/serverFeatureGate";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { type VoiceSessionReleaseBody, voiceSessionReleaseBodySchema } from "./voiceSessionLifecycleSchemas";
import { type Fastify } from "../../types";
import { inHostedVoiceWrite } from "@/app/voice/inHostedVoiceWrite";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { completeVoiceSession, readVoiceSessionCompletionLease } from "./voiceSessionComplete";

export function registerVoiceSessionReleaseRoute(app: Fastify): void {
    app.post("/v1/voice/session/release", {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "voice.sessionComplete"),
        },
        schema: {
            body: voiceSessionReleaseBodySchema,
            response: {
                200: z.object({ ok: z.literal(true) }),
                404: z.object({ ok: z.literal(false), reason: z.literal("not_found") }),
                503: z.object({ ok: z.literal(false), reason: z.literal("upstream_error") }),
            },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const serverFeatures = resolveServerFeaturesForGating(requestHomeEnv);
        if (!isResolvedServerFeatureEnabledForGating(serverFeatures, "voice.happierVoice")) {
            return reply.code(404).send({ ok: false, reason: "not_found" as const });
        }

        const { leaseId } = request.body as VoiceSessionReleaseBody;
        try {
            const lease = await readVoiceSessionCompletionLease(request.userId, leaseId);
            if (lease?.providerConversationId) {
                const result = await completeVoiceSession({
                    userId: request.userId,
                    leaseId,
                    lease,
                    providerConversationId: lease.providerConversationId,
                });
                if (!result.ok && result.reason === "upstream_error") {
                    return reply.code(503).send({ ok: false, reason: "upstream_error" as const });
                }
            } else if (lease) {
                await inHostedVoiceWrite(async tx => {
                    const now = new Date();
                    // Claim and release both condition their write on this lease
                    // remaining available. A claimed lease belongs to settlement.
                    await tx.voiceSessionLease.updateMany({
                        where: {
                            id: leaseId,
                            accountId: request.userId,
                            claimedAt: null,
                            providerConversationId: null,
                            expiresAt: { gt: now },
                            conversation: null,
                        },
                        data: { expiresAt: now },
                    });
                }, { accountId: request.userId });
            }
        } catch {
            return reply.code(503).send({ ok: false, reason: "upstream_error" as const });
        }

        // Deliberately existence-oblivious: release is idempotent and must not
        // disclose whether another Account owns the supplied lease id.
        return reply.send({ ok: true as const });
    });
}
