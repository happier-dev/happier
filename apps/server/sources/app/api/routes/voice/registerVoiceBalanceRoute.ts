import { hostedVoiceBalanceSchema } from "@happier-dev/protocol/voice/hostedVoice";
import { z } from "zod/mini";
import { isResolvedServerFeatureEnabledForGating, resolveServerFeaturesForGating } from "@/app/features/catalog/serverFeatureGate";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { hasRunningHostedVoiceConversation } from "@/app/voice/hostedVoiceLeaseLifecycle";
import { readHostedVoiceQuota } from "@/app/voice/hostedVoiceQuota";
import { inReadSnapshot } from "@/storage/inTx";
import { createAccountScopedHttpEntityTagOnSend } from "@/app/api/utils/httpEntityTagOnSend";
import type { Fastify } from "../../types";

const voiceBalanceEntityTagOnSend = createAccountScopedHttpEntityTagOnSend("voice-balance:v1");

export function registerVoiceBalanceRoute(app: Fastify): void {
    const notFound = { error: "not_found" } as const;
    const unavailable = { error: "voice_balance_unavailable" } as const;
    app.get("/v1/voice/balance", {
        preHandler: app.authenticate,
        onSend: voiceBalanceEntityTagOnSend,
        schema: {
            response: {
                200: hostedVoiceBalanceSchema,
                304: z.undefined(),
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
            const quota = await inReadSnapshot(async tx => {
                const now = new Date();
                const quota = await readHostedVoiceQuota(tx, request.userId, env, now);
                if (!quota.ok) return quota;
                const hasRunningConversation = await hasRunningHostedVoiceConversation(tx, request.userId, now);
                return { ...quota, balance: { ...quota.balance, hasRunningConversation } };
            });
            if (quota.ok) return reply.send(quota.balance);
            return quota.error === "account_not_found" ? reply.code(404).send(notFound) : reply.code(503).send(unavailable);
        } catch {
            return reply.code(503).send(unavailable);
        }
    });
}
