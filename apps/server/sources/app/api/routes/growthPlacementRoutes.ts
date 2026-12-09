import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { optional } from 'zod/mini';
import { HostedTermsAcceptanceSchema } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { growthGscRowsV1Schema } from '@happier-dev/protocol/growth/gscRowsV1';
import { growthCloudImportPageSchema, growthPlacementAdmissionRefusalSchema, growthPlacementHasCloudHistory, growthPlacementRevisionSchema,
    growthPlacementWriteResultSchema, growthRowKindSchema, growthSeoCrawlResponseSchema, growthSiteEraseResultSchema,
    growthSiteRowsPageSchema } from '@happier-dev/protocol/growth/growthPlacementV1';

import type { Fastify } from '@/app/api/types';
import { isPresentUserAuthTokenKind } from '@/app/api/utils/requirePresentUser';
import { HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';
import { HostedGrowthPlacementPlanError } from '@/app/plans/accountPlanEntitlement';
import {
    createHostedGrowthStore,
    growthPlacementDestinationSchema,
    growthPlacementRecordSchema,
    growthPlacementResultSchema,
    growthPlacementTransferSchema,
} from '@/app/growth/growthStore';
import { selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';
import { runHostedGrowthJob, runHostedGrowthSeoCrawl } from '@/app/workers/growthWorker';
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
    app.delete('/v1/growth/sites/:siteId', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            response: { 200: growthSiteEraseResultSchema.options[0], 409: growthSiteEraseResultSchema.options[1] },
        },
    }, async (request, reply) => {
        const result = await createHostedGrowthStore(request.userId).eraseSite(request.params.siteId);
        if (!result.ok) return reply.code(409).send(result);
        return reply.code(200).send(result);
    });
    app.post('/v1/growth/sites/:siteId/gsc-sync', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: z.strictObject({ gscProperty: z.string().min(1), connectedAccountId: z.string().min(1).optional(),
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

    app.post('/v1/growth/sites/:siteId/seo-crawl', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: selectVerifiedCloudGrowthJob('seo_crawl').input.omit({ kind: true }),
            response: {
                200: growthSeoCrawlResponseSchema.options[0],
                400: syncFailure, 409: syncFailure, 429: syncFailure, 502: syncFailure, 503: syncFailure,
            },
        },
    }, async (request, reply) => {
        const crawlId = randomUUID();
        const abort = new AbortController();
        const onClose = () => abort.abort();
        reply.raw.once('close', onClose);
        try {
            const result = await runHostedGrowthSeoCrawl({ requesterAccountId: request.userId, crawlId,
                siteId: request.params.siteId, ...request.body, signal: abort.signal });
            const { usageSettlementError } = result;
            if (result.ok) return reply.code(200).send({ ok: true, crawlId, usageSettlementError,
                pagesTotal: result.value.pages.length, state: result.value.state, failureCode: result.value.failureCode });
            const status = result.error === 'bucket_limit_exceeded' ? 429
                : result.error === 'placement_conflict' ? 409
                : result.error === 'invalid_input' ? 400
                : result.error === 'growth_worker_unavailable' ? 503 : 502;
            return reply.code(status).send({ ok: false, error: result.error, usageSettlementError });
        } finally {
            reply.raw.off('close', onClose);
        }
    });

    app.get('/v1/growth/sites/:siteId/gsc-rows', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            querystring: z.strictObject({ kind: z.enum(['gscDay', 'gscDimension']),
                take: z.coerce.number().int().positive(), afterId: z.string().optional() }),
            response: { 200: growthGscRowsV1Schema, 409: syncFailure },
        },
    }, async (request, reply) => {
        const store = createHostedGrowthStore(request.userId);
        const placement = await store.readPlacement(request.params.siteId);
        if (!growthPlacementHasCloudHistory(placement)) return reply.code(409).send({ ok: false, error: 'placement_conflict' });
        const rows = await store.listSiteRows(request.params.siteId, request.query.kind,
            { take: request.query.take, afterId: request.query.afterId });
        return reply.code(200).send(growthGscRowsV1Schema.parse({ rows }));
    });

    app.get('/v1/growth/sites/:siteId/rows', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            querystring: z.strictObject({ kind: growthRowKindSchema,
                take: z.coerce.number().int().positive(), afterId: z.string().optional(), idPrefix: z.string().min(1).optional() }),
            response: { 200: growthSiteRowsPageSchema, 409: syncFailure },
        },
    }, async (request, reply) => {
        const store = createHostedGrowthStore(request.userId);
        const placement = await store.readPlacement(request.params.siteId);
        if (!growthPlacementHasCloudHistory(placement)) {
            return reply.code(409).send({ ok: false, error: 'placement_conflict' });
        }
        return reply.code(200).send({ rows: await store.listSiteRows(request.params.siteId,
            request.query.kind, { take: request.query.take, afterId: request.query.afterId, idPrefix: request.query.idPrefix }) });
    });

    app.post('/v1/growth/sites/:siteId/placement/cloud-import-page', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: growthCloudImportPageSchema,
            response: { 200: growthPlacementWriteResultSchema.options[0],
                409: growthPlacementWriteResultSchema.options[1] },
        },
    }, async (request, reply) => {
        const result = await createHostedGrowthStore(request.userId).importCloudPage(
            request.params.siteId, request.body.revision, request.body.rows);
        return reply.code(result.ok ? 200 : 409).send(result);
    });

    app.post('/v1/growth/sites/:siteId/placement/cloud-import-finish', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: z.strictObject({ revision: growthPlacementRevisionSchema }),
            response: { 200: growthPlacementWriteResultSchema.options[0],
                409: growthPlacementWriteResultSchema.options[1] },
        },
    }, async (request, reply) => {
        const result = await createHostedGrowthStore(request.userId).finishCloudImport(
            request.params.siteId, request.body.revision);
        return reply.code(result.ok ? 200 : 409).send(result);
    });

    app.post('/v1/growth/sites/:siteId/placement/create', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: z.strictObject({ destination: machineDestination }),
            response: { 200: growthPlacementResultSchema.options[0],
                404: z.object({ ok: z.literal(false), error: z.literal('machine_not_found') }),
                409: growthPlacementResultSchema.options[1] },
        },
    }, async (request, reply) => {
        if (!await db.machine.findFirst({ where: { id: request.body.destination.machineId, accountId: request.userId },
            select: { id: true } })) return reply.code(404).send({ ok: false, error: 'machine_not_found' });
        const result = await createHostedGrowthStore(request.userId).createPlacement(
            request.params.siteId, request.body.destination);
        return reply.code(result.ok ? 200 : 409).send(result);
    });

    app.post('/v1/growth/sites/:siteId/placement', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: z.strictObject({
                revision: z.number().int().positive(),
                destination: placementDestination,
                transfer: growthPlacementTransferSchema.optional(),
                termsAcceptance: optional(HostedTermsAcceptanceSchema),
            }),
            response: {
                200: growthPlacementResultSchema.options[0],
                403: growthPlacementAdmissionRefusalSchema,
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
        try {
            const result = await store.moveSitePlacement({ siteId: request.params.siteId, ...request.body,
                termsAcceptance: isPresentUserAuthTokenKind(request.authTokenKind) ? request.body.termsAcceptance : undefined });
            if (!result.ok) return reply.code(409).send(result);
            return reply.code(200).send(result);
        } catch (error) {
            if (error instanceof HostedGrowthPlacementPlanError) return reply.code(403).send({ ok: false, error: error.code });
            if (error instanceof HostedTermsOptInRequiredError) return reply.code(403).send({ ok: false, error: 'terms_acceptance_required' });
            throw error;
        }
    });
}
