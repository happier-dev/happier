import {
    PROJECT_TRUST_INVENTORY_PURPOSE_V1, PROJECT_TRUST_ROUTE_V1, PROJECT_WORKFLOW_TRUST_PURPOSE_V1,
    ProjectTrustRowReadRequestV1Schema, ProjectTrustRowReadResponseV1Schema,
    ProjectTrustListRequestV1Schema, ProjectTrustInventoryResponseV1Schema, ProjectTrustRowMutationRequestV1Schema,
    ProjectTrustMutationResponseV1Schema, ProjectTrustStorageUnavailableV1Schema,
} from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { z } from 'zod/mini';

import type { Fastify } from '@/app/api/types';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { asServerProtocolZod } from '@/app/api/utils/protocolComposableZodAdapter';
import { PRESENT_USER_REQUIRED_ERROR, PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { listProjectTrust, mutateProjectTrust, readProjectTrust } from './projectTrustRowService';

const errors = { 400: z.strictObject({ error: z.literal('invalid-params') }),
    503: asServerProtocolZod(ProjectTrustStorageUnavailableV1Schema), 500: z.strictObject({ error: z.literal('internal') }) };
const rateLimit = () => ({ rateLimit: resolveApiHotEndpointRateLimit(process.env, 'account.settings') });
const unavailable = (reason: 'account-not-found' | 'account-inconsistent' | 'account-mode-mismatch' | 'invalid-stored-content') => ({ error: 'project_trust_storage_unavailable' as const, reason });

/** Authenticated requester Account owns consent, including shared Projects. No grant Action or automatic decision lives here. */
export function registerProjectTrustRoutes(app: Fastify): void {
    app.post(`${PROJECT_TRUST_ROUTE_V1}/read`, { preHandler: app.authenticate, config: rateLimit(),
        schema: { body: asServerProtocolZod(ProjectTrustRowReadRequestV1Schema), response: { ...errors, 200: asServerProtocolZod(ProjectTrustRowReadResponseV1Schema) } },
    }, async (request, reply) => {
        try {
            const result = await readProjectTrust({ accountId: request.userId, ...request.body });
            if (result.status === 'present') return reply.send({ status: result.status, revision: result.revision, content: result.envelope });
            if (result.status === 'absent' || result.status === 'deleted') return reply.send(result);
            return reply.code(503).send(unavailable(result.status));
        } catch { return reply.code(500).send({ error: 'internal' }); }
    });
    app.post(`${PROJECT_TRUST_ROUTE_V1}/list`, { preHandler: app.authenticate, config: rateLimit(),
        schema: { body: asServerProtocolZod(ProjectTrustListRequestV1Schema),
            querystring: z.strictObject({ purpose: z.optional(z.literal(PROJECT_TRUST_INVENTORY_PURPOSE_V1)) }),
            response: { ...errors, 200: asServerProtocolZod(ProjectTrustInventoryResponseV1Schema) } },
    }, async (request, reply) => {
        try {
            const result = await listProjectTrust({ accountId: request.userId, project: request.body.project,
                includeWorkflows: request.query.purpose === PROJECT_TRUST_INVENTORY_PURPOSE_V1 });
            return result.status === 'listed' ? reply.send({ rows: [...result.rows] }) : reply.code(503).send(unavailable(result.status));
        } catch { return reply.code(500).send({ error: 'internal' }); }
    });
    app.post(`${PROJECT_TRUST_ROUTE_V1}/mutate`, { preHandler: [app.authenticate, async (request, reply) => {
        // A grant is a human decision; revocation remains the ordinary Account mutation port.
        // Authentication applies the request's authority ceiling after signed-purpose verification.
        if ('purpose' in request.body && request.body.purpose === PROJECT_WORKFLOW_TRUST_PURPOSE_V1 && request.authAuthority !== 'present_user') {
            return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
        }
        if (request.body.content !== null) return requirePresentUser(request, reply);
    }], config: rateLimit(),
        schema: { body: asServerProtocolZod(ProjectTrustRowMutationRequestV1Schema), response: { ...errors, 403: PresentUserRequiredResponseSchema, 200: asServerProtocolZod(ProjectTrustMutationResponseV1Schema) } },
    }, async (request, reply) => {
        try {
            const result = await mutateProjectTrust({ accountId: request.userId, ...request.body });
            return result.status === 'updated' || result.status === 'conflict' ? reply.send(result) : reply.code(503).send(unavailable(result.status));
        } catch { return reply.code(500).send({ error: 'internal' }); }
    });
}
