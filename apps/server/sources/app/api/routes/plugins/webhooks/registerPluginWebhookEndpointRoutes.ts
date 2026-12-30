import { ActionExecuteFailureSchema, parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { evaluateApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { PluginWebhookActionHttpPathsV1, PluginWebhookDeliveryMovePendingInputV1Schema, PluginWebhookDeliveryMovePendingResultV1Schema, PluginWebhookEndpointEnsureInputV1Schema, PluginWebhookEndpointEnsureResultV1Schema, PluginWebhookEndpointCredentialConfigureInputV1Schema, PluginWebhookEndpointCredentialConfigureResultV1Schema, PluginWebhookEndpointCredentialFinishRotationInputV1Schema, PluginWebhookEndpointCredentialFinishRotationResultV1Schema, PluginWebhookEndpointCredentialRotateInputV1Schema, PluginWebhookEndpointCredentialRotateResultV1Schema, PluginWebhookEndpointReadInputV1Schema, PluginWebhookEndpointReadResultV1Schema, PluginWebhookEndpointRetargetInputV1Schema, PluginWebhookEndpointRetargetResultV1Schema, PluginWebhookEndpointRoutingPolicyUpdateInputV1Schema, PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema, PluginWebhookEndpointRevokeInputV1Schema, PluginWebhookEndpointRevokeResultV1Schema, PLUGIN_WEBHOOK_DELIVERY_DISCARD_HTTP_PATH_V1, PLUGIN_WEBHOOK_DELIVERY_REPLAY_HTTP_PATH_V1, PluginWebhookDeliveryDiscardInputV1Schema, PluginWebhookDeliveryDiscardResultV1Schema, PluginWebhookDeliveryReplayInputV1Schema, PluginWebhookDeliveryReplayResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1 } from "@happier-dev/protocol/plugins/webhooks/endpointActionIdsV1";
import { PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1, PluginWebhookAccountSafeStatusResultV1Schema, PLUGIN_WEBHOOK_DELIVERY_WAKE_READ_HTTP_PATH_V1, PluginWebhookAccountStatusRequestV1Schema, PluginWebhookAccountStatusResultV1Schema, PluginWebhookDeliveryWakeReadInputV1Schema, PluginWebhookDeliveryWakeReadResultV1Schema, PluginWebhookAccountWakeStatusQueryV1Schema, PluginWebhookDeliveryWakeQueryV1Schema } from '@happier-dev/protocol/plugins/webhooks/statusV1';
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod/mini";

import { NotFoundSchema } from "@/app/api/schemas/notFoundSchema";
import { createServerFeatureGatePreHandler } from "@/app/features/catalog/serverFeatureGate";
import {
    createPluginWebhookEndpointActionsV1,
    type PluginWebhookEndpointActionsV1,
} from "@/app/plugins/webhooks/endpointActions";
import { registerPrivateWebhookCredentialRoute } from "./registerPrivateWebhookCredentialRoute";
import { PluginWebhookEndpointStoreError } from "@/app/plugins/webhooks/endpointStore";
import { readPluginWebhookAccountStatusV1, readPluginWebhookDeliveryWakeV1 } from "@/app/plugins/webhooks/statusStore";
import { AccountRouteAuthenticationForbiddenResponseSchema } from "../../../utils/enableAuthentication";
import { isVerifiedPresentPersonRequest, PRESENT_USER_REQUIRED_ERROR, requirePresentUser } from "../../../utils/requirePresentUser";
import { homeDomainActionPathForMethod } from "../../actions/homeDomainActionRoute";
import {
    discardPluginWebhookDeliveryV1,
    replayPluginWebhookDeliveryV1,
} from "@/app/plugins/webhooks/retention";

import type { Fastify } from "../../../types";

type PresentUserEndpointActionsV1 = Pick<
    PluginWebhookEndpointActionsV1,
    | "ensure"
    | "read"
    | "revoke"
    | "retarget"
    | "updateRoutingPolicy"
    | "movePending"
    | "configureCredential"
    | "rotateCredential"
    | "finishCredentialRotation"
>;

export type RegisterPluginWebhookEndpointRoutesOptions = Readonly<{
    /**
     * Supplied by the canonical GitHub/Connected Accounts authority once it
     * exists. Generic Webhooks neither infers nor recreates that authority.
     */
    authorizeSharedInstallation?: NonNullable<Parameters<typeof createPluginWebhookEndpointActionsV1>[0]>["authorizeSharedInstallation"];
}>;

const webhookBrokerUnavailableResponse: z.ZodMiniType<ActionExecuteFailure, z.input<typeof ActionExecuteFailureSchema>> =
    ActionExecuteFailureSchema;

function noStore(reply: { header(name: string, value: string): unknown }): void {
    reply.header("Cache-Control", "no-store");
}

async function requireWebhookUrlReveal(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    if (request.authAuthority !== "present_user") {
        return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
    }
    return requirePresentUser(request, reply);
}

/** Who may write to an endpoint is the person's own decision: an Agent, plugin or automation of theirs is refused. */
async function requireVerifiedPerson(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return isVerifiedPresentPersonRequest(request) ? undefined : reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
}

function endpointErrorStatus(error: PluginWebhookEndpointStoreError): number {
    if (error.code === "invalid_routing_policy") return 400;
    if (error.code === "idempotency_conflict" || error.code === "source_conflict" || error.code === "resource_changed") return 409;
    if (error.code === "installation_conflict" || error.code === "hosted_worker_use_not_allowed") return 403;
    if (error.code === "bot_mismatch" || error.code === "bot_unavailable"
        || error.code === "secret_requires_home_managed_storage" || error.code === "external_secret_unsupported") return 422;
    return 404;
}

function sendEndpointError(reply: FastifyReply, error: PluginWebhookEndpointStoreError): void {
    reply.code(endpointErrorStatus(error)).send({ error: error.code });
}

export function registerPluginWebhookEndpointRoutes(
    app: Fastify,
    actions: PresentUserEndpointActionsV1 | undefined = undefined,
    env: NodeJS.ProcessEnv = process.env,
    options: RegisterPluginWebhookEndpointRoutesOptions = {},
): void {
    const resolvedActions = actions ?? createPluginWebhookEndpointActionsV1(
        options.authorizeSharedInstallation
            ? { authorizeSharedInstallation: options.authorizeSharedInstallation }
            : {},
    );
    const featureGate = createServerFeatureGatePreHandler("plugins.webhooks", env);
    const authenticatedWebhookPreHandler = [app.authenticate, requirePresentUser, featureGate];
    registerPrivateWebhookCredentialRoute(app, authenticatedWebhookPreHandler);
    app.post(PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.ensure"], {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookEndpointEnsureInputV1Schema,
            response: { 200: PluginWebhookEndpointEnsureResultV1Schema, 503: webhookBrokerUnavailableResponse },
        },
    }, async (request, reply) => {
        noStore(reply);
        try {
            return await reply.send(await resolvedActions.ensure({ accountId: request.userId, input: request.body }));
        } catch (error) {
            const failure = parseActionExecuteFailure(error);
            if (failure?.errorCode === 'broker_operation_unavailable') return reply.code(503).send(failure);
            if (error instanceof PluginWebhookEndpointStoreError) {
                sendEndpointError(reply, error);
                return reply;
            }
            throw error;
        }
    });

    app.post(PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.read"], {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookEndpointReadInputV1Schema,
            response: { 200: PluginWebhookEndpointReadResultV1Schema },
        },
    }, async (request, reply) => {
        noStore(reply);
        try {
            return await reply.send(await resolvedActions.read({ accountId: request.userId, input: request.body }));
        } catch (error) {
            if (error instanceof PluginWebhookEndpointStoreError) {
                sendEndpointError(reply, error);
                return reply;
            }
            throw error;
        }
    });

    app.post(PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.revoke"], {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookEndpointRevokeInputV1Schema,
            response: { 200: PluginWebhookEndpointRevokeResultV1Schema },
        },
    }, async (request, reply) => {
        noStore(reply);
        try {
            return await reply.send(await resolvedActions.revoke({ accountId: request.userId, input: request.body }));
        } catch (error) {
            if (error instanceof PluginWebhookEndpointStoreError) {
                sendEndpointError(reply, error);
                return reply;
            }
            throw error;
        }
    });

    app.post(PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.retarget"], {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookEndpointRetargetInputV1Schema,
            response: { 200: PluginWebhookEndpointRetargetResultV1Schema },
        },
    }, async (request, reply) => {
        noStore(reply);
        try {
            return await reply.send(await resolvedActions.retarget({ accountId: request.userId, input: request.body }));
        } catch (error) {
            if (error instanceof PluginWebhookEndpointStoreError) {
                sendEndpointError(reply, error);
                return reply;
            }
            throw error;
        }
    });

    app.post(PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.routingPolicy.update"], {
        preHandler: [app.authenticate, requireVerifiedPerson, featureGate],
        schema: {
            body: PluginWebhookEndpointRoutingPolicyUpdateInputV1Schema,
            response: { 200: PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema },
        },
    }, async (request, reply) => {
        noStore(reply);
        try {
            return await reply.send(await resolvedActions.updateRoutingPolicy({ accountId: request.userId, input: request.body }));
        } catch (error) {
            if (error instanceof PluginWebhookEndpointStoreError) {
                sendEndpointError(reply, error);
                return reply;
            }
            throw error;
        }
    });

    app.post(PluginWebhookActionHttpPathsV1["plugin.webhook.delivery.movePending"], {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookDeliveryMovePendingInputV1Schema,
            response: { 200: PluginWebhookDeliveryMovePendingResultV1Schema },
        },
    }, async (request, reply) => {
        noStore(reply);
        return await reply.send(await resolvedActions.movePending({ accountId: request.userId, input: request.body }));
    });

    app.post(PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.credential.configure"], {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookEndpointCredentialConfigureInputV1Schema,
            response: { 200: PluginWebhookEndpointCredentialConfigureResultV1Schema, 503: webhookBrokerUnavailableResponse },
        },
    }, async (request, reply) => {
        noStore(reply);
        try {
            return await reply.send(await resolvedActions.configureCredential({
                accountId: request.userId,
                input: request.body,
            }));
        } catch (error) {
            const failure = parseActionExecuteFailure(error);
            if (failure?.errorCode === 'broker_operation_unavailable') return reply.code(503).send(failure);
            if (error instanceof PluginWebhookEndpointStoreError) {
                sendEndpointError(reply, error);
                return reply;
            }
            throw error;
        }
    });

    app.post(PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.credential.rotate"], {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookEndpointCredentialRotateInputV1Schema,
            response: { 200: PluginWebhookEndpointCredentialRotateResultV1Schema, 503: webhookBrokerUnavailableResponse },
        },
    }, async (request, reply) => {
        noStore(reply);
        try {
            return await reply.send(await resolvedActions.rotateCredential({
                accountId: request.userId,
                input: request.body,
            }));
        } catch (error) {
            const failure = parseActionExecuteFailure(error);
            if (failure?.errorCode === 'broker_operation_unavailable') return reply.code(503).send(failure);
            if (error instanceof PluginWebhookEndpointStoreError) {
                sendEndpointError(reply, error);
                return reply;
            }
            throw error;
        }
    });

    app.post(PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.credential.finishRotation"], {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookEndpointCredentialFinishRotationInputV1Schema,
            response: { 200: PluginWebhookEndpointCredentialFinishRotationResultV1Schema },
        },
    }, async (request, reply) => {
        noStore(reply);
        return await reply.send(await resolvedActions.finishCredentialRotation({
            accountId: request.userId,
            input: request.body,
        }));
    });

    // Retain the old mounted status contract for present-user UI clients.
    // The full page is not an allowed effect of an automation invocation.
    app.post(PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1, {
        preHandler: [app.authenticate, requireWebhookUrlReveal, featureGate],
        schema: {
            body: PluginWebhookAccountStatusRequestV1Schema,
            querystring: PluginWebhookAccountWakeStatusQueryV1Schema,
            response: { 200: PluginWebhookAccountStatusResultV1Schema },
        },
    }, async (request, reply) => {
        noStore(reply);
        return await reply.send(await readPluginWebhookAccountStatusV1({
            accountId: request.userId,
            input: request.body,
            projection: "present_user",
            ...(request.query.wakeSourceInstanceId === undefined ? {} : { wakeSourceInstanceId: request.query.wakeSourceInstanceId }),
        }));
    });

    app.post(homeDomainActionPathForMethod(PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1, "POST"), {
        preHandler: [app.authenticate, featureGate],
        config: { allowApiToken: true, allowScopedApiToken: true },
        schema: {
            body: PluginWebhookAccountStatusRequestV1Schema,
            response: {
                200: PluginWebhookAccountSafeStatusResultV1Schema,
                403: AccountRouteAuthenticationForbiddenResponseSchema,
            },
        },
    }, async (request, reply) => {
        noStore(reply);
        const admittedStatusRead = request.externalActionExecutionAuthorized === true
            && request.externalActionEffectActionId === PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1;
        if (request.apiTokenPrincipal && !admittedStatusRead && !evaluateApiTokenGrantV1({
            grant: request.apiTokenPrincipal.grant,
            actionId: PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1,
        }).ok) {
            return reply.code(403).send({ error: "credential_scope_denied" });
        }
        return await reply.send(await readPluginWebhookAccountStatusV1({
            accountId: request.userId,
            input: request.body,
            projection: "safe",
        }));
    });

    app.post(PLUGIN_WEBHOOK_DELIVERY_WAKE_READ_HTTP_PATH_V1, {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookDeliveryWakeReadInputV1Schema,
            querystring: PluginWebhookDeliveryWakeQueryV1Schema,
            response: {
                200: PluginWebhookDeliveryWakeReadResultV1Schema,
                404: z.union([z.strictObject({ error: z.literal("delivery_not_found") }), NotFoundSchema]),
            },
        },
    }, async (request, reply) => {
        noStore(reply);
        const result = await readPluginWebhookDeliveryWakeV1({
            accountId: request.userId, deliveryId: request.body.deliveryId,
            connectionWake: request.query.connectionWake === "1",
            rentalWakeHold: request.query.rentalWakeHold === "1",
        });
        return result ? reply.send(result) : reply.code(404).send({ error: "delivery_not_found" });
    });

    app.post(PLUGIN_WEBHOOK_DELIVERY_REPLAY_HTTP_PATH_V1, {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookDeliveryReplayInputV1Schema,
            response: { 200: PluginWebhookDeliveryReplayResultV1Schema },
        },
    }, async (request, reply) => {
        noStore(reply);
        return await reply.send(await replayPluginWebhookDeliveryV1({
            accountId: request.userId,
            deliveryId: request.body.deliveryId,
            expectedRevision: request.body.expectedRevision,
        }));
    });

    app.post(PLUGIN_WEBHOOK_DELIVERY_DISCARD_HTTP_PATH_V1, {
        preHandler: authenticatedWebhookPreHandler,
        schema: {
            body: PluginWebhookDeliveryDiscardInputV1Schema,
            response: { 200: PluginWebhookDeliveryDiscardResultV1Schema },
        },
    }, async (request, reply) => {
        noStore(reply);
        const result = await discardPluginWebhookDeliveryV1({
            accountId: request.userId,
            deliveryId: request.body.deliveryId,
            expectedRevision: request.body.expectedRevision,
            discardedByUserId: request.userId,
            reasonCode: "user_requested",
        });
        if (result.kind === "discarded") {
            return await reply.send(result);
        }
        return await reply.send({
            kind: result.kind === "revisionConflict" ? "revisionConflict" as const : "unavailable" as const,
        });
    });

}
