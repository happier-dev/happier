import { z } from 'zod/mini';
import { SessionManagerSetRequestV1Schema, SessionManagerSetResultV1Schema, SessionManagerOptionsRequestV1Schema, SessionManagerOptionsV1Schema } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { setSessionManager, getSessionManagerOptions } from '@/app/session/follow/sessionManagerService';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { SESSION_MANAGER_NOTICE_HTTP_PATH_V1, SessionManagerNoticeAcknowledgementV1Schema,
    SessionManagerPendingNoticesPageV1Schema } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT, SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { acknowledgeManagerNotice, listPendingManagerNotices } from '@/app/session/follow/sessionManagerNotice';
import type { Fastify } from '../../types';

const paramsSchema = z.strictObject({ sessionId: z.string().check(z.minLength(1)) });

/** The resource and every Action delegate authority/CAS/cycles to one transactional owner. */
export function registerSessionManagerRoutes(app: Fastify): void {
    app.get(SESSION_MANAGER_NOTICE_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        schema: { querystring: z.object({
            sessionId: z.optional(paramsSchema.shape.sessionId),
            cursor: z.optional(paramsSchema.shape.sessionId),
            limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(SESSION_LIST_PAGE_MAX_LIMIT)), SESSION_LIST_PAGE_DEFAULT_LIMIT),
        }), response: { 200: SessionManagerPendingNoticesPageV1Schema } },
    }, async request => listPendingManagerNotices({ accountId: request.userId, ...request.query }));
    app.post('/v1/sessions/:sessionId/manager-notices/ack', {
        preHandler: app.authenticate,
        schema: { params: paramsSchema, body: SessionManagerNoticeAcknowledgementV1Schema },
    }, async (request, reply) => {
        const result = await acknowledgeManagerNotice({ accountId: request.userId, sessionId: request.params.sessionId, revision: request.body.revision });
        if (result === 'missing') return reply.code(404).send({ error: 'Session notice not found' });
        if (result === 'stale') return reply.code(409).send({ error: 'Session notice revision changed' });
        return reply.code(204).send();
    });
    app.post('/v1/sessions/:sessionId/manager/options', {
        preHandler: app.authenticate,
        schema: { params: paramsSchema, body: SessionManagerOptionsRequestV1Schema,
            response: { 200: SessionManagerOptionsV1Schema } },
    }, async (request) => getSessionManagerOptions({
        accountId: request.userId, sessionId: request.params.sessionId,
        ...request.body, authentication: readSessionAccessAuthenticationFromRequest(request),
    }));
    app.post('/v1/sessions/:sessionId/manager', {
        preHandler: app.authenticate,
        config: { apiTokenSessionAction: 'session.manager.set', restrictedCredentialBinding: {
            scope: 'session', session: 'params.sessionId', allowSessionRuntime: false,
            additionalSessions: [{ field: 'body.managerSessionId', nullable: true },
                { field: 'body.expectedManagerSessionId', nullable: true }],
        } },
        schema: {
            params: paramsSchema,
            body: SessionManagerSetRequestV1Schema,
            response: { 200: SessionManagerSetResultV1Schema, 400: SessionManagerSetResultV1Schema,
                403: z.union([SessionManagerSetResultV1Schema, AccountRouteAuthenticationForbiddenResponseSchema]),
                409: SessionManagerSetResultV1Schema },
        },
    }, async (request, reply) => {
        const result = await setSessionManager({
            accountId: request.userId, sessionId: request.params.sessionId,
            ...request.body, authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        const status = result.ok ? 200 : result.error === 'manager_cas_conflict' ? 409 : result.error === 'manager_cycle' ? 400 : 403;
        return reply.code(status).send(result);
    });
}
