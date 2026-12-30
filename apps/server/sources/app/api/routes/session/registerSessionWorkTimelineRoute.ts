import { z } from 'zod/mini';
import { SessionWorkTimelinePageV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT, SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';

import type { Fastify } from '../../types';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { readSessionWorkTimeline } from './readSessionWorkTimeline';

export function registerSessionWorkTimelineRoute(app: Fastify) {
    app.get('/v2/sessions/:sessionId/work-timeline', {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.detail') },
        schema: {
            params: z.strictObject({ sessionId: z.string().check(z.minLength(1)) }),
            querystring: z.strictObject({
                after: z.optional(z.string().check(z.minLength(1))),
                limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(SESSION_LIST_PAGE_MAX_LIMIT)), SESSION_LIST_PAGE_DEFAULT_LIMIT),
            }),
            response: {
                200: SessionWorkTimelinePageV1Schema,
                403: z.strictObject({ error: z.literal('team_authentication_required') }),
                404: z.strictObject({ error: z.literal('Session not found') }),
                503: z.strictObject({ error: z.literal('team_authentication_unavailable') }),
            },
        },
    }, async (request, reply) => {
        const result = await readSessionWorkTimeline({
            accountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request),
            leadId: request.params.sessionId, limit: request.query.limit, after: request.query.after,
        });
        return reply.code(result.status).send(result.body);
    });
}
