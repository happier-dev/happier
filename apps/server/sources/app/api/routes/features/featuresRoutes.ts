import { z } from 'zod';
import { ServerRetentionPolicyV2Schema } from '@happier-dev/protocol';
import { type Fastify } from '../../types';

import { featuresSchema } from '@/app/features/types';
import { resolveFeaturesFromEnv } from '@/app/features/registry';
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { readCachedServerIdentityIdForHotPath } from "@/app/serverIdentity/serverIdentity";
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { retentionPolicyToPublicPolicy } from '@/app/retention/config/retentionPolicyToPublicPolicy';

// Existing readers validate the session mode as a closed union.
const retentionModesQuery = { retentionModes: z.string().optional() };

function projectRetentionPolicyForLegacyReader<T extends { mode: 'remove_cloud_copy' | 'delete_inactive' }>(policy: T) {
    return { ...policy, mode: 'delete_inactive' as const };
}

export function featuresRoutes(app: Fastify) {
    app.get(
        '/v2/retention-policy',
        {
            schema: {
                querystring: z.object(retentionModesQuery).optional(),
                response: {
                    200: ServerRetentionPolicyV2Schema,
                },
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, 'features'),
            },
        },
        async (request, reply) => {
            const policy = retentionPolicyToPublicPolicy(readRetentionPolicyFromEnv(process.env));
            if (request.query?.retentionModes === '1') return reply.send(policy);
            return reply.send({
                ...policy,
                domains: policy.domains.map(domain => domain.policy.mode === 'remove_cloud_copy'
                    ? { ...domain, policy: projectRetentionPolicyForLegacyReader(domain.policy) }
                    : domain),
            });
        },
    );

    app.get(
        '/v1/features',
        {
            schema: {
                querystring: z.object({ ...retentionModesQuery, retentionNotice: z.string().optional() }).optional(),
                response: {
                    200: featuresSchema,
                },
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "features"),
            },
        },
        async (request, reply) => {
            const payload = resolveFeaturesFromEnv(process.env);
            const server = payload.capabilities.server;
            let retention = server.retention;
            // Released readers validate this nested object strictly. The existing request can
            // opt into the additive notice fields without a second read.
            if (retention && request.query?.retentionNotice !== '1') {
                const { startsAt: _startsAt, noticeDays: _noticeDays, ...legacy } = retention;
                retention = legacy;
            }
            if (retention?.sessions.mode === 'remove_cloud_copy' && request.query?.retentionModes !== '1') {
                retention = { ...retention, sessions: projectRetentionPolicyForLegacyReader(retention.sessions) };
            }
            const serverIdentityId = readCachedServerIdentityIdForHotPath(process.env);
            return reply.send({
                ...payload,
                capabilities: {
                    ...payload.capabilities,
                    server: { ...server, retention },
                    serverIdentity: { serverIdentityId },
                },
            });
        }
    );
}
