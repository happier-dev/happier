import { hostedVoiceBalanceSchema } from "@happier-dev/protocol/voice/hostedVoice";
import { z } from "zod/mini";
import { isResolvedServerFeatureEnabledForGating, resolveServerFeaturesForGating } from "@/app/features/catalog/serverFeatureGate";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { readHostedVoiceQuota } from "@/app/voice/hostedVoiceQuota";
import { inReadSnapshot } from "@/storage/inTx";
import type { Fastify } from "../../types";

export function registerVoiceBalanceRoute(app: Fastify): void {
    const notFound = { error: "not_found" } as const;
    const unavailable = { error: "voice_balance_unavailable" } as const;
    app.get("/v1/voice/balance", {
        preHandler: app.authenticate,
        schema: {
            response: {
                200: hostedVoiceBalanceSchema,
                404: z.object({ error: z.literal(notFound.error) }),
                503: z.object({ error: z.literal(unavailable.error) }),
            },
        },
    }, async (request, reply) => {
        const env = await readRequestHomeEnv(request);
        if (!isResolvedServerFeatureEnabledForGating(resolveServerFeaturesForGating(env), "voice.happierVoice")) {
            return reply.code(404).send(notFound);
        }
        try {
            const quota = await inReadSnapshot(tx => readHostedVoiceQuota(tx, request.userId, env, new Date()));
            if (quota.ok) return reply.send(quota.balance);
            return quota.error === "account_not_found" ? reply.code(404).send(notFound) : reply.code(503).send(unavailable);
        } catch {
            return reply.code(503).send(unavailable);
        }
    });
}
