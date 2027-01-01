import type { ReplaceFindingContext } from '../databaseFindings/openWorktreeDatabaseFindingPublication';
import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import { DatabaseConnectionUrlError, parseDatabaseConnectionUrl } from '@happier-dev/databases';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readFiniteCommandFailureDetailsV1 } from '@happier-dev/protocol/actions/operations/finiteCommandFailureV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { logger } from '@/ui/logger';
import { composeProjectLaunchEnvironment, prepareProjectLaunchEnvironment, readMissingProjectConfigNames, type PreparedProjectLaunchInput } from '@/workspaces/projectSetup/projectLaunchEnvironment';
import { createProjectRuntimeDotenvPreparation, isProjectCheckoutReadAsMember, withProjectMemberWorkspaceSource } from '@/workspaces/projectSetup/projectMemberWorkspaceSource';
import { prepareProjectWorktreeRuntime } from '@/workspaces/execution/projectWorktreeRuntime';
import { getHostWorktreePortsOwner } from '@/workspaces/execution/worktreePorts';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, relative } from 'node:path';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { DaemonLocalServiceLauncherStartRequestV1, RuntimeActionExecuteArgs } from '@happier-dev/protocol';
import type { ProjectCommandSourceV1, ProjectExecutionInputV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { readProjectFiniteIngressRefusal, readProjectRuntimeAdmissionRefusal, type ProjectFiniteActionRuntime } from '@/workspaces/projectSetup/projectFiniteAction';
import { composeProjectLauncherSecretBindings, resolveProjectRequesterSecretInputs } from '@/workspaces/projectSetup/projectSetupRequesterInputs';
import { prepareProjectTestInboxEnvironment } from '@/workspaces/projectSetup/testInbox';
import { isProjectSecretRequirement } from '@/settings/secrets/secretReferenceOverlay';
import { readProjectEffectiveDefinition } from '@/workspaces/projectSetup/projectEffectiveDefinition';
import { startProjectSetupAutostartServices } from '@/workspaces/projectSetup/projectSetupAutostart';
import { projectRuntimeAccountRowsInput } from '@/workspaces/projectAccountRows';
import { resolveProjectSetupAcceptedWorkspace } from '@/workspaces/projectSetup/projectSetupAcceptedWorkspace';
import { databaseDiscoveryEnvironmentNames, type ProjectDotenvPreparation } from '@/workspaces/projectSetup/projectDotenv';
import { prepareProjectSetup, type PreparedProjectSetupCommand, type PreparedProjectSetupPlan, type ProjectSetupPreparationInput } from '@/workspaces/projectSetup/projectSetupPreparation';
import { authorizePreparedProjectCommand, createProjectNativeInvocationCustody, executeProjectSetup, projectBaseEnvironment, publishProjectFiniteAdmission, type ProjectSetupExecutionInput, type ProjectSetupExecutionOutcome, type ProjectSetupOperationContext } from '@/workspaces/projectSetup/projectSetupExecution';
import { ProjectPackageManagerVersionV1Schema, type ProjectPackageManagerVersionV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { projectNativeServiceScope, readProjectExecutionInputs, resolveProjectNativeCommand } from '@/workspaces/projectSetup/projectNativeResolution';
import { readProjectDefinitionFileBytes } from '@/workspaces/projectSetup/nativeDefinitionFiles';
import { readLiteralCommandExecutedFiles, type LiteralCommandFileFactV1 } from '@/workspaces/projectSetup/literalCommandFiles';
import { PROJECT_SERVICE_PLACEMENT_UNAVAILABLE, PROJECT_SERVICE_PLACEMENT_UNAVAILABLE_MESSAGE, resolveProjectServiceStartChoice } from '@/workspaces/execution/projectServicePlacement';
import { validateWorkspacePath } from '@/rpc/handlers/pathSecurity';
import { buildProjectManagedServiceStartRequest, type ProjectManagedServiceSupervisionInput, type ProjectManagedServiceHandle, type EnvironmentProjectManagedServiceHandle, type createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import type { DeploymentServiceExportV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { Disposable } from '@happier-dev/plugin-sdk';
import type { ManagedServiceNativeLogReadV1, ManagedServiceNativeLogResultV1 } from '@happier-dev/protocol';
import type { ManagedServiceNativeInstanceV1, ManagedServiceNativeLogWatchV1 } from '@happier-dev/plugin-sdk/managed-services';
import { createObservationRelease } from '@/plugins/runtime/invocation/services/machineManagedServices';
import type { HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import type { ProjectNativeToolchainIo } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import type { MachineNativeEffectKey } from './machineNativeEffectAdmission';
import { discoverLocalServiceRunTargets } from './runTargets';
import type { LocalServiceLauncherStartExecutionOutcome, LocalServiceLauncherStartResolution } from './start';
import { DaemonLocalServiceLauncherStartResponseV1Schema, LocalServiceNativePrerequisiteV1Schema, LocalServiceEstablishmentFailureV1Schema, LocalServiceStartFailureDetailsV1Schema,
    LocalServiceStartApprovalReviewV1Schema, type LocalServiceStartApprovalReviewV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { PROJECT_SERVICE_RESTART_START_ROLE } from '@happier-dev/protocol/local/services/actionIdsV1';
import { stopProjectManagedService, type PrepareRestartProjectManagedService, type RestartProjectManagedService } from '../actions/executor';
import { createProjectServiceDeclarationTargetIdV1, LocalServiceManagedServiceActionTargetV1Schema, type ProjectServiceDeclarationRefV1 } from '@happier-dev/protocol/local/services/actions/v1';
import { SessionTerminalViewTargetV1Schema } from '@happier-dev/protocol/terminal';
import type { WorkspaceSyncWorkerTargetBasis } from '@/workspaces/sync/workspaceSyncPreparation';
import type { ProjectServiceStartChoice } from '@/workspaces/execution/projectServicePlacement';
import type { ProjectManifestV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { projectTerminalCustody } from '@/terminal/pty/custody';
import { workspaceAddressFromRefV1, projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { classifyMachineWorkspaceCheckout, isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { assertProjectReceivingPlacement } from '@/workspaces/execution/projectReceivingPlacement';
import { isProjectNativeProcessUncertain, preserveUnconfirmedNativeProcess, type ProjectNativeAdapterLeaseV1, type ProjectNativeAdapterProductionV1 } from '@/plugins/runtime/lifecycle/contributions/targetProjectNativeAdapters';
import { ProjectNativeToolchainUncertainError } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import type { ProjectNativeEffectCaptureForHost } from '@/plugins/runtime/invocation/services/exec';
import { openNativeComposeCopyFacts } from './nativeComposeAutomaticCopies';
import { assertNativeComposeAvailable, createNativeComposeLifecycle, NativeComposePrerequisiteError, type NativeComposeObservationIo, type NativeComposeActivatedProject } from './nativeComposeLifecycle';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { readRunDatabaseStartOutput, provisionRunDatabase, readRunDatabaseCreation, removeRunDatabaseSecret,
    requireWorkflowServiceInvocation, workflowServiceInvocation } from './runDatabase';
import type { DeploymentDataCreationReferenceV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { removeNativeComposeRunDatabase } from './nativeComposeLifecycle';
import { WorktreePortsUnavailableV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/worktreePortsV1';

type ActionContext = RuntimeActionExecuteArgs['context'];
type CanonicalPoolRead = RuntimeActionExecuteArgs['executeCanonicalAction'];
type AdmittedReview = Readonly<{
    runtime: ProjectFiniteActionRuntime;
    request: DaemonLocalServiceLauncherStartRequestV1 & Required<Pick<DaemonLocalServiceLauncherStartRequestV1, 'workspace' | 'declaration'>>;
    ingress: RpcHandlerContext & Required<Pick<RpcHandlerContext, 'machineAdmission' | 'verifyMachineAdmissionCurrent'>>;
    context: NonNullable<ActionContext>;
    originalEnvironment: Readonly<NodeJS.ProcessEnv>;
    /** One Start invocation shares its selected files across remeasurements. */
    dotenvPreparations?: Map<string, ProjectDotenvPreparation>;
    runtimeEnvironments?: Map<string, Readonly<Record<string, string>>>;
    /** The requester native operation that the containing setup or launch already holds. */
    memberOperation?: MemberOperation;
    invocationEnvironment?: Readonly<Record<string, string>>;
}>;
type MemberOperation = Awaited<ReturnType<NonNullable<ProjectFiniteActionRuntime['nativeOperationRuntime']>['prepareNativeOperation']>>;
type SupportedServiceCommand = Exclude<PreparedProjectSetupCommand, { kind: 'pluginNativeReference' }>;
type SelectedDeclaration = Readonly<{
    targetId: string;
    reviewedEffectDigest: string;
    workspace: NonNullable<DaemonLocalServiceLauncherStartRequestV1['workspace']>;
    declaration: ProjectServiceDeclarationRefV1;
    runtime: ProjectFiniteActionRuntime;
    source?: SourceReview;
    localComposeReview?: Review;
}>;
type PluginRuntimeLease = Readonly<{
    registry: Readonly<{ projectManagedServices: Pick<ReturnType<typeof createManagedServicesOwner>, 'superviseProject' | 'resolveProjectServiceDeclaration'> }>
        & Partial<Pick<ResolvedExecutablePluginRuntimeRegistry, 'prepareServiceLaunchEnvironments'>>;
    release(): Promise<void>;
}>;
export type ProjectServiceDeclarationStarterInput = Readonly<{
    /** The already mounted finite owner supplies its actual PTY and operation ports. */
    resolveRuntime(ingress: RpcHandlerContext): Promise<ProjectFiniteActionRuntime | null>;
    acquirePluginRuntime(): Promise<PluginRuntimeLease & {
        registry: { projectManagedServices: Pick<ReturnType<typeof createManagedServicesOwner>, 'stopWorkflowRunServices'> };
    }>;
}>;

/** One already-activated project produces N observations, never N native starts. */
export async function produceEnvironmentProjectServices(input: Readonly<{
    owner: Pick<ReturnType<typeof createManagedServicesOwner>, 'superviseProject' | 'machineServiceRows'>;
    serverId: string;
    release: DeploymentSourceMaterializationV1;
    appliedServiceExports?: readonly DeploymentServiceExportV1[];
    specIdentity: string;
    signal?: AbortSignal;
    isCurrent(): boolean;
    /** Cold first-use recovery; never supersedes a live producer observation. */
    recovery?: true;
    nativeEffects: Readonly<{ keys: readonly MachineNativeEffectKey[]; settleNative?: () => Promise<void> }>;
    io: NativeComposeObservationIo;
    copyFacts?: Readonly<{ environmentRoot: string; receipt: string }>;
    project: Pick<NativeComposeActivatedProject, 'composeArgs' | 'services' | 'nativeIdsForService' | 'authorizeServiceObserver'> & Readonly<{
        /** Cold observation cannot reconstruct the secret-bearing activation render. */
        nativeFactsForService(composeService: string): ReturnType<NativeComposeActivatedProject['nativeFactsForService']> | undefined;
    }>;
}>): Promise<readonly EnvironmentProjectManagedServiceHandle[]> {
    const handles: EnvironmentProjectManagedServiceHandle[] = [];
    const nativeProject = input.nativeEffects.keys.find(key => key.kind === 'composeProject');
    const projectName = input.project.composeArgs[input.project.composeArgs.indexOf('--project-name') + 1];
    const copyFacts = input.copyFacts && nativeProject && projectName
        ? openNativeComposeCopyFacts({ ...input.copyFacts, project: projectName, engineId: nativeProject.dockerEndpoint }) : undefined;
    const rules = await copyFacts?.read();
    for (const composeService of input.project.services) {
        input.signal?.throwIfAborted();
        const rule = rules?.find(entry => entry.service === composeService);
        let observed: EnvironmentProjectManagedServiceHandle | undefined;
        const native = createNativeComposeLifecycle({ args: input.project.composeArgs, io: input.io,
            retainLaunch: () => input.project.authorizeServiceObserver(),
            engineId: nativeProject?.dockerEndpoint,
            environment: { composeService, containerIds: input.project.nativeIdsForService(composeService),
                facts: input.project.nativeFactsForService(composeService),
                ...(copyFacts && rule && nativeProject ? {
                    automaticCopies: { facts: copyFacts, rule, key: nativeProject },
                    publishCopyChange() {
                        if (observed?.isCurrent()) input.owner.machineServiceRows.publish(observed);
                    },
                } : {}) } });
        const launch = input.project.authorizeServiceObserver();
        const releaseObservation = createObservationRelease(() => launch.release());
        let transferred = false;
        try {
            native.bindLaunch(launch);
            const handle = await input.owner.superviseProject({ kind: 'environment', serverId: input.serverId,
                machineId: input.release.machineId, environmentId: input.release.environmentId,
                environmentInstanceId: input.release.environmentInstanceId, deploymentId: input.release.deploymentId,
                release: input.release, composeService, serviceId: `${input.release.environmentInstanceId}/${composeService}`,
                appliedServiceExports: input.appliedServiceExports,
                // A restore can replace containers within one deployment receipt.
                // The supervisor must replace that observation, while an unchanged
                // native member keeps its existing observer and service generation.
                specIdentity: JSON.stringify([input.specIdentity, [...input.project.nativeIdsForService(composeService)].sort(),
                    ...(rule ? [rule.preference] : [])]),
                signal: input.signal, isCurrent: input.isCurrent, ...(input.recovery ? { recovery: true as const } : {}),
                nativeEffects: input.nativeEffects, releaseObservation,
                processSpec: { mode: { kind: 'native', builtinLifecycle: native.lifecycle } },
            });
            if (handle.kind !== 'environment') throw new Error('environment_service_witness_mismatch');
            observed = handle;
            transferred = true;
            handles.push(handle);
        } finally { if (!transferred) await releaseObservation(); }
    }
    return handles;
}

type Review = Readonly<{
    kind: 'target';
    source?: SourceReview;
    runtime: ProjectFiniteActionRuntime;
    preparation: ProjectSetupPreparationInput;
    plan: PreparedProjectSetupPlan;
    approvalTarget: LocalServiceStartApprovalReviewV1['target'];
    setupNotRequired: boolean;
    setupReview?: Readonly<{ code: 'project_setup_consent_required' | 'project_setup_effect_changed'; reviewedEffect: JsonValue; reviewedEffectDigest: string }>;
    declaration: ProjectServiceDeclarationRefV1;
    serviceId: string;
    execution: 'primary' | 'portable';
    command: SupportedServiceCommand;
    processMode: ProjectManagedServiceSupervisionInput['processSpec']['mode'];
    nativeLifecycleLease?: ProjectNativeAdapterLeaseV1;
    builtinNative?: ReturnType<typeof createNativeComposeLifecycle>;
    releaseNativeLifecycle?: () => Promise<void>;
    reviewedEffect: JsonValue;
    reviewedEffectDigest: string;
}>;
type SourceReview = Readonly<{
    kind: 'source';
    runtime: ProjectFiniteActionRuntime;
    basis: WorkspaceSyncWorkerTargetBasis;
    snapshot: Awaited<ReturnType<NonNullable<ProjectFiniteActionRuntime['inspectSourceProjectManifest']>>>;
    manifest: ProjectManifestV1;
    choice: Extract<ProjectServiceStartChoice, { status: 'resolved' }>['choice'];
    placementEffectDigest: string;
    /** Literal host commands can be reviewed before transfer; native effects use target facts after clean preparation. */
    serviceEffectDigest?: string;
    executionInputs: readonly ProjectExecutionInputV1[];
    signal: AbortSignal;
    reviewedEffect: JsonValue;
    reviewedEffectDigest: string;
}>;
class ServiceStartRefusal extends Error {
    constructor(readonly code: string, readonly review?: Readonly<{ reviewedEffect: JsonValue; reviewedEffectDigest: string }>,
        readonly childFailure?: ActionExecuteFailure, readonly packageManagerVersion?: ProjectPackageManagerVersionV1,
        readonly requirementNames?: readonly string[]) { super(code); }
}
const digest = (value: unknown) => createHash('sha256').update(createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(value))).digest('hex');
const codeOf = (error: unknown) => readRpcErrorCode(error) ?? (error instanceof ServiceStartRefusal ? error.code
    : error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'project_service_start_unavailable');
const refusal = (error: unknown, nativeCompose = false): Extract<LocalServiceLauncherStartResolution<SelectedDeclaration>, { ok: false }> => {
    const childFailure = error instanceof ServiceStartRefusal ? error.childFailure : undefined;
    const details = readRecord(childFailure?.details ?? (isPluginError(error) ? error.details : undefined));
    const packageManagerVersion = error instanceof ServiceStartRefusal
        ? error.packageManagerVersion ?? ProjectPackageManagerVersionV1Schema.safeParse(details.packageManagerVersion).data
        : undefined;
    const requirementNames = error instanceof ServiceStartRefusal
        ? error.requirementNames ?? LocalServiceStartFailureDetailsV1Schema.safeParse(details).data?.requirementNames : undefined;
    const prerequisite = LocalServiceNativePrerequisiteV1Schema.safeParse(childFailure || (isPluginError(error) && error.code === 'native_tool_unavailable')
        ? details.prerequisite : undefined);
    const runtimeFailure = WorktreePortsUnavailableV1Schema.safeParse(error && typeof error === 'object' && 'runtimeFailure' in error ? error.runtimeFailure : undefined);
    const failure = LocalServiceEstablishmentFailureV1Schema.safeParse(runtimeFailure.success
        ? { cause: 'runtime_unavailable', reason: runtimeFailure.data.reason,
            ...(runtimeFailure.data.causeCode ? { causeCode: runtimeFailure.data.causeCode } : {}) }
        : childFailure || (isPluginError(error) && error.code === 'plugin_managed_service_establishment_failed')
            ? details.establishmentFailure : undefined);
    const reasonCode = !childFailure && failure.success && failure.data.cause === 'port_in_use'
        ? (nativeCompose ? 'deployment_port_in_use' : 'project_service_start_unavailable')
        // Somebody stopped the service while it was starting: the Start ended, nothing failed.
        : codeOf(error) === 'plugin_operation_aborted' ? 'cancelled' : codeOf(error);
    return { ok: false, reasonCode,
        failureCause: childFailure?.failureCause ?? projectActionFailureCauseV1(error, 'service.launch.supervision', { allowUnknownErrorCode: true }),
        ...(error instanceof ServiceStartRefusal && error.review ? error.review : {}),
        ...(failure.success ? { establishmentFailure: failure.data } : {}),
        ...(packageManagerVersion ? { packageManagerVersion } : {}),
        ...(requirementNames ? { requirementNames: [...requirementNames] } : {}),
        ...(prerequisite.success ? { prerequisite: prerequisite.data } : {}) };
};
async function literalServiceCommand(source: Extract<ProjectCommandSourceV1, { kind: 'command' }>, root: string, os: string): Promise<Extract<SupportedServiceCommand, { kind: 'literal' }>> {
    if (source.platforms && !source.platforms.some(platform => platform === os)) throw new ServiceStartRefusal('project_service_platform_unsupported');
    if (source.command.includes('\0')) throw new ServiceStartRefusal('project_command_invalid');
    // The current workspace source answers for a member-private checkout.
    const cwd = await validateWorkspacePath((source.cwd ?? '.').replaceAll('\\', '/'), root);
    if (!cwd.valid || !cwd.resolvedPath) throw new ServiceStartRefusal('outside_root');
    return { kind: 'literal', source, cwd: cwd.resolvedPath };
}

/** Effect dependency of the canonical, approved launcher Action; not an alternate dispatcher. */
export function createProjectServiceDeclarationStarter(input: ProjectServiceDeclarationStarterInput) {
    const platformFor = (runtime: ProjectFiniteActionRuntime) => ({ os: (runtime.platform ?? process.platform) === 'win32' ? 'windows' : runtime.platform ?? process.platform, arch: runtime.arch ?? process.arch });
    /** A Separate-users requester's setup and Service run as its member user: each holds one
     * requester native operation, released only after its own process custody settles. */
    async function prepareMemberOperation(runtime: ProjectFiniteActionRuntime, ingress: RpcHandlerContext, signal: AbortSignal): Promise<MemberOperation | undefined> {
        if (!isProjectCheckoutReadAsMember(runtime)) return undefined;
        const requesterIdentity = runtime.requesterIdentity;
        if (requesterIdentity?.kind !== 'isolated' || !runtime.nativeOperationRuntime) throw new ServiceStartRefusal('agent_isolation_unavailable');
        const material = Object.freeze({ materializationKey: randomUUID(), environment: Object.freeze({}), selectedMaterials: Object.freeze([]) });
        return await runtime.nativeOperationRuntime.prepareNativeOperation({ requesterIdentity, ingress, signal, readMaterial: () => material });
    }
    /** Runs an admitted setup or launch under its member operation: execution custody plus the checkout reads it makes. */
    function withMemberExecution<T>(reviewed: Review, inputs: AdmittedReview, signal: AbortSignal, member: MemberOperation,
        execute: (custody: Pick<ProjectSetupExecutionInput, 'agentIsolation' | 'requesterIdentity' | 'nativeExecutionIdentity'>) => Promise<T>): Promise<T> {
        const custody = { agentIsolation: member.agentIsolation, requesterIdentity: reviewed.runtime.requesterIdentity,
            ...(member.memberIdentity ? { nativeExecutionIdentity: member.memberIdentity } : {}) };
        return withProjectMemberWorkspaceSource({ runtime: reviewed.runtime, ingress: inputs.ingress, context: { ...inputs.context, signal },
            workspace: workspaceAddressFromRefV1(reviewed.plan.workspace), accepted: reviewed.plan.workspace, native: member,
            read: () => execute(custody) });
    }
    async function readPlacement(runtime: ProjectFiniteActionRuntime, request: DaemonLocalServiceLauncherStartRequestV1,
        ingress: RpcHandlerContext, context: ActionContext, workspaceRefId: string,
        assertNotCancelled: () => void,
        phase: <T>(name: string, read: () => T | Promise<T>) => Promise<T>) {
        const config = await phase('placement_context', () => runtime.resolveWorkspaceExecutionConfig(context, ingress, 'localServices.launcher.start'));
        assertNotCancelled();
        if (!config?.getService || !request.declaration) throw new ServiceStartRefusal(PROJECT_SERVICE_PLACEMENT_UNAVAILABLE);
        const selection = request.declaration.selection;
        const placement = await phase('placement_read', () => config.getService!({ workspace: { serverId: runtime.serverId, refId: workspaceRefId },
            serviceName: selection.kind === 'manifest' ? selection.name : request.targetId }));
        assertNotCancelled();
        if (placement.status !== 'ready') throw new ServiceStartRefusal(`project_service_placement_${placement.status}`);
        return placement;
    }
    function readChoice(placement: Awaited<ReturnType<typeof readPlacement>>, request: DaemonLocalServiceLauncherStartRequestV1,
        service: NonNullable<ProjectManifestV1['services']>[string] | undefined) {
        const resolved = resolveProjectServiceStartChoice({ execution: service?.execution ?? 'primary', placement, invocation: request.choice });
        if (resolved.status === 'refused') throw new ServiceStartRefusal(resolved.reason);
        return { placement, choice: resolved.choice };
    }
    async function admitRequest(request: DaemonLocalServiceLauncherStartRequestV1, ingress?: RpcHandlerContext, context?: ActionContext): Promise<AdmittedReview> {
        if (!ingress?.machineAdmission || !ingress.verifyMachineAdmissionCurrent) throw new ServiceStartRefusal('machine_admission_required');
        if (!context) throw new ServiceStartRefusal('project_service_action_context_unavailable');
        if (request.runDatabase) requireWorkflowServiceInvocation(context);
        if (!request.workspace || !request.declaration) throw new ServiceStartRefusal('launcher_start_declaration_unavailable');
        const constrained = readProjectFiniteIngressRefusal(ingress);
        if (constrained) throw new ServiceStartRefusal(constrained.errorCode);
        const runtime = await input.resolveRuntime(ingress);
        if (!runtime) throw new ServiceStartRefusal('project_service_runtime_unavailable');
        const admission = ingress.machineAdmission;
        if (admission.machineId !== runtime.machineId || request.machineId !== runtime.machineId
            || !await isServerProfileHomeIdentity(runtime.serverId, request.workspace.serverId)
            || context.serverId && context.serverId !== runtime.serverId
                && context.serverId !== request.workspace.serverId) throw new ServiceStartRefusal('target_mismatch');
        const signal = context.signal ? AbortSignal.any([ingress.signal, context.signal]) : ingress.signal;
        if (!runtime.isCurrent) throw new ServiceStartRefusal('project_requester_credentials_unavailable');
        const refusal = await readProjectRuntimeAdmissionRefusal(runtime, { ...ingress, signal });
        if (refusal) throw new ServiceStartRefusal(refusal.errorCode);
        const sessionProject = await runtime.readSessionServiceProject?.(request, signal);
        const serviceRuntime: ProjectFiniteActionRuntime = sessionProject
            ? { ...runtime, credentials: undefined, sessionCustody: undefined, carriedProject: undefined, ...sessionProject }
            : runtime;
        return { runtime: serviceRuntime, originalEnvironment: Object.freeze({ ...(runtime.hostEnvironment ?? process.env) }),
            request: { ...request, workspace: request.workspace, declaration: request.declaration },
            ingress: { ...ingress, machineAdmission: admission, verifyMachineAdmissionCurrent: ingress.verifyMachineAdmissionCurrent }, context };
    }
    async function review(nativeInvocations: Set<ProjectNativeEffectCaptureForHost>, { runtime: authorityRuntime, request, ingress, context, dotenvPreparations, runtimeEnvironments, originalEnvironment, memberOperation, invocationEnvironment }: AdmittedReview,
        afterCopy = false, executeCanonicalAction?: CanonicalPoolRead,
        nativeCustody?: Pick<ReturnType<typeof createProjectNativeInvocationCustody>, 'retain'>,
        approvalPreparation = false, copiedSource?: SourceReview, admittedLaunch = false): Promise<Review | SourceReview> {
        const phase = async <T>(name: string, read: () => T | Promise<T>): Promise<T> => {
            const startedAt = performance.now();
            let status: 'completed' | 'failed' = 'failed';
            try { const result = await read(); status = 'completed'; return result; }
            finally { logger.debug('[ProjectService] launch phase', { phase: name, status,
                requestId: context?.actionRequestId, machineId: request.machineId, targetId: request.targetId,
                afterCopy, approvalPreparation, durationMs: Math.round(performance.now() - startedAt) }); }
        };
        const approval = context.nativeServiceStartApproval;
        const { testInbox } = request;
        const environmentBindingsInput = composeProjectLauncherSecretBindings(request.environmentBindings, request.testSecrets, authorityRuntime.platform ?? process.platform);
        if (approval && !sameStrictJsonValue(approval.request, request)) throw new ServiceStartRefusal('project_service_effect_changed');
        const admission = ingress.machineAdmission;
        const signal = context.signal ? AbortSignal.any([ingress.signal, context.signal]) : ingress.signal;
        const assertNotCancelled = () => {
            if (signal.aborted) throw new ServiceStartRefusal('cancelled');
        };
        // Admission belongs to the request. Effect reviews retain local cancellation;
        // each Home call and the native resource owner enforce their own boundary.
        assertNotCancelled();
        // Resolve the submitted address with the admitted profile and its Home aliases.
        let association = await phase('source_workspace', () => resolveProjectSetupAcceptedWorkspace({
            address: request.workspace, ...projectRuntimeAccountRowsInput(authorityRuntime),
            serverId: authorityRuntime.serverId, serverHttpBaseUrl: authorityRuntime.serverHttpBaseUrl, signal }));
        const runtime = { ...authorityRuntime, serverId: association.workspace.serverId };
        assertNotCancelled();
        if (request.declaration.workspaceRefId !== association.workspace.id || request.workspaceId && request.workspaceId !== association.workspace.id) throw new ServiceStartRefusal('wrong_workspace');
        const sourceAssociation = association;
        const assertPlacement = async (choice: Extract<ProjectServiceStartChoice, { status: 'resolved' }>['choice']) => {
            await assertProjectReceivingPlacement({ choice, sourceMachineId: workspaceAddressFromRefV1(sourceAssociation.workspace).machineId,
                receivingMachineId: runtime.machineId, ...(executeCanonicalAction ? { readPool: async poolId => {
                    assertNotCancelled();
                    const result = await executeCanonicalAction('machines.pools.get', { poolId });
                    assertNotCancelled();
                    return result;
                } } : {}) });
        };
        // A Separate-users requester's local checkout is private to its member user: every
        // checkout read of this review goes through the one member workspace source owner.
        const reviewAccepted = async (): Promise<Review | SourceReview> => {
        let worker: SourceReview | undefined;
        let localDefinition: Awaited<ReturnType<typeof readProjectEffectiveDefinition>> | undefined;
        if (association.workspace.machineId !== runtime.machineId) {
            if (!runtime.inspectSourceProjectManifest) throw new ServiceStartRefusal('project_source_declaration_unavailable');
            // These are independent passive reads. Placement stays current;
            // portability comes from SOURCE, never destination-authored policy.
            const [snapshot, sourcePlacement] = await Promise.all([
                // Retain this request's one SOURCE review. TARGET bytes after
                // copy must match that basis; a later SOURCE read cannot prove
                // the bytes that the destination will actually execute.
                copiedSource ? copiedSource.snapshot
                    : phase('source_manifest', () => runtime.inspectSourceProjectManifest!({ source: sourceAssociation.workspace, signal,
                        ...(request.declaration!.selection.kind === 'manifest'
                            ? { command: { usage: 'service', name: request.declaration!.selection.name } } : {}) })),
                phase('source_placement', () => readPlacement(runtime, request, ingress, context, sourceAssociation.workspace.id, assertNotCancelled, phase)),
            ]);
            assertNotCancelled();
            if (snapshot.document?.status === 'invalid') throw new ServiceStartRefusal('invalid_manifest');
            const manifest = snapshot.effectiveDefinition?.effectiveManifest ?? snapshot.document?.manifest;
            const selection = request.declaration.selection;
            const service = selection.kind === 'manifest' ? manifest?.services?.[selection.name] : undefined;
            if (selection.kind === 'manifest' && !service) throw new ServiceStartRefusal('project_service_not_found');
            const { placement, choice } = readChoice(sourcePlacement, request, service);
            await phase('source_receiving_placement', () => assertPlacement(choice));
            if (request.targetId !== createProjectServiceDeclarationTargetIdV1(association.workspace, selection)) throw new ServiceStartRefusal('launcher_target_unknown');
            if (!manifest || !service) throw new ServiceStartRefusal('project_service_not_found');
            const eligibility = await phase('source_memory_eligibility', () => runtime.workerAdmission.observeServiceEligibility(manifest?.workspace?.memoryDemand, { includeLoad: false }));
            if (!eligibility.eligible) throw new ServiceStartRefusal(eligibility.reason ?? 'project_service_admission_unavailable');
            assertNotCancelled();
            if (!runtime.resolveWorkerTarget || !runtime.prepareDequeue) throw new ServiceStartRefusal('workspace_sync_source_unavailable');
            const basis = await phase('worker_target', () => runtime.resolveWorkerTarget!({ source: association.workspace, signal }));
            assertNotCancelled();
            if (isManagedWorkspaceRefV2(basis.target) || basis.target.machineId !== runtime.machineId || digest(workspaceAddressFromRefV1(basis.source)) !== digest(workspaceAddressFromRefV1(association.workspace))
                || basis.source.projectKey !== association.workspace.projectKey
                || basis.target.projectKey !== association.workspace.projectKey) throw new ServiceStartRefusal('project_workspace_changed');
            const literalHost = service.source.kind === 'command' && (!manifest.toolchain || manifest.toolchain.kind === 'host');
            const executionFiles = new Map<string, string>();
            if (service.source.kind !== 'command') {
                const command = snapshot.commands?.find(entry => entry.usage === 'service'
                    && selection.kind === 'manifest' && entry.name === selection.name && digest(entry.source) === digest(service.source));
                if (!command?.executionInputs?.length) throw new ServiceStartRefusal('project_source_declaration_unavailable');
                for (const fact of command.executionInputs) executionFiles.set(fact.file, fact.hash);
            }
            if (manifest.toolchain && manifest.toolchain.kind !== 'host') {
                if (!snapshot.toolchainExecutionInputs?.length) throw new ServiceStartRefusal('project_source_declaration_unavailable');
                for (const fact of snapshot.toolchainExecutionInputs) executionFiles.set(fact.file, fact.hash);
            }
            if (literalHost) {
                // SOURCE read the non-ignored scripts the command runs; the copy must carry these bytes.
                if (!snapshot.commandExecutedFiles) throw new ServiceStartRefusal('project_source_declaration_unavailable');
                for (const fact of snapshot.commandExecutedFiles) executionFiles.set(fact.file, fact.hash);
            }
            const executionInputs = [...executionFiles].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([file, hash]) => ({ file, hash }));
            const serviceEffect = literalHost && service.source.kind === 'command'
                ? { command: await literalServiceCommand(service.source, basis.target.rootPath, platformFor(runtime).os),
                    toolchain: { kind: 'host' }, configEnvironment: runtime.configEnvironment ?? {}, platform: platformFor(runtime) }
                : undefined;
            const reviewedEffect = projectNativeJsonValueForTransport({ v: 1, purpose: 'service', declaration: request.declaration,
                ...(testInbox ? { testInbox } : {}),
                ...(environmentBindingsInput ? { environmentBindings: environmentBindingsInput } : {}),
                source: { ...workspaceAddressFromRefV1(association.workspace), projectKey: association.workspace.projectKey },
                target: { ...workspaceAddressFromRefV1(basis.target), projectKey: basis.target.projectKey }, manifest, fileBasis: snapshot.basis, serviceEffect,
                ...(!literalHost || executionInputs.length ? { executionInputs } : {}),
                route: basis.relationships.map(({ relationshipId, controllerMachineId, alphaWorkspaceRefId, betaWorkspaceRefId }) => ({ relationshipId, controllerMachineId, alphaWorkspaceRefId, betaWorkspaceRefId })),
                placement: placement.placement, choice, configEnvironment: runtime.configEnvironment ?? {}, platform: platformFor(runtime) });
            worker = { kind: 'source', runtime, basis, snapshot, manifest, choice, signal, reviewedEffect, reviewedEffectDigest: digest(reviewedEffect),
                placementEffectDigest: digest({ placement: placement.placement, choice }), executionInputs,
                ...(serviceEffect ? { serviceEffectDigest: digest(serviceEffect) } : {}) };
            // The ordinary launcher can review a literal SOURCE effect before transfer.
            // Durable approval additionally requires the actual target's preparation facts.
            if (!afterCopy && literalHost && !approval) {
                assertNotCancelled();
                return worker;
            }
            // Native command/toolchain review needs the actual destination's installed
            // tools and current copied files. Sync remains the sole transfer owner;
            // neither native evaluation nor Service launch happens during this review.
            if (!afterCopy && !approval) {
                await phase('clean_preparation', () => runtime.prepareDequeue!({ workspace: basis.source, choice, basis, signal }));
                assertNotCancelled();
            }
            association = await phase('target_workspace', () => resolveProjectSetupAcceptedWorkspace({ address: workspaceAddressFromRefV1(basis.target), ...projectRuntimeAccountRowsInput(authorityRuntime),
                serverId: authorityRuntime.serverId, serverHttpBaseUrl: authorityRuntime.serverHttpBaseUrl, signal }));
            assertNotCancelled();
            const copiedInputs = await phase('copied_inputs', () => readProjectExecutionInputs(association.workspace.rootPath, executionInputs.map(fact => fact.file)));
            assertNotCancelled();
            if (!copiedInputs || digest(copiedInputs) !== digest(executionInputs)) throw new ServiceStartRefusal('project_service_effect_changed');
        } else {
            const selectedDefinition = await phase('local_manifest', () => readProjectEffectiveDefinition({ root: association.workspace.rootPath,
                account: projectRuntimeAccountRowsInput(runtime), project: association.project,
                serverHttpBaseUrl: runtime.serverHttpBaseUrl, signal }));
            localDefinition = selectedDefinition;
            const currentTargets = await phase('local_declarations', () => discoverLocalServiceRunTargets({ roots: [], acceptedWorkspaceRefs: [association.workspace],
                includePackageScripts: request.declaration.selection.kind === 'native',
                effectiveDefinitions: new Map([[association.workspace, selectedDefinition.effectiveDefinition]]) }));
            assertNotCancelled();
            if (!currentTargets.targets.some(target => 'declaration' in target && target.id === request.targetId && digest(target.declaration) === digest(request.declaration))) throw new ServiceStartRefusal('launcher_target_unknown');
        }
        const definition = localDefinition ?? await phase('local_manifest', () => readProjectEffectiveDefinition({ root: association.workspace.rootPath,
            account: projectRuntimeAccountRowsInput(runtime), project: association.project,
            serverHttpBaseUrl: runtime.serverHttpBaseUrl, signal,
            ...(worker ? { repositorySnapshot: worker.snapshot } : {}) }));
        const manifest = worker?.manifest ?? definition.effectiveDefinition.effectiveManifest;
        const { environmentBindings, secretEnvironment } = await phase('requester_environment', () => resolveProjectRequesterSecretInputs(runtime, {
            actionContext: context,
            project: sourceAssociation.project, requirements: manifest?.environmentVariables ?? [],
            environmentBindings: environmentBindingsInput,
        }, signal));
        // An approval addresses the resolved checkout using the Home ID in the signed request.
        const approvalTarget = { ...workspaceAddressFromRefV1(association.workspace), serverId: request.workspace.serverId };
        if (approval && !sameStrictJsonValue(approval.target, approvalTarget)) {
            throw new ServiceStartRefusal('project_service_effect_changed');
        }
        const dotenvKey = JSON.stringify([association.workspace.machineId, association.workspace.rootPath]);
        let dotenvPreparation = dotenvPreparations?.get(dotenvKey);
        if (!dotenvPreparation) {
            dotenvPreparation = createProjectRuntimeDotenvPreparation({ runtime, ingress, workspace: association.workspace,
                context, originalEnvironment });
            dotenvPreparations?.set(dotenvKey, dotenvPreparation);
        }
        const selection = request.declaration.selection;
        let runtimeEnvironment = admittedLaunch ? runtimeEnvironments?.get(dotenvKey) : undefined;
        if (admittedLaunch && runtimeEnvironment === undefined) {
            const runtimeBindings = await prepareProjectWorktreeRuntime({ workspace: association.workspace, manifest,
                ...(selection.kind === 'manifest' ? { serviceName: selection.name } : {}), signal });
            if (runtimeBindings.kind !== 'ready') throw Object.assign(new Error(runtimeBindings.code), {
                code: runtimeBindings.code, runtimeFailure: runtimeBindings });
            runtimeEnvironment = runtimeBindings.runtimeEnvironment;
            runtimeEnvironments?.set(dotenvKey, runtimeEnvironment);
        }
        const preparation: ProjectSetupPreparationInput = { workspace: association.workspace, projectAssociation: association,
            acceptedSetup: definition.acceptedSetup,
            ...(request.runDatabase ? { withoutSetup: true } : {}),
            ...(runtimeEnvironment ? { runtimeEnvironment } : {}),
            requesterIdentity: runtime.requesterIdentity,
            approvalContext: context,
            requester: { ...projectRuntimeAccountRowsInput(runtime), serverHttpBaseUrl: runtime.serverHttpBaseUrl }, purpose: 'setup',
            platform: platformFor(runtime),
            nativeIo: runtime.nativeIo, signal,
            dotenvPreparation,
            originalEnvironment,
            ...(testInbox ? { suppliedConfigNames: [testInbox.variable] } : {}),
            ...(invocationEnvironment ? { invocationEnvironment } : {}),
            ...(approval?.setup?.required ? { effectDecision: {
                project: approval.setup.project, reviewedEffectDigest: approval.setup.reviewedEffectDigest } } : {}),
            retainNativeInvocation: production => nativeCustody ? nativeCustody.retain(production) : nativeInvocations.add(production),
            ...(runtime.successHomeDir ? { successHomeDir: runtime.successHomeDir } : {}),
            ...(environmentBindings ? { environmentBindings } : {}),
            ...(secretEnvironment ? { secretEnvironment } : {}),
            ...(runtime.configEnvironment ? { configEnvironment: runtime.configEnvironment } : {}),
            ...(runtime.plugins ? { plugins: runtime.plugins } : {}),
        };
        assertNotCancelled();
        const prepared = await phase('setup_review', () => prepareProjectSetup(preparation));
        assertNotCancelled();
        if (prepared.kind === 'refused') throw new ServiceStartRefusal(prepared.code, undefined, undefined,
            prepared.packageManagerVersion, prepared.requirementNames);
        const plan = prepared.plan;
        if (approval?.setup && (approval.setup.reviewedEffectDigest !== plan.reviewedEffectDigest
            || !sameStrictJsonValue(approval.setup.project, plan.project))) {
            throw new ServiceStartRefusal('project_service_effect_changed');
        }
        const eligibility = await phase('target_memory_eligibility', () => runtime.workerAdmission.observeServiceEligibility(plan.manifest?.workspace?.memoryDemand, { includeLoad: false }));
        if (!eligibility.eligible) throw new ServiceStartRefusal(eligibility.reason ?? 'project_service_admission_unavailable');
        assertNotCancelled();
        if (worker && (digest(plan.fileBasis) !== digest(worker.snapshot.basis) || digest(plan.manifest) !== digest(worker.manifest))) throw new ServiceStartRefusal('project_service_effect_changed');
        const service = selection.kind === 'manifest' ? plan.manifest?.services?.[selection.name] : undefined;
        const source: ProjectCommandSourceV1 | undefined = selection.kind === 'native' ? selection.source : service?.source;
        if (!source) throw new ServiceStartRefusal('project_service_not_found');
        if (request.runDatabase && (source.kind !== 'native' || source.tool !== 'compose')) {
            throw new ServiceStartRefusal('test_database_service_unavailable');
        }
        const { placement, choice } = await phase('target_placement', async () => readChoice(
            await readPlacement(runtime, request, ingress, context, sourceAssociation.workspace.id, assertNotCancelled, phase), request, service));
        if (worker && digest({ placement: placement.placement, choice }) !== worker.placementEffectDigest) throw new ServiceStartRefusal('project_service_effect_changed');
        await phase('target_receiving_placement', () => assertPlacement(choice));
        if (prepared.kind === 'pendingApproval' && !approvalPreparation && (!worker || !worker.serviceEffectDigest)) {
            assertNotCancelled();
            throw new ServiceStartRefusal(prepared.code, {
                reviewedEffect: projectNativeJsonValueForTransport(prepared.plan.reviewedEffect), reviewedEffectDigest: prepared.plan.reviewedEffectDigest,
            });
        }
        let command: SupportedServiceCommand;
        let nativeLifecycleLease: ProjectNativeAdapterLeaseV1 | undefined;
        let builtinNative: Review['builtinNative'];
        let releaseNativeLifecycle: Review['releaseNativeLifecycle'];
        const assignedPort = service?.runtime && (service.runtime.primary || service.runtime.portSlot !== undefined)
            ? Number(projectBaseEnvironment({ hostEnvironment: runtime.hostEnvironment }, plan).PORT) : undefined;
        const servicePort = assignedPort !== undefined && Number.isInteger(assignedPort) && assignedPort > 0 && assignedPort <= 65_535
            ? assignedPort : service?.port;
        let processMode: Review['processMode'] = servicePort
            ? { kind: 'managedSpawn', port: servicePort, onPortCollision: 'fail', endpointDetection: { kind: 'detectAfterLaunch', minimumConfidence: 'high' } }
            : { kind: 'managedSpawn', endpointNone: true,
                endpointDetection: { kind: 'detectAfterLaunch', minimumConfidence: 'high' } };
        if (source.kind === 'command') {
            command = await literalServiceCommand(source, association.workspace.rootPath, preparation.platform.os);
        } else {
            assertNotCancelled();
            let production: ProjectNativeAdapterProductionV1 | undefined;
            if (source.kind === 'pluginNative') {
                if (!runtime.plugins) throw new ServiceStartRefusal('native_service_instance_unavailable');
                const selected = await phase('native_adapter', () => runtime.plugins!.resolveProjectNativeAdapter(source.adapter, 'resolveCommand'));
                if (selected.kind === 'refused') throw new ServiceStartRefusal(selected.code);
                nativeLifecycleLease = selected.lease;
                const acquired = selected.lease.acquireProduction({ root: association.workspace.rootPath,
                    environment: projectBaseEnvironment({ hostEnvironment: runtime.hostEnvironment }, plan), signal });
                if (acquired.kind !== 'ready') throw new ServiceStartRefusal(acquired.code);
                production = acquired.production;
                preparation.retainNativeInvocation!(production);
            }
            const resolved = await phase('native_command', () => resolveProjectNativeCommand({ root: association.workspace.rootPath, source, usage: 'service', io: runtime.nativeIo, signal,
                serviceScope: projectNativeServiceScope({ serverId: runtime.serverId, accountId: admission.actorAccountId }),
                ...(production ? { plugin: { lease: production } } : {}) }));
            assertNotCancelled();
            if (resolved.kind === 'refused') {
                if (source.kind === 'native' && source.tool === 'compose' && resolved.code === 'native_tool_unavailable') {
                    throw new NativeComposePrerequisiteError('not_installed');
                }
                throw new ServiceStartRefusal(resolved.code, undefined, undefined, resolved.packageManagerVersion);
            }
            if (source.kind === 'native' && resolved.kind === 'resolved') {
                command = { kind: 'native', source, resolution: resolved };
                if (source.tool === 'compose') {
                    // A toolchain may select a different Docker endpoint. Its
                    // engine prerequisite belongs to the final produced environment.
                    if (!(admittedLaunch && prepared.kind === 'notRequired' && !worker && !isProjectCheckoutReadAsMember(runtime))
                        && plan.toolchain.kind === 'host'
                        && !plan.manifest?.environmentVariables?.some(requirement => requirement.kind !== 'config')) {
                        await phase('native_prerequisite', () => assertNativeComposeAvailable({ io: runtime.environmentIo, command: resolved.command,
                            prefix: resolved.args.slice(0, resolved.args.length - resolved.reviewInvocation.args.length), cwd: resolved.cwd,
                            env: composeProjectLaunchEnvironment({ originalEnvironment: plan.preparedLaunchInput.environment,
                                requirements: plan.manifest?.environmentVariables ?? [], invocationEnvironment: resolved.environmentOverlay,
                                platform: runtime.platform }).environment, signal }));
                        assertNotCancelled();
                    }
                    builtinNative = createNativeComposeLifecycle({ args: resolved.reviewInvocation.args, io: runtime.environmentIo });
                    processMode = { kind: 'native', builtinLifecycle: builtinNative.lifecycle };
                } else if (source.tool === 'flox') {
                    // The activation, including its native selected-service wait,
                    // is the owned process lifetime, not a detached native resource.
                    processMode = { kind: 'managedSpawn', endpointNone: true,
                        endpointDetection: { kind: 'detectAfterLaunch', minimumConfidence: 'high' } };
                }
            }
            else if (source.kind === 'pluginNative' && resolved.kind === 'pluginResolved' && production && nativeLifecycleLease) {
                command = { kind: 'pluginNative', source, resolution: resolved.command, lease: production };
                const instance = resolved.command.nativeInstance;
                if (instance) {
                const lifecycleInput = { root: association.workspace.rootPath,
                    environment: projectBaseEnvironment({ hostEnvironment: runtime.hostEnvironment }, plan) };
                const captured = nativeLifecycleLease.captureNativeServiceLifecycle(instance, lifecycleInput);
                if (captured.kind !== 'ready') throw new ServiceStartRefusal(captured.code);
                releaseNativeLifecycle = captured.release;
                const admittedLease = nativeLifecycleLease;
                const plugins = runtime.plugins;
                const resolveCurrentLifecycle = async () => {
                    if (admittedLease.isCurrent()) return { lifecycle: captured.lifecycle, release: async () => {} };
                    if (!plugins) throw new ServiceStartRefusal('native_adapter_retired');
                    const current = await plugins.resolveProjectNativeAdapter(instance.adapter, 'nativeServiceLifecycle');
                    if (current.kind !== 'ready') throw new ServiceStartRefusal(current.code);
                    const recovery = current.lease.captureNativeServiceLifecycle(instance, lifecycleInput);
                    if (recovery.kind !== 'ready') throw new ServiceStartRefusal(recovery.code);
                    return recovery;
                };
                function logs(candidate: ManagedServiceNativeInstanceV1, options: ManagedServiceNativeLogReadV1): Promise<ManagedServiceNativeLogResultV1>;
                function logs(candidate: ManagedServiceNativeInstanceV1, options: ManagedServiceNativeLogWatchV1): Promise<Disposable>;
                async function logs(candidate: ManagedServiceNativeInstanceV1,
                    options: ManagedServiceNativeLogReadV1 | ManagedServiceNativeLogWatchV1): Promise<ManagedServiceNativeLogResultV1 | Disposable> {
                    const current = await resolveCurrentLifecycle();
                    if (options.kind === 'read' || !current.lifecycle.logs) {
                        try {
                            if (options.kind === 'read') return await current.lifecycle.logs?.(candidate, options)
                                ?? { kind: 'unavailable', reason: 'unsupported' };
                            options.emit({ kind: 'unavailable', reason: 'unsupported' });
                            return { dispose() {} };
                        } finally { await current.release(); }
                    }
                    try {
                        const subscription = await current.lifecycle.logs(candidate, options);
                        return { async dispose() {
                            try { await subscription.dispose(); }
                            finally { await current.release(); }
                        } };
                    } catch (error) { await current.release(); throw error; }
                }
                processMode = { kind: 'native', instance, lifecycle: {
                    logs,
                    async inspect(candidate, options) {
                        const current = await resolveCurrentLifecycle();
                        try { return await current.lifecycle.inspect(candidate, options); }
                        finally { await current.release(); }
                    },
                    async stop(candidate, options) {
                        if (admittedLease.isCurrent()) return captured.lifecycle.stop(candidate, options);
                        let current: Awaited<ReturnType<typeof resolveCurrentLifecycle>>;
                        try { current = await resolveCurrentLifecycle(); }
                        catch (error) {
                            // The retired capture retains only exact-resource Stop, never inspection.
                            recordFailureCause(error, 'service.lifecycle.current');
                            return captured.lifecycle.stop(candidate, options);
                        }
                        // Recovery observes the incumbent resource before replacement/control retry.
                        try {
                            const observation = await current.lifecycle.inspect(candidate, options);
                            if (observation.phase === 'stopped') return { status: 'stopped' };
                            if (observation.phase !== 'running') return { status: 'termination_incomplete' };
                            return await current.lifecycle.stop(candidate, options);
                        } catch (error) {
                            logger.warnLocalFile('[local-service] Stop recovery failed', projectActionFailureCauseV1(error, 'project_service.stop.recover', { allowUnknownErrorCode: false }));
                            return { status: 'termination_incomplete' };
                        }
                        finally { await current.release(); }
                    },
                } };
                }
            } else throw new ServiceStartRefusal('native_adapter_result_invalid');
        }
        if (worker?.serviceEffectDigest && digest({ command, toolchain: plan.toolchain, configEnvironment: preparation.configEnvironment ?? {},
            platform: preparation.platform }) !== worker.serviceEffectDigest) throw new ServiceStartRefusal('project_service_effect_changed');
        let executedFiles: LiteralCommandFileFactV1[] = [];
        // A worker literal Start's reviewed effect is SOURCE's (its executed files arrive as executionInputs).
        if (command.kind === 'literal' && !worker?.serviceEffectDigest) {
            const literal = command;
            const executed = await phase('native_definition', () => readLiteralCommandExecutedFiles(association.workspace.rootPath, literal.cwd, literal.source.command));
            assertNotCancelled();
            if (executed.kind === 'refused') throw new ServiceStartRefusal(executed.code);
            executedFiles = executed.files;
        }
        const files: Array<{ file: string; digest: string }> = [];
        if (command.kind !== 'literal') {
            const nativeFiles = new Set([command.source.file, ...command.resolution.reviewInputs.map(fact => fact.file)]);
            if (command.kind === 'native') {
                const executableWithinRoot = relative(association.workspace.rootPath, command.resolution.command);
                if (executableWithinRoot !== '..' && !executableWithinRoot.startsWith('../') && !executableWithinRoot.startsWith('..\\') && !isAbsolute(executableWithinRoot)) {
                    nativeFiles.add(executableWithinRoot.replaceAll('\\', '/'));
                }
            }
            for (const file of nativeFiles) {
                const read = await phase('native_definition', () => readProjectDefinitionFileBytes(association.workspace.rootPath, file));
                assertNotCancelled();
                if (read.kind !== 'read') throw new ServiceStartRefusal(read.kind === 'refused' ? read.code : 'native_configuration_missing');
                if (command.resolution.reviewInputs.some(fact => fact.file === file && fact.content !== read.bytes.toString('utf8'))) throw new ServiceStartRefusal('project_service_effect_changed');
                files.push({ file, digest: createHash('sha256').update(read.bytes).digest('hex') });
            }
        }
        const portablePath = (value: string) => {
            const local = relative(association.workspace.rootPath, value);
            return isAbsolute(value) && local !== '..' && !local.startsWith('../') && !local.startsWith('..\\') && !isAbsolute(local) ? local.replaceAll('\\', '/') || '.' : value;
        };
        const resolvedCommand = command.kind === 'literal' ? { source: command.source, cwd: portablePath(command.cwd), ...(executedFiles.length ? { files: executedFiles } : {}) }
            : command.kind === 'pluginNative' ? { source: command.source, executable: command.resolution.executable,
                args: command.resolution.args.map(portablePath), cwd: portablePath(command.resolution.cwd),
                adapterVersion: command.lease.pluginVersion, nativeInstance: command.resolution.nativeInstance,
                nativeCommandToolchain: command.resolution.toolchainApplied }
            : { source: command.source, executable: portablePath(command.resolution.command),
                args: command.resolution.args.map(portablePath), cwd: portablePath(command.resolution.cwd),
                toolchain: command.resolution.toolchain, environmentOverlay: command.resolution.environmentOverlay,
                ...(command.resolution.executedFiles ? { executedFiles: command.resolution.executedFiles } : {}),
                nativeCommandToolchain: command.resolution.nativeCommandToolchain };
        const reviewedEffect = projectNativeJsonValueForTransport({ v: 1, purpose: 'service', declaration: request.declaration,
            ...(testInbox ? { testInbox } : {}),
            service, command: resolvedCommand, files: files.sort((a, b) => a.file.localeCompare(b.file)), setupEffectDigest: plan.reviewedEffectDigest,
            placement: placement.placement, choice, configEnvironment: plan.configEnvironment, platform: preparation.platform,
            ...(worker && !worker.serviceEffectDigest ? { sourceReview: worker.reviewedEffect } : {}) });
        const declaration = { ...request.declaration, workspaceRefId: association.workspace.id };
        assertNotCancelled();
        return { kind: 'target', runtime, preparation, plan, declaration, approvalTarget,
            ...(worker ? { source: worker } : {}),
            serviceId: createProjectServiceDeclarationTargetIdV1(association.workspace, declaration.selection),
            execution: service?.execution ?? 'primary',
            setupNotRequired: prepared.kind === 'notRequired', ...(prepared.kind === 'pendingApproval' ? { setupReview: {
                code: prepared.code, reviewedEffect: projectNativeJsonValueForTransport(plan.reviewedEffect), reviewedEffectDigest: plan.reviewedEffectDigest } } : {}),
            command, processMode, ...(nativeLifecycleLease ? { nativeLifecycleLease } : {}), ...(builtinNative ? { builtinNative } : {}), ...(releaseNativeLifecycle ? { releaseNativeLifecycle } : {}),
            reviewedEffect: worker?.serviceEffectDigest ? worker.reviewedEffect : reviewedEffect,
            reviewedEffectDigest: worker?.serviceEffectDigest ? worker.reviewedEffectDigest : digest(reviewedEffect) };
        };
        if (association.workspace.machineId !== runtime.machineId || !isProjectCheckoutReadAsMember(runtime)) return await reviewAccepted();
        return await withProjectMemberWorkspaceSource({ runtime, ingress, context: { ...context, signal },
            workspace: workspaceAddressFromRefV1(association.workspace), accepted: association.workspace,
            ...(memberOperation ? { native: memberOperation } : {}), read: reviewAccepted });
    }

    async function reviewTarget(nativeInvocations: Set<ProjectNativeEffectCaptureForHost>, reviewInputs: AdmittedReview, executeCanonicalAction?: CanonicalPoolRead,
        nativeCustody?: Pick<ReturnType<typeof createProjectNativeInvocationCustody>, 'retain'>, copiedSource?: SourceReview): Promise<Review> {
        const result = await review(nativeInvocations, reviewInputs, true, executeCanonicalAction, nativeCustody, false, copiedSource, true);
        if (result.kind !== 'target') throw new ServiceStartRefusal('project_service_effect_changed');
        return result;
    }

    async function resolveStartTarget(request: DaemonLocalServiceLauncherStartRequestV1, ingress?: RpcHandlerContext, context?: ActionContext,
        executeCanonicalAction?: CanonicalPoolRead): Promise<LocalServiceLauncherStartResolution<SelectedDeclaration>> {
        const nativeInvocations = new Set<ProjectNativeEffectCaptureForHost>();
        let uncertain = false;
        try {
            const reviewInputs = await admitRequest(request, ingress, context);
            const { runtime } = reviewInputs;
            const current = await review(nativeInvocations, reviewInputs, false, executeCanonicalAction);
            const expectedEffectDigest = context?.nativeServiceStartApproval?.reviewedEffectDigest ?? request.expectedEffectDigest;
            const changed = expectedEffectDigest !== undefined && expectedEffectDigest !== current.reviewedEffectDigest;
            if (changed) return {
                ok: false, reasonCode: 'project_service_effect_changed',
                reviewedEffect: current.reviewedEffect, reviewedEffectDigest: current.reviewedEffectDigest,
            };
            const destination = current.kind === 'target' ? current.plan.workspace : current.basis.target;
            return { ok: true, declaration: { targetId: request.targetId, reviewedEffectDigest: current.reviewedEffectDigest, runtime,
                ...(current.kind === 'target' && current.setupNotRequired && current.builtinNative && !current.source
                    && current.plan.toolchain.kind === 'host' && !isProjectCheckoutReadAsMember(current.runtime)
                    ? { localComposeReview: current } : {}),
                ...(current.kind === 'source' ? { source: current } : current.source ? { source: current.source } : {}),
                workspace: workspaceAddressFromRefV1(destination),
                declaration: current.kind === 'target' ? current.declaration : { ...request.declaration!, workspaceRefId: destination.id } } };
        } catch (error) {
            uncertain = isProjectNativeProcessUncertain(error) || error instanceof ProjectNativeToolchainUncertainError;
            if (uncertain) throw error;
            return refusal(error);
        } finally { if (!uncertain) await Promise.all([...nativeInvocations].map(production => production.release())); }
    }

    async function prepareStartApproval(request: DaemonLocalServiceLauncherStartRequestV1, ingress?: RpcHandlerContext,
        context?: ActionContext, executeCanonicalAction?: CanonicalPoolRead): Promise<LocalServiceStartApprovalReviewV1 | ActionExecuteFailure> {
        const nativeInvocations = new Set<ProjectNativeEffectCaptureForHost>();
        let uncertain = false;
        try {
            const reviewInputs = await admitRequest(request, ingress, context);
            const current = await review(nativeInvocations, reviewInputs, true, executeCanonicalAction, undefined, true);
            if (current.kind !== 'target') throw new ServiceStartRefusal('project_service_effect_review_required');
            if (request.expectedEffectDigest && request.expectedEffectDigest !== current.reviewedEffectDigest) {
                throw new ServiceStartRefusal('project_service_effect_changed', current);
            }
            const environment = current.plan.preparedLaunchInput.environment;
            const candidates = [...new Set(databaseDiscoveryEnvironmentNames(current.plan.manifest?.environmentVariables ?? []))];
            const knownMembers = candidates.filter(name => {
                const value = environment[name];
                if (value === undefined) return false;
                try {
                    parseDatabaseConnectionUrl(value);
                    return true;
                } catch (error) {
                    if (error instanceof DatabaseConnectionUrlError) return false;
                    throw error;
                }
            });
            const databaseMembers = knownMembers.length ? knownMembers : candidates.filter(name => environment[name] === undefined);
            return LocalServiceStartApprovalReviewV1Schema.parse({ request,
                target: current.approvalTarget,
                ...(databaseMembers.length ? { databaseMembers } : {}),
                reviewedEffect: current.reviewedEffect, reviewedEffectDigest: current.reviewedEffectDigest,
                setup: { required: !current.setupNotRequired, project: current.plan.project,
                    reviewedEffect: projectNativeJsonValueForTransport(current.plan.reviewedEffect),
                    reviewedEffectDigest: current.plan.reviewedEffectDigest } });
        } catch (error) {
            uncertain = isProjectNativeProcessUncertain(error) || error instanceof ProjectNativeToolchainUncertainError;
            if (uncertain) throw error;
            const { ok, reasonCode, failureCause, ...details } = refusal(error);
            return { ok, errorCode: reasonCode,
                error: reasonCode === PROJECT_SERVICE_PLACEMENT_UNAVAILABLE
                    ? PROJECT_SERVICE_PLACEMENT_UNAVAILABLE_MESSAGE : reasonCode, failureCause,
                ...(Object.keys(details).length ? { details } : {}) };
        } finally { if (!uncertain) await Promise.all([...nativeInvocations].map(production => production.release())); }
    }

    async function startManagedDeclaration(selected: SelectedDeclaration, request: DaemonLocalServiceLauncherStartRequestV1, ingress?: RpcHandlerContext, context?: ActionContext, executeCanonicalAction?: CanonicalPoolRead): Promise<LocalServiceLauncherStartExecutionOutcome> {
        const { workspace, declaration } = request;
        if (!ingress || !context || !workspace || !declaration) {
            return executeManagedDeclaration(selected, request, ingress, context, executeCanonicalAction);
        }
        const runtime = selected.runtime;
        if (ingress.signal.aborted || context.signal?.aborted) return { status: 'denied', reasonCode: 'cancelled' };
        let outcome: LocalServiceLauncherStartExecutionOutcome | undefined;
        let uncertainError: unknown;
        // The native receiver owns Start observation for UI, approved CLI and Move.
        // Finite setup keeps its own review/output custody beneath this Service operation.
        const execute: Parameters<typeof runtime.operationRuntime.observeExecution>[0]['execute'] = async operation => {
            // Once admitted, the operation owns preparation and launch. A lost
            // browser ACK ends observation, not the user's accepted Service.
            // Keep the operation's cancellation and an enclosing Move's cancellation.
            const parentSignal = context.operationCancellation
                || (request.runDatabase || request.environmentBindings) && workflowServiceInvocation(context)
                || ingress.callerInputAuthorization?.binding.actionId === 'projects.service.relocate'
                ? context.signal ?? ingress.signal : undefined;
            const acceptedSignal = parentSignal ? AbortSignal.any([operation.signal, parentSignal]) : operation.signal;
            const acceptedIngress: RpcHandlerContext = { ...ingress, signal: acceptedSignal };
            operation.operationOwnerUpdate.update({ state: 'running', domainRef: { kind: 'projectService', purpose: 'start',
                sourceWorkspace: { serverId: workspace.serverId, refId: workspace.workspaceId },
                workspace: selected.workspace, declaration: selected.declaration } });
            operation.operationProgress.update({ phase: 'preparing', label: 'Preparing service' });
            try {
                outcome = await executeManagedDeclaration(selected, request, acceptedIngress, { ...context, ...operation,
                    signal: acceptedSignal, verifyMachineAdmissionCurrent: acceptedIngress.verifyMachineAdmissionCurrent }, executeCanonicalAction);
                return outcome.status === 'succeeded' ? { ok: true, result: outcome }
                    : { ok: false, errorCode: outcome.reasonCode, error: outcome.reasonCode,
                        ...(outcome.failureCause ? { failureCause: outcome.failureCause } : {}),
                        ...(outcome.establishmentFailure || outcome.packageManagerVersion || outcome.requirementNames ? { details: {
                            ...(outcome.establishmentFailure ? { establishmentFailure: outcome.establishmentFailure } : {}),
                            ...(outcome.packageManagerVersion ? { packageManagerVersion: outcome.packageManagerVersion } : {}),
                            ...(outcome.requirementNames ? { requirementNames: outcome.requirementNames } : {}),
                        } } : {}) };
            } catch (error) {
                if (isProjectNativeProcessUncertain(error) || error instanceof ProjectNativeToolchainUncertainError) {
                    uncertainError = error;
                    return { ok: false, errorCode: 'outcome_uncertain', error: 'outcome_uncertain' };
                }
                throw error;
            }
        };
        // The same request owner may already have admitted this installed
        // invocation before confirmation policy. Its acceptance and sibling
        // lifecycle ports come from that owner, not from serialized input.
        const observed = context.operationAcceptance?.actionId === 'localServices.launcher.start'
            ? await execute({ ...context, actionRequestId: context.actionRequestId ?? undefined, resumeActionRequest: context.resumeActionRequest === true ? true : undefined, signal: context.signal ?? ingress.signal,
                operationProgress: context.operationProgress!, operationOwnerUpdate: context.operationOwnerUpdate! })
            : await runtime.operationRuntime.observeExecution({ actionId: 'localServices.launcher.start', input: request,
                rpcContext: ingress, ...(context.actionRequestId ? { actionRequestId: context.actionRequestId } : {}), execute });
        if (uncertainError) throw uncertainError;
        if (outcome) return outcome;
        if (!observed.ok) {
            const details = LocalServiceStartFailureDetailsV1Schema.safeParse(observed.details);
            return { status: 'failed', reasonCode: observed.errorCode,
                ...(observed.failureCause ? { failureCause: observed.failureCause } : {}),
                ...(details.success ? details.data : {}) };
        }
        const result = observed.result && typeof observed.result === 'object' ? observed.result : {};
        const target = LocalServiceManagedServiceActionTargetV1Schema.safeParse('currentTarget' in result ? result.currentTarget : undefined);
        const terminal = SessionTerminalViewTargetV1Schema.safeParse('terminalView' in result ? result.terminalView : undefined);
        const runDatabaseResult = readRunDatabaseStartOutput(result);
        return { status: 'succeeded', ...runDatabaseResult, ...(target.success ? { currentTarget: target.data } : {}),
            ...(terminal.success ? { terminalView: terminal.data } : {}) };
    }

    async function executeManagedDeclaration(selected: SelectedDeclaration, request: DaemonLocalServiceLauncherStartRequestV1, ingress?: RpcHandlerContext, context?: ActionContext, executeCanonicalAction?: CanonicalPoolRead): Promise<LocalServiceLauncherStartExecutionOutcome> {
        let lease: PluginRuntimeLease | undefined;
        let nativeCompose = false;
        const nativeInvocations = new Set<ProjectNativeEffectCaptureForHost>();
        let uncertain = false;
        try {
            if (selected.targetId !== request.targetId || request.expectedEffectDigest !== undefined
                && selected.reviewedEffectDigest !== request.expectedEffectDigest) throw new ServiceStartRefusal('project_service_effect_changed');
            if (!ingress?.machineAdmission || !ingress.verifyMachineAdmissionCurrent) throw new ServiceStartRefusal('machine_admission_required');
            if (!context) throw new ServiceStartRefusal('project_service_action_context_unavailable');
            if (!request.workspace || !request.declaration) throw new ServiceStartRefusal('launcher_start_declaration_unavailable');
            let reviewInputs: AdmittedReview = { runtime: selected.runtime, dotenvPreparations: new Map(), runtimeEnvironments: new Map(),
                originalEnvironment: Object.freeze({ ...(selected.runtime.hostEnvironment ?? process.env) }),
                request: { ...request, workspace: request.workspace, declaration: request.declaration },
                ingress: { ...ingress, machineAdmission: ingress.machineAdmission, verifyMachineAdmissionCurrent: ingress.verifyMachineAdmissionCurrent }, context };
            // Local Compose without finite setup can consume selection until the
            // final launch review. That review still compares current source and
            // placement before producing the Exec tuple under operation custody.
            const initial = selected.localComposeReview
                ? { ...selected.localComposeReview, preparation: { ...selected.localComposeReview.preparation, signal: context.signal ?? ingress.signal } }
                : await review(nativeInvocations, reviewInputs, false, executeCanonicalAction, undefined, false, selected.source, true);
            const initialSource = initial.kind === 'source' ? initial : initial.source;
            // Without durable approval, a native TARGET review has already made
            // its causal copy to inspect native facts. Retain that SOURCE basis
            // for later checks, without copying a second time at this boundary.
            const needsCopy = initial.kind === 'source' || Boolean(initial.source && context?.nativeServiceStartApproval);
            const unchanged = (fresh: Pick<Review, 'reviewedEffect' | 'reviewedEffectDigest'>) => {
                if (fresh.reviewedEffectDigest !== selected.reviewedEffectDigest) throw new ServiceStartRefusal('project_service_effect_changed', fresh);
            };
            unchanged(initial);
            const prepareCopy = async (signal: AbortSignal) => {
                const source = initialSource;
                if (!source) return;
                const eligibility = await source.runtime.workerAdmission.observeServiceEligibility(source.manifest.workspace?.memoryDemand, { includeLoad: false });
                if (!eligibility.eligible) throw new ServiceStartRefusal(eligibility.reason ?? 'project_service_admission_unavailable');
                context.operationProgress?.update({ phase: 'copying', label: 'Copying current files' });
                await source.runtime.prepareDequeue!({ workspace: source.basis.source, choice: source.choice, basis: source.basis, signal });
            };
            if (needsCopy) await prepareCopy(initial.kind === 'source' ? initial.signal : initial.preparation.signal!);
            context.operationProgress?.update({ phase: 'preparing', label: 'Preparing service' });
            let current = initial.kind === 'source' || needsCopy ? await reviewTarget(nativeInvocations, reviewInputs, executeCanonicalAction, undefined, initialSource) : initial;
            unchanged(current);
            const { testInbox } = request;
            if (testInbox) {
                const environmentName = (name: string) => (current.runtime.platform ?? process.platform) === 'win32' ? name.toUpperCase() : name;
                if (current.plan.manifest?.environmentVariables?.some(requirement =>
                    isProjectSecretRequirement(requirement) && environmentName(requirement.name) === environmentName(testInbox.variable))) {
                    throw new ServiceStartRefusal('project_environment_binding_unavailable');
                }
                if (current.processMode.kind !== 'managedSpawn') throw new ServiceStartRefusal('test_inbox_service_unavailable');
                lease = await input.acquirePluginRuntime();
                const inbox = await prepareProjectTestInboxEnvironment(
                    lease.registry.projectManagedServices,
                    workspaceAddressFromRefV1(current.plan.workspace),
                    testInbox,
                    { serverId: current.plan.workspace.serverId, accountId: ingress.machineAdmission!.actorAccountId },
                    current.preparation.signal!,
                );
                if (!inbox.ok) throw new ServiceStartRefusal(inbox.errorCode);
                reviewInputs = { ...reviewInputs, invocationEnvironment: inbox.environment };
                current = await reviewTarget(nativeInvocations, reviewInputs, executeCanonicalAction, undefined, initialSource);
                unchanged(current);
            }
            let setupInput: ProjectSetupExecutionInput | undefined;
            let finishSetup!: (outcome: ProjectSetupExecutionOutcome) => void;
            const settled = new Promise<ProjectSetupExecutionOutcome>(resolve => { finishSetup = resolve; });
            const setup = await current.runtime.operationRuntime.observeExecution({ actionId: 'projects.prepare',
                input: { workspace: request.workspace, phase: 'setup' }, rpcContext: ingress,
                ...(context.actionRequestId ? { actionRequestId: context.actionRequestId } : {}),
                execute: async (operation: ProjectSetupOperationContext) => {
                    const operationSignal = AbortSignal.any([current.preparation.signal!, operation.signal]);
                    const buildSetupInput = (): ProjectSetupExecutionInput => ({ preparation: { ...current.preparation, signal: operationSignal }, requesterAccountId: current.runtime.accountId,
                        operation, terminalSessions: current.runtime.terminalSessions, environmentIo: current.runtime.environmentIo,
                        terminalCustody: projectTerminalCustody(current.plan.workspace, { serverId: selected.runtime.serverId,
                            requesterAccountId: current.runtime.accountId, machineId: current.runtime.machineId,
                            installationId: ingress.machineAdmission!.installationId }),
                        ...(current.runtime.platform ? { platform: current.runtime.platform } : {}),
                        ...(current.runtime.hostEnvironment ? { hostEnvironment: current.runtime.hostEnvironment } : {}),
                    });
                    // The setup owner has proved there is no finite prerequisite. Keep
                    // the real operation context for final native admission without a
                    // reservation, queue, or finite-policy dependency for this service.
                    if (current.setupNotRequired) {
                        setupInput = buildSetupInput();
                        const result = { ok: true as const, result: { kind: 'notRequired', reviewedEffectDigest: current.plan.reviewedEffectDigest } };
                        finishSetup({ kind: 'no_launch', result });
                        return result;
                    }
                    if (!operation.operationAcceptance) {
                        const result = { ok: false as const, errorCode: 'project_setup_operation_unavailable', error: 'project_setup_operation_unavailable' };
                        finishSetup({ kind: 'no_launch', result });
                        return result;
                    }
                    const admitted = await current.runtime.workerAdmission.execute({ operationId: operation.operationAcceptance.operationId,
                        workspaceRefId: current.plan.workspace.id, requesterAccountId: current.runtime.accountId,
                        memoryDemand: current.plan.manifest?.workspace?.memoryDemand, signal: operationSignal,
                        ...(initialSource ? { relatedWorkspaces: initialSource.basis.relationships.flatMap(relationship => [
                            { workspaceRefId: relationship.alphaWorkspaceRefId, relationshipId: relationship.relationshipId },
                            { workspaceRefId: relationship.betaWorkspaceRefId, relationshipId: relationship.relationshipId },
                        ]) } : {}),
                        accept(handle) {
                            publishProjectFiniteAdmission({ workspace: current.plan.workspace, purpose: 'setup', requesterAccountId: current.runtime.accountId, operation });
                            operation.operationAcceptance!.accept(handle);
                        },
                        onQueue: (ahead, block) => operation.operationProgress.update(
                            block ?? { phase: 'queued', current: ahead, total: ahead + 1 },
                        ),
                        onUnknown: error => operation.operationOwnerUpdate.update({ observation: { kind: 'outcome_uncertain', code: codeOf(error) } }),
                        run: async reservation => {
                            let member: MemberOperation | undefined;
                            let memberSettled = true;
                            try {
                            try {
                                member = await prepareMemberOperation(current.runtime, ingress, operationSignal);
                                const setupInputs: AdmittedReview = member ? { ...reviewInputs, memberOperation: member } : reviewInputs;
                                current = await reviewTarget(nativeInvocations, setupInputs, executeCanonicalAction, undefined, initialSource);
                                unchanged(current);
                                while (current.setupReview) {
                                    if (!operation.operationReview) throw new ServiceStartRefusal(current.setupReview.code, current.setupReview);
                                    reservation.phase('setup');
                                    await operation.operationReview.waitForResume({ kind: 'pendingApproval', ...current.setupReview });
                                    // Resume the SAME accepted setup, under the original exact Sync basis and current source effect.
                                    const fresh = await review(nativeInvocations, setupInputs, false, executeCanonicalAction);
                                    unchanged(fresh);
                                    if (needsCopy) await prepareCopy(operationSignal);
                                    current = await reviewTarget(nativeInvocations, setupInputs, executeCanonicalAction, undefined, initialSource);
                                    unchanged(current);
                                }
                            } catch (error) {
                                preserveUnconfirmedNativeProcess(error);
                                const outcome = { kind: 'no_launch' as const, result: { ok: false as const, errorCode: codeOf(error), error: codeOf(error) } };
                                finishSetup(outcome);
                                return outcome;
                            }
                            reservation.phase('setup');
                            const admittedSetup = setupInput = buildSetupInput();
                            let outcome: ProjectSetupExecutionOutcome;
                            let entered = false;
                            try {
                                outcome = member ? await withMemberExecution(current, reviewInputs, operationSignal, member, custody => {
                                    entered = true;
                                    return executeProjectSetup({ ...admittedSetup, ...custody });
                                }) : await executeProjectSetup(admittedSetup);
                            } catch (error) {
                                // The member source refuses before any checkout read or setup effect.
                                if (entered) { memberSettled = false; throw error; }
                                outcome = { kind: 'no_launch', result: { ok: false, errorCode: codeOf(error), error: codeOf(error) } };
                            }
                            memberSettled = outcome.kind !== 'outcome_uncertain';
                            if (outcome.setupSettlement) current.runtime.publishSetupSettlement?.(outcome.setupSettlement);
                            finishSetup(outcome);
                            return outcome;
                            } finally { if (memberSettled) await member?.dispose(); }
                        },
                    });
                    if (!setupInput) finishSetup({ kind: 'no_launch', result: admitted.ok
                        ? { ok: false, errorCode: 'project_setup_not_accepted', error: 'project_setup_not_accepted' } : admitted });
                    return admitted;
                } });
            const outcome = setup.ok ? await settled : undefined;
            if (outcome?.kind === 'outcome_uncertain') { uncertain = true; throw new ServiceStartRefusal('outcome_uncertain'); }
            const result = outcome?.result ?? setup;
            if (!result.ok) {
                const finite = readFiniteCommandFailureDetailsV1(result.errorCode, result.details);
                const ended = typeof finite?.exitCode === 'number' ? { exitCode: finite.exitCode }
                    : finite?.signalName ? { signal: finite.signalName } : undefined;
                throw new ServiceStartRefusal(result.errorCode, undefined, ended ? {
                    ...result, details: { establishmentFailure: { cause: 'process_exited', ...ended } },
                } : undefined);
            }
            if (!setupInput || !outcome) throw new ServiceStartRefusal('project_setup_operation_unavailable');
            const runInvocation = (request.runDatabase || request.environmentBindings) ? workflowServiceInvocation(context) : undefined;
            const autostartFailure = runInvocation ? undefined : await startProjectSetupAutostartServices({ outcome,
                context, callerInputAuthorization: ingress.callerInputAuthorization,
                parent: { actionId: 'localServices.launcher.start', input: projectNativeJsonValueForTransport(request) as Record<string, JsonValue> },
                ...(request.declaration.selection.kind === 'manifest' ? { excludeServiceName: request.declaration.selection.name } : {}) });
            if (autostartFailure) throw new ServiceStartRefusal(autostartFailure.errorCode, undefined, autostartFailure);
            if (!selected.localComposeReview) {
                current = await reviewTarget(nativeInvocations, reviewInputs, executeCanonicalAction, undefined, initialSource);
                unchanged(current);
            }
            if (current.setupReview) throw new ServiceStartRefusal(current.setupReview.code, current.setupReview);
            lease ??= await input.acquirePluginRuntime();
            const registry = lease.registry;
            // Project custody belongs to the stable daemon owner, not the registry projection
            // which supplied its port. Exact selected environment leases retain their own lifetime;
            // admitted requester work keeps that custody until its natural boundary.
            const isCurrent = () => (!current.plan.toolchainAdapterLease || current.plan.toolchainAdapterLease.isCurrent())
                && (!current.nativeLifecycleLease || current.nativeLifecycleLease.isCurrent());
            if (!isCurrent()) throw new ServiceStartRefusal('native_adapter_retired');
            const builtinNative = current.builtinNative;
            nativeCompose = builtinNative !== undefined;
            const releaseNativeLifecycle = current.releaseNativeLifecycle;
            const selectedService = current.declaration.selection.kind === 'manifest'
                ? current.plan.manifest?.services?.[current.declaration.selection.name] : undefined;
            const interactive = current.command.kind === 'literal' && selectedService?.runtime?.terminal === true;
            const spawnManagedService = current.runtime.terminalSessions.spawnManagedService;
            if (interactive && !spawnManagedService) throw new ServiceStartRefusal('terminal_unavailable');
            context.operationProgress?.update({ phase: 'starting', label: 'Starting service' });
            const findingContexts: ReplaceFindingContext[] = [];
            const prepareServiceEnvironment = async (signal: AbortSignal, restoring = false) => {
                const selection = current.declaration.selection;
                const runtimeInputs = await prepareProjectWorktreeRuntime({ workspace: current.plan.workspace,
                    manifest: current.plan.manifest, signal,
                    ...(selection.kind === 'manifest' ? { serviceName: selection.name } : {}) });
                if (runtimeInputs.kind !== 'ready') throw Object.assign(new Error(runtimeInputs.code), {
                    code: runtimeInputs.code, runtimeFailure: runtimeInputs });
                const listenerRootPath = current.plan.workspace.rootPath;
                const preparedEnvironment = await prepareProjectLaunchEnvironment({ workspace: { rootPath: listenerRootPath },
                    requirements: current.plan.invocationEnvironmentRequirements ?? current.plan.manifest?.environmentVariables ?? [],
                    originalEnvironment: current.plan.preparedLaunchInput.originalEnvironment,
                    projectEnvironment: current.plan.configEnvironment, runtimeEnvironment: runtimeInputs.runtimeEnvironment,
                    invocationEnvironment: reviewInputs.invocationEnvironment, suppliedConfigNames: current.preparation.suppliedConfigNames,
                    dotenvPreparation: current.plan.dotenvPreparation, platform: current.runtime.platform,
                    ...(registry.prepareServiceLaunchEnvironments ? { service: {
                        project: current.plan.project, serviceId: current.serviceId,
                        serviceName: selection.kind === 'manifest' ? selection.name : selection.source.target,
                        requester: { accountId: ingress.machineAdmission!.actorAccountId,
                            installationId: ingress.machineAdmission!.installationId },
                        executionPlacement: { mode: current.processMode.kind === 'native' ? 'native' as const : 'spawn' as const,
                            machineId: current.plan.workspace.machineId,
                            // The admitted Docker engine can run outside the daemon's network namespace.
                            ...(builtinNative ? { hostLoopback: 'unverified' as const } : {}) },
                        assignedPorts: runtimeInputs.assignment.listenerPorts,
                        requestListenerPorts: listenerKeys => getHostWorktreePortsOwner().assign({
                            rootPath: listenerRootPath, listenerKeys, signal }),
                        prepareServiceLaunchEnvironments: environmentInput => registry.prepareServiceLaunchEnvironments!({
                            ...environmentInput, workspace: current.plan.workspace, ...(restoring ? { restoreDatabaseMembersOnly: true as const } : {}) },
                            { ...context, machineAdmission: reviewInputs.ingress.machineAdmission,
                                verifyMachineAdmissionCurrent: reviewInputs.ingress.verifyMachineAdmissionCurrent,
                                callerInputAuthorization: reviewInputs.ingress.callerInputAuthorization,
                                signal }, replace => findingContexts.push(replace)),
                    } } : {}),
                });
                if (preparedEnvironment.kind === 'refused') {
                    const missingNames = readMissingProjectConfigNames(preparedEnvironment);
                    throw new ServiceStartRefusal(preparedEnvironment.code, undefined, undefined, undefined,
                        missingNames.length ? missingNames : undefined);
                }
                return preparedEnvironment.launchInput;
            };
            const authorizeLaunch = async ({ signal }: Readonly<{ signal: AbortSignal }>) => {
                    const launchInvocations = new Set<ProjectNativeEffectCaptureForHost>();
                    const nativeCustody = createProjectNativeInvocationCustody({ signal }, launchInvocations);
                    let launchUncertain = false;
                    let retained = false;
                    let preparedLaunchInput: PreparedProjectLaunchInput | undefined;
                    let member: MemberOperation | undefined;
                    try {
                    member = await prepareMemberOperation(current.runtime, ingress, signal);
                    current = await reviewTarget(launchInvocations, member ? { ...reviewInputs, memberOperation: member } : reviewInputs,
                        executeCanonicalAction, nativeCustody, initialSource);
                    unchanged(current);
                    if (current.setupReview) throw new ServiceStartRefusal(current.setupReview.code, current.setupReview);
                    if (!isCurrent()) throw new ServiceStartRefusal('native_adapter_retired');
                    const launchMember = member;
                    const authorizeAdmittedLaunch = async (custody: Partial<Pick<ProjectSetupExecutionInput, 'agentIsolation' | 'requesterIdentity' | 'nativeExecutionIdentity'>> = {}) => {
                    const admittedInput = await prepareServiceEnvironment(signal);
                    preparedLaunchInput = admittedInput;
                    return { admittedInput, launch: await authorizePreparedProjectCommand({ ...setupInput!, preparation: current.preparation, ...custody },
                        { ...current.plan, preparedLaunchInput: admittedInput }, current.command, signal) };
                    };
                    const { launch, admittedInput } = launchMember ? await withMemberExecution(current, reviewInputs, signal, launchMember, authorizeAdmittedLaunch)
                        : await authorizeAdmittedLaunch();
                    try {
                        if (!isCurrent() || signal.aborted) throw new ServiceStartRefusal('cancelled');
                        builtinNative?.bindLaunch(launch);
                        await builtinNative?.assertAvailable(signal);
                        // The Project supervisor retains this final capture until
                        // its existing cleanup proves the owned process tree settled.
                        retained = true;
                        return { ...launch,
                            launchEnvironmentDiagnostics: [
                                ...admittedInput.serviceDiagnostics,
                                ...(current.command.kind === 'native' && current.command.resolution.packageManagerVersion
                                    ? [{ code: 'package_manager_version_difference', severity: 'info' as const,
                                        details: { packageManagerVersion: current.command.resolution.packageManagerVersion } }]
                                    : []),
                            ],
                            ...(admittedInput.daemonBoundEnvironment ? { daemonBoundEnvironment: true as const } : {}),
                            ...(admittedInput.portSource ? { portSource: admittedInput.portSource } : {}),
                            ...(current.command.kind === 'native' && current.command.source.tool === 'flox'
                                ? { waitForGracefulRootExitBeforeTreeStop: true as const } : {}),
                            async release() {
                            try { await launch.release(); }
                            finally { try { await preparedLaunchInput?.releaseServiceEnvironment?.(); }
                                finally { try { await releaseNativeLifecycle?.(); }
                                finally { try { await nativeCustody.release({ waitForSettlement: false }); nativeCustody.dispose(); }
                                finally { await launchMember?.dispose(); } } } }
                        } };
                    } catch (error) {
                        if (!isProjectNativeProcessUncertain(error) && !(error instanceof ProjectNativeToolchainUncertainError)) await launch.release();
                        throw error;
                    }
                    } catch (error) {
                        launchUncertain = isProjectNativeProcessUncertain(error) || error instanceof ProjectNativeToolchainUncertainError;
                        if (launchUncertain) uncertain = true;
                        throw error;
                    } finally { if (!launchUncertain && !retained) {
                        try {
                            await preparedLaunchInput?.releaseServiceEnvironment?.();
                            await nativeCustody.release();
                            nativeCustody.dispose();
                        } finally { await member?.dispose(); }
                    } }
            };
            if (request.runDatabase) {
                if (!runInvocation || !builtinNative) throw new ServiceStartRefusal('test_database_service_unavailable');
                const signal = current.preparation.signal!;
                const variable = request.runDatabase.variable;
                const requirements = current.plan.manifest?.environmentVariables ?? [];
                if (!databaseDiscoveryEnvironmentNames(requirements).includes(variable)) {
                    throw new ServiceStartRefusal('test_database_connection_unavailable');
                }
                const source = await current.plan.dotenvPreparation?.readAvailable([variable]);
                const connection = composeProjectLaunchEnvironment({ requirements,
                    originalEnvironment: current.plan.preparedLaunchInput.originalEnvironment,
                    projectEnvironment: current.plan.configEnvironment,
                    privateEnvironment: source?.environment, platform: current.runtime.platform }).environment[variable];
                if (!connection) throw new ServiceStartRefusal('test_database_connection_unavailable');
                const launch = await authorizeLaunch({ signal });
                try {
                    const result = await provisionRunDatabase({ variable, correlation: runInvocation,
                        compose: { ...builtinNative.runDatabaseSelection(signal), runId: runInvocation.runId, connection },
                        ingress, context, signal, assertCurrent: () => {
                            if (!isCurrent()) throw new ServiceStartRefusal('native_adapter_retired');
                        },
                    });
                    return { status: 'succeeded', ...result };
                } finally { await launch.release(); }
            }
            const checkout = classifyMachineWorkspaceCheckout(current.plan.workspace);
            if (checkout.kind !== 'machine') throw new ServiceStartRefusal(checkout.kind);
            const handle = await registry.projectManagedServices.superviseProject({ kind: 'workspace', workspace: checkout.checkout, declaration: current.declaration,
                ...(current.command.kind === 'native' ? { nativeTool: current.command.source.tool } : {}),
                cwd: current.command.kind === 'literal' ? current.command.cwd : current.command.resolution.cwd,
                requester: { serverId: current.runtime.serverId, accountId: ingress.machineAdmission!.actorAccountId,
                    machineId: ingress.machineAdmission!.machineId, installationId: ingress.machineAdmission!.installationId },
                serviceId: current.serviceId, execution: current.execution,
                ...(runInvocation ? { runId: runInvocation.runId } : {}),
                ...(interactive ? { interactive: true as const } : {}),
                specIdentity: selected.reviewedEffectDigest, signal: current.preparation.signal, isCurrent,
                processSpec: { mode: current.processMode, ...(interactive && spawnManagedService ? { interactiveTerminal: {
                    sessions: { spawnManagedService }, terminalKey: current.serviceId, custody: {
                        // Terminal custody retains the admitted daemon profile even
                        // when the accepted workspace uses another qualifier.
                        serverId: selected.runtime.serverId, machineId: ingress.machineAdmission!.machineId,
                        requesterAccountId: ingress.machineAdmission!.actorAccountId, installationId: ingress.machineAdmission!.installationId,
                        workspaceRefId: current.plan.workspace.id, rootPath: current.plan.workspace.rootPath,
                        projectKey: projectWorkspaceRefV1(current.plan.workspace).projectKey,
                    },
                } } : {}) },
                restoreEnvironment: async signal => {
                    const prepared = await prepareServiceEnvironment(signal, true);
                    return async () => { await prepared.releaseServiceEnvironment?.(); };
                },
                authorizeLaunch,
                replaceFindingContext(start) {
                    let updated = false;
                    for (const replace of findingContexts) if (replace(start)) updated = true;
                    return updated;
                },
            });
            const currentTarget = { kind: 'managed_service' as const, managedServiceId: handle.instanceId,
                machineId: handle.workspace.machineId, workspaceId: handle.workspace.id, cwd: handle.cwd, declaration: handle.declaration };
            context.operationOwnerUpdate?.update({ domainRef: { kind: 'projectService', purpose: 'start',
                sourceWorkspace: { serverId: request.workspace!.serverId, refId: request.workspace!.workspaceId },
                workspace: workspaceAddressFromRefV1(handle.workspace), declaration: handle.declaration, currentTarget } });
            return { status: 'succeeded', currentTarget, ...(handle.terminalView ? { terminalView: handle.terminalView } : {}) };
        } catch (error) { uncertain ||= isProjectNativeProcessUncertain(error) || error instanceof ProjectNativeToolchainUncertainError;
            if (isProjectNativeProcessUncertain(error) || error instanceof ProjectNativeToolchainUncertainError) throw error;
            const denied = refusal(error, nativeCompose); return { status: 'denied', reasonCode: denied.reasonCode,
            ...(denied.failureCause ? { failureCause: denied.failureCause } : {}),
            ...(denied.establishmentFailure ? { establishmentFailure: denied.establishmentFailure } : {}),
            ...(denied.packageManagerVersion ? { packageManagerVersion: denied.packageManagerVersion } : {}),
            ...(denied.requirementNames ? { requirementNames: denied.requirementNames } : {}),
            ...(denied.prerequisite ? { prerequisite: denied.prerequisite } : {}),
            ...(denied.reviewedEffect !== undefined ? { reviewedEffect: denied.reviewedEffect } : {}),
            ...(denied.reviewedEffectDigest ? { reviewedEffectDigest: denied.reviewedEffectDigest } : {}) }; }
        finally { if (!uncertain) await Promise.all([...nativeInvocations].map(production => production.release())); await lease?.release(); }
    }
    const prepareRestartManagedService: PrepareRestartProjectManagedService = async (request, handle, execution) => {
        if (handle.kind !== 'workspace') return { status: 'denied', reasonCode: 'workspace_service_required' };
        const approvedStart = execution.actionContext.nativeServiceStartApproval;
        const expectedEffectDigest = request.expectedEffectDigest ?? approvedStart?.request.expectedEffectDigest;
        const start: DaemonLocalServiceLauncherStartRequestV1 = {
            ...buildProjectManagedServiceStartRequest(handle),
            ...(expectedEffectDigest ? { expectedEffectDigest } : {}),
            ...(request.choice ? { choice: request.choice } : {}),
        };
        // Fresh source/effect/placement review precedes disruption. Stop never authorizes replacement.
        const preparedReview = await prepareStartApproval(start, execution.ingress, execution.actionContext);
        if ('ok' in preparedReview) {
            const details = preparedReview.details && typeof preparedReview.details === 'object' ? preparedReview.details : undefined;
            return { status: 'denied', reasonCode: preparedReview.errorCode,
                ...(details && 'reviewedEffect' in details ? { reviewedEffect: projectNativeJsonValueForTransport(details.reviewedEffect) } : {}),
                ...(details && 'reviewedEffectDigest' in details && typeof details.reviewedEffectDigest === 'string'
                    ? { reviewedEffectDigest: details.reviewedEffectDigest } : {}) };
        }
        const review = approvedStart ?? { ...preparedReview,
            request: { ...start, expectedEffectDigest: preparedReview.reviewedEffectDigest } };
        return { children: [{ action: 'localServices.launcher.start', role: PROJECT_SERVICE_RESTART_START_ROLE,
            input: projectNativeJsonValueForTransport(review.request) }],
            approvalPreview: projectNativeJsonValueForTransport({ serviceStartReview: review }),
            prepareExecutionContext: async context => ({ ...context, nativeServiceStartApproval: review }) };
    };
    const restartManagedService: RestartProjectManagedService = async (_request, handle, execution) => {
        if (handle.kind !== 'workspace') return { status: 'denied', reasonCode: 'workspace_service_required' };
        const child = execution.actionContext.hostReviewedChild;
        const review = execution.actionContext.nativeServiceStartApproval;
        if (!child || !review) return { status: 'denied', reasonCode: 'managed_service_restart_admission_required' };
        const signals = [execution.ingress?.signal, execution.actionContext.signal].filter((signal): signal is AbortSignal => signal !== undefined);
        const stopped = await stopProjectManagedService(handle, signals.length ? AbortSignal.any(signals) : undefined);
        if (stopped.status !== 'succeeded') return stopped;
        const result = await child.invoke({ action: 'localServices.launcher.start', role: PROJECT_SERVICE_RESTART_START_ROLE,
            input: projectNativeJsonValueForTransport(review.request) });
        if (!result.ok) return { status: 'denied', reasonCode: result.errorCode };
        const parsed = DaemonLocalServiceLauncherStartResponseV1Schema.safeParse(result.result);
        if (!parsed.success) return { status: 'failed', reasonCode: 'managed_service_restart_result_unavailable' };
        if (parsed.data.status === 'succeeded') return { status: 'succeeded' };
        return { status: parsed.data.status, reasonCode: parsed.data.reasonCode ?? 'managed_service_restart_failed',
            ...(parsed.data.reviewedEffect !== undefined ? { reviewedEffect: parsed.data.reviewedEffect } : {}),
            ...(parsed.data.reviewedEffectDigest ? { reviewedEffectDigest: parsed.data.reviewedEffectDigest } : {}) };
    };
    async function stopRunDatabase(reference: DeploymentDataCreationReferenceV1, machineId: string,
        ingress: RpcHandlerContext | undefined, context: ActionContext) {
        const created = await readRunDatabaseCreation(reference, context);
        if (created.request.machineId !== machineId) throw new ServiceStartRefusal('target_mismatch');
        const admitted = await admitRequest(created.request, ingress, context);
        const runtime = admitted.runtime;
        const signal = context.signal ?? admitted.ingress.signal;
        const docker = await runtime.nativeIo?.resolveTool('docker', { cwd: admitted.request.workspace.rootPath, signal });
        if (!docker) throw new ServiceStartRefusal('native_tool_unavailable');
        const appFailure = await (async () => {
            const lease = await input.acquirePluginRuntime();
            try {
                await lease.registry.projectManagedServices.stopWorkflowRunServices({ runId: reference.runId, requester: {
                    serverId: runtime.serverId, accountId: admitted.ingress.machineAdmission.actorAccountId, machineId,
                } });
            } finally { await lease.release(); }
        })().then(() => false, () => true);
        const results = await Promise.allSettled([
            removeNativeComposeRunDatabase({ runId: reference.runId, io: runtime.environmentIo,
                command: docker.executablePath, prefix: docker.args ?? [], cwd: admitted.request.workspace.rootPath,
                env: composeProjectLaunchEnvironment({ requirements: [], originalEnvironment: admitted.originalEnvironment,
                    invocationEnvironment: docker.environmentOverlay, platform: runtime.platform }).environment }),
            removeRunDatabaseSecret(created.secret, admitted.ingress, context),
        ]);
        const appWarning = 'Could not stop the Run’s app and clear its recovery record.';
        for (const result of results) {
            if (result.status !== 'rejected') continue;
            const error: unknown = result.reason;
            if (!appFailure) throw error;
            if (isPluginError(error)) throw new PluginError({ ...error.data, message: `${error.message} ${appWarning}` });
            throw new PluginError({ code: 'test_database_cleanup_failed', message: `Could not remove the Run database. ${appWarning}` });
        }
        if (appFailure) throw new PluginError({ code: 'test_app_cleanup_failed', message: appWarning });
    }
    return { resolveStartTarget, startManagedDeclaration, prepareRestartManagedService, restartManagedService, prepareStartApproval, stopRunDatabase };
}
