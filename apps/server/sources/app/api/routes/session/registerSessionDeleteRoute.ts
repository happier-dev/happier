import { z } from "zod/mini";
import {
    SESSION_RETENTION_COPY_DELETE_PATH_V1,
    SessionRetentionCopyDeleteInputV1Schema,
    SessionRetentionCopyDeleteResultV1Schema,
} from "@happier-dev/protocol/retention/sessionLeavingV1";
import { PresentUserRequiredResponseSchema, requireNonMachinePresentUserSignIn } from "@/app/api/utils/requirePresentUser";
import { activityCache } from "@/app/presence/sessionCache";
import { removeSessionCloudCopyInTx } from "@/app/session/delete/removeSessionCloudCopyInTx";
import { sessionDelete } from "@/app/session/sessionDelete";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { type Fastify } from "../../types";

const SESSION_DELETE_REFUSALS = {
    404: z.object({
        error: z.literal(
            'Session not found or not owned by user',
        ),
    }),
    409: z.object({
        error: z.enum(['Session is active', 'Session delete condition was lost']),
    }),
} as const;

export function registerSessionDeleteRoute(app: Fastify) {
    // A person deletes what the Home stores of their own conversation; the Agent's original on the computer
    // stays the conversation. Only their App asks the computer for that original first, so every other sign-in is
    // refused. A running Session or one with a waiting message keeps its copy.
    app.delete(SESSION_RETENTION_COPY_DELETE_PATH_V1, {
        schema: {
            params: SessionRetentionCopyDeleteInputV1Schema,
            response: { 200: SessionRetentionCopyDeleteResultV1Schema, 403: PresentUserRequiredResponseSchema, ...SESSION_DELETE_REFUSALS },
        },
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn]
    }, async (request, reply) => {
        const accountId = request.userId;
        const { sessionId } = request.params;
        const session = await db.session.findFirst({ where: { id: sessionId, accountId }, select: { active: true } });
        if (!session) return reply.code(404).send({ error: 'Session not found or not owned by user' });
        if (session.active || activityCache.isSessionObservedActive(sessionId)) {
            return reply.code(409).send({ error: 'Session is active' });
        }
        const removed = await inTx(tx => removeSessionCloudCopyInTx(tx, {
            sessionId,
            eligible: {
                accountId, active: false, pendingCount: 0,
                currentStorageState: 'hosted',
            },
            now: new Date(),
        }), { isolationLevel: 'ReadCommitted', transactionClass: 'session-cloud-copy-retention' });
        if (!removed) return reply.code(409).send({ error: 'Session delete condition was lost' });
        return reply.send({ success: true });
    });

    app.delete('/v1/sessions/:sessionId', {
        config: { apiTokenSessionAction: 'session.delete',
            restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId', allowSessionRuntime: false } },
        schema: {
            params: z.object({
                sessionId: z.string()
            }),
            response: {
                200: z.object({ success: z.literal(true) }),
                ...SESSION_DELETE_REFUSALS,
            },
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const result = await sessionDelete(
            { uid: userId },
            sessionId,
        );

        if (!result.ok) {
            if (result.error === 'active') {
                return reply.code(409).send({ error: 'Session is active' });
            }
            // A lost delete condition means the session still exists and nothing was
            // removed. Answering 404 there told the client the session was gone and
            // invited it to retire local copies of live data.
            if (result.error === 'conflict') {
                return reply.code(409).send({ error: 'Session delete condition was lost' });
            }
            return reply.code(404).send({ error: 'Session not found or not owned by user' });
        }

        return reply.send({ success: true });
    });
}
