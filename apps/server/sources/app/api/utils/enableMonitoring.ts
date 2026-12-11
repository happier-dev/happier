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

class CachedHttpMetricHandles {
    readonly baseCounter: FastCounterHandle;
    readonly baseHistogram: FastHistogramHandle;
    readonly hotCounter: FastCounterHandle | null;
    readonly hotHistogram: FastHistogramHandle | null;

    constructor(
        baseCounter: FastCounterHandle,
        baseHistogram: FastHistogramHandle,
        hotCounter: FastCounterHandle | null,
        hotHistogram: FastHistogramHandle | null,
    ) {
        this.baseCounter = baseCounter;
        this.baseHistogram = baseHistogram;
        this.hotCounter = hotCounter;
        this.hotHistogram = hotHistogram;
    }
}

// Bounded by finite registered Fastify route templates × HTTP methods × status codes
// (unmatched paths share one 'unmatched' route label).
// Pre-binding prom-client child handles avoids per-request Histogram.observe closure
// allocations while remaining safe across register.resetMetrics() (prom-client bound
// closures resolve this.hashMap dynamically on every observation).
type RouteStatusHandlesSlot = {
    status200?: CachedHttpMetricHandles;
    status204?: CachedHttpMetricHandles;
    status304?: CachedHttpMetricHandles;
    other?: Map<number, CachedHttpMetricHandles>;
};

const MAX_CACHED_HTTP_METRIC_LABELS = 4096;
let httpMetricLabelsCacheCount = 0;
const getRouteMetricSlots = new Map<string, RouteStatusHandlesSlot>();
const postRouteMetricSlots = new Map<string, RouteStatusHandlesSlot>();
const otherMethodRouteMetricSlots = new Map<string, Map<string, RouteStatusHandlesSlot>>();
const routeHotFamilyCache = new Map<string, string | null>();

function getRouteMetricSlotMap(method: string): Map<string, RouteStatusHandlesSlot> {
    if (method === "GET") return getRouteMetricSlots;
    if (method === "POST") return postRouteMetricSlots;
    let byRoute = otherMethodRouteMetricSlots.get(method);
    if (byRoute === undefined) {
        byRoute = new Map<string, RouteStatusHandlesSlot>();
        otherMethodRouteMetricSlots.set(method, byRoute);
    }
    return byRoute;
}

function getCachedHttpMetricHandles(method: string, route: string, statusCode: number): CachedHttpMetricHandles {
    const byRoute = method === "GET"
        ? getRouteMetricSlots
        : method === "POST"
            ? postRouteMetricSlots
            : getRouteMetricSlotMap(method);
    let slot = byRoute.get(route);
    if (slot !== undefined) {
        if (statusCode === 200) {
            if (slot.status200 !== undefined) return slot.status200;
        } else if (statusCode === 204) {
            if (slot.status204 !== undefined) return slot.status204;
        } else if (statusCode === 304) {
            if (slot.status304 !== undefined) return slot.status304;
        } else {
            const existing = slot.other?.get(statusCode);
            if (existing !== undefined) return existing;
        }
    }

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
    const entry = new CachedHttpMetricHandles(baseCounter, baseHistogram, hotCounter, hotHistogram);
    if (httpMetricLabelsCacheCount < MAX_CACHED_HTTP_METRIC_LABELS) {
        if (slot === undefined) {
            slot = {};
            byRoute.set(route, slot);
        }
        if (statusCode === 200) slot.status200 = entry;
        else if (statusCode === 204) slot.status204 = entry;
        else if (statusCode === 304) slot.status304 = entry;
        else (slot.other ??= new Map<number, CachedHttpMetricHandles>()).set(statusCode, entry);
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
