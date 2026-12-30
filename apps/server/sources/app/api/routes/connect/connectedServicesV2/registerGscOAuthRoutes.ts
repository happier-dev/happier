import { z } from 'zod';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { gscServiceRef } from '@happier-dev/plugins-seo/identity';
import type { Fastify } from '../../../types';
import { exchangeGscOAuthGrant, readGscOAuthWebClient } from '@/app/growth/gscOAuth';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { hasPrivateDeploymentBrokerSubmission } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';

const grant = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('authorizationCode'), code: z.string().min(1),
        verifier: z.string().min(1), redirectUri: z.url() }),
    z.strictObject({ kind: z.literal('refreshToken'), refreshToken: z.string().min(1) }),
]);

/** The Connected Account owner supplies its authenticated Home token and retained client ID. */
export function registerGscOAuthRoutes(app: Fastify): void {
    app.post('/v1/connect/qualified/oauth/token', {
        // Refuse the exchange before Fastify reads an OAuth grant from the body.
        onRequest: async (_request, reply) => {
            if (isHappierCloudCredentialDeployment() || hasPrivateDeploymentBrokerSubmission()) {
                return reply.header('Cache-Control', 'no-store').code(503).send({ error: 'broker_operation_unavailable' });
            }
        },
        preHandler: app.authenticate,
        schema: {
            body: z.strictObject({ service: z.strictObject({ pluginId: z.string(), localId: z.string() }),
                modeId: z.string(), clientId: z.string().min(1), grant }),
            response: {
                200: z.object({ accessToken: z.string(), refreshToken: z.string(), expiresAtMs: z.number() }),
                403: z.object({ error: z.string() }),
                503: z.object({ error: z.string() }),
            },
        },
    }, async (request, reply) => {
        if (request.body.service.pluginId !== gscServiceRef.pluginId || request.body.service.localId !== gscServiceRef.localId
            || request.body.modeId !== 'oauth') return reply.code(403).send({ error: 'gsc_oauth_unavailable' });
        const client = readGscOAuthWebClient(await readRequestHomeEnv(request));
        if (!client) return reply.code(503).send({ error: 'gsc_oauth_unavailable' });
        if (client.clientId !== request.body.clientId) return reply.code(403).send({ error: 'reconnect_required' });
        try {
            return await exchangeGscOAuthGrant({ client, grant: request.body.grant, fetcher: globalThis.fetch,
                signal: createRequestAbortSignal(reply) });
        } catch (error) {
            return reply.code(503).send({ error: isPluginError(error) ? error.code : 'gsc_unavailable' });
        }
    });
}
