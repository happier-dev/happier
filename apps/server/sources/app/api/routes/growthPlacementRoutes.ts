import { z } from 'zod';
import { optional } from 'zod/mini';
import { HostedTermsAcceptanceSchema } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { growthBingObservationSchema, growthCloudImportPageSchema, growthIndexNowResultSchema, growthIndexNowRetryInputSchema, growthPlacementAdmissionRefusalSchema, growthPlacementRevisionSchema,
    growthPlacementWriteResultSchema, growthRowKindSchema, growthSeoCrawlAdmissionSchema, growthSiteEraseResultSchema,
    growthSiteRowSelectionSchema, growthSiteRowsCountSchema, growthSiteRowsPageSchema, growthSpeedInputSchema, growthSpeedRefusalSchema, growthSpeedResultSchema } from '@happier-dev/protocol/growth/growthPlacementV1';

import type { Fastify } from '@/app/api/types';
import { isPresentUserAuthTokenKind, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';
import { HostedGrowthPlacementPlanError } from '@/app/plans/accountPlanEntitlement';
import {
    createHostedGrowthStore,
    growthPlacementDestinationSchema,
    growthPlacementMachineNotFoundSchema,
    growthPlacementRecordSchema,
    growthPlacementResultSchema,
    growthPlacementTransferSchema,
} from '@/app/growth/growthStore';
import { AutomationDisabledError, AutomationRunTargetUnavailableError, runAutomationNow } from '@/app/automations/automationCrudService';
import { AutomationValidationError } from '@/app/automations/automationValidation';
import { AutomationManualIdempotencyKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';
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
    app.post('/v1/growth/sites/:siteId/seo-crawl', {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            headers: z.looseObject({ 'idempotency-key': AutomationManualIdempotencyKeyV1Schema }),
            body: selectVerifiedCloudGrowthJob('seo_crawl').input.omit({ kind: true }).extend({
                automationId: z.string().min(1).max(256),
            }),
            response: { 202: growthSeoCrawlAdmissionSchema, 409: syncFailure },
        },
    }, async (request, reply) => {
        try {
            const run = await runAutomationNow({
                accountId: request.userId, automationId: request.body.automationId,
                expectedCloudSeoTarget: { siteId: request.params.siteId, jobKind: 'seo_crawl',
                    baseUrl: request.body.baseUrl, maxPages: request.body.maxPages, noSitemapPageLimit: request.body.noSitemapPageLimit },
                idempotencyKey: request.headers['idempotency-key'],
            });
            if (!run) return reply.code(409).send({ ok: false, error: 'placement_conflict' });
            return reply.code(202).send({ ok: true, automationId: run.automationId, runId: run.id });
        } catch (error) {
            if (error instanceof AutomationRunTargetUnavailableError) {
                return reply.code(409).send({ ok: false, error: error.code === 'seo_crawl_definition_changed' || error.code === 'feature_disabled'
                    ? error.code : 'placement_conflict' });
            }
            if (error instanceof AutomationDisabledError) {
                return reply.code(409).send({ ok: false, error: 'automation_disabled' });
            }
            if (error instanceof AutomationValidationError) {
                return reply.code(409).send({ ok: false, error: 'seo_cloud_crawl_unavailable' });
            }
            throw error;
        }
    });

    app.post('/v1/growth/sites/:siteId/speed', {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: growthSpeedInputSchema,
            response: { 200: growthSpeedResultSchema, 409: growthSpeedRefusalSchema },
        },
    }, async (request, reply) => {
        const { runHostedSpeed } = await import('@/app/growth/hostedSpeed');
        const result = await runHostedSpeed({ accountId: request.userId, siteId: request.params.siteId,
            input: request.body, signal: request.signal });
        if ('ok' in result) return reply.code(409).send(result);
        return reply.code(200).send(result);
    });

    app.post('/v1/growth/sites/:siteId/indexnow/retry', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: growthIndexNowRetryInputSchema,
            response: { 200: growthIndexNowResultSchema, 409: syncFailure },
        },
    }, async (request, reply) => {
        const { retryHostedDeployIndexNow } = await import('@/app/growth/hostedIndexNow');
        const result = await retryHostedDeployIndexNow({ ...request.body, accountId: request.userId,
            siteId: request.params.siteId, signal: request.signal });
        if (!result) return reply.code(409).send({ ok: false, error: 'placement_conflict' });
        return reply.code(200).send(result);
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
        const rows = await store.listPlacedSiteRows(request.params.siteId, request.query.kind,
            { take: request.query.take, afterId: request.query.afterId, idPrefix: request.query.idPrefix });
        if (rows === null) return reply.code(409).send({ ok: false, error: 'placement_conflict' });
        return reply.code(200).send({ rows });
    });

    app.post('/v1/growth/sites/:siteId/rows', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: growthSiteRowSelectionSchema,
            response: { 200: growthSiteRowsPageSchema, 409: syncFailure },
        },
    }, async (request, reply) => {
        const { kind, ids } = request.body;
        const rows = await createHostedGrowthStore(request.userId).listPlacedSiteRows(request.params.siteId, kind, { ids });
        if (rows === null) return reply.code(409).send({ ok: false, error: 'placement_conflict' });
        return reply.code(200).send({ rows });
    });

    app.get('/v1/growth/sites/:siteId/row-count', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            querystring: z.strictObject({ kind: growthRowKindSchema, idPrefix: z.string().min(1) }),
            response: { 200: growthSiteRowsCountSchema, 409: syncFailure },
        },
    }, async (request, reply) => {
        const count = await createHostedGrowthStore(request.userId).countPlacedSiteRows(
            request.params.siteId, request.query.kind, request.query.idPrefix);
        if (count === null) return reply.code(409).send({ ok: false, error: 'placement_conflict' });
        return reply.code(200).send({ count });
    });

    app.post('/v1/growth/sites/:siteId/placement/bing-observation', {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ siteId: z.string().min(1) }),
            body: z.strictObject({ revision: growthPlacementRevisionSchema, observation: growthBingObservationSchema }),
            response: { 200: growthPlacementWriteResultSchema.options[0], 409: growthPlacementWriteResultSchema.options[1] },
        },
    }, async (request, reply) => {
        const result = await createHostedGrowthStore(request.userId).writeBingObservation(
            request.params.siteId, request.body.revision, request.body.observation);
        return reply.code(result.ok ? 200 : 409).send(result);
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
                404: growthPlacementMachineNotFoundSchema,
                409: growthPlacementResultSchema.options[1] },
        },
    }, async (request, reply) => {
        const result = await createHostedGrowthStore(request.userId).createPlacement(
            request.params.siteId, request.body.destination);
        if (!result.ok && result.error === 'machine_not_found') return reply.code(404).send(result);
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
                404: growthPlacementMachineNotFoundSchema,
                409: growthPlacementResultSchema.options[1],
            },
        },
    }, async (request, reply) => {
        const { kind, machineId } = request.body.destination;
        if (kind === 'cloud' && machineId !== undefined && !await db.machine.findFirst({
            where: { id: machineId, accountId: request.userId },
            select: { id: true },
        })) return reply.code(404).send({ ok: false, error: 'machine_not_found' });

        const store = createHostedGrowthStore(request.userId);
        try {
            const result = await store.moveSitePlacement({ siteId: request.params.siteId, ...request.body,
                termsAcceptance: isPresentUserAuthTokenKind(request.authTokenKind) ? request.body.termsAcceptance : undefined });
            if (!result.ok && result.error === 'machine_not_found') return reply.code(404).send(result);
            if (!result.ok) return reply.code(409).send(result);
            return reply.code(200).send(result);
        } catch (error) {
            if (error instanceof HostedGrowthPlacementPlanError) return reply.code(403).send({ ok: false, error: error.code });
            if (error instanceof HostedTermsOptInRequiredError) return reply.code(403).send({ ok: false, error: 'terms_acceptance_required' });
            throw error;
        }
    });
}
