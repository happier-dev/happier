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

    app.addHook('onResponse', async (request, reply) => {
        const duration = (Date.now() - (request.startTime || Date.now())) / 1000;
        const method = request.method;
        // Labels retain their values for the process lifetime. Unmatched paths
        // share one label rather than retaining caller-controlled URL identities.
        const route = finishRuntimeHttpRequest(reply.raw) ?? (request.routeOptions?.url || 'unmatched');
        const status = reply.statusCode.toString();
        if (isWebLatencyTraceEnabled()) {
            recordWebLatencyPhase(`http.${method}.${route}`, duration * 1000);
        }

        // Increment request counter
        httpRequestsCounter.inc({ method, route, status });

        // Record request duration
        httpRequestDurationHistogram.observe({ method, route, status }, duration);

        const family = classifyHotEndpointFamily(route);
        if (family) {
            httpHotEndpointRequestsCounter.inc({ family, method, route, status });
            httpHotEndpointRequestDurationHistogram.observe({ family, method, route, status }, duration);
        }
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
