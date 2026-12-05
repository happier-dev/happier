import { z } from 'zod/mini';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT, SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import {
    SESSION_LEGACY_STATE_PATH_V1, SessionLegacyStateBackfillV1Schema, SessionLegacyStatePageV1Schema,
} from '@happier-dev/protocol/sessions/metadata/sessionLegacyStateV1';

import { backfillOwnedSessionLegacyState, listOwnedSessionLegacyStateIds } from '@/app/session/metadata/sessionLegacyState';
import type { Fastify } from '../../types';

export function registerSessionLegacyStateRoutes(app: Fastify): void {
    const id = z.string().check(z.minLength(1));
    app.get(SESSION_LEGACY_STATE_PATH_V1, {
        preHandler: app.authenticate,
        schema: {
            querystring: z.strictObject({
                cursor: z.optional(id),
                limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(SESSION_LIST_PAGE_MAX_LIMIT)), SESSION_LIST_PAGE_DEFAULT_LIMIT),
            }),
            response: { 200: SessionLegacyStatePageV1Schema },
        },
    }, async request => listOwnedSessionLegacyStateIds({ accountId: request.userId, ...request.query }));
    app.post(`${SESSION_LEGACY_STATE_PATH_V1}/:sessionId`, {
        preHandler: app.authenticate,
        schema: { params: z.strictObject({ sessionId: id }), body: SessionLegacyStateBackfillV1Schema },
    }, async (request, reply) => {
        const result = await backfillOwnedSessionLegacyState({
            accountId: request.userId, sessionId: request.params.sessionId, observation: request.body,
        });
        if (result === 'missing') return reply.code(404).send({ error: 'Session not found' });
        if (result === 'stale') return reply.code(409).send({ error: 'Session metadata changed' });
        return reply.code(204).send();
    });
}
