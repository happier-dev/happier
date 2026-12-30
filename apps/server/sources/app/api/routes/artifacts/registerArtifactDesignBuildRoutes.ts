import { z } from 'zod/mini';
import { ARTIFACT_VIEW_ONLY_V1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ArtifactDesignBuildListV1Schema, ArtifactDesignBuildNumberResultV1Schema,
    ArtifactDesignBuildStoredV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { deleteArtifactDesignBuild } from '@/app/artifacts/artifactDesignBuildDelete';
import { listArtifactDesignBuilds, readArtifactDesignBuild } from '@/app/artifacts/artifactDesignBuildService';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import type { FastifyRequest } from 'fastify';
import type { Fastify } from '../../types';

const missing = z.object({ error: z.enum(['artifact_not_found', 'artifact_design_build_not_found']) });
const forbidden = z.object({ error: z.enum(['artifact_access_forbidden', ARTIFACT_VIEW_ONLY_V1,
    'team_authentication_required', 'team_authentication_unavailable']) });
const deleted = z.object({ error: z.literal('artifact_design_build_deleted') });
const unavailable = z.object({ error: z.literal('artifact_content_unavailable') });
const refusalResponses = { 403: forbidden, 404: missing, 410: deleted, 503: unavailable };

function buildRequest(request: FastifyRequest<{ Params: { id: string } }>) {
    return { actorAccountId: request.userId, artifactId: request.params.id,
        authentication: readSessionAccessAuthenticationFromRequest(request) };
}

function statusFor(error: string) {
    switch (error) {
        case 'artifact_not_found':
        case 'artifact_design_build_not_found':
            return 404 as const;
        case 'artifact_design_build_deleted':
            return 410 as const;
        case 'artifact_content_unavailable':
            return 503 as const;
        default:
            return 403 as const;
    }
}

export function registerArtifactDesignBuildRoutes(app: Fastify): void {
    const params = z.strictObject({ id: z.string() });
    const addressed = z.strictObject({ id: params.shape.id, number: z.coerce.number().check(z.int(), z.minimum(1)) });
    const preHandler = app.authenticate;
    const config = { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'artifacts') };
    app.get('/v1/artifacts/:id/design-builds', {
        preHandler, config, schema: { params, response: { 200: ArtifactDesignBuildListV1Schema, ...refusalResponses } },
    }, async (request, reply) => {
        const result = await listArtifactDesignBuilds(buildRequest(request));
        return result.ok ? reply.send({ builds: result.builds })
            : reply.code(statusFor(result.error)).send({ error: result.error });
    });

    app.get('/v1/artifacts/:id/design-builds/:number', {
        preHandler, config, schema: { params: addressed, response: { 200: ArtifactDesignBuildStoredV1Schema, ...refusalResponses } },
    }, async (request, reply) => {
        const result = await readArtifactDesignBuild({ ...buildRequest(request), number: request.params.number });
        return result.ok ? reply.send(result.build)
            : reply.code(statusFor(result.error)).send({ error: result.error });
    });

    app.delete('/v1/artifacts/:id/design-builds/:number', {
        preHandler, config, schema: { params: addressed, response: { 200: ArtifactDesignBuildNumberResultV1Schema, ...refusalResponses } },
    }, async (request, reply) => {
        const result = await deleteArtifactDesignBuild({ ...buildRequest(request), number: request.params.number });
        return result.ok ? reply.send({ number: result.number })
            : reply.code(statusFor(result.error)).send({ error: result.error });
    });
}
