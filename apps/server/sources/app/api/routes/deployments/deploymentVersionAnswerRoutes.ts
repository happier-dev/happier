import { DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1 } from '@happier-dev/protocol/auth/apiTokenActionIdsV1';
import { evaluateApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import {
    DEPLOYMENT_VERSION_ONLY_US_EXCHANGE_HTTP_PATH_V1, DEPLOYMENT_VERSION_ONLY_US_FRAGMENT_V1, DEPLOYMENT_VERSION_ONLY_US_OPEN_HTTP_PATH_V1,
    DeploymentVersionBrowserAnswerInputV1Schema, DeploymentVersionOnlyUsExchangeInputV1Schema, DeploymentVersionOnlyUsExchangeResultV1Schema,
    DeploymentVersionOnlyUsOpenInputV1Schema, DeploymentVersionOnlyUsOpenResultV1Schema,
    DeploymentVersionTrustedAnswerInputV1Schema, type DeploymentVersionDecisionAudienceV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { deploymentVersionVisitorDeviceV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { parseAnalyticsUserAgent } from '@happier-dev/plugins-telemetry/analytics';
import { z } from 'zod/mini';
import {
    DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1, DeploymentActionFailureV1Schema, DeploymentVersionAnswerV1Schema,
} from '@happier-dev/protocol';
import type { onRequestHookHandler } from 'fastify';
import { log } from '@/utils/logging/log';
import type { Fastify } from '@/app/api/types';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { answerDeploymentVersions, rememberDeploymentVersionAudienceGroups } from '@/app/deployments/deploymentVersionService';
import { readDeploymentVersionPublications } from '@/app/deployments/deploymentReadService';
import { db } from '@/storage/db';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { loadDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { canDeployDeploymentEnvironment, deploymentFailure } from '@/app/deployments/deploymentAdmission';
import { isVerifiedPresentPersonRequest } from '@/app/api/utils/requirePresentUser';
import {
    exchangeDeploymentVersionTeamLinkInTx, issueDeploymentVersionTeamLinkInTx, verifyDeploymentVersionTeamAccess,
} from '@/app/deployments/deploymentVersionTeamProof';

const environmentParams = z.object({ environmentId: z.string() });
const preventCaching: onRequestHookHandler = async (_request, reply) => {
    reply.header('vary', 'Origin').header('cache-control', 'private, no-store');
};
const publicOptions = { onRequest: preventCaching, config: { cors: false as const }, schema: { params: environmentParams } };

function readVersionRequestBody(body: unknown): unknown {
    if (typeof body !== 'string') return body;
    try { return JSON.parse(body); } catch { return undefined; }
}

export function registerDeploymentVersionAnswerRoutes(app: Fastify) {
    app.post(DEPLOYMENT_VERSION_ONLY_US_OPEN_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        schema: { params: environmentParams, body: DeploymentVersionOnlyUsOpenInputV1Schema,
            response: { 200: DeploymentVersionOnlyUsOpenResultV1Schema,
                403: z.union([DeploymentActionFailureV1Schema, AccountRouteAuthenticationForbiddenResponseSchema]) } },
    }, async (request, reply) => {
        reply.header('cache-control', 'private, no-store');
        const denied = deploymentFailure('deployment_access_denied');
        if (!isVerifiedPresentPersonRequest(request)) return reply.code(403).send(denied);
        const { environmentId } = request.params;
        const url = new URL(request.body.url);
        if (url.username || url.password) return reply.code(403).send(denied);
        const rows = await readDeploymentVersionPublications(db, environmentId, url.origin);
        if (rows.length === 0) {
            return reply.code(403).send(denied);
        }
        const code = await inTx(tx => issueDeploymentVersionTeamLinkInTx(tx, { environmentId, origin: url.origin }, {
            accountId: request.userId,
            authenticationEvidence: request.authTokenAuthenticationEvidence?.slice(),
        }));
        if (!code) return reply.code(403).send(denied);
        const fragment = new URLSearchParams({ [DEPLOYMENT_VERSION_ONLY_US_FRAGMENT_V1]: code });
        if (url.hash) fragment.set('anchor', url.hash.slice(1));
        url.hash = fragment.toString();
        return reply.code(200).send({ url: url.href });
    });

    app.post(DEPLOYMENT_VERSION_ONLY_US_EXCHANGE_HTTP_PATH_V1, {
        ...publicOptions, schema: { ...publicOptions.schema, response: {
            200: DeploymentVersionOnlyUsExchangeResultV1Schema, 400: DeploymentActionFailureV1Schema, 403: DeploymentActionFailureV1Schema,
        } },
    }, async (request, reply) => {
        const origin = request.headers.origin;
        const { environmentId } = request.params;
        const denied = deploymentFailure('deployment_access_denied');
        if (!origin || !(await readDeploymentVersionPublications(db, environmentId, origin)).length) {
            return reply.code(403).send(denied);
        }
        reply.header('access-control-allow-origin', origin);
        const parsed = DeploymentVersionOnlyUsExchangeInputV1Schema.safeParse(readVersionRequestBody(request.body));
        if (!parsed.success) return reply.code(400).send(deploymentFailure('deployment_invalid'));
        const proof = await inTx(tx => exchangeDeploymentVersionTeamLinkInTx(tx, { environmentId, origin }, parsed.data.code));
        return proof ? reply.code(200).send({ proof }) : reply.code(403).send(denied);
    });

    app.options(DEPLOYMENT_VERSION_ANSWER_HTTP_PATH_V1, publicOptions, async (request, reply) => {
        const origin = request.headers.origin;
        if (!origin || !(await readDeploymentVersionPublications(db, request.params.environmentId, origin)).length) {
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
        const body = readVersionRequestBody(request.body);
        const origin = request.headers.origin;
        const { environmentId } = request.params;
        const trusted = DeploymentVersionTrustedAnswerInputV1Schema.safeParse(body);
        let audience: DeploymentVersionDecisionAudienceV1 | undefined;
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
        const browser = trusted.success ? null : DeploymentVersionBrowserAnswerInputV1Schema.safeParse(body);
        const parsed = browser ?? trusted;
        if (!parsed.success) return reply.code(400).send(deploymentFailure('deployment_invalid'));
        const rows = await readDeploymentVersionPublications(db, environmentId, origin);
        if (origin && rows.length === 0) return reply.code(403).send(deploymentFailure('deployment_access_denied'));
        if (origin) reply.header('access-control-allow-origin', origin);
        const proof = browser?.success ? browser.data.teamProof : undefined;
        if (origin && proof && await verifyDeploymentVersionTeamAccess({ environmentId, origin }, proof)) {
            audience = { groups: [], team: true };
        }
        const consent = request.headers.dnt === '1' || request.headers['sec-gpc'] === '1' ? 'refused' : parsed.data.consent;
        if (audience) {
            try {
                await rememberDeploymentVersionAudienceGroups(environmentId, audience.groups);
            } catch {
                log({ module: 'deploymentVersion', errorCode: 'deployment_version_group_learning_failed' });
            }
        }
        const device = parsed.data.facts?.device ?? deploymentVersionVisitorDeviceV1(
            parseAnalyticsUserAgent(request.headers['user-agent'] ?? '').device,
        );
        const facts = { ...(consent === 'allowed' ? parsed.data.facts : {}), device };
        return reply.code(200).send(await answerDeploymentVersions(environmentId,
            rows, { ...parsed.data, consent, facts }, Date.now(), audience, trusted.success ? 'server' : origin ? 'website' : undefined));
    });
}
