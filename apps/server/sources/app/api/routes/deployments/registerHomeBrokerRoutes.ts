import {
    BROKER_MACHINE_REPAIR_SETUP_PATH_V1, HOME_BROKER_MACHINE_REPAIR_SETUP_PATH_V1,
    BROKER_MACHINE_REPAIR_RESTART_PATH_V1, HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1,
    BrokerMachineRepairSetupV1Schema, BrokerMachineRepairSetupReplyV1Schema,
    BrokerMachineRepairRestartV1Schema, BrokerMachineRepairRestartSuccessV1Schema,
    type BrokerMachineRepairScopeV1,
} from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import { readManagedRepairCapacityFailureInTx } from '@/app/plans/accountPlanEntitlement';
import { projectPersonalBrokerRepairRestart, readPersonalBrokerRepairEnrolmentInTx } from '@/app/machines/managed/managedRepairCustody';
import { Readable } from 'node:stream';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social/action-ids';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { BROKER_MACHINE_CREDENTIAL_PERMISSION_DENIED, BrokerMachineCredentialJobV1Schema, BrokerMachineCredentialSuccessV1Schema } from '@happier-dev/protocol/broker/brokerMachineCredentialV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    BROKER_ENTRIES_PATH_V1,
    BROKER_JOBS_PATH_V1,
    BROKER_WITHDRAW_ENTRY_PATH_V1,
    BrokerEntrySuccessV1Schema,
    BrokerJobSuccessV1Schema,
    HOME_BROKER_ENTRIES_PATH_V1,
    HOME_BROKER_JOBS_PATH_V1,
    HOME_BROKER_SOCIAL_MEDIA_PATH_V1,
    HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
    BrokerEntryEnrollmentV1Schema,
    BrokerPermissionConfirmationSuccessV1Schema,
    BrokerPermissionListSuccessV1Schema,
    BrokerScopedEntryWithSignerV1Schema,
    BrokerEntryWithdrawalV1Schema,
    BrokerScopedOwnerV1Schema,
    type BrokerScopedAddressV1,
    BrokerWithdrawalReceiptV1Schema,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PERMISSIONS_PATH_V1, BROKER_WITHDRAW_PERMISSION_PATH_V1, HOME_BROKER_PERMISSIONS_PATH_V1,
    HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, BrokerJobSubmissionV1Schema,
    BrokerPersonPermissionBatchV1Schema, BrokerPersonPermissionBatchResultV1Schema,
    BrokerMachinePermissionBatchSuccessV1Schema,
    BrokerPermissionAdmissionV1Schema, BrokerPermissionEnrollmentSuccessV1Schema, HomeBrokerPermissionEnrollmentSuccessV1Schema,
    BrokerPermissionWithdrawalReceiptV1Schema, SignedBrokerPermissionWithdrawalV1Schema,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BrokerOAuthPendingAnswerV1Schema, BrokerOAuthSealedStartAnswerV1Schema, BrokerOAuthSealedCompletionAnswerV1Schema } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1, HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1 } from '@happier-dev/protocol/home/governance';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { z } from 'zod/mini';
