import { DeploymentDataParentBranchRefV1Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { createHash } from 'node:crypto';
import { readDeploymentManagedHostedPreviewCleanupV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import { sameStrictJsonValue as isDeepStrictEqual } from '@happier-dev/protocol/json/strictJsonValue';
import { isAgentCaller } from '@happier-dev/protocol/actions/executor/callerContext';
import { readHostReviewedChildOperationV1, isHostAdmittedReviewedChildPolicyV1, readHostAdmittedReviewedChildRoleV1,
    readHostAdmittedReviewedParentV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1, DEPLOYMENT_LOGS_READ_ACTION_ID_V1, DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1,
    DEPLOYMENT_ROOT_ACTION_ROLES_V1,
    isDeploymentRootActionRoleAdmittedV1, isDeploymentTargetLinkActionIdV1, deploymentOperationForRootActionV1,
    deploymentTargetDomainRoleForActionV1, deploymentChildEffectActionIdForRootV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { DEPLOYMENT_WORKER_BUILDS_SETTINGS_CHILD_ROLE_V1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readDeploymentTargetV1 } from './deploymentTargetCatalog';
import { readWorkflowDataCreationResult, workflowDataCreationTargetsSourceBranch, type WorkflowDataCreationResult }
    from './workflowDataCreationResult';
import { DeploymentDataCreationReferenceV1Schema, type DeploymentDataCreationReferenceV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { z } from 'zod/mini';
import { DeploymentRunBranchCreateInputV1Schema, DeploymentRunBranchDeleteInputV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { normalizeStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { DatabaseManagedDeploymentTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { MachineNativeEffectOperation } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import {
    DeploymentTargetRoleInputSchemasV1, DeploymentTargetRoleCommonInputV1Schema, isDeploymentTargetRuntimeRoleV1,
    isDeploymentTargetRoleReadOnlyV1,
    type DeploymentTargetRoleInputV1, type DeploymentTargetRoleCommonInputV1,
    type DeploymentTargetRoleV1,
} from '@happier-dev/protocol/plugins/contributions/v2';
import type { DeploymentEnvironmentDetailV1, DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import type { ResolvedContributionRegistry, ResolvedDeploymentTargetActionRole } from '@/plugins/projection/registry/types';
import type { RegistryConnectedAccountActionFormPurposeAuthorization } from '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations';
import type { StoredCredentials } from '@/persistence';
import { admitDeploymentTargetCredentialPrincipalForHost } from './admitDeploymentTargetCredentialPrincipalForHost';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { createActionExecuteFailureError, parseActionExecuteFailure, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DeploymentTargetInspectDraftInputV1Schema, type DeploymentTargetLinkProviderContentV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';

type ConnectedAccountPurposes = ReturnType<typeof import('@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime').createDaemonConnectedAccountPurposeBindingRuntime>;
type RetainInvocationCleanup = NonNullable<import('@/plugins/runtime/invocation/services/types').PluginInvocationServicesSeed['retainCleanup']>;

export type DeploymentTargetRoleEnvironment = Pick<DeploymentEnvironmentDetailV1, 'environment' | 'targetLinks'> & Readonly<{
    savedSecretRevisions?: readonly Readonly<{ resourceId: string; revision: number }>[];
    /** True when the serving host opened Environment content under its own custodian custody (Q020 M1); callers must never project Environment content fields back to the requester. */
    custodianOpenedEnvironmentContent?: boolean;
}>;

export type DeploymentTargetRoleAdmissionHost<Detail extends DeploymentTargetRoleEnvironment = DeploymentEnvironmentDetailV1 & Readonly<{ custodianOpenedEnvironmentContent?: boolean }>> = Readonly<{
    serverId: string;
    machineId: string;
    installationId?: string;
    credentialOwnerAccountId: string;
    readConnectedAccountPurposes?(retainCleanup?: RetainInvocationCleanup, databaseRead?: DatabaseManagedDeploymentTargetV1): Promise<ConnectedAccountPurposes | null>;
    /** The installed requester can initiate an ordinary picker read with its own Home authorization. */
    admitActionOptions?(input: import('@happier-dev/protocol/actions/actionSpecs').PublicActionInputById['action.options.resolve']): Promise<
        | Readonly<{ ok: true; context: ActionExecutorContext }>
        | import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteFailure>;
    credentials: StoredCredentials;
    savedSecretOperationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
    serverHttpBaseUrl: string;
    resolveRequesterIdentity: import('../readDeploymentSourceIntentForHost').DeploymentSourceRequesterIdentityResolver;
    acquireServiceExportForward?: import('@/deployments/targets/ownServer/ownServerDeploymentHostRuntime').OwnServerDeploymentRuntimeHostInput['acquireServiceExportForward'];
    resolveEnvironmentApprovalScope?: import('@happier-dev/protocol').ActionExecutorDeps['resolveEnvironmentApprovalScope'];
    readEnvironment(request: Readonly<{ environmentId: string; targetLinkId?: string; includeDataTargetLinkContent?: true;
        retainedBuildLog?: true; context: ActionExecutorContext }>): Promise<Detail & DeploymentTargetRoleEnvironment>;
    listEnvironmentInventory?(input: import('@happier-dev/protocol/deployments/deploymentActionsV1').DeploymentEnvironmentListInputV1,
        context: ActionExecutorContext): Promise<unknown>;
    readReceipt(request: Readonly<{ environmentId: string; deploymentId: string; context: ActionExecutorContext }>): Promise<DeploymentReceiptDetailV1>;
    assertCurrent(context: ActionExecutorContext): Promise<void>;
}>;

export type DeploymentTargetRoleAdmissionRequest = Readonly<{
    pluginId: string;
    localId: string;
    bindings: readonly ResolvedDeploymentTargetActionRole[];
    deploymentTargets?: ResolvedContributionRegistry['deploymentTargets'];
    executionTarget: 'account' | 'daemon';
    role?: DeploymentTargetRoleV1;
    /** Host-only pre-reservation admission; never an authored Action operand. */
    phase?: 'preparation' | 'execution';
    /** Authenticated retained Workflow output, supplied only by the host preparation owner. */
    retainedDataCreation?: WorkflowDataCreationResult;
    input: unknown;
    context: ActionExecutorContext;
    purposeAuthorization: RegistryConnectedAccountActionFormPurposeAuthorization | null;
}>;

const refuse = (code: string, phase?: string): never => {
    if (code === 'deployment_access_denied' || phase !== undefined) throw new PluginError({ code,
        failureCause: projectActionFailureCauseV1(new Error(code), phase ?? 'deployment.target.admission') });
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
};

/** Shared current Environment custody for role Actions and in-process database attachments. */
export async function readDeploymentTargetEnvironmentForHost<Detail extends DeploymentTargetRoleEnvironment>(input: Readonly<{
    serverId: string;
    environmentId: string;
    projectSourceId?: string;
    targetLinkId?: string;
    includeDataTargetLinkContent?: true;
    retainedBuildLog?: boolean;
    context: ActionExecutorContext;
}>, host: Pick<DeploymentTargetRoleAdmissionHost<Detail>, 'serverId' | 'readEnvironment'>): Promise<Detail> {
    if (!await isServerProfileHomeIdentity(input.serverId, host.serverId)) return refuse('server_scope_mismatch');
    const detail = await host.readEnvironment({ environmentId: input.environmentId,
        ...(input.targetLinkId ? { targetLinkId: input.targetLinkId } : {}),
        ...(input.includeDataTargetLinkContent ? { includeDataTargetLinkContent: true } : {}),
        ...(input.retainedBuildLog ? { retainedBuildLog: true } : {}), context: input.context });
    const environment = detail.environment;
    if (environment.id !== input.environmentId || !await isServerProfileHomeIdentity(environment.serverId, host.serverId)
        || input.projectSourceId !== undefined && environment.projectSourceId !== input.projectSourceId
        || (!input.retainedBuildLog && environment.deletedAtMs !== undefined) || !environment.capabilities.read) {
        return refuse('deployment_access_denied', 'deployment.target.admission.environment_read');
    }
    return detail;
}

/** The current selected Link and its recorded author remain one host-owned custody decision. */
export function readCurrentDeploymentTargetLinkForHost(detail: DeploymentTargetRoleEnvironment, targetLinkId: string,
    host: Pick<DeploymentTargetRoleAdmissionHost, 'credentialOwnerAccountId'>,
    options: Readonly<{ retainedWorkflow?: boolean; retainedProjectCleanup?: boolean; retainedBuildLog?: boolean }> = {}) {
    const selected = detail.targetLinks.find(entry => entry.targetLink.id === targetLinkId);
    const link = selected?.targetLink;
    if (!selected || !link || !selected.content || link.environmentId !== detail.environment.id || link.source.kind !== 'plugin') {
        return refuse('target_mismatch', 'deployment.target.admission.link_identity');
    }
    const detachedProjectCleanup = options.retainedProjectCleanup && link.role === 'data' && link.detachedAtMs !== undefined;
    if (!options.retainedBuildLog && !detachedProjectCleanup && (link.deletedAtMs !== undefined || link.detachedAtMs !== undefined)) {
        return refuse('target_mismatch', 'deployment.target.admission.link_identity');
    }
    // A personal credential stays with the person who linked it. A Team credential belongs to the Team: the Home
    // decides at each opening whether this person may use it, also after the author has left.
    if (!options.retainedWorkflow && selected.content.credentialPrincipal?.kind !== 'team'
        && (!link.createdByAccountId || link.createdByAccountId !== host.credentialOwnerAccountId)) {
        return refuse('deployment_access_denied', 'deployment.target.admission.link_author');
    }
    return { targetLink: { ...link, source: link.source }, content: selected.content };
}

/** Link and receipt custody compare the same captured provider operands. */
function assertProviderProvenance(scope: 'link' | 'receipt', stored: Partial<DeploymentTargetLinkProviderContentV1>,
    input: Pick<AdmittedRoleInput, 'credentialPrincipal' | 'providerIdentity' | 'providerEnvironment' | 'repositoryAccess' | 'preparedNative'>): void {
    const deny = (family: string) => refuse('deployment_access_denied', `deployment.target.admission.${scope}.${family}`);
    if (!isDeepStrictEqual(stored.credentialPrincipal, input.credentialPrincipal)) deny('credential_principal');
    if (!isDeepStrictEqual(stored.providerIdentity, input.providerIdentity)) deny('provider_identity');
    if (!isDeepStrictEqual(stored.providerEnvironment, input.providerEnvironment)) deny('provider_environment');
    if (!isDeepStrictEqual(stored.repositoryAccess, input.repositoryAccess)) deny('repository_access');
    if (!isDeepStrictEqual(stored.preparedNative, input.preparedNative)) deny('prepared_native');
}
const has = (value: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key);
const preflightSchema = z.extend(DeploymentTargetRoleCommonInputV1Schema, {
    targetLinkId: DeploymentTargetRoleInputSchemasV1.deploy.shape.targetLinkId,
    expectedTargetLinkRevision: DeploymentTargetRoleInputSchemasV1.deploy.shape.expectedTargetLinkRevision,
    previewCleanup: DeploymentTargetRoleInputSchemasV1.teardown.shape.previewCleanup,
});
type AdmittedRoleInput = DeploymentTargetRoleInputV1 | z.infer<typeof preflightSchema>;
type PreEnvironmentDraftReadRole = 'inspect' | 'projects.list' | 'projects.provisionOptions' | 'projects.link';
function isPreEnvironmentDraftReadRole(role: string): role is PreEnvironmentDraftReadRole {
    return role === 'inspect' || role === 'projects.list' || role === 'projects.provisionOptions' || role === 'projects.link';
}
/** Reconstruct the credential selector from the link's existing principal. */
export function readDeploymentLinkCredentialRef(principal: DeploymentTargetLinkProviderContentV1['credentialPrincipal'] | undefined) {
    if (principal?.kind === 'team') return principal.selection.deliveryMode === 'direct' ? principal.selection.disclosedMember
        : { teamId: principal.teamId, selection: principal.selection };
    return principal?.target.kind === 'account' ? principal.target.account : undefined;
}
export type DeploymentTargetRoleAdmissionForHost<Detail extends DeploymentTargetRoleEnvironment = DeploymentEnvironmentDetailV1 & Readonly<{ custodianOpenedEnvironmentContent?: boolean }>> = Readonly<{
    input: DeploymentTargetRoleInputV1 | DeploymentTargetRoleCommonInputV1;
    environment: Detail;
    receipt?: DeploymentReceiptDetailV1;
    role: string;
    branchEffect?: Readonly<{
        input: JsonValue;
        privateConnectionSave?: true;
        providerProjectId?: string;
        createReview?: Readonly<{
            detail: string;
            assertCurrent(signal: AbortSignal): Promise<void>;
        }>;
    }>;
    runDataRemoval?: Readonly<{ runId: string; branchId: string; connections?: WorkflowDataCreationResult['connectionSave'] }>;
    /** Existing accepted native mutation, captured once by role admission. */
    workloadControl?: MachineNativeEffectOperation;
    /** Actual effect custody selected once at ordinary daemon role admission. */
    executionEnvironment?: Readonly<{ phase: 'runtime'; machineId: string; installationId: string }>;
}> | Readonly<{ input: DeploymentTargetRoleInputV1; role: PreEnvironmentDraftReadRole | 'branches.delete' | 'projects.delete' | 'projects.observe' | 'domains.add' | 'domains.remove' | 'domains.verify' | 'variables.read' | 'variables.sync'; environment?: never; receipt?: never; executionEnvironment?: never; workloadControl?: never; branchEffect?: never; runDataRemoval?: never;
    /** The accepted teardown receipt its executor handed to this reviewed removal child. */
    acceptedReceipt?: NonNullable<NonNullable<ActionExecutorContext['invocationServices']>['deploymentAcceptedReceipt']> }>;
/** The accepted receipt an executor hands its reviewed child, read back by the teardown child arm below. */
export function acceptedReceiptOperand(receipt: Pick<DeploymentReceiptDetailV1, 'deployment'>):
    NonNullable<NonNullable<ActionExecutorContext['invocationServices']>['deploymentAcceptedReceipt']> {
    return { deploymentId: receipt.deployment.id, environmentId: receipt.deployment.environmentId,
        targetLinkId: receipt.deployment.targetLinkId, operationId: receipt.deployment.actionOperationId };
}
function roleName(role: string): role is DeploymentTargetRoleV1 {
    return has(DeploymentTargetRoleInputSchemasV1, role);
}

/** Project shared custody only; the incumbent Action parser retains product-specific operands. */
function projectPreparationInput<TSchema extends z.ZodMiniObject>(value: unknown, schema: TSchema): z.output<TSchema> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const selected = Object.fromEntries(Object.keys(schema.shape).filter(key => has(value, key))
        .map(key => [key, Reflect.get(value, key)]));
    const parsed = z.safeParse(schema, selected);
    return parsed.success ? parsed.data : null;
}

/**
 * One admission owner for routed preparation and direct qualified execution.
 * Readers open only the selected Environment/link/receipt under captured custody.
 */
export async function admitDeploymentTargetRoleForHost<Detail extends DeploymentTargetRoleEnvironment>(request: DeploymentTargetRoleAdmissionRequest,
    host: DeploymentTargetRoleAdmissionHost<Detail>): Promise<DeploymentTargetRoleAdmissionForHost<Detail>> {
    request.context.signal?.throwIfAborted();
    const bindings = request.bindings.filter(binding => roleName(binding.role) && (!request.role || request.role === binding.role));
    if (!bindings.length) return refuse('deployment_target_role_unavailable');
    const preparation = request.phase === 'preparation';
    const { actionCaller, executionRunWorkflowRunId, externalActionExecutionAuthorization, actionRequestId,
        readWorkflowInvocation, workflowSessionInput } = request.context;
    const origin = externalActionExecutionAuthorization?.binding.workflowActionOrigin;
    const runId = origin && origin.requestId === actionRequestId ? origin.runId
        : actionCaller?.kind === 'workflowRun' && actionCaller.runId === executionRunWorkflowRunId ? actionCaller.runId : undefined;
    const branchCreate = bindings.every(entry => entry.role === 'branches.create');
    const branchDelete = bindings.every(entry => entry.role === 'branches.delete');
    const shortCreate = !preparation && branchCreate && DeploymentRunBranchCreateInputV1Schema.safeParse(request.input);
    const shortDelete = !preparation && branchDelete && DeploymentRunBranchDeleteInputV1Schema.safeParse(request.input);
    const linkChoice = shortCreate && shortCreate.success ? shortCreate.data : undefined;
    const shortRemoval = shortDelete && shortDelete.success;
    const correlation = !preparation && (branchCreate || branchDelete) && isRecord(request.input) ? request.input.correlation : undefined;
    if (branchCreate && isRecord(correlation) && 'runId' in correlation && correlation.runId !== runId) return refuse('action_forbidden');
    const branchCreationCorrelation = !preparation && branchCreate && correlation === undefined && runId
        && workflowSessionInput?.purpose === 'invocation' && workflowSessionInput.runId === runId
        ? { runId, invocationId: workflowSessionInput.invocationRecordId } : undefined;
    if (linkChoice && !branchCreationCorrelation) return refuse('action_forbidden');
    const loadRunCreation = async (value: unknown) => {
        const reference = DeploymentDataCreationReferenceV1Schema.safeParse(value);
        if (!reference.success) return refuse('deployment_invalid');
        if (runId !== reference.data.runId || !readWorkflowInvocation) return refuse('action_forbidden');
        const opened = await readWorkflowInvocation(reference.data);
        const failure = parseActionExecuteFailure(opened);
        if (failure) throw createActionExecuteFailureError(failure);
        const creation = readWorkflowDataCreationResult(opened, reference.data);
        if (!creation.runOwned) return refuse('target_mismatch');
        return creation;
    };
    let runCreation = shortRemoval ? await loadRunCreation(correlation) : undefined;
    const selected = linkChoice ?? (shortRemoval ? runCreation?.link : undefined);
    const selectedDetail = selected && await readDeploymentTargetEnvironmentForHost({
        serverId: host.serverId, environmentId: selected.environmentId, targetLinkId: selected.targetLinkId, context: request.context,
    }, host);
    const selectedLink = selected && selectedDetail && readCurrentDeploymentTargetLinkForHost(selectedDetail, selected.targetLinkId, host);
    let operands = request.input;
    if (selectedLink && selectedDetail) {
        const { content, targetLink } = selectedLink;
        let connectionSave;
        if (linkChoice) {
            const target = readDeploymentTargetV1(targetLink.source, request.deploymentTargets);
            const connection = target?.role === 'data' ? target.dataV1?.connectionSecret : undefined;
            const template = connection?.previewInput;
            const { id, purpose, labels } = template ?? {};
            if (!connection?.previewSaveDuringBranchCreate || id?.kind !== 'literal' || typeof id.value !== 'string'
                || purpose?.kind !== 'literal' || typeof purpose.value !== 'string' || labels?.kind !== 'literal') {
                return refuse('deployment_target_role_unavailable');
            }
            // This branch belongs to the admitted Run. Its connection has no audience grants.
            connectionSave = { id: id.value, purpose: purpose.value, labels: labels.value, audience: {} };
        }
        const credentialRef = readDeploymentLinkCredentialRef(content.credentialPrincipal);
        // The link's schema records its provider identity together with its principal.
        if (!credentialRef || !content.providerIdentity) return refuse('deployment_target_role_unavailable');
        const name = linkChoice && branchCreationCorrelation
            ? `happier-run-${createHash('sha256').update(JSON.stringify([branchCreationCorrelation.runId,
                branchCreationCorrelation.invocationId])).digest('hex').slice(0, 32)}`
            : undefined;
        const { parentBranchId, ...createChoice } = linkChoice ?? {};
        operands = {
            ...(name ? { name } : {}),
            ...(linkChoice ? createChoice : shortDelete && shortDelete.success ? shortDelete.data : {}),
            ...(parentBranchId === undefined ? {} : { parentBranchRef: {
                providerProjectId: content.providerIdentity.providerResourceId, branchId: parentBranchId,
            } }),
            serverId: host.serverId, environmentId: selectedDetail.environment.id, expectedRevision: selectedDetail.environment.revision,
            targetLinkId: targetLink.id, expectedTargetLinkRevision: targetLink.revision,
            credentialPrincipal: content.credentialPrincipal, credentialRef,
            providerIdentity: runCreation?.result.providerIdentity ?? content.providerIdentity,
            providerEnvironment: runCreation?.result.providerEnvironment ?? content.providerEnvironment,
            ...(content.repositoryAccess !== undefined ? { repositoryAccess: content.repositoryAccess } : {}),
            ...(content.preparedNative !== undefined ? { preparedNative: content.preparedNative } : {}),
            ...(runCreation ? { branchId: runCreation.result.providerIdentity.providerEnvironment } : {}),
            ...connectionSave,
        };
    }
    const parsed: { binding: ResolvedDeploymentTargetActionRole; input: AdmittedRoleInput }[] = [];
    for (const binding of bindings) {
        if (!roleName(binding.role)) continue;
        if (preparation && binding.role !== 'create' && !binding.role.includes('.')) {
            const value = projectPreparationInput(request.input, preflightSchema);
            if (value) parsed.push({ binding, input: value });
            continue;
        }
        if (binding.role === 'inspect' || binding.role === 'link' || binding.role.includes('.')) {
            // Inspect also answers the pre-Create notice draft, which names no provider resource yet.
            const value = projectPreparationInput(operands, DeploymentTargetRoleInputSchemasV1[binding.role])
                ?? (binding.role === 'inspect' ? projectPreparationInput(request.input, DeploymentTargetInspectDraftInputV1Schema) : null);
            if (value) parsed.push({ binding, input: value });
        } else {
            const value = DeploymentTargetRoleInputSchemasV1[binding.role].safeParse(request.input);
            if (value.success) parsed.push({ binding, input: value.data });
        }
    }
    if (!parsed.length) return refuse('deployment_invalid');
    // A preparation role may share an Action with a lifecycle role. Its
    // custody projection must never erase a successfully parsed receipt.
    const lifecycle = parsed.filter(entry => 'deploymentId' in entry.input);
    const matched = lifecycle.length ? lifecycle : parsed;
    const mutating = matched.some(({ binding }) => !isDeploymentTargetRoleReadOnlyV1(binding.role));
    // A managed query selects a live data link rather than a historical receipt.
    // Its provider/custody path must therefore begin from the exact current
    // Environment and Link, even though the query itself is read-only.
    let input = matched[0]!.input;
    const actionId = formatQualifiedPluginActionId({ pluginId: request.pluginId, localId: request.localId });
    const reviewed = readHostReviewedChildOperationV1(request.context, actionId, request.input);
    const admittedReviewedChild = isHostAdmittedReviewedChildPolicyV1(reviewed, actionId, request.input);
    const parent = reviewed?.parent;
    const buildsChoice = matched.some(entry => entry.binding.targetKind === 'cloudflare-workers') && isRecord(request.input)
        ? request.input.buildTokenChoice : undefined;
    if (buildsChoice !== undefined && (!admittedReviewedChild || parent?.actionId !== DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1
        || readHostAdmittedReviewedChildRoleV1(request.context, actionId, request.input) !== DEPLOYMENT_WORKER_BUILDS_SETTINGS_CHILD_ROLE_V1
        || !matched.every(entry => entry.binding.role === 'link' && entry.binding.targetKind === 'cloudflare-workers')
        || !isRecord(parent.input.cloudflareWorkerBuilds) || parent.input.cloudflareWorkerBuilds.choice !== buildsChoice
        || parent.input.cloudflareWorkerBuilds.targetLinkId !== input.targetLinkId
        || parent.input.cloudflareWorkerBuilds.expectedTargetLinkRevision !== input.expectedTargetLinkRevision
        || parent.input.serverId !== input.serverId || parent.input.environmentId !== input.environmentId
        || parent.input.expectedRevision !== input.expectedRevision)) return refuse('action_forbidden');
    // Accepted receipt reads carry custody, not permission to start another job.
    // Consume the host's existing admission for this exact operation instead of
    // re-admitting it from that deliberately read-only Environment projection.
    const admittedParent = admittedReviewedChild
        ? parent : readHostAdmittedReviewedParentV1(request.context.hostReviewedChild);
    if (admittedParent && DEPLOYMENT_ROOT_ACTION_ROLES_V1.has(admittedParent.actionId)
        && !matched.some(entry => isDeploymentRootActionRoleAdmittedV1(admittedParent.actionId, entry.binding.role))) {
        return refuse('action_forbidden');
    }
    if (matched.some(entry => entry.binding.role === 'create')
        && (matched.some(entry => entry.binding.role !== 'create')
            || !parent || !isDeploymentTargetLinkActionIdV1(parent.actionId)
            || parent.input.serverId !== input.serverId || parent.input.environmentId !== input.environmentId
            || parent.input.expectedRevision !== input.expectedRevision
            || !admittedReviewedChild)) return refuse('action_forbidden');
    const domainRole = parent && deploymentTargetDomainRoleForActionV1(
        deploymentChildEffectActionIdForRootV1(parent.actionId, undefined, 'deployments.domains.remove') ?? parent.actionId);
    if (!preparation && parent && domainRole && matched.every(entry => entry.binding.role === domainRole)
        && parent.input.serverId === input.serverId && parent.input.environmentId === input.environmentId
        && 'domainId' in input && (parent.input.domainId === undefined || parent.input.domainId === input.domainId)
        && admittedReviewedChild) {
        return { input, role: domainRole };
    }
    const variablesRole = matched.every(entry => entry.binding.role === 'variables.sync') ? 'variables.sync'
        : matched.every(entry => entry.binding.role === 'variables.read') ? 'variables.read' : null;
    const variablesParent = variablesRole === 'variables.sync'
        ? parent?.actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 || parent?.actionId === DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1
        : parent?.actionId === DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1;
    if (!preparation && variablesRole && parent && variablesParent && 'owned' in input
        && parent.input.serverId === input.serverId && parent.input.environmentId === input.environmentId
        && (variablesRole === 'variables.sync' ? parent.input.expectedRevision === input.expectedRevision
            : parent.input.targetLinkId === input.targetLinkId && parent.input.variables === true)
        && admittedReviewedChild) {
        return { input, role: variablesRole };
    }
    if (!preparation && variablesRole === 'variables.sync') return refuse('action_forbidden');
    const parentOperation = admittedParent && deploymentOperationForRootActionV1(admittedParent.actionId);
    const acceptance = request.context.operationAcceptance;
    // A compact Rollback approves the retained receipt. Preparation resolves its
    // current runtime Link, which is still checked against the accepted receipt below.
    let admittedOperation = !preparation && 'deploymentId' in input
        && admittedParent?.input.serverId === input.serverId
        && admittedParent.input.environmentId === input.environmentId
        && (admittedParent.input.targetLinkId === input.targetLinkId
            || (parentOperation === 'rollback' && admittedParent.input.targetLinkId === undefined
                && 'priorDeployment' in input && input.priorDeployment.environmentId === input.environmentId
                && admittedParent.input.deploymentId === input.priorDeployment.deploymentId))
        ? parentOperation ?? undefined : undefined;
    // A Deploy or Rollback can reserve its receipt without an interactive review.
    // Match the host operation here; the accepted receipt still binds the effect below.
    if (!admittedParent && !preparation && acceptance?.actionId && 'deploymentId' in input && acceptance.operationId === input.actionOperationId) {
        admittedOperation = deploymentOperationForRootActionV1(acceptance.actionId);
    }
    const reviewedTeardownRole = matched.every(entry => entry.binding.role === 'branches.delete') ? 'branches.delete'
        : matched.every(entry => entry.binding.role === 'projects.delete') ? 'projects.delete'
            : matched.every(entry => entry.binding.role === 'projects.observe') ? 'projects.observe' : null;
    if (!preparation && reviewedTeardownRole
        && parent?.actionId === 'deployments.teardown'
        && parent.input.serverId === input.serverId && parent.input.environmentId === input.environmentId
        && parent.input.targetLinkId === input.targetLinkId
        && admittedReviewedChild) {
        // The accepted teardown's executor hands this child its receipt; the child spends that
        // admitted operation (a Team credential binds to it) and never admits another one.
        const accepted = request.context.invocationServices?.deploymentAcceptedReceipt;
        const acceptedReceipt = accepted?.environmentId === input.environmentId && accepted.targetLinkId === input.targetLinkId
            ? accepted : undefined;
        return { input: DeploymentTargetRoleInputSchemasV1[reviewedTeardownRole].parse(input), role: reviewedTeardownRole,
            ...(acceptedReceipt ? { acceptedReceipt } : {}) };
    }
    if (!preparation && isAgentCaller(request.context) && matched.some(entry => entry.binding.role === 'projects.delete')) {
        return refuse('action_forbidden');
    }
    // Paired deletes consume the exact captured invocation and the selected link's custody.
    if (!shortRemoval && branchDelete && isRecord(correlation) && 'runId' in correlation) {
        runCreation = await loadRunCreation(correlation);
    }
    if (runCreation && (runCreation.link.environmentId !== input.environmentId || runCreation.link.targetLinkId !== input.targetLinkId
        || !shortRemoval && runCreation.input && (runCreation.input.serverId !== input.serverId
            || !isDeepStrictEqual(runCreation.input.credentialRef, input.credentialRef)))) return refuse('target_mismatch');
    const retained = preparation && branchDelete ? request.retainedDataCreation : runCreation?.result;
    const principal = admitDeploymentTargetCredentialPrincipalForHost(input, host.credentialOwnerAccountId);
    const authorization = request.purposeAuthorization;
    const credentialService = 'service' in input.credentialRef ? input.credentialRef.service : undefined;
    if (!authorization || authorization.action.pluginId !== request.pluginId || authorization.action.localId !== request.localId
        || (!('selection' in input.credentialRef)
            && (!credentialService
                || !authorization.serviceRefs.some(service => isDeepStrictEqual(service, credentialService))))) {
        return refuse('deployment_access_denied', 'deployment.target.admission.purpose_authorization');
    }
    if (!input.environmentId) {
        if (!await isServerProfileHomeIdentity(input.serverId, host.serverId)) return refuse('server_scope_mismatch');
        // Pre-Environment read-only preparation (draft Check, managed data project/option/link reads)
        // inspects the caller's own provider resource before any Environment exists
        // (DeploymentTargetPreparationBaseV1). Its own credential principal and the Action's declared
        // purpose, admitted above, are the whole authority; persisted links and mutating roles need their Environment.
        if (!input.targetLinkId && isDeepStrictEqual(principal.purpose, authorization.purpose)
            && matched.every(entry => isPreEnvironmentDraftReadRole(entry.binding.role))) {
            const draftRole = matched[0]!.binding.role;
            if (isPreEnvironmentDraftReadRole(draftRole)) {
                if (draftRole === 'inspect') {
                    const inspected = DeploymentTargetRoleInputSchemasV1.inspect.safeParse(input);
                    return { input: inspected.success ? inspected.data : DeploymentTargetInspectDraftInputV1Schema.parse(input), role: 'inspect' };
                }
                return { input: DeploymentTargetRoleInputSchemasV1[draftRole].parse(input), role: draftRole };
            }
        }
        return refuse('deployment_access_denied', 'deployment.target.admission.environment_read');
    }
    // The Home can admit this specific historical build log after removal.
    // The recorded Link and receipt still supply provider and credential custody.
    const actionBinding = externalActionExecutionAuthorization?.binding;
    const logAdmission = actionBinding?.deploymentReadAdmission;
    const retainedBuildLog = !preparation && matched.every(({ binding }) => binding.role === 'logs.build')
        && actionBinding?.actionId === DEPLOYMENT_LOGS_READ_ACTION_ID_V1
        && logAdmission?.actionId === DEPLOYMENT_LOGS_READ_ACTION_ID_V1 && logAdmission.kind === 'build'
        && logAdmission.environmentId === input.environmentId
        && 'deploymentId' in input && logAdmission.deploymentId === input.deploymentId
        && (logAdmission.targetLinkId === undefined || logAdmission.targetLinkId === input.targetLinkId);
    const detail = selectedDetail ?? await readDeploymentTargetEnvironmentForHost({ serverId: input.serverId, environmentId: input.environmentId,
        ...(input.targetLinkId ? { targetLinkId: input.targetLinkId } : {}), retainedBuildLog, context: request.context }, host);
    const environment = detail.environment;
    if (mutating && !runCreation && environment.revision !== input.expectedRevision) return refuse('deployment_conflict');
    if (buildsChoice !== undefined && environment.runtimeTargetLinkId !== input.targetLinkId) return refuse('target_mismatch');
    let candidates = matched;
    let executionEnvironment: Readonly<{ phase: 'runtime'; machineId: string; installationId: string }> | undefined;
    let linkOrigin: DeploymentTargetLinkProviderContentV1['providerResourceOrigin'];
    if (input.targetLinkId) {
        const { targetLink: link, content } = selectedLink ?? readCurrentDeploymentTargetLinkForHost(detail, input.targetLinkId, host, {
            retainedWorkflow: preparation && Boolean(retained),
            retainedProjectCleanup: preparation && request.role === 'projects.delete',
            retainedBuildLog,
        });
        linkOrigin = content.providerResourceOrigin;
        candidates = candidates.filter(({ binding }) => link.role === (isDeploymentTargetRuntimeRoleV1(binding.role) ? 'runtime' : 'data')
            && link.source.kind === 'plugin'
            && link.source.contribution.pluginId === request.pluginId && link.source.contribution.localId === binding.targetLocalId
            && link.targetKind === binding.targetKind);
        if (!candidates.length) return refuse('target_mismatch', 'deployment.target.admission.link_identity');
        if (mutating && !runCreation && link.revision !== input.expectedTargetLinkRevision) return refuse('deployment_conflict');
        if (retained && (link.source.contribution.pluginId !== retained.source.pluginId
            || link.source.contribution.localId !== retained.source.localId
            || !isDeepStrictEqual(retained.deleteAction, { pluginId: request.pluginId, localId: request.localId })
            || !isDeepStrictEqual(retained.providerIdentity, input.providerIdentity)
            || !isDeepStrictEqual(retained.providerEnvironment, input.providerEnvironment))) return refuse('target_mismatch');
        if ((branchCreationCorrelation || runCreation) && input.preparedNative === undefined && content.preparedNative !== undefined) {
            input = { ...input, preparedNative: content.preparedNative };
        }
        if (runCreation) {
            if (!content.providerIdentity || workflowDataCreationTargetsSourceBranch(runCreation, content.providerIdentity)
                || content.providerIdentity.providerAccountId !== runCreation.result.providerIdentity.providerAccountId
                || !shortRemoval && (content.providerIdentity.providerResourceId !== runCreation.result.providerIdentity.providerResourceId
                    || runCreation.input && !isDeepStrictEqual(input.credentialPrincipal, runCreation.input.credentialPrincipal))) return refuse('target_mismatch');
            // Live Link custody still owns the credentials and setup; the exact child above owns branch selection.
            assertProviderProvenance('link', { ...content, providerIdentity: runCreation.result.providerIdentity,
                providerEnvironment: runCreation.result.providerEnvironment }, input);
        } else if (!retained) assertProviderProvenance('link', content, input);
        const managedPreview = readDeploymentManagedHostedPreviewCleanupV1(environment, link, content);
        const previewCleanup = 'previewCleanup' in input ? input.previewCleanup : undefined;
        if (previewCleanup !== undefined && !isDeepStrictEqual(previewCleanup, managedPreview))
            return refuse('target_mismatch', 'deployment.target.admission.preview_cleanup');
        if (variablesRole
            && ('managedPreviewEnvironmentId' in input ? input.managedPreviewEnvironmentId : undefined) !== managedPreview?.environmentId)
            return refuse('target_mismatch', 'deployment.target.admission.preview_variables');
        if (candidates.some(({ binding }) => binding.role === 'projects.delete'
            || binding.role === 'teardown' && previewCleanup === undefined)
            && content.providerResourceOrigin !== 'created') {
            return refuse('deployment_access_denied', 'deployment.target.admission.resource_origin');
        }
        if (variablesRole && (!('owned' in input) || !isDeepStrictEqual(managedPreview ? [] : content.ownedVariables ?? [], input.owned)))
            return refuse('deployment_access_denied', 'deployment.target.admission.owned_variables');
        if (variablesRole === 'variables.sync' && environment.runtimeTargetLinkId !== link.id) return refuse('target_mismatch');
        const telemetryDestinations = 'telemetryDestination' in input ? input.telemetryDestination?.owned
            : 'ownedTelemetryDestinations' in input ? input.ownedTelemetryDestinations : undefined;
        if ((telemetryDestinations !== undefined || !preparation && candidates.some(({ binding }) => binding.role === 'teardown'))
            && !isDeepStrictEqual(content.ownedTelemetryDestinations ?? [], telemetryDestinations ?? []))
            return refuse('deployment_access_denied', 'deployment.target.admission.owned_telemetry_destinations');
        if (request.executionTarget === 'daemon' && !candidates.some(candidate => candidate.binding.role.includes('.') || candidate.binding.role === 'uploadDeploy')) {
            if (!link.machineId || !link.installationId) return refuse('machine_unavailable');
            if (preparation ? environment.controllerMachineId !== host.machineId
                : !host.installationId || link.machineId !== host.machineId || link.installationId !== host.installationId) return refuse('machine_unavailable');
            if (!preparation) executionEnvironment = { phase: 'runtime', machineId: link.machineId, installationId: link.installationId };
        }
    } else {
        if (!candidates.every(candidate => candidate.binding.role === 'create' || candidate.binding.role === 'inspect' || candidate.binding.role === 'link'
            || candidate.binding.role.startsWith('projects.'))) return refuse('target_mismatch');
        if (candidates.some(candidate => (candidate.binding.role === 'link' || candidate.binding.role === 'create')) && !environment.capabilities.manageTargets)
            return refuse('deployment_access_denied', 'deployment.target.admission.link_manage');
        // Initial intent has no stored provenance yet; it must spend its own
        // actual declaration-derived purpose rather than an arbitrary consumer.
        if (!isDeepStrictEqual(principal.purpose, authorization.purpose))
            return refuse('deployment_access_denied', 'deployment.target.admission.initial_purpose');
    }
    if ((request.executionTarget === 'account' || candidates.some(candidate => candidate.binding.role === 'create') || candidates.some(candidate => candidate.binding.role.includes('.') || candidate.binding.role === 'uploadDeploy'))
        && environment.controllerMachineId !== host.machineId) return refuse('machine_unavailable');
    candidates = candidates.filter(({ binding }) => isDeploymentTargetRoleReadOnlyV1(binding.role)
        ? environment.capabilities.read : binding.role === 'variables.sync' ? environment.capabilities.manageBindings : ['create', 'link', 'projects.provision', 'projects.delete', 'connectionSecret.save', 'domains.add', 'domains.remove'].includes(binding.role)
            ? environment.capabilities.manageTargets : environment.capabilities.deploy
                || admittedOperation === (binding.role === 'uploadDeploy' ? 'deploy' : binding.role));
    if (!candidates.length) return refuse('deployment_access_denied', 'deployment.target.admission.role_capability');
    // The existing preview relation, a retained branch-creation capture, or recorded createdBranch provenance is branch-deletion authority.
    if (candidates.some(({ binding }) => binding.role === 'branches.delete')
        && environment.purpose !== 'preview'
        && linkOrigin !== 'createdBranch'
        && !retained) {
        return refuse('deployment_access_denied', 'deployment.target.admission.preview_purpose');
    }
    if (candidates.some(({ binding }) => ['deploy', 'uploadDeploy', 'rollback', 'promote'].includes(binding.role))
        && environment.runtimeTargetLinkId !== input.targetLinkId) return refuse('target_mismatch');
    let receipt: DeploymentReceiptDetailV1 | undefined;
    let workloadControl: MachineNativeEffectOperation | undefined;
    if (!preparation && 'deploymentId' in input) {
        const linkAbsenceObserve = candidates.every(({ binding }) => binding.role === 'observe')
            && input.operation === 'teardown'
            && input.deploymentId === input.targetLinkId
            && input.expectedDeploymentRevision === input.expectedTargetLinkRevision
            && input.providerDeploymentId === undefined;
        if (!linkAbsenceObserve) {
            receipt = await host.readReceipt({ environmentId: environment.id, deploymentId: input.deploymentId, context: request.context });
            const header = receipt.deployment;
            if (header.id !== input.deploymentId || header.environmentId !== environment.id || header.targetLinkId !== input.targetLinkId
                || header.actionOperationId !== input.actionOperationId) return refuse('target_mismatch');
            if (input.operation !== undefined && input.operation !== header.operation
                || candidates.some(({ binding }) => binding.role === 'observe')
                    && (header.operation === 'promote' || header.operation === 'rollback') && input.operation !== header.operation) {
                return refuse('target_mismatch');
            }
            const logsRead = candidates.every(({ binding }) => binding.role.startsWith('logs.'));
            // A running deployment writes its receipt at each step; its log stays readable meanwhile.
            if (!logsRead && header.revision !== input.expectedDeploymentRevision) return refuse('deployment_conflict');
            const observe = candidates.every(({ binding }) => binding.role === 'observe' || binding.role.startsWith('logs.'));
            const cancel = candidates.every(({ binding }) => binding.role === 'cancel');
            if (!observe) {
                const accepted = header.acceptedExecution;
                if (!accepted || accepted.controller.machineId !== environment.controllerMachineId
                    || (accepted.controller.machineId === host.machineId
                        ? !host.installationId || accepted.controller.installationId !== host.installationId
                        : !executionEnvironment)) return refuse('machine_unavailable');
                if (cancel ? ['succeeded', 'running_unverified', 'failed', 'cancelled'].includes(header.state)
                    // A retried removal is running again before it reaches the provider.
                    : header.state !== 'queued' && !(header.state === 'running' && header.operation === 'teardown')) return refuse('deployment_conflict');
                if (!cancel && header.cancelRequestedAtMs !== undefined) return refuse('cancelled');
                if (!cancel && request.context.operationAcceptance?.operationId !== input.actionOperationId) return refuse('operation_unavailable');
                const operations: readonly string[] = candidates.map(({ binding }) => binding.role === 'uploadDeploy' ? 'deploy' : binding.role);
                if (!cancel && !operations.includes(header.operation)) return refuse('target_mismatch');
                workloadControl = { operationId: header.actionOperationId,
                    kind: `deployments.${candidates[0]!.binding.role}`,
                    ...(request.context.signal ? { signal: request.context.signal } : {}) };
            }
            const platform = receipt.content.platform;
            // Logs and Stop address the receipt's recorded deployment even after a Link edit.
            // Account/target provenance is still compared against both the live Link and this receipt.
            const cancelsRecordedDeployment = cancel && input.providerDeploymentId !== undefined;
            if (!platform || !logsRead && !cancelsRecordedDeployment && platform.targetLinkRevision !== input.expectedTargetLinkRevision)
                return refuse('deployment_access_denied', 'deployment.target.admission.receipt.target_link_revision');
            assertProviderProvenance('receipt', platform, input);
            if ('sourceIntent' in input && (!isDeepStrictEqual(receipt.content.sourceIntent, input.sourceIntent)
                || receipt.content.sourceMethod !== input.sourceMethod)) return refuse('deployment_conflict');
            if (input.providerDeploymentId !== undefined && platform.observation.providerDeploymentId !== input.providerDeploymentId) return refuse('target_mismatch');
            if ('priorDeployment' in input) {
                const prior = input.priorDeployment;
                const expected = candidates.some(candidate => candidate.binding.role === 'rollback')
                    ? header.rollbackOfDeploymentId : header.promotedFromDeploymentId;
                if (expected !== prior.deploymentId) return refuse('target_mismatch');
                const needsPriorEnvironmentCheck = !candidates.some(({ binding }) => binding.role === admittedOperation);
                let previous: DeploymentReceiptDetailV1;
                if (needsPriorEnvironmentCheck && prior.environmentId === environment.id) {
                    if (environment.deletedAtMs !== undefined || !environment.capabilities.deploy) {
                        return refuse('deployment_access_denied', 'deployment.target.admission.prior_environment');
                    }
                    previous = await host.readReceipt({ environmentId: prior.environmentId, deploymentId: prior.deploymentId, context: request.context });
                } else if (needsPriorEnvironmentCheck) {
                    const [sourceOutcome, previousOutcome] = await Promise.allSettled([
                        host.readEnvironment({ environmentId: prior.environmentId, context: request.context }),
                        host.readReceipt({ environmentId: prior.environmentId, deploymentId: prior.deploymentId, context: request.context }),
                    ]);
                    if (sourceOutcome.status === 'rejected') throw sourceOutcome.reason;
                    const source = sourceOutcome.value;
                    if (source.environment.id !== prior.environmentId || source.environment.deletedAtMs !== undefined
                        || !source.environment.capabilities.deploy)
                        return refuse('deployment_access_denied', 'deployment.target.admission.prior_environment');
                    if (previousOutcome.status === 'rejected') throw previousOutcome.reason;
                    previous = previousOutcome.value;
                } else {
                    previous = await host.readReceipt({ environmentId: prior.environmentId, deploymentId: prior.deploymentId, context: request.context });
                }
                if (previous.deployment.id !== prior.deploymentId || previous.deployment.environmentId !== prior.environmentId
                    || previous.deployment.revision !== prior.expectedRevision
                    || previous.content.platform?.observation.providerDeploymentId !== prior.providerDeploymentId) return refuse('deployment_conflict');
            }
        }
    }
    await host.assertCurrent(request.context);
    request.context.signal?.throwIfAborted();
    const role = candidates[0]!.binding.role;
    const reviewedLink = linkChoice && selectedLink ? {
        environmentId: environment.id, environmentRevision: environment.revision,
        targetLinkId: selectedLink.targetLink.id, linkRevision: selectedLink.targetLink.revision,
    } : undefined;
    const createReview = reviewedLink ? {
        detail: `Environment ${reviewedLink.environmentId} (revision ${reviewedLink.environmentRevision}); database link ${reviewedLink.targetLinkId} (revision ${reviewedLink.linkRevision}).`
            + (linkChoice?.parentBranchId === undefined ? '' : ` Parent branch ${linkChoice.parentBranchId}.`),
        async assertCurrent(signal: AbortSignal) {
            const context = { ...request.context, signal };
            const current = await readDeploymentTargetEnvironmentForHost({
                serverId: host.serverId, environmentId: reviewedLink.environmentId, targetLinkId: reviewedLink.targetLinkId, context,
            }, host);
            if (current.environment.revision !== reviewedLink.environmentRevision
                || current.targetLinks.find(row => row.targetLink.id === reviewedLink.targetLinkId)?.targetLink.revision !== reviewedLink.linkRevision) {
                return refuse('deployment_conflict');
            }
            if (!current.environment.capabilities.deploy) return refuse('deployment_access_denied', 'deployment.target.admission.role_capability');
            signal.throwIfAborted();
        },
    } : undefined;
    const parentBranchRef = branchCreationCorrelation && isRecord(operands)
        ? DeploymentDataParentBranchRefV1Schema.safeParse(operands.parentBranchRef) : undefined;
    const providerProjectId = branchCreationCorrelation
        ? (parentBranchRef?.success ? parentBranchRef.data.providerProjectId : input.providerIdentity?.providerResourceId)
        : undefined;
    return { input, environment: detail, ...(receipt ? { receipt } : {}),
        ...(runCreation && runId ? { runDataRemoval: { runId, branchId: runCreation.result.providerIdentity.providerEnvironment,
            connections: runCreation.result.connectionSave } } : {}),
        ...(executionEnvironment && workloadControl && !isDeploymentTargetRoleReadOnlyV1(role) && role !== 'cancel' ? { executionEnvironment } : {}),
        ...(workloadControl ? { workloadControl } : {}),
        ...((selected || branchCreationCorrelation) && isRecord(operands) ? { branchEffect: {
            input: normalizeStrictJsonValue({
                ...operands, ...(input.preparedNative !== undefined ? { preparedNative: input.preparedNative } : {}),
                ...(branchCreationCorrelation ? { correlation: branchCreationCorrelation } : {}),
            }),
            ...(providerProjectId ? { providerProjectId } : {}),
            ...(createReview ? { privateConnectionSave: true as const, createReview } : {}),
        } } : {}), role };
}
