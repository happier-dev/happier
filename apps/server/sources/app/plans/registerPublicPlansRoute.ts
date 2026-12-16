import { z } from 'zod/mini';
import { readSubscriberOffersInTx } from "@/app/billing/subscriberIntake";
import { inReadSnapshot } from "@/storage/inTx";
import type { Fastify } from '@/app/api/types';
import { httpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { resolveLimitTable } from './accountLimits';
import { projectPublicPlansV1, PublicPlansResponseSchema } from './publicPlansProjection';

/** The Home's published prices and current limits for anonymous callers. */
export function registerPublicPlansRoute(app: Fastify): void {
    app.get('/v1/plans', {
        onSend: httpEntityTagOnSend,
        schema: {
            querystring: z.object({ availability: z.optional(z.literal('true')) }),
            response: { 200: PublicPlansResponseSchema, 304: z.undefined(), 404: z.object({ error: z.literal('not_found') }) },
        },
    }, async (request, reply) => {
        const env = await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans', env)) return reply.code(404).send({ error: 'not_found' });
        const limits = resolveLimitTable(env);
        if (!limits.ok) return reply.code(404).send({ error: 'not_found' });
        const includeAvailability = request.query.availability === 'true';
        const availability = includeAvailability
            ? await inReadSnapshot(tx => readSubscriberOffersInTx(tx, limits.config, new Date()), { singleStatementRead: true })
            : undefined;
        reply.header('Cache-Control', includeAvailability ? 'no-store' : 'public, max-age=3600, stale-while-revalidate=3600');
        return reply.send(projectPublicPlansV1(env, limits, availability));
    });
}
