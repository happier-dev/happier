import type { FastifyReply } from 'fastify';
import { z } from 'zod/mini';
import { evaluateApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { SavedDatabaseQueryRefV1Schema } from '@happier-dev/plugin-sdk/database';
import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HostedDataViewPublishRequestV1Schema,
    HostedDataViewPublishSuccessV1Schema, HostedDataViewPublishFailureV1Schema,
    HOSTED_DATA_VIEW_PREPARE_DELIVERY_PATH_V1, HostedDataViewPrepareDeliveryInputV1Schema,
    HostedDataViewPrepareDeliverySuccessV1Schema, HostedDataViewPrepareDeliveryFailureV1Schema,
    HOSTED_DATA_VIEW_RESULT_PATH_V1, HostedDataViewReadResultInputV1Schema, HostedDataViewReadResultSuccessV1Schema,
    HostedDataViewReadResultFailureV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import type { Fastify } from '../../types';
import { NotFoundSchema } from '@/app/api/schemas/notFoundSchema';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { PresentUserRequiredResponseSchema, requireNonMachinePresentUserSignIn } from '@/app/api/utils/requirePresentUser';
import { HostedAnalyticsViewSourceSchema } from '@/app/dataViews/hostedAnalyticsViewDefinition';
import { HostedDatabaseViewDefinitionSchema } from '@/app/dataViews/hostedDatabaseViewDefinition';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { publishHostedDataView, readHostedDataView } from '@/app/dataViews/hostedDataViewPublication';
import { readHostedDataViewRunResult } from '@/app/dataViews/readHostedDataViewRunResult';
import { HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, PRIVATE_BROKER_DATA_VIEW_CANCEL_HTTP_PATH_V1,
    PrivateBrokerDataViewArmResultV1Schema, SignedPrivateBrokerDataViewArmV1Schema, SignedPrivateBrokerDataViewCancelV1Schema,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { submitPrivateBrokerOperation } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { prepareHostedDataViewDelivery } from '@/app/automations/automationArmingGrant';

const positiveInt = z.number().check(z.int(), z.positive());
const nonempty = z.string().check(z.minLength(1));
const SourceSchema = z.discriminatedUnion('kind', [
    z.strictObject({
        kind: z.literal('database_query'),
        savedQuery: asProtocolZod(SavedDatabaseQueryRefV1Schema),
        contentDigest: nonempty,
        engine: z.enum(['postgresql', 'mysql']),
        credentialResourceId: nonempty,
        credentialRevision: positiveInt,
        definition: HostedDatabaseViewDefinitionSchema,
    }),
    z.strictObject({ kind: z.literal('analytics_view'), definition: HostedAnalyticsViewSourceSchema }),
]);
const ParamsSchema = z.strictObject({ id: nonempty });
const FailureSchema = HostedDataViewPublishFailureV1Schema;
const MetadataSchema = z.strictObject({ ok: z.literal(true), view: z.strictObject({
    id: nonempty, accountId: nonempty, viewArtifactId: nonempty, visibleTeamId: z.nullable(z.string()),
    sourceKind: z.string(), sourceRef: z.unknown(), sourceContentDigest: z.nullable(z.string()),
    revision: positiveInt, status: z.enum(['active', 'invalidated']), consentedAt: z.string(),
}) });

function refusalStatus(code: string): 400 | 403 | 404 | 409 {
    switch (code) {
        case 'data_view_invalid_request': return 400;
        case 'data_view_consent_required':
        case 'needs_machine_or_cloud_delivery_consent':
        case 'data_view_access_denied': return 403;
        case 'data_view_not_found': return 404;
        default: return 409;
    }
}

const signedBrokerResponse = {
    200: PrivateBrokerDataViewArmResultV1Schema,
    403: z.union([ActionExecuteFailureSchema, PresentUserRequiredResponseSchema]),
    409: ActionExecuteFailureSchema,
};

async function relaySignedDataViewRequest(
    signed: z.output<typeof SignedPrivateBrokerDataViewArmV1Schema> | z.output<typeof SignedPrivateBrokerDataViewCancelV1Schema>,
    userId: string,
    reply: FastifyReply,
) {
    reply.header('Cache-Control', 'no-store');
    if (userId !== signed.request.accountId) {
        return reply.code(403).send({ ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' });
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    reply.raw.once('close', abort);
    if (reply.raw.destroyed) controller.abort();
    try {
        const result = await submitPrivateBrokerOperation(signed, PrivateBrokerDataViewArmResultV1Schema, controller.signal);
        return reply.code(result.ok ? 200 : result.errorCode === 'broker_signer_unavailable' ? 403 : 409).send(result);
    } finally {
        reply.raw.off('close', abort);
    }
}

export function registerHostedDataViewRoutes(app: Fastify, env = process.env): void {
    app.post(PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: { body: SignedPrivateBrokerDataViewArmV1Schema, response: signedBrokerResponse },
    }, (request, reply) => relaySignedDataViewRequest(request.body, request.userId, reply));
    app.post(PRIVATE_BROKER_DATA_VIEW_CANCEL_HTTP_PATH_V1, {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: { body: SignedPrivateBrokerDataViewCancelV1Schema, response: signedBrokerResponse },
    }, (request, reply) => relaySignedDataViewRequest(request.body, request.userId, reply));
    app.get(HOSTED_DATA_VIEW_RESULT_PATH_V1, {
        preHandler: app.authenticate,
        config: { allowApiToken: true, allowScopedApiToken: true },
        schema: { params: HostedDataViewReadResultInputV1Schema, response: {
            200: HostedDataViewReadResultSuccessV1Schema,
            403: AccountRouteAuthenticationForbiddenResponseSchema,
            404: z.union([HostedDataViewReadResultFailureV1Schema, NotFoundSchema]),
            409: HostedDataViewReadResultFailureV1Schema,
        } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        if (request.apiTokenPrincipal && !evaluateApiTokenGrantV1({
            grant: request.apiTokenPrincipal.grant,
            actionId: HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1,
        }).ok) {
            return reply.code(403).send({ error: 'credential_scope_denied' });
        }
        const result = await readHostedDataViewRunResult({ actorAccountId: request.userId, runId: request.params.runId });
        return reply.code(result.ok ? 200 : result.code === 'data_view_result_not_found' ? 404 : 409).send(result);
    });
    app.post(HOSTED_DATA_VIEW_PREPARE_DELIVERY_PATH_V1, {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: { body: HostedDataViewPrepareDeliveryInputV1Schema, response: {
            200: HostedDataViewPrepareDeliverySuccessV1Schema, 403: PresentUserRequiredResponseSchema,
            409: HostedDataViewPrepareDeliveryFailureV1Schema,
        } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const result = await prepareHostedDataViewDelivery(request.userId, request.body);
        return reply.code(result.ok ? 200 : 409).send(result);
    });
    // Granting Cloud read of SQL and a database login is a person's decision, like its withdrawal.
    app.post(HOSTED_DATA_VIEW_PUBLISH_PATH_V1, {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: { body: HostedDataViewPublishRequestV1Schema, response: {
            200: HostedDataViewPublishSuccessV1Schema, 400: FailureSchema,
            403: z.union([FailureSchema, PresentUserRequiredResponseSchema]), 404: z.union([FailureSchema, NotFoundSchema]), 409: FailureSchema,
        } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        if ('source' in request.body) {
            const result = await publishHostedDataView({ actorAccountId: request.userId, ...request.body }, env);
            return reply.code(result.ok ? 200 : refusalStatus(result.code)).send(result);
        }
        let source: unknown;
        try { source = JSON.parse(request.body.sourceJson); }
        catch { return reply.code(400).send({ ok: false, code: 'data_view_invalid_request' }); }
        const parsed = SourceSchema.safeParse(source);
        if (!parsed.success) return reply.code(400).send({ ok: false, code: 'data_view_invalid_request' });
        const { sourceJson: _sourceJson, ...intent } = request.body;
        try {
            const result = await publishHostedDataView({ actorAccountId: request.userId, ...intent, source: parsed.data }, env);
            return reply.code(result.ok ? 200 : refusalStatus(result.code)).send(result);
        } catch (error) {
            if (error instanceof HostedTermsOptInRequiredError) {
                return reply.code(403).send({ ok: false, code: 'terms_acceptance_required' });
            }
            throw error;
        }
    });
    app.get('/v3/data-views/hosted/:id', {
        preHandler: app.authenticate,
        schema: { params: ParamsSchema, response: {
            200: MetadataSchema, 403: FailureSchema, 404: z.union([FailureSchema, NotFoundSchema]),
        } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const result = await readHostedDataView({ actorAccountId: request.userId, id: request.params.id,
            authentication: readSessionAccessAuthenticationFromRequest(request) });
        return reply.code(result.ok ? 200 : result.code === 'data_view_not_found' ? 404 : 403).send(result);
    });
}
