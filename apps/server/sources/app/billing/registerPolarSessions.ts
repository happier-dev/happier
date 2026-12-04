import { z } from "zod/mini";

import type { Fastify } from "@/app/api/types";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { parsePlanReturnUrl } from "@/app/plans/planReturnUrl";
import { log } from "@/utils/logging/log";
import { readVoicePacksConfig } from "@/app/voice/voicePacksConfig";

import { type createPolarClient, PolarRequestError, readPolarConfig } from "./polarClient";

export function registerPolarSessions(app: Fastify, env: NodeJS.ProcessEnv | undefined, polar: ReturnType<typeof createPolarClient> | null): void {
    app.post("/v1/billing/checkout", {
        preHandler: app.authenticate,
        schema: {
            body: z.strictObject({
                product: z.string().check(z.minLength(1)),
                amountCents: z.optional(z.int().check(z.positive())),
                returnUrl: z.optional(z.string()),
            }),
            response: {
                200: z.object({ url: z.url({ protocol: /^https$/ }) }),
                400: z.object({ error: z.string() }),
                404: z.object({ error: z.literal("checkout_unavailable") }),
                503: z.object({ error: z.literal("provider_unavailable") }),
            },
        },
    }, async (request, reply) => {
        if (!polar) return reply.code(503).send({ error: "provider_unavailable" });
        const { product, amountCents, returnUrl } = request.body;
        if (!product.startsWith("voice_pack:")) return reply.code(404).send({ error: "checkout_unavailable" });
        if (!returnUrl) return reply.code(400).send({ error: "web_checkout_required" });
        const destination = parsePlanReturnUrl(returnUrl);
        if (!destination) return reply.code(400).send({ error: "invalid_return_url" });
        if (destination.protocol !== "https:" && destination.protocol !== "http:") {
            return reply.code(400).send({ error: "web_checkout_required" });
        }
        const requestEnv = env ?? await readRequestHomeEnv(request);
        const packs = readVoicePacksConfig(requestEnv);
        if (!packs.ok || !readPolarConfig(requestEnv)?.webhookSecret) return reply.code(503).send({ error: "provider_unavailable" });
        const pack = packs.config?.packs.find(({ minutes }) => product === `voice_pack:${minutes}`);
        if (!pack) return reply.code(404).send({ error: "checkout_unavailable" });
        if (amountCents !== undefined) return reply.code(400).send({ error: "invalid_amount" });
        try {
            const url = await polar.createCheckout({ accountId: request.userId, productId: pack.polarProductId, successUrl: destination.href });
            return reply.header("cache-control", "no-store").send({ url });
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            log({ module: "billing", level: "warn" }, `Polar checkout session failed: ${error.message}`);
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });
}
