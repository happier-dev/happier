import { z } from "zod/mini";
import { isResolvedServerFeatureEnabledForGating, resolveServerFeaturesForGating } from "@/app/features/catalog/serverFeatureGate";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { type VoiceSessionReleaseBody, voiceSessionReleaseBodySchema } from "./voiceSessionLifecycleSchemas";
import { type Fastify } from "../../types";
import { inHostedVoiceWrite } from "@/app/voice/inHostedVoiceWrite";
import { db } from "@/storage/db";
import { endUnclaimedHostedVoiceLeases, readClaimedHostedVoiceLeaseIds } from "@/app/voice/hostedVoiceLeaseLifecycle";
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

        const body = request.body as VoiceSessionReleaseBody;
        const endRunning = "endRunning" in body;
        try {
            const leaseIds = endRunning ? await readClaimedHostedVoiceLeaseIds(db, request.userId, new Date()) : [body.leaseId];
            for (const leaseId of leaseIds) {
                const lease = await readVoiceSessionCompletionLease(request.userId, leaseId);
                if (lease?.providerConversationId) {
                    const result = await completeVoiceSession({
                        userId: request.userId,
                        leaseId,
                        lease,
                        providerConversationId: lease.providerConversationId,
                        endRunning,
                    });
                    // A call that reconnected meanwhile answers not_found and still runs.
                    if (!result.ok && (endRunning || result.reason === "upstream_error")) {
                        return reply.code(503).send({ ok: false, reason: "upstream_error" as const });
                    }
                } else if (lease) {
                    await inHostedVoiceWrite(
                        tx => endUnclaimedHostedVoiceLeases(tx, { accountId: request.userId, leaseId }, new Date()),
                        { accountId: request.userId },
                    );
                }
            }
        } catch {
            return reply.code(503).send({ ok: false, reason: "upstream_error" as const });
        }

        // Deliberately existence-oblivious: release is idempotent and must not
        // disclose whether another Account owns the supplied lease id.
        return reply.send({ ok: true as const });
    });
}
