import { z } from 'zod/mini';
import type { FastifyReply } from 'fastify';
import { ANALYTICS_BROWSER_SCRIPT_JS, ANALYTICS_INGEST_LIMITS_V1 } from '@happier-dev/plugins-telemetry/analytics';
import {
    DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HOSTED_ANALYTICS_QUERY_PATH_V1 } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { createHostedAnalyticsService } from '@/app/deployments/hostedAnalyticsService';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import type { Fastify } from '../../types';

const eventPath = '/v1/hosted/analytics/events';
const scriptPath = '/v1/hosted/analytics/script.js';
const eventQuery = z.object({ key: z.optional(z.string()) });

function send(reply: FastifyReply, response: {
    status: number; body?: unknown; origin?: string; retryAfter?: number;
}) {
    if (response.origin) reply.header('access-control-allow-origin', response.origin);
    if (response.retryAfter !== undefined) reply.header('retry-after', response.retryAfter);
    return reply.code(response.status).send(response.body);
}

export function registerHostedAnalyticsRoutes(app: Fastify, env: NodeJS.ProcessEnv = process.env) {
    const analytics = createHostedAnalyticsService(env, environmentId => app.publishHostedAnalyticsChange?.(environmentId));
    // The global API CORS policy is permissive. Ingest's CORS is tied to the verified Environment.
    const publicOptions = { config: { cors: false as const }, schema: { querystring: eventQuery } };

    app.get(scriptPath, { config: { cors: false as const } }, async (_request, reply) => {
        reply.header('content-type', 'application/javascript; charset=utf-8');
        reply.header('cache-control', 'public, max-age=3600');
        return reply.code(200).send(ANALYTICS_BROWSER_SCRIPT_JS);
    });

    app.options(eventPath, publicOptions, async (request, reply) => {
        reply.header('vary', 'Origin');
        const result = await analytics.preflightHostedAnalytics({
            key: request.query.key, authorization: request.headers.authorization, origin: request.headers.origin,
        });
        if (result.status === 204) {
            reply.header('access-control-allow-methods', 'POST');
            reply.header('access-control-allow-headers', 'authorization, content-type, idempotency-key');
        }
        return send(reply, result);
    });

    app.post(eventPath, { ...publicOptions, bodyLimit: ANALYTICS_INGEST_LIMITS_V1.bodyBytes }, async (request, reply) => {
        reply.header('vary', 'Origin');
        reply.header('access-control-expose-headers', 'retry-after');
        let body = request.body;
        // The analytics client can submit JSON as text/plain using a browser beacon.
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch { body = undefined; }
        }
        return send(reply, await analytics.ingestHostedAnalyticsEvents({
            key: request.query.key, authorization: request.headers.authorization, origin: request.headers.origin,
            privacyOptOut: request.headers.dnt === '1' || request.headers['sec-gpc'] === '1',
            batchId: typeof request.headers['idempotency-key'] === 'string' ? request.headers['idempotency-key'] : undefined,
            userAgent: request.headers['user-agent'], ip: request.ip, body,
        }));
    });

    app.post(HOSTED_ANALYTICS_QUERY_PATH_V1, {
        // Erasing one person's events isn't a read, so a full token alone doesn't reach it here.
        config: { allowAdmittedRemoteMcpAction: [
            DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1,
        ] },
        preHandler: app.authenticate,
        schema: { body: z.strictObject({ operation: z.string(), input: z.unknown(), admissionOnly: z.optional(z.literal(true)) }) },
    }, async (request, reply) => send(reply, await analytics.queryHostedAnalytics(
        request.userId, readTeamOperationAuthenticationFromRequest(request, env), request.body.operation, request.body.input,
        createRequestAbortSignal(reply), request.body.admissionOnly,
    )));
    return analytics;
}
