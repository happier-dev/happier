import {
    IdentityManagementDeniedError,
    setIdentityVisibilityInTx,
} from "@/app/auth/providers/accountIdentityLifecycle";
import { z } from "zod/mini";
import { inTx } from "@/storage/inTx";
import { type Fastify } from "../../types";

export function registerAccountIdentityVisibilityRoute(app: Fastify): void {
    app.patch('/v1/account/identity/:provider', {
        preHandler: app.authenticate,
        schema: {
            params: z.object({ provider: z.string() }),
            body: z.object({ showOnProfile: z.boolean() }),
            response: {
                200: z.object({ success: z.literal(true) }),
                404: z.object({ error: z.enum(['unsupported-provider', 'not-connected']) }),
                409: z.object({
                    error: z.literal('identity-management-denied'),
                    reason: z.enum(['required_by_team', 'last_login_method', 'management_unavailable']),
                }),
            },
        },
    }, async (request, reply) => {
        let result;
        try {
            result = await inTx(tx => setIdentityVisibilityInTx(tx, {
                accountId: request.userId, provider: request.params.provider.trim().toLowerCase(),
                showOnProfile: request.body.showOnProfile,
            }));
        } catch (error) {
            if (error instanceof IdentityManagementDeniedError) {
                return reply.code(409).send({ error: 'identity-management-denied', reason: error.reason });
            }
            throw error;
        }

        if (result !== "ok") return reply.code(404).send({ error: result });

        return reply.send({ success: true });
    });
}
