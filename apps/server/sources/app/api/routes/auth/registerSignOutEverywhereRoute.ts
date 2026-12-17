import { z } from "zod";
import { signOutEverywhere } from "@/app/auth/signIn/signOutEverywhere";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { type Fastify } from "../../types";

export function registerSignOutEverywhereRoute(app: Fastify): void {
    app.post("/v1/auth/sign-out-everywhere", {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.signOutEverywhere") },
        schema: {
            response: {
                200: z.object({ token: z.string() }),
                401: z.object({ error: z.literal("Invalid token"), code: z.literal("invalid-token") }),
                403: z.object({ error: z.literal("computer_sign_in_not_allowed") }),
            },
        },
    }, async (request, reply) => {
        // A lost or stolen computer must not be able to sign its owner out.
        if (request.signIn.terminalSignInId) {
            return reply.code(403).send({ error: "computer_sign_in_not_allowed" });
        }
        const token = await signOutEverywhere(request.signIn);
        if (!token) return reply.code(401).send({ error: "Invalid token", code: "invalid-token" });
        return reply.send({ token });
    });
}
