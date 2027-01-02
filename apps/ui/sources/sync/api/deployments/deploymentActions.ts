import { signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { BROKER_BUILD_LOG_ANSWER_KIND_V1, BrokerBuildLogReadSuccessV1Schema, computeBrokerBuildLogAnswerBindingV1,
    createBrokerBuildLogSealContextV1, createBrokerBuildLogSigningInputV1,
    type DeploymentHostedBuildLogHttpInputV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { openBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { DeploymentLogsReadSuccessV1Schema, DeploymentStageLogsReadInputV1Schema } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { readProjectSourceRepositoryIdentityV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { DeploymentEnvironmentCreateInputV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentCreateV1';
import { DeploymentTargetLinkProviderContentV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { applyEnvironmentSecretBindingsPatchV1, captureDeploymentBindingSavedSecretRevisionsV1, keepsAuthoredDeploymentVariableBindingV1, type DeploymentBindingsPatchInputV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import { readSavedSecretContentsInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DeploymentBrokerVariablesInputV1Schema, DeploymentBrokerVariablesSealedInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBrokerVariablesV1';
import { readInitiatingActionCallerV1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { resolveDeploymentBrokerPreviewRows } from './deploymentBrokerPreview';
import { ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectHostedDeploymentInspectionOperands } from '@happier-dev/protocol/deployments/deploymentTargetInspectionV1';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';
import { deriveDeploymentTargetLinkIdV1, DeploymentHostedStopIntentV1Schema, projectHostedDeploymentOperationV1, projectHostedDeploymentRoleAddressV1, projectHostedDeploymentSourceIntentV1, type HostedDeploymentBrokerEntryV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { createDeploymentSecretsSavedForRefusalV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { prepareInstalledBrokerPress, sealInstalledBrokerOperand, signInstalledDeploymentTargetClaim, withInstalledBrokerJobSigningSeed, verifyInstalledDeploymentTargetClaim, type InstalledBrokerJobAuthority, type SelectedBrokerEntry } from '@/sync/ops/actions/actionAccountAutomationArming';
import { createBoundUiConnectedAccountBroker, resolveUiDeploymentBrokerCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { openOwnedDeploymentSavedSecretBrokerEntry, readHostedDeploymentSavedSecretCustody, readOwnedDeploymentSavedSecretBrokerEntry } from '@/sync/ops/settings/deploymentSavedSecretBroker';
import type { ArtifactHttpReadV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { DeploymentObservationGetInputV1Schema, DeploymentEnvironmentListInputV1Schema, DeploymentEnvironmentListResultV1Schema, DeploymentEnvironmentListWithArtifactsInputV1Schema,
    DeploymentEnvironmentListWithArtifactsResultV1Schema,
    DeploymentInvalidV1Schema, DeploymentTeardownEnvironmentPartialDetailsV1Schema,
    DeploymentEnvironmentGetWithArtifactsInputV1Schema,
    DeploymentEnvironmentGetWithArtifactsResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { resolveDeploymentHomeHttpTransportV1, DEPLOYMENT_HOSTED_VARIABLES_READ_HTTP_TRANSPORT_V1, DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, DeploymentTargetCheckResultV1Schema, DeploymentActionInputSchemasV1, DeploymentActionOutputSchemasV1, DeploymentTargetLinksListResultV1Schema, readDeploymentActionOperationRequestIdV1, isDeploymentEnvironmentPlacementActionV1, resolveDeploymentEnvironmentExecutionPlacementV1, resolveDeploymentPreviewExecutionMachineIdV1, isDeploymentCatalogCreateApplyV1, isDeploymentPreviewActionOperationBypassV1, DeploymentEnvironmentGetResultV1Schema, DeploymentReceiptGetResultV1Schema, DeploymentCancelInputV1Schema, DeploymentCancelTransitionInputV1Schema, DeploymentHostedDeployAdmissionInputV1Schema, DeploymentHostedRollbackAdmissionInputV1Schema, canRecordDeploymentStopWithoutControllerV1, DeploymentEnvironmentCreatePreviewV1Schema, DeploymentTargetLinkStorageInputV1Schema, type DeploymentActionInputV1, type DeploymentActionOutputV1, type DeploymentEnvironmentCreateInputV1, type DeploymentEnvironmentCreateIntentInputV1, type DeploymentHostedTargetLinkInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_LOGS_READ_ACTION_ID_V1, DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1, DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1, DEPLOYMENT_CANCEL_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1, DEPLOYMENT_DATA_SIZE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1, DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1, DEPLOYMENT_PUBLISH_PREPARE_ACTION_ID_V1, DEPLOYMENT_SUGGESTIONS_CATALOG_ACTION_ID_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, isDeploymentActionIdV1, isDeploymentReadActionIdV1, isDeploymentRolloutActionIdV1, isDeploymentTargetLinkActionIdV1, type DeploymentTransportActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { DeploymentHostedBindingsSetStorageInputV1Schema, DeploymentHostedBrokerVariablesReadInputV1Schema,
    DeploymentEnvironmentUpdateStorageInputV1Schema, type DeploymentHostedBindingsSetStorageInputV1, type DeploymentEnvironmentUpdateStorageInputV1 } from '@happier-dev/protocol/deployments/deploymentStorageInputsV1';
import { DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1, DEPLOYMENT_TEARDOWN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentHostedTelemetrySetStorageInputV1Schema,
    isDeploymentEnvironmentContentTelemetryV1, withDeploymentHostedEventsV1, withDeploymentPosthogProjectV1, type DeploymentEnvironmentTelemetrySetInputV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { ActionExecuteFailureSchema, isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { admitDeploymentRepositoryCaptureWorkspaceV1, DeploymentTemplateInstantiateResultV1Schema, DeploymentMoveToRepositoryResultV1Schema, resolveDeploymentMoveToRepositoryExecutionMachineIdV1, type DeploymentTemplateInstantiateInputV1, type DeploymentMoveToRepositoryInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentTemplateInstantiationPartialV1, resolveDeploymentTemplateExecutionMachineIdV1 } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import { DeploymentReceiptAcceptedResultV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptResultV1';
import { DeploymentTeardownStepV1Schema } from '@happier-dev/protocol/deployments/deploymentTeardownRequestV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecs';
import { admitPresentUserConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { executeOriginalAccountMachineAction, projectPortableActionHomeInput, type ResendRolloutRequest } from '@/sync/api/externalActionAccountTransport';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import { homeDomainActionFailureFromDomainFailure, homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { artifactSavedByFromActionContextV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { captureLazyActionAccountContext, withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { hasDeploymentArtifactContentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { readDeploymentEnvironmentArtifactV1, resolveDeploymentBackupConfigurePlacementV1, withDeploymentEnvironmentRecipientDeliveryV1 } from '@happier-dev/deployments';
import { createUiDeploymentContentRecipientPorts } from './deploymentContentRecipients';
import * as z from 'zod/mini';
import { projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { randomUUID } from '@/platform/randomUUID';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { encodeBase64 } from '@/encryption/base64';
import { observeActionOperationByRequestId } from '@/sync/domains/actionOperations/observeActionOperationByRequestId';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { ProjectAccountWorkspaceRefKeyV1 } from '@happier-dev/protocol/projects/workspaceRefKeyV1';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { DeploymentPrepareResultV1Schema, type DeploymentPrepareInputV1 } from '@happier-dev/protocol/deployments/deploymentPreparationV1';
import { projectDeploymentCancellationConsequenceV1, readDeploymentReceiptActionFactsV1 } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol/v1';
import { checkDeploymentTargetV1, listDeploymentTargetsFromManifestsV1, projectDeploymentSuggestionTargetsV1 } from '@happier-dev/deployments';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { completeActionResult } from '@happier-dev/protocol/actions/actionExecutor';
import { DeploySuggestionCatalogV1AnswerSchema } from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';
import { createUiAccountAction } from '@/sync/ops/actions/accountActionDeps';
import { createProjectSourceActionDeps } from '@/sync/api/projects/projectSourceActions';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { preparePrivateBrokerDeploymentEffect, preparePrivateBrokerOperation, type PrivateBrokerOperationIntent, type ReviewedPrivateBrokerSource } from '@/sync/ops/actions/actionAccountAutomationArming';
import { isPrivateBrokerCredentialResourceId, type DeploymentHostedCredentialPinV1 } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import type { BrokerEventPermissionV1, BrokerPersonJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { privateDeploymentEnrollmentKey, privateDeploymentEnrollments } from './privateDeploymentEnrollment';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, DeploymentBrokerCredentialResultV1AnswerSchema,
    DeploymentTargetHostedOptionsInputV1Schema, DeploymentTargetHostedOptionsResultV1AnswerSchema, type DeploymentBrokerEnrollmentPackageV1,
    type DeploymentTargetHostedOptionsInputV1, type SignedPrivateBrokerOperationV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

export type HostedDeploymentTargetOptionsInput = Omit<DeploymentTargetHostedOptionsInputV1, 'fields'> & {
    fields: Readonly<Record<string, unknown>>;
};

export function deploymentTargetAssociationReads(account: LazyActionAccountContext, serverId: string,
    signal?: AbortSignal): Pick<Parameters<typeof checkDeploymentTargetV1>[1], 'list' | 'artifact' | 'artifacts'> {
    return {
        async list(scope, selection, cursor) {
            const answer = await requestHomeDomain({ scope: account.accountLifetime.scope, path: '/v1/deployments/targets/list',
                effect: 'read', requestAuthority: account, schema: DeploymentTargetLinksListResultV1Schema, signal,
                input: { serverId: account.serverIdentityId ?? serverId, scope, selection, ...(cursor ? { cursor } : {}) } });
            if (!answer.ok) {
                const code = homeDomainFailureCode(answer.failure);
                throw Object.assign(new Error(code), { code });
            }
            return answer.value;
        },
        artifact: link => account.readArtifactContent(link.contentArtifactId, { signal }),
        artifacts: links => account.readArtifactContents(links.map(link => link.contentArtifactId), { signal }),
    };
}

async function signHostedDeploymentTargetRead(account: LazyActionAccountContext, pin: HostedDeploymentTargetOptionsInput['hostedCredential'],
    signal: AbortSignal | undefined, presentUser: boolean, read: () => unknown,
) {
    if (isPrivateBrokerCredentialResourceId(pin.resourceId)) return undefined;
    const custody = resolveUiDeploymentBrokerCustody(account, signal);
    if (custody.kind === 'none') return undefined;
    const refuse = () => createActionExecuteFailureError({ ok: false,
        errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' });
    if (custody.kind === 'unbound') throw refuse();
    const { broker } = custody;
    const entry = await readOwnedDeploymentSavedSecretBrokerEntry(account, pin, signal);
    if (!entry) return undefined;
    if (readInstalledBrokerClient() === null || account.credentialAuthorityKind !== 'account' || !presentUser) throw refuse();
    const operand = read();
    if (!operand) throw refuse();
    const job = await prepareInstalledBrokerPress(await broker.authority(), {
        ...broker.pin, entries: [entry], actionId: DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1,
        input: projectNativeJsonValueForTransport(operand),
    });
    account.assertCurrent();
    if (!job) throw refuse();
    return job;
}

export async function readHostedDeploymentTargetOptions(input: HostedDeploymentTargetOptionsInput,
    { accountLifetime, signal }: Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal?: AbortSignal }>,
) {
    if (!accountLifetime.isCurrent() || !areServerProfileIdentifiersEquivalent(input.serverId, accountLifetime.scope.serverId)) {
        throw new WorkflowActionError({ rawCode: 'action_account_scope_changed', message: 'action_account_scope_changed' });
    }
    const request = DeploymentTargetHostedOptionsInputV1Schema.parse(projectNativeJsonValueForTransport(input));
    const account = await captureLazyActionAccountContext(input.serverId, signal, undefined, accountLifetime.scope);
    try {
        const selection = { ...request, serverId: account.serverIdentityId ?? request.serverId };
        const brokerJob = await signHostedDeploymentTargetRead(account, selection.hostedCredential, signal, true,
            () => ({ kind: 'options', selection }));
        const answer = await requestHomeDomain({
            scope: accountLifetime.scope, requestAuthority: account, path: DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1,
            effect: 'read', schema: DeploymentTargetHostedOptionsResultV1AnswerSchema, signal,
            errorSchema: ActionExecuteFailureSchema.shape.errorCode,
            input: { ...selection, ...(brokerJob ? { brokerJob } : {}) },
        });
        if (!answer.ok) {
            const refusal = homeDomainActionFailureFromDomainFailure(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, answer.failure);
            throw new WorkflowActionError({ rawCode: refusal.errorCode ?? null, message: refusal.error,
                rawDetails: refusal.details, requestId: refusal.requestId });
        }
        return answer.value;
    } catch (error) {
        const refusal = parseActionExecuteFailure(error);
        if (!refusal) throw error;
        throw new WorkflowActionError({ rawCode: refusal.errorCode ?? null, message: refusal.error,
            rawDetails: refusal.details, actionFailure: refusal });
    } finally {
        account.dispose();
    }
}

/** Prepare only the signed envelope. The installed form retains it across an uncertain acknowledgement. */
export async function signPrivateDeploymentBrokerRequest(params: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    signal: AbortSignal;
    enrollment: DeploymentBrokerEnrollmentPackageV1;
    source: ReviewedPrivateBrokerSource;
    intent: PrivateBrokerOperationIntent;
}>): Promise<SignedPrivateBrokerOperationV1> {
    const { lifetime, signal } = params;
    const unavailable = () => { throw new WorkflowActionError({ rawCode: 'broker_signer_unavailable', message: 'broker_signer_unavailable' }); };
    if (readInstalledBrokerClient() === null || !lifetime.isCurrent() || signal.aborted) return unavailable();
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        if (account.credentialAuthorityKind !== 'account') return unavailable();
        const signed = await preparePrivateBrokerOperation({
            homeId: account.serverIdentityId, accountId: account.accountId, credentials: account.credentials,
            isCurrent: () => !signal.aborted && lifetime.isCurrent(),
        }, params.enrollment, params.source, params.intent);
        account.assertCurrent();
        if (!signed) return unavailable();
        return signed;
    } finally {
        account.dispose();
    }
}

/** Both deployment roots route through the person's admitted checkout census. */
/** Loose output members keep `errorCode` in their index signature, so `'errorCode' in` alone does not narrow them out. */
export function isDeploymentActionFailure<TRead extends object = DeploymentActionOutputV1>(read: TRead | ActionExecuteFailure): read is ActionExecuteFailure {
    return 'errorCode' in read;
}

export function createUiDeploymentWorkspaceMachineReader(account: LazyActionAccountContext, context: ActionExecutorContext,
    actionId?: typeof DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1) {
    return async (workspace: ProjectAccountWorkspaceRefKeyV1) => {
        account.assertCurrent();
        const rows = await createUiProjectAccountRowsClient(account).read(context.signal);
        const selected = rows.status === 'ready' && rows.coverage === 'complete'
            ? resolveWorkspaceRefById(rows.workspaceRefs, workspace.id, workspace.serverId) : null;
        if (selected?.kind === 'resolved') {
            if (actionId === DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1)
                return admitDeploymentRepositoryCaptureWorkspaceV1(selected.ref);
            if (!isManagedWorkspaceRefV2(selected.ref)) return { ok: true as const, machineId: selected.ref.machineId };
        }
        return { ok: false as const, errorCode: 'workspace_ref_not_ready', error: 'workspace_ref_not_ready' };
    };
}

type AuthoredEnvironmentCreateInput = z.infer<(typeof DeploymentActionInputSchemasV1)[typeof DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1]> | DeploymentEnvironmentCreateIntentInputV1;

function creationMachine(input: AuthoredEnvironmentCreateInput) {
    return input.controllerMachineId ?? ('firstTargetLink' in input ? input.firstTargetLink?.machines[0]?.machineId : undefined);
}

function hasAcknowledgedTeardownOutcome(details: unknown): boolean {
    if (DeploymentTeardownEnvironmentPartialDetailsV1Schema.safeParse(details).success) return true;
    if (!details || typeof details !== 'object' || !('step' in details) || !('reason' in details)) return false;
    const { step, reason, ...receipt } = details;
    if (typeof reason !== 'string' || !DeploymentTeardownStepV1Schema.safeParse(step).success) return false;
    const accepted = DeploymentReceiptAcceptedResultV1Schema.safeParse({ ...receipt, ok: true }).data;
    return accepted !== undefined && 'state' in accepted && accepted.state === 'outcome_unknown';
}

/** Follow this issued native request to its owner's result. */
export async function recoverUiDeploymentActionResult(params: Readonly<{
    account: LazyActionAccountContext; actionId: string; input: unknown; machineId: string;
    requestId: string; context: ActionExecutorContext; execution: ActionExecuteResult;
    resendRolloutRequest?: ResendRolloutRequest;
}>): Promise<ActionExecuteResult> {
    const { account, actionId, input, machineId, requestId, context, execution } = params;
    if (execution.ok || !isDeploymentActionIdV1(actionId)) return execution;
    // Verification is a read on HTTP, but the computer still records its result.
    const lostVerificationResponse = actionId === DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1
        && execution.errorCode === SERVER_UNREACHABLE_ERROR_CODE
        && execution.failureCause?.phase === 'external_action.http.execute';
    if (!lostVerificationResponse && !isActionOutcomeUnknownErrorCodeV1(execution.errorCode)) return execution;
    // The root returned its failed step and recovery; an uncertain child is not a lost root reply.
    if (readDeploymentTemplateInstantiationPartialV1(execution)) return execution;
    if (actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1 && hasAcknowledgedTeardownOutcome(execution.details)) return execution;
    const spec = getActionSpec(actionId);
    const isCreate = actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1;
    if (isCreate && !isDeploymentCatalogCreateApplyV1(input)) {
        const prepared = DeploymentEnvironmentCreateInputV1Schema.safeParse(input);
        if (!prepared.success || execution.effectAttempted === false) return execution;
        const create = prepared.data;
        const environmentId = create.preparedEnvironmentId;
        if (!environmentId || create.purpose !== 'standard' || create.firstTargetLink || create.copyFrom
            || create.previewCompanionOfEnvironmentId) return execution;

        // The receiving Machine chose this ID and content in the review. Read the
        // exact durable record so a lost Create reply does not strand Setup before Link.
        const action = DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1;
        const transport = resolveDeploymentHomeHttpTransportV1(action, getActionSpec(action).serverTransport);
        if (!transport) return execution;
        try {
            const request = bindHomeDomainHttpRequestV1({
                transport, inputSchema: DeploymentActionInputSchemasV1[action],
                input: { serverId: account.serverIdentityId ?? account.serverId, environmentId },
            });
            return await withActionAccountRequestSignal(account, context.signal, async signal => {
                const result = await requestHomeDomain({
                    scope: account.accountLifetime.scope, path: request.path, method: request.method, input: request.body,
                    effect: 'read', schema: DeploymentEnvironmentGetResultV1Schema, signal,
                    requestAuthority: { request: account.request, assertCurrent: () => account.assertCurrent() },
                });
                account.assertCurrent();
                if (signal?.aborted || !result.ok || !result.value.ok) return execution;
                const { environment } = result.value;
                if (environment.id !== environmentId || environment.revision !== 1 || environment.deletedAtMs !== undefined
                    || environment.runtimeTargetLinkId !== undefined || environment.controllerMachineId !== create.controllerMachineId
                    || environment.contentArtifactId !== create.contentArtifactId || environment.contentHeaderVersion !== create.contentHeaderVersion
                    || environment.contentBodyVersion !== create.contentBodyVersion
                    || (create.projectSourceId !== undefined && environment.projectSourceId !== create.projectSourceId)) return execution;
                return { ok: true, result: { ok: true, environmentId, projectSourceId: environment.projectSourceId, revision: environment.revision } };
            });
        } catch {
            // The read can be unavailable too. Preserve the original outcome.
            return execution;
        }
    }
    if (!spec.operation || isDeploymentPreviewActionOperationBypassV1(actionId, input)) return execution;
    const isRollout = isDeploymentRolloutActionIdV1(actionId);
    if (isRollout && execution.effectAttempted === false) return execution;
    const wireInput = isRollout ? projectPortableActionHomeInput(input, account) : input;
    const rollout = isRollout ? DeploymentActionInputSchemasV1[actionId].safeParse(wireInput) : undefined;
    const environmentId = rollout?.success ? rollout.data.environmentId : undefined;
    const { resendRolloutRequest } = params;
    let replayed: ActionExecuteResult | undefined;
    try {
        const operation = await withActionAccountRequestSignal(account, context.signal, signal => observeActionOperationByRequestId({
            serverId: account.serverId, accountId: account.accountId, machineId, signal,
            requestIdentity: { actionId, requestId: readDeploymentActionOperationRequestIdV1(actionId, wireInput) ?? requestId },
            // A lost reply can precede publication, and a Team controller can be outside the requester's direct RPC scope.
            ...(isRollout ? { requesterScopedLookup: true } : {}),
            waitForPublication: isRollout,
            ...(resendRolloutRequest ? {
                onRecoveryMiss: async readSignal => {
                    const answer = await resendRolloutRequest(readSignal);
                    if (!answer.ok && (isActionOutcomeUnknownErrorCodeV1(answer.errorCode)
                        || answer.errorCode === SERVER_UNREACHABLE_ERROR_CODE)) return 'observe';
                    replayed = answer;
                    return 'settled';
                },
            } : {}),
            ...(environmentId === undefined ? {} : {
                // A shared controller's operation snapshots belong to the controller Account.
                // Home receipt completion wakes the requester's exact read without borrowing that scope.
                subscribeToPublication: wake => subscribeHomeAccountChange(event => {
                    if (event.deploymentReceiptCompletions?.some(receipt => receipt.environmentId === environmentId)) wake();
                }, { serverIds: [account.serverId], includeCatchUpPending: true }),
            }),
        }));
        account.assertCurrent();
        if (!operation) return replayed ?? execution;
        const terminal = readActionOperationTerminalResultV1(operation);
        if (!terminal) return execution;
        if (!terminal.ok) return terminal;
        const settled = spec.outputSchema?.safeParse(terminal.result);
        if (settled?.success) return { ...terminal, ok: true, result: settled.data };
    } catch {
        // Observation can also be unavailable; preserve the original uncertainty.
    }
    return execution;
}

/** Authoritative `deployments.data.size` target reuse when the caller already verified `externalActionTarget` against `input.machineId`. */
export function resolveKnownDeploymentDataSizeMachineId(
    actionId: string,
    input: unknown,
    context: ActionExecutorContext,
): string | undefined {
    return actionId === DEPLOYMENT_DATA_SIZE_ACTION_ID_V1
        && input !== null && typeof input === 'object'
        && 'machineId' in input && typeof input.machineId === 'string'
        && context.externalActionTarget?.kind === 'machine'
        && context.externalActionTarget.machineId === input.machineId
        ? input.machineId
        : undefined;
}

/** The Home's Broker credential route for signed credential Actions. */
function postDeploymentBrokerCredential(scope: ServerAccountScope, body: SignedPrivateBrokerOperationV1,
    signal?: AbortSignal, requestAuthority?: LazyActionAccountContext) {
    return requestHomeDomain({ scope, ...(requestAuthority ? { requestAuthority } : {}),
        path: DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, method: 'POST', effect: 'write', signal,
        schema: DeploymentBrokerCredentialResultV1AnswerSchema, errorSchema: ActionExecuteFailureSchema.shape.errorCode, input: body });
}

export type DeploymentInventoryArtifactDelivery = (artifacts: readonly ArtifactHttpReadV1[]) => void;

/** Account-bound storage and the existing Machine Action transport; no UI native effects. */
export function createUiDeploymentActionDeps(account: LazyActionAccountContext,
    deliverInventoryArtifacts?: DeploymentInventoryArtifactDelivery, hostedBrokerEntry?: HostedDeploymentBrokerEntryV1): Pick<ActionExecutorDeps,
    'deploymentAction' | 'deploymentTargetCheck' | 'deploymentSuggestionTargets' | 'deploymentSuggestionForges' | 'resolveEnvironmentApprovalScope' | 'prepareDeploymentEnvironmentCreate'
    | 'deploymentPrepare' | 'deploymentTemplateInstantiate' | 'prepareDeploymentTemplateInstantiation' | 'deploymentMoveToRepository'
    | 'deploymentBrokerCredential' | 'deploymentReadArtifactHeaders'> & Readonly<{
        readPushBrokerTarget(broker: Extract<ReturnType<typeof resolveUiDeploymentBrokerCustody>, { kind: 'bound' }>['broker'],
            input: Readonly<{ serverId: string; environmentId: string; repositoryId: string }>,
            context: ActionExecutorContext): Promise<Readonly<{
                ok: true; entry?: SelectedBrokerEntry; target: ReturnType<typeof projectNativeJsonValueForTransport>;
                teamDeployment?: BrokerEventPermissionV1['subject']['teamDeployment'];
            }> | ActionExecuteFailure>;
        readEnvironmentCreateController(input: AuthoredEnvironmentCreateInput, context: ActionExecutorContext):
            ReturnType<typeof resolveDeploymentPreviewExecutionMachineIdV1>;
        /** The Machine that runs this Action for the Environment: its controller, or the backup Machine for a backup setup. */
        readEnvironmentController(input: Readonly<{ serverId: string; environmentId: string }>, context: ActionExecutorContext,
            action?: Readonly<{ actionId: string; input: unknown }>):
            Promise<Readonly<{ ok: true; machineId: string | null }> | ActionExecuteFailure>;
    }> {
    const failure = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });
    async function machine(actionId: DeploymentTransportActionIdV1 | typeof DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 | typeof DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1 | 'deployments.prepare',
        input: DeploymentActionInputV1 | DeploymentTemplateInstantiateInputV1 | DeploymentMoveToRepositoryInputV1 | DeploymentPrepareInputV1,
        context: ActionExecutorContext, machineId: string) {
        // The receiving Machine consumes the original requester and completed
        // review through the same private Account carrier as other UI Actions.
        const needsInvocation = context.surface !== undefined && context.surface !== 'plugin';
        // An Account confirmation precedes controller selection. Consume its exact
        // original binding before the existing admitted-record projector targets the Machine.
        // The receiving Machine alone compares its fresh review with the carried digest.
        const confirmation = context.presentUserConfirmation;
        const admitted = confirmation?.target == null ? admitPresentUserConfirmationV1(actionId, input, context) : null;
        const requesterContext = admitted ? { ...context, presentUserConfirmation: undefined, presentUserApproval: {
            ...admitted, ...(confirmation?.reviewDigest ? { reviewDigest: confirmation.reviewDigest } : {}),
        } } : context;
        const invocation = needsInvocation ? projectExternalActionRequesterInvocationV1({ actionId, context: requesterContext, account,
            target: context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget : { kind: 'machine', machineId },
        }) : null;
        if (needsInvocation && !invocation) return failure('admission_unavailable');
        const requestId = context.actionRequestId ?? randomUUID();
        let resendRolloutRequest: ResendRolloutRequest | undefined;
        const result = await executeOriginalAccountMachineAction({ account, actionId, machineId,
            requestId, input, onLostRolloutResponse: resend => { resendRolloutRequest = resend; },
            ...(context.externalActionTarget?.kind === 'machine' ? { machineTarget: context.externalActionTarget } : {}),
            actionCaller: context.actionCaller, authority: context.authority, requesterContext,
            ...(invocation ? { invocation } : {}), signal: context.signal,
            onTransportIssued: context.onTransportIssued });
        return recoverUiDeploymentActionResult({ account, actionId, input, machineId, requestId, context, execution: result, resendRolloutRequest });
    }
    /** The person confirms where a Broker credential deploys by linking it; the link keeps their signature. */
    async function signConfirmedTarget(input: DeploymentHostedTargetLinkInputV1,
        broker: Readonly<{ authority: () => Promise<InstalledBrokerJobAuthority> }> | null, installed: InstalledBrokerJobAuthority) {
        const { environmentId, requestKey, source, targetKind, hostedProvider: { v: provider } } = input;
        const principal = provider.credentialPrincipal;
        if (principal.kind !== 'account' || principal.target.kind !== 'hosted') return null;
        const authority = isPrivateBrokerCredentialResourceId(principal.target.hostedCredential.resourceId)
            ? installed : await broker?.authority();
        if (!authority) return null;
        const { pluginId, localId } = source.contribution;
        return signInstalledDeploymentTargetClaim(authority, { environmentId, provider,
            targetLinkId: deriveDeploymentTargetLinkIdV1(environmentId, requestKey), target: `${pluginId}/${targetKind}`, targetLocalId: localId });
    }
    async function storage(actionId: DeploymentTransportActionIdV1, input: DeploymentActionInputV1 | DeploymentEnvironmentUpdateStorageInputV1, context: ActionExecutorContext): Promise<DeploymentActionOutputV1 | ActionExecuteFailure> {
        account.assertCurrent();
        if (!areServerProfileIdentifiersEquivalent(input.serverId, account.serverId)) return failure('action_account_scope_changed');
        const spec = getActionSpec(actionId);
        const serverTransport = resolveDeploymentHomeHttpTransportV1(actionId, spec.serverTransport);
        if (!serverTransport) return failure('unsupported_action');
        const hostedIntent = !('contentArtifactId' in input) && 'hostedCredential' in input && 'targetLinkId' in input
            && (actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 || actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1) ? input : null;
        const hostedCredential = hostedIntent?.hostedCredential;
        const deliverListArtifacts = actionId === DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 ? deliverInventoryArtifacts : undefined;
        const deliverGetArtifacts = actionId === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 ? deliverInventoryArtifacts : undefined;
        const deliverArtifacts = deliverListArtifacts ?? deliverGetArtifacts;
        const { hostedReview: authoredHostedReview, ...transportFields } = 'hostedReview' in input ? input : { ...input, hostedReview: undefined };
        let hostedReview = authoredHostedReview;
        const pushApproval = hostedIntent && 'pushApproval' in hostedIntent ? hostedIntent.pushApproval : undefined;
        const nativePreview = actionId === DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 && 'findPreview' in input
            && input.projection === 'findPreview' && input.machineId === undefined
            && context.authority === 'present_user' && account.credentialAuthorityKind === 'account';
        const requestsBrokerEntry = (deliverGetArtifacts
            || actionId === DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 && 'hostedProvider' in input)
            && readInstalledBrokerClient() !== null && context.authority === 'present_user' && account.credentialAuthorityKind === 'account';
        const custody = nativePreview || requestsBrokerEntry || hostedCredential || actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1
            ? resolveUiDeploymentBrokerCustody(account, context.signal) : undefined;
        const previewBroker = nativePreview && custody?.kind === 'bound' ? custody.broker : null;
        const includeHostedBrokerEntry = requestsBrokerEntry && custody?.kind === 'bound';
        // Another person's key is used only through their share with the Team, which the present person signs.
        // Without one the Home says so, and its answer passes through.
        const credentialOwner = hostedReview?.claim.credentialPrincipal;
        const othersCredential = credentialOwner?.kind === 'account' && credentialOwner.accountId !== account.accountId;
        const usesSavedKey = hostedCredential && !othersCredential && !isPrivateBrokerCredentialResourceId(hostedCredential.resourceId);
        const sharedCredential = othersCredential && hostedCredential?.teamCredentialResourceId ? hostedCredential : undefined;
        if ((usesSavedKey || sharedCredential) && custody?.kind === 'unbound') return failure('broker_signer_unavailable');
        const installedAuthority = { homeId: account.serverIdentityId, accountId: account.accountId, credentials: account.credentials,
            isCurrent: () => account.accountLifetime.isCurrent() && !context.signal?.aborted };
        const approvedTarget = pushApproval && hostedIntent && hostedCredential
            ? custody?.kind === 'bound' && context.authority === 'present_user' && context.presentUserApproval?.actionId === actionId
                ? await readPushBrokerTarget(custody.broker, { ...hostedIntent, repositoryId: pushApproval.repositoryId }, context,
                    { ...pushApproval, targetLinkId: hostedIntent.targetLinkId, credential: hostedCredential })
                : failure('broker_signer_unavailable')
            : undefined;
        if (approvedTarget && !approvedTarget.ok) return approvedTarget;
        if (approvedTarget) hostedReview = approvedTarget.review;
        const targetClaim = requestsBrokerEntry && 'hostedProvider' in input
            ? await signConfirmedTarget(input, custody?.kind === 'bound' ? custody.broker : null, installedAuthority) : null;
        const refuseUnconfirmedTarget = async (authority: InstalledBrokerJobAuthority) => {
            if (!hostedIntent || !hostedReview) return createDeploymentSecretsSavedForRefusalV1('target');
            const { target, targetLocalId, claim } = hostedReview;
            const confirmed = await verifyInstalledDeploymentTargetClaim(authority, { environmentId: hostedIntent.environmentId,
                targetLinkId: hostedIntent.targetLinkId, target, targetLocalId, provider: claim }, claim.targetClaim);
            if (confirmed === null) return failure('broker_signer_unavailable');
            return confirmed ? null : createDeploymentSecretsSavedForRefusalV1('target');
        };
        const transportInput = { ...transportFields,
            ...(targetClaim && 'hostedProvider' in input
                ? { hostedProvider: { ...input.hostedProvider, v: { ...input.hostedProvider.v, targetClaim } } } : {}), serverId: account.serverIdentityId ?? account.serverId,
            ...(includeHostedBrokerEntry ? { includeHostedBrokerEntry: true as const } : {}),
            ...(previewBroker ? { includeNativePreviewCandidates: true as const } : {}),
            ...(deliverArtifacts ? { includeArtifacts: true as const } : {}),
            ...(hostedIntent ? { requestKey: hostedIntent.requestKey ?? context.actionRequestId } : {}) };
        const bound = bindHomeDomainHttpRequestV1({ transport: serverTransport,
            inputSchema: deliverListArtifacts ? DeploymentEnvironmentListWithArtifactsInputV1Schema
                : deliverGetArtifacts ? DeploymentEnvironmentGetWithArtifactsInputV1Schema
                : 'hostedTelemetryFunnel' in input ? DeploymentEnvironmentUpdateStorageInputV1Schema
                : isDeploymentTargetLinkActionIdV1(actionId) ? DeploymentTargetLinkStorageInputV1Schema
                : DeploymentActionInputSchemasV1[actionId], input: transportInput });
        let body = bound.body;
        if (actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1) {
            const { hostedCredential: stopCredential, ...receipt } = DeploymentCancelInputV1Schema.parse(transportInput);
            let stopJob = receipt.brokerJob;
            if (stopCredential && !isPrivateBrokerCredentialResourceId(stopCredential.resourceId) && custody?.kind === 'unbound') {
                return failure('broker_signer_unavailable');
            }
            if (custody?.kind === 'bound' && stopCredential && !isPrivateBrokerCredentialResourceId(stopCredential.resourceId)) {
                const { broker } = custody;
                const entry = await readOwnedDeploymentSavedSecretBrokerEntry(account, stopCredential, context.signal).catch(error => {
                    // Another person's key has no proof here. The Home decides whether this deploy can still be stopped.
                    if (parseActionExecuteFailure(error)?.errorCode === 'resource_not_found') return null;
                    throw error;
                });
                if (entry) {
                    if (readInstalledBrokerClient() === null || account.credentialAuthorityKind !== 'account' || context.authority !== 'present_user') {
                        return failure('broker_signer_unavailable');
                    }
                    const brokerJob = await prepareInstalledBrokerPress(await broker.authority(), {
                        ...broker.pin, operationId: context.actionRequestId ?? undefined, entries: [entry], actionId,
                        input: DeploymentHostedStopIntentV1Schema.parse({
                            originalOperationId: receipt.deploymentId, expectedReceiptRevision: receipt.expectedReceiptRevision,
                        }),
                    });
                    account.assertCurrent();
                    if (!brokerJob) return failure('broker_signer_unavailable');
                    stopJob = brokerJob;
                }
            }
            body = DeploymentCancelTransitionInputV1Schema.parse({ ...receipt, kind: 'cancel', brokerJob: stopJob });
        }
        /** The exact operands the Home projects again at admission. */
        const projectReviewedOperation = (operationId: string) => {
            if (!hostedIntent || !hostedReview) return null;
            const { environmentRevision, targetLinkRevision, claim, target, source, priorDeployment } = hostedReview;
            const common = { serverId: transportInput.serverId, environmentId: hostedIntent.environmentId,
                targetLinkId: hostedIntent.targetLinkId, actionOperationId: operationId, environmentRevision, targetLinkRevision, claim };
            const operation = 'deploymentId' in hostedIntent
                ? priorDeployment?.deploymentId === hostedIntent.deploymentId
                    ? projectHostedDeploymentOperationV1({ ...common, role: 'rollback', priorDeployment })
                    : null
                : source && projectHostedDeploymentOperationV1({ ...common, role: 'deploy',
                    sourceIntent: projectHostedDeploymentSourceIntentV1({
                        source, target, preparedBranch: claim.preparedNative?.gitBranch,
                        branch: 'branch' in hostedIntent ? hostedIntent.branch : undefined,
                        commitSha: 'commitSha' in hostedIntent ? hostedIntent.commitSha : undefined,
                    }),
                });
            return operation ? projectNativeJsonValueForTransport({ target, ...operation }) : null;
        };
        if (hostedIntent && othersCredential) {
            const permission = sharedCredential && custody?.kind === 'bound'
                ? await readSharedDeploymentPermission(custody.broker, hostedIntent, sharedCredential, context) : null;
            if (permission && !permission.ok) return permission;
            const operationId = hostedIntent.requestKey ?? context.actionRequestId ?? (permission ? randomUUID() : undefined);
            let brokerJob: BrokerPersonJobV1 | undefined;
            if (permission && operationId && (actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 || actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1)) {
                const operands = projectReviewedOperation(operationId);
                if (!operands) return failure('deployment_conflict');
                const press = await permission.value.preparePress({ actionId, input: operands, operationId, sessionId: null }).catch(sharedKeyRefusal);
                if (!('job' in press)) return press;
                press.close();
                account.assertCurrent();
                brokerJob = press.job;
            }
            const { brokerReview: _review, hostedReview: _hostedReview, ...request } = { brokerReview: undefined, hostedReview: undefined, ...hostedIntent };
            const admission = { ...request, serverId: transportInput.serverId, requestKey: operationId,
                ...(brokerJob ? { brokerJob } : {}) };
            body = actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 ? DeploymentHostedDeployAdmissionInputV1Schema.parse(admission)
                : DeploymentHostedRollbackAdmissionInputV1Schema.parse(admission);
        } else if (hostedIntent && hostedCredential && isPrivateBrokerCredentialResourceId(hostedCredential.resourceId)) {
            const review = 'brokerReview' in hostedIntent ? hostedIntent.brokerReview : undefined;
            if (!review || readInstalledBrokerClient() === null || context.surface !== 'ui' || context.authority !== 'present_user'
                || context.actionCaller?.kind !== 'host' || account.credentialAuthorityKind !== 'account'
                || (context.presentUserApproval?.actionId !== actionId && !admitPresentUserConfirmationV1(actionId, input, context))) {
                return failure('broker_signer_unavailable');
            }
            const effect = review.effect;
            if (effect.environmentId !== hostedIntent.environmentId || effect.targetLinkId !== hostedIntent.targetLinkId
                || (effect.operation === 'vercel.deploy'
                    ? actionId !== DEPLOYMENT_DEPLOY_ACTION_ID_V1
                        || effect.branch !== ('branch' in hostedIntent ? hostedIntent.branch : undefined)
                        || effect.commitSha !== ('commitSha' in hostedIntent ? hostedIntent.commitSha : undefined)
                    : actionId !== DEPLOYMENT_ROLLBACK_ACTION_ID_V1
                        || effect.priorDeploymentId !== ('deploymentId' in hostedIntent ? hostedIntent.deploymentId : undefined))) {
                return failure('deployment_conflict');
            }
            const enrollment = privateDeploymentEnrollments.read(privateDeploymentEnrollmentKey(account.accountLifetime, review.target.projectSourceId));
            if (!enrollment || enrollment.binding.resourceId !== hostedCredential.resourceId
                || enrollment.binding.resourceRevision !== hostedCredential.resourceRevision) return failure('broker_signer_unavailable');
            const unconfirmed = await refuseUnconfirmedTarget(installedAuthority);
            if (unconfirmed || !hostedReview) return unconfirmed ?? failure('broker_signer_unavailable');
            const { providerIdentity, providerEnvironment, repositoryAccess } = hostedReview.claim;
            const operationId = hostedIntent.requestKey ?? context.actionRequestId ?? randomUUID();
            const signed = await preparePrivateBrokerDeploymentEffect(installedAuthority, enrollment, {
                projectSourceId: review.target.projectSourceId, sourceRevision: enrollment.target.sourceRevision,
                repository: repositoryAccess?.repository, providerEnvironment,
                providerAccountId: providerIdentity.providerAccountId, providerProjectId: providerIdentity.providerResourceId,
            }, effect, operationId);
            if (!signed) return failure('broker_signer_unavailable');
            account.assertCurrent();
            const { brokerReview: _review, hostedReview: _hostedReview, ...request } = hostedIntent;
            const storageInput = { ...request, serverId: account.serverIdentityId ?? account.serverId, requestKey: operationId, brokerEffect: signed };
            body = actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 ? DeploymentHostedDeployAdmissionInputV1Schema.parse(storageInput)
                : DeploymentHostedRollbackAdmissionInputV1Schema.parse(storageInput);
        }
        if (hostedIntent && hostedCredential && hostedReview && (approvedTarget || hostedBrokerEntry) && usesSavedKey) {
            if (custody?.kind !== 'bound' || readInstalledBrokerClient() === null || account.credentialAuthorityKind !== 'account' || context.authority !== 'present_user') {
                return failure('broker_signer_unavailable');
            }
            const authority = approvedTarget?.authority ?? {
                ...installedAuthority, encryptionMode: hostedBrokerEntry?.accountCurrentness.mode, signal: context.signal,
            };
            let entry = approvedTarget?.entry;
            if (!approvedTarget && hostedBrokerEntry) {
                const { accountCurrentness, entryMaterial } = hostedBrokerEntry;
                if (!('encryptionMode' in entryMaterial) || entryMaterial.encryptionMode !== accountCurrentness.mode) return failure('broker_signer_unavailable');
                const encryption = accountCurrentness.mode === 'e2ee'
                    ? await account.resolveAccountEncryption(context.signal, projectAccountEncryptionIdentity(accountCurrentness))
                    : undefined;
                const opened = await openOwnedDeploymentSavedSecretBrokerEntry(account, hostedCredential, entryMaterial, context.signal, encryption);
                if (!opened) return failure('broker_signer_unavailable');
                entry = opened;
                const unconfirmed = await refuseUnconfirmedTarget(authority);
                if (unconfirmed) return unconfirmed;
            }
            if (!entry) return failure('broker_signer_unavailable');
            const operationId = hostedIntent.requestKey ?? context.actionRequestId ?? randomUUID();
            const operands = projectReviewedOperation(operationId);
            if (!operands) return failure('deployment_conflict');
            const brokerJob = await prepareInstalledBrokerPress(authority, {
                brokerId: custody.broker.pin.brokerId, proofLifetimeMs: custody.broker.pin.proofLifetimeMs, operationId,
                entries: [entry], actionId, input: operands,
            });
            account.assertCurrent();
            if (!brokerJob) return failure('broker_signer_unavailable');
            const admission = { ...transportInput, requestKey: operationId, brokerJob };
            body = actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 ? DeploymentHostedDeployAdmissionInputV1Schema.parse(admission)
                : DeploymentHostedRollbackAdmissionInputV1Schema.parse(admission);
        }
        const request = { scope: account.accountLifetime.scope, path: bound.path, method: bound.method, input: body,
            ...(hostedIntent || actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1 || actionId === DEPLOYMENT_LOGS_READ_ACTION_ID_V1
                || actionId === DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1 ? { errorSchema: ActionExecuteFailureSchema.shape.errorCode } : {}),
            effect: spec.sideEffectClass === 'read' ? 'read' as const : 'write' as const, signal: context.signal,
            requestAuthority: { request: account.request,
                assertCurrent: () => account.assertResultCurrent(spec.sideEffectClass) },
        };
        if (actionId === DEPLOYMENT_LOGS_READ_ACTION_ID_V1 && 'kind' in transportInput && transportInput.kind === 'build') {
            const custody = resolveUiDeploymentBrokerCustody(account, context.signal);
            if (custody.kind === 'bound' && context.surface === 'ui' && canSignHostedVariables(context)) {
                const selection = DeploymentStageLogsReadInputV1Schema.parse(projectNativeJsonValueForTransport(body));
                const read = async (brokerRead?: DeploymentHostedBuildLogHttpInputV1['brokerRead']) => {
                    const answer = await requestHomeDomain({ ...request, input: { ...selection, brokerRead },
                        schema: custody.cloud ? BrokerBuildLogReadSuccessV1Schema
                            : z.union([BrokerBuildLogReadSuccessV1Schema, DeploymentLogsReadSuccessV1Schema]) });
                    return answer.ok ? answer.value : homeDomainActionFailureFromDomainFailure(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, answer.failure);
                };
                return readBrokerBuildLog(custody.broker, selection, context, read, !custody.cloud);
            }
        }
        const isNativePreview = actionId === DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1
            && 'findPreview' in transportInput && transportInput.projection === 'findPreview';
        type Inventory = z.output<typeof DeploymentEnvironmentListResultV1Schema> & { artifacts?: ArtifactHttpReadV1[] };
        const readInventory = async () => {
            const availability = 'includeNativePreviewAvailability' in transportInput && transportInput.includeNativePreviewAvailability === true;
            const nativeSelector = availability || isNativePreview;
            const options = { ...request, schema: deliverListArtifacts
                ? DeploymentEnvironmentListWithArtifactsResultV1Schema : DeploymentEnvironmentListResultV1Schema,
                ...(nativeSelector ? { errorSchema: DeploymentInvalidV1Schema.shape.error } : {}) };
            type InventoryError = z.output<NonNullable<typeof options.errorSchema>>;
            const result = await requestHomeDomain<Inventory, InventoryError>(options);
            if (result.ok) {
                if (!result.value.ok || !result.value.nativePreviews?.some(row => 'candidate' in row)) return result;
                const { includeArtifacts: _artifacts, ...repeatInput } = DeploymentEnvironmentListWithArtifactsInputV1Schema.parse(transportInput);
                const nativePreviews = await resolveDeploymentBrokerPreviewRows({
                    account, broker: previewBroker, selection: repeatInput, rows: result.value.nativePreviews, signal: context.signal,
                    accountCurrentness: result.value.nativePreviewAccountCurrentness,
                    submit: async job => {
                        const reply = await requestHomeDomain({
                            ...request, method: 'POST', path: `/v1/actions/${DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1}`,
                            input: { v: 1, requestId: job.press.request.operationId,
                                input: DeploymentEnvironmentListInputV1Schema.parse({ ...repeatInput, previewBrokerJob: job }) },
                            schema: ExternalActionResponseEnvelopeV1Schema,
                        });
                        if (!reply.ok) return homeDomainActionFailureFromDomainFailure(DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, reply.failure);
                        if (!reply.value.execution.ok) return reply.value.execution;
                        const page = DeploymentEnvironmentListResultV1Schema.safeParse(reply.value.execution.result);
                        return page.success && page.data.ok && page.data.nativePreviews
                            ? page.data.nativePreviews : failure('broker_operation_unavailable');
                    },
                });
                const { nativePreviewAccountCurrentness: _currentness, ...previewPage } = result.value;
                return { ...result, value: { ...previewPage, nativePreviews } };
            }
            if (!nativeSelector || result.failure.httpStatus !== 400 || result.failure.code !== 'deployment_invalid') return result;
            const { includeNativePreviewAvailability: _availability, includeNativePreviewCandidates: _candidates,
                findPreview: _preview, projection, ...ordinaryInput } = DeploymentEnvironmentListWithArtifactsInputV1Schema.parse(transportInput);
            if (previewBroker) {
                const previous = bindHomeDomainHttpRequestV1({ transport: serverTransport,
                    inputSchema: DeploymentEnvironmentListWithArtifactsInputV1Schema,
                    input: { ...ordinaryInput, projection, findPreview: _preview } });
                const compatible = await requestHomeDomain<Inventory, InventoryError>({ ...options, path: previous.path });
                if (compatible.ok || compatible.failure.httpStatus !== 400 || compatible.failure.code !== 'deployment_invalid') return compatible;
            }
            const ordinary = bindHomeDomainHttpRequestV1({ transport: serverTransport,
                inputSchema: DeploymentEnvironmentListWithArtifactsInputV1Schema,
                input: { ...ordinaryInput, ...(projection === 'findPreview' ? {} : { projection }) } });
            return requestHomeDomain<Inventory, InventoryError>({ ...options, path: ordinary.path });
        };
        const response = deliverListArtifacts || isNativePreview
            ? await readInventory().then(result => {
                if (!result.ok || !result.value.ok || result.value.artifacts === undefined) return result;
                const { artifacts, ...page } = result.value;
                deliverListArtifacts?.(artifacts);
                return { ...result, value: page };
            })
            : deliverGetArtifacts
                ? await requestHomeDomain({ ...request, schema: DeploymentEnvironmentGetWithArtifactsResultV1Schema }).then(async answer => {
                    let result = answer;
                    if (includeHostedBrokerEntry && !result.ok && result.failure.httpStatus === 400 && result.failure.code === 'deployment_invalid') {
                        const { includeHostedBrokerEntry: _entry, ...compatibleInput } = transportInput;
                        const compatible = bindHomeDomainHttpRequestV1({ transport: serverTransport,
                            inputSchema: DeploymentEnvironmentGetWithArtifactsInputV1Schema, input: compatibleInput });
                        result = await requestHomeDomain({ ...request, path: compatible.path, schema: DeploymentEnvironmentGetWithArtifactsResultV1Schema });
                    }
                    if (!result.ok) {
                        if (result.failure.httpStatus === 400 && result.failure.code === 'deployment_invalid') {
                            const fallbackBound = bindHomeDomainHttpRequestV1({
                                transport: spec.serverTransport!,
                                inputSchema: DeploymentActionInputSchemasV1[actionId],
                                input: { ...input, serverId: account.serverIdentityId ?? account.serverId },
                            });
                            return requestHomeDomain<DeploymentActionOutputV1, string>({
                                ...request,
                                path: fallbackBound.path,
                                method: fallbackBound.method,
                                input: fallbackBound.body,
                                schema: DeploymentActionOutputSchemasV1[actionId],
                            });
                        }
                        return result;
                    }
                    if (!result.value.ok) return result;
                    const { artifacts, ...detail } = result.value;
                    if (artifacts !== undefined) deliverGetArtifacts(artifacts);
                    return { ...result, value: detail };
                })
                : await requestHomeDomain<DeploymentActionOutputV1, string>({ ...request, schema: DeploymentActionOutputSchemasV1[actionId] }).then(result => {
                    if (result.ok) return targetClaim && 'ok' in result.value && result.value.ok && 'targetLinkId' in result.value
                        ? { ...result, value: DeploymentActionOutputSchemasV1[actionId].parse({ ...result.value, targetClaim }) } : result;
                    if (actionId !== DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 || !(includeHostedBrokerEntry || targetClaim)
                        || result.failure.httpStatus !== 400 || result.failure.code !== 'deployment_invalid') return result;
                    const { includeHostedBrokerEntry: _entry, ...compatibleInput } = transportInput;
                    const compatible = bindHomeDomainHttpRequestV1({ transport: serverTransport,
                        inputSchema: DeploymentActionInputSchemasV1[actionId], input: { ...compatibleInput,
                            ...('hostedProvider' in input ? { hostedProvider: input.hostedProvider } : {}) } });
                    return requestHomeDomain<DeploymentActionOutputV1, string>({
                        ...request, input: compatible.body, schema: DeploymentActionOutputSchemasV1[actionId],
                    });
                });
        if (!response.ok) return { ...failure(homeDomainFailureCode(response.failure)),
            ...(response.failure.requestId === undefined ? {} : { requestId: response.failure.requestId }),
            ...(response.failure.failureCause === undefined ? {} : { failureCause: response.failure.failureCause }),
            ...(response.failure.effectAttempted === undefined ? {} : { effectAttempted: response.failure.effectAttempted }),
            ...(response.failure.details === undefined ? {} : { details: response.failure.details }) };
        return response.value;
    }
    const sharedKeyRefusal = (error: unknown): ActionExecuteFailure => {
        const refusal = parseActionExecuteFailure(error);
        if (!refusal) throw error;
        return refusal;
    };
    async function readBrokerBuildLog(
        broker: VariablesBroker, selection: z.output<typeof DeploymentStageLogsReadInputV1Schema>, context: ActionExecutorContext,
        send: (reader?: DeploymentHostedBuildLogHttpInputV1['brokerRead']) => Promise<
            z.output<typeof BrokerBuildLogReadSuccessV1Schema> | z.output<typeof DeploymentLogsReadSuccessV1Schema> | ActionExecuteFailure>,
        allowHomeHeld: boolean,
    ): Promise<z.output<typeof DeploymentLogsReadSuccessV1Schema> | ActionExecuteFailure> {
        const readHomeHeld = async () => {
            const answer = await send();
            return answer.ok && 'sealedAnswer' in answer ? failure('deployment_log_unavailable') : answer;
        };
        const { environmentId, serverId, deploymentId } = selection;
        const read = await storage(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { serverId, environmentId }, context);
        if (isDeploymentActionFailure(read)) return read;
        const current = DeploymentEnvironmentGetResultV1Schema.parse(read);
        if (!current.ok) return failure(current.error);
        const { owner } = current.environment;
        if (owner.kind === 'team') {
            const readReceipt = await storage(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, { serverId, environmentId, deploymentId }, context);
            if (isDeploymentActionFailure(readReceipt)) return readReceipt;
            const receipt = DeploymentReceiptGetResultV1Schema.parse(readReceipt);
            if (!receipt.ok) return { ...receipt, errorCode: receipt.error };
            if (!hasDeploymentArtifactContentV1(receipt.deployment)) {
                return allowHomeHeld ? readHomeHeld() : failure('deployment_content_unavailable');
            }
            const opened = readDeploymentReceiptArtifactV1(receipt.deployment,
                await account.readArtifactContent(receipt.deployment.contentArtifactId, { signal: context.signal }));
            if (!opened.ok) return failure(opened.error);
            const principal = opened.content.platform?.credentialPrincipal;
            if (principal?.kind !== 'account' || principal.target.kind !== 'hosted') {
                return allowHomeHeld ? readHomeHeld() : failure('unsupported_action');
            }
            if (principal.accountId !== account.accountId) {
                const pin = principal.target.hostedCredential;
                if (!pin.teamCredentialResourceId && allowHomeHeld) return readHomeHeld();
                try {
                    const permission = await createBoundUiConnectedAccountBroker(broker)
                        .readSavedDeploymentPermission(owner.teamId, pin);
                    if (!permission) return failure('broker_credential_withdrawn');
                    const prepared = await permission.preparePress({ actionId: DEPLOYMENT_LOGS_READ_ACTION_ID_V1,
                        input: projectNativeJsonValueForTransport(selection), operationId: randomUUID(), sessionId: null });
                    try {
                        const answer = await send({ kind: 'person', job: prepared.job });
                        if (!answer.ok) return answer;
                        if (!('sealedAnswer' in answer)) return failure('deployment_log_unavailable');
                        const opened = DeploymentLogsReadSuccessV1Schema.safeParse(
                            prepared.openResult({ sealedAnswer: answer.sealedAnswer })?.result);
                        return opened.success ? opened.data : failure('deployment_log_unavailable');
                    } finally {
                        prepared.close();
                    }
                } catch (error) {
                    return sharedKeyRefusal(error);
                }
            }
        }
        const { brokerId, wrappingKey, proofLifetimeMs } = broker.pin;
        const answerKey = getRandomBytes(32);
        try {
            const signed = await withInstalledBrokerJobSigningSeed(await broker.authority(), false, async (homeId, seed) => {
                const issuedAt = Date.now();
                const request = { v: 1 as const, homeId, brokerId, accountId: account.accountId,
                    issuedAt, expiresAt: issuedAt + proofLifetimeMs, selection };
                const sealedInput = await sealInstalledBrokerOperand(wrappingKey, createBrokerBuildLogSealContextV1(request, wrappingKey.keyId),
                    { answerKey: encodeBase64(answerKey, 'base64url') });
                if (!sealedInput) return null;
                const signature = encodeBase64(await signAccountMlDsa65(
                    createBrokerBuildLogSigningInputV1(request, sealedInput), seed, getRandomBytes), 'base64url');
                return { kind: 'owner' as const, request, signature, sealedInput };
            });
            if (!signed) return allowHomeHeld ? readHomeHeld() : failure('broker_signer_unavailable');
            const answer = await send(signed);
            if (!answer.ok || !('sealedAnswer' in answer)) return answer;
            return openBrokerAnswerV1(answerKey, computeBrokerBuildLogAnswerBindingV1(signed.signature), BROKER_BUILD_LOG_ANSWER_KIND_V1,
                answer.sealedAnswer, DeploymentLogsReadSuccessV1Schema) ?? failure('deployment_log_unavailable');
        } finally {
            answerKey.fill(0);
        }
    }

    /** The Team's share of the key this Environment deploys with, held by the present person. Null leaves the cause to the Home. */
    async function readSharedDeploymentPermission(broker: VariablesBroker, { serverId, environmentId }: Readonly<{ serverId: string; environmentId: string }>,
        credential: DeploymentHostedCredentialPinV1, context: ActionExecutorContext) {
        if (readInstalledBrokerClient() === null || account.credentialAuthorityKind !== 'account' || context.authority !== 'present_user') {
            return failure('broker_signer_unavailable');
        }
        const read = await storage(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { serverId, environmentId }, context);
        if (isDeploymentActionFailure(read)) return read;
        const current = DeploymentEnvironmentGetResultV1Schema.parse(read);
        if (!current.ok) return failure(current.error);
        const { owner } = current.environment;
        if (owner.kind !== 'team') return null;
        return readTeamDeploymentPermission(broker, owner.teamId, credential);
    }
    async function readTeamDeploymentPermission(broker: VariablesBroker, teamId: string, credential: DeploymentHostedCredentialPinV1) {
        const value = await createBoundUiConnectedAccountBroker(broker).readSavedDeploymentPermission(teamId, credential).catch(error => {
            const refusal = sharedKeyRefusal(error);
            // The share no longer fits the linked key. The Home names which of the two changed.
            return refusal.errorCode === 'broker_operation_unavailable' ? null : refusal;
        });
        return value && 'errorCode' in value ? value : value && { ok: true as const, value };
    }
    const readEnvironmentController = async ({ serverId, environmentId }: Readonly<{ serverId: string; environmentId: string }>, context: ActionExecutorContext,
        action?: Readonly<{ actionId: string; input: unknown }>) => {
        const read = await storage('deployments.environments.get', { serverId, environmentId }, context);
        if (isDeploymentActionFailure(read)) return read;
        const current = DeploymentEnvironmentGetResultV1Schema.parse(read);
        if (!current.ok) return failure(current.error);
        if (action?.actionId === DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1) return resolveDeploymentBackupConfigurePlacementV1(
            DeploymentActionInputSchemasV1[DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1].parse(action.input), current,
            id => account.readArtifactContent(id, { signal: context.signal }));
        return { ok: true as const, machineId: current.environment.controllerMachineId };
    };
    type CurrentEnvironment = Extract<ReturnType<typeof DeploymentEnvironmentGetResultV1Schema.parse>, { ok: true }>;
    type VariablesCustody = Exclude<ReturnType<typeof resolveUiDeploymentBrokerCustody>, { kind: 'unbound' }>;

    type VariablesBroker = Extract<VariablesCustody, { kind: 'bound' }>['broker'];

    function canSignHostedVariables(context: ActionExecutorContext): boolean {
        const caller = readInitiatingActionCallerV1(context.actionCaller);
        return readInstalledBrokerClient() !== null && account.credentialAuthorityKind === 'account'
            && context.authority === 'present_user' && !context.agentAuthoredContent && (!caller || caller.kind === 'host');
    }

    function resolveHostedVariablesCustody(context: ActionExecutorContext) {
        const custody = resolveUiDeploymentBrokerCustody(account, context.signal);
        if (custody.kind === 'unbound' || (custody.kind === 'bound' && custody.cloud && !canSignHostedVariables(context))) {
            return failure('broker_signer_unavailable');
        }
        return { ok: true as const, custody };
    }

    async function readHostedCredentialTarget(link: CurrentEnvironment['targetLinks'][number], context: ActionExecutorContext,
        teamHosted = false) {
        if (link.source.kind !== 'plugin' || !hasDeploymentArtifactContentV1(link)) return failure('unsupported_action');
        const options = { signal: context.signal };
        let artifact;
        if (teamHosted) {
            const [result] = await account.readArtifactContents([link.contentArtifactId], options);
            if (result?.status === 'rejected') throw result.reason;
            artifact = result?.value ?? null;
        } else {
            artifact = await account.readArtifactContent(link.contentArtifactId, options);
        }
        const opened = readDeploymentTargetLinkArtifactV1(link, artifact);
        if (!opened.ok) return failure(opened.error);
        const { nativeOrigin: _native, ...provider } = opened.content;
        const parsed = DeploymentTargetLinkProviderContentV1Schema.safeParse(provider);
        if (!parsed.success) return failure('unsupported_action');
        const claim = parsed.data;
        const principal = claim.credentialPrincipal;
        if (claim.sourceMethod !== 'gitIntegration' || principal.kind !== 'account' || principal.target.kind !== 'hosted')
            return failure('unsupported_action');
        if (principal.accountId !== account.accountId && !teamHosted) return failure('deployment_access_denied');
        const pin = principal.target.hostedCredential;
        if (isPrivateBrokerCredentialResourceId(pin.resourceId)) return failure('unsupported_action');
        const { pluginId, localId } = link.source.contribution;
        return { ok: true as const, claim, pin, target: `${pluginId}/${link.targetKind}`, targetLocalId: localId };
    }

    async function verifyHostedBrokerTargetClaim(broker: VariablesBroker, environmentId: string, targetLinkId: string,
        { claim, target, targetLocalId }: Extract<Awaited<ReturnType<typeof readHostedCredentialTarget>>, { ok: true }>) {
        const authority = await broker.authority();
        if (!authority.encryptionMode) return failure('broker_signer_unavailable');
        const verified = await verifyInstalledDeploymentTargetClaim(authority, {
            environmentId, targetLinkId, target, targetLocalId, provider: claim,
        }, claim.targetClaim);
        if (verified === null) return failure('broker_signer_unavailable');
        if (!verified) return createDeploymentSecretsSavedForRefusalV1('target');
        return { ok: true as const, authority, mode: authority.encryptionMode };
    }

    async function prepareHostedVariablesTarget(custody: VariablesCustody, current: CurrentEnvironment,
        link: CurrentEnvironment['targetLinks'][number], context: ActionExecutorContext, serverId: string) {
        const selection = await readHostedCredentialTarget(link, context);
        if (!selection.ok) return selection;
        const { claim, target, pin } = selection;
        const held = await readHostedDeploymentSavedSecretCustody(account, pin, context.signal);
        if (custody.kind === 'none') {
            return held.kind === 'broker' ? failure('unsupported_action') : { ok: true as const, brokerTarget: null };
        }
        const { environment } = current;
        if (environment.owner.kind !== 'account' || environment.owner.accountId !== account.accountId) return failure('deployment_access_denied');
        if (held.kind === 'home' && !custody.cloud) return { ok: true as const, brokerTarget: null };
        if (held.kind !== 'broker' || (!custody.cloud && !canSignHostedVariables(context))) return failure('broker_signer_unavailable');
        const { broker } = custody;
        const proof = await verifyHostedBrokerTargetClaim(broker, environment.id, link.id, selection);
        if (!proof.ok) return proof;
        const operands = {
            ...projectHostedDeploymentRoleAddressV1({ serverId, environmentId: environment.id, environmentRevision: environment.revision,
                targetLinkId: link.id, targetLinkRevision: link.revision, claim }),
            owned: claim.ownedVariables ?? [],
        };
        return { ok: true as const, brokerTarget: { pin: broker.pin, authority: proof.authority, mode: proof.mode, credential: held.entry,
            input: { target, operands, credentialEntryDigest: held.entry.entryDigest } } };
    }

    async function readPushBrokerTarget(broker: VariablesBroker,
        { serverId, environmentId, repositoryId }: Readonly<{
            serverId: string; environmentId: string; repositoryId: string;
        }>, context: ActionExecutorContext, approved?: Readonly<{
            targetLinkId: string; targetArtifactId: string; credentialDigest: string;
            credential: { resourceId: string; resourceRevision: number };
        }>) {
        const read = await storage(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { serverId, environmentId }, context);
        if (isDeploymentActionFailure(read)) return read;
        const current = DeploymentEnvironmentGetResultV1Schema.parse(read);
        if (!current.ok) return failure(current.error);
        // The person is authoring a new permission for this Environment. Its active link
        // supplies the destination only after we verify that person's signed claim.
        const link = current.targetLinks.find(link => link.id === current.environment.runtimeTargetLinkId);
        if (approved && (link?.id !== approved.targetLinkId || link?.contentArtifactId !== approved.targetArtifactId)) {
            return failure('deployment_conflict');
        }
        if (!link?.contentArtifactId) return failure('target_mismatch');
        const { environment } = current;
        const { owner } = environment;
        if (owner.kind === 'account' && owner.accountId !== account.accountId) return failure('deployment_access_denied');
        const selection = await readHostedCredentialTarget(link, context, owner.kind === 'team');
        if (!selection.ok) return selection;
        const { claim, target, targetLocalId, pin } = selection;
        if (approved && (pin.resourceId !== approved.credential.resourceId || pin.resourceRevision !== approved.credential.resourceRevision)) {
            return failure('broker_credential_replaced');
        }
        const credential = await (async () => {
            if (owner.kind === 'team') {
                if (!canSignHostedVariables(context)) return failure('broker_signer_unavailable');
                const resourceId = pin.teamCredentialResourceId;
                const share = resourceId && await readTeamDeploymentPermission(broker, owner.teamId, pin);
                if (share && !share.ok) return share;
                if (!resourceId || !share || claim.credentialPrincipal.kind !== 'account'
                    || claim.credentialPrincipal.accountId !== share.value.ownerAccountId) return failure('broker_operation_unavailable');
                const { entryDigest, permission } = share.value;
                if (approved && entryDigest !== approved.credentialDigest) return failure('broker_credential_replaced');
                return { ok: true as const, authority: await broker.authority(),
                    teamDeployment: { teamId: owner.teamId, resourceId, repositoryId, permission, entryDigest } };
            }
            const proof = await verifyHostedBrokerTargetClaim(broker, environment.id, link.id, selection);
            if (!proof.ok) return proof;
            const held = await readHostedDeploymentSavedSecretCustody(account, pin, context.signal).catch(error => {
                if (approved && parseActionExecuteFailure(error)?.errorCode === 'resource_changed') return null;
                throw error;
            });
            if (!held) return failure('broker_credential_replaced');
            if (held.kind !== 'broker') return failure('broker_signer_unavailable');
            if (approved && held.entry.entryDigest !== approved.credentialDigest) return failure('broker_credential_replaced');
            return { ok: true as const, entry: held.entry, authority: proof.authority };
        })();
        if (!credential.ok) return credential;
        const repoAccess = claim.repositoryAccess;
        const gitSource = claim.preparedNative?.gitSource;
        const linkedRepositoryId = gitSource?.type === 'github' ? gitSource.repoId
            : gitSource?.type === 'gitlab' ? gitSource.projectId : undefined;
        if (repoAccess?.status !== 'ready' || repoAccess.repository.kind !== gitSource?.type
            || linkedRepositoryId !== repositoryId) return failure('source_unavailable');
        const source = await createProjectSourceActionDeps(account).projectSourcesRead({
            serverId, sourceId: current.environment.projectSourceId,
        }, context);
        if (!source.ok) return 'errorCode' in source ? source : failure(source.error);
        if (!sameScmHostingRepositoryIdentity(readProjectSourceRepositoryIdentityV1(source.source.repository),
            normalizeScmHostingRepositoryIdentity(repoAccess.repository)))
            return failure('source_unavailable');
        const review = { target, targetLocalId, environmentRevision: current.environment.revision,
            targetLinkRevision: link.revision, claim, source: { id: source.source.id, revision: source.source.revision } };
        return { ...credential, review, target: projectNativeJsonValueForTransport({
            target, environmentId, environmentRevision: review.environmentRevision, targetLinkId: link.id,
            targetLinkRevision: review.targetLinkRevision, targetArtifactId: link.contentArtifactId, source: review.source, repositoryId, claim,
        }) };
    }

    async function readHostedVariables(input: ReturnType<typeof DeploymentObservationGetInputV1Schema.parse>,
        current: CurrentEnvironment, context: ActionExecutorContext) {
        const actionId = DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1;
        const placement = resolveHostedVariablesCustody(context);
        if (!placement.ok) return placement;
        const { custody } = placement;
        if (custody.kind === 'none') return storage(actionId, input, context);
        const target = current.targetLinks.find(link => link.id === input.targetLinkId);
        if (!target) return failure('unsupported_action');
        const address = { serverId: account.serverIdentityId ?? input.serverId, environmentId: input.environmentId, targetLinkId: target.id };
        const prepared = await prepareHostedVariablesTarget(custody, current, target, context, address.serverId);
        if (!prepared.ok) return prepared;
        const { brokerTarget } = prepared;
        if (!brokerTarget) return storage(actionId, input, context);
        const brokerJob = await prepareInstalledBrokerPress(brokerTarget.authority, {
            ...brokerTarget.pin, entries: [brokerTarget.credential], actionId, operationId: context.actionRequestId ?? undefined,
            input: projectNativeJsonValueForTransport(DeploymentBrokerVariablesInputV1Schema.parse({ ...brokerTarget.input, role: 'variables.read' })),
        });
        if (!brokerJob) return failure('broker_signer_unavailable');
        const bound = bindHomeDomainHttpRequestV1({
            transport: { ...DEPLOYMENT_HOSTED_VARIABLES_READ_HTTP_TRANSPORT_V1, method: 'POST', preservePathFieldsInBody: true },
            inputSchema: DeploymentHostedBrokerVariablesReadInputV1Schema, input: { ...address, brokerJob },
        });
        const response = await requestHomeDomain({ scope: account.accountLifetime.scope, path: bound.path, method: bound.method,
            input: bound.body, schema: DeploymentActionOutputSchemasV1[actionId], errorSchema: ActionExecuteFailureSchema.shape.errorCode,
            effect: 'read', requestAuthority: account, signal: context.signal,
        });
        return response.ok ? response.value : homeDomainActionFailureFromDomainFailure(actionId, response.failure);
    }

    async function saveHostedBindings(input: DeploymentBindingsPatchInputV1, current: CurrentEnvironment, context: ActionExecutorContext) {
        const actionId = DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1;
        const placement = resolveHostedVariablesCustody(context);
        if (!placement.ok) return placement;
        const { custody } = placement;
        if (custody.kind === 'none' && await account.resolveAccountMode(context.signal) !== 'plain') return failure('unsupported_action');

        const target = current.targetLinks.find(link => link.id === current.environment.runtimeTargetLinkId);
        if (!target || target.source.kind !== 'plugin' || !hasDeploymentArtifactContentV1(target)
            || !hasDeploymentArtifactContentV1(current.environment)) return failure('unsupported_action');
        const address = { serverId: account.serverIdentityId ?? input.serverId, environmentId: input.environmentId,
            expectedRevision: input.expectedRevision, actionOperationId: context.actionRequestId ?? randomUUID(),
            targetLinkId: target.id, expectedTargetLinkRevision: target.revision };
        const send = async (operands: Omit<Extract<DeploymentHostedBindingsSetStorageInputV1, { variables: unknown }>, keyof typeof address>
            | Omit<Extract<DeploymentHostedBindingsSetStorageInputV1, { broker: true }>, keyof typeof address>) => {
            const transport = getActionSpec(actionId).serverTransport;
            if (!transport) return failure('unsupported_action');
            const bound = bindHomeDomainHttpRequestV1({ transport, inputSchema: DeploymentHostedBindingsSetStorageInputV1Schema,
                input: { ...address, ...operands } });
            const response = await requestHomeDomain({ scope: account.accountLifetime.scope, path: bound.path, method: bound.method,
                input: bound.body, schema: DeploymentActionOutputSchemasV1[actionId], errorSchema: ActionExecuteFailureSchema.shape.errorCode,
                effect: 'write', signal: context.signal, ...(context.authority === 'account_automation' ? { authorityCeiling: 'account_automation' as const } : {}),
                requestAuthority: { request: account.request, assertCurrent: () => account.assertResultCurrent('write') },
            });
            return response.ok ? response.value : homeDomainActionFailureFromDomainFailure(actionId, response.failure);
        };
        if (current.environment.revision !== input.expectedRevision) {
            // Home can replay a consumed action even after that action advanced the local revision.
            return send(custody.kind === 'bound' ? { broker: true }
                : { variables: [], variableSecrets: [], referencedSavedSecretRevisions: [] });
        }

        const prepared = await prepareHostedVariablesTarget(custody, current, target, context, address.serverId);
        if (!prepared.ok) return prepared;
        const { brokerTarget } = prepared;
        if (custody.kind === 'bound' && !brokerTarget && await account.resolveAccountMode(context.signal) !== 'plain') {
            return failure('unsupported_action');
        }
        const artifact = await account.readArtifactContent(current.environment.contentArtifactId, {
            includeAssociatedContentOpener: true, signal: context.signal,
        });
        if (!artifact) return failure('deployment_content_unavailable');
        const opened = readDeploymentEnvironmentArtifactV1(current.environment, artifact);
        if (!opened.ok) return failure(opened.error);
        const { definition } = opened.content;
        const keepTheirs = new Set(input.providerVariables?.keepTheirs);
        const bindings = applyEnvironmentSecretBindingsPatchV1(opened.content.bindings, input, randomUUID, {
            railpack: definition.kind === 'repository' && definition.railpack !== undefined,
        }).filter(binding => keepsAuthoredDeploymentVariableBindingV1(binding, keepTheirs));
        const variables = bindings.filter(binding => binding.purpose === 'variable');
        const variableSecrets: { ref: string; resourceRevision: number; value: string }[] = [];
        const savedSecretEntries: { ref: string; resourceRevision: number; entryDigest: string }[] = [];
        const selectedEntries: SelectedBrokerEntry[] = [];
        const openedSecrets = new Set<string>();
        for (const { source } of variables) {
            if (source.kind !== 'secret') continue;
            const { ref, resourceRevision } = source;
            if (resourceRevision === undefined) return failure('secret_missing');
            const key = JSON.stringify([ref, resourceRevision]);
            if (openedSecrets.has(key)) continue;
            const read = await readSavedSecretContentsInContext(account, [ref], context.signal, { expectedRevision: resourceRevision });
            if (!read.ok) return failure(read.failure ? homeDomainFailureCode(read.failure) : read.reason === 'changed' ? 'deployment_conflict' : 'secret_missing');
            const secret = read.contents.get(ref);
            if (secret?.content.v === 1) {
                variableSecrets.push({ ref, resourceRevision, value: secret.content.value });
            } else if (brokerTarget?.mode === 'plain' && secret?.content.v === 4 && secret.content.brokerEntry) {
                const { brokerEntry } = secret.content;
                const signedRef = brokerEntry.signedEntry.entry.ref;
                const parsedRef = parseSavedSecretRefV1(ref);
                if (secret.entry.relationship !== 'owner' || parsedRef.kind !== 'shared_resource' || !('savedSecret' in signedRef)
                    || parsedRef.resourceId !== signedRef.savedSecret || signedRef.revision !== resourceRevision) return failure('secret_use_client_required');
                selectedEntries.push(brokerEntry);
                savedSecretEntries.push({ ref, resourceRevision, entryDigest: brokerEntry.entryDigest });
            } else {
                return failure('secret_use_client_required');
            }
            openedSecrets.add(key);
        }
        const sealed = { variables, providerVariables: input.providerVariables, variableSecrets };
        const referencedSavedSecretRevisions = captureDeploymentBindingSavedSecretRevisionsV1(bindings);
        if (!brokerTarget) return send({ ...sealed, referencedSavedSecretRevisions });

        const candidate = await account.createArtifactDocument({
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: opened.title },
            body: JSON.stringify({ ...opened.content, bindings }),
            savedBy: artifactSavedByFromActionContextV1({ ...context, runtimeAccountId: account.accountId }), signal: context.signal,
        });
        const preparedArtifact = { contentArtifactId: candidate.artifactId, contentHeaderVersion: candidate.revision.headerVersion,
            contentBodyVersion: candidate.revision.bodyVersion };
        const brokerJob = await prepareInstalledBrokerPress(brokerTarget.authority, {
            ...brokerTarget.pin, actionId, operationId: address.actionOperationId, entries: [brokerTarget.credential, ...selectedEntries],
            input: projectNativeJsonValueForTransport(DeploymentBrokerVariablesInputV1Schema.parse({ ...brokerTarget.input,
                role: 'variables.sync', preparedArtifact, referencedSavedSecretRevisions, savedSecretEntries })),
            seal: { wrappingKey: brokerTarget.pin.wrappingKey, value: projectNativeJsonValueForTransport(
                DeploymentBrokerVariablesSealedInputV1Schema.parse(sealed)) },
        });
        return brokerJob ? send({ broker: true, brokerJob }) : failure('broker_signer_unavailable');
    }
    async function saveEnvironmentTelemetryContent(input: DeploymentEnvironmentTelemetrySetInputV1,
        context: ActionExecutorContext) {
        const actionId = DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1;
        const { environmentId, expectedRevision, hostedEvents, posthogProject } = input;
        const read = await storage(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { serverId: input.serverId, environmentId }, context);
        if (isDeploymentActionFailure(read)) return read;
        const current = DeploymentEnvironmentGetResultV1Schema.parse(read);
        if (!current.ok) return failure(current.error);
        if (!hasDeploymentArtifactContentV1(current.environment)) return failure('deployment_content_unavailable');
        const artifact = await account.readArtifactContent(current.environment.contentArtifactId, {
            includeAssociatedContentOpener: true, signal: context.signal,
        });
        if (!artifact) return failure('deployment_content_unavailable');
        const eventsPublicKey = artifact.storageMode === 'e2ee' && hostedEvents ? `pub_${encodeBase64(getRandomBytes(32), 'base64url')}` : undefined;
        let sealedContent: import('@happier-dev/protocol/deployments/deploymentTelemetryV1').DeploymentHostedTelemetrySetStorageInputV1['sealedContent'];
        if (artifact.storageMode === 'e2ee') {
            const opened = readDeploymentEnvironmentArtifactV1(current.environment, artifact);
            if (!opened.ok) return failure(opened.error);
            if (!artifact.sealArtifactJsonBody) return failure('deployment_content_unavailable');
            const content = posthogProject === undefined
                ? withDeploymentHostedEventsV1(opened.content, eventsPublicKey)
                : withDeploymentPosthogProjectV1(opened.content, posthogProject, account.accountId);
            sealedContent = {
                body: await artifact.sealArtifactJsonBody(JSON.stringify(content)),
                ...(eventsPublicKey ? { eventsPublicKeyHash: bytesToHex(sha256(utf8ToBytes(eventsPublicKey))) } : {}),
            };
        }
        const transport = getActionSpec(actionId).serverTransport;
        if (!transport) return failure('unsupported_action');
        const bound = bindHomeDomainHttpRequestV1({ transport, inputSchema: DeploymentHostedTelemetrySetStorageInputV1Schema,
            input: { serverId: account.serverIdentityId ?? input.serverId, environmentId, expectedRevision,
                ...(posthogProject === undefined ? { hostedEvents } : { posthogProject: sealedContent ? 'sealed' : posthogProject }),
                ...(sealedContent ? { sealedContent } : {}) } });
        const response = await requestHomeDomain({ scope: account.accountLifetime.scope, path: bound.path, method: bound.method,
            input: bound.body, schema: DeploymentActionOutputSchemasV1[actionId], errorSchema: ActionExecuteFailureSchema.shape.errorCode,
            effect: 'write', signal: context.signal, ...(context.authority === 'account_automation' ? { authorityCeiling: 'account_automation' as const } : {}),
            requestAuthority: { request: account.request, assertCurrent: () => account.assertResultCurrent('write') },
        });
        if (!response.ok) return homeDomainActionFailureFromDomainFailure(actionId, response.failure);
        const result = response.value;
        if (!result.ok) return failure(result.error);
        return eventsPublicKey && result.revision > expectedRevision ? { ...result, eventsPublicKey } : result;
    }
    const readEnvironmentCreateController = async (input: AuthoredEnvironmentCreateInput,
        context: ActionExecutorContext): ReturnType<typeof resolveDeploymentPreviewExecutionMachineIdV1> => {
        account.assertCurrent();
        if (!areServerProfileIdentifiersEquivalent(input.serverId, account.serverId)) return failure('action_account_scope_changed');
        // Prepared content already names its admitted controller. Only authored
        // previews need the canonical retained-child metadata selection.
        if (!('contentArtifactId' in input) && 'preview' in input && input.preview) {
            const preview = input.preview;
            return resolveDeploymentPreviewExecutionMachineIdV1(input, {
                listEnvironments: query => storage('deployments.environments.list', query, context),
                readTemplateController: () => readEnvironmentController({ serverId: input.serverId,
                    environmentId: preview.templateEnvironmentId }, context),
            });
        }
        const machineId = creationMachine(input);
        return machineId ? { ok: true, machineId } : failure('client_required');
    };
    const instantiateTemplate: NonNullable<ActionExecutorDeps['deploymentTemplateInstantiate']> = async (input, context) => {
        account.assertCurrent();
        if (!areServerProfileIdentifiersEquivalent(input.serverId, account.serverId)) return failure('action_account_scope_changed');
        const selected = await resolveDeploymentTemplateExecutionMachineIdV1(input, async selector => {
            const read = await storage('deployments.environments.get', selector, context);
            return isDeploymentActionFailure(read) ? read : DeploymentEnvironmentGetResultV1Schema.parse(read);
        }, ({ workspace }) => createUiDeploymentWorkspaceMachineReader(account, context)(workspace));
        if (!selected.ok) return selected;
        const result = await machine('deployments.templates.instantiate', input, context, selected.machineId);
        if (!result.ok) return result;
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        return approval.success ? approval.data : DeploymentTemplateInstantiateResultV1Schema.parse(result.result);
    };
    const moveToRepository: NonNullable<ActionExecutorDeps['deploymentMoveToRepository']> = async (input, context) => {
        account.assertCurrent();
        if (!areServerProfileIdentifiersEquivalent(input.serverId, account.serverId)) return failure('action_account_scope_changed');
        const selected = await resolveDeploymentMoveToRepositoryExecutionMachineIdV1(input,
            createUiDeploymentWorkspaceMachineReader(account, context, DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1));
        if (!selected.ok) return selected;
        const result = await machine(DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1, input, context, selected.machineId);
        if (!result.ok) return result;
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        return approval.success ? approval.data : DeploymentMoveToRepositoryResultV1Schema.parse(result.result);
    };
    const deliverEnvironmentRecipients = (route: NonNullable<ActionExecutorDeps['deploymentAction']>) =>
        withDeploymentEnvironmentRecipientDeliveryV1(route, createUiDeploymentContentRecipientPorts(account, route));
    const readTargetDeclarations = async () => {
        account.assertCurrent();
        const read = await readPluginAccountAvailability(account.accountLifetime.scope)
            .ensureCurrentAccountExecutionDeclarations({ family: 'deploymentTargets' });
        account.assertCurrent();
        if (read.kind !== 'available') throw Object.assign(new Error(read.code), { code: read.code });
        return read.declarations;
    };
    return { readEnvironmentController, readEnvironmentCreateController, readPushBrokerTarget,
        deploymentReadArtifactHeaders: async (artifactIds, { signal }) => {
            const results = await account.readArtifactHeaders(artifactIds, { signal });
            return results.map(result => {
                if (result.status === 'rejected') return result;
                const artifact = result.value;
                return { status: 'fulfilled' as const,
                    value: artifact?.isDecrypted && artifact.rawHeader && artifact.bodyVersion !== undefined ? {
                        artifactId: artifact.id,
                        revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
                        header: artifact.rawHeader,
                    } : null };
            });
        },
        // Plain Environment GET dispatch uses the same storage request. Check the
        // captured Account and signal again before disclosing the retained response.
        resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(storage, undefined,
            context => account.assertResultCurrent('read', context.signal)),
        deploymentBrokerCredential: async (actionId, input, context) => {
            const { brokerCredential } = input;
            const { request } = brokerCredential;
            if (!areServerProfileIdentifiersEquivalent(input.serverId, account.serverId)
                || readInstalledBrokerClient() === null || account.credentialAuthorityKind !== 'account'
                || request.homeId !== account.serverIdentityId || request.accountId !== account.accountId) {
                return failure('broker_signer_unavailable');
            }
            const answer = await postDeploymentBrokerCredential(account.accountLifetime.scope, brokerCredential, context.signal, account);
            if (!answer.ok) return homeDomainActionFailureFromDomainFailure(actionId, answer.failure);
            const { resourceRevision } = answer.value;
            if (actionId !== DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1) return { status: 'enrolled', resourceRevision };
            const key = privateDeploymentEnrollmentKey(account.accountLifetime, input.projectSourceId);
            try {
                const retained = privateDeploymentEnrollments.read(key);
                if (!retained || retained.binding.resourceId !== request.resourceId || retained.binding.brokerId !== request.brokerId
                    || retained.binding.resourceRevision >= request.resourceRevision) return { status: 'withdrawn', resourceRevision, localEnrollment: 'unchanged' };
                privateDeploymentEnrollments.removeStrict(key);
                return { status: 'withdrawn', resourceRevision, localEnrollment: 'removed' };
            } catch {
                return { status: 'withdrawn', resourceRevision, localEnrollment: 'failed' };
            }
        },
        deploymentTargetCheck: async (input, context, inspect) => {
            if (!areServerProfileIdentifiersEquivalent(input.serverId, account.serverId)) return failure('action_account_scope_changed');
            if ('brokerInspection' in input) {
                if (readInstalledBrokerClient() === null || context.surface !== 'ui' || context.authority === 'account_automation'
                    || account.credentialAuthorityKind !== 'account' || input.brokerInspection.request.homeId !== account.serverIdentityId
                    || input.brokerInspection.request.accountId !== account.accountId) return failure('broker_signer_unavailable');
                const answer = await requestHomeDomain({ scope: account.accountLifetime.scope, path: DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1,
                    method: 'POST', effect: 'read', requestAuthority: account, schema: DeploymentTargetCheckResultV1Schema,
                    errorSchema: ActionExecuteFailureSchema.shape.errorCode, signal: context.signal,
                    input: { brokerInspection: input.brokerInspection, ...(input.environmentId ? { environmentId: input.environmentId } : {}) } });
                return answer.ok ? answer.value : homeDomainActionFailureFromDomainFailure(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, answer.failure);
            }
            if ('hostedCredential' in input) {
                const { brokerReview, ...reviewed } = input;
                const selection = { ...reviewed, serverId: account.serverIdentityId ?? input.serverId };
                const brokerJob = await signHostedDeploymentTargetRead(account, selection.hostedCredential, context.signal,
                    context.authority === 'present_user', () => {
                        if (!brokerReview) return undefined;
                        const { repository, environmentRevision, inspectActionId, purpose } = brokerReview;
                        const environment = selection.environmentId && environmentRevision !== undefined
                            ? { id: selection.environmentId, revision: environmentRevision } : null;
                        return { kind: 'check', selection, operands: projectHostedDeploymentInspectionOperands({
                            selection, repository, environment, requesterAccountId: account.accountId, target: { inspectActionId, purpose },
                        }) };
                    }).catch((error: unknown) => {
                        const refusal = parseActionExecuteFailure(error);
                        if (!refusal) throw error;
                        return refusal;
                    });
                if (brokerJob && 'ok' in brokerJob) return brokerJob;
                const answer = await requestHomeDomain({ scope: account.accountLifetime.scope, path: DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1,
                    method: 'POST', effect: 'read', requestAuthority: account, schema: DeploymentTargetCheckResultV1Schema,
                    errorSchema: ActionExecuteFailureSchema.shape.errorCode, signal: context.signal,
                    ...(context.authority === 'account_automation' ? { authorityCeiling: 'account_automation' as const } : {}),
                    input: { ...selection, ...(brokerJob ? { brokerJob } : {}) } });
                return answer.ok ? answer.value : homeDomainActionFailureFromDomainFailure(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, answer.failure);
            }
            return checkDeploymentTargetV1(input, {
                accountId: account.accountId, inspect, assertCurrent: () => account.assertCurrent(),
                readSource: () => createProjectSourceActionDeps(account).projectSourcesRead(
                    { serverId: input.serverId, sourceId: input.projectSourceId }, context),
                async readEnvironment(environmentId) {
                    const result = await storage(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { serverId: input.serverId, environmentId }, context);
                    return isDeploymentActionFailure(result) ? result : DeploymentEnvironmentGetResultV1Schema.parse(result);
                },
                async readTarget() {
                    const manifests = await readTargetDeclarations();
                    const target = listDeploymentTargetsFromManifestsV1(manifests).find(
                        item => item.source.kind === 'plugin' && item.source.contribution.pluginId === input.target.pluginId
                            && item.source.contribution.localId === input.target.localId,
                    );
                    return { target, manifests };
                },
                ...deploymentTargetAssociationReads(account, input.serverId, context.signal),
            });
        },
        deploymentSuggestionTargets: async () => {
            const manifests = await readTargetDeclarations();
            return projectDeploymentSuggestionTargetsV1(listDeploymentTargetsFromManifestsV1(manifests), manifests);
        },
        deploymentSuggestionForges: async context => {
            const execution = completeActionResult(await createUiAccountAction({ account })({
                actionId: DEPLOYMENT_SUGGESTIONS_CATALOG_ACTION_ID_V1, input: { projection: 'forges' }, context,
            }));
            requireActionSuccess(execution);
            const catalog = DeploySuggestionCatalogV1AnswerSchema.parse(execution.result);
            const issue = catalog.issues?.find(issue => issue.section === 'forges');
            if (issue) throw Object.assign(new Error(issue.code), { code: issue.code });
            return catalog.forges;
        },
        deploymentPrepare: async (input, context) => {
            const selected = await createUiDeploymentWorkspaceMachineReader(account, context)(input.workspace);
            if (!selected.ok) return selected;
            const result = await machine('deployments.prepare', input, context, selected.machineId);
            if (!result.ok) return result;
            const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
            return approval.success ? approval.data : DeploymentPrepareResultV1Schema.parse(result.result);
        },
        deploymentTemplateInstantiate: instantiateTemplate,
        deploymentMoveToRepository: moveToRepository,
        prepareDeploymentTemplateInstantiation: async ({ input, context }) => {
            const preview = await instantiateTemplate({ ...input, mode: 'preview' }, context);
            if ('ok' in preview) return preview;
            if (preview.kind === 'partial') return failure(preview.errorCode);
            if (preview.kind !== 'preview') return failure('invalid_action_output');
            return { input: input.environment.kind === 'create' && input.deploy === undefined && preview.review.deploy
                ? { ...input, deploy: preview.review.deploy } : input,
                preview: projectNativeJsonValueForTransport(preview.review) };
        },
        prepareDeploymentEnvironmentCreate: async ({ input, context }) => {
            account.assertCurrent();
            if (!areServerProfileIdentifiersEquivalent(input.serverId, account.serverId)) return failure('action_account_scope_changed');
            const selected = await readEnvironmentCreateController(input, context);
            if (!selected.ok) return selected;
            const result = await machine('deployments.environments.create', { ...input, mode: 'preview' }, context, selected.machineId);
            if (!result.ok) return result;
            const preview = DeploymentEnvironmentCreatePreviewV1Schema.safeParse(result.result);
            if (!preview.success || input.definition?.from === 'folder' && !preview.data.review.folder) return failure('invalid_action_output');
            account.assertCurrent();
            return { input: preview.data.input, preview: preview.data.review };
        },
        // A committed Permissions Save delivers the Environment's content to its Source audience.
        deploymentAction: deliverEnvironmentRecipients(async (actionId, input, context) => {
        account.assertCurrent();
        if (!areServerProfileIdentifiersEquivalent(input.serverId, account.serverId)) return failure('action_account_scope_changed');
        if (actionId === DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1 && isDeploymentEnvironmentContentTelemetryV1(input))
            return saveEnvironmentTelemetryContent(DeploymentActionInputSchemasV1[actionId].parse(input), context);
        if (actionId === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 && 'includeTelemetryFunnel' in input && input.includeTelemetryFunnel) {
            const { includeTelemetryFunnel: _includeTelemetryFunnel, ...address } = DeploymentActionInputSchemasV1[actionId].parse(input);
            const read = await storage(actionId, address, context);
            if (isDeploymentActionFailure(read)) return read;
            const detail = DeploymentEnvironmentGetResultV1Schema.parse(read);
            if (!detail.ok) return detail;
            const artifact = hasDeploymentArtifactContentV1(detail.environment)
                ? await account.readArtifactContent(detail.environment.contentArtifactId, { signal: context.signal })
                : null;
            const opened = readDeploymentEnvironmentArtifactV1(detail.environment, artifact);
            account.assertCurrent();
            if (!opened.ok) return { ...failure(opened.error), failureCause: opened.failureCause };
            return { ...detail, telemetryFunnel: opened.content.telemetryFunnel ?? null };
        }
        if (actionId === DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1 && 'projection' in input && input.projection === 'investigation') {
            const { projection, ...address } = DeploymentActionInputSchemasV1[actionId].parse(input);
            const read = await storage(actionId, address, context);
            if (isDeploymentActionFailure(read)) return read;
            const receipt = DeploymentReceiptGetResultV1Schema.parse(read);
            if (!receipt.ok) return receipt;
            return readDeploymentReceiptActionFactsV1(receipt, { ...address, projection }, async deployment => {
                const opened = readDeploymentReceiptArtifactV1(deployment,
                    await account.readArtifactContent(deployment.contentArtifactId, { signal: context.signal }));
                if (!opened.ok) return failure(opened.error);
                const detail = { deployment, content: opened.content };
                const cancellationConsequence = projectDeploymentCancellationConsequenceV1(detail);
                return { ...detail, ...(cancellationConsequence ? { cancellationConsequence } : {}) };
            });
        }
        const placement = resolveActionExecutionPlacementForInput(getActionSpec(actionId), input, context.actionCaller, context.surface ?? 'ui');
        if (actionId !== DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 && actionId !== DEPLOYMENT_PUBLISH_PREPARE_ACTION_ID_V1
            && !isDeploymentEnvironmentPlacementActionV1(actionId, input, placement)) {
            return storage(actionId, input, context);
        }
        const selectedReadInput = isDeploymentReadActionIdV1(actionId)
            ? DeploymentActionInputSchemasV1[actionId].parse(input) : undefined;
        const effectInput = selectedReadInput ?? DeploymentActionInputSchemasV1[actionId].parse(input);
        let machineId: string;
        if (actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1) {
            const create = DeploymentActionInputSchemasV1[actionId].parse(input);
            if (create.controllerMachineId === null) return storage(actionId, create, context);
            const selected = await readEnvironmentCreateController(create, context);
            if (!selected.ok) return selected;
            machineId = selected.machineId;
        }
        else {
            const authoredDataSizeMachineId = resolveKnownDeploymentDataSizeMachineId(actionId, effectInput, context);
            let controller: string | undefined;
            if (actionId === DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1) {
                const update = DeploymentActionInputSchemasV1[actionId].parse(effectInput);
                const { patch, mode, previewWatcher, defaultsFor, creationDefaults, cloudflareWorkerBuilds, ...reference } = update;
                if (patch?.telemetryFunnel && Object.keys(patch).length === 1
                    && !mode && !previewWatcher && !defaultsFor && !creationDefaults && !cloudflareWorkerBuilds) {
                    const selected = await readEnvironmentController(reference, context);
                    if (!selected.ok) return selected;
                    if (selected.machineId === null) {
                        return storage(actionId, { ...reference, hostedTelemetryFunnel: patch.telemetryFunnel }, context);
                    }
                    controller = selected.machineId;
                }
            }
            const authoredBindings = actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1
                ? DeploymentActionInputSchemasV1[DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1].parse(effectInput) : undefined;
            const observation = actionId === DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1
                ? DeploymentObservationGetInputV1Schema.parse(effectInput) : undefined;
            const variablesBinding = authoredBindings && 'set' in authoredBindings ? authoredBindings : undefined;
            const variablesEnvironment: { current?: CurrentEnvironment } = {};
            const selected = await resolveDeploymentEnvironmentExecutionPlacementV1(actionId, effectInput, {
                readEnvironmentController: async address => {
                    if (!variablesBinding && !observation) return readEnvironmentController(address, context, { actionId, input: effectInput });
                    const read = await storage(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, address, context);
                    if (isDeploymentActionFailure(read)) return read;
                    const current = DeploymentEnvironmentGetResultV1Schema.parse(read);
                    if (!current.ok) return failure(current.error);
                    variablesEnvironment.current = current;
                    return { ok: true as const, machineId: current.environment.controllerMachineId };
                },
                knownControllerMachineId: controller ?? authoredDataSizeMachineId,
            });
            if (!selected.ok) return selected;
            if (selected.machineId === null) {
                const current = variablesEnvironment.current;
                if (current && variablesBinding) return saveHostedBindings(variablesBinding, current, context);
                if (current && observation) return readHostedVariables(observation, current, context);
                return storage(actionId, effectInput, context);
            }
            machineId = selected.machineId;
        }
        // The controller owns preparation and approval. Preserve the sealed person/agent origin so its
        // existing review owner can carry a person's review back for native confirmation.
        const result = await machine(actionId, effectInput, context, machineId);
        if (!result.ok) {
            if (actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1 && canRecordDeploymentStopWithoutControllerV1(result))
                return storage(actionId, input, context);
            return result;
        }
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        return approval.success ? approval.data : DeploymentActionOutputSchemasV1[actionId].parse(result.result);
    }) };
}