import { PluginWebhookEndpointIdV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import {
    HOME_HOSTED_REPOSITORY_WEBHOOK_STAGE_PATH_V1, HOME_HOSTED_REPOSITORY_WEBHOOK_REGISTER_PATH_V1, HOME_HOSTED_REPOSITORY_WEBHOOK_RETIRE_PATH_V1,
    HostedRepositoryWebhookStageV1Schema, HostedRepositoryWebhookStageResultV1Schema, HostedRepositoryWebhookRegisterV1Schema,
} from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { registerHostedRepositoryWebhook, stageHostedRepositoryWebhook, retireHostedRepositoryWebhook } from '@/app/plugins/webhooks/hostedRepositoryWebhook';

import type { FastifyRequest } from 'fastify';
import type { Fastify } from '@/app/api/types';
import { isWorkosBrokerAdministrationAction, WORKOS_BROKER_ACTIONS, WorkosBrokerPlatformBindingV1Schema, WorkosBrokerPlatformConnectInputV1Schema } from '@happier-dev/protocol/teams';
import { publishWorkosBrokerPlatformBindingInTx } from '@/app/home/settings/homeSettings';
import { authorizeTeamIdentityAdministrationInTx } from '@/app/teams/identity/teamIdentityAdministrationAuthority';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { deliverBrokerSignerChange } from '@/app/encryption/brokerSignerChange';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { admitHostedAnalyticsReadInTx } from '@/app/deployments/hostedAnalyticsReadAdmission';
import { isHostedDeploymentOwner } from '@/app/deployments/deploymentAdmission';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { admitTeamCredentialPrivateBrokerPress } from '@/app/teams/credentials/privateBrokerPermissionAdmission';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { isWorkflowRunHeldForNativeRefresh } from '@/app/workflows/workflowRunHeldByMachine';
import { resolveEnrolledRestrictedMachineScope } from '@/app/api/utils/apiTokenRouteAdmission';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { isDurableBrokerDeploymentAction } from '@/app/deployments/hostedDeploymentOperationContract';
import { admitHomeBrokerRental, projectHomeBrokerRentalControl } from '@/app/deployments/privateBroker/admitHomeBrokerRental';
import { BrokerRentalAbandonmentV1Schema } from '@/app/deployments/privateBroker/privateBrokerRentalWire';
import { brokerFailure, brokerUnavailable } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import { BROKER_BINARY_CONTENT_TYPE, encodeBrokerBinaryHeader, readBrokerBinaryBody } from '@/app/deployments/privateBroker/privateBrokerBinaryBody';
import { BROKER_SOCIAL_MEDIA_PATH, BrokerSocialMediaEnvelope } from '@/app/deployments/privateBroker/privateBrokerSocialMedia';
import { submitPrivateBrokerRequestWithStatus, submitPrivateBrokerStreamBodyWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { readHomeComputeProviders } from '@/app/sandboxes/homeComputeSettings';

import { admitHomeWebhookVerifierEnrollment, completeHomeWebhookEventEnrollment, completeHomeWebhookEventWithdrawal, completeHomeWebhookVerifierEnrollment } from '@/app/plugins/webhooks/privateWebhookCredential';
import { admitHomeChannelAppInstallation, completeHomeChannelAppInstallation } from '@/app/plugins/webhooks/completeHomeChannelAppInstallation';

function registerHomeBrokerRoute<TBody extends z.ZodMiniType, TAnswer extends z.ZodMiniType>(
    app: Fastify,
    route: {
        homePath: string;
        privatePath: Parameters<typeof submitPrivateBrokerRequestWithStatus>[0];
        body: TBody;
        answer: TAnswer;
        projectedAnswer?: z.ZodMiniType;
        accountId?: (body: z.output<TBody>) => string | undefined;
        privateBody?: (body: z.output<TBody>) => unknown;
        project?: (body: z.output<TBody>, response: { status: number; body: unknown }, actorAccountId: string, request: FastifyRequest) => Promise<{ status: number; body: unknown }>;
        admit?: (body: z.output<TBody>, request: FastifyRequest) =>
            Promise<{ status: 403 | 503; body: ReturnType<typeof brokerFailure> } | undefined>;
    },
) {
    app.post<{ Body: z.output<TBody>; Reply: unknown }>(route.homePath, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: route.body,
            response: {
                '2xx': route.projectedAnswer ?? route.answer,
                403: ActionExecuteFailureSchema,
                409: ActionExecuteFailureSchema,
                503: ActionExecuteFailureSchema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(403).send(brokerUnavailable());
        // Fastify validated the body with this route’s schema. Its generic provider widens the inferred body.
        const body = request.body as z.output<TBody>;
        const accountId = route.accountId?.(body);
        if (accountId !== undefined && accountId !== request.userId) {
            return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        }
        const refusal = await route.admit?.(body, request);
        if (refusal) return reply.code(refusal.status).send(refusal.body);
        const signal = createRequestAbortSignal(reply);
        // A signer change that the Broker has not received goes first. This request may already be signed with the next key.
        const earlier = await deliverBrokerSignerChange(request.userId, signal);
        if (earlier && earlier.delivery.status !== 'delivered') return reply.code(earlier.response.status).send(earlier.response.body);
        const response = await submitPrivateBrokerRequestWithStatus(
            route.privatePath, route.privateBody ? route.privateBody(body) : body, route.answer, signal,
        );
        if (response.cacheControl) reply.header('Cache-Control', response.cacheControl);
        const projected = route.project ? await route.project(body, response, request.userId, request) : response;
        return reply.code(projected.status).send(projected.body);
    });
}

async function admitScopedBrokerOwner(
    scope: Pick<BrokerScopedAddressV1, 'homeId' | 'owner'>,
    request: Parameters<typeof readTeamOperationAuthenticationFromRequest>[0] & { userId: string },
    initialKey?: string,
) {
    if (request.authAuthority !== 'present_user') return brokerFailure('broker_signer_unavailable');
    const authentication = readTeamOperationAuthenticationFromRequest(request);
    return inTx(async tx => {
        if (scope.homeId !== await readCurrentServerIdentityId(authentication.env, tx)) return brokerUnavailable();
        const authority = await authorizeTeamIdentityAdministrationInTx(tx, {
            ...authentication, actorAccountId: request.userId, teamId: scope.owner.kind === 'team' ? scope.owner.teamId : null,
        });
        if (!authority.ok || !authority.canMutate) return brokerFailure('broker_signer_unavailable');
        return admitInitialBrokerSignerInTx(tx, request.userId, initialKey);
    });
}

async function admitInitialBrokerSignerInTx(
    tx: Parameters<typeof readCurrentAccountPqBindingInTx>[0],
    accountId: string,
    initialKey?: string,
) {
    if (initialKey === undefined) return;
    const account = await tx.account.findUnique({ where: { id: accountId }, select: { encryptionMode: true } });
    if (account?.encryptionMode === 'plain') return;
    const key = account?.encryptionMode === 'e2ee' ? await readCurrentAccountPqBindingInTx(tx, accountId) : null;
    if (key?.binding.mlDsa65Pk !== initialKey) return brokerFailure('broker_signer_unavailable');
}

async function admitPersonalBrokerRepair(
    body: BrokerMachineRepairScopeV1 & { signingPublicKey?: string; installationId?: string },
    request: FastifyRequest,
) {
    if (request.authAuthority !== 'present_user') return { status: 403 as const, body: brokerFailure('broker_signer_unavailable') };
    return inTx(async tx => {
        if (body.homeId !== await readCurrentServerIdentityId(process.env, tx)) {
            return { status: 403 as const, body: brokerUnavailable() };
        }
        const failure = await admitInitialBrokerSignerInTx(tx, request.userId, body.signingPublicKey);
        if (failure) return { status: 403 as const, body: failure };
        const installationId = await readPersonalBrokerRepairEnrolmentInTx(tx, body);
        if (!installationId || (body.installationId !== undefined && body.installationId !== installationId)) {
            return { status: 403 as const, body: brokerFailure('setup_stale') };
        }
        const capacityFailure = await readManagedRepairCapacityFailureInTx(tx, body.accountId, new Date());
        if (capacityFailure) return { status: 403 as const, body: brokerFailure(capacityFailure) };
    });
}

/** Bind the signed request to the authenticated Account before forwarding it to its private owner. */
export function registerHomeBrokerRoutes(app: Fastify): void {
    app.post(HOME_HOSTED_REPOSITORY_WEBHOOK_STAGE_PATH_V1, {
        preHandler: app.authenticate,
        schema: { body: HostedRepositoryWebhookStageV1Schema, response: {
            200: HostedRepositoryWebhookStageResultV1Schema, 403: ActionExecuteFailureSchema,
        } },
    }, async (request, reply) => {
        if (request.authAuthority !== 'present_user') return reply.code(403).send(brokerUnavailable());
        const staged = await stageHostedRepositoryWebhook(request.userId, HostedRepositoryWebhookStageV1Schema.parse(request.body));
        return staged ? reply.send(staged) : reply.code(403).send(brokerUnavailable());
    });
    app.post(HOME_HOSTED_REPOSITORY_WEBHOOK_REGISTER_PATH_V1, {
        preHandler: app.authenticate,
        schema: { body: HostedRepositoryWebhookRegisterV1Schema, response: {
            '2xx': BrokerJobSuccessV1Schema, 403: ActionExecuteFailureSchema,
            409: ActionExecuteFailureSchema, 503: ActionExecuteFailureSchema,
        } },
    }, async (request, reply) => {
        if (request.authAuthority !== 'present_user') return reply.code(403).send(brokerUnavailable());
        const result = await registerHostedRepositoryWebhook(request.userId,
            HostedRepositoryWebhookRegisterV1Schema.parse(request.body), createRequestAbortSignal(reply));
        return reply.code(result.status).send(result.body);
    });
    app.post(HOME_HOSTED_REPOSITORY_WEBHOOK_RETIRE_PATH_V1, {
        preHandler: app.authenticate,
        schema: { body: z.strictObject({ webhookEndpointId: PluginWebhookEndpointIdV1Schema }), response: {
            200: z.strictObject({ ok: z.literal(true) }), 403: ActionExecuteFailureSchema, 409: ActionExecuteFailureSchema,
        } },
    }, async (request, reply) => {
        if (request.authAuthority !== 'present_user') return reply.code(403).send(brokerUnavailable());
        const { webhookEndpointId } = z.strictObject({ webhookEndpointId: PluginWebhookEndpointIdV1Schema }).parse(request.body);
        const result = await retireHostedRepositoryWebhook(request.userId, webhookEndpointId, createRequestAbortSignal(reply));
        return result.kind === 'unavailable' ? reply.code(409).send(brokerFailure(result.code)) : { ok: true as const };
    });
    const publishActionId = formatQualifiedPluginActionId({ pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.publish });
    app.register(async route => {
        route.addContentTypeParser(BROKER_BINARY_CONTENT_TYPE, (_request, payload, done) => done(null, payload));
        route.post<{ Body: Readable }>(HOME_BROKER_SOCIAL_MEDIA_PATH_V1, { preHandler: app.authenticate }, async (request, reply) => {
            if (request.headers['content-type'] !== BROKER_BINARY_CONTENT_TYPE) return reply.code(403).send(brokerUnavailable());
            const signal = createRequestAbortSignal(reply);
            const reader = readBrokerBinaryBody(request.body, signal);
            const parsed = BrokerSocialMediaEnvelope.safeParse(await reader.readHeader(app.initialConfig.bodyLimit!).catch(() => null));
            if (!parsed.success) return reply.code(403).send(brokerUnavailable());
            const header = parsed.data;
            if (!('press' in header.job) || header.job.press.request.actionId !== publishActionId
                || header.job.press.request.requester.accountId !== request.userId || header.job.press.request.schedulePermission
                || header.delivery.some(value => value !== null)) return reply.code(403).send(brokerUnavailable());
            const body = Readable.toWeb(Readable.from((async function* () {
                yield* encodeBrokerBinaryHeader(header);
                yield* reader.remainder();
            })()));
            const answer = await submitPrivateBrokerStreamBodyWithStatus(
                BROKER_SOCIAL_MEDIA_PATH, body, BrokerJobSuccessV1Schema, signal, process.env,
            );
            if (answer.cacheControl) reply.header('Cache-Control', answer.cacheControl);
            return reply.code(answer.status).send(answer.body);
        });
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_MACHINE_REPAIR_SETUP_PATH_V1,
        privatePath: BROKER_MACHINE_REPAIR_SETUP_PATH_V1,
        body: BrokerMachineRepairSetupV1Schema,
        answer: BrokerMachineRepairSetupReplyV1Schema,
        accountId: body => body.accountId,
        admit: admitPersonalBrokerRepair,
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1,
        privatePath: BROKER_MACHINE_REPAIR_RESTART_PATH_V1,
        body: BrokerMachineRepairRestartV1Schema,
        answer: BrokerMachineRepairRestartSuccessV1Schema,
        accountId: body => body.accountId,
        admit: admitPersonalBrokerRepair,
        project: projectPersonalBrokerRepairRestart,
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_ENTRIES_PATH_V1,
        privatePath: BROKER_ENTRIES_PATH_V1,
        body: BrokerEntryEnrollmentV1Schema,
        answer: z.union([BrokerEntrySuccessV1Schema, BrokerScopedEntryWithSignerV1Schema, BrokerOAuthPendingAnswerV1Schema,
            BrokerOAuthSealedStartAnswerV1Schema, BrokerOAuthSealedCompletionAnswerV1Schema,
            BrokerPermissionConfirmationSuccessV1Schema, BrokerPermissionListSuccessV1Schema]),
        accountId: body => 'permissionList' in body ? body.permissionList.request.accountId
            : 'permissionConfirmation' in body ? body.permissionConfirmation.statement.accountId
            : 'entry' in body && 'accountId' in body.entry ? body.entry.accountId : undefined,
        admit: async (body, request) => {
            // The Home sends a signer change itself, after it has adopted the next key.
            if ('signerChange' in body) return { status: 403, body: brokerUnavailable() };
            if ('permissionList' in body || 'permissionConfirmation' in body) return;
            const failure = 'read' in body ? await admitScopedBrokerOwner(body.read, request)
                : 'pin' in body ? await admitScopedBrokerOwner(body.pin, request)
                : 'owner' in body.entry ? await admitScopedBrokerOwner(body.entry, request, body.entry.ownerSigningPublicKey)
                    : await admitHomeWebhookVerifierEnrollment({ ...body, entry: body.entry })
                        ?? await admitHomeChannelAppInstallation({ ...body, entry: body.entry });
            if (failure) return { status: 403, body: failure };
        },
        project: async (body, response) => 'entry' in body && 'accountId' in body.entry
            ? completeHomeChannelAppInstallation({ ...body, entry: body.entry },
                await completeHomeWebhookVerifierEnrollment({ ...body, entry: body.entry }, response)) : response,
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_JOBS_PATH_V1,
        privatePath: BROKER_JOBS_PATH_V1,
        body: z.union([BrokerMachineCredentialJobV1Schema, BrokerJobSubmissionV1Schema]),
        answer: z.union([BrokerMachineCredentialSuccessV1Schema, BrokerJobSuccessV1Schema]),
        accountId: body => 'delivery' in body ? body.delivery.accountId
            : 'press' in body ? body.press.request.requester.accountId : body.occurrence.ownerAccountId,
        admit: async (body, request) => {
            if ('delivery' in body) {
                if (!('run' in body.delivery)) return;
                const { delivery } = body;
                const scope = request.authTokenKind === 'restricted_machine'
                    ? resolveEnrolledRestrictedMachineScope(request.authRestrictedMachine, request.authMachineId) : undefined;
                const enrollment = scope?.managedEnrollment;
                if (!scope || scope.homeId !== delivery.homeId || !enrollment || enrollment.pressedWorkflow || enrollment.managedId !== delivery.run.managedId
                    || enrollment.requestId !== delivery.run.runId) {
                    return { status: 403, body: brokerFailure(BROKER_MACHINE_CREDENTIAL_PERMISSION_DENIED) };
                }
                if (!await isWorkflowRunHeldForNativeRefresh({ accountId: request.userId, runId: enrollment.requestId, machineId: scope.machineId })) {
                    return { status: 403, body: brokerFailure('run_not_found') };
                }
                return;
            }
            const refused = { status: 403 as const, body: brokerUnavailable() };
            const { actionId } = 'press' in body ? body.press.request : body.occurrence;
            if (actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 || actionId === DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1) return refused;
            if (!('press' in body)) {
                // These occurrences use the Home worker's admitted trigger revision or funding hold.
                return actionId === publishActionId || actionId === MANAGED_ACQUIRE_ACTION_ID_V1 ? refused : undefined;
            }
            const { schedulePermission, homeId } = body.press.request;
            if (schedulePermission) return refused;
            if (isWorkosBrokerAdministrationAction(actionId)) {
                if ('sealedInput' in body) return { status: 403, body: brokerUnavailable() };
                const input = z.object({ owner: BrokerScopedOwnerV1Schema }).safeParse(body.input);
                if (!input.success) return { status: 403, body: brokerUnavailable() };
                const failure = await admitScopedBrokerOwner({ homeId, owner: input.data.owner }, request);
                if (failure) return { status: 403, body: failure };
                return;
            }
            if (actionId === MANAGED_ACQUIRE_ACTION_ID_V1 || isDurableBrokerDeploymentAction(actionId)
                || actionId === DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1
                || actionId === DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1
                || actionId === HOME_COMPUTE_PROVIDER_CONNECT_ACTION_ID_V1
                || actionId === HOME_COMPUTE_PROVIDER_REPLACE_ACTION_ID_V1) return refused;
            if ('permission' in body) {
                if (actionId === DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1) return refused;
                return admitTeamCredentialPrivateBrokerPress(body, readSessionAccessAuthenticationFromRequest(request));
            }
            if (actionId === DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1) {
                const removal = BrokerRentalAbandonmentV1Schema.safeParse(body.input);
                if (removal.success && removal.data.command === 'remove') {
                    const entryDigest = body.press.request.entries[0]?.entryDigest;
                    const providers = readHomeComputeProviders(await readHomeConfigEnv());
                    if (entryDigest && providers.some(provider => provider.broker?.entryDigest === entryDigest)) return refused;
                }
            }
            const refusal = await admitHomeBrokerRental(body);
            return refusal ? { status: 403, body: refusal } : undefined;
        },
        project: async (body, response) => {
            if (!('press' in body) || 'permission' in body) return response;
            if (body.press.request.actionId !== WORKOS_BROKER_ACTIONS.connectPlatform) return projectHomeBrokerRentalControl(body, response);
            if (response.status !== 200) return response;
            const envelope = BrokerJobSuccessV1Schema.safeParse(response.body);
            const binding = WorkosBrokerPlatformBindingV1Schema.safeParse(envelope.success ? envelope.data.result : undefined);
            const connect = WorkosBrokerPlatformConnectInputV1Schema.safeParse(body.input);
            if (!binding.success || !connect.success) return { status: 503, body: brokerUnavailable() };
            const status = await inTx(tx => publishWorkosBrokerPlatformBindingInTx(tx, body.press.request.requester.accountId, {
                binding: binding.data, replaces: connect.data.replaces,
            }));
            if (status === 'applied') return response;
            return { status: status === 'forbidden' ? 403 : 409, body: brokerFailure(
                status === 'forbidden' ? 'broker_signer_unavailable' : 'revision_conflict',
            ) };
        },
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_PERMISSIONS_PATH_V1,
        privatePath: BROKER_PERMISSIONS_PATH_V1,
        body: z.union([BrokerPermissionAdmissionV1Schema, BrokerPersonPermissionBatchV1Schema]),
        answer: z.union([BrokerPermissionEnrollmentSuccessV1Schema, BrokerPersonPermissionBatchResultV1Schema, BrokerMachinePermissionBatchSuccessV1Schema]),
        projectedAnswer: z.union([HomeBrokerPermissionEnrollmentSuccessV1Schema, BrokerPersonPermissionBatchResultV1Schema, BrokerMachinePermissionBatchSuccessV1Schema]),
        accountId: body => 'machinePermissions' in body ? body.machinePermissions[0]!.permission.ownerAccountId
            : 'permission' in body ? body.permission.ownerAccountId : undefined,
        async admit(body, request) {
            if ('permissions' in body) {
                if (body.permissions.some(({ permission }) => permission.ownerAccountId !== request.userId)) {
                    return { status: 403, body: brokerFailure('broker_signer_unavailable') };
                }
                return;
            }
            if ('permission' in body && body.permission.subject.kind === 'repair') {
                const { homeId, ownerAccountId, subject } = body.permission;
                return admitPersonalBrokerRepair({
                    homeId, accountId: ownerAccountId, machineId: subject.machineId, installationId: subject.installationId,
                }, request);
            }
            if ('scopedPermission' in body) {
                const failure = await admitScopedBrokerOwner(body.scopedPermission, request);
                if (failure) return { status: 403, body: failure };
            } else if ('permission' in body && 'privateAnalytics' in body.permission && body.permission.privateAnalytics) {
                const { homeId, privateAnalytics: { projectId, environmentId } } = body.permission;
                const authentication = readTeamOperationAuthenticationFromRequest(request);
                const loaded = await inReadSnapshot(tx => admitHostedAnalyticsReadInTx(
                    tx, request.userId, { serverId: homeId, environmentId }, authentication, authentication.env,
                ));
                if (!loaded.ok || loaded.row.projectSourceId !== projectId || !isHostedDeploymentOwner(loaded.admission.owner, request.userId)) {
                    return { status: 403, body: brokerUnavailable() };
                }
            }
        },
        project: (body, response, _accountId, request) => 'permission' in body
            ? completeHomeWebhookEventEnrollment(body, response, {
                request, forward: app.forwardManagedPluginWebhookToMachine,
            }) : Promise.resolve(response),
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
        privatePath: BROKER_WITHDRAW_PERMISSION_PATH_V1,
        body: z.extend(SignedBrokerPermissionWithdrawalV1Schema, { webhookEndpointId: z.optional(PluginWebhookEndpointIdV1Schema) }),
        answer: BrokerPermissionWithdrawalReceiptV1Schema,
        accountId: body => body.request.ownerAccountId,
        privateBody: ({ request, signature }) => ({ request, signature }),
        project: ({ request, webhookEndpointId }, response) => webhookEndpointId === undefined
            ? Promise.resolve(response) : completeHomeWebhookEventWithdrawal(webhookEndpointId, request, response),
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
        privatePath: BROKER_WITHDRAW_ENTRY_PATH_V1,
        body: BrokerEntryWithdrawalV1Schema,
        answer: z.union([BrokerWithdrawalReceiptV1Schema, BrokerEntrySuccessV1Schema]),
        accountId: body => 'request' in body ? body.request.accountId : undefined,
        async admit(body, request) {
            if ('owner' in body) {
                const failure = await admitScopedBrokerOwner(body, request);
                if (failure) return { status: 403, body: failure };
            } else {
                if (!body.request.answerKey) return { status: 403, body: brokerFailure('client_update_required') };
                if (body.request.savedSecret) return { status: 403, body: brokerUnavailable() };
            }
        },
        async project(body, response, actorAccountId) {
            if (!('owner' in body) || body.owner.kind !== 'home' || response.status !== 200) return response;
            const status = await inTx(tx => publishWorkosBrokerPlatformBindingInTx(tx, actorAccountId, { withdrawn: body }));
            return status === 'applied' ? response : { status: status === 'forbidden' ? 403 : 409, body: brokerFailure(
                status === 'forbidden' ? 'broker_signer_unavailable' : 'revision_conflict',
            ) };
        },
    });
}
