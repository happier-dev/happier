import { DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1 } from '@happier-dev/protocol/auth/apiTokenActionIdsV1';
import { evaluateApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { DeploymentVersionTrustedAnswerInputV1Schema, type DeploymentVersionAudienceFactsV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { z } from 'zod/mini';
import {
    DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1, DeploymentActionFailureV1Schema, DeploymentVersionAnswerV1Schema, DeploymentVersionAnswerInputV1Schema,
} from '@happier-dev/protocol';
import type { onRequestHookHandler } from 'fastify';
import { log } from '@/utils/logging/log';
import type { Fastify } from '@/app/api/types';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { answerDeploymentVersions, readDeploymentVersionPublications, rememberDeploymentVersionAudienceGroups } from '@/app/deployments/deploymentVersionService';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { inReadSnapshot } from '@/storage/inTx';
import { loadDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { canDeployDeploymentEnvironment, deploymentFailure } from '@/app/deployments/deploymentAdmission';

const environmentParams = z.object({ environmentId: z.string() });
const preventCaching: onRequestHookHandler = async (_request, reply) => {
    reply.header('vary', 'Origin').header('cache-control', 'private, no-store');
};
const publicOptions = { onRequest: preventCaching, config: { cors: false as const }, schema: { params: environmentParams } };

export function registerDeploymentVersionAnswerRoutes(app: Fastify) {
    app.options(DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1, publicOptions, async (request, reply) => {
        const origin = request.headers.origin;
        if (!origin || !(await readDeploymentVersionPublications(request.params.environmentId, origin)).length) {
            return reply.code(403).send();
        }
        return reply.header('access-control-allow-origin', origin).header('access-control-allow-methods', 'POST')
            .header('access-control-allow-headers', 'content-type').code(204).send();
    });

    app.post(DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1, {
        ...publicOptions, config: { ...publicOptions.config, allowApiToken: true, allowScopedApiToken: true }, schema: { ...publicOptions.schema, response: {
            200: DeploymentVersionAnswerV1Schema, 400: DeploymentActionFailureV1Schema,
            403: z.union([DeploymentActionFailureV1Schema, AccountRouteAuthenticationForbiddenResponseSchema]),
        } },
    }, async (request, reply) => {
        let body = request.body;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch { return reply.code(400).send(deploymentFailure('deployment_invalid')); }
        }
        const origin = request.headers.origin;
        const { environmentId } = request.params;
        const trusted = DeploymentVersionTrustedAnswerInputV1Schema.safeParse(body);
        let audience: DeploymentVersionAudienceFactsV1 | undefined;
        if (trusted.success) {
            const denied = deploymentFailure('deployment_access_denied');
            if (origin) return reply.code(403).send(denied);
            await app.authenticate(request, reply);
            if (reply.sent) return;
            const grant = request.apiTokenPrincipal?.grant;
            if (!grant?.targets?.environments?.length || !evaluateApiTokenGrantV1({
                grant, actionId: DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1, environmentId,
            }).ok) return reply.code(403).send(denied);
            const authentication = readTeamOperationAuthenticationFromRequest(request);
            const allowed = await inReadSnapshot(async tx => {
                const serverId = await readCurrentServerIdentityId(process.env, tx);
                if (!serverId) return false;
                const loaded = await loadDeploymentEnvironmentInTx(tx, request.userId, serverId, environmentId, authentication);
                return loaded.ok && canDeployDeploymentEnvironment(loaded.admission, loaded.row);
            });
            if (!allowed) return reply.code(403).send(denied);
            audience = trusted.data.audience;
        }
        const parsed = trusted.success ? trusted : DeploymentVersionAnswerInputV1Schema.safeParse(body);
        if (!parsed.success) return reply.code(400).send(deploymentFailure('deployment_invalid'));
        const rows = await readDeploymentVersionPublications(environmentId, origin);
        if (origin && rows.length === 0) return reply.code(403).send(deploymentFailure('deployment_access_denied'));
        if (origin) reply.header('access-control-allow-origin', origin);
        const consent = request.headers.dnt === '1' || request.headers['sec-gpc'] === '1' ? 'refused' : parsed.data.consent;
        if (audience) {
            try {
                await rememberDeploymentVersionAudienceGroups(environmentId, audience.groups);
            } catch {
                log({ module: 'deploymentVersion', errorCode: 'deployment_version_group_learning_failed' });
            }
        }
        return reply.code(200).send(await answerDeploymentVersions(environmentId,
            rows, { ...parsed.data, consent }, Date.now(), audience));
    });
}
