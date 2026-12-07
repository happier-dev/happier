import { z } from 'zod';

import type { Fastify } from '@/app/api/types';
import {
    createHostedGrowthStore,
    growthPlacementDestinationSchema,
    growthPlacementRecordSchema,
    growthPlacementResultSchema,
    growthPlacementTransferSchema,
    growthRowSchema,
} from '@/app/growth/growthStore';
import { runHostedGrowthJob } from '@/app/workers/growthWorker';
import { db } from '@/storage/db';

const [machineDestination, cloudDestination] = growthPlacementDestinationSchema.options;
const placementDestination = z.discriminatedUnion('kind', [
    machineDestination,
    cloudDestination.extend({ machineId: machineDestination.shape.machineId.optional() }),
]);

export function growthPlacementRoutes(app: Fastify): void {
    const syncFailure = z.object({ ok: z.literal(false), error: z.string(),
        usageSettlementError: z.literal('usage_settlement_failed').optional() });
    app.get('/v1/growth/sites/:siteId/placement', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            response: { 200: z.object({ placement: z.nullable(growthPlacementRecordSchema) }) },
        },
    }, async request => ({ placement: await createHostedGrowthStore(request.userId).readPlacement(request.params.siteId) }));
    app.post('/v1/growth/sites/:siteId/gsc-sync', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: z.strictObject({ gscProperty: z.string().min(1),
                secret: z.strictObject({ resourceId: z.string().min(1), revision: z.number().int().positive() }) }),
            response: {
                200: z.object({ ok: z.literal(true), latestFinalDate: z.string().nullable(),
                    dailyRows: z.number().int(), queries: z.number().int(), pages: z.number().int(),
                    usageSettlementError: z.literal('usage_settlement_failed').optional() }),
                403: syncFailure, 409: syncFailure, 429: syncFailure, 502: syncFailure, 503: syncFailure,
            },
        },
    }, async (request, reply) => {
        const result = await runHostedGrowthJob({ kind: 'gsc_sync', requesterAccountId: request.userId,
            siteId: request.params.siteId, ...request.body, signal: new AbortController().signal });
        if (!result.ok) {
            const status = result.error === 'bucket_limit_exceeded' ? 429
                : result.error === 'placement_conflict' ? 409
                : result.error === 'growth_worker_unavailable' ? 503
                : result.error === 'binding_not_found' || result.error === 'hosted_worker_use_not_allowed'
                    || result.error === 'resource_changed' || result.error === 'secret_requires_home_managed_storage'
                    || result.error === 'reauth_required' || result.error === 'cloud_credential_missing' ? 403 : 502;
            return reply.code(status).send({ ok: false, error: result.error,
                ...('usageSettlementError' in result ? { usageSettlementError: result.usageSettlementError } : {}) });
        }
        if (!('daily' in result.value)) return reply.code(502).send({ ok: false, error: 'growth_execution_failed' });
        return reply.code(200).send({ ok: true, latestFinalDate: result.value.latestFinalDate,
            dailyRows: result.value.daily.length, queries: result.value.queries.length,
            pages: result.value.pages.length,
            ...('usageSettlementError' in result ? { usageSettlementError: result.usageSettlementError } : {}) });
    });

    app.get('/v1/growth/sites/:siteId/gsc-rows', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            querystring: z.strictObject({ kind: z.enum(['gscDay', 'gscDimension']),
                take: z.coerce.number().int().positive(), afterId: z.string().optional() }),
            response: { 200: z.object({ rows: z.array(growthRowSchema) }), 409: syncFailure },
        },
    }, async (request, reply) => {
        const store = createHostedGrowthStore(request.userId);
        const placement = await store.readPlacement(request.params.siteId);
        if (placement?.placement.kind !== 'cloud') return reply.code(409).send({ ok: false, error: 'placement_conflict' });
        const rows = await store.listSiteRows(request.params.siteId, request.query.kind,
            { take: request.query.take, afterId: request.query.afterId });
        return reply.code(200).send({ rows });
    });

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
