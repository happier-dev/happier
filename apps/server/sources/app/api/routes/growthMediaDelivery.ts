import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyBaseLogger, FastifyInstance, FastifyTypeProvider, RawServerDefault } from 'fastify';
import { z } from 'zod';

import { GROWTH_MEDIA_DELIVERY_PATH, type GrowthMediaDelivery } from '@/app/growth/growthMediaDelivery';

const querySchema = z.strictObject({ capability: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

/** Mount on the key-holding ingress, with query strings excluded from access logs. */
export function registerGrowthMediaDeliveryRoute<Logger extends FastifyBaseLogger, TypeProvider extends FastifyTypeProvider>(
    app: FastifyInstance<RawServerDefault, IncomingMessage, ServerResponse, Logger, TypeProvider>,
    delivery: Pick<GrowthMediaDelivery, 'serve'>,
): void {
    app.route({
        method: ['HEAD', 'GET'],
        url: GROWTH_MEDIA_DELIVERY_PATH,
        exposeHeadRoute: false,
        async handler(request, reply) {
            reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
            const query = querySchema.safeParse(request.query);
            if (!query.success) return reply.code(404).send();
            await delivery.serve({
                token: query.data.capability,
                method: request.method === 'HEAD' ? 'HEAD' : 'GET',
                range: request.headers.range,
            }, async ({ status, headers, body }) => {
                if (headers) reply.headers(headers);
                reply.code(status).send(body);
                // Keep the worker's memory slot until Fastify has flushed the response.
                await reply;
            });
        },
    });
}
