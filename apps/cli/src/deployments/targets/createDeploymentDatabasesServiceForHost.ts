import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { DeploymentDatabasesServiceV1, DeploymentTargetPreparationBaseV1, DeploymentTargetDatabaseRuntimeV1 } from '@happier-dev/plugin-sdk';
import { projectActionFailureCauseV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import {
    type DatabaseCompletenessV1,
    type DatabaseDescriptorV1,
    type DatabaseManagedDeploymentTargetV1,
    type DatabaseOperationClassV1,
    type DatabaseFailureV1,
    type DatabaseOperationInputV1,
    type DatabaseOperationResultV1,
    DatabaseStatsEnableInputV1Schema,
    DatabaseTargetsListResultV1Schema,
    type DatabaseTargetsListInputV1,
} from '@happier-dev/plugin-sdk/database';
import { readAutomationDatabaseSubjectV1 } from '@happier-dev/plugin-sdk/automations';
import type { AutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { DATABASE_PROVIDER_READ_RECOVERY_REASON_V1 } from '@happier-dev/database-protocol';
import { builtinDatabaseCapabilities } from '@happier-dev/databases/capabilities';
import { DATABASE_TARGETS_LIST_ACTION_ID_V1, isTelemetryCollectorDestructiveActionV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { databaseAccessRefusalMessageV1, type DatabaseAccessRefusalV1 } from '@happier-dev/protocol/databases/databaseAccessSummaryV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { deriveActionChildRequestIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { isRestrictedDeploymentCarrierCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readExternalActionBindingAuthority } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { readDeploymentEnvironmentInventoryPagesV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { enableOwnServerPostgresqlStatisticsForHost } from './ownServer/dataRoleBootstrap';
import { withOwnServerDataQueryNativeForHost } from './ownServer/dataQueryNative';
import { openOwnServerDatabaseConnectionForHost } from './ownServer/databaseConnection';
import { acquireOwnServerMountedDataServiceForHost, readOwnServerDataServiceDeploymentForHost, resolveOwnServerDataQueryDefinitionForHost } from './ownServer/dataQueryScope';
import { resolveDatabaseRequesterKindV1, summarizeDatabaseAccessV1 } from '@happier-dev/databases/access';
import { isAgentCaller } from '@happier-dev/protocol/actions/executor/callerContext';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { DeploymentPostgresBackupScopeV1Schema, type DeploymentPostgresBackupScopeV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DeploymentOwnServerContentStoredReadV1Schema } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentEnvironmentArtifactV1, selectDeploymentRuntimeTargetLinkV1 } from '@happier-dev/deployments';
import { resolvePluginContributionHostAccessRequestsV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import { projectConnectedAccountHostAccessScopes } from '@happier-dev/cli-common/connectedAccounts';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { ContributionRuntimeRegistration } from '@/plugins/runtime/api/registrationRightsHost';
import type { BeginPluginInvocationDiagnosticScope, CreatePluginInvocationServices, PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import type { ResolvePluginInvocationHostPolicy } from '@/plugins/runtime/hostAccess/resolve';
import type { ConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createAccountInvocationContext } from '@/plugins/runtime/invocation/createAccountInvocationContext';
import { admitDeploymentTargetCredentialPrincipalForHost } from './admitDeploymentTargetCredentialPrincipalForHost';
import { readCurrentDeploymentTargetLinkForHost, readDeploymentTargetEnvironmentForHost,
    type DeploymentTargetRoleAdmissionHost } from './admitDeploymentTargetRoleForHost';
import { createManagedDataRoleSecretReaderForHost, readManagedDataRoleBinding } from '../secrets/createManagedDataRoleSecretReaderForHost';
import { requireOpenedDeploymentEnvironmentForHost } from '../readEnvironmentForHost';
import { publishDeploymentComparisonNoticeForHost } from '../deploymentServiceHealthNotices';
import { createManagedReadAccessForHost } from './managedReadAccessForHost';
import { bindReviewedReadLoginForHost } from './bindReviewedReadLoginForHost';
import { readHostAdmittedReviewedParentV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readRequesterAccountActionContext, resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readSavedSecretMaterializerForOperation, SavedSecretOperationAdmissionError } from '@/settings/secrets/savedSecretCatalogRead';
import { logger } from '@/ui/logger';
import { LaunchSecretReferenceOverlayError, materializeSavedSecretReferenceBinding } from '@/settings/secrets/secretReferenceOverlay';
import { createSharedSavedSecretForOperation } from '@/settings/secrets/createSharedSavedSecretForOperation';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { dispatchOriginalAccountAction, projectChildExternalActionRequesterInvocation } from '@/api/externalActionExecutionAuthorization';

import { hasRequesterTelemetryArtifact, readOwnAccountTelemetryArtifact, readRequesterTelemetryArtifact } from '@/daemon/sessionEncryption/requesterAccountActionProjection';

type AttachmentHost = Pick<DeploymentTargetRoleAdmissionHost, 'serverId' | 'machineId' | 'installationId'
    | 'credentialOwnerAccountId' | 'credentials' | 'serverHttpBaseUrl' | 'readEnvironment' | 'listEnvironmentInventory' | 'readReceipt' | 'assertCurrent'> & Readonly<{
        readConnectedAccountPurposes?(retainCleanup?: PluginInvocationServicesSeed['retainCleanup'], databaseRead?: DatabaseManagedDeploymentTargetV1):
            Readonly<{ owner: ConnectedAccountPurposeBindingOwner }> | null
            | Promise<Readonly<{ owner: ConnectedAccountPurposeBindingOwner }> | null>;
    }>;

export type DeploymentDatabasesHostInput = Readonly<{
    seed: Omit<PluginInvocationServicesSeed, 'plugin' | 'contribution' | 'occurrenceId'>;
    contributes: Pick<ResolvedContributionRegistry, 'deploymentTargets' | 'activationTargets'>;
    targetRegistrations: readonly Readonly<{ pluginId: string; occurrenceId: string; registration: ContributionRuntimeRegistration }>[];
    readHost: (context: NonNullable<PluginInvocationServicesSeed['approvalContext']>) => Promise<AttachmentHost | null>;
    readTelemetryFindingWorkflowSubject?(input: Readonly<{ serverId: string; environmentId: string; endpointKey: string }>,
        signal: AbortSignal): Promise<AutomationDatabaseFindingSubjectV1 | undefined>;
    ensureEnvironmentServices?: import('@/plugins/runtime/invocation/services/environmentServiceRecovery').EnsureEnvironmentServices;
    prepareTarget?(pluginId: string, localId: string): Promise<void>;
    readCurrentOccurrenceId?(pluginId: string): string | null;
    readCurrentSourceCustody?(pluginId: string): PluginInvocationServicesSeed['sourceCustody'] | null;
    createServices: CreatePluginInvocationServices;
    resolveInvocationHostPolicy: ResolvePluginInvocationHostPolicy;
    beginDiagnosticScope?: BeginPluginInvocationDiagnosticScope;
    completeDiagnosticScope?(scope: Readonly<{ pluginId: string; occurrenceId: string; correlationId: string }>): void;
}>;

const setupUnavailable = (code: string, reason: string): DatabaseFailureV1 => ({ ok: false, status: 'unavailable', code, reason });
const refuse = (code: string, message?: string): never => { throw new PluginError({ code, ...(message ? { message } : {}) }); };
const refuseAccess = (reason: DatabaseAccessRefusalV1 | undefined): never => reason
    ? refuse(reason, databaseAccessRefusalMessageV1(reason)) : refuse('deployment_target_role_unavailable');
type EnvironmentScope = Readonly<{
    kind: 'environment';
    environment: Readonly<{ serverId: string; environmentId: string; projectSourceId?: string }>;
}>;
type EnvironmentTargetsScope = Extract<DatabaseTargetsListInputV1['scope'], { kind: 'environment' }>;
type AdmittedEnvironmentHost = Readonly<{
    host: AttachmentHost;
    context: NonNullable<PluginInvocationServicesSeed['approvalContext']>;
}>;

const discoveryUnavailable = { complete: false, reason: 'transport_unproven' } as const;

function mergeDiscoveryCompleteness(current: DatabaseCompletenessV1, next: DatabaseCompletenessV1): DatabaseCompletenessV1 {
    if (next.complete || (!current.complete && current.reason === discoveryUnavailable.reason)) return current;
    return next;
}

function managedDatabaseOrigin(
    origin: DatabaseDescriptorV1['origin'],
    providerLabel: string,
    custodianOpenedEnvironmentContent?: boolean,
): DatabaseDescriptorV1['origin'] {
    return {
        ...origin,
        label: providerLabel,
        ...(custodianOpenedEnvironmentContent ? {} : { environmentName: origin.label }),
    };
}

export type WithManagedDataEndpointForHost = <T>(request: Readonly<{
    environment: import('@happier-dev/deployments/contracts/v1').DeploymentEnvironmentDetailV1;
    targetLinkId: string;
    database: string;
    includeBackupScope?: boolean;
    context: NonNullable<PluginInvocationServicesSeed['approvalContext']>;
    signal: AbortSignal;
}>, use: (
    endpoint: import('@happier-dev/plugin-sdk').DeploymentDatabaseEndpointV1 | undefined,
    readBackupScope: (() => Promise<DeploymentPostgresBackupScopeV1>) | undefined,
) => Promise<T>) => Promise<T | undefined>;

/** Captures actual invocation custody; operands select a Link, never a caller or credential. */
export function createDeploymentDatabasesServiceForHost(input: DeploymentDatabasesHostInput): Required<DeploymentDatabasesServiceV1> & Readonly<{ withManagedDataEndpoint: WithManagedDataEndpointForHost }> {
    const context = input.seed.approvalContext;
    const binding = context?.externalActionExecutionAuthorization?.binding;
    const read = binding?.deploymentReadAdmission;
    const telemetryCollector = read && 'telemetryCollector' in read ? read.telemetryCollector : undefined;
    const telemetryFacts = telemetryCollector && new Map(binding?.deploymentTelemetryRead?.map(fact => [fact.environmentId, fact]));
    const readAdmissionHost = async (admitted?: AdmittedEnvironmentHost): Promise<AdmittedEnvironmentHost> => {
        const captured = admitted?.context ?? (context ? { ...context, signal: input.seed.signal } : undefined);
        if (!captured) return refuse('deployment_target_role_unavailable');
        const host = admitted?.host ?? await input.readHost(captured);
        if (!host) return refuse('deployment_target_role_unavailable');
        return { host, context: captured };
    };
    const environmentAdmission = (admission: Awaited<ReturnType<typeof readAdmissionHost>>,
        detail: Awaited<ReturnType<AttachmentHost['readEnvironment']>>, nativeMember?: true) => {
        const { host } = admission;
        if ((!nativeMember && detail.environment.controllerMachineId !== host.machineId) || !host.installationId) return refuse('machine_unavailable');
        const placement: DatabaseDescriptorV1['placement'] = { serverId: host.serverId, accountId: host.credentialOwnerAccountId,
            machineId: host.machineId, installationId: host.installationId };
        const environment = detail.environment.protection === 'production' ? 'production'
            : detail.environment.previewTemplateEnvironmentId ? 'preview' : undefined;
        const origin: DatabaseDescriptorV1['origin'] = {
            // Q020 M1: never project custodian-opened Environment content (including `content.name`) back to a Link-only Guest.
            label: detail.custodianOpenedEnvironmentContent || !detail.content ? 'Database' : detail.content.name,
            ...(environment ? { environment } : {}),
        };
        return { ...admission, detail, placement, origin };
    };

    const readEnvironment = async (scope: EnvironmentScope, targetLinkId?: string,
        options: Readonly<{ includeDataTargetLinkContent?: true; nativeMember?: true }> = {},
        admitted?: AdmittedEnvironmentHost) => {
        const admission = await readAdmissionHost(admitted);
        const detail = await readDeploymentTargetEnvironmentForHost({ ...scope.environment, context: admission.context,
            ...(targetLinkId ? { targetLinkId } : {}),
            ...(options.includeDataTargetLinkContent ? { includeDataTargetLinkContent: true } : {}) }, admission.host);
        return environmentAdmission(admission, detail, options.nativeMember);
    };

    const selectLink = (admission: Awaited<ReturnType<typeof readEnvironment>>, targetLinkId: string) => {
        const selected = readCurrentDeploymentTargetLinkForHost(admission.detail, targetLinkId, admission.host);
        const link = selected.targetLink;
        if (link.role !== 'data' || link.source.kind !== 'plugin') return refuse('target_mismatch');
        const source = link.source.contribution;
        const contribution = (input.contributes.deploymentTargets ?? []).find(entry => entry.pluginId === source.pluginId
            && entry.definition.id === source.localId && entry.definition.role === 'data'
            && entry.definition.targetKind === link.targetKind);
        const database = contribution?.definition.role === 'data' ? contribution.definition.dataV1?.database : undefined;
        if (!contribution || !database) {
            return refuse('deployment_target_role_unavailable');
        }
        const environment = admission.detail.environment;
        const identity = selected.content.providerIdentity;
        const providerEnvironment = selected.content.providerEnvironment;
        const principal = selected.content.credentialPrincipal;
        if (!identity || !providerEnvironment || !principal) return refuse('target_mismatch');
        const target: Omit<DatabaseManagedDeploymentTargetV1, 'database'> = { kind: 'managed_deployment',
            environment: { serverId: environment.serverId, projectSourceId: environment.projectSourceId, environmentId: environment.id },
            targetLinkId: link.id, contribution: { pluginId: contribution.pluginId, contributionId: contribution.definition.id },
            platformProjectId: identity.providerResourceId, branchId: identity.providerEnvironment };
        return { selected, contribution, target, engine: database.engineId, providerIdentity: identity, providerEnvironment, principal };
    };

    const resolveRuntimeRegistration = async ({ pluginId, localId }: { pluginId: string; localId: string }) => {
        await input.prepareTarget?.(pluginId, localId);
        const occurrenceId = input.readCurrentOccurrenceId?.(pluginId);
        const registrations = input.targetRegistrations.filter(entry => entry.pluginId === pluginId
            && (!input.readCurrentOccurrenceId || entry.occurrenceId === occurrenceId) && entry.registration.family === 'deploymentTargets'
            && entry.registration.localId === localId);
        const registration = registrations.length === 1 ? registrations[0] : undefined;
        if (!registration || registration.registration.family !== 'deploymentTargets') return refuse('deployment_target_role_unavailable');
        return { ...registration, registration: registration.registration };
    };

    const bind = async (admission: Awaited<ReturnType<typeof readEnvironment>>, selected: ReturnType<typeof selectLink>,
        open?: Readonly<{ access: DatabaseOperationClassV1; database: string; databaseRead?: DatabaseManagedDeploymentTargetV1 }>,
        registered?: Awaited<ReturnType<typeof resolveRuntimeRegistration>>) => {
        const { host, detail } = admission;
        const { contribution } = selected;
        const registration = registered ?? await resolveRuntimeRegistration({ pluginId: contribution.pluginId, localId: contribution.definition.id });
        const runtime: DeploymentTargetDatabaseRuntimeV1 = registration.registration.value;
        const activation = input.contributes.activationTargets.find(entry => entry.pluginId === contribution.pluginId);
        if (!activation) return refuse('deployment_target_role_unavailable');
        const hostAccessRequests = resolvePluginContributionHostAccessRequestsV2({ manifest: activation.manifest,
            pluginId: contribution.pluginId, contribution: { family: 'deploymentTargets', localId: contribution.definition.id },
            requestIds: [...activation.manifest.hostAccess.required, ...activation.manifest.hostAccess.optional].map(request => request.id) });
        const scopes = projectConnectedAccountHostAccessScopes(contribution.pluginId, hostAccessRequests);
        const principal = selected.principal;
        // Receipt-free Direct Team platform material has no admitted deployment operation.
        if (principal.kind !== 'account' || principal.target.kind === 'hosted') return refuse('deployment_target_role_unavailable');
        const service = principal.target.kind === 'account' ? principal.target.account.service : principal.target.service;
        const scope = scopes.find(scope => scope.purpose === principal.purpose.purpose
            && scope.serviceRefs.some(candidate => sameStrictJsonValue(candidate, service)));
        if (!scope) return refuse('deployment_access_denied');
        const purpose = { consumer: contribution.identity, purpose: scope.purpose };
        if (open?.databaseRead) {
            if (!runtime.readRoleEndpoint) return refuse('deployment_target_role_unavailable');
            if (principal.accountId !== host.credentialOwnerAccountId) return refuse('deployment_access_denied');
        }
        const owner = (await host.readConnectedAccountPurposes?.(input.seed.retainCleanup, open?.databaseRead))?.owner;
        if (!owner) return refuse('deployment_target_role_unavailable');
        const selection = await owner.resolveBindingIntentSelection({ purpose, target: principal.target,
            serviceRefs: scope.serviceRefs, signal: input.seed.signal });
        const credentialRef = selection.resolved.account;
        admitDeploymentTargetCredentialPrincipalForHost({ credentialPrincipal: principal, credentialRef }, host.credentialOwnerAccountId);
        const isCurrent = () => !input.seed.signal.aborted && input.seed.isOccurrenceCurrent()
            && (!input.readCurrentOccurrenceId || input.readCurrentOccurrenceId(contribution.pluginId) === registration.occurrenceId);
        const correlationId = `${input.seed.correlationId}:${selected.target.targetLinkId}`;
        const lease = owner.activatePurposeBindings({ subject: { kind: 'operation',
            operationId: correlationId, consumer: contribution.identity, isCurrent },
            purposes: [purpose], bindings: [selection.binding], bindingSelections: [selection] });
        const preparation: DeploymentTargetPreparationBaseV1 = { v: 1, serverId: detail.environment.serverId,
            environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
            targetLinkId: selected.target.targetLinkId, expectedTargetLinkRevision: selected.selected.targetLink.revision,
            credentialPrincipal: principal, credentialRef, providerIdentity: selected.providerIdentity,
            providerEnvironment: selected.providerEnvironment,
            ...(selected.selected.content.repositoryAccess ? { repositoryAccess: selected.selected.content.repositoryAccess } : {}),
            ...(selected.selected.content.preparedNative ? { preparedNative: selected.selected.content.preparedNative } : {}) };
        const readDataRole = createManagedDataRoleSecretReaderForHost({ host, environment: detail,
            access: open?.access, database: open?.database, engine: selected.engine,
            query: { targetLinkId: selected.target.targetLinkId, expectedRevision: detail.environment.revision }, context: admission.context });
        const seed: PluginInvocationServicesSeed = { ...input.seed,
            plugin: { id: contribution.pluginId, version: contribution.pluginVersion ?? activation.manifest.version },
            contribution: { id: contribution.definition.id, qualifiedId: `${contribution.pluginId}/deploymentTargets/${contribution.definition.id}` },
            occurrenceId: registration.occurrenceId, correlationId, sourceCustody: input.readCurrentSourceCustody?.(contribution.pluginId) ?? undefined,
            deploymentDatabases: undefined, actionInput: undefined, isOccurrenceCurrent: isCurrent,
            readDataRole };
        const diagnostic = { pluginId: contribution.pluginId, occurrenceId: seed.occurrenceId, correlationId: seed.correlationId };
        const dispose = () => { lease.dispose(); input.completeDiagnosticScope?.(diagnostic); };
        try {
            input.beginDiagnosticScope?.(diagnostic, seed.redactionLifetimeSignal ?? seed.signal, {}, []);
            const policy = input.resolveInvocationHostPolicy({ pluginId: contribution.pluginId, occurrenceId: seed.occurrenceId,
                qualifiedId: seed.contribution.qualifiedId }, { hostAccessRequests, surface: seed.surface, signal: seed.signal });
            const services = input.createServices(seed, { ...policy.serviceBinding, connectedAccountsOwner: owner,
                exactPurposeBindingSubjectId: lease.subjectId });
            const accountInvocation = createAccountInvocationContext({ ...seed, invokedAtMs: Date.now(), services },
                { serverId: host.serverId, accountId: host.credentialOwnerAccountId });
            const invocation = open ? Object.freeze({
                ...accountInvocation,
                services: Object.freeze({ ...accountInvocation.services, databaseEngines: services.databaseEngines }),
            }) : accountInvocation;
            return { runtime, invocation, preparation, placement: admission.placement, readDataRole, dispose };
        } catch (error) { dispose(); throw error; }
    };

    const readSignedAccess = (target: DatabaseOperationInputV1['target'], operation: DatabaseOperationClassV1) => {
        if (!binding) return undefined;
        if (!read || !('databaseTarget' in read) || !sameStrictJsonValue(read.databaseTarget, target)
            || operation === 'write' && read.access !== 'write') return refuse('target_mismatch');
        const admitted = binding.deploymentDatabaseAccess;
        if (!admitted) return refuse('deployment_target_role_unavailable');
        if (!admitted.summary.canRead || operation === 'write' && !admitted.summary.canWrite) {
            return refuseAccess(admitted.summary.reason);
        }
        return admitted;
    };

    const access = (admission: Awaited<ReturnType<typeof readEnvironment>>, operation: DatabaseOperationClassV1) => {
        const environment = admission.detail.environment;
        const requester = resolveDatabaseRequesterKindV1({ agentCaller: isAgentCaller(admission.context), authority: admission.context.authority });
        if (!requester) return refuse('deployment_target_role_unavailable');
        const summary = summarizeDatabaseAccessV1({ requester, agentAccess: environment.dataAgentAccess,
            person: { mayWrite: environment.capabilities.editData, editingOff: environment.dataEditorMode === 'off' } });
        if (!summary.canRead || operation === 'write' && !summary.canWrite) return refuseAccess(summary.reason);
        return summary;
    };

    const admitTarget = async (request: DatabaseOperationInputV1, operation: DatabaseOperationClassV1) => {
        const target = request.target;
        const signedAccess = readSignedAccess(target, operation);
        if (target.kind === 'deployment_service') {
            if (request.operation === 'stats.enable' && signedAccess?.nativeStatisticsSetup !== true) {
                return refuse('deployment_target_role_unavailable');
            }
            const admission = await readEnvironment({ kind: 'environment', environment: target.environment }, undefined, { nativeMember: true });
            return { target, admission, signedAccess, summary: signedAccess?.summary ?? access(admission, operation) };
        }
        if (target.kind !== 'managed_deployment') return refuse('target_mismatch');
        const admission = await readEnvironment({ kind: 'environment', environment: target.environment }, target.targetLinkId);
        const selected = selectLink(admission, target.targetLinkId);
        if (!sameStrictJsonValue(target, { ...selected.target, database: target.database })) return refuse('target_mismatch');
        return { target, admission, selected, signedAccess, summary: signedAccess?.summary ?? access(admission, operation) };
    };

    const bindReadAccess = (admitted: Awaited<ReturnType<typeof admitTarget>>, bound: Awaited<ReturnType<typeof bind>>,
        setup?: 'attach' | 'preview' | 'apply') => {
        const { target, admission, selected } = admitted;
        const endpoint = bound.runtime.readRoleEndpoint;
        const engine = selected?.engine;
        if (target.kind !== 'managed_deployment' || !selected || !endpoint || (engine !== 'postgresql' && engine !== 'mysql')) {
            return refuse('deployment_target_role_unavailable');
        }
        const { host, detail, context } = admission;
        const writeBinding = setup === 'attach' || setup === 'apply';
        const parent = writeBinding ? readHostAdmittedReviewedParentV1(context.hostReviewedChild) : undefined;
        const executeChild = writeBinding ? context.executeHostReviewedChildAction : undefined;
        if (writeBinding && (!parent || !executeChild)) return refuse('admission_unavailable');
        const author = writeBinding ? resolveRequesterSavedSecretActionCustody({
            authorization: context.externalActionExecutionAuthorization, credentials: host.credentials,
            operationContext: input.seed.requesterAccount,
        }) : undefined;
        const signal = input.seed.signal;
        return createManagedReadAccessForHost({
            engine, database: target.database, signal,
            readEndpoint: () => endpoint.call(bound.runtime, { preparation: bound.preparation, target }, bound.invocation),
            prepareBinding(role) {
                if (!bound.invocation.services.secrets.readDataRole) return refuse('deployment_target_role_unavailable');
                const refuseMissingReadRole = (error: unknown) => {
                    if (role === 'readOnlyPassword' && isPluginError(error) && error.code === 'secret_missing') return undefined;
                    throw error;
                };
                try {
                    const materialize = bound.readDataRole.prepare({ role, signal });
                    return () => materialize().catch(refuseMissingReadRole);
                } catch (error) { return refuseMissingReadRole(error); }
            },
            async readSavedSecret(secret) {
                const { ref, resourceRevision } = secret;
                if (!author) return refuse('admission_unavailable');
                try {
                    if (parseSavedSecretRefV1(ref).kind !== 'shared_resource') return refuse('secret_missing');
                    const { materializer } = await readSavedSecretMaterializerForOperation({
                        expectedScopeKey: resolveAccountSettingsScopeKey(author.credentials),
                        operationContext: author.operation, signal, references: [{ ref, revision: resourceRevision }],
                    });
                    return materializeSavedSecretReferenceBinding({ requirementName: 'database read login',
                        binding: { ref, revision: resourceRevision }, materializer, exactReference: true }) ?? refuse('secret_missing');
                } catch (error) {
                    signal.throwIfAborted();
                    if (error instanceof SavedSecretOperationAdmissionError || error instanceof LaunchSecretReferenceOverlayError) {
                        logger.warnLocalFile('[Deployment] Saved Secret attachment refused', {
                            phase: 'deployment.database.read_access.saved_secret', reason: error.reason,
                        });
                    }
                    return refuse('secret_missing');
                }
            },
            saveSecret(value, role) {
                if (!author) return refuse('admission_unavailable');
                const suffix = ` read-only login · ${role}`;
                return runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => createSharedSavedSecretForOperation({
                    name: target.database.slice(0, 100 - suffix.length) + suffix, value, audience: {}, signal,
                    expectedScopeKey: resolveAccountSettingsScopeKey(author.credentials),
                    operationContext: author.operation, readCredentials: async () => author.credentials,
                    assertCurrent: () => {
                        if (!input.seed.isOccurrenceCurrent()) return refuse('plugin_generation_stale');
                    },
                }));
            },
            async setBinding(secret) {
                if (!parent || !executeChild) return refuse('admission_unavailable');
                const detailContent = requireOpenedDeploymentEnvironmentForHost(detail).content;
                const basis = (environment: typeof detail.environment, linkRevision: number, bindings: typeof detailContent.bindings) => ({
                    revision: environment.revision, controllerMachineId: environment.controllerMachineId ?? null,
                    targetLinkRevision: linkRevision,
                    readOnlyBinding: readManagedDataRoleBinding(bindings, target.targetLinkId, 'readOnlyPassword') ?? null,
                });
                await bindReviewedReadLoginForHost({ parent, context, executeChild, signal, secret,
                    environment: { ...detail.environment, serverId: target.environment.serverId }, targetLinkId: target.targetLinkId,
                    reviewed: basis(detail.environment, selected.selected.targetLink.revision, detailContent.bindings),
                    async readCurrent() {
                        const current = requireOpenedDeploymentEnvironmentForHost(await readDeploymentTargetEnvironmentForHost({ ...target.environment,
                            targetLinkId: target.targetLinkId, context }, host));
                        const link = readCurrentDeploymentTargetLinkForHost(current, target.targetLinkId, host);
                        return basis(current.environment, link.targetLink.revision, current.content.bindings);
                    } });
            },
            async open(engine, privateUrl, tls, signal, access) {
                if (engine === 'postgresql') {
                    const { openPostgresqlConnection } = await import('@happier-dev/databases/connection/postgresql');
                    return { engine, ...await openPostgresqlConnection(privateUrl, signal, { tls, access }) };
                }
                const { openMysqlConnection } = await import('@happier-dev/databases/connection/mysql');
                return { engine, ...await openMysqlConnection(privateUrl, signal, { tls }) };
            },
        });
    };

    const setupReadAccess = async <T>(target: DatabaseManagedDeploymentTargetV1, setup: 'attach' | 'preview' | 'apply',
        run: (owner: ReturnType<typeof bindReadAccess>) => Promise<T>): Promise<T> => {
        const operation = setup === 'attach' ? 'read' : 'write';
        const admitted = await admitTarget({ operation: 'describe', target }, operation);
        if (!admitted.admission.detail.environment.capabilities.manageBindings) return refuse('deployment_access_denied');
        const selected = admitted.selected ?? refuse('target_mismatch');
        const bound = await bind(admitted.admission, selected, { access: operation, database: target.database });
        try { return await run(bindReadAccess(admitted, bound, setup)); }
        finally { bound.dispose(); }
    };

    const listEnvironmentTargets = async (
        scope: EnvironmentTargetsScope,
        options?: Readonly<{
            admitted?: AdmittedEnvironmentHost;
            managedOnly?: true;
            targetLinkIds?: ReadonlySet<string>;
        }>,
    ): Promise<{ targets: DatabaseDescriptorV1[]; completeness: DatabaseCompletenessV1 }> => {
        const { selection, environment } = scope;
        const admission = await readEnvironment(scope, selection?.kind === 'managed_link' ? selection.targetLinkId : undefined,
            { ...(selection === undefined ? { includeDataTargetLinkContent: true } : {}), nativeMember: true }, options?.admitted);
        const summary = access(admission, 'read');
        const runtime = admission.detail.targetLinks.find(row => row.targetLink.id === admission.detail.environment.runtimeTargetLinkId)?.targetLink;
        const detailContent = admission.detail.content;
        const nativeServices = options?.managedOnly ? [] : (detailContent?.template?.data ?? []).filter(data =>
            selection === undefined || selection.kind === 'native_service' && selection.service === data.service);
        const discoverNative = async (): Promise<DatabaseDescriptorV1[]> => {
            const targets: DatabaseDescriptorV1[] = [];
            if (runtime?.targetKind !== 'ownServer' || !runtime.activeDeploymentId || nativeServices.length === 0 || !detailContent) return targets;
            const { basis } = await readOwnServerDataServiceDeploymentForHost({
                ...admission.host,
                readReceipt: async req => {
                    const receipt = await admission.host.readReceipt(req);
                    return { ...receipt, content: DeploymentOwnServerContentStoredReadV1Schema.parse(receipt.content) };
                },
            }, {
                environmentId: admission.detail.environment.id, targetLinkId: runtime.id, deploymentId: runtime.activeDeploymentId,
                machineId: admission.host.machineId, installationId: admission.placement.installationId,
            }, admission.context, admission.detail);
            for (const data of nativeServices) {
                if (!basis.services.includes(data.service)) continue;
                if (data.engine !== 'postgres' && data.engine !== 'mysql') continue;
                const definition = resolveOwnServerDataQueryDefinitionForHost(detailContent, data.service, basis.bindings);
                const target: Extract<DatabaseDescriptorV1['target'], { kind: 'deployment_service' }> = {
                    kind: 'deployment_service', environment,
                    deploymentId: runtime.activeDeploymentId, targetLinkId: runtime.id, serviceId: data.service, database: definition.database };
                targets.push({ target, automationSubject: readAutomationDatabaseSubjectV1(admission.host.serverId, target),
                    label: definition.database, engine: definition.engine, origin: admission.origin,
                    capabilities: [...builtinDatabaseCapabilities(definition.engine)], access: summary, placement: admission.placement });
            }
            return targets;
        };
        const native = options?.managedOnly ? Promise.resolve<DatabaseDescriptorV1[]>([]) : discoverNative();
        const managed: Promise<{ targets: DatabaseDescriptorV1[]; completeness: DatabaseCompletenessV1 }>[] = [];
        for (const candidate of admission.detail.targetLinks) {
            if (selection && (selection.kind === 'native_service' || selection.targetLinkId !== candidate.targetLink.id)) continue;
            if (options?.targetLinkIds && !options.targetLinkIds.has(candidate.targetLink.id)) continue;
            if (admission.detail.environment.controllerMachineId !== admission.host.machineId) continue;
            if (candidate.targetLink.role !== 'data' || candidate.targetLink.deletedAtMs !== undefined
                || candidate.targetLink.detachedAtMs !== undefined || candidate.targetLink.source.kind !== 'plugin') continue;
            const source = candidate.targetLink.source.contribution;
            if (!(input.contributes.deploymentTargets ?? []).some(entry => entry.pluginId === source.pluginId && entry.definition.id === source.localId
                && entry.definition.role === 'data' && entry.definition.dataV1?.database)) continue;
            const readLink = async () => {
                const selected = selectLink(admission, candidate.targetLink.id);
                const bound = await bind(admission, selected);
                try {
                    const result = await bound.runtime.listTargets({ preparation: bound.preparation, target: selected.target,
                        placement: bound.placement }, bound.invocation);
                    const targets = result.targets.map(descriptor => {
                        if (descriptor.target.kind !== 'managed_deployment') return refuse('target_mismatch');
                        const target: DatabaseManagedDeploymentTargetV1 = { ...selected.target, database: descriptor.target.database };
                        return { ...descriptor, target, automationSubject: readAutomationDatabaseSubjectV1(admission.host.serverId, target),
                            access: summary, origin: managedDatabaseOrigin(admission.origin, descriptor.origin.label, admission.detail.custodianOpenedEnvironmentContent), placement: bound.placement };
                    });
                    return { targets, completeness: result.completeness };
                } finally { bound.dispose(); }
            };
            managed.push(readLink());
        }
        const [targets, results] = await Promise.all([native, Promise.allSettled(managed)]);
        input.seed.signal.throwIfAborted();
        let completeness: DatabaseCompletenessV1 = { complete: true };
        const readable = targets.length > 0 || results.some(result => result.status === 'fulfilled');
        for (const result of results) {
            if (result.status === 'rejected') {
                // With nothing readable beside it, the person needs this cause and its next step.
                if (!readable) throw result.reason;
                logger.warnLocalFile('[Deployment] Database Link discovery failed', {
                    failureCause: projectActionFailureCauseV1(result.reason, 'deployment.database.discovery'),
                });
                completeness = discoveryUnavailable;
                continue;
            }
            targets.push(...result.value.targets);
            completeness = mergeDiscoveryCompleteness(completeness, result.value.completeness);
        }
        return { targets, completeness };
    };

    const withManagedDataEndpoint: WithManagedDataEndpointForHost = async ({ environment, targetLinkId, database, includeBackupScope }, use) => {
        const link = environment.targetLinks.find(row => row.targetLink.id === targetLinkId)?.targetLink;
        if (!link || link.role !== 'data') return refuse('target_mismatch');
        if (link.source?.kind !== 'plugin') return undefined;
        const registration = await resolveRuntimeRegistration(link.source.contribution);
        const runtime = registration.registration.value;
        if (!runtime.readRoleEndpoint && !(includeBackupScope && runtime.readBackupScope)) return undefined;
        const admission = environmentAdmission(await readAdmissionHost(), environment);
        const selected = selectLink(admission, targetLinkId);
        const bound = await bind(admission, selected, undefined, registration);
        try {
            const request = {
                preparation: bound.preparation, target: { ...selected.target, database },
            };
            const endpoint = await bound.runtime.readRoleEndpoint?.(request, bound.invocation);
            const readScope = includeBackupScope ? bound.runtime.readBackupScope : undefined;
            // The provider may open credentials when resolving its retained endpoint or scope.
            return await use(endpoint, readScope ? async () => (
                DeploymentPostgresBackupScopeV1Schema.parse(await readScope(request, bound.invocation))
            ) : undefined);
        } finally { bound.dispose(); }
    };

    return Object.freeze<Required<DeploymentDatabasesServiceV1> & Readonly<{ withManagedDataEndpoint: WithManagedDataEndpointForHost }>>({
        withManagedDataEndpoint,
        async captureConnectionEndpoint(target) {
            const admitted = await admitTarget({ operation: 'describe', target }, 'read');
            if (!admitted.selected) return refuse('target_mismatch');
            const bound = await bind(admitted.admission, admitted.selected);
            try {
                return (await bindReadAccess(admitted, bound).readEndpoint()).endpoint;
            } finally { bound.dispose(); }
        },
        attachReadAccess(request) {
            return setupReadAccess(request.target, 'attach', owner => owner.attach({
                ref: request.savedSecretRef, resourceRevision: request.resourceRevision,
            }));
        },
        createReadAccess(request) {
            return setupReadAccess(request.target, request.mode, owner => owner.create(request));
        },
        async admitTelemetryRead(request, requiredCapability) {
            const readSubject = input.readTelemetryFindingWorkflowSubject;
            const workflow = readSubject ? { readFindingWorkflowSubject: (endpointKey: string) =>
                readSubject({ ...request, endpointKey }, input.seed.signal) } : {};
            if (binding && telemetryCollector) {
                const selected = telemetryFacts?.get(request.environmentId);
                if (!selected || request.serverId !== telemetryCollector.serverId) return refuse('target_mismatch');
                const content = selected.environmentContent;
                return { environment: { ...request, revision: selected.revision }, collectorMachineId: binding.machineId,
                    capabilities: resolveDeploymentTelemetryCapabilitiesV1(selected.capabilities),
                    ...workflow,
                    ...(selected.assignmentStamped === undefined ? {} : { assignmentStamped: selected.assignmentStamped }),
                    ...(selected.servingDeploymentId === undefined ? {} : { servingDeploymentId: selected.servingDeploymentId }),
                    ...(content ? { readProductAnalytics: async () => {
                        const authorization = context?.externalActionExecutionAuthorization;
                        let artifact: Awaited<ReturnType<typeof readRequesterTelemetryArtifact>>;
                        if (hasRequesterTelemetryArtifact(authorization) || binding.telemetryCollectorCodec === true) {
                            artifact = await readRequesterTelemetryArtifact(authorization, input.seed.signal);
                        } else if (authorization) {
                            const projected = authorization.requesterAccountProjection?.readArtifact
                                ? await authorization.requesterAccountProjection.readArtifact(
                                    { kind: 'doc', serverId: binding.serverIdentityId, artifactId: content.contentArtifactId },
                                    { authorization, signal: input.seed.signal },
                                ) : null;
                            if (projected?.document) {
                                artifact = projected.document;
                            } else if (binding.accountId === binding.custodianAccountId) {
                                const captured = { ...context!, signal: input.seed.signal };
                                const host = await input.readHost(captured);
                                if (host) {
                                    if (host.credentialOwnerAccountId !== binding.accountId) return refuse('deployment_access_denied');
                                    await host.assertCurrent(captured);
                                }
                                artifact = await readOwnAccountTelemetryArtifact({
                                    authorization,
                                    artifactId: content.contentArtifactId,
                                    encryption: host?.credentials.encryption ?? null,
                                    signal: input.seed.signal,
                                });
                            }
                        }
                        const opened = readDeploymentEnvironmentArtifactV1(content, artifact ?? null);
                        if (!opened.ok) throw new PluginError({ code: opened.error, failureCause: opened.failureCause });
                        return { eventsEnabled: resolveDeploymentTelemetryCapabilitiesV1(opened.content.telemetry).events,
                            funnel: opened.content.telemetryFunnel ?? null };
                    } } : {}) };
            }
            const admission = await readEnvironment({ kind: 'environment', environment: request }, undefined, { nativeMember: true });
            const environment = admission.detail.environment;
            if (environment.telemetryMachineId !== admission.host.machineId) return refuse('machine_unavailable');
            if (requiredCapability && environment.capabilities[requiredCapability] !== true) return refuse('source_access_denied');
            const content = admission.detail.content;
            const runtime = selectDeploymentRuntimeTargetLinkV1(admission.detail);
            return { environment: { serverId: environment.serverId, environmentId: environment.id, revision: environment.revision },
                collectorMachineId: admission.host.machineId, servingDeploymentId: runtime?.activeDeploymentId ?? null,
                capabilities: resolveDeploymentTelemetryCapabilitiesV1(content?.telemetry),
                ...workflow,
                readProductAnalytics: async () => ({
                    eventsEnabled: resolveDeploymentTelemetryCapabilitiesV1(content?.telemetry).events,
                    funnel: content?.telemetryFunnel ?? null,
                }) };
        },
        async publishDeploymentComparison({ serverId, environmentId, ...comparison }) {
            const { detail, host } = await readEnvironment(
                { kind: 'environment', environment: { serverId, environmentId } }, undefined, { nativeMember: true });
            await publishDeploymentComparisonNoticeForHost(host, detail, comparison, input.seed.signal);
        },
        async admitTelemetryClear(request) {
            if (binding) {
                const accepted = read && 'telemetryCollector' in read
                    && isTelemetryCollectorDestructiveActionV1(formatQualifiedPluginActionId(read.action))
                    && telemetryCollector?.serverId === request.serverId
                    ? telemetryFacts?.get(request.environmentId)?.clearApproval : undefined;
                if (!accepted) return refuse('source_access_denied');
                return;
            }
            const { detail: { environment }, host } = await readEnvironment(
                { kind: 'environment', environment: request }, undefined, { nativeMember: true });
            if (environment.telemetryMachineId !== host.machineId) return refuse('machine_unavailable');
            if (!environment.capabilities.manage) return refuse('source_access_denied');
        },
        async admit(request, operation) {
            const { target } = request;
            if (operation === 'read'
                && (target.kind === 'deployment_service' || target.kind === 'managed_deployment')) {
                const signedAccess = readSignedAccess(target, operation);
                if (signedAccess) return { access: signedAccess.summary, environment: { serverId: target.environment.serverId,
                    environmentId: signedAccess.policyEnvironmentId, revision: signedAccess.policyRevision } };
            }
            const { admission, summary, signedAccess } = await admitTarget(request, operation);
            const environment = admission.detail.environment;
            return { access: summary, environment: { serverId: environment.serverId,
                environmentId: signedAccess?.policyEnvironmentId ?? environment.id, revision: signedAccess?.policyRevision ?? environment.revision } };
        },
        async listTargets(request) {
            if (request.scope.kind === 'catalog') {
                const unavailable = discoveryUnavailable;
                const targets: DatabaseDescriptorV1[] = [];
                const signal = input.seed.signal;
                if (!context) return { targets, completeness: unavailable };
                const captured = { ...context, signal };
                const host = await input.readHost(captured);
                if (!host?.listEnvironmentInventory || host.credentialOwnerAccountId !== input.seed.admittedRequesterAccountId) {
                    return { targets, completeness: unavailable };
                }
                const readInventory = host.listEnvironmentInventory;
                const sessionChild = captured.executeOrdinaryChildAction;
                const requester = readRequesterAccountActionContext(captured.externalActionExecutionAuthorization);
                const caller = input.seed.initiatingActionCaller ?? captured.actionCaller;
                const authority = binding ? readExternalActionBindingAuthority(binding, captured.authority) : captured.authority;
                const invocation = projectChildExternalActionRequesterInvocation({ retainedInvocation: requester?.invocation,
                    fallbackContext: { ...captured, ...(caller ? { actionCaller: caller } : {}) }, authority });
                // The exact child re-enters the original Session or Account Action owner.
                // A credential-scoped root cannot switch to the daemon's bearer credential.
                const canDispatchAccountChild = !captured.externalActionCredential && (!binding || 'authentication' in binding)
                    && !binding?.sessionActionOrigin && !binding?.workflowActionOrigin
                    && caller?.kind !== 'session' && caller?.kind !== 'workflowRun';
                if (!sessionChild && (!invocation || !canDispatchAccountChild)) return { targets, completeness: unavailable };
                const action = parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1)!;
                const parentRequestId = input.seed.requestId ?? context.actionRequestId ?? input.seed.correlationId;
                let position = 0;
                let completeness: DatabaseCompletenessV1 = { complete: true };
                const pages = readDeploymentEnvironmentInventoryPagesV1({ serverId: host.serverId, dataTargetLinks: true },
                    request => readInventory(request, captured));
                for await (const page of pages) {
                    if (!page.ok) return { targets, completeness: unavailable };
                    if (page.coverage === 'partial') completeness = unavailable;
                    const environments = new Map(page.items.map(row => [row.id, row]));
                    const projects = new Map(page.projectSources?.map(row => [row.id, row.name]));
                    const groupedLinks = new Map<string, Set<string>>();
                    for (const link of page.dataTargetLinks ?? []) {
                        let linkIds = groupedLinks.get(link.environmentId);
                        if (!linkIds) {
                            linkIds = new Set<string>();
                            groupedLinks.set(link.environmentId, linkIds);
                        }
                        linkIds.add(link.id);
                    }
                    const localContext: NonNullable<PluginInvocationServicesSeed['approvalContext']> = {
                        ...captured,
                        ...(caller ? { actionCaller: caller } : {}),
                        ...(invocation?.authority ? { authority: invocation.authority } : {}),
                    };
                    // Group admitted data links by Environment so each controller reads the Environment once.
                    // Direct local bearer calls on this controller skip Home hairpinning; signed external Actions
                    // and Session children still route through Home/Session so per-Environment read admission
                    // (required for batched link-artifact opens) and grant/policy checks stay server-enforced.
                    const reads = [...groupedLinks.entries()].flatMap(([environmentId, linkIds]): readonly Readonly<{
                        result: Promise<ActionExecuteResult>; projectName: string | undefined; linkIds: ReadonlySet<string>;
                    }>[] => {
                        const row = environments.get(environmentId);
                        if (!row?.controllerMachineId) {
                            completeness = unavailable;
                            return [];
                        }
                        const environment = { serverId: row.serverId, projectSourceId: row.projectSourceId, environmentId: row.id };
                        const selection = linkIds.size === 1
                            ? { kind: 'managed_link' as const, targetLinkId: linkIds.values().next().value! }
                            : undefined;
                        const environmentScope: EnvironmentTargetsScope = {
                            kind: 'environment',
                            environment,
                            ...(selection ? { selection } : {}),
                        };
                        const projectName = projects.get(row.projectSourceId);
                        if (!sessionChild && !binding && row.controllerMachineId === host.machineId) {
                            const result = listEnvironmentTargets(environmentScope, {
                                admitted: { host, context: localContext },
                                managedOnly: true,
                                targetLinkIds: linkIds,
                            }).then(value => ({ ok: true as const, result: value }));
                            return [{ result, projectName, linkIds }];
                        }
                        const exactInput = { action, input: { scope: environmentScope } };
                        const target = { kind: 'machine' as const, machineId: row.controllerMachineId };
                        const requestId = deriveActionChildRequestIdV1({ parentRequestId,
                            parentActionId: ACTION_INVOKE_ACTION_ID_V1, childActionId: ACTION_INVOKE_ACTION_ID_V1,
                            position: position++ });
                        const result = sessionChild
                            ? sessionChild(ACTION_INVOKE_ACTION_ID_V1, exactInput, { actionRequestId: requestId, externalActionTarget: target, signal })
                            : dispatchOriginalAccountAction({ actionId: ACTION_INVOKE_ACTION_ID_V1, input: exactInput, requestId, target,
                                credentials: host.credentials, authority: invocation?.authority, invocation,
                                serverIdentityId: host.serverId, serverHttpBaseUrl: host.serverHttpBaseUrl,
                                ...(requester ? { isCurrent: requester.isCurrent } : {}), signal });
                        return [{ result, projectName, linkIds }];
                    });
                    const replies = await Promise.allSettled(reads.map(read => read.result));
                    signal.throwIfAborted();
                    for (const [index, reply] of replies.entries()) {
                        if (reply.status === 'rejected' || !reply.value.ok) {
                            completeness = unavailable;
                            continue;
                        }
                        const result = DatabaseTargetsListResultV1Schema.safeParse(reply.value.result);
                        if (!result.success) {
                            completeness = unavailable;
                            continue;
                        }
                        const entry = reads[index];
                        const projectName = entry?.projectName;
                        const linkIds = entry?.linkIds;
                        for (const descriptor of result.data.targets) {
                            if (descriptor.target.kind !== 'managed_deployment' || !linkIds?.has(descriptor.target.targetLinkId)) {
                                continue;
                            }
                            targets.push(projectName === undefined ? descriptor
                                : { ...descriptor, origin: { ...descriptor.origin, projectName } });
                        }
                        completeness = mergeDiscoveryCompleteness(completeness, result.data.completeness);
                    }
                }
                return { targets, completeness };
            }
            if (request.scope.kind !== 'environment') return { targets: [], completeness: { complete: true } };
            return listEnvironmentTargets(request.scope);
        },
        async resolve(request, operation) {
            if (request.operation === 'stats.enable' && request.target.kind === 'deployment_service') {
                if (operation !== 'write' || !DatabaseStatsEnableInputV1Schema.safeParse(request).success) return refuse('target_mismatch');
                const { target, admission, summary } = await admitTarget(request, 'write');
                if (target.kind !== 'deployment_service') return refuse('target_mismatch');
                const { host, context, detail, placement } = admission;
                if (!binding || binding.machineId !== host.machineId || binding.installationId !== placement.installationId) {
                    return refuse('target_mismatch');
                }
                const engine = 'postgresql';
                const connection = {
                    engine,
                    async execute(operand: DatabaseOperationInputV1, signal = input.seed.signal): Promise<DatabaseOperationResultV1> {
                        if (!sameStrictJsonValue(operand, request)) return setupUnavailable('database_statistics_setup_operand_mismatch', 'Use the reviewed statistics setup for this database.');
                        input.seed.signal.throwIfAborted();
                        signal.throwIfAborted();
                        const mounted = await acquireOwnServerMountedDataServiceForHost({ ...host, ensureServiceObservations: input.ensureEnvironmentServices,
                            readReceipt: async req => {
                                const receipt = await host.readReceipt(req);
                                return { ...receipt, content: DeploymentOwnServerContentStoredReadV1Schema.parse(receipt.content) };
                            } },
                            { ...target.environment, expectedRevision: detail.environment.revision, targetLinkId: target.targetLinkId,
                                deploymentId: target.deploymentId, service: target.serviceId, machineId: host.machineId,
                                installationId: placement.installationId }, context, detail, () => undefined);
                        try {
                            if (mounted.definition.database !== target.database) return refuse('target_mismatch');
                            if (mounted.definition.engine !== 'postgresql') return setupUnavailable('database_statistics_setup_unsupported_engine',
                                'This database engine does not support PostgreSQL statistics.');
                            const effectSignal = AbortSignal.any([input.seed.signal, signal, mounted.handle.retirementSignal]);
                            const status = await withOwnServerDataQueryNativeForHost({ ...mounted,
                                operationId: input.seed.correlationId, signal: effectSignal }, native =>
                                enableOwnServerPostgresqlStatisticsForHost({ ...mounted.definition, signal: effectSignal }, native));
                            return { ok: true, operation: 'stats.enable', status };
                        } finally { await mounted.dispose(); }
                    },
                    async close() {},
                };
                return { descriptor: { target, engine, label: target.database,
                    automationSubject: readAutomationDatabaseSubjectV1(host.serverId, target), origin: admission.origin,
                    capabilities: [...builtinDatabaseCapabilities(engine)], access: summary, placement }, connection };
            }
            const admitted = await admitTarget(request, operation);
            if (admitted.target.kind === 'deployment_service') {
                const { target, admission, summary } = admitted;
                // A write opens the bounded writer; a missing write binding refuses with `write_role_setup_required`.
                const host = {
                    ...admission.host,
                    ensureServiceObservations: input.ensureEnvironmentServices,
                    readReceipt: async (req: Parameters<AttachmentHost['readReceipt']>[0]) => {
                        const receipt = await admission.host.readReceipt(req);
                        return { ...receipt, content: DeploymentOwnServerContentStoredReadV1Schema.parse(receipt.content) };
                    },
                };
                const connection = await openOwnServerDatabaseConnectionForHost({ host, target,
                    environment: admission.detail, installationId: admission.placement.installationId,
                    context: admission.context, signal: input.seed.signal, operationId: input.seed.correlationId, access: operation });
                return { descriptor: { target, engine: connection.engine, label: target.database,
                    automationSubject: readAutomationDatabaseSubjectV1(admission.host.serverId, target),
                    origin: admission.origin, capabilities: [...builtinDatabaseCapabilities(connection.engine)],
                    access: summary, placement: admission.placement }, connection };
            }
            const { target, admission, summary } = admitted;
            const selected = admitted.selected ?? refuse('target_mismatch');
            const databaseRead = target.kind === 'managed_deployment'
                && binding && isRestrictedDeploymentCarrierCodecV1(binding) ? target : undefined;
            const bound = await bind(admission, selected, { access: operation, database: target.database, databaseRead });
            const providerRead = !databaseRead && operation === 'read' && bound.runtime.readFallbackWithoutDataRole === true;
            const useReadFallback = providerRead
                && !readManagedDataRoleBinding(admission.detail.content?.bindings ?? [], target.targetLinkId, 'readOnlyPassword');
            try {
                const resolved = (operation === 'read' || operation === 'write') && bound.runtime.readRoleEndpoint && !useReadFallback
                    ? await (operation === 'read' ? bindReadAccess(admitted, bound).openRead()
                        : bindReadAccess(admitted, bound).openWrite()).then(({ connection, reported }) => ({ connection, descriptor: {
                        target, engine: connection.engine, label: target.database, origin: admission.origin, ...reported,
                        capabilities: [...builtinDatabaseCapabilities(connection.engine)], access: summary, placement: bound.placement,
                    } }))
                    : await bound.runtime.open({ preparation: bound.preparation, target, access: operation,
                        placement: bound.placement }, bound.invocation);
                const close = async () => { try { await resolved.connection.close(); } finally { bound.dispose(); } };
                return { descriptor: { ...resolved.descriptor, target,
                    origin: managedDatabaseOrigin(admission.origin, resolved.descriptor.origin.label, admission.detail.custodianOpenedEnvironmentContent),
                    automationSubject: readAutomationDatabaseSubjectV1(admission.host.serverId, target), access: summary, placement: bound.placement },
                    connection: { engine: resolved.connection.engine,
                        ...('normalizeStatementShape' in resolved.connection && resolved.connection.normalizeStatementShape
                            ? { normalizeStatementShape: resolved.connection.normalizeStatementShape.bind(resolved.connection) } : {}),
                        execute: resolved.connection.execute.bind(resolved.connection), close } };
            } catch (error) {
                bound.dispose();
                if (providerRead && !useReadFallback && isPluginError(error) && error.code === 'read_role_invalid') {
                    throw new PluginError({ ...error.data, details: { reason: DATABASE_PROVIDER_READ_RECOVERY_REASON_V1 } });
                }
                throw error;
            }
        },
    });
}
