import type { FastifyReply, FastifyRequest } from "fastify";
import type { Fastify } from "../types";
import {
    classifyHotEndpointFamily,
    httpHotEndpointRequestDurationHistogram,
    httpHotEndpointRequestsCounter,
    httpRequestDurationHistogram,
    httpRequestsCounter,
    finishRuntimeHttpRequest,
    trackRuntimeHttpRequest,
} from "@/app/monitoring/metrics/index";
import {
    bindFastCounterLabels,
    bindFastHistogramLabels,
    type FastCounterHandle,
    type FastHistogramHandle,
} from "@/app/monitoring/metrics/registry";
import {
    createHealthyMonitoringResponse,
    createShuttingDownMonitoringResponse,
    type DatabaseReadinessProbe,
    type MonitoringReadinessEnv,
    sendDatabaseReadinessResponse,
} from "@/app/monitoring/readiness";
import { isShutdown } from "@/utils/process/shutdown";
import { isWebLatencyTraceEnabled, recordWebLatencyPhase, withWebLatencyTrace } from '@/utils/webLatencyTrace';

import { log } from "@/utils/logging/log";
import {
    formatSqlTelemetryHeader,
    formatSqlTelemetryN1Header,
    isSqlTelemetryEnabled,
    readSqlTelemetrySummary,
    withSqlTelemetryScope,
} from "@/utils/sqlTelemetry";

type EnableMonitoringOptions = Readonly<{
    env?: MonitoringReadinessEnv;
    databaseReadinessProbe?: DatabaseReadinessProbe;
}>;

const COMMON_HTTP_STATUS_STRINGS: Readonly<Record<number, string>> = Object.freeze({
    200: '200',
    201: '201',
    204: '204',
    304: '304',
    400: '400',
    401: '401',
    403: '403',
    404: '404',
    409: '409',
    410: '410',
    429: '429',
    500: '500',
    503: '503',
});

type CachedHttpMetricHandles = Readonly<{
    baseCounter: FastCounterHandle;
    baseHistogram: FastHistogramHandle;
    hotCounter: FastCounterHandle | null;
    hotHistogram: FastHistogramHandle | null;
}>;

// Bounded by finite registered Fastify route templates × HTTP methods × status codes
// (unmatched paths share one 'unmatched' route label).
// Pre-binding prom-client child handles avoids per-request Histogram.observe closure
// allocations while remaining safe across register.resetMetrics() (prom-client bound
// closures resolve this.hashMap dynamically on every observation).
const MAX_CACHED_HTTP_METRIC_LABELS = 4096;
let httpMetricLabelsCacheCount = 0;
const httpMetricLabelsByRoute = new Map<string, Map<string, Map<number, CachedHttpMetricHandles>>>();
const routeHotFamilyCache = new Map<string, string | null>();

function getCachedHttpMetricHandles(method: string, route: string, statusCode: number): CachedHttpMetricHandles {
    let byMethod = httpMetricLabelsByRoute.get(route);
    let byStatus = byMethod?.get(method);
    const existing = byStatus?.get(statusCode);
    if (existing !== undefined) return existing;

    const status = COMMON_HTTP_STATUS_STRINGS[statusCode] ?? String(statusCode);
    let family = routeHotFamilyCache.get(route);
    if (family === undefined) {
        family = classifyHotEndpointFamily(route) ?? null;
        if (routeHotFamilyCache.size < 1024) {
            routeHotFamilyCache.set(route, family);
        }
    }
    const baseLabels = { method, route, status };
    const baseCounter = bindFastCounterLabels(httpRequestsCounter, baseLabels);
    const baseHistogram = bindFastHistogramLabels(httpRequestDurationHistogram, baseLabels);
    const hotLabels = family ? { family, method, route, status } : null;
    const hotCounter = hotLabels ? bindFastCounterLabels(httpHotEndpointRequestsCounter, hotLabels) : null;
    const hotHistogram = hotLabels ? bindFastHistogramLabels(httpHotEndpointRequestDurationHistogram, hotLabels) : null;
    const entry: CachedHttpMetricHandles = {
        baseCounter,
        baseHistogram,
        hotCounter,
        hotHistogram,
    };
    if (httpMetricLabelsCacheCount < MAX_CACHED_HTTP_METRIC_LABELS) {
        if (byMethod === undefined) {
            byMethod = new Map<string, Map<number, CachedHttpMetricHandles>>();
            httpMetricLabelsByRoute.set(route, byMethod);
        }
        if (byStatus === undefined) {
            byStatus = new Map<number, CachedHttpMetricHandles>();
            byMethod.set(method, byStatus);
        }
        byStatus.set(statusCode, entry);
        httpMetricLabelsCacheCount += 1;
    }
    return entry;
}

export function enableMonitoring(app: Fastify, options: EnableMonitoringOptions = {}) {
    const sqlTelemetryEnabled = isSqlTelemetryEnabled();
    const startRequestTrace = sqlTelemetryEnabled
        ? (requestId: string, done: () => void) => withWebLatencyTrace(requestId, () => withSqlTelemetryScope(done))
        : withWebLatencyTrace;

    // Add metrics hooks
    app.addHook('onRequest', (request, reply, done) => {
        request.startTime = Date.now();
        trackRuntimeHttpRequest(reply.raw, request.routeOptions?.url || 'unmatched', request.startTime);
        // Continue Fastify inside the diagnostic scope so authentication and DB
        // reads share it too. Caller headers and query values never supply ids.
        startRequestTrace(request.id, done);
    });

    if (sqlTelemetryEnabled) {
        app.addHook('onSend', async (request, reply, payload) => {
            const summary = readSqlTelemetrySummary();
            if (summary) {
                reply.header('x-happier-sql-stats', formatSqlTelemetryHeader(summary));
                if (summary.n1.length) reply.header('x-happier-sql-n1', formatSqlTelemetryN1Header(summary));
                try { log({ level: 'trace', module: 'sql-telemetry', requestId: request.id, ...summary }, '[sql-telemetry]'); } catch { /* Preserve the HTTP response if logging fails. */ }
            }
            return payload;
        });
    }

    app.addHook('onResponse', (request, reply, done) => {
        const startedAt = request.startTime;
        const duration = startedAt ? (Date.now() - startedAt) / 1000 : 0;
        const method = request.method;
        // Labels retain their values for the process lifetime. Unmatched paths
        // share one label rather than retaining caller-controlled URL identities.
        const route = finishRuntimeHttpRequest(reply.raw) ?? (request.routeOptions?.url || 'unmatched');
        if (isWebLatencyTraceEnabled()) {
            recordWebLatencyPhase(`http.${method}.${route}`, duration * 1000);
        }

        const handles = getCachedHttpMetricHandles(method, route, reply.statusCode);
        handles.baseCounter.inc();
        handles.baseHistogram.observe(duration);
        if (handles.hotCounter !== null) {
            handles.hotCounter.inc();
            handles.hotHistogram!.observe(duration);
        }
        done();
    });

    const livenessHandler = async (_request: FastifyRequest, reply: FastifyReply) => {
        if (isShutdown()) {
            reply.code(503).send(createShuttingDownMonitoringResponse());
            return reply;
        }
        reply.send(createHealthyMonitoringResponse());
        return reply;
    };

    const readinessHandler = async (_request: FastifyRequest, reply: FastifyReply) => {
        await sendDatabaseReadinessResponse(reply, options);
        return reply;
    };

    app.get('/health', livenessHandler);
    app.get('/ready', readinessHandler);
}
