import { z } from 'zod';

import type { Fastify } from '@/app/api/types';
import {
    createHostedGrowthStore,
    growthPlacementDestinationSchema,
    growthPlacementResultSchema,
    growthPlacementTransferSchema,
} from '@/app/growth/growthStore';
import { db } from '@/storage/db';

const [machineDestination, cloudDestination] = growthPlacementDestinationSchema.options;
const placementDestination = z.discriminatedUnion('kind', [
    machineDestination,
    cloudDestination.extend({ machineId: machineDestination.shape.machineId.optional() }),
]);

export function growthPlacementRoutes(app: Fastify): void {
    app.post('/v1/growth/sites/:siteId/placement', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: z.strictObject({
                revision: z.number().int().positive(),
                destination: placementDestination,
                transfer: growthPlacementTransferSchema.optional(),
            }),
            response: {
                200: growthPlacementResultSchema.options[0],
                404: z.object({ ok: z.literal(false), error: z.literal('machine_not_found') }),
                409: growthPlacementResultSchema.options[1],
            },
        },
    }, async (request, reply) => {
        const { machineId } = request.body.destination;
        if (machineId !== undefined && !await db.machine.findFirst({
            where: { id: machineId, accountId: request.userId },
            select: { id: true },
        })) return reply.code(404).send({ ok: false, error: 'machine_not_found' });

        const store = createHostedGrowthStore(request.userId);
        const result = await store.moveSitePlacement({ siteId: request.params.siteId, ...request.body });
        if (!result.ok) return reply.code(409).send(result);
        return reply.code(200).send(result);
    });
}
