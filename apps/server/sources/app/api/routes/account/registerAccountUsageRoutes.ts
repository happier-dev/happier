import { AsyncLocalStorage } from 'node:async_hooks';
import { setImmediate } from 'node:timers/promises';
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryBatchResponseSchema, UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema, UsageEventHttpIngestRequestSchema, UsageNativeEventIngestBatchRequestSchema, UsageNativeEventIngestBatchResponseSchema, UsageNativeHistoryDeleteRequestSchema, USAGE_EVENT_INGEST_REFUSALS, USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, type UsageAnalyticsQueryBatchRequest, type UsageAnalyticsQueryBatchResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { FastifyReply } from 'fastify';
import { UsageModelPriceCatalogSchema } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import { z } from "zod/mini";
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { readDatabaseErrorCode } from "@/storage/transactionErrors";
import { log } from "@/utils/logging/log";
import { isWebLatencyTraceEnabled, recordWebLatencyPhase } from "@/utils/webLatencyTrace";
import { queryUsageAnalytics } from "@/app/usage/usageQueryService";
import { recordLegacyUsageReport, deleteNativeUsageHistory } from "@/app/usage/usageWriteService";
import { ingestNativeUsageEvents, ingestUsageEvent } from "@/app/usage/ingestUsageEvent";
import { LegacyUsageReportRouteBodySchema } from "@/app/usage/legacyUsageReportSchema";
import { type Fastify } from "../../types";
import { accountUsageRoutePaths } from "./accountUsageRoutePaths";
import { readUsageModelPriceCatalog, refreshUsageModelPriceCatalog } from '@/app/usage/usageModelPriceCatalog';
import { readCurrentSessionIdsInTx } from '@/app/session/access/sessionReadAdmission';
import { readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { copyUsageBatchProjectionTiming, startUsageAnalyticsBatch } from '@/app/usage/query/queryUsageAnalyticsBatch';
import { Readable } from 'node:stream';
import { collectUsageAnalyticsBatchDelivery, encodeUsageAnalyticsBatchDelivery,
    projectUsageAnalyticsBatchDelivery } from '@happier-dev/protocol/usage/usageCost';
import { createUsageAnalyticsEvidenceWriter, prepareUsageAnalyticsBatchResultDelivery, projectUsageAnalyticsBatchContributionPages,
    readUsageAnalyticsBatchContributionDelivery,
    USAGE_ANALYTICS_BATCH_TIMEOUT_MS, USAGE_PRICE_CATALOG_VERSION_QUERY, USAGE_PRICE_CATALOG_RETAINED } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { getUsageModelPriceCatalogVersion } from '@happier-dev/protocol/usage/usagePricingReuse';
import { makeHttpEntityTag, sendJsonWithHttpEntityTag } from '@/app/api/utils/httpEntityTag';
import { UsageQueryTiming } from '@/app/usage/query/usageQueryTiming';
import { registerSessionEvidenceRoute } from '@/app/usage/query/registerSessionEvidenceRoute';
import { UsageSourceInventoryScopeSchema } from '@happier-dev/protocol/inputs/usageQuery';
import { USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageNativeImportCoverageResultSchema } from '@happier-dev/protocol/usage/usageNativeImportCoverage';
import { readNativeUsageImportCoverage } from '@/app/usage/query/readNativeUsageImportCoverage';

const batchTimings = new WeakMap<object, UsageQueryTiming>();

const LegacyUsageReportRouteResponseSchema = z.object({
    success: z.literal(true),
    reportId: z.string(),
    createdAt: z.number(),
    updatedAt: z.number(),
});

const usageEventIngestRefusals = Object.values(USAGE_EVENT_INGEST_REFUSALS);

const UsageEventIngestRouteResponseSchema = z.object({
    success: z.literal(true),
    eventId: z.string(),
    createdAt: z.number(),
});

async function ensureReadableSessionIds(tx: Tx, accountId: string, sessionIds: readonly string[],
    authentication: SessionAccessAuthentication): Promise<boolean> {
    const requested = [...new Set(sessionIds)];
    const readable = await readCurrentSessionIdsInTx(tx, { accountId, sessionIds: requested, authentication });
    return requested.every(id => readable.has(id));
}

export function registerAccountUsageRoutes(app: Fastify): void {
    registerSessionEvidenceRoute(app);
    app.get(accountUsageRoutePaths.prices, {
        schema: { response: { 200: UsageModelPriceCatalogSchema, 304: z.optional(z.null()) } },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const catalog = await readUsageModelPriceCatalog();
        const etag = makeHttpEntityTag(JSON.stringify([
            'usage-prices:v1',
            getUsageModelPriceCatalogVersion(catalog),
            catalog.provenance.fetchStatus,
            catalog.provenance.errorCode ?? null,
        ]));
        return sendJsonWithHttpEntityTag(request, reply, catalog, etag);
    });

    app.post(accountUsageRoutePaths.pricesRefresh, {
        schema: { body: z.strictObject({}), response: { 200: UsageModelPriceCatalogSchema } },
        preHandler: app.authenticate,
    }, async (_request, reply) => reply.send(await refreshUsageModelPriceCatalog()));

    app.post(accountUsageRoutePaths.nativeImportCoverage, {
        // Only the exact admitted Action can carry a limited token into this Home read.
        config: { allowAdmittedRemoteMcpAction: USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 },
        schema: { body: UsageSourceInventoryScopeSchema, response: { 200: UsageNativeImportCoverageResultSchema } },
        preHandler: app.authenticate,
    }, async (request, reply) => reply.send(await readNativeUsageImportCoverage(request.userId, request.body)));

    app.post(accountUsageRoutePaths.legacyQuery, {
        schema: {
            body: z.object({
                sessionId: z.nullish(z.string()),
                startTime: z.nullish(z.number().check(z.int(), z.positive())),
                endTime: z.nullish(z.number().check(z.int(), z.positive())),
                groupBy: z.nullish(z.enum(['hour', 'day'])),
            }),
        },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId, startTime, endTime, groupBy } = request.body;
        const actualGroupBy = groupBy || 'day';

        try {
            const query = UsageAnalyticsQueryRequestSchema.parse({
                granularity: actualGroupBy, includeSeries: true,
                filters: sessionId ? { sessionIds: [sessionId] } : undefined,
                dateRange: startTime || endTime ? {
                    ...(startTime ? { startMs: startTime * 1000 } : {}),
                    // v1's retained millisecond instant is inclusive; v2 ranges are half-open.
                    ...(endTime ? { endMs: endTime * 1000 + 1 } : {}),
                } : undefined,
            });
            const admitted = !sessionId || await inReadSnapshot(tx =>
                ensureReadableSessionIds(tx, userId, [sessionId], readSessionAccessAuthenticationFromRequest(request)));
            if (!admitted) return reply.code(404).send({ error: 'Session not found' });
            const result = await queryUsageAnalytics(userId, query, () => reply.raw.destroyed, false);
            if (reply.raw.destroyed) { reply.hijack(); return; }
            return reply.send({
                usage: (result.series ?? []).map((bucket) => ({
                    timestamp: Math.floor(bucket.bucketStartMs / 1000), tokens: bucket.tokens,
                    cost: bucket.cost.effectiveUsd === undefined ? {} : { total: bucket.cost.effectiveUsd },
                    reportCount: bucket.eventCount,
                })),
                groupBy: actualGroupBy,
                totalReports: result.totals.eventCount,
            });
        } catch (error) {
            if (reply.raw.destroyed) { reply.hijack(); return; }
            if (readDatabaseErrorCode(error)) throw error;
            log({ module: 'api', level: 'error' }, `Failed to query usage reports: ${error}`);
            return reply.code(500).send({ error: 'Failed to query usage reports' });
        }
    });

    app.post(accountUsageRoutePaths.analyticsQuery, {
        schema: {
            body: UsageAnalyticsQueryRequestSchema,
            response: {
                200: UsageAnalyticsQueryResponseSchema,
                404: z.object({ error: z.enum(['Session not found', 'not_found']) }),
                500: z.object({ error: z.literal('Failed to query usage analytics') }),
            },
        },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            if (request.body.population === 'public_eligible_personal'
                && !await isServerFeatureEnabledForHome('account.publicProfiles', { request })) {
                return reply.code(404).send({ error: 'not_found' });
            }
            const sessionIds = request.body.filters?.sessionIds;
            if (sessionIds?.length && !await inReadSnapshot(tx => ensureReadableSessionIds(tx, request.userId,
                sessionIds, readSessionAccessAuthenticationFromRequest(request)))) {
                return reply.code(404).send({ error: 'Session not found' });
            }
            const result = await queryUsageAnalytics(request.userId, request.body, () => reply.raw.destroyed);
            if (reply.raw.destroyed) { reply.hijack(); return; }
            return reply.send(result);
        } catch (error) {
            if (reply.raw.destroyed) { reply.hijack(); return; }
            if (readDatabaseErrorCode(error)) throw error;
            log({ module: 'api', level: 'error' }, `Failed to query usage analytics: ${error}`);
            return reply.code(500).send({ error: 'Failed to query usage analytics' });
        }
    });

    app.post<{
        Body: UsageAnalyticsQueryBatchRequest;
        Querystring: Partial<Record<typeof USAGE_PRICE_CATALOG_VERSION_QUERY, string>>;
        Reply: UsageAnalyticsQueryBatchResponse | ReturnType<FastifyReply['serialize']> | Readable;
    }>(accountUsageRoutePaths.analyticsQueryBatch, {
        schema: { body: UsageAnalyticsQueryBatchRequestSchema, response: { 200: UsageAnalyticsQueryBatchResponseSchema } },
        onRequest: async request => { batchTimings.set(request, new UsageQueryTiming()); },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const timing = batchTimings.get(request)!;
        const queriesByKey = new Map(request.body.queries.map(query => [getUsageAnalyticsQueryRequestKey(query), query]));
        const queries = [...queriesByKey.values()];
        const publicEnabled = queries.some(query => query.population === 'public_eligible_personal')
            ? await isServerFeatureEnabledForHome('account.publicProfiles', { request }) : false;
        const admitted = await (async () => {
            const sessionIds = [...new Set(queries.flatMap(query => query.filters?.sessionIds ?? []))];
            const readable = sessionIds.length ? await inReadSnapshot(tx => readCurrentSessionIdsInTx(tx, { accountId: request.userId,
                sessionIds, authentication: readSessionAccessAuthenticationFromRequest(request) })) : new Set<string>();
            return queries.filter(query => (query.population !== 'public_eligible_personal' || publicEnabled)
                && (query.filters?.sessionIds ?? []).every(id => readable.has(id)));
        })().catch(error => {
            if (reply.raw.destroyed) { reply.hijack(); return null; }
            throw error;
        });
        if (!admitted) return;
        // Authentication, validation and feature/Session admission remain request-local.
        timing.durations.auth = performance.now() - timing.startedAt;
        if (reply.raw.destroyed) { reply.hijack(); return; }
        const isReaderClosed = () => reply.raw.destroyed;
        const retainedCatalog = (catalog: UsageAnalyticsQueryBatchResponse['priceCatalog']) =>
            catalog !== undefined && request.query[USAGE_PRICE_CATALOG_VERSION_QUERY] !== undefined
            && request.query[USAGE_PRICE_CATALOG_VERSION_QUERY] === getUsageModelPriceCatalogVersion(catalog);
        const { projection: contributionProjection, encoding, joinedWork, sharedEvidence } = readUsageAnalyticsBatchContributionDelivery(request.headers.accept);

        const stream = request.headers.accept?.includes('application/x-ndjson') === true;
        try {
            const disconnected = new AbortController();
            const abort = () => disconnected.abort();
            const running = admitted.length
                ? startUsageAnalyticsBatch(request.userId, request.body, admitted, isReaderClosed,
                    { joinedWork, projection: contributionProjection, stream, timeoutMs: USAGE_ANALYTICS_BATCH_TIMEOUT_MS,
                        signal: disconnected.signal })
                : undefined;
            if (running) {
                reply.raw.once('close', abort);
                const detach = () => reply.raw.off('close', abort);
                void running.result.then(detach, detach);
            }
            if (stream) {
                const slices = running?.slices();
                // Wait for the first settled slice before committing HTTP headers,
                // so capture failures still use the existing typed HTTP path.
                const header = (await slices?.next())?.value;
                if (reply.raw.destroyed) { reply.hijack(); return; }
                if (running) copyUsageBatchProjectionTiming(running.timing, timing);
                const catalog = header?.priceCatalog;
                const retained = retainedCatalog(catalog);
                const deliveredCatalog = retained ? undefined : catalog;
                const projectResult = prepareUsageAnalyticsBatchResultDelivery(request.body);
                const admittedQueries = new Set(admitted);
                const chunks = (async function* (): AsyncGenerator<UsageAnalyticsQueryBatchResponse> {
                    yield { v: 1, ...(deliveredCatalog ? { priceCatalog: deliveredCatalog } : {}), results: [] };
                    for await (const slice of slices ?? []) {
                        yield { v: 1, results: [projectResult(slice.results[0]!, deliveredCatalog)] };
                    }
                    for (const query of queries) if (!admittedQueries.has(query)) {
                        yield { v: 1, results: [{ query, error: 'not_found' }] };
                    }
                    if (running) yield* projectUsageAnalyticsBatchContributionPages((await running.result).results, request.body,
                        true, contributionProjection, running.pageSources);
                })();
                const writeEvidence = sharedEvidence ? createUsageAnalyticsEvidenceWriter(request.body) : undefined;
                const lines = (async function* () {
                    for await (const chunk of chunks) {
                        yield JSON.stringify(writeEvidence ? writeEvidence(chunk) : encoding ? encodeUsageAnalyticsBatchDelivery(chunk, encoding) : chunk) + '\n';
                        if (chunk.contributionPages) {
                            await setImmediate();
                            if (isReaderClosed()) return;
                        }
                    }
                })();
                if (isWebLatencyTraceEnabled()) {
                    const deliveryStartedAt = performance.now();
                    // Headers carry partial timings. Finish runs after the final frame is written.
                    reply.raw.once('finish', AsyncLocalStorage.bind(() => {
                        const delivery = performance.now() - deliveryStartedAt;
                        if (running) copyUsageBatchProjectionTiming(running.timing, timing);
                        const { read, fold, price, project } = timing.durations;
                        for (const [phase, elapsed] of Object.entries({ read, fold, price, project, delivery })) {
                            recordWebLatencyPhase(`usage.query-batch.${phase}`, elapsed);
                        }
                    }));
                }
                return reply.header('Server-Timing', timing.header({ streaming: true }))
                    .type(retained ? `application/x-ndjson; ${USAGE_PRICE_CATALOG_RETAINED}` : 'application/x-ndjson').send(Readable.from(lines));
            }
            const value = await running?.result;
            if (running) copyUsageBatchProjectionTiming(running.timing, timing);
            if (reply.raw.destroyed) { reply.hijack(); return; }
            const results = new Map(value?.results.map(result => [getUsageAnalyticsQueryRequestKey(result.query), result]));
            const catalog = value?.priceCatalog;
            const retained = retainedCatalog(catalog);
            const batch: UsageAnalyticsQueryBatchResponse = { v: 1, ...(catalog && !retained ? { priceCatalog: catalog } : {}),
                results: Array.from(queriesByKey, ([key, query]) => results.get(key) ?? { query, error: 'not_found' as const }) };
            const response = request.body.contributionQueries === undefined ? batch
                : timing.measure('project', () => collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(batch,
                    request.body, false, contributionProjection, running?.pageSources)));
            const serialized = timing.measure('serialize', () => reply.serialize(response));
            return reply.header('Server-Timing', timing.header())
                .type(retained ? `application/json; ${USAGE_PRICE_CATALOG_RETAINED}` : 'application/json').send(serialized);
        } catch (error) {
            if (reply.raw.destroyed) { reply.hijack(); return; }
            throw error;
        }
    });

    app.post(accountUsageRoutePaths.analyticsEventsIngest, {
        config: {
            restrictedCredentialBinding: {
                scope: "session",
                session: "body.sessionId",
                machine: "body.machineId",
                machineOptional: true,
            },
        },
        schema: {
            body: UsageEventHttpIngestRequestSchema,
            response: {
                200: UsageEventIngestRouteResponseSchema,
                400: z.object({ error: z.enum(usageEventIngestRefusals.filter(refusal => refusal.status === 400).map(refusal => refusal.body.error)) }),
                404: z.object({ error: z.enum(usageEventIngestRefusals.filter(refusal => refusal.status === 404).map(refusal => refusal.body.error)) }),
                500: z.object({ error: z.literal('Failed to save usage event') }),
            },
        },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const isReaderClosed = () => reply.raw.destroyed;
        const outcome = await ingestUsageEvent(request.userId, request.body, app.machineDaemonPresence && { io: app.machineDaemonPresence }, isReaderClosed);
        if (isReaderClosed()) { reply.hijack(); return; }
        return reply.code(outcome.status).send(outcome.body);
    });

    app.post(USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, {
        schema: {
            body: UsageNativeEventIngestBatchRequestSchema,
            response: { 200: UsageNativeEventIngestBatchResponseSchema },
        },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const outcome = await ingestNativeUsageEvents(request.userId, request.body.events, () => reply.raw.destroyed, request.body.sourceCoverage,
            app.machineDaemonPresence && { io: app.machineDaemonPresence });
        if (reply.raw.destroyed) { reply.hijack(); return; }
        return reply.send(outcome);
    });

    app.post(accountUsageRoutePaths.nativeHistoryDelete, {
        schema: {
            body: UsageNativeHistoryDeleteRequestSchema,
            response: {
                200: z.object({ success: z.literal(true), deletedEventCount: z.number().check(z.int(), z.minimum(0)) }),
                404: z.object({ error: z.literal('Machine not found') }),
                500: z.object({ error: z.literal('Failed to delete native usage history') }),
            },
        },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const result = await deleteNativeUsageHistory(request.userId, request.body);
            if (!result.ok) return reply.code(404).send({ error: 'Machine not found' });
            return reply.send({ success: true, deletedEventCount: result.deletedEventCount });
        } catch (error) {
            log({ module: 'api', level: 'error' }, `Failed to delete native usage history: ${error}`);
            return reply.code(500).send({ error: 'Failed to delete native usage history' });
        }
    });

    app.post(accountUsageRoutePaths.legacyReportsIngest, {
        schema: {
            body: LegacyUsageReportRouteBodySchema,
            response: {
                200: LegacyUsageReportRouteResponseSchema,
                400: z.object({ error: z.literal('Invalid parameters') }),
                404: z.object({ error: z.literal('Session not found') }),
                500: z.object({ error: z.literal('Failed to save usage report') }),
            },
        },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        try {
            const result = await recordLegacyUsageReport({
                accountId: request.userId,
                key: request.body.key,
                sessionId: request.body.sessionId,
                tokens: request.body.tokens,
                cost: request.body.cost,
            });

            if (!result.ok) {
                return reply.code(result.error === 'invalid-params' ? 400 : 404).send({
                    error: result.error === 'invalid-params' ? 'Invalid parameters' : 'Session not found',
                });
            }

            return reply.send({
                success: true,
                reportId: result.report.id,
                createdAt: result.report.createdAt.getTime(),
                updatedAt: result.report.updatedAt.getTime(),
            });
        } catch (error) {
            log({ module: 'api', level: 'error' }, `Failed to save usage report: ${error}`);
            return reply.code(500).send({ error: 'Failed to save usage report' });
        }
    });
}
