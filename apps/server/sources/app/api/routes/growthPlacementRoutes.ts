import { z } from 'zod';

import type { Fastify } from '@/app/api/types';
import {
    createHostedGrowthStore,
    growthPlacementDestinationSchema,
    growthPlacementResultSchema,
    growthPlacementTransferSchema,
} from '@/app/growth/growthStore';

export function growthPlacementRoutes(app: Fastify): void {
    app.post('/v1/growth/sites/:siteId/placement', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: z.strictObject({
                revision: z.number().int().positive(),
                destination: growthPlacementDestinationSchema,
                transfer: growthPlacementTransferSchema.optional(),
            }),
            response: {
                200: growthPlacementResultSchema.options[0],
                409: growthPlacementResultSchema.options[1],
            },
        },
    }, async (request, reply) => {
        const store = createHostedGrowthStore(request.userId);
        const result = await store.moveSitePlacement({ siteId: request.params.siteId, ...request.body });
        if (!result.ok) return reply.code(409).send(result);
        return reply.code(200).send(result);
    });
}
