import { z } from "zod";

import type { Fastify } from "@/app/api/types";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";

import { AppleWalletOpenSslUnavailableError, createAppleWalletPass } from "./createAppleWalletPass";
import { createGoogleWalletSaveUrl } from "./createGoogleWalletSaveUrl";
import { readWalletCard, walletCardRequestSchema } from "./readWalletCard";
import { readWalletConfig } from "./walletConfig";

const errorResponses = {
    404: z.object({ error: z.enum(["not_found", "pass_not_found"]) }),
    503: z.object({ error: z.literal("wallet_unavailable") }),
};

/** Exports only the authenticated account's existing grants through its configured providers. */
export function registerSupporterWalletRoutes(app: Fastify): void {
    app.get("/v1/supporter/wallet/apple.pkpass", {
        preHandler: app.authenticate,
        schema: { querystring: walletCardRequestSchema, response: { ...errorResponses, 200: z.instanceof(Buffer) } },
    }, async (request, reply) => {
        const { apple } = readWalletConfig(await readRequestHomeEnv(request));
        if (!apple) return reply.code(503).send({ error: "wallet_unavailable" });
        const card = await readWalletCard(request.userId, request.query.card);
        if (!card) return reply.code(404).send({ error: "pass_not_found" });
        let pass: Buffer;
        try {
            pass = await createAppleWalletPass(card, apple);
        } catch (error) {
            if (error instanceof AppleWalletOpenSslUnavailableError) {
                return reply.code(503).send({ error: "wallet_unavailable" });
            }
            throw error;
        }
        return reply
            .header("cache-control", "no-store")
            .header("content-disposition", `attachment; filename="happier-${card.kind}-${card.number}.pkpass"`)
            .type("application/vnd.apple.pkpass")
            .send(pass);
    });

    app.post("/v1/supporter/wallet/google", {
        preHandler: app.authenticate,
        schema: {
            // Fastify validates a request with no body as null.
            body: walletCardRequestSchema.nullish(),
            response: {
                ...errorResponses,
                200: z.object({ saveUrl: z.url() }),
            },
        },
    }, async (request, reply) => {
        const { google } = readWalletConfig(await readRequestHomeEnv(request));
        if (!google) return reply.code(503).send({ error: "wallet_unavailable" });
        const card = await readWalletCard(request.userId, request.body?.card);
        if (!card) return reply.code(404).send({ error: "pass_not_found" });
        const saveUrl = createGoogleWalletSaveUrl(card, google, request.userId);
        return reply.header("cache-control", "no-store").send({ saveUrl });
    });
}
