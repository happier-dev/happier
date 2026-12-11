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
    createFusedCounterHistogramRecorder,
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
import { isWebLatencyTraceEnabled, readWebLatencyRequestId, recordWebLatencyPhase, withWebLatencyTrace } from '@/utils/webLatencyTrace';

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
    readonly record: (duration: number) => void;

    constructor(
        baseCounter: FastCounterHandle,
        baseHistogram: FastHistogramHandle,
        hotCounter: FastCounterHandle | null,
        hotHistogram: FastHistogramHandle | null,
    ) {
        this.record = createFusedCounterHistogramRecorder(
            baseCounter,
            baseHistogram,
            hotCounter,
            hotHistogram,
        );
    }
}

class RouteMethodMetricSlots {
    readonly route: string;
    getSlot: RouteStatusHandlesSlot | undefined = undefined;
    postSlot: RouteStatusHandlesSlot | undefined = undefined;

    constructor(route: string) {
        this.route = route;
    }
}

const httpRouteMetricSlotsSymbol = Symbol("http-route-metric-slots");
type RouteOptionsWithMetricSlots = {
    url?: string;
    [httpRouteMetricSlotsSymbol]?: RouteMethodMetricSlots;
};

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

function getSlotHandleForStatus(slot: RouteStatusHandlesSlot, statusCode: number): CachedHttpMetricHandles | undefined {
    if (statusCode === 200) return slot.status200;
    if (statusCode === 204) return slot.status204;
    if (statusCode === 304) return slot.status304;
    return slot.other?.get(statusCode);
}

function getCachedHttpMetricHandles(
    method: string,
    route: string,
    statusCode: number,
    routeOptions?: RouteOptionsWithMetricSlots,
): CachedHttpMetricHandles {
    const isGet = method === "GET";
    const isPost = !isGet && method === "POST";
    let routeMethodSlots = routeOptions !== undefined ? routeOptions[httpRouteMetricSlotsSymbol] : undefined;
    if (routeMethodSlots !== undefined && routeMethodSlots.route === route) {
        const directSlot = isGet ? routeMethodSlots.getSlot : isPost ? routeMethodSlots.postSlot : undefined;
        if (directSlot !== undefined) {
            const hit = getSlotHandleForStatus(directSlot, statusCode);
            if (hit !== undefined) return hit;
        }
    }

    const byRoute = isGet
        ? getRouteMetricSlots
        : isPost
            ? postRouteMetricSlots
            : getRouteMetricSlotMap(method);
    let slot = byRoute.get(route);
    if (slot !== undefined) {
        if (routeOptions !== undefined && (isGet || isPost)) {
            if (routeMethodSlots === undefined || routeMethodSlots.route !== route) {
                routeMethodSlots = new RouteMethodMetricSlots(route);
                if (!Object.isFrozen(routeOptions)) {
                    routeOptions[httpRouteMetricSlotsSymbol] = routeMethodSlots;
                }
            }
            if (isGet) routeMethodSlots.getSlot = slot;
            else routeMethodSlots.postSlot = slot;
        }
        const hit = getSlotHandleForStatus(slot, statusCode);
        if (hit !== undefined) return hit;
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
        if (routeOptions !== undefined && (isGet || isPost)) {
            if (routeMethodSlots === undefined || routeMethodSlots.route !== route) {
                routeMethodSlots = new RouteMethodMetricSlots(route);
                if (!Object.isFrozen(routeOptions)) {
                    routeOptions[httpRouteMetricSlotsSymbol] = routeMethodSlots;
                }
            }
            if (isGet) routeMethodSlots.getSlot = slot;
            else routeMethodSlots.postSlot = slot;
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
    const webLatencyTraceEnabled = isWebLatencyTraceEnabled();
    const startRequestTrace = sqlTelemetryEnabled
        ? (requestId: string, done: () => void) => withWebLatencyTrace(requestId, () => withSqlTelemetryScope(done))
        : withWebLatencyTrace;

    // Add metrics hooks
    app.addHook('onRequest', function monitoringOnRequest(request, reply, done) {
        const startedAt = Date.now();
        request.startTime = startedAt;
        trackRuntimeHttpRequest(reply.raw, request.routeOptions?.url || 'unmatched', startedAt);
        // Continue Fastify inside the diagnostic scope so authentication and DB
        // reads share it too. Caller headers and query values never supply ids.
        startRequestTrace(request.id, webLatencyTraceEnabled ? () => {
            const requestId = readWebLatencyRequestId();
            if (requestId) reply.header('x-request-id', requestId);
            done();
        } : done);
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

    app.addHook('onResponse', function monitoringOnResponse(request, reply, done) {
        const startedAt = request.startTime;
        const duration = startedAt ? (Date.now() - startedAt) / 1000 : 0;
        const method = request.method;
        const routeOptions = request.routeOptions as RouteOptionsWithMetricSlots | undefined;
        // Labels retain their values for the process lifetime. Unmatched paths
        // share one label rather than retaining caller-controlled URL identities.
        const route = finishRuntimeHttpRequest(reply.raw) ?? (routeOptions?.url || 'unmatched');
        if (webLatencyTraceEnabled) {
            recordWebLatencyPhase(`http.${method}.${route}`, duration * 1000);
        }

        const statusCode = reply.statusCode;
        const routeSlots = routeOptions !== undefined ? routeOptions[httpRouteMetricSlotsSymbol] : undefined;
        let handles: CachedHttpMetricHandles | undefined;
        if (routeSlots !== undefined && routeSlots.route === route) {
            const slot = method === "GET"
                ? routeSlots.getSlot
                : method === "POST"
                    ? routeSlots.postSlot
                    : undefined;
            if (slot !== undefined) {
                handles = statusCode === 200
                    ? slot.status200
                    : statusCode === 304
                        ? slot.status304
                        : statusCode === 204
                            ? slot.status204
                            : slot.other?.get(statusCode);
            }
        }
        if (handles === undefined) {
            handles = getCachedHttpMetricHandles(method, route, statusCode, routeOptions);
        }
        handles.record(duration);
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
