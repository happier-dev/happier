import { registerDeploymentVersionRoutes } from './deploymentVersionRoutes';
import { registerDeploymentVersionAnswerRoutes } from './deploymentVersionAnswerRoutes';
import { listDeploymentDomainPageInTx, listDeploymentDataPageInTx } from '@/app/deployments/deploymentAccountPageReadService';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { registerDeploymentAppEnrollmentRoute } from './deploymentAppEnrollmentRoute';
import { DeploymentEnvironmentCreateAdmissionInputV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentCreateV1';
import { z } from 'zod/mini';
import { readHostedDeploymentBuildLogs } from '@/app/deployments/hostedDeploymentBuildLogs';
import { readHostedDeploymentVariables, setHostedDeploymentVariables } from '@/app/deployments/hostedDeploymentVariables';
import { DeploymentApprovalEnvironmentInputV1Schema, DeploymentApprovalEnvironmentResultV1Schema } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { isDeploymentApprovalMetadataPreparationActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { ActionOperationAddressV1Schema } from '@happier-dev/protocol/actions/specs/actionOperations';
import { ActionOperationCancelV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { DEPLOYMENT_PENDING_OPERATION_CANCEL_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentPendingAdmissionV1';
import {
    DeploymentActionInputSchemasV1 as inputs, DeploymentActionOutputSchemasV1 as outputs,
    DeploymentPromoteAdmissionInputV1Schema, DeploymentTeardownActionAdmissionInputV1Schema,
    DEPLOYMENT_VISITOR_VERSION_ADMISSION_PROJECTION_V1, DeploymentTransitionInputV1Schema, DeploymentCancelTransitionInputV1Schema, DeploymentCancelResultV1Schema, DeploymentReceiptResultV1Schema, DeploymentActionFailureV1Schema,
    DeploymentTargetLinksListInputV1Schema, DeploymentTargetLinksListResultV1Schema,
    DeploymentEnvironmentAccessInputV1Schema, DeploymentEnvironmentAccessResultV1Schema,
    DEPLOYMENT_ENVIRONMENT_CONTROLLER_HTTP_PATH_TEMPLATE_V1, DeploymentEnvironmentControllerInputV1Schema, DeploymentEnvironmentControllerResultV1Schema,
    DeploymentPendingCancelInputV1Schema, DeploymentEnvironmentCreateResultV1Schema,
    DeploymentTimestampV1Schema,
    DeploymentTelemetryAssignmentsInputV1Schema, DeploymentTelemetryAssignmentsV1Schema,
    DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1, DeploymentReceiptReadBatchInputV1Schema, DeploymentReceiptReadBatchResultV1Schema,
} from '@happier-dev/protocol';
import { DEPLOYMENT_HOSTED_BUILD_LOG_READ_HTTP_TRANSPORT_V1, DEPLOYMENT_HOSTED_VARIABLES_READ_HTTP_TRANSPORT_V1, DeploymentDeployStorageInputV1Schema, DeploymentRollbackStorageInputV1Schema, DeploymentHostedTargetLinkInputV1Schema,
    DeploymentTargetLinkInputV1Schema, DeploymentTargetLinkStorageInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentEnvironmentTemplateSetInputV1Schema, DeploymentEnvironmentBackupSetInputV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DeploymentHostedBrokerVariablesReadInputV1Schema, DeploymentHostedBindingsSetStorageInputV1Schema, DeploymentBindingsSetStorageInputV1Schema, DeploymentEnvironmentUpdateStorageInputV1Schema } from '@happier-dev/protocol/deployments/deploymentStorageInputsV1';
import { DEPLOYMENT_HOSTED_TELEMETRY_SET_HTTP_PATH_V1, DeploymentHostedTelemetrySetStorageInputV1Schema } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { MachineDeploymentReferencesInputV1Schema, MachineDeploymentReferencesPageV1Schema } from '@happier-dev/protocol/machines/machineReferenceCensusV1';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { createDeploymentEnvironment, updateDeploymentEnvironmentInTx,
    setDeploymentEnvironmentBindingsInTx, setDeploymentEnvironmentTemplateInTx, setDeploymentEnvironmentBackupInTx, setDeploymentHostedTelemetryInTx,
    DeploymentEnvironmentCreationError, deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { linkDeploymentTargetInTx } from '@/app/deployments/deploymentTargetLinkService';
import { unlinkDeploymentTargetInTx, deleteDeploymentEnvironmentInTx } from '@/app/deployments/deploymentDispositionService';
import { setDeploymentEnvironmentControllerInTx } from '@/app/deployments/deploymentControllerService';
import { listDeploymentTargetLinksInTx } from '@/app/deployments/deploymentTargetLinkReadService';
import { DEPLOYMENT_CANCEL_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readBrokerHostedDeploymentTarget, readHostedDeploymentTarget } from '@/app/deployments/hostedDeploymentTargetCheck';
import { readHostedNativePreviewsForRepository } from '@/app/deployments/hostedDeploymentFindPreview';
import { DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, DeploymentHostedTargetReadV1Schema,
    DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, DeploymentBrokerCredentialResultV1Schema,
    DeploymentBrokerInspectionInputV1Schema, DeploymentBrokerOptionsInputV1Schema, SignedPrivateBrokerOperationV1Schema,
    DeploymentTargetHostedOptionsResultV1Schema,
    DeploymentTargetCheckResultV1Schema, DEPLOYMENT_STOP_ACCEPTED_HEADER_V1, DeploymentEnvironmentListHttpResultV1Schema,
    DeploymentEnvironmentListWithArtifactsInputV1Schema, DeploymentEnvironmentListWithArtifactsResultV1Schema,
    DeploymentEnvironmentGetWithArtifactsInputV1Schema, DeploymentEnvironmentGetWithArtifactsResultV1Schema,
    selectDeploymentEnvironmentListPreviewHeadsV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentStageLogsReadInputV1Schema } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, DEPLOYMENT_LOGS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { DeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { readArtifactHeadersForCallerInTx } from '@/app/artifacts/artifactAccessService';
import { sealDeploymentPreviewArtifactRead } from '@/app/deployments/deploymentPreviewArtifactAdmission';
import { createDeploymentInTx, transitionDeploymentInTx } from '@/app/deployments/deploymentService';
import { DeploymentTelemetryAssignmentConflictError } from '@/app/deployments/deploymentPublication';
import { cancelDeploymentPendingInTx, cancelDeploymentPendingOperationInTx } from '@/app/deployments/deploymentPendingService';
import { promoteDeploymentInTx } from '@/app/deployments/deploymentPromotionService';
import { readDeploymentExecutionBindingFromRequest, readDeploymentExecutionEffectFromRequest } from '@/app/deployments/deploymentAcceptedExecution';
import { projectHostedDeploymentBrokerEntryInTx, readDeploymentEnvironmentInTx, readDeploymentReceipt, readDeploymentEnvironmentAccessInTx, readDeploymentApprovalEnvironmentInTx,
    readDeploymentEnvironmentControllerInTx,
    listDeploymentEnvironmentsInTx, listDeploymentReceiptsInTx, readDeploymentReceiptsBatchInTx, readDeploymentMachineReferencesInTx, readDeploymentTelemetryAssignmentsInTx } from '@/app/deployments/deploymentReadService';
import type { Fastify } from '../../types';
import { httpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { registerEnvironmentSecretLaunchAdmissionRoute } from './environmentSecretLaunchAdmissionRoute';
import { registerDeploymentDomainRoutes } from './deploymentDomainRoutes';
import { deploymentNewWorkFeatureGate } from './deploymentFeatureGate';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '../../utils/enableAuthentication';
import { isPresentUserAuthTokenKind, PRESENT_USER_REQUIRED_ERROR } from '../../utils/requirePresentUser';
import { deploymentLinkValidationFailure } from './deploymentValidation';
import { PluginInstallationPublisherProofError, verifyPluginInstallationPublisherHeader } from '@/app/plugins/installations/publisherProof';
import { deploymentFailure } from '@/app/deployments/deploymentAdmission';
import { isSharedMachineServiceWatchRoot } from '@/app/api/socket/machineServiceWatchAccess';
import { DeploymentBrokerGrantCloseV1Schema, SignedDeploymentBrokerGrantMutationV1Schema } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { admitHostedDeploymentGrantMutationInTx } from '@/app/deployments/deploymentHostedOperation';
import { settleDeploymentBrokerGrantCloses } from '@/app/deployments/privateBroker/deploymentBrokerGrantClose';
import type { DeploymentBrokerGrantCloseV1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { finishHostedAnalyticsEnvironmentErasure, type createHostedAnalyticsService } from '@/app/deployments/hostedAnalyticsService';

const environmentParams = z.strictObject({ environmentId: z.string().check(z.minLength(1)) });
const receiptParams = z.extend(environmentParams, { deploymentId: z.string().check(z.minLength(1)) });
const targetParams = z.extend(environmentParams, { targetLinkId: z.string().check(z.minLength(1)) });
const invalid = { ok: false as const, error: 'deployment_invalid' as const };
function responses<T extends z.ZodMiniType>(schema: T) {
    return { 200: schema, 304: z.undefined(), 400: schema, 403: z.union([schema, AccountRouteAuthenticationForbiddenResponseSchema]),
        404: schema, 409: schema, 413: schema, 429: schema, 503: schema };
}
function status(result: { ok: boolean; error?: string }) {
    return result.ok ? 200 : result.error === 'deployment_unavailable' || result.error === 'account_not_found' || result.error === 'team_not_found' ? 404
        : result.error === 'deployment_access_denied' || result.error === 'broker_signer_unavailable'
            || result.error === 'broker_credential_owner_required' || result.error === 'hosted_analytics_not_included'
            || result.error === 'team_authentication_required' ? 403
        : result.error === 'deployment_conflict' || result.error === 'deployment_cancel_too_late' || result.error === 'telemetry_bearer_in_use'
            || result.error === 'deployment_in_progress' || result.error === 'deployment_preview_not_enrolled'
            || result.error === 'deployment_content_unavailable' || result.error === 'deployment_teardown_required'
            || result.error === 'managed_server_limit' ? 409
        : result.error === 'machine_unavailable' || result.error === 'plan_config_unavailable' || result.error === 'broker_operation_unavailable'
            || result.error === 'hosted_analytics_not_configured' || result.error === 'analytics_store_unavailable'
            || result.error === 'hosted_analytics_writes_pending' ? 503
        : result.error === 'hosted_analytics_events_limit' ? 429
        : result.error === 'quota_exceeded' || result.error === 'hosted_ingress_events_limit' ? 413 : 400;
}

function projectTelemetryAssignmentConflict(error: unknown) {
    if (error instanceof DeploymentTelemetryAssignmentConflictError) {
        return { ok: false as const, error: 'telemetry_bearer_in_use' as const };
    }
    throw error;
}

/** Deployment storage and the Home's finite hosted target inspection. */
export function registerDeploymentRoutes(app: Fastify, hostedAnalytics?: Pick<ReturnType<typeof createHostedAnalyticsService>,
    'admitInsightsPageInTx' | 'readInsightsPage'>): void {
    registerDeploymentAppEnrollmentRoute(app);
    registerDeploymentDomainRoutes(app);
    registerDeploymentVersionRoutes(app, status);
    registerDeploymentVersionAnswerRoutes(app);
    app.post(DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: z.union([DeploymentHostedTargetReadV1Schema,
            DeploymentBrokerInspectionInputV1Schema, DeploymentBrokerOptionsInputV1Schema]),
            response: {
                200: z.union([DeploymentTargetCheckResultV1Schema, DeploymentTargetHostedOptionsResultV1Schema]),
                400: ActionExecuteFailureSchema,
                403: z.union([ActionExecuteFailureSchema, AccountRouteAuthenticationForbiddenResponseSchema]),
                404: ActionExecuteFailureSchema, 409: ActionExecuteFailureSchema,
            } },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' });
        if ('brokerCredential' in request.body) return reply.code(400).send({
            ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable',
        });
        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        try {
            const authentication = readTeamOperationAuthenticationFromRequest(request);
            const result = 'brokerInspection' in request.body
                ? await readBrokerHostedDeploymentTarget(request.body, request.userId, authentication, controller.signal)
                : await readHostedDeploymentTarget(request.body, request.userId, request.id, authentication, controller.signal);
            if ('kind' in result || 'options' in result) return reply.code(200).send(result);
            const { errorCode: code, automationNotices, ...failure } = result;
            return reply.code(code === 'deployment_unavailable' || code === 'target_unavailable' ? 404
                : code === 'resource_changed' || code === 'deployment_content_unavailable' || code === 'broker_operation_outcome_uncertain'
                    || code === 'deployment_conflict' ? 409
                : code === 'deployment_access_denied' || code === 'resource_not_found' || code === 'hosted_worker_use_not_allowed'
                    || code === 'broker_signer_unavailable' || code === 'broker_credential_owner_required'
                    || code === 'team_authentication_required' ? 403
                : 400).send({ ...failure, errorCode: code, ...(automationNotices ? { automationNotices: [...automationNotices] } : {}) });
        } finally {
            reply.raw.off('close', abort);
        }
    });
    app.post(DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: z.union([SignedDeploymentBrokerGrantMutationV1Schema, DeploymentBrokerGrantCloseV1Schema, SignedPrivateBrokerOperationV1Schema]),
            response: { 200: DeploymentBrokerCredentialResultV1Schema, 400: ActionExecuteFailureSchema,
                403: z.union([ActionExecuteFailureSchema, AccountRouteAuthenticationForbiddenResponseSchema]),
                404: ActionExecuteFailureSchema, 409: ActionExecuteFailureSchema, 413: ActionExecuteFailureSchema,
                429: ActionExecuteFailureSchema, 503: ActionExecuteFailureSchema } },
    }, async (request, reply) => {
        if (request.validationError) {
            return reply.code(400).send({ ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' });
        }
        const input = 'request' in request.body ? request.body.request : request.body;
        if (input.operation === 'vercel.inspect') return reply.code(400).send({
            ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable',
        });
        if (request.userId !== input.accountId || request.authAuthority !== 'present_user') {
            return reply.code(403).send({ ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' });
        }
        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        try {
            if ('grant' in input) {
                const authentication = readTeamOperationAuthenticationFromRequest(request);
                const admission = await inReadSnapshot(async tx => {
                    const loaded = await loadDeploymentEnvironmentInTx(tx, request.userId, input.homeId, input.grant.environmentId, authentication);
                    return loaded.ok ? await admitHostedDeploymentGrantMutationInTx(tx, request.userId, input, loaded) : loaded;
                });
                if (!admission.ok) return reply.code(status(admission)).send({ ...admission, errorCode: admission.error });
            }
            const result = await submitPrivateBrokerRequest(DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, request.body,
                DeploymentBrokerCredentialResultV1Schema, controller.signal);
            if (!result.ok) return reply.code(result.errorCode === 'broker_signer_unavailable' ? 403 : 409).send(result);
            return reply.code(200).send(result);
        } finally {
            reply.raw.off('close', abort);
        }
    });
    app.post('/v1/deployments/machines/:machineId/telemetry-assignments', {
        preHandler: app.authenticate, attachValidation: true,
        schema: { params: z.strictObject({ machineId: z.string().check(z.minLength(1)) }),
            body: DeploymentTelemetryAssignmentsInputV1Schema,
            response: responses(z.union([DeploymentTelemetryAssignmentsV1Schema, DeploymentActionFailureV1Schema])) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const denied = { ok: false as const, error: 'deployment_access_denied' as const };
        try {
            const publisher = await verifyPluginInstallationPublisherHeader({ accountId: request.userId,
                request, path: request.url, required: true });
            if (!publisher || publisher.machineId !== request.params.machineId) return reply.code(403).send(denied);
        } catch (error) {
            if (error instanceof PluginInstallationPublisherProofError) {
                return reply.code(403).send(deploymentFailure('deployment_access_denied', {
                    phase: `deployment.publisher_proof.${error.code}`, causeKind: 'access_denied',
                }));
            }
            throw error;
        }
        return reply.send(await inReadSnapshot(tx => readDeploymentTelemetryAssignmentsInTx(tx, request.params.machineId)));
    });
    app.get('/v1/deployments/domains', { onSend: httpEntityTagOnSend,
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { querystring: z.pipe(z.looseObject({
            limit: z.optional(z.coerce.number().check(z.int(), z.positive())),
            domainIds: z.optional(z.pipe(z.union([z.string(), z.array(z.string())]),
                z.transform(value => typeof value === 'string' ? [value] : value))),
        }), inputs['deployments.domains.page']), response: responses(outputs['deployments.domains.page']) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const result = await inReadSnapshot(tx => listDeploymentDomainPageInTx(tx, request.userId, request.query,
            readTeamOperationAuthenticationFromRequest(request)));
        return reply.code(status(result)).send(result);
    });
    app.get('/v1/deployments/data-services', { onSend: httpEntityTagOnSend,
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { querystring: z.extend(inputs['deployments.data.page'], {
            limit: z.optional(z.coerce.number().check(z.int(), z.positive())),
        }), response: responses(outputs['deployments.data.page']) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const result = await inReadSnapshot(tx => listDeploymentDataPageInTx(tx, request.userId, request.query,
            readTeamOperationAuthenticationFromRequest(request)));
        return reply.code(status(result)).send(result);
    });

    registerEnvironmentSecretLaunchAdmissionRoute(app);
    app.post('/v1/deployments/environments/:environmentId/delete', {
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: inputs['deployments.environments.delete'],
            response: responses(outputs['deployments.environments.delete']) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId) return reply.code(400).send(invalid);
        // Disposition locks the exact Environment before admission and revision checks.
        // Terminal Account publication must see concurrent cursor updates, not an old snapshot.
        const grantCloses: DeploymentBrokerGrantCloseV1[] = [];
        const result = await inTx(tx => {
            grantCloses.length = 0;
            return deleteDeploymentEnvironmentInTx(tx, request.userId, request.body,
                readTeamOperationAuthenticationFromRequest(request), app.forwardManagedPluginWebhookToMachine, grantCloses);
        }, { isolationLevel: 'ReadCommitted' });
        // The committed removal answers with its unacknowledged grant closes. A pending Analytics erasure keeps its
        // stored marker, which the retention sweep finishes.
        const settled = result.ok ? await settleDeploymentBrokerGrantCloses(result, grantCloses) : result;
        if (settled.ok) await finishHostedAnalyticsEnvironmentErasure(settled.environmentId, process.env);
        return reply.code(status(settled)).send(settled);
    });
    app.post('/v1/deployments/environments/:environmentId/targets/:targetLinkId/unlink', {
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: targetParams, body: inputs['deployments.targets.unlink'],
            response: responses(outputs['deployments.targets.unlink']) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId
            || request.params.targetLinkId !== request.body.targetLinkId) return reply.code(400).send(invalid);
        const grantCloses: DeploymentBrokerGrantCloseV1[] = [];
        const result = await inTx(tx => {
            grantCloses.length = 0;
            return unlinkDeploymentTargetInTx(tx, request.userId, request.body,
                readTeamOperationAuthenticationFromRequest(request), grantCloses);
        }, { isolationLevel: 'ReadCommitted' });
        const settled = result.ok ? await settleDeploymentBrokerGrantCloses(result, grantCloses) : result;
        return reply.code(status(settled)).send(settled);
    });
    app.post(DEPLOYMENT_PENDING_OPERATION_CANCEL_HTTP_PATH_V1, {
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { body: ActionOperationAddressV1Schema,
            response: responses(z.union([ActionOperationCancelV1ResponseSchema, DeploymentActionFailureV1Schema])) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const binding = readDeploymentExecutionBindingFromRequest(request);
        const result = await inTx(tx => cancelDeploymentPendingOperationInTx(tx, request.userId, request.body, binding ?? undefined,
            readTeamOperationAuthenticationFromRequest(request)), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code('kind' in result ? 200 : status(result)).send(result);
    });
    app.post('/v1/deployments/environments/:environmentId/pending/cancel', {
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentPendingCancelInputV1Schema,
            response: responses(DeploymentEnvironmentCreateResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId) return reply.code(400).send(invalid);
        const binding = readDeploymentExecutionBindingFromRequest(request);
        const result = await inTx(tx => cancelDeploymentPendingInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request), binding ?? undefined), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments/access', { preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { body: DeploymentEnvironmentAccessInputV1Schema, response: responses(DeploymentEnvironmentAccessResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const watch = request.body.bindServiceWatch ? readDeploymentExecutionBindingFromRequest(request) : null;
        if (request.body.bindServiceWatch && (!watch || !isSharedMachineServiceWatchRoot(watch) || request.body.includeTelemetryRoute))
            return reply.code(403).send(deploymentFailure('deployment_access_denied'));
        const { result, scope } = await inReadSnapshot(async tx => {
            const scope: { environmentId: string; projectSourceId: string }[] = [];
            const result = await readDeploymentEnvironmentAccessInTx(tx, request.userId, request.body,
                readTeamOperationAuthenticationFromRequest(request), watch
                    ? (environmentId, projectSourceId) => scope.push({ environmentId, projectSourceId }) : undefined);
            return { result, scope };
        });
        if (watch && result.ok && !await app.bindMachineServiceWatchAccess?.(watch, scope)) {
            const failure = deploymentFailure('deployment_unavailable', { phase: 'deployment.environment.access.watch', causeKind: 'binding_missing' });
            return reply.code(status(failure)).send(failure);
        }
        return reply.code(status(result)).send(result);
    });
    // A scoped CI token needs this one content-free routing read before it seals
    // its deploy target; the read service applies the token's exact Environment grant.
    app.get(DEPLOYMENT_ENVIRONMENT_CONTROLLER_HTTP_PATH_TEMPLATE_V1, { preHandler: app.authenticate,
        config: { allowApiToken: true, allowScopedApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, querystring: DeploymentEnvironmentControllerInputV1Schema,
            response: responses(DeploymentEnvironmentControllerResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const result = await inReadSnapshot(tx => readDeploymentEnvironmentControllerInTx(tx, request.userId,
            { ...request.query, ...request.params }, readTeamOperationAuthenticationFromRequest(request),
            request.apiTokenPrincipal?.grant));
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/targets/list', { preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { body: DeploymentTargetLinksListInputV1Schema, response: responses(DeploymentTargetLinksListResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(deploymentLinkValidationFailure(
            'target_link.provider_links_read', request.validationError.validation, DeploymentTargetLinksListInputV1Schema.shape));
        const result = await inReadSnapshot(tx => listDeploymentTargetLinksInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request)));
        return reply.code(status(result)).send(result);
    });
    app.get('/v1/deployments/machine-references', { onSend: httpEntityTagOnSend, preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { querystring: MachineDeploymentReferencesInputV1Schema,
            response: responses(z.union([MachineDeploymentReferencesPageV1Schema, DeploymentActionFailureV1Schema])) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const result = await inReadSnapshot(tx => readDeploymentMachineReferencesInTx(tx, request.userId, request.query,
            readTeamOperationAuthenticationFromRequest(request)));
        return reply.code('ok' in result ? status(result) : 200).send(result);
    });
    app.patch('/v1/deployments/environments/:environmentId', {
        preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentEnvironmentUpdateStorageInputV1Schema,
            response: responses(outputs['deployments.environments.update']) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId) return reply.code(400).send(invalid);
        const execution = readDeploymentExecutionEffectFromRequest(request);
        const result = await inTx(tx => updateDeploymentEnvironmentInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request), 'environment', undefined, undefined,
            execution?.binding), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments/:environmentId/controller', {
        preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: inputs['deployments.environments.controller.set'],
            response: responses(outputs['deployments.environments.controller.set']) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId) return reply.code(400).send(invalid);
        const result = await inTx(tx => setDeploymentEnvironmentControllerInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request)), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(result)).send(result);
    });
    app.post(DEPLOYMENT_HOSTED_TELEMETRY_SET_HTTP_PATH_V1, {
        preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentHostedTelemetrySetStorageInputV1Schema,
            response: responses(outputs[DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1]) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId) return reply.code(400).send(invalid);
        const result = await inTx(tx => setDeploymentHostedTelemetryInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request)), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(result)).send(result);
    });
    app.post(DEPLOYMENT_HOSTED_BUILD_LOG_READ_HTTP_TRANSPORT_V1.path, {
        preHandler: app.authenticate, attachValidation: true,
        schema: { params: receiptParams, body: DeploymentStageLogsReadInputV1Schema,
            response: responses(z.union([outputs[DEPLOYMENT_LOGS_READ_ACTION_ID_V1], ActionExecuteFailureSchema])) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId
            || request.params.deploymentId !== request.body.deploymentId) return reply.code(400).send(invalid);
        const result = await readHostedDeploymentBuildLogs(request.userId, readTeamOperationAuthenticationFromRequest(request),
            request.body, request.id, createRequestAbortSignal(reply));
        return reply.code(status(result)).send(result);
    });
    app.get(DEPLOYMENT_HOSTED_VARIABLES_READ_HTTP_TRANSPORT_V1.path, {
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: targetParams, querystring: z.strictObject({
            serverId: inputs['deployments.observation.get'].shape.serverId, variables: z.literal('true'),
        }), response: responses(outputs['deployments.observation.get']) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const result = await readHostedDeploymentVariables(request.userId, readTeamOperationAuthenticationFromRequest(request), {
            ...request.params, serverId: request.query.serverId,
        }, createRequestAbortSignal(reply));
        return reply.code(status(result)).send(result);
    });
    app.post(DEPLOYMENT_HOSTED_VARIABLES_READ_HTTP_TRANSPORT_V1.path, {
        preHandler: app.authenticate, attachValidation: true,
        schema: { params: targetParams, body: DeploymentHostedBrokerVariablesReadInputV1Schema,
            response: responses(outputs['deployments.observation.get']) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId
            || request.params.targetLinkId !== request.body.targetLinkId) return reply.code(400).send(invalid);
        const result = await readHostedDeploymentVariables(request.userId, readTeamOperationAuthenticationFromRequest(request),
            request.body, createRequestAbortSignal(reply));
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments/:environmentId/bindings', {
        preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: z.union([DeploymentBindingsSetStorageInputV1Schema, DeploymentHostedBindingsSetStorageInputV1Schema]),
            response: responses(outputs['deployments.bindings.set']) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId) return reply.code(400).send(invalid);
        const authentication = readTeamOperationAuthenticationFromRequest(request);
        const input = request.body;
        if ('variables' in input || 'broker' in input) {
            // A disconnected App can reopen the consumed operation after the Home finishes it.
            const result = await setHostedDeploymentVariables(request.userId, authentication, input);
            return reply.code(status(result)).send(result);
        }
        // The Environment lock and revision CAS serialize this write, independently of Account publication.
        const result = await inTx(tx => setDeploymentEnvironmentBindingsInTx(tx, request.userId, input,
            authentication, readDeploymentExecutionBindingFromRequest(request) ?? undefined), {
                isolationLevel: deploymentWriteIsolationLevel(),
            }).catch(projectTelemetryAssignmentConflict);
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments/:environmentId/template', {
        preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentEnvironmentTemplateSetInputV1Schema,
            response: responses(outputs['deployments.environments.update']) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId) return reply.code(400).send(invalid);
        const result = await inTx(tx => setDeploymentEnvironmentTemplateInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request)), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments/:environmentId/backup', {
        preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentEnvironmentBackupSetInputV1Schema,
            response: responses(outputs['deployments.environments.update']) },
    }, async (request, reply) => {
        if (request.validationError || request.params.environmentId !== request.body.environmentId) return reply.code(400).send(invalid);
        const result = await inTx(tx => setDeploymentEnvironmentBackupInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request)), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments', { preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { body: DeploymentEnvironmentCreateAdmissionInputV1Schema, response: responses(outputs['deployments.environments.create']) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const result = await createDeploymentEnvironment(request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request)).catch((error: unknown) => {
                if (error instanceof DeploymentEnvironmentCreationError) return error.failure;
                throw error;
            });
        return reply.code(status(result)).send(result);
    });
    app.get('/v1/deployments/environments', { onSend: httpEntityTagOnSend, preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { querystring: z.pipe(z.looseObject({
            limit: z.optional(z.coerce.number().check(z.int(), z.positive())),
            includeDeleted: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
            includeTotal: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
            includeNativePreviewAvailability: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
            includeNativePreviewCandidates: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
            includeArtifacts: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
            dataTargetLinks: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
            environmentIds: z.optional(z.pipe(z.union([z.string(), z.array(z.string())]),
                z.transform(value => typeof value === 'string' ? [value] : value))),
            previewPullRequestIds: z.optional(z.pipe(z.union([z.string(), z.array(z.string())]),
                z.transform(value => typeof value === 'string' ? [value] : value))),
            previewRepository: z.optional(z.pipe(z.string(), z.transform(value => {
                try { return JSON.parse(value) as unknown; } catch { return null; }
            }))),
            findPreview: z.optional(z.pipe(z.string(), z.transform(value => {
                try { return JSON.parse(value) as unknown; } catch { return null; }
            }))),
        }), DeploymentEnvironmentListWithArtifactsInputV1Schema),
        response: responses(z.union([DeploymentEnvironmentListHttpResultV1Schema, DeploymentEnvironmentListWithArtifactsResultV1Schema])) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const { includeArtifacts, ...input } = request.query;
        if ((includeArtifacts || input.projection === 'insights') && (!isPresentUserAuthTokenKind(request.authTokenKind)
            || request.externalActionExecutionAuthorized)) {
            return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
        }
        const readPage = (tx: Tx) => listDeploymentEnvironmentsInTx(tx, request.userId, input,
            readTeamOperationAuthenticationFromRequest(request), includeArtifacts);
        if (input.projection === 'insights') {
            const { page, partitions } = await inReadSnapshot(async tx => {
                const page = await readPage(tx);
                const partitions = page.ok ? await hostedAnalytics?.admitInsightsPageInTx(tx, page.items) : undefined;
                return { page, partitions };
            });
            if (!page.ok) return reply.code(status(page)).send(page);
            const counts = partitions ? await hostedAnalytics?.readInsightsPage(partitions, createRequestAbortSignal(reply)) : undefined;
            return reply.code(200).send({ ...page, items: page.items.map(item => ({
                ...item,
                insights: {
                    product: counts?.get(item.id) ?? { status: 'unavailable' as const },
                    errors: { status: 'unavailable' as const },
                    regression: null,
                },
            })) });
        }
        const previewSignal = input.projection === 'findPreview' && input.machineId === undefined
            && input.previewRepository && input.findPreview ? createRequestAbortSignal(reply) : undefined;
        const result = await inReadSnapshot(async tx => {
            const page = await readPage(tx);
            const binding = request.externalActionExecutionAuthorizationBinding;
            if (!page.ok || input.projection !== 'previewHead' || binding?.actionId !== DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1) {
                return page;
            }
            const selected = selectDeploymentEnvironmentListPreviewHeadsV1(page);
            const receiptIds = [...new Set(selected.map(({ serving }) => serving.contentArtifactId))];
            const receiptReads = receiptIds.length === 0 ? [] : await readArtifactHeadersForCallerInTx(tx, {
                actorAccountId: request.userId, artifactIds: receiptIds,
            });
            const readableReceipts = new Set(receiptReads.filter(({ read }) => read.ok).map(({ artifactId }) => artifactId));
            const refs = new Map<string, DeploymentArtifactContentReferenceV1>(selected.flatMap(({ child, serving }) => readableReceipts.has(serving.contentArtifactId)
                ? [[child.contentArtifactId, child] as const, [serving.contentArtifactId, serving] as const] : []));
            return { ...page, previewArtifactReadAdmissions: [...refs.values()].map(ref => sealDeploymentPreviewArtifactRead(binding, ref)) };
        });
        if (result.ok && previewSignal && !previewSignal.aborted && input.previewRepository && input.findPreview) {
            const preview = await readHostedNativePreviewsForRepository({
                serverId: input.serverId,
                ...(input.projectSourceId ? { projectSourceId: input.projectSourceId } : {}),
                repository: input.previewRepository,
                findPreview: input.findPreview,
                includeNativePreviewCandidates: input.includeNativePreviewCandidates,
                requesterAccountId: request.userId,
                requestId: request.id,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                signal: previewSignal,
            });
            return reply.code(200).send({ ...result, ...preview });
        }
        return reply.code(status(result)).send(result);
    });
    app.get('/v1/deployments/environments/:environmentId', { onSend: httpEntityTagOnSend, preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, querystring: z.pipe(z.looseObject({
            includeRetainedTargetLinkCleanup: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
            includeArtifacts: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
            includeHostedBrokerEntry: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
        }), z.union([z.omit(DeploymentEnvironmentGetWithArtifactsInputV1Schema, { environmentId: true }),
            z.omit(DeploymentApprovalEnvironmentInputV1Schema, { environmentId: true })])),
            response: responses(z.union([outputs['deployments.environments.get'],
                DeploymentEnvironmentGetWithArtifactsResultV1Schema, DeploymentApprovalEnvironmentResultV1Schema])) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(deploymentLinkValidationFailure(
            'target_link.environment_read', request.validationError.validation, inputs['deployments.environments.get'].shape));
        const { includeArtifacts, includeHostedBrokerEntry, ...query } = 'projection' in request.query
            ? { includeArtifacts: undefined, includeHostedBrokerEntry: undefined, ...request.query } : request.query;
        if (includeArtifacts && (!isPresentUserAuthTokenKind(request.authTokenKind)
            || request.externalActionExecutionAuthorized)) {
            return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
        }
        const input = { ...query, ...request.params };
        if ('projection' in input) {
            const binding = request.externalActionExecutionAuthorizationBinding;
            const admittedEnvironmentId = binding && isDeploymentApprovalMetadataPreparationActionIdV1(binding.actionId)
                ? binding.environmentId : undefined;
            const result = await inReadSnapshot(tx => readDeploymentApprovalEnvironmentInTx(tx, request.userId, input,
                readTeamOperationAuthenticationFromRequest(request), admittedEnvironmentId));
            return reply.code(status(result)).send(result);
        }
        const result = await inReadSnapshot(tx => readDeploymentEnvironmentInTx(tx, request.userId, input,
            readTeamOperationAuthenticationFromRequest(request), request.externalActionAcceptedDeploymentRead,
            request.externalActionRegistryAppUpdateRead, includeArtifacts, includeHostedBrokerEntry));
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments/:environmentId/targets', { preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentTargetLinkStorageInputV1Schema, response: responses(outputs['deployments.targets.link']) },
    }, async (request, reply) => {
        if (request.validationError || request.body.environmentId !== request.params.environmentId) return reply.code(400).send(deploymentLinkValidationFailure(
            'target_link.associate', request.validationError ? request.validationError.validation
                : [{ instancePath: '/environmentId', keyword: 'path_mismatch' }],
            { ...DeploymentTargetLinkInputV1Schema.shape, ...DeploymentHostedTargetLinkInputV1Schema.shape }));
        const result = await inTx(async tx => {
            const authentication = readTeamOperationAuthenticationFromRequest(request);
            if (!('hostedProvider' in request.body)) return linkDeploymentTargetInTx(tx, request.userId, request.body, authentication);
            const { includeHostedBrokerEntry, ...input } = request.body;
            const linked = await linkDeploymentTargetInTx(tx, request.userId, input, authentication);
            if (!linked.ok || !includeHostedBrokerEntry || request.externalActionExecutionAuthorized) return linked;
            const hostedBrokerEntry = await projectHostedDeploymentBrokerEntryInTx(tx, request.userId, authentication,
                input.hostedProvider.v.credentialPrincipal);
            return hostedBrokerEntry ? { ...linked, hostedBrokerEntry } : linked;
        }, { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments/:environmentId/deploy', { preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentDeployStorageInputV1Schema, response: responses(DeploymentReceiptResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError || request.body.environmentId !== request.params.environmentId) return reply.code(400).send(invalid);
        const execution = readDeploymentExecutionEffectFromRequest(request);
        const result = await inTx(tx => createDeploymentInTx(tx, request.userId, request.body, 'deploy',
            readTeamOperationAuthenticationFromRequest(request), execution?.binding, undefined, execution?.reviewedChild,
            request.headers.accept === DEPLOYMENT_VISITOR_VERSION_ADMISSION_PROJECTION_V1), {
                isolationLevel: deploymentWriteIsolationLevel(request.body.hostedCredential !== undefined),
            });
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments/:environmentId/teardown', { preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentTeardownActionAdmissionInputV1Schema, response: responses(outputs['deployments.teardown']) },
    }, async (request, reply) => {
        if (request.validationError || request.body.environmentId !== request.params.environmentId) return reply.code(400).send(invalid);
        // Receipt admission and explicit detach own the Environment row lock and revision CAS.
        // A Serializable snapshot also conflicts with unrelated Account cursor publication.
        const grantCloses: DeploymentBrokerGrantCloseV1[] = [];
        const result = await inTx(async tx => {
            grantCloses.length = 0;
            if ('nothingDeployed' in request.body) {
                const removed = await deleteDeploymentEnvironmentInTx(tx, request.userId, {
                    serverId: request.body.serverId, environmentId: request.body.environmentId,
                    expectedRevision: request.body.expectedRevision, requestKey: request.body.requestKey,
                    teardownDeploymentIds: [],
                }, readTeamOperationAuthenticationFromRequest(request), app.forwardManagedPluginWebhookToMachine, grantCloses);
                return removed.ok ? { ok: true as const, environmentId: removed.environmentId, revision: removed.revision,
                    nothingDeployed: true as const, environmentRemoved: true as const } : removed;
            }
            return 'detachKeepRunning' in request.body
                ? unlinkDeploymentTargetInTx(tx, request.userId, request.body, readTeamOperationAuthenticationFromRequest(request), grantCloses)
                : createDeploymentInTx(tx, request.userId, request.body, 'teardown',
                    readTeamOperationAuthenticationFromRequest(request), readDeploymentExecutionBindingFromRequest(request) ?? undefined);
        },
            { isolationLevel: 'ReadCommitted' });
        const settled = result.ok ? await settleDeploymentBrokerGrantCloses(result, grantCloses) : result;
        if (settled.ok && 'nothingDeployed' in settled && settled.nothingDeployed) {
            await finishHostedAnalyticsEnvironmentErasure(settled.environmentId, process.env);
        }
        return reply.code(status(settled)).send(settled);
    });
    app.post('/v1/deployments/environments/:environmentId/rollback', { preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentRollbackStorageInputV1Schema, response: responses(DeploymentReceiptResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError || request.body.environmentId !== request.params.environmentId) return reply.code(400).send(invalid);
        const execution = readDeploymentExecutionEffectFromRequest(request);
        const result = await inTx(tx => createDeploymentInTx(tx, request.userId, request.body, 'rollback',
            readTeamOperationAuthenticationFromRequest(request), execution?.binding, undefined, execution?.reviewedChild,
            request.headers.accept === DEPLOYMENT_VISITOR_VERSION_ADMISSION_PROJECTION_V1), {
                // The Environment row lock and revision CAS own receipt exclusion, as for deploy.
                // A Serializable snapshot conflicts with unrelated Account cursor publication.
                isolationLevel: deploymentWriteIsolationLevel(request.body.hostedCredential !== undefined),
            });
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments/:environmentId/promote', { preHandler: [app.authenticate, deploymentNewWorkFeatureGate], config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams, body: DeploymentPromoteAdmissionInputV1Schema, response: responses(DeploymentReceiptResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError || request.body.environmentId !== request.params.environmentId) return reply.code(400).send(invalid);
        const result = await inTx(tx => promoteDeploymentInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request), readDeploymentExecutionBindingFromRequest(request) ?? undefined,
            request.headers.accept === DEPLOYMENT_VISITOR_VERSION_ADMISSION_PROJECTION_V1), { isolationLevel: deploymentWriteIsolationLevel() });
        return reply.code(status(result)).send(result);
    });
    app.post('/v1/deployments/environments/:environmentId/deployments/:deploymentId/transitions', {
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: receiptParams, body: z.union([DeploymentTransitionInputV1Schema, DeploymentCancelTransitionInputV1Schema]),
            response: responses(DeploymentCancelResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError || request.body.environmentId !== request.params.environmentId
            || request.body.deploymentId !== request.params.deploymentId) return reply.code(400).send(invalid);
        // The Environment row, receipt CAS and Artifact owner serialize this write;
        // an earlier Serializable snapshot would conflict with unrelated Account cursor publication.
        const binding = readDeploymentExecutionBindingFromRequest(request) ?? undefined;
        const { result, stopAccepted } = await inTx(async tx => {
            let stopAccepted = false;
            const result = await transitionDeploymentInTx(tx, request.userId, request.body,
                readTeamOperationAuthenticationFromRequest(request), binding,
                () => { stopAccepted = true; }, app.forwardManagedPluginWebhookToMachine);
            return { result, stopAccepted };
        }, { isolationLevel: 'ReadCommitted' }).catch(error => ({
            result: projectTelemetryAssignmentConflict(error), stopAccepted: false,
        }));
        if (binding?.actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1 && stopAccepted && result.ok)
            reply.header(DEPLOYMENT_STOP_ACCEPTED_HEADER_V1, '1');
        // The committed removal answers as committed; a pending Analytics erasure keeps its stored marker,
        // which the retention sweep finishes, as for delete and empty-history teardown.
        if (result.ok && 'environmentRemoved' in result && result.environmentRemoved) {
            await finishHostedAnalyticsEnvironmentErasure(result.environmentId, process.env);
        }
        return reply.code(status(result)).send(result);
    });
    app.post(DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1, {
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { body: DeploymentReceiptReadBatchInputV1Schema, response: responses(DeploymentReceiptReadBatchResultV1Schema) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const result = await inReadSnapshot(tx => readDeploymentReceiptsBatchInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request)));
        return reply.code(status(result)).send(result);
    });
    app.get('/v1/deployments/environments/:environmentId/deployments', { onSend: httpEntityTagOnSend, preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: environmentParams,
            querystring: z.extend(z.omit(inputs['deployments.receipts.list'], { environmentId: true, limit: true, inProgressOnly: true,
                attemptsOnly: true, requestedAtFromMs: true, requestedAtToMs: true }), {
                limit: z.optional(z.coerce.number().check(z.int(), z.positive())),
                requestedAtFromMs: z.optional(z.pipe(z.coerce.number(), DeploymentTimestampV1Schema)),
                requestedAtToMs: z.optional(z.pipe(z.coerce.number(), DeploymentTimestampV1Schema)),
                inProgressOnly: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
                attemptsOnly: z.optional(z.pipe(z.literal('true'), z.transform(() => true as const))),
            }), response: responses(outputs['deployments.receipts.list']) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const result = await inReadSnapshot(tx => listDeploymentReceiptsInTx(tx, request.userId, { ...request.query, ...request.params },
            readTeamOperationAuthenticationFromRequest(request), request.externalActionAcceptedDeploymentRead));
        return reply.code(status(result)).send(result);
    });
    app.get('/v1/deployments/environments/:environmentId/deployments/:deploymentId', { onSend: httpEntityTagOnSend,
        preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: receiptParams, querystring: z.omit(inputs['deployments.receipts.get'], { environmentId: true, deploymentId: true }),
            response: responses(outputs['deployments.receipts.get']) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const result = await readDeploymentReceipt(request.userId, { ...request.query, ...request.params },
            readTeamOperationAuthenticationFromRequest(request), request.externalActionAcceptedDeploymentRead,
            { id: request.id, abortSignal: () => createRequestAbortSignal(reply) });
        return reply.code(status(result)).send(result);
    });
    app.get('/v1/deployments/receipts/:deploymentId', { onSend: httpEntityTagOnSend, preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true,
        schema: { params: z.pick(receiptParams, { deploymentId: true }),
            querystring: z.extend(z.omit(inputs['deployments.receipts.get'], { environmentId: true, deploymentId: true }), {
                environmentId: z.optional(environmentParams.shape.environmentId),
            }), response: responses(outputs['deployments.receipts.get']) },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send(invalid);
        const result = await readDeploymentReceipt(request.userId, { ...request.query, ...request.params },
            readTeamOperationAuthenticationFromRequest(request), request.externalActionAcceptedDeploymentRead,
            { id: request.id, abortSignal: () => createRequestAbortSignal(reply) });
        return reply.code(status(result)).send(result);
    });
}
