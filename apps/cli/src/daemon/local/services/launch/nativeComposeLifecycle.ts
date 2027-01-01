import { readDockerPortBindings } from '@happier-dev/deployment-protocol/v1/machineServiceAdapters';
import { DeploymentCopiesPerComputerV1Schema, projectDeploymentRailpackComposeSelectionV1, resolveDeploymentCopiesPerComputerV1, type DeploymentCopiesPerComputerV1, type DeploymentServiceCopiesPerComputerV1, type DeploymentSourceIntentV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { DeploymentRailpackBuildV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import { createDeploymentServingReleaseVariablesRefusalV1, DeploymentFailureRecoveryV1Schema, projectDeploymentFailureRecoveryV1,
    type DeploymentNativeActivationFailureV1, type DeploymentNativeComposeFailureV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { classifyNativeComposeFailure, NATIVE_COMPOSE_REGISTRY_INSPECT_PHASE, readNativeComposeCommandFailure, readNativeComposeRegistryRateLimit, readNativeDockerSocketAccessFailure } from './nativeComposeFailure';
import { readNativeComposeLogsForHost, watchNativeComposeLogsForHost } from './nativeComposeLogs';
import { MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES } from '@/plugins/runtime/invocation/services/managedServiceNativeLogBudget';
export { readNativeComposeLogsForHost } from './nativeComposeLogs';
import { createActionExecuteFailureError, parseActionExecuteFailure, projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { logger } from '@/ui/logger';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { readSQLiteRuntimeAvailabilityV1 } from '@happier-dev/deployments';
import type { ManagedServiceNativeObservationV1 } from '@happier-dev/plugin-sdk/managed-services';
import { tmpdir } from 'node:os';
import { projectNativeComposeContainers, type NativeComposeContainer as Container } from './nativeComposeContainerInventory';
import type { NativeComposeConfigurationMatcher } from './nativeComposeConfiguration';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { authorizePluginExecLaunchForHost, type HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import { createProviderRedactionLease, type ProviderRedactionLease } from '@/providers/spawn/redaction';
import type { ProjectBuiltinNativeLifecycle, ProjectLoopbackAddress, ProjectNativeContainerObservation, ProjectNativeAccountingResult, ProjectNativeRuntimeFacts, ProjectNativeStageOutput } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import type { ProjectNativeToolchainIo } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import type { DeploymentImageV1, OwnServerDeploymentInputBasisV1, OwnServerDeploymentSourceV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import type { DeploymentExecEnvPortV1, ExecService } from '@happier-dev/plugin-sdk/exec';
import type { MachineNativeEffectContext, MachineNativeEffectKey } from './machineNativeEffectAdmission';
import { machineNativeEffectAdmission, MachineNativeEffectAdmissionError } from './machineNativeEffectAdmission';
import { inspectProjectNativeCommand, projectNativeServiceScope, resolveEnvironmentComposeProjectName } from '@/workspaces/projectSetup/projectNativeResolution';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { createProjectDotenvPreparation } from '@/workspaces/projectSetup/projectDotenv';
import { readNativeComposeSourceBytes } from './nativeComposeSource';
import { readProjectDefinitionFileBytes } from '@/workspaces/projectSetup/nativeDefinitionFiles';
import { PROJECT_COMPOSE_FILE_NAMES_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { assertStoredComposeToolSupport } from '@/workspaces/projectSetup/nativeComposeSource';
import { nativeComposeSourceVariables } from '@/workspaces/projectSetup/nativeComposeInterpolation';
import { projectNativeComposeReview, readNativeComposeRestartPolicy, type NativeComposeRuntimeReview } from '@/workspaces/projectSetup/nativeComposeReview';
import { abandonNativeComposeDeploymentImageReferences, createNativeComposeImageIdentity,
    resolveNativeComposeDeploymentImageReferences, normalizeNativeComposePlatform,
    type NativeComposeImageAcquisition, type NativeComposeRegistryAcquisition, type NativeComposeEffectAuthority } from './nativeComposeImageIdentity';
import { hasNativeComposeWritableVolume, inspectNativeComposeStorage, readDisposableNativeComposeVolumes, type NativeComposeStorageReview } from './nativeComposeStorage';
import { buildNativeComposeRestoreVolumeCreateArgs, readNativeComposeProjectVolumeNames, readNativeComposeReplacedVolumes,
    removeNativeComposeReplacedVolume, selectNativeComposePreviewVolumeNames, settleNativeComposeVolumeRemoval } from './nativeComposeVolumes';
import { removeUnusedNativeComposeNetworks } from './nativeComposeNetworks';
import type { AdoptedComposeActivationV1 } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { assertNativeComposeSharedDataPaths, createNativeComposeIncumbentBindReader, projectNativeComposeSharedData, seedNativeComposeSharedData,
    type NativeComposeSharedDataInput, type NativeComposeSharedDataPlan } from './nativeComposeSharedData';
import { isDeploymentSourceUnchangedManifestInput, readDeploymentSourceNativeOriginForHost } from '@/deployments/targets/ownServer/exactCommitRelease';
import { NATIVE_COMPOSE_BINDING_LOOKUP, readNativeComposeEngine, readNativeComposeProjectContainers, assertNativeComposeAvailable, retainNativeDockerContainerRemoval, type NativeComposeEngineFacts } from './nativeComposeEngine';
import { createNativeComposeGenerationProof, isNativeComposeOneOff, nativeComposeCompletedServices, resolveNativeComposeCandidateProjectName } from './nativeComposeGeneration';
import { createNativeCaddyAdminExchange, observeNativeCaddyContainer } from '@happier-dev/cli-common/machineSetup';
import { renewNativeCaddyLocalCopies } from '@/machines/reachability/nativeCaddyRoutes';
import { createNativeComposeCopyController, openNativeComposeCopyFacts, type NativeComposeCopyRule } from './nativeComposeAutomaticCopies';
import { observeDockerEngine, openDockerEngineEvents, type DockerEngineEventSource } from './dockerEngineObservation';
import { openNativeDockerStream } from './nativeDockerStream';
import { createManagedServiceAccountingRead } from '@/plugins/runtime/invocation/services/managedServiceAccountingRead';
import { invalidateProcessLaunchDiscovery } from '@/processes/launchNotification';
import { createNativeComposeImagePreparation, NativeComposeBakeFailure, type NativeComposePrepareImagesOptions, type NativeComposeBuildDescription,
    type NativeComposeBuildSelection, type NativeComposePreparedImages } from './nativeComposeImagePreparation';
import { createNativeRailpackComposeModel, type NativeRailpackOverrides } from './nativeComposeRailpack';
import type { NativeComposeImageArchive } from './nativeComposeImageIdentity';
import { admitNativeServiceCommandForHost, bindDockerServiceCommandForHost, nativeServiceCommandArgs, type HostServiceCommandLaunch } from './serviceCommand';
import { assertServiceOutputRedactionForHost, prepareServiceCommandOutputRedactionForHost } from './serviceOutputRedaction';
import type { AdmittedServiceExecContextV1, ServiceCommandV1 } from './serviceCommand';
import type { HostDeploymentRuntimeProjectionV1 } from '@/deployments/secrets/deploymentExecEnvPort';
import { createNativeRuntimeProjectionForHost, type NativeComposeTelemetryProjectionFact } from './candidateRuntimeProjection';
import { admitNativeResticCommand, readPinnedResticImage, type NativeResticCommandInput } from './nativeResticCommand';
import type { DeploymentRestoreCopyV1 } from '@happier-dev/deployments';
import { createNativeComposeActivatedProject } from './nativeComposeActivatedProject';
import { awaitNativeComposeCopies, readNativeComposeCopies, reconcileNativeComposeCopyPolicy,
    startNativeComposeProjectCopies } from './nativeComposeCopyContainers';
import { readNativeComposePorts } from './nativeComposePorts';
import { projectNativeComposeConfigurationDetails } from './nativeComposeConfigurationDetails';
import { createNativeComposeProgressOutput, type NativeComposeActivationProgress } from './nativeComposeProgress';
import { attachNativeComposeReferenceNetworks, prepareNativeComposeReferenceNetwork,
    readNativeComposeReferenceConsumers, readNativeComposeReferenceNetwork } from './nativeComposeReferenceNetwork';
import { projectNativeComposeAppEnrollments, type NativeComposeAppEnrollment } from './nativeComposeAppEnrollments';
import { isFirstPartyNativeMysqlImage } from './nativeMysqlImage';
export type { NativeResticCommandInput } from './nativeResticCommand';
import { activateNativeComposeStartFirst, assertNativeComposeStartFirstConfiguration, readNativeComposeEndpointCopiesRefusal, type NativeComposeRoutingGeneration, type NativeComposeStartFirstInput,
    type NativeComposeStartFirstResult, type NativeComposeStartFirstRoutes } from './nativeComposeStartFirst';
export { projectNativeComposeContainers } from './nativeComposeContainerInventory';
export { resolveNativeComposeCandidateProjectName } from './nativeComposeGeneration';
export type { NativeComposeRoutingGeneration, NativeComposeStartFirstRoutes, NativeComposeStartFirstInput,
    NativeComposeStartFirstResult, NativeComposeRouteSwitchResult } from './nativeComposeStartFirst';
export { executeAdmittedServiceCommand, admitServiceCommandStreamForHost } from './serviceCommand';
export type { AdmittedServiceExecContextV1, ServiceCommandV1, ServiceCommandResultV1, ServiceCommandRuntimeForHost } from './serviceCommand';
export { assertNativeComposeAvailable, NativeComposePrerequisiteError } from './nativeComposeEngine';
export type { NativeComposeImageArchive } from './nativeComposeImageIdentity';

export type NativeComposeProjectRender = Readonly<{
    environmentInstanceId: string;
    admissionProjectName: string;
    engineId: string;
    engine: NativeComposeEngineFacts;
    projectName: string;
    platform: string;
    services: readonly string[];
    health?: OwnServerDeploymentInputBasisV1['health'];
    healthServices: readonly string[];
    servicePlatforms: readonly Readonly<{ service: string; platform: string }>[];
    buildServices: readonly string[];
    /** Host-only admission coordinates, never serialized as review/receipt content. */
    keys: readonly MachineNativeEffectKey[];
    review: NativeComposeRuntimeReview;
    /** Resolved by this render's authorized launch; never forwarded as review values. */
    referenceAddresses?: NonNullable<HostAuthorizedPluginExecLaunch['deploymentReferenceAddresses']>;
    storage?: NativeComposeStorageReview;
    /** Invocation-only source plan; never serialized as review/receipt content. */
    sharedData?: NativeComposeSharedDataPlan;
    namedVolumes: NonNullable<OwnServerDeploymentSourceV1['namedVolumes']>;
    /** Bound volumes that are gone from this Docker engine; starting this project creates them empty. */
    missingNamedVolumes?: NonNullable<OwnServerDeploymentSourceV1['namedVolumes']>;
    /** Host-only declarations for the existing managed Machine enrollment path. */
    appEnrollments?: readonly NativeComposeAppEnrollment[];
    basis: Readonly<{
        manifestFingerprint: string;
        configInputDigests: readonly Readonly<{ path: string; digest: string }>[];
        toolVersion: string;
        physicalProjectName: string;
        nativeGeneration?: OwnServerDeploymentInputBasisV1['nativeGeneration'];
    }>;
}>;
export type NativeComposeActivatedServiceFacts = Readonly<{
    configuration: NativeComposeRuntimeReview['services'][number];
    containerImages: readonly Readonly<{ id: string; nativeImageId: string; imageConfigDigest: string;
        configurationMatches: NativeComposeConfigurationMatcher }>[];
}>;
export type NativeComposeActivatedProject = Readonly<{
    composeArgs: readonly string[];
    services: readonly string[];
    health: 'healthy' | 'unverified';
    /** After a restore: the services that connect to the restored data and did not come up cleanly. */
    notStarted?: readonly string[];
    durableData?: 'present' | 'absent';
    removalInventory(): AdoptedComposeActivationV1;
    routingGeneration(): NativeComposeRoutingGeneration;
    retire(input: Readonly<{ context: MachineNativeEffectContext; signal?: AbortSignal }>): Promise<void>;
    /** Run after ingress has accepted the replacement, while native project custody is still held. */
    releaseObsoleteNetworks(input: Readonly<{ context: MachineNativeEffectContext; signal?: AbortSignal }>): Promise<void>;
    nativeIdsForService(composeService: string): readonly string[];
    nativeFactsForService(composeService: string): NativeComposeActivatedServiceFacts;
    isCurrent(): boolean;
    authorizeServiceObserver(): HostAuthorizedPluginExecLaunch;
    dispose(): Promise<void>;
}>;
export type NativeComposeObservedActivation = Readonly<{ kind: 'active'; activation: NativeComposeActivatedProject }>
    | Readonly<{ kind: 'absent' }> | Readonly<{ kind: 'unknown'; reason: string }>;

export function ownServerMysqlRestoreIdentity(operationId: string): Readonly<{ targetName: string; volumeName: string }> {
    const targetName = `happier-mysql-restore-${createHash('sha256').update(operationId).digest('hex')}`;
    return { targetName, volumeName: `${targetName}-data` };
}

export type NativeComposeEnvironmentProjectInput = Readonly<{
    kind: 'environmentProject';
    phase?: 'build' | 'runtime';
    /** Runtime lookups may contain value-free interpolations from a serving receipt. */
    existingContainersOnly?: true;
    /** Exact host-owned empty build cwd, admitted by the source phase facade. */
    executionDirectory?: string;
    exec: ExecService;
    envPort: DeploymentExecEnvPortV1;
    prepareReferenceContainerNetwork?(request: import('./nativeComposeReferenceNetwork').NativeComposeReferenceNetworkRequest):
        Promise<import('./nativeComposeReferenceNetwork').NativeComposeReferenceNetworkPreparation | void>;
    onReferenceAddresses?(addresses: NonNullable<HostAuthorizedPluginExecLaunch['deploymentReferenceAddresses']>): void;
    onTelemetryProjection?(facts: readonly NativeComposeTelemetryProjectionFact[]): void;
    source: DeploymentSourceMaterializationV1;
    files: readonly string[];
    sourceKind?: DeploymentSourceIntentV1['kind'];
    databaseServices?: readonly string[];
    copiesPerComputer?: DeploymentServiceCopiesPerComputerV1;
    copyFacts?: Readonly<{ environmentRoot: string; receipt: string }>;
    /** Local Compose project holding the serving release, even during start-first. */
    servingCopies?: Readonly<{ deploymentId: string; startFirst: boolean }>;
    railpack?: NativeRailpackOverrides;
    /** Receipt plans accepted with the corresponding service/platform image pins. */
    railpackBuilds?: readonly DeploymentRailpackBuildV1[];
    /** P42 supplies the runtime-phase inventory; its values stay in the native carrier. */
    railpackRuntimeVariableNames?: readonly string[];
    profiles?: readonly string[];
    services: readonly string[];
    health?: OwnServerDeploymentInputBasisV1['health'];
    physicalProjectName?: string;
    /** Protected imported origin; native admission must address that same engine. */
    expectedEngineId?: string;
    images: readonly DeploymentImageV1[];
    /** Current host-admitted binding, never caller-supplied Docker credentials. */
    imageAcquisition?: NativeComposeImageAcquisition;
    /** Development/archive custody uses the same admitted image acquisition. */
    sqliteRuntime?: Readonly<{ image: DeploymentImageV1; version: string }>;
    storage?: Readonly<{ runtimeMachineCount: number; sharedData?: NativeComposeSharedDataInput;
        namedVolumes?: OwnServerDeploymentSourceV1['namedVolumes'];
        previewDataVolumes?: NonNullable<Parameters<typeof inspectNativeComposeStorage>[0]['previewData']>['volumes'] }>;
    io: ProjectNativeToolchainIo & NativeComposeLogIo;
    /** Operation-owned sink receives only the supervisor's P42-sanitized bytes. */
    stageOutput?: Readonly<{
        appendRedacted(stream: 'stdout' | 'stderr', chunk: Uint8Array): void;
        assertWritten(): void;
        beginFailureCleanup?(): Promise<void>;
    }>;
    /** The invocation-scoped native process owner, not detached app lifetime. */
    settleNative(): Promise<void>;
}>;
export type NativeComposeEnvironmentProject = Readonly<{
    reviewDefinition(options?: Readonly<{ signal?: AbortSignal }>): Promise<NativeComposeRuntimeReview>;
    /** Lend the reviewed project's native engine through its existing Exec owner. */
    readNativeDocker(input: Readonly<{ render: NativeComposeProjectRender; signal?: AbortSignal }>):
        Promise<import('@/plugins/runtime/invocation/services/managedProcessSupervisor').ProjectNativeDockerPort & Readonly<{ dispose(): Promise<void> }>>;
    observeActivated(input: Readonly<{ render: NativeComposeProjectRender; signal?: AbortSignal;
        /** Exact losing-generation custody only; returned health is unverified. */
        purpose?: 'retire' }>): Promise<NativeComposeObservedActivation>;
    setServiceCopies(input: Readonly<{ render: NativeComposeProjectRender; context: MachineNativeEffectContext;
        service: string; copies: DeploymentCopiesPerComputerV1; routes?: NativeComposeStartFirstRoutes; signal?: AbortSignal }>): Promise<number>;
    admitResticCommand(input: NativeResticCommandInput): Promise<AdmittedServiceExecContextV1>;
    admitVolumeRestoreCommand(input: NativeResticCommandInput & Readonly<{ physicalName: string; replaces: string }>): Promise<AdmittedServiceExecContextV1>;
    openVolumeRestoreStage(input: Readonly<{ render: NativeResticCommandInput['render']; context: MachineNativeEffectContext;
        operationId: string; physicalName: string; replaces?: string; mode: 'fresh' | 'existing'; signal?: AbortSignal }>): Promise<Readonly<{
            admit(input: NativeResticCommandInput): Promise<AdmittedServiceExecContextV1>; dispose(): Promise<void>;
        }>>;
    readReplacedVolumes(input: Readonly<{ render: NativeComposeProjectRender; signal?: AbortSignal }>): Promise<Record<string, DeploymentRestoreCopyV1>>;
    removeReplacedVolume(input: Readonly<{ context: MachineNativeEffectContext; physicalName: string; signal?: AbortSignal }>): Promise<void>;
    openMysqlRestoreTarget(input: Readonly<{ render: NativeComposeProjectRender; context: MachineNativeEffectContext;
        operationId: string; targetName: string; volumeName: string; sourceService: string; database: string;
        family: 'mysql' | 'mariadb'; imageConfigDigest: string }>): Promise<Readonly<{
            admit(argv: readonly string[]): AdmittedServiceExecContextV1; dispose(): Promise<void>;
        }>>;
    prepareSqliteRuntime(input: Readonly<{ render: NativeComposeProjectRender; context: MachineNativeEffectContext }>):
        Promise<Readonly<{ image: DeploymentImageV1; reference: string }>>;
    createVolumeRestoreCandidate(bindings: NonNullable<OwnServerDeploymentSourceV1['namedVolumes']>): NativeComposeEnvironmentProject;
    prepareResticRuntime(input: Readonly<{ render: NativeComposeProjectRender; context: MachineNativeEffectContext }>): Promise<DeploymentImageV1>;
    createStartFirstCandidate(options?: Readonly<{ replacing: boolean }>): NativeComposeEnvironmentProject;
    activateStartFirst(input: NativeComposeStartFirstInput): Promise<NativeComposeStartFirstResult>;
    describeBuild(options?: NativeComposeBuildSelection): Promise<NativeComposeBuildDescription & Readonly<{ keys: readonly MachineNativeEffectKey[] }>>;
    prepareImages(options?: NativeComposePrepareImagesOptions & Readonly<{ context?: MachineNativeEffectContext }>): Promise<NativeComposePreparedImages>;
    exportImages(input: Readonly<{ images: readonly DeploymentImageV1[]; signal?: AbortSignal; context?: MachineNativeEffectContext }>): Promise<readonly NativeComposeImageArchive[]>;
    render(options?: Readonly<{ signal?: AbortSignal }> & (Readonly<{ purpose?: 'reviewStartFirst' }>
        | Readonly<{ purpose: 'serviceCommand'; service: string }>)): Promise<NativeComposeProjectRender>;
    /** Compare an imported project's reviewed generation once under native admission. */
    assertReviewedGeneration(render: NativeComposeProjectRender, signal?: AbortSignal): Promise<void>;
    /** Explicit P41 image-acquisition stage under its existing complete admission.
     * Candidate command admission itself never pulls/builds/tags/starts services. */
    prepareRuntimeImages(input: Readonly<{ render: NativeComposeProjectRender; context: MachineNativeEffectContext;
        signal?: AbortSignal }>): Promise<void>;
    /** Actual admitted candidate render/pins, never incumbent selection or a caller launch DTO. */
    admitServiceCommand(input: Readonly<{ render: NativeComposeProjectRender; context: MachineNativeEffectContext;
        service: string; command: ServiceCommandV1; environmentOverrides?: Readonly<Record<string, string>>;
        signal?: AbortSignal }>): Promise<AdmittedServiceExecContextV1>;
    observe(input: Readonly<{ render: NativeComposeProjectRender; signal?: AbortSignal }>): Promise<Readonly<{
        status: 'matching' | 'different' | 'unknown'; health: 'healthy' | 'unhealthy' | 'unverified';
    }>>;
    activate(input: Readonly<{ render: NativeComposeProjectRender; context: MachineNativeEffectContext; signal?: AbortSignal;
        volumeRebind?: Readonly<{ volume: string; physicalName: string; runningServices: readonly string[] }>;
        onPhase?: NativeComposeActivationProgress;
        beforeCommit?(): Promise<void>;
        cleanupOnFailure?: 'abandon-images' | 'retain-images'; onIncumbentServicesChanged?(services: readonly string[]): Promise<void> }>): Promise<NativeComposeActivatedProject>;
    settleNative(): Promise<void>;
    dispose(): Promise<void>;
}>;

const unknown: ManagedServiceNativeObservationV1 = { phase: 'unknown', readiness: 'not_reported', endpoint: null };
const stopped: ManagedServiceNativeObservationV1 = { phase: 'stopped', readiness: 'not_reported', endpoint: null };

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Exact P30 generation witness only: labels validate custody, never discover deletion targets. */
export async function removeWitnessedContainers(input: Readonly<{ ids: readonly string[]; project: string; services?: readonly string[];
    stopWithNativeGrace?: true;
    removeAnonymousVolumes?: true;
    stoppedOnly?: true;
    run(args: readonly string[]): Promise<Readonly<{ exitCode: number | null; stdout: string }>> }>): Promise<boolean> {
    if (!input.ids.length || new Set(input.ids).size !== input.ids.length || input.ids.some(id => !/^[a-f0-9]{64}$/u.test(id))) return false;
    const before = await input.run(['inspect', '--type', 'container', ...input.ids]);
    const witnessed = before.exitCode === 0 ? containers(before.stdout, input.project) : null;
    if (!witnessed || witnessed.length !== input.ids.length
        || witnessed.some(row => !input.ids.includes(row.id)
            || input.services !== undefined && !input.services.includes(row.service)
            || input.stoppedOnly && row.state !== 'exited' && row.state !== 'created')) return false;
    if (input.stopWithNativeGrace) {
        // Omit --timeout: Docker owns the configured per-container StopTimeout.
        const stopped = await input.run(['container', 'stop', ...input.ids]);
        if (stopped.exitCode !== 0) return false;
    }
    // Non-force removal itself refuses a still-running/uncertain incumbent.
    const removed = await input.run(['container', 'rm', ...(input.removeAnonymousVolumes ? ['--volumes'] : []), ...((input.stopWithNativeGrace || input.stoppedOnly) ? [] : ['--force']), ...witnessed.map(row => row.id)]);
    if (removed.exitCode !== 0) return false;
    // A missing-id inspect and an unavailable engine can both emit [] with
    // exit 1. Only a successful native listing proves these exact ids absent.
    const after = await input.run(['ps', '--all', '--no-trunc', '--filter',
        `label=com.docker.compose.project=${input.project}`, '--format', '{{.ID}}']);
    if (after.exitCode !== 0) return false;
    const remaining = after.stdout.trim() ? after.stdout.trim().split('\n') : [];
    return remaining.every(id => /^[a-f0-9]{64}$/u.test(id) && !input.ids.includes(id));
}

type NativeComposeRunDatabaseEngine = Readonly<{
    io: NativeComposeObservationIo;
    command: string;
    prefix: readonly string[];
    cwd: string;
    env: Readonly<Record<string, string>>;
}>;

type NativeComposeRunDatabaseSelection = NativeComposeRunDatabaseEngine & Readonly<{
    originalProjectName: string;
    composeArgs: readonly string[];
    composeService: string;
    signal?: AbortSignal;
}>;

function composeRunDatabaseSelection(engine: NativeComposeRunDatabaseEngine, args: readonly string[], signal?: AbortSignal): NativeComposeRunDatabaseSelection {
    const projectFlag = args.indexOf('--project-name');
    const originalProjectName = args[projectFlag + 1];
    const composeService = args.at(-1);
    const up = args.indexOf('up');
    if (args[0] !== 'compose' || projectFlag < 0 || !originalProjectName || up < projectFlag + 2 || !composeService) {
        throw composeDatabaseModelError();
    }
    return { ...engine, originalProjectName, composeArgs: args.slice(projectFlag + 2, up), composeService, signal };
}

function nativeComposeRunDatabaseProject(runId: string): string {
    return `happier-suite-${createHash('sha256').update(runId).digest('hex')}`;
}

function runComposeDatabaseCommand(input: NativeComposeRunDatabaseEngine, args: readonly string[],
    signal?: AbortSignal, stdin?: Uint8Array) {
    return input.io.run({ command: input.command, args: [...input.prefix, ...args], cwd: input.cwd, env: input.env,
        ...(signal ? { signal } : {}), ...(stdin ? { stdin } : {}) });
}

export async function removeNativeComposeRunDatabase(input: NativeComposeRunDatabaseEngine & Readonly<{ runId: string }>): Promise<void> {
    const project = nativeComposeRunDatabaseProject(input.runId);
    const run = (args: readonly string[]) => runComposeDatabaseCommand(input, args);
    try {
        const members = await readNativeComposeProjectContainers({ projects: new Set([project]), run });
        if (!members) throw new Error();
        const ids = members.get(project) ?? [];
        if (ids.length && !await removeWitnessedContainers({ ids, project, stopWithNativeGrace: true, removeAnonymousVolumes: true, run })) {
            throw new Error();
        }
        const volumes = await readNativeComposeProjectVolumeNames({ projects: [project], run });
        const [volumeFailure, networkResult] = await Promise.all([
            settleNativeComposeVolumeRemoval({ names: volumes, run }),
            removeUnusedNativeComposeNetworks({ projects: [project], run }),
        ]);
        if (volumeFailure || networkResult.warning || networkResult.heldProjects.size) throw new Error();
    } catch {
        throw new PluginError({ code: 'test_database_cleanup_failed', message: `Could not remove database project ${project}.` });
    }
}

function readComposeDatabaseConnection(service: Record<string, unknown>, value: string) {
    let connection: URL;
    try { connection = new URL(value); }
    catch { return undefined; }
    const defaultPort = connection.protocol === 'postgres:' || connection.protocol === 'postgresql:' ? 5432
        : connection.protocol === 'mysql:' || connection.protocol === 'mariadb:' ? 3306 : undefined;
    if (!defaultPort || !['localhost', '127.0.0.1', '[::1]'].includes(connection.hostname.toLowerCase())
        || [...connection.searchParams.keys()].some(key => /^(?:host|hostaddr|port|service|socket|socketpath)$/iu.test(key))) return undefined;
    const matches = Array.isArray(service.ports) ? service.ports.filter(port => record(port)
        && (port.protocol === undefined || port.protocol === 'tcp')
        && Number(port.published) === Number(connection.port || defaultPort)
        && (port.host_ip === undefined || ['0.0.0.0', '::', '127.0.0.1', '::1'].includes(String(port.host_ip)))) : [];
    const target = matches.length === 1 ? matches[0].target : undefined;
    return typeof target === 'number' ? { connection, target } : undefined;
}

const composeDatabaseModelError = () => new PluginError({ code: 'test_database_service_unavailable',
    message: 'The selected Compose database service could not be prepared.' });

async function readComposeDatabaseModel(input: NativeComposeRunDatabaseSelection, projectName: string) {
    const result = await runComposeDatabaseCommand(input, ['compose', '--project-name', projectName, ...input.composeArgs,
        'config', '--format', 'json', input.composeService], input.signal);
    if (result.exitCode !== 0 || result.stdoutTruncated) throw composeDatabaseModelError();
    let model: unknown;
    try { model = JSON.parse(result.stdout); }
    catch { throw composeDatabaseModelError(); }
    const service = record(model) && record(model.services) ? model.services[input.composeService] : undefined;
    if (!record(service)) throw composeDatabaseModelError();
    return { model, service };
}

/** Values stay within the native owner. The caller can preselect a sole matching name. */
export async function readNativeComposeRunDatabaseVariables(input: NativeComposeRunDatabaseSelection & Readonly<{
    connections: Readonly<Record<string, string>>;
}>): Promise<string[]> {
    const { service } = await readComposeDatabaseModel(input, input.originalProjectName);
    return Object.entries(input.connections).flatMap(([name, value]) => readComposeDatabaseConnection(service, value) ? [name] : []);
}

/** An already-visible launcher declaration reads its own checkout's connection candidates. */
export async function inspectNativeComposeRunDatabaseVariables(input: Readonly<{
    root: string;
    source: Parameters<typeof inspectProjectNativeCommand>[0]['source'];
    variableNames: readonly string[];
    requester?: Readonly<{ serverId: string; accountId: string }>;
    signal?: AbortSignal;
}>): Promise<string[]> {
    const { environment: connections } = await createProjectDotenvPreparation(input.root).readAvailable(input.variableNames);
    input.signal?.throwIfAborted();
    if (Object.keys(connections).length === 0) return [];
    const io = createProjectNativeIo();
    const resolved = await inspectProjectNativeCommand({
        root: input.root, source: input.source, usage: 'service', io: io.commandIo, signal: input.signal,
        ...(input.requester ? { serviceScope: projectNativeServiceScope(input.requester) } : {}),
    });
    input.signal?.throwIfAborted();
    if (resolved.kind !== 'resolved') return [];
    const args = resolved.reviewInvocation.args;
    const prefix = resolved.args.slice(0, resolved.args.length - args.length);
    try {
        return await readNativeComposeRunDatabaseVariables({
            ...composeRunDatabaseSelection({ io: io.environmentIo, command: resolved.command, prefix, cwd: resolved.cwd,
                env: { ...resolved.environmentOverlay, ...connections } }, args, input.signal),
            connections,
        });
    } catch (error) {
        input.signal?.throwIfAborted();
        if (isPluginError(error) && error.code === 'test_database_service_unavailable') return [];
        throw composeDatabaseModelError();
    }
}

/** Runs the selected Compose service with a disjoint project name, native
 * allocation of a loopback port and the Project's original service environment. */
export async function startNativeComposeRunDatabase(input: NativeComposeRunDatabaseSelection & Readonly<{
    runId: string;
    connection: string;
}>) {
    const project = nativeComposeRunDatabaseProject(input.runId);
    const run = (args: readonly string[], stdin?: Uint8Array) => runComposeDatabaseCommand(input, args, input.signal, stdin);
    const isolatedStorageError = () => new PluginError({ code: 'test_database_storage_shared',
        message: 'The selected database service must use disposable Compose storage.' });
    // Resolve the original project's variables, including its COMPOSE_PROJECT_NAME,
    // before projecting the service into the Run. The second projection proves
    // that the selected mounts do not pin any of the original physical volumes.
    const { model, service } = await readComposeDatabaseModel(input, input.originalProjectName);
    const publishedPort = readComposeDatabaseConnection(service, input.connection);
    if (!publishedPort) throw new PluginError({ code: 'test_database_connection_unavailable',
        message: 'Select a Project connection variable that points to this database service.' });
    const { connection, target } = publishedPort;
    if (service.volumes_from !== undefined || service.devices !== undefined) throw isolatedStorageError();
    const volumes = readDisposableNativeComposeVolumes({
        model, service, sourceProject: input.originalProjectName,
        ...(Array.isArray(service.volumes) && service.volumes.some(mount =>
            record(mount) && mount.type === 'volume' && typeof mount.source === 'string')
            ? { isolatedModel: (await readComposeDatabaseModel(input, project)).model } : {}),
        project,
    });
    if (!volumes) throw isolatedStorageError();
    if (service.network_mode !== undefined || service.depends_on !== undefined || service.links !== undefined
        || service.external_links !== undefined || service.configs !== undefined || service.secrets !== undefined
        || service.deploy !== undefined || service.scale !== undefined) throw composeDatabaseModelError();
    const instance: Record<string, unknown> = {
        ...service,
        network_mode: 'bridge',
        ports: [{ target, host_ip: '127.0.0.1', protocol: 'tcp' }],
    };
    if (service.build !== undefined && service.image === undefined) {
        instance.image = `${input.originalProjectName}-${input.composeService}`;
    }
    if (Array.isArray(service.volumes)) {
        instance.volumes = service.volumes.map(mount => record(mount) && mount.type === 'bind'
            ? { ...mount, bind: { ...(record(mount.bind) ? mount.bind : {}), create_host_path: false } }
            : mount);
    }
    for (const key of ['container_name', 'networks', 'profiles']) delete instance[key];
    // Compose interpolates stdin again. Preserve the normalized environment and
    // all literal dollars when feeding its effective configuration back.
    const normalized = JSON.stringify({ services: { [input.composeService]: instance }, volumes },
        (_key, value: unknown) => typeof value === 'string' ? value.replaceAll('$', () => '$$') : value);
    const compose = (...args: string[]) => run(['compose', '--project-name', project, '--file', '-', ...args], Buffer.from(normalized));
    const startError = () => new PluginError({ code: 'test_database_start_failed', message: 'The disposable database did not become ready.' });
    try {
        const started = await compose('up', '--detach', '--wait', '--no-deps', input.composeService);
        if (started.exitCode !== 0) {
            throw /\bis unhealthy\b/u.test(started.stderr ?? '')
                ? new PluginError({ code: 'test_database_unhealthy', message: 'The disposable database did not pass its Compose health check.' })
                : startError();
        }
        input.signal?.throwIfAborted();
        const published = await compose('port', input.composeService, String(target));
        const match = /^127\.0\.0\.1:(\d+)$/u.exec(published.stdout.trim());
        const port = match ? Number(match[1]) : 0;
        if (published.exitCode !== 0 || !port || port > 65_535) throw startError();
        const members = await readNativeComposeProjectContainers({ projects: new Set([project]), run });
        const ids = members?.get(project);
        if (ids?.length !== 1) throw startError();
        connection.hostname = '127.0.0.1';
        connection.port = String(port);
        return { project, port, containerId: ids[0]!, connection: connection.href };
    } catch (error) {
        if (record(error) && error.code === 'plugin_exec_termination_incomplete') throw error;
        try { await removeNativeComposeRunDatabase(input); }
        catch { logger.warnLocalFile(`Could not remove database project ${project}.`); }
        if (input.signal?.aborted) throw new PluginError({ code: 'cancelled', message: 'The database setup was stopped.' });
        throw isPluginError(error) && error.code === 'test_database_unhealthy' ? error : startError();
    }
}

/** Only receipt-owned, retired generations may supply containers for non-force removal. */
async function settleAllOrThrowFirst<T>(promises: ReadonlyArray<Promise<T>>): Promise<T[]> {
    const settled = await Promise.allSettled(promises);
    const values: T[] = [];
    let firstRejection: { reason: unknown } | undefined;
    for (const result of settled) {
        if (result.status === 'rejected') {
            if (!firstRejection) firstRejection = { reason: result.reason };
        } else if (!firstRejection) {
            values.push(result.value);
        }
    }
    if (firstRejection) throw firstRejection.reason;
    return values;
}

export async function removeNativeComposeStoppedDeploymentContainers(input: Readonly<{
    projects: ReadonlySet<string>;
    run: Parameters<typeof removeWitnessedContainers>[0]['run'];
}>): Promise<'container_observation_unavailable' | 'container_removal_failed' | null> {
    const witnessed = await readNativeComposeProjectContainers({ ...input, stoppedOnly: true });
    if (!witnessed) return 'container_observation_unavailable';
    const outcomes = await settleAllOrThrowFirst(
        Array.from(witnessed, ([project, ids]) => removeWitnessedContainers({ project, ids, stoppedOnly: true, run: input.run })),
    );
    return outcomes.every(Boolean) ? null : 'container_removal_failed';
}

async function removeWitnessedProjectResources(input: Parameters<typeof removeWitnessedContainers>[0]): Promise<boolean> {
    return await removeWitnessedContainers(input)
        && (await removeUnusedNativeComposeNetworks({ projects: [input.project], run: input.run })).warning === null;
}

/** Docker CLI stats --format emits humanized native units, not host RSS. */
function nativeBytes(value: unknown): number | null {
    if (typeof value !== 'string') return null;
    const match = /^(\d+(?:\.\d+)?)\s*(B|kB|KB|MB|GB|TB|PB|KiB|MiB|GiB|TiB|PiB)$/u.exec(value.trim());
    if (!match) return null;
    const units: Readonly<Record<string, number>> = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, PB: 1e15,
        KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4, PiB: 1024 ** 5 };
    const bytes = Math.round(Number(match[1]) * units[match[2]]!);
    return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

type NativeComposeUsage = Omit<Extract<ProjectNativeAccountingResult, { kind: 'sample' }>['samples'][number], 'restartCount'>;

function nativeAccounting(stdout: string, ids: ReadonlySet<string>): ReadonlyMap<string, NativeComposeUsage> | undefined {
    const samples = new Map<string, NativeComposeUsage>();
    try {
        for (const line of stdout.split('\n').filter(line => line.trim())) {
            const row: unknown = JSON.parse(line);
            if (!record(row) || typeof row.ID !== 'string' || !ids.has(row.ID) || samples.has(row.ID)) {
                return undefined;
            }
            const cpu = typeof row.CPUPerc === 'string' && /^\d+(?:\.\d+)?%$/u.test(row.CPUPerc) ? Number(row.CPUPerc.slice(0, -1)) : null;
            samples.set(row.ID, { nativeResourceId: row.ID, cpuPercent: cpu !== null && Number.isFinite(cpu) ? cpu : null,
                memoryBytes: nativeBytes(typeof row.MemUsage === 'string' ? row.MemUsage.split('/')[0] : null),
                networkReceivedBytes: nativeBytes(typeof row.NetIO === 'string' ? row.NetIO.split('/')[0] : null),
                networkSentBytes: nativeBytes(typeof row.NetIO === 'string' ? row.NetIO.split('/')[1] : null) });
        }
    } catch (error) {
        logger.warnLocalFile('[Native Compose] Accounting parse failed', projectActionFailureCauseV1(error, 'native_compose.accounting.parse', { allowUnknownErrorCode: false }));
        return undefined;
    }
    return samples;
}

export type NativeComposeAccountingCapture = Readonly<{
    engineId: string | undefined;
    launch: Readonly<{ command: string; cwd: string; env: HostAuthorizedPluginExecLaunch['env'] }>;
    prefix: readonly string[];
    io: NativeComposeObservationIo;
    containers: readonly ProjectNativeContainerObservation[];
    assertCurrent?(): Promise<void>;
    finish(samples: ReadonlyMap<string, NativeComposeUsage> | undefined, sampledAt?: number):
        ProjectNativeAccountingResult | Promise<ProjectNativeAccountingResult>;
}>;

const unavailableNativeAccounting = { kind: 'unavailable', reason: 'unavailable' } as const;

async function sampleNativeComposeAccounting(capture: NativeComposeAccountingCapture,
    containers: readonly ProjectNativeContainerObservation[], signal: AbortSignal) {
    signal.throwIfAborted();
    try {
        const { command, cwd, env } = capture.launch;
        const ids = containers.map(row => row.id).sort();
        if (!ids.length) return undefined;
        const output = await capture.io.run({ command, cwd,
            env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
            args: [...capture.prefix, 'stats', '--no-stream', '--no-trunc', '--format', '{{json .}}', ...ids], signal });
        signal.throwIfAborted();
        return output.exitCode === 0 ? nativeAccounting(output.stdout, new Set(ids)) : null;
    } catch (error) {
        // Unsettled probe custody is not an ordinary missing observation.
        if (error !== null && typeof error === 'object' && 'code' in error
            && error.code === 'plugin_exec_termination_incomplete') throw error;
        signal.throwIfAborted();
        logger.warnLocalFile('[Native Compose] Accounting read failed', projectActionFailureCauseV1(error, 'native_compose.accounting', { allowUnknownErrorCode: false }));
        return undefined;
    }
}

/** One history read may borrow compatible retained transports for its admitted services. */
export function readNativeComposeAccountingBatches(captures: readonly NativeComposeAccountingCapture[], signal: AbortSignal, sampledAt?: number) {
    const groups: Array<[NativeComposeAccountingCapture, ...NativeComposeAccountingCapture[]]> = [];
    for (const capture of captures) {
        const group = groups.find(([first]) => first.engineId !== undefined && first.engineId === capture.engineId
            && first.io === capture.io && isDeepStrictEqual(first.launch, capture.launch)
            && isDeepStrictEqual(first.prefix, capture.prefix));
        if (group) group.push(capture);
        else groups.push([capture]);
    }
    return new Map(groups.flatMap(group => {
        const [first] = group;
        const containers = [...new Map(group.flatMap(capture => capture.containers.map(row => [row.id, row] as const))).values()];
        const result = sampleNativeComposeAccounting(first, containers, signal);
        return group.map(capture => [capture, result.then(async sample => {
            // Docker exits before rendering any rows when one requested ID
            // fails. Recover the other services' observations independently.
            if (sample === null && group.length > 1) {
                if (capture === first) logger.warnLocalFile('[Native Compose] Batched accounting unavailable; reading admitted services independently');
                await capture.assertCurrent?.();
                sample = await sampleNativeComposeAccounting(capture, capture.containers, signal);
            }
            return capture.finish(sample ?? undefined, sampledAt);
        })] as const);
    }));
}

function containers(stdout: string, project?: string): readonly Container[] | null {
    try {
        return projectNativeComposeContainers(JSON.parse(stdout), project);
    } catch (error) {
        logger.warnLocalFile('[Native Compose] Container parse failed', projectActionFailureCauseV1(error, 'native_compose.containers.parse', { allowUnknownErrorCode: false }));
        return null;
    }
}

function publishedLoopbackAddress(rows: readonly Container[], targetPort?: number): ProjectLoopbackAddress | null {
    const ports = new Map<number, ProjectLoopbackAddress['host']>();
    for (const row of rows) {
        const bindings = readDockerPortBindings(row.ports);
        if (!bindings) return null;
        for (const binding of bindings) {
            if (binding.protocol !== 'tcp' || !binding.host_ip || !binding.published
                || !/^[0-9]+$/u.test(binding.published)) continue;
            const port = Number(binding.published);
            if (port < 1 || port > 65535) continue;
            if (targetPort !== undefined && binding.target !== targetPort) continue;
            if (binding.host_ip === '127.0.0.1' || binding.host_ip === '0.0.0.0') ports.set(port, '127.0.0.1');
            else if (!ports.has(port) && (binding.host_ip === '::1' || binding.host_ip === '::')) ports.set(port, '::1');
        }
    }
    const [address] = ports;
    return ports.size === 1 && address ? { port: address[0], host: address[1] } : null;
}

function endpoint(rows: readonly Container[]): string | null {
    const address = publishedLoopbackAddress(rows);
    if (!address) return null;
    return `http://${address.host === '::1' ? '[::1]' : address.host}:${address.port}`;
}

/** Native process boundaries; tests replace events alongside their existing Docker run boundary. */
type NativeComposeLogIo = Readonly<{ openDockerStream?: typeof openNativeDockerStream }>;
export type NativeComposeObservationIo = Pick<ProjectNativeToolchainIo, 'run'> & NativeComposeLogIo
    & Readonly<{ events?: DockerEngineEventSource }>;

type NativeComposeServiceInput = Readonly<{
    args: readonly string[];
    io: NativeComposeObservationIo;
    /** Actual activation refcount, never the original finite requester admission. */
    retainLaunch?(): HostAuthorizedPluginExecLaunch;
    /** The actual engine identity already proved by native admission. */
    engineId?: string;
    /** P41 already activated this project once; each capture observes one rendered service. */
    environment?: Readonly<{ composeService: string; containerIds: readonly string[]; facts?: NativeComposeActivatedServiceFacts;
        automaticCopies?: Parameters<typeof createNativeComposeCopyController>[0];
        publishCopyChange?(): void;
    }>;
}>;

/** The host path a mount exposes: a bind source, or the path behind a `local` volume. Plain and network volumes have none. */
function readNativeMountHostSource(mount: unknown, volumes: unknown): string | undefined {
    if (!record(mount) || typeof mount.source !== 'string') return undefined;
    if (mount.type === 'bind') return mount.source;
    const volume = mount.type === 'volume' && record(volumes) ? volumes[mount.source] : undefined;
    if (!record(volume) || volume.driver !== undefined && volume.driver !== 'local' || !record(volume.driver_opts)) return undefined;
    const { type, device, o: options } = volume.driver_opts;
    // An overlay names its host directories inside the option string. Stored execution does not support it.
    if (type === 'overlay') return sep;
    if (typeof device !== 'string') return undefined;
    const bind = typeof options === 'string' && options.split(',').some(option => option === 'bind' || option === 'rbind');
    // A CIFS share (`//server/share`) is a network address, not a host path.
    return bind || isAbsolute(device) && !device.startsWith('//') ? device : undefined;
}

/** Project activation and service observation share the same native codec. */
export function createNativeComposeLifecycle(input: Omit<NativeComposeEnvironmentProjectInput, 'kind' | 'envPort' | 'images'>
    & Readonly<{ kind: 'environmentDefinition' }>): Pick<NativeComposeEnvironmentProject, 'reviewDefinition' | 'dispose'>;
export function createNativeComposeLifecycle(input: NativeComposeEnvironmentProjectInput): NativeComposeEnvironmentProject;
export function createNativeComposeLifecycle(input: NativeComposeServiceInput): ReturnType<typeof createNativeComposeServiceCapture>;
export function createNativeComposeLifecycle(input: NativeComposeServiceInput | NativeComposeEnvironmentProjectInput
    | (Omit<NativeComposeEnvironmentProjectInput, 'kind' | 'envPort' | 'images'> & Readonly<{ kind: 'environmentDefinition' }>)):
    NativeComposeEnvironmentProject | Pick<NativeComposeEnvironmentProject, 'reviewDefinition' | 'dispose'>
    | ReturnType<typeof createNativeComposeServiceCapture> {
    return 'kind' in input ? createEnvironmentProject(input.kind === 'environmentDefinition'
        ? { ...input, kind: 'environmentProject', images: [] } : input) : createNativeComposeServiceCapture(input);
}

/** A codec/control capture, not another supervisor, registry, shell or placement owner. */
function createNativeComposeServiceCapture(input: NativeComposeServiceInput) {
    const project = input.args[input.args.indexOf('--project-name') + 1];
    const up = input.args.indexOf('up');
    const target = input.environment?.composeService ?? input.args.at(-1);
    if (!project || (!input.environment && up < 0) || !target) throw new Error('native_service_invocation_invalid');
    let launch: HostAuthorizedPluginExecLaunch | undefined;
    let prefix: readonly string[] = [];
    let ids: readonly string[] | undefined = input.environment ? Object.freeze([...input.environment.containerIds]) : undefined;
    if (input.environment && (!ids?.length || ids.some(id => !/^[a-f0-9]{64}$/u.test(id)) || new Set(ids).size !== ids.length)) {
        throw new PluginError({ code: 'deployment_generation_required', message: 'The admitted service generation is unavailable' });
    }
    let starterStarted = false;
    let observedEmpty = false;
    let observedIds: readonly string[] | undefined;
    let cleared = false;
    let engineId = input.engineId;
    let engineSubscription: ReturnType<typeof observeDockerEngine> | undefined;
    let engineRows: readonly Container[] | null = null;
    let nativeContainers: readonly ProjectNativeContainerObservation[] | null = null;
    let runtimeFacts: ProjectNativeRuntimeFacts = { configuration: input.environment?.facts?.configuration ?? null,
        observedAt: null, freshness: 'unavailable',
        ...(input.environment?.automaticCopies ? { lastCopyChange: input.environment.automaticCopies.rule.lastChange } : {}) };
    const copyController = input.environment?.automaticCopies && createNativeComposeCopyController(input.environment.automaticCopies);
    const copyLifetime = new AbortController();
    let pendingCopies: Promise<void> | undefined;
    const imageProofs = new Map(input.environment?.facts?.containerImages.map(image => [image.id, image]));
    const projectNativeContainers = (rows: readonly Container[]): readonly ProjectNativeContainerObservation[] =>
        rows.map(({ id, composeProject, service, containerName, networkNames, pid, restartCount, restartPolicy, nativeImageId, configurationMatches }) => {
            const proof = imageProofs.get(id);
            return { id, composeProject, service, ...(configurationMatches === undefined ? {} : { configurationMatches }),
                ...(containerName ? { containerName } : {}), ...(networkNames ? { networkNames } : {}),
                ...(pid === undefined ? {} : { pid }),
                ...(restartCount === undefined ? {} : { restartCount }), ...(restartPolicy ? { restartPolicy } : {}),
                ...(nativeImageId ? { nativeImageId } : {}),
                ...(proof && proof.nativeImageId === nativeImageId ? { imageConfigDigest: proof.imageConfigDigest } : {}) };
        });
    const run = async (args: readonly string[], signal?: AbortSignal,
        options?: Omit<Parameters<ProjectNativeToolchainIo['run']>[0], 'command' | 'args' | 'cwd' | 'env' | 'signal'>
            & Readonly<{ stageOutput?: ProjectNativeStageOutput }>) => {
        if (!launch?.cwd) throw new Error('native_service_admission_required');
        const { stageOutput, ...capture } = options ?? {};
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries(launch.env ?? {})) if (value !== undefined) env[key] = value;
        if (stageOutput && !launch.secretRedactionLease?.isActive()) {
            throw new PluginError({ code: 'secret_redaction_unavailable', message: 'Native effect output custody is unavailable' });
        }
        const output = await input.io.run({ command: launch.command, args: [...prefix, ...args], cwd: launch.cwd, env,
            ...(signal ? { signal } : {}), ...capture, ...(stageOutput ? { output: { redaction: launch.secretRedactionLease!,
                onChunk: stageOutput.appendRedacted } } : {}) });
        stageOutput?.assertWritten();
        return output;
    };
    const copyRows = (rows: readonly Container[]) => rows.flatMap(row =>
        row.replica !== undefined && row.containerName ? [{ id: row.id, number: row.replica,
            state: row.state, health: row.health, containerName: row.containerName }] : [])
        .sort((a, b) => a.number - b.number);
    const sampleCopies = (rows: readonly Container[], samples: ReadonlyMap<string, NativeComposeUsage> | undefined, now: number) => {
        if (!copyController || pendingCopies || !launch || !engineId || copyLifetime.signal.aborted) return;
        const copies = copyRows(rows);
        if (copies.length !== rows.length) return;
        const using = rows.filter(row => row.state === 'running').map(row => {
            const cpu = samples?.get(row.id)?.cpuPercent;
            return cpu === null || cpu === undefined ? undefined : cpu / (row.cpuLimit ?? 1);
        });
        const average = using.length && using.every(value => value !== undefined)
            ? using.reduce((sum, value) => sum + value, 0) / using.length : undefined;
        const currentEngineId = engineId;
        const events = input.io.events ?? openDockerEngineEvents(launch, prefix);
        const effect = async (args: readonly string[], signal?: AbortSignal) => {
            const result = await run(args, signal);
            if (result.exitCode !== 0) throw new PluginError({ code: 'native_failed', message: 'Docker copy operation failed' });
            return result;
        };
        pendingCopies = copyController.sample({ now, average, rows: copies, signal: copyLifetime.signal,
            async read(signal) {
                await engineSubscription?.refresh();
                signal?.throwIfAborted();
                return engineRows && copyRows(engineRows);
            },
            async start(ids, signal) { await effect(['container', 'start', ...ids], signal); },
            async stop(ids, signal) { await effect(['container', 'stop', ...ids], signal); },
            ready: (ids, signal) => awaitNativeComposeCopies({ ids, readiness: 'running_or_healthy',
                engineId: currentEngineId, events, run: effect, signal }),
            async renew(known, serving, signal) {
                const caddy = await observeNativeCaddyContainer({}, { signal, async run(command) {
                    const result = await run(command.args, command.signal ?? signal, { stdin: command.inputBytes });
                    return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr ?? '' };
                } });
                if (caddy.status === 'needs_setup') return;
                if (caddy.status !== 'ready') throw new PluginError({ code: 'native_route_unavailable', message: 'The local route is unavailable' });
                await renewNativeCaddyLocalCopies({ exchange: createNativeCaddyAdminExchange(caddy.adminSocketPath),
                    servers: caddy.servers.map(server => server.serverId), knownNames: new Set(known.map(row => row.containerName)),
                    servingNames: serving.map(row => row.containerName), signal });
            },
            changed() {
                runtimeFacts = { ...runtimeFacts, lastCopyChange: copyController.lastChange() };
                input.environment?.publishCopyChange?.();
            },
        }).finally(() => { pendingCopies = undefined; });
    };
    const captureAccounting = (): NativeComposeAccountingCapture | null => {
        const { accounting: previousAccounting, ...facts } = runtimeFacts;
        const startedAtMs = previousAccounting?.startedAtMs;
        runtimeFacts = startedAtMs === undefined ? facts : { ...facts, accounting: { startedAtMs } };
        const selected = engineRows?.filter(row => row.service === target).sort((a, b) => a.id.localeCompare(b.id));
        if (!selected?.length || !launch?.cwd || cleared) return null;
        const capturedLaunch = launch;
        const { command, cwd, env } = launch;
        return { engineId, launch: { command, cwd, env }, prefix, io: input.io,
            containers: copyController ? selected.filter(row => row.state === 'running') : selected, finish(samples, sampledAt) {
            const current = engineRows?.filter(row => row.service === target).sort((a, b) => a.id.localeCompare(b.id));
            if (cleared || launch !== capturedLaunch || !current || current.length !== selected.length
                || current.some((row, index) => row.id !== selected[index]!.id)) {
                return unavailableNativeAccounting;
            }
            if (sampledAt !== undefined) sampleCopies(current, samples, sampledAt);
            if (!samples) return unavailableNativeAccounting;
            // Docker omits stopped containers. Reserved replicas are observed
            // in the native inventory without contributing to CPU or memory.
            const sampled = { kind: 'sample' as const, samples: (copyController
                ? current.filter(row => row.state === 'running') : current).map(row => ({
                ...(samples.get(row.id) ?? { nativeResourceId: row.id, cpuPercent: null, memoryBytes: null,
                    networkReceivedBytes: null, networkSentBytes: null }),
                restartCount: row.restartCount ?? null,
                ...(current.length > 1 && row.replica !== undefined ? { replica: row.replica } : {}),
            })) };
            if (sampled.samples.length && sampled.samples.every(sample => sample.memoryBytes !== null)) {
                runtimeFacts = { ...runtimeFacts, accounting: { ...runtimeFacts.accounting,
                    memoryBytes: sampled.samples.reduce((total, sample) => total + sample.memoryBytes!, 0) } };
            }
            return sampled;
        } };
    };
    const accounting = createManagedServiceAccountingRead(async (signal): Promise<ProjectNativeAccountingResult> => {
        const capture = captureAccounting();
        return capture ? await readNativeComposeAccountingBatches([capture], signal).get(capture)! : unavailableNativeAccounting;
    });
    const read = async (signal?: AbortSignal, scope: 'observation' | 'removal' = 'observation') => {
        const replicasOnly = Boolean(input.environment && scope === 'observation');
        const listed = await run(['ps', '--all', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`,
            ...(input.environment ? ['--filter', `label=com.docker.compose.service=${target}`] : []), '--format', '{{.ID}}'], signal);
        if (listed.exitCode !== 0) return null;
        const listedIds = listed.stdout.trim() ? listed.stdout.trim().split('\n') : [];
        // A nonempty listing withdraws the earlier empty witness even when
        // its identities cannot be decoded or belong to a replacement.
        observedEmpty = listedIds.length === 0;
        if (listedIds.some(id => !/^[a-f0-9]{64}$/u.test(id)) || new Set(listedIds).size !== listedIds.length) return null;
        if (scope === 'observation') observedIds = listedIds;
        if (!input.environment && ids && listedIds.some(id => !ids!.includes(id))) return null;
        if (!listedIds.length) return [];
        const result = await run(['inspect', '--type', 'container', ...listedIds], signal);
        const rows = result.exitCode === 0 ? containers(result.stdout, project) : null;
        if (!rows || input.environment && rows.some(row => row.service !== target)) return null;
        if (rows.length !== listedIds.length || rows.some(row => !listedIds.includes(row.id))) return null;
        const selected = replicasOnly ? rows.filter(row => !row.oneOff) : rows;
        if (replicasOnly) observedIds = selected.map(row => row.id);
        const captured = input.environment ? selected.filter(row => !row.oneOff) : selected;
        if (!ids && captured.length) ids = captured.map(row => row.id);
        // Removal also takes finished or running one-offs, which were never part of the captured replicas.
        if (ids && captured.some(row => !ids!.includes(row.id))) return null;
        return selected;
    };
    const unknownObservation = { ...unknown, displayName: project };
    const stoppedObservation = { ...stopped, displayName: project };
    const observe = (rows: readonly Container[] | null): ManagedServiceNativeObservationV1 => {
        if (cleared) return stoppedObservation;
        if (!rows) return unknownObservation;
        // Docker confirmed that no admitted replicas remain. This is distinct
        // from an unavailable inspection and from stopped, retained replicas.
        if (input.environment && rows.length === 0) {
            return nativeContainers?.length === 0 ? { ...unknownObservation, readiness: 'not_ready' } : unknownObservation;
        }
        if (rows.every(row => ['created', 'exited', 'dead'].includes(row.state))) return stoppedObservation;
        const selected = rows.filter(row => row.service === target
            && (!copyController || row.state !== 'created' && row.state !== 'exited'));
        if (input.environment && rows.length === ids?.length && selected.some(row => row.state === 'restarting')) {
            return { ...unknownObservation, readiness: 'not_ready' };
        }
        if (!selected.length || selected.some(row => row.state !== 'running')
            || !copyController && rows.some(row => !['running', 'exited', 'dead'].includes(row.state))) return unknownObservation;
        return { phase: 'running', readiness: selected.every(row => row.health === 'healthy') ? 'ready'
            // A first check that hasn't answered is no outage, unless the engine already had to restart the container itself.
            : selected.some(row => row.health === 'unhealthy' || row.health === 'starting' && row.restartCount) ? 'not_ready' : 'not_reported', endpoint: endpoint(selected), displayName: project };
    };
    const afterControl = async (signal?: AbortSignal) => {
        if (!engineSubscription) return observe(await read(signal));
        await engineSubscription.refresh();
        signal?.throwIfAborted();
        return observe(engineRows);
    };
    const controlExisting = async (operation: 'start' | 'restart', options?: Readonly<{ signal?: AbortSignal }>) => {
        if (!input.environment) throw new PluginError({ code: 'native_service_control_unsupported', message: 'Existing-generation controls require Environment custody' });
        const before = await read(options?.signal);
        if (!before?.length || !ids?.length) throw new PluginError({ code: 'deployment_generation_required', message: 'The admitted service generation is unavailable; deploy or roll back to restore it' });
        const running = before.filter(row => row.state === 'running');
        const selected = copyController ? running.length ? running : [...before].sort((a, b) => (a.replica ?? 0) - (b.replica ?? 0))
            .slice(0, copyController.lastChange().to) : before;
        const result = await run([operation, ...selected.map(row => row.id)], options?.signal);
        if (result.exitCode !== 0) throw new PluginError({ code: 'native_service_control_unconfirmed', message: 'Native service control could not be confirmed' });
        return afterControl(options?.signal);
    };
    const hasCapturedEngine = async (signal?: AbortSignal): Promise<boolean> => {
        signal?.throwIfAborted();
        if (!input.engineId || !launch?.cwd) return false;
        const env = Object.fromEntries(Object.entries(launch.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
        try {
            return (await readNativeComposeEngine({ io: input.io, command: launch.command,
                prefix, cwd: launch.cwd, env, signal })).id === input.engineId;
        } catch (error) {
            if (signal?.aborted) throw error;
            logger.warnLocalFile('[Native Compose] Captured engine read failed', projectActionFailureCauseV1(error, 'native_compose.engine.observe', { allowUnknownErrorCode: false }));
            return false;
        }
    };
    const readRemoval = async (signal?: AbortSignal) => {
        if (!await hasCapturedEngine(signal)) return null;
        try { return await read(signal, 'removal'); }
        catch (error) {
            if (signal?.aborted) throw error;
            logger.warnLocalFile('[Native Compose] Removal observation failed', projectActionFailureCauseV1(error, 'native_compose.removal.observe', { allowUnknownErrorCode: false }));
            return null;
        }
    };
    const prepareServiceLaunch = async (args: readonly string[], options: Readonly<{
        signal?: AbortSignal; environmentOverrides?: Readonly<Record<string, string>>; sensitiveValues?: readonly string[];
        allowIncompleteSecretMasking?: true; action?: Readonly<{ operationId: string; argv: readonly string[] }>;
    }> = {}): Promise<HostServiceCommandLaunch> => {
        const { signal, environmentOverrides, sensitiveValues = [], action } = options;
            signal?.throwIfAborted();
            const rows = await read(signal);
            if (!input.environment || !rows?.length || rows.length !== ids?.length || !input.retainLaunch) {
                throw new PluginError({ code: 'deployment_generation_required', message: 'The admitted service generation is unavailable' });
            }
            let retained: HostServiceCommandLaunch = input.retainLaunch();
            let released: Promise<void> | undefined;
            try {
                signal?.throwIfAborted();
                retained = prepareServiceCommandOutputRedactionForHost(retained,
                    [...Object.values(environmentOverrides ?? {}), ...sensitiveValues], options.allowIncompleteSecretMasking);
                // The retained observer is the finalized original host tuple,
                // not the application overlay. Keep its admitted endpoint.
                const env = retained.env;
                if (!retained.cwd || !engineId || (await readNativeComposeEngine({ io: input.io, command: retained.command,
                    prefix, cwd: retained.cwd, env, signal })).id !== engineId) {
                    throw new PluginError({ code: 'deployment_generation_required', message: 'The admitted service engine is unavailable' });
                }
                const serving = copyController ? rows.filter(row => row.state === 'running') : rows;
                if (!serving.length || serving.some(row => row.state !== 'running')) {
                    throw new PluginError({ code: 'service_not_running', message: 'The admitted service is not running' });
                }
                signal?.throwIfAborted();
                const launch = { ...retained, args,
                    env: { ...env, ...environmentOverrides, COMPOSE_DISABLE_ENV_FILE: '1' }, async release() {
                        return released ??= Promise.resolve().then(() => retained.release());
                    } };
                if (!action) return launch;
                const container = serving.reduce((first, row) => (row.replica ?? Infinity) < (first.replica ?? Infinity) ? row : first);
                return bindDockerServiceCommandForHost(launch, { ...action, prefix, container: container.id });
            } catch (error) { await retained.release(); throw error; }
    };
    const lifecycle: ProjectBuiltinNativeLifecycle = {
        shell: options => prepareServiceLaunch([...prefix, ...input.args, 'exec', '-it', target, '/bin/sh'], options),
        async admitServiceCommand(command, options) {
            if (command.mode !== 'exec') throw new PluginError({ code: 'service_admission_unavailable', message: 'A fresh admitted runtime environment is required for a one-off service command' });
            const args = nativeServiceCommandArgs([...prefix, ...input.args], target, command, Object.keys(options.environmentOverrides ?? {}));
            return admitNativeServiceCommandForHost({ ...options,
                launch: () => prepareServiceLaunch(args, { ...options, action: options.context.operation.kind === 'serviceCommand'
                    ? { operationId: options.context.operation.operationId, argv: command.argv } : undefined }) });
        },
        async prepareStart(options) {
            if (input.environment) throw new PluginError({ code: 'deployment_generation_required', message: 'Environment services use their admitted deployment generation' });
            if (observe(await read(options?.signal)).phase !== 'stopped') throw new Error('native_service_stop_unconfirmed');
            // Retire only an observed stopped generation before admitting its replacement.
            ids = undefined;
            cleared = false;
        },
        markStarted() { starterStarted = true; observedEmpty = false; },
        get redactedValues() { return launch?.secretRedactionLease?.values() ?? []; },
        readLogRedactionLease(containerIds) {
            return !cleared && launch?.secretRedactionLease?.isActive() && ids?.length === containerIds.length
                && ids.every(id => containerIds.includes(id)) ? launch?.secretRedactionLease : undefined;
        },
        async readPublishedLoopbackAddress(targetPort, signal) {
            if (cleared) return null;
            const rows = engineSubscription ? engineRows : await read(signal);
            signal.throwIfAborted();
            if (cleared || !rows) return null;
            return publishedLoopbackAddress(rows.filter(row => row.service === target && row.state === 'running'), targetPort);
        },
        nativeContainers: () => nativeContainers,
        async refreshNativeContainers(options) {
            options?.signal?.throwIfAborted();
            if (cleared) return null;
            if (nativeContainers !== null) return nativeContainers;
            if (engineSubscription) {
                await engineSubscription.refresh();
                options?.signal?.throwIfAborted();
                if (nativeContainers !== null) return nativeContainers;
            }
            const rows = await read(options?.signal);
            options?.signal?.throwIfAborted();
            return rows ? projectNativeContainers(rows) : null;
        },
        async nativeDocker(options) {
            if (cleared || !launch?.cwd || !engineId) throw new PluginError({ code: 'service_unavailable', message: 'The native generation is unavailable' });
            const env = Object.fromEntries(Object.entries(launch.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
            const current = await readNativeComposeEngine({ io: input.io, command: launch.command, prefix,
                cwd: launch.cwd, env, signal: options?.signal });
            if (current.id !== engineId) throw new PluginError({ code: 'service_unavailable', message: 'The native generation engine changed' });
            const streamLaunch = launch;
            const streamPrefix = prefix;
            return { engineId, engineKind: current.kind, engineRootless: current.rootless,
                openStream: (args, signal) => openNativeDockerStream(streamLaunch, streamPrefix, args, signal ?? options?.signal),
                run: (args, signal, inputBytes, options) =>
                    run(args, signal, { ...(inputBytes ? { stdin: inputBytes } : {}),
                        ...(options?.allowTruncatedStdout ? { allowTruncatedStdout: true } : {}) }) };
        },
        nativeInstances() {
            if (!engineId) return undefined;
            const adapter = { pluginId: 'happier.machine.services', localId: 'compose' };
            return [
                { adapter, nativeResourceId: JSON.stringify([engineId, project]) },
                { adapter, nativeResourceId: JSON.stringify([engineId, project, target]) },
            ];
        },
        runtimeFacts: () => runtimeFacts,
        captureAccounting,
        readAccounting: options => accounting.read(options),
        async observe(listener, options) {
            if (!launch?.cwd) throw new Error('native_service_admission_required');
            if (!ids?.length) {
                // Only the first workspace capture discovers its admitted generation.
                const initial = await read(options?.signal);
                if (!ids?.length) { listener(observe(initial)); return { async dispose() {} }; }
            }
            if (!engineId) {
                const env = Object.fromEntries(Object.entries(launch.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
                engineId = await assertNativeComposeAvailable({ io: input.io, command: launch.command, prefix, cwd: launch.cwd, env, signal: options?.signal });
            }
            const subscription = observeDockerEngine(engineId, { ids,
                events: input.io.events ?? openDockerEngineEvents(launch, prefix),
                async inspect(containerIds, signal) {
                    const output = await run(['inspect', '--type', 'container', ...containerIds], signal);
                    // Docker returns an array of the remaining members with exit 1
                    // when an admitted container has gone. That is not engine loss.
                    try { const value: unknown = JSON.parse(output.stdout); return Array.isArray(value) ? value : null; }
                    catch (error) {
                        logger.warnLocalFile('[Native Compose] Engine inspection parse failed', projectActionFailureCauseV1(error, 'native_compose.inspect.parse', { allowUnknownErrorCode: false }));
                        return null;
                    }
                },
                configurationMatches(row) {
                    return record(row) && typeof row.Id === 'string'
                        ? imageProofs.get(row.Id)?.configurationMatches(row.Config, row.HostConfig) : undefined;
                },
                configurationDetails(row) {
                    const lease = launch?.secretRedactionLease;
                    if (!lease?.isActive() || !record(row) || typeof row.Id !== 'string' || !record(row.Config)) return undefined;
                    return projectNativeComposeConfigurationDetails({ nativeResourceId: row.Id, config: row.Config, redact: lease.redact,
                        ...(record(row.HostConfig) && typeof row.HostConfig.NetworkMode === 'string' ? { networkMode: row.HostConfig.NetworkMode } : {}),
                        ...(typeof row.Image === 'string' && /^sha256:[a-f0-9]{64}$/u.test(row.Image) ? { nativeImageId: row.Image } : {}),
                        ...(record(row.NetworkSettings) && record(row.NetworkSettings.Networks)
                            ? { networkNames: Object.keys(row.NetworkSettings.Networks) } : {}) });
                },
                changed(rows) {
                    const parsed = rows ? containers(JSON.stringify(rows), project) : null;
                    if (parsed) observedIds = parsed.map(row => row.id);
                    engineRows = parsed && (parsed.length === ids?.length || input.environment && parsed.length === 0) ? parsed : null;
                    if (engineRows && input.environment && engineRows.some(row => row.service !== target)) engineRows = null;
                    const configuration = input.environment?.facts?.configuration;
                    // A replicated service has been fully up since its newest member started.
                    const serving = copyController ? engineRows?.filter(row => row.state === 'running') : engineRows;
                    const startedAtMs = serving?.length && serving.every(row => row.startedAtMs !== undefined)
                        ? Math.max(...serving.map(row => row.startedAtMs!)) : undefined;
                    const healthSince = serving?.length && serving.every(row => row.healthSince !== undefined)
                        ? Math.max(...serving.map(row => row.healthSince!)) : undefined;
                    const memoryBytes = engineRows && runtimeFacts.accounting?.startedAtMs === startedAtMs
                        ? runtimeFacts.accounting?.memoryBytes : undefined;
                    const ports = engineRows && readNativeComposePorts(engineRows.map(row => row.ports),
                        value => launch?.secretRedactionLease?.redact(value) ?? value);
                    runtimeFacts = { configuration: engineRows && configuration
                        ? ports ? { ...configuration, ports } : null : runtimeFacts.configuration,
                        ...(engineRows ? (engineRows.every(row => row.configurationDetails) ? {
                            configurationDetails: engineRows.map(row => row.configurationDetails!),
                        } : {}) : runtimeFacts.configurationDetails ? { configurationDetails: runtimeFacts.configurationDetails } : {}),
                        ...(input.environment && parsed ? { runningCopies: parsed.filter(row => !row.oneOff && row.state === 'running').length } : {}),
                        ...(copyController ? { lastCopyChange: copyController.lastChange() } : {}),
                        observedAt: engineRows ? Date.now() : runtimeFacts.observedAt,
                        freshness: engineRows ? 'current' : 'unavailable',
                        ...(startedAtMs === undefined && memoryBytes === undefined ? {} : { accounting: {
                            ...(startedAtMs === undefined ? {} : { startedAtMs }), ...(memoryBytes === undefined ? {} : { memoryBytes }) } }),
                        ...(healthSince === undefined ? {} : { healthSince }) };
                    const next = engineRows ? projectNativeContainers(engineRows) : null;
                    if (JSON.stringify(next) !== JSON.stringify(nativeContainers)) {
                        const attribution = (rows: typeof nativeContainers) => rows?.map(({ id, composeProject, service, pid }) => ({ id, composeProject, service, pid })) ?? null;
                        const changed = JSON.stringify(attribution(next)) !== JSON.stringify(attribution(nativeContainers));
                        nativeContainers = next;
                        if (changed) invalidateProcessLaunchDiscovery();
                    }
                    if (!nativeContainers?.length) accounting.cancel();
                    listener(observe(engineRows));
                },
            });
            engineSubscription = subscription;
            const dispose = async () => {
                options?.signal?.removeEventListener('abort', onAbort);
                if (engineSubscription === subscription) {
                    engineSubscription = undefined; engineRows = null;
                    runtimeFacts = { ...runtimeFacts, freshness: 'unavailable' };
                    const hadAttribution = nativeContainers !== null;
                    nativeContainers = null; accounting.cancel();
                    if (hadAttribution) invalidateProcessLaunchDiscovery();
                }
                copyLifetime.abort();
                await subscription.dispose();
                await pendingCopies;
            };
            const onAbort = () => { void dispose().catch(error => {
                logger.warnLocalFile('[Native Compose] Observation disposal failed', projectActionFailureCauseV1(error, 'native_compose.observe.dispose', { allowUnknownErrorCode: false }));
            }); };
            options?.signal?.addEventListener('abort', onAbort, { once: true });
            if (options?.signal?.aborted) { await dispose(); options.signal.throwIfAborted(); }
            await subscription.ready;
            return { dispose };
        },
        async logs(options) {
            const retained = launch;
            const dockerPrefix = prefix;
            const source = { containerIds: ids ?? [], observedIds,
                environment: Boolean(input.environment), redactionLease: retained?.secretRedactionLease, run,
                open(signal?: AbortSignal) {
                    if (!retained?.cwd) throw new PluginError({ code: 'service_unavailable' });
                    return (input.io.openDockerStream ?? openNativeDockerStream)(retained, dockerPrefix, ['system', 'dial-stdio'], signal);
                } };
            return options.kind === 'watch' ? watchNativeComposeLogsForHost(source, options)
                : readNativeComposeLogsForHost(source, options);
        },
        async inspect(options) {
            if (cleared) return stopped;
            if (engineSubscription) {
                if (options?.refresh) await engineSubscription.refresh();
                options?.signal?.throwIfAborted();
                return observe(engineRows);
            }
            try { return observe(await read(options?.signal)); }
            catch (error) {
                if (options?.signal?.aborted) throw error;
                logger.warnLocalFile('[Native Compose] Inspection failed', projectActionFailureCauseV1(error, 'native_compose.inspect', { allowUnknownErrorCode: false }));
                return unknown;
            }
        },
        ...(input.environment ? {
            start: (options?: Readonly<{ signal?: AbortSignal }>) => controlExisting('start', options),
            restart: (options?: Readonly<{ signal?: AbortSignal }>) => controlExisting('restart', options),
            async inspectRemoval(options?: Readonly<{ signal?: AbortSignal }>) {
                const rows = await readRemoval(options?.signal);
                return rows === null ? 'unknown' as const : rows.length ? 'present' as const : 'absent' as const;
            },
            async remove(options?: Readonly<{ signal?: AbortSignal; stageOutput?: ProjectNativeStageOutput }>) {
                options?.signal?.throwIfAborted();
                const current = await readRemoval(options?.signal);
                if (!current) return { status: 'termination_incomplete' as const };
                if (current.length && !await removeWitnessedProjectResources({ ids: current.map(row => row.id), project, services: [target],
                    run: args => run(args, options?.signal, args[0] === 'container' && args[1] === 'rm' && options?.stageOutput
                        ? { stageOutput: options.stageOutput } : undefined) })) return { status: 'termination_incomplete' as const };
                if (!current.length && (await removeUnusedNativeComposeNetworks({ projects: [project],
                    run: args => run(args, options?.signal) })).warning !== null) return { status: 'termination_incomplete' as const };
                if ((await readRemoval(options?.signal))?.length !== 0) {
                    return { status: 'termination_incomplete' as const };
                }
                cleared = true;
                await afterControl(options?.signal);
                return { status: 'stopped' as const };
            },
        } : {}),
        async stop(options) {
            try {
                if (options?.signal?.aborted) options.signal.throwIfAborted();
                if (cleared) return { status: 'stopped' };
                const before = await read(options?.signal);
                if (input.environment && !before?.length) return { status: 'termination_incomplete' };
                if (!before) {
                    // Local identity absence is not an absence witness for a
                    // detached incumbent recovered by a new daemon controller.
                    if (observedEmpty && !ids?.length && !starterStarted) { cleared = true; return { status: 'stopped' }; }
                    return { status: 'termination_incomplete' };
                }
                if (observe(before).phase === 'stopped') return { status: 'stopped' };
                if (!ids?.length) return { status: 'termination_incomplete' };
                const active = copyController ? before.filter(row => row.state === 'running' || row.state === 'restarting') : before;
                const result = await run(['stop', ...active.map(row => row.id)], options?.signal);
                if (result.exitCode !== 0) return { status: 'termination_incomplete' };
                return { status: (await afterControl(options?.signal)).phase === 'stopped' ? 'stopped' : 'termination_incomplete' };
            } catch (error) {
                if (options?.signal?.aborted) throw error;
                logger.warnLocalFile('[Native Compose] Stop failed', projectActionFailureCauseV1(error, 'native_compose.stop', { allowUnknownErrorCode: false }));
                if (observedEmpty && !ids?.length && !starterStarted) { cleared = true; return { status: 'stopped' }; }
                return { status: 'termination_incomplete' };
            }
        },
    };
    /** A service just started has no answer from its own health check yet; the engine settles that check, not a timer here.
     * `justStarted`: the caller started it, which resets the engine's restart count, so any restart since is a crash. */
    const settledHealth = async (options?: Readonly<{ signal?: AbortSignal; justStarted?: boolean }>): Promise<'healthy' | 'unhealthy' | 'unverified' | 'unknown'> => {
        const settled = (observed: readonly Container[] | null) => {
            const rows = copyController ? observed?.filter(row => row.state !== 'created' && row.state !== 'exited') : observed;
            if (!rows?.length) return 'unknown';
            if (rows.some(row => row.state !== 'running' || row.health === 'unhealthy'
                || (options?.justStarted || row.health === 'starting') && row.restartCount)) return 'unhealthy';
            if (rows.some(row => row.health === 'starting')) return null;
            return rows.every(row => row.health === 'healthy') ? 'healthy' : 'unverified';
        };
        const current = settled(await read(options?.signal));
        if (current) return current;
        const answered = Promise.withResolvers<NonNullable<ReturnType<typeof settled>>>();
        // Opening the observation can fail first; the answer then has no reader.
        answered.promise.catch(() => undefined);
        const abort = () => answered.reject(options?.signal?.reason);
        options?.signal?.addEventListener('abort', abort, { once: true });
        // The push only says that something changed; a container that ended or an engine that is gone needs its own read.
        let observation: Awaited<ReturnType<NonNullable<typeof lifecycle.observe>>> | undefined;
        try {
            observation = await lifecycle.observe!(() => {
                void read(options?.signal).then(rows => { const answer = settled(rows); if (answer) answered.resolve(answer); }, answered.reject);
            }, options);
            return await answered.promise;
        } finally {
            options?.signal?.removeEventListener('abort', abort);
            await observation?.dispose().catch(error => {
                logger.warnLocalFile('[Native Compose] Observation disposal failed', projectActionFailureCauseV1(error, 'native_compose.observe.dispose', { allowUnknownErrorCode: false }));
            });
        }
    };
    /** The service keeps crashing and the engine is between two starts, so nothing answers for it now. `inspect` leaves that
     * unknown rather than stopped, because a stop still has to reach it. */
    const keepsRestarting = async (options?: Readonly<{ signal?: AbortSignal }>): Promise<boolean> => {
        const rows = await read(options?.signal);
        return !!rows?.some(row => row.state === 'restarting') && !rows.some(row => row.state === 'running');
    };
    return {
        lifecycle,
        settledHealth,
        keepsRestarting,
        async assertAvailable(signal?: AbortSignal) {
            if (!launch?.cwd) throw new Error('native_service_admission_required');
            const env: Record<string, string> = {};
            for (const [key, value] of Object.entries(launch.env ?? {})) if (value !== undefined) env[key] = value;
            engineId = await assertNativeComposeAvailable({ io: input.io, command: launch.command, prefix, cwd: launch.cwd, env, signal });
        },
        runDatabaseSelection(signal: AbortSignal) {
            if (!launch?.cwd || !project || !target || up < 0 || !engineId) throw composeDatabaseModelError();
            const env = Object.fromEntries(Object.entries(launch.env ?? {}).flatMap(([name, value]) =>
                typeof value === 'string' ? [[name, value]] : []));
            return composeRunDatabaseSelection({ io: input.io, command: launch.command, prefix, cwd: launch.cwd, env }, input.args, signal);
        },
        bindLaunch(value: HostAuthorizedPluginExecLaunch) {
            const args = value.args ?? [];
            if (args.length < input.args.length || args.slice(-input.args.length).some((arg, index) => arg !== input.args[index])) {
                throw new Error('native_service_invocation_invalid');
            }
            launch = value;
            engineId = input.engineId;
            prefix = args.slice(0, args.length - input.args.length);
        },
    };
}

function nativeRefusal(reason: string, step = 'deployment.native', errorCode: string | null = reason,
    effectAttempted?: true, nativeCompose?: DeploymentNativeComposeFailureV1, registryCause?: ActionFailureCauseV1): never {
    const failureCause: ActionFailureCauseV1 = registryCause ?? { phase: `${step}.${reason}`, errorClass: 'Error', errorCode, httpStatus: null };
    let details: { requiredFact: string; remedy: string; nativeCompose: DeploymentNativeComposeFailureV1 } | undefined;
    if (nativeCompose) {
        const { requiredFact, remedy } = projectDeploymentFailureRecoveryV1({ failureCause }, 'native_failed');
        details = { requiredFact, remedy, nativeCompose };
    }
    // Activation cleanup consumes the native reason. The Action and Receipt read the typed cause.
    const cause = effectAttempted || nativeCompose ? {
        ok: false as const, errorCode: 'native_failed', error: 'native_failed', failureCause,
        ...(effectAttempted ? { effectAttempted } : {}),
        ...(details ? { details } : {}),
    } : undefined;
    throw new PluginError({ code: 'native_failed', message: 'Native Compose operation could not be completed', details: { reason },
        failureCause }, cause === undefined ? undefined : { cause });
}

function nativeModel(stdout: string): Record<string, unknown> {
    let value: unknown;
    try { value = JSON.parse(stdout); } catch (error) {
        logger.warnLocalFile('[Native Compose] Configuration parse failed', projectActionFailureCauseV1(error, 'native_compose.configuration.parse', { allowUnknownErrorCode: false }));
        return nativeRefusal('native_compose_configuration_invalid');
    }
    if (!record(value) || !record(value.services)) return nativeRefusal('native_compose_configuration_invalid');
    return value;
}

async function resolveNativeComposeFiles(input: Readonly<Pick<NativeComposeEnvironmentProjectInput, 'source' | 'sourceKind' | 'files' | 'railpack'>>): Promise<readonly string[]> {
    if (input.railpack || input.sourceKind !== 'repository' || input.files.length !== 1
        || input.files[0] !== PROJECT_COMPOSE_FILE_NAMES_V1[0]) return input.files;
    for (const file of PROJECT_COMPOSE_FILE_NAMES_V1) {
        const read = await readProjectDefinitionFileBytes(input.source.rootPath, file);
        if (read.kind === 'read') return [file];
        if (read.kind === 'refused') return input.files;
    }
    return input.files;
}

function createEnvironmentProject(input: Omit<NativeComposeEnvironmentProjectInput, 'envPort'>
    & Readonly<{ envPort?: DeploymentExecEnvPortV1 }>,
    candidate?: Readonly<{ admissionProjectName: string; startFirst?: true }>): NativeComposeEnvironmentProject {
    const nativeOrigin = readDeploymentSourceNativeOriginForHost(input.source);
    const projectName = resolveEnvironmentComposeProjectName({ environmentInstanceId: input.source.environmentInstanceId,
        services: input.services, ...(input.physicalProjectName ? { physicalProjectName: input.physicalProjectName } : {}) });
    const adoptedOrigin = nativeOrigin && nativeOrigin.projectName === projectName && nativeOrigin.dockerEndpoint === input.expectedEngineId
        ? nativeOrigin : undefined;
    const admissionProjectName = candidate?.admissionProjectName ?? projectName;
    let files = [...input.files];
    let filesResolution: Promise<void> | undefined;
    const resolveFiles = () => filesResolution ??= (async () => {
        files = [...await resolveNativeComposeFiles(input)];
    })();
    const profiles = [...(input.profiles ?? [])];
    const selected = [...input.services];
    const copiesPerComputer = new Map<string, DeploymentCopiesPerComputerV1>(input.copiesPerComputer?.map(({ service, copies }) => [service, copies]));
    const health = input.health?.map(value => ({ ...value }));
    const excludedFromHealth = new Set(health?.filter(value => !value.participates).map(value => value.service));
    const images = input.images.map(image => ({ ...image }));
    type RenderCapture = { model: Record<string, unknown>; unresolvedModel: Record<string, unknown>; composeArgs: readonly string[];
        telemetryProjection: readonly NativeComposeTelemetryProjectionFact[];
        runningTargets: ReadonlyMap<string, number>;
        commandService?: string;
        identity: ReturnType<typeof createNativeComposeImageIdentity>;
        localImages: ReadonlyMap<string, Readonly<{ reference: string; config: Record<string, unknown> }>>;
        prepared?: Readonly<{ render: NativeComposeProjectRender; context: MachineNativeEffectContext }> };
    const renderedCaptures = new WeakMap<NativeResticCommandInput['render'], RenderCapture>();
    let lastRendered: NativeComposeProjectRender | undefined;
    let root: string | undefined;
    let closed = false;
    let activation: ReturnType<typeof createNativeComposeActivatedProject> | undefined;
    let runtimePlatform: string | undefined;
    let effectivePlatforms = new Map<string, string>();
    const assertOpen = (signal?: AbortSignal) => {
        if (closed || signal?.aborted) return nativeRefusal('deployment_source_unavailable');
    };
    const assertCurrent = async (signal?: AbortSignal) => {
        assertOpen(signal);
        await input.source.assertCurrent();
        assertOpen(signal);
    };
    const directory = async () => root ??= await mkdtemp(join(input.phase === 'build' && input.executionDirectory
        ? input.executionDirectory : tmpdir(), 'happier-compose-environment-'));
    const removeDirectory = async () => { if (root) { const owned = root; root = undefined; await rm(owned, { recursive: true, force: true }); } };
    const authorizedPrefixes = new WeakMap<HostAuthorizedPluginExecLaunch, Readonly<{
        prefix: readonly string[]; env: Readonly<Record<string, string>> }>>();
    const isBuildCommand = (args: readonly string[]) => args[0] === 'buildx'
        && (args[1] === 'build' || args[1] === 'bake' && !args.includes('--print'));
    const assertMayCreateContainers = () => {
        if (input.existingContainersOnly) throw createActionExecuteFailureError(createDeploymentServingReleaseVariablesRefusalV1());
    };
    const authorize = async (args: readonly string[], signal?: AbortSignal, registry?: NativeComposeRegistryAcquisition | null,
        sourceNormalization = false, deploymentRuntimeProjection?: HostDeploymentRuntimeProjectionV1) => {
        if (input.existingContainersOnly && args[0] === 'compose') {
            // These are owner-authored Compose global option/value pairs.
            let index = 1;
            while (['--project-name', '--project-directory', '--profile', '--file'].includes(args[index] ?? '')) index += 2;
            if (args[index] !== 'config' && args[index] !== 'version') assertMayCreateContainers();
        }
        await assertCurrent(signal);
        const tool = await input.exec.systemTools.resolve({ toolId: 'docker', purpose: 'deployment-native-compose', cwd: input.source.rootPath, ...(signal ? { signal } : {}) });
        if (registry === null && !input.imageAcquisition?.publicRegistryEnvPort) return nativeRefusal('deployment_registry_unavailable');
        // These owner-authored commands consume no application inputs in either
        // phase. One classifier keeps discovery/image inspection on the genuine
        // host tuple; runtime projection is separately consumed below.
        const consumesBuildInputs = input.phase === 'build' && args[0] === 'buildx' && (args[1] === 'bake' || args[1] === 'build');
        const inputFree = sourceNormalization || registry === undefined && args[0] !== 'compose' && !consumesBuildInputs
            || args[0] === 'compose' && args[1] === 'version';
        const attachment = inputFree && !deploymentRuntimeProjection ? undefined : registry === null
            ? await input.imageAcquisition!.publicRegistryEnvPort!.prepare({ source: input.source, phase: 'build' }, signal ? { signal } : undefined)
            : registry
            ? await registry.envPort.prepare({ bindingIdentity: registry.bindingIdentity }, signal ? { signal } : undefined)
            : await (input.envPort ?? nativeRefusal('deployment_input_unavailable')).prepare({ source: input.source, phase: input.phase ?? 'runtime' }, signal ? { signal } : undefined);
        try {
            const admitted = await authorizePluginExecLaunchForHost(input.exec, { executable: tool.executable, args,
                cwd: input.phase === 'build' && input.executionDirectory ? input.executionDirectory : input.source.rootPath,
                ...(attachment ? { deploymentEnv: attachment } : {}) }, {
                    agentIsolation: null,
                    ...(signal ? { signal } : {}), ...(deploymentRuntimeProjection ? { deploymentRuntimeProjection } : {}) });
            // Input-free commands keep the host tuple, without materializing
            // application inputs merely to stream their native output.
            const redaction = input.stageOutput && inputFree && !attachment && !admitted.secretRedactionLease
                ? createProviderRedactionLease({ values: [] }) : undefined;
            const launch = redaction ? Object.freeze({ ...admitted, secretRedactionLease: redaction,
                async release() {
                    try { await admitted.release(); }
                    finally { redaction.close(); }
                },
            }) : admitted;
            authorizedPrefixes.set(launch, {
                prefix: launch.nativeExecutablePrefix ?? launch.args.slice(0, launch.args.length - args.length),
                // The normalization helper pins dotenv with an empty native
                // --env-file. Do not shadow a legitimate application key here.
                env: deploymentRuntimeProjection ? launch.env : { ...launch.env, COMPOSE_DISABLE_ENV_FILE: '1' },
            });
            return launch;
        } catch (error) { attachment?.dispose(); throw error; }
    };
    const runAuthorized = async (launch: HostAuthorizedPluginExecLaunch, signal?: AbortSignal, checkExit = true,
        authority?: NativeComposeEffectAuthority, onPhase?: NativeComposeActivationProgress) => {
        assertOpen(signal);
        if (!launch.cwd) return nativeRefusal('native_compose_cwd_unavailable');
        await launch.recheckInputs?.();
        const tuple = authorizedPrefixes.get(launch) ?? nativeRefusal('native_service_admission_required');
        const stageOutput = authority ? input.stageOutput : undefined;
        const progress = stageOutput && launch.args[tuple.prefix.length] === 'compose'
            ? createNativeComposeProgressOutput(stageOutput.appendRedacted, onPhase) : undefined;
        let output: Awaited<ReturnType<ProjectNativeToolchainIo['run']>>;
        try { output = await input.io.run({ command: launch.command, args: launch.args, cwd: launch.cwd,
            env: tuple.env, ...(launch.stdin ? { stdin: launch.stdin } : {}), ...(signal ? { signal } : {}),
            ...(stageOutput ? { output: {
                redaction: launch.secretRedactionLease ?? nativeRefusal('secret_redaction_unavailable'),
                onChunk: progress?.onChunk ?? stageOutput.appendRedacted,
            } } : {}) }); }
        finally {
            try { progress?.finish(); }
            finally { await launch.retireDeploymentRuntimeFiles?.(); }
        }
        if (authority && input.stageOutput) input.stageOutput.assertWritten();
        assertOpen(signal);
        if (checkExit && output.exitCode !== 0) {
            const args = launch.args.slice(tuple.prefix.length);
            // Docker parses plugin flags itself when Buildx is absent. Keep
            // the closed prerequisite fact, never its private stderr or args.
            if (args[0] === 'buildx' && /unknown command:[^\r\n]*\bbuildx\b|unknown flag: --(?:raw|print|file|allow|metadata-file)\b/iu.test(output.stderr ?? '')) {
                throw new PluginError({ code: 'docker_buildx_not_installed',
                    message: 'Install Docker Buildx on the build machine before deploying', retryable: false });
            }
            const registryInspect = args[0] === 'buildx' && args[1] === 'imagetools' && args[2] === 'inspect';
            const step = args[0] === 'compose'
                ? args.includes('--no-interpolate') || args.includes('--no-consistency')
                    ? 'deployment.native.compose.config' : 'deployment.native.compose'
                : args[0] === 'version' ? 'deployment.native.docker.version'
                : registryInspect ? NATIVE_COMPOSE_REGISTRY_INSPECT_PHASE : 'deployment.native.command';
            const stderr = output.stderr ?? '';
            const socketFailure = readNativeDockerSocketAccessFailure(launch.secretRedactionLease?.redact(stderr) ?? stderr,
                'native_failed', step, authority ? true : undefined);
            const nativeCompose = readNativeComposeCommandFailure(args, output.exitCode, stderr,
                launch.secretRedactionLease?.redact);
            if (socketFailure) {
                throw createActionExecuteFailureError(nativeCompose && args[0] === 'compose'
                    ? { ...socketFailure, details: { ...socketFailure.details, nativeCompose } }
                    : socketFailure);
            }
            const nativeOutput = output.stdout + '\n' + stderr;
            if (isBuildCommand(args)) {
                throw new NativeComposeBakeFailure(output.exitCode, nativeOutput, authority ? true : undefined, nativeCompose);
            }
            const registryReference = registryInspect || args[0] === 'pull' ? args.at(-1) : undefined;
            const registryCause = registryReference ? readNativeComposeRegistryRateLimit(registryReference, nativeOutput) : undefined;
            const cause = registryCause?.errorCode ?? classifyNativeComposeFailure(nativeOutput, registryInspect ? registryReference : undefined);
            return nativeRefusal(cause ?? 'native_compose_command_failed', step, cause,
                // A returned process result proves this admitted native effect ran.
                // Launch errors and read-only native commands remain unknown.
                authority ? true : undefined, nativeCompose, registryCause);
        }
        return output;
    };
    const run = async (args: readonly string[], signal?: AbortSignal, registry?: NativeComposeRegistryAcquisition | null, checkExit = true,
        authority?: NativeComposeEffectAuthority) => {
        const launch = await authorize(args, signal, registry);
        try {
            const output = await runAuthorized(launch, signal, checkExit, authority);
            if (output.exitCode === 0 && isBuildCommand(args)) {
                input.onReferenceAddresses?.(launch.deploymentReferenceAddresses ?? []);
            }
            return output;
        }
        finally { await launch.release(); }
    };
    const composeDirectory = !input.railpack && files[0] ? dirname(resolve(input.source.rootPath, files[0])) : input.source.rootPath;
    const base = ['compose', '--project-name', projectName, '--project-directory', composeDirectory,
        ...profiles.flatMap(profile => ['--profile', profile])];
    const pin = (service: string) => {
        const platform = effectivePlatforms.get(service) ?? runtimePlatform;
        const candidates = images.filter(image => image.service === service
            && (!platform || normalizeNativeComposePlatform(image.platform) === platform));
        if (candidates.length !== 1) return nativeRefusal('deployment_image_unavailable');
        return candidates[0];
    };
    const imageReferences = (service: string) => resolveNativeComposeDeploymentImageReferences({
        environmentInstanceId: input.source.environmentInstanceId, deploymentId: input.source.deploymentId, image: pin(service),
    });
    const localReferences = (service: string) => {
        const image = pin(service);
        const refs = imageReferences(service);
        return [refs.activationRef, refs.ownedTag, image.configDigest, ...(image.registryReference ? [image.registryReference] : [])];
    };
    const inspectStorage = (model: Record<string, unknown>, configs: ReadonlyMap<string, Record<string, unknown>> | undefined,
        requireStateless = candidate?.startFirst) => inspectNativeComposeStorage({
        model, imageConfigs: configs, runtimeMachineCount: input.storage?.runtimeMachineCount ?? 1,
        ...(input.storage?.previewDataVolumes?.length ? { previewData: { projectName, volumes: input.storage.previewDataVolumes,
            namedVolumes: input.storage.namedVolumes } } : {}),
        ...(requireStateless ? { requireStateless: true } : {}),
        isUnchangedManifestSource: path => isDeploymentSourceUnchangedManifestInput(input.source, path),
    });
    const generation = createNativeComposeGenerationProof({ projectName, run: (args, signal) => run(args, signal), pin });
    const nativeGeneration = async (signal?: AbortSignal, snapshot?: Awaited<ReturnType<typeof generation.snapshot>>) =>
        (snapshot ?? await generation.snapshot(signal)).rows.map(row => ({ id: row.Id, restartCount: row.RestartCount }))
            .sort((a, b) => a.id.localeCompare(b.id));
    const automaticServices = new Set([...copiesPerComputer].flatMap(([service, copies]) =>
        typeof copies === 'number' ? [] : [service]));
    const copyFacts = (current: NativeComposeProjectRender) => input.copyFacts
        ? openNativeComposeCopyFacts({ ...input.copyFacts, project: current.projectName, engineId: current.engineId }) : undefined;
    const runningTargets = new WeakMap<object, ReadonlyMap<string, number>>();
    const inspectGeneration = (current: NativeComposeProjectRender, identity: ReturnType<typeof createNativeComposeImageIdentity>, signal?: AbortSignal,
        observation?: Partial<Pick<Parameters<typeof generation.inspect>[0],
            'snapshot' | 'purpose' | 'services' | 'allowReplicaDrift' | 'stoppedServices' | 'healthServices' | 'reboundVolume' | 'automaticServices'>>) =>
        generation.inspect({ services: current.services, healthServices: current.healthServices,
            model: renderedCaptures.get(current)?.model ?? nativeRefusal('deployment_generation_unavailable'),
            proveImage: (reference, image) => identity.prove(reference, image), signal, automaticServices, ...observation });
    const readRemovalInventory = (current: Pick<NativeComposeProjectRender, 'projectName' | 'services'>,
        model: RenderCapture['model'], proof: Awaited<ReturnType<typeof inspectGeneration>>): AdoptedComposeActivationV1 => {
        const namedResources = (resources: unknown, external: boolean) => Object.values(record(resources) ? resources : {})
            .flatMap(definition => record(definition) && typeof definition.name === 'string'
                && (definition.external === true) === external ? [definition.name] : []);
        const externalNetworks = new Set(namedResources(model.networks, true));
        const externalVolumes = namedResources(model.volumes, true);
        const mounted = proof.mountedVolumeNames();
        return {
            projectName: current.projectName,
            containers: current.services.flatMap(service => (proof.serviceNativeIds.get(service) ?? []).map(id => ({ id, service }))),
            networkIds: proof.ownedNetworkIds(new Set(namedResources(model.networks, false).filter(name => !externalNetworks.has(name)))),
            namedVolumes: namedResources(model.volumes, false).filter(name => mounted.has(name) && !externalVolumes.includes(name)),
            externalVolumes,
        };
    };
    const copiesConfigurationRefusal = (service: string, definition: unknown, image?: Readonly<Record<string, unknown>>):
        NativeComposeActivatedServiceFacts['configuration']['copiesUnavailable'] => {
        if (!record(definition)) return undefined;
        if (input.databaseServices?.includes(service)) return 'database';
        return readNativeComposeEndpointCopiesRefusal(definition)
            ?? (hasNativeComposeWritableVolume(definition, image) ? 'writable_volume' : undefined);
    };
    const copiesRefusal = (capture: RenderCapture, service: string) => copiesConfigurationRefusal(service,
        record(capture.model.services) ? capture.model.services[service] : undefined, capture.localImages.get(service)?.config);
    const refuseCopies = (reason: NonNullable<ReturnType<typeof copiesRefusal>>): never => {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_service_copies_unavailable',
            error: 'deployment_service_copies_unavailable', details: { reason } });
    };
    const retainActivation = (current: NativeComposeProjectRender, capture: RenderCapture,
        proof: Awaited<ReturnType<typeof inspectGeneration>>, launch: HostAuthorizedPluginExecLaunch,
        prefix: readonly string[], stopLending?: () => void, durableData?: 'present' | 'absent') => {
        const runNative = (args: readonly string[], signal?: AbortSignal) => input.io.run({
            command: launch.command, args: [...prefix, ...args], cwd: launch.cwd!, env: launch.env, ...(signal ? { signal } : {}) });
        return createNativeComposeActivatedProject({
            current, composeArgs: capture.composeArgs, generation: proof, launch, prefix,
            copiesUnavailable: service => copiesRefusal(capture, service),
            removalInventory: observed => readRemovalInventory(current, capture.model, observed),
            ...(durableData ? { durableData } : {}),
            async release() {
                stopLending?.();
                try { await launch.release(); } finally { await removeDirectory(); }
            },
            async releaseObsoleteNetworks({ context, signal = context.operation.signal }) {
                const retainedNetworkNames = new Set(Object.values(record(capture.model.networks) ? capture.model.networks : {})
                    .flatMap(network => record(network) && typeof network.name === 'string' ? [network.name] : []));
                await machineNativeEffectAdmission.runStage(context, async () => {
                    signal?.throwIfAborted();
                    try {
                        const { warning: reason } = await removeUnusedNativeComposeNetworks({ projects: [projectName], retainedNetworkNames,
                            run: args => runNative(args, signal) });
                        if (reason) logger.warnLocalFile('[Native Compose] Obsolete network cleanup incomplete', { reason });
                    } catch (error) {
                        signal?.throwIfAborted();
                        // Failure to reclaim the losing networks does not invalidate the new workload.
                        logger.warnLocalFile('[Native Compose] Obsolete network cleanup incomplete',
                            projectActionFailureCauseV1(error, 'deployment.native.compose.network_cleanup', { allowUnknownErrorCode: false }));
                    }
                });
            },
            async retire(options, observed) {
                const signal = options.signal ?? options.context.operation.signal;
                await machineNativeEffectAdmission.runStage(options.context, async () => {
                    signal?.throwIfAborted();
                    const ids = current.services.flatMap(service => [...observed.serviceNativeIds.get(service)!]);
                    if (!await removeWitnessedProjectResources({ ids, project: projectName, services: current.services,
                        stopWithNativeGrace: true, run: args => runNative(args, signal) })) return nativeRefusal('deployment_generation_unavailable');
                });
            },
        });
    };
    const projectCopies = async (model: ReturnType<typeof nativeModel>, signal: AbortSignal | undefined, definitionReview: boolean) => {
        if (!record(model.services) || (!definitionReview && input.phase === 'build') || copiesPerComputer.size === 0) return;
        const runningByService = new Map<string, number>();
        if (!definitionReview && input.servingCopies && [...copiesPerComputer.values()].some(value => typeof value !== 'number')) {
            const servingProjectName = input.servingCopies.startFirst
                ? resolveNativeComposeCandidateProjectName(admissionProjectName, input.servingCopies.deploymentId) : admissionProjectName;
            const serving = servingProjectName === projectName ? generation : createNativeComposeGenerationProof({
                projectName: servingProjectName, run: (args, nativeSignal) => run(args, nativeSignal), pin,
            });
            for (const row of (await serving.snapshot(signal)).rows) {
                if (!record(row.State) || row.State.Status !== 'running' || !record(row.Config) || !record(row.Config.Labels)
                    || isNativeComposeOneOff(row.Config.Labels)) continue;
                const service = row.Config.Labels['com.docker.compose.service'];
                if (typeof service === 'string') runningByService.set(service, (runningByService.get(service) ?? 0) + 1);
            }
        }
        const targets = new Map<string, number>();
        for (const [service, preference] of copiesPerComputer) {
            const definition = model.services[service];
            if (!Object.hasOwn(model.services, service) || !record(definition)) continue;
            const wanted = resolveDeploymentCopiesPerComputerV1(preference, runningByService.get(service) ?? 0);
            if (typeof preference !== 'number') targets.set(service, wanted);
            const copies = definitionReview || typeof preference === 'number' ? wanted : preference.most;
            if (record(definition.deploy) && Object.hasOwn(definition.deploy, 'replicas')) {
                definition.deploy.replicas = copies;
                delete definition.scale;
            } else {
                definition.scale = copies;
            }
        }
        runningTargets.set(model, targets);
    };
    const normalize = async (signal?: AbortSignal, definitionReview = false) => {
        await resolveFiles();
        const toolVersion = (await run(['compose', 'version', '--short'], signal)).stdout.trim();
        if (input.railpack) {
            // The source has no Compose file. Only the existing native runtime
            // projection resolves this model against separately admitted bindings.
            const runtimePort = input.railpackBuilds?.find(build =>
                normalizeNativeComposePlatform(build.platform) === runtimePlatform)?.port;
            const model = createNativeRailpackComposeModel({ projectName, sourceRoot: input.source.rootPath, overrides: input.railpack,
                runtimePort, runtimeVariableNames: input.railpackRuntimeVariableNames ?? [] });
            await projectCopies(model, signal, definitionReview);
            const { root, framework, start, port } = input.railpack;
            const digest = `sha256:${createHash('sha256').update(JSON.stringify({ strategy: 'railpack', root, framework, start, port })).digest('hex')}`;
            return { model, configInputDigests: [{ path: projectDeploymentRailpackComposeSelectionV1().path, digest }], toolVersion };
        }
        const configInputDigests: { path: string; digest: string }[] = [];
        for (const file of files) {
            const bytes = await readNativeComposeSourceBytes(input.source.rootPath, file, input.sourceKind);
            configInputDigests.push({ path: file, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` });
            if (input.sourceKind === 'stored') await assertStoredComposeToolSupport(bytes.toString('utf8'), toolVersion);
        }
        // Compose also resolves bare environment entries and environment-backed
        // configs/secrets with --no-interpolate. Normalize with canonical tool
        // inputs only and defer environment-resolving Normalize (which drops
        // unset bare build args); native merge/path/default-context handling stays.
        const launch = await authorize([...base, ...files.flatMap(file => ['--file', resolve(input.source.rootPath, file)]),
            'config', '--format', 'json', '--no-interpolate', '--no-env-resolution', ...(definitionReview ? [] : ['--no-normalize']), ...selected], signal, undefined, true,
            definitionReview || input.phase === 'build' ? undefined : createNativeRuntimeProjectionForHost({ kind: 'source', source: input.source,
                composeArguments: base, sourceFiles: files.map(file => resolve(input.source.rootPath, file)), services: selected,
                io: input.io, assertCurrent: () => assertCurrent(signal) }));
        try {
            const model = nativeModel((await runAuthorized(launch, signal)).stdout);
            await projectCopies(model, signal, definitionReview);
            return { model, configInputDigests, toolVersion };
        } finally { await launch.release(); }
    };
    const imagePreparation = createNativeComposeImagePreparation({ source: input.source, images: input.images, imageAcquisition: input.imageAcquisition, phase: input.phase ?? 'runtime',
        ...(input.railpack ? { railpack: { overrides: input.railpack, runPlanner: input.io.run } } : {}),
        executionDirectory: input.executionDirectory, services: selected, projectName, composeArgs: base, normalize, parseComposeModel: nativeModel,
        directory, assertCurrent, run: (args, signal, checkExit, registry, authority) => run(args, signal, registry, checkExit, authority),
        async withOutput(args, signal, visit, runtimeModel) {
            const launch = await authorize(args, signal, undefined, false,
                input.phase === 'build' || !runtimeModel ? undefined : createNativeRuntimeProjectionForHost({
                    kind: 'configuration', source: input.source, model: runtimeModel,
                    composeArguments: base, services: Object.keys(runtimeModel.services), io: input.io,
                    assertCurrent: () => assertCurrent(signal) }));
            try {
                const output = await runAuthorized(launch, signal);
                if (!launch.secretRedactionLease) return nativeRefusal('secret_redaction_unavailable');
                return await visit(output.stdout, launch.secretRedactionLease.redact);
            } finally { await launch.release(); }
        } });
    const readBuildKeys = async (signal?: AbortSignal): Promise<readonly MachineNativeEffectKey[]> => {
        const launch = await authorize(['info', '--format', '{{json .}}'], signal);
        try {
            const engine = await readNativeComposeEngine({ io: input.io, command: launch.command, prefix: launch.args.slice(0, -3),
                cwd: launch.cwd!, env: { ...launch.env, COMPOSE_DISABLE_ENV_FILE: '1' }, signal });
            return [{ kind: 'composeProject', dockerEndpoint: engine.id, projectName: admissionProjectName }];
        } finally { await launch.release(); }
    };
    const prepareReferenceNetwork = async (current: NativeComposeProjectRender, capture: RenderCapture,
        context?: MachineNativeEffectContext, signal?: AbortSignal): Promise<() => Promise<void>> => {
        if (!input.prepareReferenceContainerNetwork || input.phase === 'build') return async () => {};
        const referenceAddresses = (current.referenceAddresses ?? []).filter(address => address.route?.kind === 'iroh')
            .map(address => address.address);
        const localReferences = (current.referenceAddresses ?? []).filter(address => address.route?.kind === 'local'
            && readNativeComposeReferenceConsumers({ model: capture.model, services: current.services,
                referenceAddresses: [address.address] }).length > 0);
        const consumerServices = capture.telemetryProjection.filter(fact => fact.requiresTelemetryEndpoint).map(fact => fact.service);
        if (!referenceAddresses.length && !consumerServices.length && !localReferences.length) return async () => {};
        const networkInput = { model: capture.model, services: current.services, referenceAddresses, consumerServices };
        const network = readNativeComposeReferenceNetwork(networkInput);
        if (!network && !localReferences.length) return async () => {};
        const docker = await owner.readNativeDocker({ render: current, signal });
        try {
            const networkId = !network ? undefined : context && current.engine.kind === 'native'
                ? await machineNativeEffectAdmission.runStage(context, () => prepareNativeComposeReferenceNetwork({
                    docker, ...networkInput, projectName,
                    sourceRoot: input.source.rootPath, directory: root!,
                    imageReference: imageReferences(current.services[0]!).activationRef, signal }))
                : network.name;
            const prepared = await input.prepareReferenceContainerNetwork({ docker, engine: current.engine,
                ...(networkId ? { networkId } : {}), localReferences, signal });
            if (prepared?.localNetworks.length) attachNativeComposeReferenceNetworks({ model: capture.model,
                unresolvedModel: capture.unresolvedModel, services: current.services,
                referenceAddresses: localReferences, networks: prepared.localNetworks });
            // Keep the native loan through the following attachment preparation.
            return docker.dispose;
        } catch (error) { await docker.dispose(); throw error; }
    };
    const admittedImageEffect = async <T>(context: MachineNativeEffectContext | undefined,
        effect: (authority: NativeComposeEffectAuthority) => Promise<T>) => {
        if (!context) throw new MachineNativeEffectAdmissionError('admission_unavailable');
        return await machineNativeEffectAdmission.runStage(context, () => effect({ context }));
    };
    const render = async (options?: Parameters<NativeComposeEnvironmentProject['render']>[0],
        previous?: NativeComposeProjectRender): Promise<NativeComposeProjectRender> => {
        const signal = options?.signal;
        lastRendered = undefined;
        await assertCurrent(signal);
        runtimePlatform = normalizeNativeComposePlatform((await run(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'], signal)).stdout.trim());
        if (!/^[a-z0-9]+\/[a-z0-9_]+(?:\/[a-zA-Z0-9_.-]+)?$/u.test(runtimePlatform)) return nativeRefusal('deployment_platform_unavailable');
        const engineLaunch = await authorize(['info', '--format', '{{json .}}'], signal);
        let engine: NativeComposeEngineFacts;
        try { engine = await readNativeComposeEngine({ io: input.io, command: engineLaunch.command,
            prefix: engineLaunch.args.slice(0, -3), cwd: engineLaunch.cwd!, env: { ...engineLaunch.env, COMPOSE_DISABLE_ENV_FILE: '1' }, signal }); }
        finally { await engineLaunch.release(); }
        const engineId = engine.id;
        if (input.expectedEngineId !== undefined && engineId !== input.expectedEngineId) return nativeRefusal('native_origin_changed');
        const purpose = options?.purpose;
        const { model: normalized, configInputDigests, toolVersion } = await normalize(signal);
        const composeVariables = nativeComposeSourceVariables(normalized);
        const declaredVolumes = normalized.volumes;
        const missingNamedVolumes: { volume: string; physicalName: string }[] = [];
        // The last binding of a volume is the one in use: a restored backup gives it another physical name.
        const volumeBindings = new Map((input.storage?.namedVolumes ?? []).flatMap(binding =>
            record(declaredVolumes) && Object.hasOwn(declaredVolumes, binding.volume) ? [[binding.volume, binding.physicalName] as const] : []));
        if (record(declaredVolumes) && volumeBindings.size) {
            const listed = await run(['volume', 'ls', '--format', '{{.Name}}'], signal);
            const present = new Set(listed.stdout.split(/\r?\n/u).map(value => value.trim()));
            for (const [volume, physicalName] of volumeBindings) {
                // Compose reports a volume declared without settings (`data:`) as null.
                const declared = record(declaredVolumes[volume]) ? declaredVolumes[volume] : {};
                // External keeps Compose from ever recreating data that is there. A volume that is gone is Compose's to
                // create, unless the file itself says that somebody else provides it.
                const external = declared.external === true || present.has(physicalName);
                declaredVolumes[volume] = external ? { name: physicalName, external: true } : { ...declared, name: physicalName };
                if (!external) missingNamedVolumes.push({ volume, physicalName });
            }
        }
        if (!record(normalized.services)) return nativeRefusal('native_compose_configuration_invalid');
        const sourceServices = Object.keys(normalized.services);
        if (!sourceServices.length || selected.some(service => !record(normalized.services) || !record(normalized.services[service]))) return nativeRefusal('native_target_missing');
        const sourceBuildServices = sourceServices.filter(service => record(normalized.services) && record(normalized.services[service])
            && normalized.services[service].build !== undefined);
        const sourceImages = new Map(Object.entries(normalized.services).flatMap(([service, definition]) =>
            record(definition) && typeof definition.image === 'string' ? [[service, definition.image] as const] : []));
        // Native Compose already expanded extension/anchor fragments. Their
        // unused copies must not demand build values during runtime interpolation.
        for (const key of Object.keys(normalized)) if (key.startsWith('x-')) delete normalized[key];
        // Native Compose resolved includes/merges once. Only phase projection is
        // performed here; no YAML interpretation or placeholder render exists.
        for (const definition of Object.values(normalized.services)) {
            if (!record(definition)) return nativeRefusal('native_compose_configuration_invalid');
            delete definition.build;
            // Platform may be a runtime expression. Resolve the actual native
            // model without a guessed image or build-only image expression,
            // then select the exact receipt pin for that effective platform.
            delete definition.image;
            definition.pull_policy = 'never';
        }
        // Build-only secret declarations cannot demand build-phase values from
        // a runtime attachment after their consuming build sections are removed.
        const runtimeSecrets = new Set(Object.values(normalized.services).flatMap(service => record(service) && Array.isArray(service.secrets)
            ? service.secrets.flatMap(secret => typeof secret === 'string' ? [secret] : record(secret) && typeof secret.source === 'string' ? [secret.source] : []) : []));
        if (record(normalized.secrets)) normalized.secrets = Object.fromEntries(Object.entries(normalized.secrets).filter(([key]) => runtimeSecrets.has(key)));
        normalized.name = projectName;
        const runtimeFile = join(await directory(), 'runtime.compose.json');
        await writeFile(runtimeFile, JSON.stringify(normalized), { mode: 0o600 });
        const composeArgs = [...base, '--file', runtimeFile];
        let telemetryProjection: readonly NativeComposeTelemetryProjectionFact[] = [];
        const actualLaunch = await authorize([...composeArgs, 'config', '--format', 'json', '--no-consistency', ...selected], signal,
            undefined, false, input.phase === 'build' ? undefined : createNativeRuntimeProjectionForHost({ kind: 'configuration', source: input.source,
                model: normalized, composeArguments: base, services: selected, io: input.io,
                bindRuntimeEnvironment: purpose !== 'serviceCommand',
                onTelemetryProjection: facts => { telemetryProjection = facts; },
                assertCurrent: () => assertCurrent(signal) }));
        let model: Record<string, unknown>;
        let review: NativeComposeRuntimeReview;
        let sharedData: NativeComposeSharedDataPlan | undefined;
        try {
            model = nativeModel((await runAuthorized(actualLaunch, signal)).stdout);
            if (!actualLaunch.secretRedactionLease) return nativeRefusal('secret_redaction_unavailable');
            if (!record(model.services)) return nativeRefusal('native_compose_configuration_invalid');
            let storedReleaseRoot: string | undefined;
            let adoptedGeneration: Awaited<ReturnType<typeof generation.snapshot>> | undefined;
            for (const [serviceName, service] of input.sourceKind === 'stored' ? Object.entries(model.services) : []) {
                if (!record(service) || !Array.isArray(service.volumes)) continue;
                for (const mount of service.volumes) {
                    const hostSource = readNativeMountHostSource(mount, model.volumes);
                    if (hostSource === undefined) continue;
                    // The existing native generation proves this bind at its exact service and destination.
                    if (adoptedOrigin && record(mount) && mount.type === 'bind') {
                        adoptedGeneration ??= await generation.snapshot(signal);
                        if (adoptedGeneration.rows.some(row => record(row.Config) && record(row.Config.Labels)
                            && row.Config.Labels['com.docker.compose.service'] === serviceName && Array.isArray(row.Mounts)
                            && row.Mounts.some(native => record(native) && native.Type === 'bind' && native.Source === hostSource
                                && native.Destination === mount.target && native.RW === (mount.read_only !== true)))) continue;
                    }
                    storedReleaseRoot ??= await realpath(input.source.rootPath);
                    let source = resolve(storedReleaseRoot, hostSource);
                    try { source = await realpath(source); } catch (error) { if (!record(error) || error.code !== 'ENOENT') throw error; }
                    const withinRelease = relative(storedReleaseRoot, source);
                    if (isAbsolute(withinRelease) || withinRelease === '..' || withinRelease.startsWith(`..${sep}`)) {
                        throw new PluginError({ code: 'needs_repository', message: 'Move to a repository, then Prepare if needed' });
                    }
                }
            }
            const appEnrollments = projectNativeComposeAppEnrollments(model.services, () => nativeRefusal('native_compose_app_enrollment_invalid'));
            if (input.storage?.sharedData) {
                const nativeBinds = createNativeComposeIncumbentBindReader({ projectName, run: args => run(args, signal),
                    readSourceCustody: input.storage.sharedData.readSourceCustody });
                sharedData = await projectNativeComposeSharedData({ model, source: input.source, unresolvedModel: normalized,
                    storage: input.storage.sharedData,
                    readIncumbentBind: nativeBinds.read, readSeedWriters: nativeBinds.writers });
            }
            const services = Object.keys(model.services);
            if (!services.length || selected.some(service => !record(model.services) || !record(model.services[service]))) return nativeRefusal('native_target_missing');
            if (options?.purpose === 'reviewStartFirst') {
                assertNativeComposeStartFirstConfiguration(model, input.railpack ? new Map() : undefined);
                await inspectStorage(model, undefined, true);
            }
            const buildServices = services.filter(service => sourceBuildServices.includes(service));
            const definitions = model.services;
            const servicePlatforms = services.map(service => {
                const definition = definitions[service];
                if (!record(definition) || definition.platform !== undefined && typeof definition.platform !== 'string') return nativeRefusal('deployment_platform_unavailable');
                const platform = normalizeNativeComposePlatform(typeof definition.platform === 'string' ? definition.platform : runtimePlatform!);
                if (!/^[a-z0-9]+\/[a-z0-9_]+(?:\/[a-zA-Z0-9_.-]+)?$/u.test(platform)
                    || actualLaunch.secretRedactionLease!.redact(platform) !== platform) return nativeRefusal('deployment_platform_unavailable');
                return { service, platform };
            });
            effectivePlatforms = new Map(servicePlatforms.map(({ service, platform }) => [service, platform]));
            const unresolvedImages = services.filter(service => !images.some(image => image.service === service
                && normalizeNativeComposePlatform(image.platform) === effectivePlatforms.get(service)));
            // Native config owns selection and dependency closure. Retain only
            // its selected names in the unresolved phase projection used by up;
            // never persist the resolved model containing runtime secret values.
            const selectedServices = Object.fromEntries(Object.entries(normalized.services).filter(([service]) => services.includes(service)));
            normalized.services = selectedServices;
            for (const [service, definition] of Object.entries(selectedServices)) {
                if (!record(definition)) return nativeRefusal('native_compose_configuration_invalid');
                if (!unresolvedImages.includes(service)) definition.image = imageReferences(service).activationRef;
                else if (sourceImages.has(service)) definition.image = sourceImages.get(service);
            }
            await writeFile(runtimeFile, JSON.stringify(normalized), { mode: 0o600 });
            // Compose also reads the launch's own environment, and sets the first two names itself.
            const suppliedNames = new Set(['PWD', 'COMPOSE_PROJECT_NAME', ...Object.keys(actualLaunch.env ?? {})]);
            review = projectNativeComposeReview(model, input.source.rootPath, actualLaunch.secretRedactionLease.redact,
                { ...composeVariables, withoutDefault: composeVariables.withoutDefault.filter(name => !suppliedNames.has(name)) },
                copiesPerComputer);
            // An image that isn't here yet leaves nothing in the Compose file unread; activation inspects its storage after the pull.
            // Keep this capture's redactor alive through resolved-image storage
            // review; structural service/mount values may contain bound secrets.
            const previousProof = previous && previous.engineId === engineId
                ? renderedCaptures.get(previous)?.identity.readProvenNativeImage : undefined;
            const identity = createNativeComposeImageIdentity({ run: (args, identitySignal, registry, authority) =>
                run(args, identitySignal ?? signal, registry, args[1] !== 'inspect', authority), directory,
                ...(previousProof ? { previousProof } : {}) });
            const localImages = new Map<string, Readonly<{ reference: string; config: Record<string, unknown> }>>();
            let storage: NativeComposeStorageReview | undefined;
            if (input.storage || input.imageAcquisition) {
                const resolvable = services.filter(service => !unresolvedImages.includes(service));
                const located = await mapWithConcurrency(resolvable, 4, async service =>
                    [service, await identity.locate(localReferences(service), pin(service))] as const);
                for (const [service, local] of located) if (local) localImages.set(service, local);
                if (input.storage && localImages.size === services.length) storage = await inspectStorage(model,
                    new Map([...localImages].map(([service, local]) => [service, local.config])));
            }
            await assertCurrent(signal);
            const result: NativeComposeProjectRender = { engineId, engine, projectName, platform: runtimePlatform, services, servicePlatforms, buildServices,
                namedVolumes: record(model.volumes) ? Object.entries(model.volumes).flatMap(([volume, definition]) =>
                    record(definition) && typeof definition.name === 'string' ? [{ volume, physicalName: definition.name }] : []) : [],
                ...(health ? { health } : {}), healthServices: candidate?.startFirst ? services : services.filter(service => !excludedFromHealth.has(service)),
                ...(sharedData ? { sharedData } : {}),
                ...(appEnrollments ? { appEnrollments } : {}),
                environmentInstanceId: input.source.environmentInstanceId, admissionProjectName,
                keys: [{ kind: 'composeProject', dockerEndpoint: engineId, projectName: admissionProjectName }], review,
                ...(actualLaunch.deploymentReferenceAddresses?.length
                    ? { referenceAddresses: actualLaunch.deploymentReferenceAddresses } : {}),
                ...(storage ? { storage: { durableData: storage.durableData, warnings: storage.warnings.map(warning => ({ ...warning,
                    service: actualLaunch.secretRedactionLease!.redact(warning.service),
                    target: actualLaunch.secretRedactionLease!.redact(warning.target) })) } } : {}),
                ...(missingNamedVolumes.length ? { missingNamedVolumes } : {}),
                basis: { manifestFingerprint: input.source.manifestFingerprint, configInputDigests, toolVersion, physicalProjectName: projectName,
                    ...(input.expectedEngineId === undefined ? {} : { nativeGeneration: await nativeGeneration(signal, adoptedGeneration) }) } };
            if (options?.purpose === 'serviceCommand') assertCandidateServiceSupported(model, result, options.service);
            renderedCaptures.set(result, { model, unresolvedModel: structuredClone(normalized), composeArgs, identity, localImages, telemetryProjection,
                runningTargets: runningTargets.get(normalized) ?? new Map(),
                ...(options?.purpose === 'serviceCommand' ? { commandService: options.service } : {}) });
            lastRendered = result;
            return result;
        } finally { await actualLaunch.release(); }
    };
    // This is the existing activation image stage, shared rather than copied
    // into finite run. The candidate factory consumes its exact prepared fact.
    const candidateRefusal = (reason: string): never => { throw new PluginError({ code: 'service_admission_unavailable',
        message: 'The admitted candidate service command is unavailable', details: { reason } }); };
    // P30 §3.2b: a candidate may not silently start dependencies. P41 must
    // produce its explicit dependency stage before this owner can admit them.
    // Current shared-data seeding is activation-only; do not acquire/tag images
    // for a command that cannot yet read its admitted source. This read-only
    // preflight is shared by render and dispatch, not a consumer-side parser.
    const assertCandidateServiceSupported = (model: Record<string, unknown>,
        rendered: Pick<NativeComposeProjectRender, 'services' | 'sharedData'>, service: string) => {
        if (!record(model.services) || !rendered.services.includes(service) || !record(model.services[service]))
            return candidateRefusal('candidate_service_unavailable');
        const definition = model.services[service];
        if (record(definition.depends_on) && Object.keys(definition.depends_on).length
            || Array.isArray(definition.depends_on) && definition.depends_on.length
            || ['network_mode', 'ipc', 'pid'].some(key => typeof definition[key] === 'string'
                && definition[key].startsWith('service:'))
            || Array.isArray(definition.volumes_from) && definition.volumes_from.length
            || Array.isArray(definition.links) && definition.links.length)
            return candidateRefusal('candidate_dependency_identity_unavailable');
        if (rendered.sharedData?.seeds.some(seed => seed.services.includes(service)))
            return candidateRefusal('candidate_shared_data_not_prepared');
    };
    const canReuseRenderedCapture = async (rendered: NativeComposeProjectRender, signal?: AbortSignal) => {
        if (rendered !== lastRendered) return false;
        lastRendered = undefined;
        if (input.expectedEngineId !== undefined) return false;
        await assertCurrent(signal);
        if (input.railpack) return true;
        if (rendered.basis.configInputDigests.length !== files.length) return false;
        for (let index = 0; index < files.length; index++) {
            const file = files[index]!;
            const expected = rendered.basis.configInputDigests[index];
            if (!expected || expected.path !== file) return false;
            const bytes = await readNativeComposeSourceBytes(input.source.rootPath, file, input.sourceKind);
            const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
            if (digest !== expected.digest) return false;
        }
        assertOpen(signal);
        return true;
    };
    const prepareRuntimeRender = async (request: Parameters<NativeComposeEnvironmentProject['activate']>[0]) => {
        assertMayCreateContainers();
        if (activation || !renderedCaptures.has(request.render)) return nativeRefusal('deployment_generation_unavailable');
        const service = renderedCaptures.get(request.render)!.commandService;
        const reused = await canReuseRenderedCapture(request.render, request.signal);
        const current = reused
            ? request.render
            : await render(service === undefined ? (request.signal ? { signal: request.signal } : undefined)
                : { purpose: 'serviceCommand', service, ...(request.signal ? { signal: request.signal } : {}) }, request.render);
        if (!reused && JSON.stringify(current.basis) !== JSON.stringify(request.render.basis)) return nativeRefusal('deployment_input_changed');
        const authority = { context: request.context };
        const capture = renderedCaptures.get(current)!;
        const { identity } = capture;
        for (const service of current.services) pin(service);
        const acquired = new Map(capture.localImages);
        if (input.storage?.sharedData && current.sharedData) await assertNativeComposeSharedDataPaths({
            storage: input.storage.sharedData, paths: current.sharedData.paths });
        request.onPhase?.('pull');
        const acquiredEntries = await mapWithConcurrency(current.services, 4, async service => {
            const image = pin(service);
            const local = await identity.acquire(image, { references: localReferences(service), acquisition: input.imageAcquisition, authority,
                pull: async (registry, reference) => { await run(['image', 'pull', '--platform', image.platform, reference], request.signal, registry, true, authority); } });
            return [service, local] as const;
        });
        for (const [service, local] of acquiredEntries) acquired.set(service, local);
        capture.localImages = acquired;
        const imageConfigs = new Map([...acquired].map(([service, local]) => [service, local.config]));
        for (const service of current.services) {
            const preference = copiesPerComputer.get(service);
            if (preference === undefined || typeof preference === 'number') continue;
            const unavailable = copiesRefusal(capture, service);
            if (unavailable) refuseCopies(unavailable);
        }
        if (candidate?.startFirst) assertNativeComposeStartFirstConfiguration(capture.model, imageConfigs);
        const storage = input.storage || candidate?.startFirst ? await inspectStorage(capture.model, imageConfigs) : undefined;
        await mapWithConcurrency(current.services, 4, async service => {
            const { reference } = acquired.get(service)!;
            const { ownedTag, activationRef } = imageReferences(service);
            await Promise.all([
                run(['image', 'tag', reference, ownedTag], request.signal, undefined, true, authority),
                run(['image', 'tag', reference, activationRef], request.signal, undefined, true, authority),
            ]);
        });
        return { current, capture, identity, authority, storage };
    };
    const owner: NativeComposeEnvironmentProject = {
        async reviewDefinition(options) {
            const { model } = await normalize(options?.signal, true);
            return projectNativeComposeReview(model, input.source.rootPath, value => value, undefined, copiesPerComputer);
        },
        async readNativeDocker(request) {
            if (!renderedCaptures.has(request.render)) return nativeRefusal('deployment_generation_unavailable');
            const launch = await authorize(['info', '--format', '{{json .}}'], request.signal);
            try {
                const tuple = authorizedPrefixes.get(launch) ?? nativeRefusal('native_service_admission_required');
                if (!launch.cwd) return nativeRefusal('native_compose_cwd_unavailable');
                const engine = await readNativeComposeEngine({ io: input.io, command: launch.command,
                    prefix: tuple.prefix, cwd: launch.cwd, env: tuple.env, signal: request.signal });
                if (engine.id !== request.render.engineId) return nativeRefusal('deployment_generation_unavailable');
            } catch (error) { await launch.release(); throw error; }
            const tuple = authorizedPrefixes.get(launch)!;
            const cwd = launch.cwd!;
            return { engineId: request.render.engineId, dispose: async () => { await launch.release(); },
                removeOwnedContainer: retainNativeDockerContainerRemoval({ command: launch.command, prefix: tuple.prefix, cwd, env: tuple.env }),
                openStream: (args, signal) => {
                    const effectiveSignal = signal ?? request.signal;
                    assertOpen(effectiveSignal);
                    return openNativeDockerStream({ ...launch, env: tuple.env }, tuple.prefix, args, effectiveSignal);
                },
                run: async (args, signal, inputBytes, options) => {
                    const effectiveSignal = signal ?? request.signal;
                    assertOpen(effectiveSignal);
                    return input.io.run({ command: launch.command, args: [...tuple.prefix, ...args], cwd, env: tuple.env,
                        ...(effectiveSignal ? { signal: effectiveSignal } : {}), ...(inputBytes ? { stdin: inputBytes } : {}),
                        ...(options?.allowTruncatedStdout ? { allowTruncatedStdout: true } : {}) });
                } };
        },
        async setServiceCopies({ render, context, service, copies: rawPreference, routes, signal = context.operation.signal }) {
            const capture = renderedCaptures.get(render);
            const preference = DeploymentCopiesPerComputerV1Schema.safeParse(rawPreference);
            if (!capture || !preference.success || input.phase === 'build' || input.existingContainersOnly
                || !render.services.includes(service)) return nativeRefusal('deployment_generation_unavailable');
            return machineNativeEffectAdmission.runAdmitted(context, { operation: context.operation, keys: render.keys }, async () => {
                await assertCurrent(signal);
                const automatic = typeof preference.data !== 'number';
                const maximum = typeof preference.data === 'number' ? preference.data : preference.data.most;
                const unavailable = preference.data === 1 ? undefined : copiesRefusal(capture, service);
                if (unavailable) refuseCopies(unavailable);
                const facts = copyFacts(render);
                if (typeof preference.data === 'number') await facts?.update(service);
                const snapshot = await generation.snapshot(signal);
                const current = readNativeComposeCopies(snapshot.rows, service);
                const before = await inspectGeneration(render, capture.identity, signal, {
                    snapshot, purpose: 'retire', allowReplicaDrift: true, services: [service], healthServices: [service],
                    automaticServices: new Set([service]),
                });
                const currentIds = before.numberedIds(service);
                const running = current.filter(copy => copy.state === 'running');
                const previous = automatic ? (await facts?.read())?.find(rule => rule.service === service) : undefined;
                const copies = resolveDeploymentCopiesPerComputerV1(preference.data, running.length || previous?.lastChange.to || current.length);
                const renewRoute = async (proof: typeof before, ids: readonly string[]) => {
                    if (!routes) return;
                    const kept = new Set(ids);
                    const route = await routes.switch({ candidate: {
                        environmentInstanceId: render.environmentInstanceId, engineId: render.engineId,
                        projectName: render.projectName, admissionProjectName: render.admissionProjectName,
                        services: proof.routingServices().filter(row => row.service === service)
                            .map(row => ({ ...row, replicas: row.replicas.filter(replica => kept.has(replica.id)) })),
                    }, signal });
                    if (route.kind !== 'switched') {
                        throw createActionExecuteFailureError({ ok: false, errorCode: route.reason, error: route.reason,
                            ...(route.details !== undefined ? { details: route.details } : {}),
                            ...(route.failureCause ? { failureCause: route.failureCause } : {}) });
                    }
                };
                // Compose retains the lowest numbers. Withdraw routes to copies
                // which will be removed or stopped before either can happen.
                const retainedIds = currentIds.slice(0, maximum);
                const servingIds = new Set(currentIds.slice(0, copies));
                const shrinking = running.some(copy => !servingIds.has(copy.id));
                const keptRunning = running.filter(copy => servingIds.has(copy.id)).map(copy => copy.id);
                if (shrinking) await renewRoute(before, keptRunning);
                const args = ['up', '--detach', '--no-deps', '--no-recreate', '--no-build', '--pull', 'never',
                    '--scale', `${service}=${maximum}`, automatic ? '--no-start' : '--wait', service];
                const releaseNetwork = await prepareReferenceNetwork(render, capture, context, signal);
                let launch: HostAuthorizedPluginExecLaunch;
                try {
                    launch = await authorize([...capture.composeArgs, ...args], signal, undefined, false,
                        createNativeRuntimeProjectionForHost({ kind: 'runtime', source: input.source, model: capture.unresolvedModel,
                            composeArguments: base, services: render.services, commandArguments: args,
                            io: input.io, assertCurrent: () => assertCurrent(signal) }));
                } finally { await releaseNetwork(); }
                try { await runAuthorized(launch, signal, true, { context }); }
                finally {
                    try { await launch.release(); }
                    catch (error) { recordFailureCause(error, 'deployment.native.copies.release'); }
                }
                const reserved = readNativeComposeCopies((await generation.snapshot(signal)).rows, service);
                if (reserved.length !== maximum || retainedIds.some((id, index) => id !== reserved[index]?.id)) {
                    return nativeRefusal('deployment_generation_unavailable');
                }
                const definition = record(capture.model.services) ? capture.model.services[service] : undefined;
                const nativeRun = (args: readonly string[], nativeSignal?: AbortSignal) =>
                    run(args, nativeSignal, undefined, true, { context });
                await reconcileNativeComposeCopyPolicy(reserved, automatic, record(definition) ? readNativeComposeRestartPolicy(definition) : undefined,
                    nativeRun, signal);
                const added = automatic ? reserved.slice(0, copies).filter(copy => copy.state !== 'running').map(copy => copy.id) : [];
                let observed: readonly string[];
                try {
                    const extras = reserved.slice(copies).filter(copy => copy.state === 'running').map(copy => copy.id);
                    if (automatic && extras.length) await nativeRun(['container', 'stop', ...extras], signal);
                    if (added.length) {
                        const observer = await authorize(['ps'], signal);
                        const prefix = authorizedPrefixes.get(observer)?.prefix ?? nativeRefusal('native_service_admission_required');
                        try {
                            await nativeRun(['container', 'start', ...added], signal);
                            await awaitNativeComposeCopies({ ids: added, readiness: 'running_or_healthy', engineId: render.engineId,
                                events: openDockerEngineEvents(observer, prefix), run: nativeRun, signal });
                        } finally { await observer.release(); }
                    }
                    const after = await inspectGeneration(render, capture.identity, signal, {
                        services: [service], healthServices: [service], allowReplicaDrift: true,
                        automaticServices: new Set(automatic ? [service] : []),
                    });
                    observed = after.routingServices()[0]?.replicas.map(replica => replica.id) ?? [];
                    if (observed.length !== copies) return nativeRefusal('deployment_generation_unavailable');
                    if (!shrinking || observed.some((id, index) => id !== keptRunning[index])) await renewRoute(after, observed);
                } catch (error) {
                    if (added.length && !signal?.aborted) {
                        try { await nativeRun(['container', 'stop', ...added], signal); }
                        catch (cleanup) { recordFailureCause(cleanup, 'deployment.native.copies.stop'); }
                    }
                    throw error;
                }
                if (typeof preference.data !== 'number') await facts?.update(service, {
                    service, preference: preference.data,
                    lastChange: { when: Date.now(), from: running.length, to: observed.length, reason: 'reviewed' },
                });
                return observed.length;
            });
        },
        async observeActivated(request) {
            const capture = renderedCaptures.get(request.render);
            if (input.phase === 'build' || !capture) return { kind: 'unknown', reason: 'deployment_generation_unavailable' };
            try {
                await assertCurrent(request.signal);
                const snapshot = await generation.snapshot(request.signal);
                if (!snapshot.ids.length) return { kind: 'absent' };
                const rules = await copyFacts(request.render)?.read();
                const proof = await inspectGeneration(request.render, capture.identity, request.signal, {
                    snapshot, purpose: request.purpose, allowReplicaDrift: true,
                    ...(rules ? { automaticServices: new Set(rules.map(rule => rule.service)) } : {}),
                });
                proof.routingServices(); // Complete native replica/name/network proof before lending the handle.
                if (activation?.isCurrent()) {
                    activation.updateObservation(proof);
                    return { kind: 'active', activation };
                }
                const releaseNetwork = await prepareReferenceNetwork(request.render, capture, undefined, request.signal);
                let launch: HostAuthorizedPluginExecLaunch;
                try { launch = await authorize([...capture.composeArgs, 'config', '--format', 'json'], request.signal,
                    undefined, false, createNativeRuntimeProjectionForHost({ kind: 'configuration', source: input.source,
                        model: capture.unresolvedModel, composeArguments: base, services: request.render.services,
                        io: input.io, assertCurrent: () => assertCurrent(request.signal) })); }
                finally { await releaseNetwork(); }
                try {
                    if (!launch.detachDeploymentEnvironmentForObservation) return nativeRefusal('secret_redaction_unavailable');
                    const prefix = authorizedPrefixes.get(launch)?.prefix ?? nativeRefusal('native_service_admission_required');
                    if (input.existingContainersOnly && record(capture.model.services)) {
                        // Only the native container holds these old values. Add
                        // them to output masking, without lending them to Compose.
                        for (const row of snapshot.rows) {
                            if (!record(row.Config) || !record(row.Config.Labels) || !Array.isArray(row.Config.Env)) continue;
                            const serviceName = row.Config.Labels['com.docker.compose.service'];
                            const service = typeof serviceName === 'string' ? capture.model.services[serviceName] : undefined;
                            if (!record(service) || !record(service.environment)) continue;
                            const environment = service.environment;
                            launch.secretRedactionLease?.add(row.Config.Env.flatMap(entry => {
                                if (typeof entry !== 'string') return [];
                                const index = entry.indexOf('=');
                                const projected = environment[entry.slice(0, index)];
                                return index > 0 && typeof projected === 'string' && projected.includes(NATIVE_COMPOSE_BINDING_LOOKUP)
                                    ? [entry.slice(index + 1)] : [];
                            }));
                        }
                    }
                    activation = retainActivation(request.render, capture, proof, launch.detachDeploymentEnvironmentForObservation(), prefix, undefined, request.render.storage?.durableData);
                    return { kind: 'active', activation };
                } catch (error) { await launch.release(); throw error; }
            } catch (error) {
                if (request.signal?.aborted) throw error;
                const details = record(error) && record(error.details) ? error.details : undefined;
                return recordFailureCause(error, 'service.native.observe_activated', { kind: 'unknown' as const,
                    reason: typeof details?.reason === 'string' ? details.reason : 'deployment_generation_unavailable' });
            }
        },
        async admitResticCommand(request) {
            const capture = renderedCaptures.get(request.render);
            if (input.phase === 'build' || !capture) return candidateRefusal('native_restic_source_unavailable');
            return admitNativeResticCommand(request, { source: input.source, exec: input.exec, io: input.io,
                model: capture.model, identity: capture.identity, assertCurrent: () => assertCurrent(request.signal),
                containerIds: () => {
                    const current = activation;
                    return current ? current.services.flatMap(service => [...current.nativeIdsForService(service)]) : [];
                },
                run: args => run(args, request.signal) });
        },
        async admitVolumeRestoreCommand(request) {
            const stage = await owner.openVolumeRestoreStage({ ...request, operationId: request.context.operation.operationId, mode: 'fresh' });
            return stage.admit(request);
        },
        async openVolumeRestoreStage(request) {
            const capture = renderedCaptures.get(request.render);
            if (input.phase === 'build' || !capture) return candidateRefusal('native_restic_source_unavailable');
            const authority = { context: request.context };
            if (request.mode === 'fresh') {
                const existing = (await run(['volume', 'ls', '--format', '{{.Name}}'], request.signal)).stdout.trim().split('\n').filter(Boolean);
                if (existing.includes(request.physicalName)) return candidateRefusal('native_volume_restore_target_not_fresh');
                await run(buildNativeComposeRestoreVolumeCreateArgs({ name: request.physicalName, operationId: request.operationId,
                    project: request.render.projectName, ...(request.replaces ? { replaces: request.replaces } : {}) }),
                    request.signal, undefined, true, authority);
            } else {
                const rows: unknown = JSON.parse((await run(['volume', 'inspect', request.physicalName], request.signal)).stdout);
                if (!Array.isArray(rows) || rows.length !== 1 || !record(rows[0]) || rows[0].Name !== request.physicalName
                    || !record(rows[0].Labels) || rows[0].Labels['happier.operation'] !== request.operationId)
                    return candidateRefusal('native_volume_restore_target_unavailable');
            }
            const assertUnreferenced = async () => {
                const references = (await run(['ps', '--all', '--no-trunc', '--filter', `volume=${request.physicalName}`,
                    '--format', '{{.ID}}'], request.signal)).stdout.trim();
                if (references) return candidateRefusal('native_volume_restore_target_attached');
            };
            await assertUnreferenced();
            return {
                admit: command => admitNativeResticCommand({ ...command, render: request.render, context: request.context }, {
                    source: input.source, exec: input.exec, io: input.io, model: capture.model, identity: capture.identity,
                    assertCurrent: () => assertCurrent(request.signal),
                    containerIds: () => {
                        const current = activation;
                        return current ? current.services.flatMap(service => [...current.nativeIdsForService(service)]) : [];
                    },
                    targetVolume: request.physicalName, run: args => run(args, request.signal),
                }),
                async dispose() {
                    await assertUnreferenced();
                    await run(['volume', 'rm', request.physicalName], request.signal, undefined, true, authority);
                },
            };
        },
        readReplacedVolumes: request => readNativeComposeReplacedVolumes({ project: request.render.projectName, run: args => run(args, request.signal) }),
        removeReplacedVolume: request => removeNativeComposeReplacedVolume({ name: request.physicalName,
            run: args => run(args, request.signal, undefined, false, { context: request.context }) }),
        async openMysqlRestoreTarget(request) {
            assertMayCreateContainers();
            const { context, render: current, sourceService, family, database, targetName, volumeName, operationId } = request;
            const capture = renderedCaptures.get(current);
            const targetIdentity = ownServerMysqlRestoreIdentity(operationId);
            if (input.phase === 'build' || !capture || !current.services.includes(sourceService)
                || targetName !== targetIdentity.targetName || volumeName !== targetIdentity.volumeName) {
                return candidateRefusal('native_mysql_restore_target_unavailable');
            }
            return await machineNativeEffectAdmission.runStage(context, async () => {
                const signal = context.operation.signal;
                const image = pin(sourceService);
                if (image.configDigest !== request.imageConfigDigest) return candidateRefusal('native_mysql_restore_image_changed');
                if (!isFirstPartyNativeMysqlImage(family, image.registryReference)) return candidateRefusal('native_mysql_restore_image_unavailable');
                // An Engine may retain only the official OCI index alias while
                // having the selected platform manifest and CONFIG locally.
                const indexReference = image.registryReference && image.indexDigest
                    ? `${image.registryReference.split('@')[0]}@${image.indexDigest}` : undefined;
                const located = await capture.identity.locate([
                    ...localReferences(sourceService), ...(indexReference ? [indexReference] : []),
                ], image);
                if (!located) return candidateRefusal('native_mysql_restore_image_unavailable');

                const source = record(capture.unresolvedModel.services) ? capture.unresolvedModel.services[sourceService] : undefined;
                const resolved = record(capture.model.services) ? capture.model.services[sourceService] : undefined;
                const envPrefix = family === 'mysql' ? 'MYSQL' : 'MARIADB';
                const credentialNames = ['USER', 'PASSWORD', 'ROOT_PASSWORD'].map(name => `${envPrefix}_${name}`);
                const authoredEnv = record(source) ? source.environment : undefined;
                const resolvedEnv = record(resolved) ? resolved.environment : undefined;
                if (!record(authoredEnv) || !record(resolvedEnv) || credentialNames.some(name =>
                    !Object.hasOwn(authoredEnv, name) || typeof resolvedEnv[name] !== 'string' || !resolvedEnv[name])) {
                    return candidateRefusal('native_mysql_restore_credentials_unavailable');
                }
                const sourceHealth = record(resolved) && record(resolved.healthcheck) ? resolved.healthcheck : {};
                const healthTiming = Object.fromEntries(['interval', 'timeout', 'retries', 'start_period', 'start_interval']
                    .filter(key => Object.hasOwn(sourceHealth, key)).map(key => [key, sourceHealth[key]]));
                const dataPath = '/var/lib/mysql';
                const model = { name: targetName, services: { [sourceService]: {
                    container_name: targetName, image: located.reference, platform: image.platform, pull_policy: 'never',
                    network_mode: 'none',
                    environment: { ...Object.fromEntries(credentialNames.map(name => [name, authoredEnv[name]])),
                        // Preserve the reviewed capture's schema name. Compose
                        // still expands the credential expressions through P42.
                        [`${envPrefix}_DATABASE`]: database.replaceAll('$', () => '$$') },
                    // MariaDB's DISABLED policy refuses even disabled event DDL.
                    // OFF keeps the scheduler inert without blocking a scoped import.
                    command: ['--event-scheduler=OFF', ...(family === 'mysql' ? ['--disable-log-bin'] : [])],
                    volumes: [{ type: 'volume', source: 'restoreData', target: dataPath, volume: { nocopy: true } }],
                    healthcheck: { ...healthTiming, test: ['CMD', family === 'mysql' ? 'mysqladmin' : 'mariadb-admin',
                        '--protocol=tcp', '--host=127.0.0.1', '--silent', 'ping'] },
                } }, volumes: { restoreData: { name: volumeName, external: true } } };
                const targetGeneration = createNativeComposeGenerationProof({ projectName: targetName, pin: () => image,
                    run: (args, stageSignal) => run(args, stageSignal) });
                if ((await targetGeneration.captureBaseline(signal)).ids.length) return candidateRefusal('native_mysql_restore_target_not_fresh');
                const composeArgs = ['compose', '--project-name', targetName, '--project-directory', composeDirectory];
                const up = ['up', '--wait', '--no-build', '--no-recreate', '--pull', 'never', sourceService];
                let launch = await authorize([...composeArgs, ...up], signal, undefined, false,
                    createNativeRuntimeProjectionForHost({ kind: 'runtime', source: input.source, model, composeArguments: composeArgs,
                        services: [sourceService], commandArguments: up, io: input.io, assertCurrent: () => assertCurrent(signal) }));
                try {
                    const tuple = authorizedPrefixes.get(launch) ?? candidateRefusal('native_mysql_restore_target_unavailable');
                    const engine = await readNativeComposeEngine({ io: input.io, command: launch.command,
                        prefix: tuple.prefix, cwd: launch.cwd!, env: tuple.env, signal });
                    if (engine.id !== current.engineId || !launch.detachDeploymentEnvironmentForObservation) {
                        return candidateRefusal('native_mysql_restore_target_unavailable');
                    }
                    assertServiceOutputRedactionForHost(launch);
                    await owner.openVolumeRestoreStage({ render: current, context, operationId, physicalName: volumeName, mode: 'fresh', signal });
                    // Any failure after up dispatch may leave initialized data.
                    // Keep the exact private names for recovery and never reuse them.
                    await runAuthorized(launch, signal, true, { context });
                    const snapshot = await targetGeneration.snapshot(signal);
                    const row = snapshot.rows[0];
                    if (snapshot.rows.length !== 1 || !row || !record(row.HostConfig) || row.HostConfig.NetworkMode !== 'none'
                        || !Array.isArray(row.Mounts) || row.Mounts.length !== 1 || !record(row.Mounts[0])
                        || row.Mounts[0].Type !== 'volume' || row.Mounts[0].Name !== volumeName
                        || row.Mounts[0].Destination !== dataPath || row.Mounts[0].RW !== true) {
                        return candidateRefusal('native_mysql_restore_target_unavailable');
                    }
                    const proof = await targetGeneration.inspect({ services: [sourceService], healthServices: [sourceService],
                        model, proveImage: (reference, pin) => capture.identity.prove(reference, pin), snapshot, signal,
                    });
                    if (proof.health !== 'healthy') return candidateRefusal('native_mysql_restore_target_unavailable');
                    const review = projectNativeComposeReview(model, input.source.rootPath, launch.secretRedactionLease!.redact);
                    launch = launch.detachDeploymentEnvironmentForObservation();
                    const target = { ...current, projectName: targetName, services: [sourceService], review };
                    const activated = createNativeComposeActivatedProject({
                        current: target, removalInventory: () => readRemovalInventory(target, model, proof),
                        composeArgs, launch, prefix: tuple.prefix, generation: proof, release: async () => { await launch.release(); },
                        async retire() { return candidateRefusal('native_mysql_restore_target_retained'); },
                        copiesUnavailable: () => undefined,
                        async releaseObsoleteNetworks() {},
                    });
                    const id = row.Id;
                    return {
                        admit: argv => admitNativeServiceCommandForHost({ context, signal, async assertCurrent() {
                            if (!activated.isCurrent()) return candidateRefusal('native_mysql_restore_target_unavailable');
                        }, async launch() {
                            const observer = activated.authorizeServiceObserver();
                            return { ...observer, args: [...tuple.prefix, 'exec', '--interactive', id, ...argv] };
                        }, async stopNative() {
                            // A pipe abort must stop the isolated server before
                            // Docker-client teardown can supply an import EOF.
                            const result = await input.io.run({ command: launch.command, args: [...tuple.prefix, 'stop', id],
                                cwd: launch.cwd!, env: launch.env });
                            if (result.exitCode !== 0) return candidateRefusal('native_mysql_restore_stop_unconfirmed');
                        } }),
                        dispose: activated.dispose,
                    };
                } catch (error) {
                    try { await launch.release(); }
                    catch (cleanupError) { recordFailureCause(cleanupError, 'deployment.native.mysql_restore.release'); }
                    throw error;
                }
            });
        },
        async prepareSqliteRuntime(request) {
            const capture = renderedCaptures.get(request.render);
            if (input.phase === 'build' || !capture) return candidateRefusal('native_restic_source_unavailable');
            return admittedImageEffect(request.context, async authority => {
                const signal = request.context.operation.signal;
                const declared = input.sqliteRuntime;
                const availability = readSQLiteRuntimeAvailabilityV1();
                const runtime = availability.ok ? availability.runtime : undefined;
                if (!declared && !availability.ok) return nativeRefusal(availability.code);
                const image = declared?.image ?? (await capture.identity.resolveVariants({ service: 'sqlite',
                    reference: runtime!.image, platforms: [request.render.platform] }, { signal }))[0];
                if (!image) return nativeRefusal('deployment_image_unavailable');
                const acquired = await capture.identity.acquire(image, { references: [image.registryReference ?? image.manifestDigest],
                    acquisition: input.imageAcquisition, purpose: 'operationRuntime', authority,
                    pull: async (registry, reference) => { await run(['pull', '--platform', image.platform, reference], signal, registry, true, authority); } });
                return { image, reference: acquired.reference };
            });
        },
        createVolumeRestoreCandidate(bindings) {
            assertMayCreateContainers();
            if (input.phase === 'build') return nativeRefusal('deployment_runtime_phase_required');
            return createEnvironmentProject({ ...input, storage: { ...input.storage,
                runtimeMachineCount: input.storage?.runtimeMachineCount ?? 1, namedVolumes: bindings } }, { admissionProjectName });
        },
        async prepareResticRuntime(request) {
            const capture = renderedCaptures.get(request.render);
            if (input.phase === 'build' || !capture) return candidateRefusal('native_restic_source_unavailable');
            return admittedImageEffect(request.context, async authority => {
                const signal = request.context.operation.signal;
                const image = readPinnedResticImage(request.render.platform);
                await capture.identity.acquire(image, { references: [image.registryReference], purpose: 'operationRuntime', authority,
                    pull: async (registry, reference) => { await run(['pull', '--platform', image.platform, reference], signal, registry, true, authority); } });
                return image;
            });
        },
        createStartFirstCandidate(options) {
            if (input.phase === 'build') return nativeRefusal('deployment_runtime_phase_required');
            const generationName = resolveNativeComposeCandidateProjectName(admissionProjectName, input.source.deploymentId);
            return createEnvironmentProject({ ...input, physicalProjectName: generationName },
                { admissionProjectName, ...(options?.replacing === false ? {} : { startFirst: true }) });
        },
        async activateStartFirst(request) {
            if (request.target) {
                if (request.target !== activation || !request.target.isCurrent() || !renderedCaptures.has(request.render))
                    return nativeRefusal('deployment_generation_unavailable');
            } else if (!candidate?.startFirst) return nativeRefusal('deployment_generation_unavailable');
            return activateNativeComposeStartFirst(request, value => owner.activate(value));
        },
        async describeBuild(options) { return { ...await imagePreparation.describeBuild(options), keys: await readBuildKeys(options?.signal) }; },
        async prepareImages(options) {
            return options?.build && !options.planOnly
                ? admittedImageEffect(options.context, authority => imagePreparation.prepareImages({ ...options, authority }))
                : imagePreparation.prepareImages(options);
        },
        async exportImages(request) {
            return admittedImageEffect(request.context, authority => imagePreparation.exportImages({ ...request, authority }));
        },
        render,
        async assertReviewedGeneration(current, signal) {
            if (current.basis.nativeGeneration === undefined) return;
            if (JSON.stringify(await nativeGeneration(signal)) !== JSON.stringify(current.basis.nativeGeneration)) {
                throw new PluginError({ code: 'deployment_conflict', message: 'The reviewed native generation has changed' });
            }
        },
        async prepareRuntimeImages(request) {
            if (input.phase === 'build') return nativeRefusal('deployment_runtime_phase_required');
            const prepared = await prepareRuntimeRender(request);
            renderedCaptures.get(request.render)!.prepared = { render: prepared.current, context: request.context };
        },
        async admitServiceCommand(request) {
            const refused = candidateRefusal;
            const { context, service, signal } = request;
            if (input.phase === 'build' || activation || request.command.mode !== 'run') return refused('candidate_command_unavailable');
            const prepared = renderedCaptures.get(request.render)?.prepared;
            if (!prepared || prepared.context !== context) return refused('candidate_images_not_prepared');
            const current = prepared.render;
            const capture = renderedCaptures.get(current) ?? refused('candidate_render_unavailable');
            if (capture.commandService !== service) return refused('candidate_runtime_carrier_unavailable');
            assertCandidateServiceSupported(capture.model, current, service);
            // Bind literal argv before any asynchronous stage; only the P41
            // prepared owner may supply its exact approved migration command.
            const command = { mode: 'run' as const, argv: Object.freeze([...request.command.argv]) };
            const environmentOverrides = request.environmentOverrides ? Object.freeze({ ...request.environmentOverrides }) : undefined;
            const commandArguments = nativeServiceCommandArgs([], service, command);
            const assertCandidateCurrent = async () => {
                await assertCurrent(signal);
                if (activation) return refused('candidate_became_incumbent');
            };
            await assertCandidateCurrent();
            // Candidate image identity is admitted once before dispatch. Its
            // child launch keeps cancellation and the same prepared model.
            await capture.identity.prove(imageReferences(service).activationRef, pin(service));
            return admitNativeServiceCommandForHost({ context,
                ...(signal ? { signal } : {}), assertCurrent: assertCandidateCurrent,
                ...(input.stageOutput ? { onOutput: input.stageOutput.appendRedacted } : {}),
                launch: async () => {
                    const releaseNetwork = await prepareReferenceNetwork(current, capture, context, signal);
                    try { return await authorize(nativeServiceCommandArgs(capture.composeArgs, service, command), signal,
                    undefined, false, createNativeRuntimeProjectionForHost({ kind: 'candidate', source: input.source,
                        model: capture.unresolvedModel, composeArguments: base, service,
                        commandArguments, ...(environmentOverrides ? { environmentOverrides } : {}),
                        io: input.io, assertCurrent: assertCandidateCurrent })); }
                    finally { await releaseNetwork(); }
                } });
        },
        settleNative: input.settleNative,
        async observe(request) {
            if (!renderedCaptures.has(request.render)) return nativeRefusal('deployment_generation_unavailable');
            try {
                const { health } = await inspectGeneration(request.render, renderedCaptures.get(request.render)!.identity, request.signal);
                return { status: 'matching', health };
            } catch (error) {
                if (request.signal?.aborted) throw error;
                const details = record(error) && record(error.details) ? error.details : undefined;
                const reason = details && typeof details.reason === 'string' ? details.reason : undefined;
                const observed = reason === 'deployment_activation_failed' ? { status: 'different' as const, health: 'unhealthy' as const }
                    : reason === 'deployment_generation_unavailable' || reason === 'deployment_image_identity_mismatch'
                        || reason === 'deployment_image_platform_mismatch' || reason === 'deployment_image_manifest_mismatch'
                        ? { status: 'different' as const, health: 'unverified' as const }
                        : { status: 'unknown' as const, health: 'unverified' as const };
                return recordFailureCause(error, 'service.native.observe', observed);
            }
        },
        async activate(request) {
            if (renderedCaptures.get(request.render)?.commandService !== undefined) {
                return nativeRefusal('deployment_activation_requires_regular_render');
            }
            const { current, capture, identity, authority, storage } = await prepareRuntimeRender(request);
            let incumbentQuiesced = false;
            if (input.storage?.sharedData && current.sharedData?.seeds.length) {
                const seedRoot = join(await realpath(input.storage.sharedData.environmentRoot), 'shared');
                const nativeBinds = createNativeComposeIncumbentBindReader({ projectName, run: args => run(args, request.signal),
                    readSourceCustody: input.storage.sharedData.readSourceCustody });
                for (const seed of current.sharedData.seeds) {
                    const observed = await nativeBinds.read('', '', seed.relativePath);
                    if (observed && observed.path !== seed.sourcePath) throw new MachineNativeEffectAdmissionError('plan_changed');
                }
                const quiesce = await nativeBinds.writers(current.sharedData.seeds.flatMap(seed =>
                    [join(seedRoot, seed.relativePath), ...(seed.sourcePath ? [seed.sourcePath] : [])]));
                await request.beforeCommit?.();
                // Quiesce only native services overlapping a pending seed's
                // source or destination, including an existing shared ancestor.
                if (quiesce.length) {
                    await run(['stop', ...quiesce], request.signal, undefined, true, authority);
                    await request.onIncumbentServicesChanged?.(quiesce);
                    incumbentQuiesced = true;
                }
                try {
                    await seedNativeComposeSharedData({ source: input.source, storage: input.storage.sharedData, plan: current.sharedData,
                        assertCurrent: () => assertCurrent(request.signal) });
                } catch (error) {
                    // A known failed seed has not recreated the incumbent. Its
                    // original containers still hold their original mounts.
                    if (quiesce.length && !request.signal?.aborted) {
                        await run(['start', ...quiesce], request.signal, undefined, true, authority);
                        await request.onIncumbentServicesChanged?.([]);
                    }
                    throw error;
                }
            }
            const selectiveHealth = current.healthServices.length !== current.services.length;
            // C11: Compose owns readiness settlement. Keep its native health/exit
            // verdict and the caller's cancellation, without a derived deadline.
            const volumeRebind = request.volumeRebind;
            const runningServices = volumeRebind?.runningServices;
            let reboundVolume: Parameters<typeof generation.inspect>[0]['reboundVolume'];
            if (volumeRebind) {
                const targetsByService = new Map<string, readonly string[]>();
                const modelServices = capture.model.services;
                for (const service of current.services) {
                    const definition = record(modelServices) ? modelServices[service] : undefined;
                    if (!record(definition) || !Array.isArray(definition.volumes)) continue;
                    const targets = definition.volumes.flatMap(mount => record(mount) && mount.type === 'volume'
                        && mount.source === volumeRebind.volume && typeof mount.target === 'string' ? [mount.target] : []);
                    if (targets.length) targetsByService.set(service, targets);
                }
                if (!targetsByService.size) return nativeRefusal('native_target_missing');
                reboundVolume = { physicalName: volumeRebind.physicalName, targetsByService };
            }
            // Compose compares service definitions, so a change to a top-level
            // volume's physical name needs explicit recreation of its consumers.
            const automatic = !volumeRebind && current.services.some(service => automaticServices.has(service));
            const recreateOptions = ['--no-start', '--no-deps', '--force-recreate'];
            const upOptions = volumeRebind ? recreateOptions
                : [...(automatic ? ['--no-start'] : selectiveHealth ? [] : ['--wait']), '--remove-orphans'];
            const upServices = reboundVolume ? [...reboundVolume.targetsByService.keys()] : current.services;
            const upArgs = [...capture.composeArgs, 'up', '--detach', ...upOptions, '--no-build', '--pull', 'never', ...upServices];
            // Capture unchanged native counters before up, not after a crash.
            // The same witnessed ids also delimit first-deploy failure cleanup.
            const preexisting = await generation.captureBaseline(request.signal);
            const previewTargets = request.cleanupOnFailure
                ? input.storage?.previewDataVolumes?.filter(volume => current.services.includes(volume.service)) ?? [] : [];
            const preexistingPreviewVolumes = previewTargets.length ? new Set(await readNativeComposeProjectVolumeNames({
                projects: [projectName], run: args => run(args, request.signal) })) : undefined;
            if (!(input.storage?.sharedData && current.sharedData?.seeds.length)) await request.beforeCommit?.();
            let telemetryProjection: readonly NativeComposeTelemetryProjectionFact[] = [];
            const runtimeProjection = (commandArguments: readonly string[]) => createNativeRuntimeProjectionForHost({
                kind: 'runtime', source: input.source, model: capture.unresolvedModel,
                composeArguments: base, services: current.services, commandArguments,
                onTelemetryProjection: facts => { telemetryProjection = facts; },
                io: input.io, assertCurrent: () => assertCurrent(request.signal) });
            const releaseNetwork = await prepareReferenceNetwork(current, capture, request.context, request.signal);
            let launch: HostAuthorizedPluginExecLaunch;
            try { launch = await authorize(upArgs, request.signal, undefined, false,
                runtimeProjection(upArgs.slice(capture.composeArgs.length))); }
            finally { await releaseNetwork(); }
            let provenServiceIds: ReadonlyMap<string, readonly string[]> | undefined;
            const stopLending = machineNativeEffectAdmission.lendComposeLogMasking(request.context, target => {
                if (target.sourcePath !== input.source.rootPath) return undefined;
                const ids = provenServiceIds?.get(target.composeService);
                if (ids && (ids.length !== target.containerIds.length || !ids.every(id => target.containerIds.includes(id)))) return undefined;
                return { lease: launch.secretRedactionLease, complete: ids !== undefined };
            });
            try {
                if (input.storage?.sharedData && current.sharedData) await assertNativeComposeSharedDataPaths({
                    storage: input.storage.sharedData, paths: current.sharedData.paths });
                if (!volumeRebind) {
                    const failedServices = new Set<string>();
                    for (const row of preexisting.rows) {
                        const labels = record(row.Config) && record(row.Config.Labels) ? row.Config.Labels : {};
                        const service = labels['com.docker.compose.service'];
                        if (typeof service === 'string' && current.services.includes(service) && !isNativeComposeOneOff(labels)
                            && record(row.State) && row.State.Status === 'created' && typeof row.State.Error === 'string'
                            && row.State.Error.length > 0 && typeof row.Image === 'string'
                            && identity.readProvenNativeImage(row.Image, pin(service))) failedServices.add(service);
                    }
                    // Compose must replace a failed container while it can still inherit its anonymous volumes.
                    if (failedServices.size) {
                        const recreateArgs = ['up', '--detach', ...recreateOptions, '--no-build', '--pull', 'never', ...failedServices];
                        const recreate = await authorize([...capture.composeArgs, ...recreateArgs], request.signal,
                            undefined, false, runtimeProjection(recreateArgs));
                        try { await runAuthorized(recreate, request.signal, true, authority); } finally { await recreate.release(); }
                    }
                }
                // Native up can start the candidate before its health wait settles.
                // From this effect onward, the stopped incumbent no longer proves an outage.
                if (incumbentQuiesced) await request.onIncumbentServicesChanged?.([]);
                await runAuthorized(launch, request.signal, true, authority, request.onPhase);
                if (automatic || copiesPerComputer.size > 0) {
                    const snapshot = await generation.snapshot(request.signal);
                    const definitions = record(capture.model.services) ? capture.model.services : {};
                    const copies = (service: string) => readNativeComposeCopies(snapshot.rows, service);
                    const nativeRun = (args: readonly string[], signal?: AbortSignal) => run(args, signal, undefined, true, authority);
                    for (const service of current.services) {
                        const definition = definitions[service];
                        if (record(definition)) await reconcileNativeComposeCopyPolicy(copies(service),
                            automaticServices.has(service), readNativeComposeRestartPolicy(definition), nativeRun, request.signal);
                    }
                    if (automatic) {
                        const targets = capture.runningTargets;
                        for (const [service, wanted] of targets) {
                            const extras = copies(service).slice(wanted).filter(copy => copy.state === 'running').map(copy => copy.id);
                            if (extras.length) await nativeRun(['container', 'stop', ...extras], request.signal);
                        }
                        // The Docker endpoint is retained by an input-free native command.
                        const observer = await authorize(['ps'], request.signal);
                        const prefix = authorizedPrefixes.get(observer)?.prefix ?? nativeRefusal('native_service_admission_required');
                        try { await startNativeComposeProjectCopies({ services: current.services, model: capture.model,
                            healthServices: current.healthServices, completed: nativeComposeCompletedServices(capture.model),
                            ids: copies, wanted: targets, start: async ids => { await nativeRun(['container', 'start', ...ids], request.signal); },
                            wait: (ids, readiness) => awaitNativeComposeCopies({ ids, readiness, engineId: current.engineId,
                                events: openDockerEngineEvents(observer, prefix), run: nativeRun,
                                signal: request.signal }) }); }
                        finally { await observer.release(); }
                    }
                }
                if (runningServices?.length) {
                    // Supported Compose builds expose --wait on up but not start.
                    // Resume the admitted running set without recreating containers
                    // or starting dependencies that were deliberately stopped.
                    const start = async (services: readonly string[]) => {
                        const reservedServices = services.filter(service => automaticServices.has(service));
                        if (reservedServices.length) {
                            const snapshot = await generation.snapshot(request.signal);
                            const copies = (service: string) => readNativeComposeCopies(snapshot.rows, service);
                            const nativeRun = (args: readonly string[], signal?: AbortSignal) => run(args, signal, undefined, true, authority);
                            const observer = await authorize(['ps'], request.signal);
                            const prefix = authorizedPrefixes.get(observer)?.prefix ?? nativeRefusal('native_service_admission_required');
                            try { await startNativeComposeProjectCopies({ services: reservedServices,
                                model: { ...capture.model, services: {} },
                                healthServices: reservedServices.filter(service => current.healthServices.includes(service)),
                                completed: nativeComposeCompletedServices(capture.model), ids: copies, wanted: capture.runningTargets,
                                start: async ids => { await nativeRun(['container', 'start', ...ids], request.signal); },
                                wait: (ids, readiness) => awaitNativeComposeCopies({ ids, readiness, engineId: current.engineId,
                                    events: openDockerEngineEvents(observer, prefix), run: nativeRun, signal: request.signal }) }); }
                            finally { await observer.release(); }
                        }
                        const ordinary = services.filter(service => !automaticServices.has(service));
                        if (!ordinary.length) return;
                        const startArgs = ['up', '--wait', '--no-deps', '--no-recreate', '--no-build', '--pull', 'never', ...ordinary];
                        const launched = await authorize([...capture.composeArgs, ...startArgs], request.signal,
                            undefined, false, runtimeProjection(startArgs));
                        try { await runAuthorized(launched, request.signal, true, authority); } finally { await launched.release(); }
                    };
                    const onVolume = runningServices.filter(service => reboundVolume?.targetsByService.has(service));
                    const clients = runningServices.filter(service => !onVolume.includes(service));
                    if (onVolume.length) await start(onVolume);
                    // The restored volume is judged by its own services. The proof below names a client that didn't come up.
                    if (clients.length) await start(clients).catch(error => {
                        if (request.signal?.aborted) throw error;
                        logger.warnLocalFile('[Native Compose] A service did not start on restored data',
                            projectActionFailureCauseV1(error, 'deployment.native.activate', { allowUnknownErrorCode: false }));
                    });
                }
                input.onReferenceAddresses?.(launch.deploymentReferenceAddresses ?? []);
                input.onTelemetryProjection?.(telemetryProjection);
                request.onPhase?.('health');
                if (selectiveHealth && !runningServices && !automatic) {
                    // Compose 2.39.4 start.go:72-107 waits on every service in
                    // the selected project. up.go:60-67 makes --no-deps select
                    // only participants, after the ordinary dependency start.
                    // Keep every real healthcheck and never remove excluded
                    // containers as orphans or recreate the running generation.
                    const completed = nativeComposeCompletedServices(capture.model);
                    const waiting = current.healthServices.filter(service => !completed.has(service));
                    if (waiting.length) {
                        const command = ['up', '--detach', '--wait', '--no-deps', '--no-recreate',
                            '--no-build', '--pull', 'never', ...waiting];
                        const waitLaunch = await authorize([...capture.composeArgs, ...command], request.signal, undefined, false,
                            runtimeProjection(command));
                        try { await runAuthorized(waitLaunch, request.signal, true, authority); }
                        finally { await waitLaunch.release(); }
                    }
                }
                const proof = await inspectGeneration(current, identity, request.signal, runningServices ? {
                    healthServices: current.healthServices.filter(service => runningServices.includes(service)),
                    stoppedServices: current.services.filter(service => !runningServices.includes(service)), reboundVolume } : undefined);
                const facts = copyFacts(current);
                if (facts && !volumeRebind) {
                    const rules = [...copiesPerComputer].flatMap(([service, preference]): NativeComposeCopyRule[] => {
                        const count = capture.runningTargets.get(service);
                        return typeof preference !== 'number' && count !== undefined
                            ? [{ service, preference, lastChange: { when: Date.now(), from: count, to: count, reason: 'reviewed' } }] : [];
                    });
                    if (rules.length) await facts.replace(rules);
                    else await facts.remove();
                }
                provenServiceIds = proof.serviceNativeIds;
                if (!launch.detachDeploymentEnvironmentForObservation) return nativeRefusal('secret_redaction_unavailable');
                launch = launch.detachDeploymentEnvironmentForObservation();
                const prefix = launch.args.slice(0, launch.args.length - upArgs.length);
                activation = retainActivation(current, capture, proof, launch, prefix, stopLending, storage?.durableData ?? current.storage?.durableData);
                return activation;
            } catch (error) {
                let activationFailure: DeploymentNativeActivationFailureV1 | undefined;
                try {
                    // Recovery can recreate the logical project immediately. Capture
                    // this attempt while its containers and original masking still exist.
                    if (input.stageOutput && !request.signal?.aborted) {
                        try {
                            const snapshot = await generation.snapshot(request.signal);
                            const candidates = snapshot.rows.filter(row => record(row.Config) && record(row.Config.Labels)
                                && row.Config.Labels['com.docker.compose.project.working_dir'] === input.source.rootPath
                                && current.services.includes(String(row.Config.Labels['com.docker.compose.service'])));
                            const exits: Array<DeploymentNativeActivationFailureV1 & { id: string }> = [];
                            for (const row of candidates) {
                                const service = String(record(row.Config) && record(row.Config.Labels)
                                    && row.Config.Labels['com.docker.compose.service']);
                                if (typeof row.Image !== 'string') return nativeRefusal('deployment_generation_unavailable');
                                await identity.prove(row.Image, pin(service));
                                if (record(row.State)) {
                                    // A restart policy leaves the stopped service "restarting" between two starts, then "running" again.
                                    const runsAgain = row.State.Status === 'running' && generation.restarted(row);
                                    const Status = runsAgain ? 'restarted' : row.State.Status;
                                    const ExitCode = runsAgain ? await generation.readPreviousExitCode(row, request.signal) : row.State.ExitCode;
                                    input.stageOutput.appendRedacted('stderr', Buffer.from(`\n${service}: ${String(Status)} (exit ${String(ExitCode ?? 'unknown')})\n`));
                                    if ((Status === 'exited' || Status === 'restarting' || Status === 'restarted') && typeof ExitCode === 'number' && Number.isInteger(ExitCode) && ExitCode > 0) {
                                        exits.push({ id: row.Id, service, exitStatus: ExitCode });
                                    }
                                }
                            }
                            if (candidates.length) {
                                const tuple = authorizedPrefixes.get(launch) ?? nativeRefusal('native_service_admission_required');
                                // A single failing container is the only safe source for a named variable hint.
                                const exit = exits.length === 1 ? exits[0] : undefined;
                                if (exit) activationFailure = { service: exit.service, exitStatus: exit.exitStatus };
                                const logs = await readNativeComposeLogsForHost({ containerIds: candidates.map(row => row.Id),
                                    environment: true, redactionLease: launch.secretRedactionLease,
                                    ...(exit ? { inspectContainerLog: { id: exit.id, read(text) {
                                        const missingVariable = /^([A-Z_][A-Z0-9_]*) is not set[.!]?\r?$/mu.exec(text)?.[1];
                                        if (missingVariable) activationFailure = { service: exit.service, exitStatus: exit.exitStatus, missingVariable };
                                    } } } : {}),
                                    open: signal => (input.io.openDockerStream ?? openNativeDockerStream)({ ...launch, env: tuple.env },
                                        tuple.prefix, ['system', 'dial-stdio'], signal),
                                    run: (args, signal) => input.io.run({ command: launch.command,
                                        args: [...tuple.prefix, ...args], cwd: launch.cwd!, env: tuple.env, signal }),
                                }, { kind: 'read', maxBytes: MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES, signal: request.signal });
                                input.stageOutput.appendRedacted('stderr', Buffer.from(logs.kind === 'page'
                                    ? `\nFailed activation runtime logs${logs.page.truncated ? ' (truncated)' : ''}:\n${logs.page.text}`
                                    : '\nFailed activation runtime logs unavailable\n'));
                            }
                        } catch (captureError) {
                            // Log acquisition must not replace the native failure or
                            // prevent incumbent restoration. Up's stderr is already retained.
                            input.stageOutput.appendRedacted('stderr', Buffer.from('\nFailed activation runtime logs unavailable\n'));
                            logger.warnLocalFile('[Native Compose] Failed activation log capture unavailable',
                                projectActionFailureCauseV1(captureError, 'deployment.logs.capture', { allowUnknownErrorCode: false }));
                        }
                    }
                    // Happier's own readiness refusal carries only its reason; Compose's failure carries a typed cause.
                    const original = parseActionExecuteFailure(error) ?? (isPluginError(error) ? parseActionExecuteFailure(error.cause) ?? {
                        ok: false as const, errorCode: error.code, error: error.code,
                        failureCause: projectActionFailureCauseV1(error, 'deployment.native.activate'),
                    } : null);
                    const command = original && DeploymentFailureRecoveryV1Schema.safeParse(original.details).data?.nativeCompose;
                    const enriched = activationFailure && original?.errorCode === 'native_failed'
                        ? createActionExecuteFailureError({ ...original, details: projectDeploymentFailureRecoveryV1({
                            nativeActivation: activationFailure, ...(command ? { nativeCompose: command } : {}),
                        }, original.errorCode) }) : undefined;
                    if (isPluginError(error) && request.cleanupOnFailure && !request.signal?.aborted && isJsonObject(error.details)) {
                        const reason = error.details.reason;
                        const attemptedNativeEffect = parseActionExecuteFailure(error.cause)?.effectAttempted === true;
                        if (attemptedNativeEffect || reason === 'deployment_activation_failed' || reason === 'native_compose_command_failed') {
                            // The step's log says what was removed. What Docker answers while Happier looks for it names other apps too.
                            const cleanupRun = (args: readonly string[]) => run(args, request.signal, undefined, false,
                                args[0] === 'inspect' || args[0] === 'ps' || args[1] === 'inspect' || args[1] === 'ls' ? undefined : authority);
                            let cleanupFailure: ActionFailureCauseV1 | undefined;
                            try {
                                await input.stageOutput?.beginFailureCleanup?.();
                            } catch (captureError) {
                                logger.warnLocalFile('[Native Compose] Candidate cleanup log capture unavailable',
                                    projectActionFailureCauseV1(captureError, 'deployment.logs.capture', { allowUnknownErrorCode: false }));
                            }
                            try {
                                // The activation owner still has the before-up ids,
                                // the pinned images and the admitted source directory.
                                const snapshot = await generation.snapshot(request.signal);
                                const rows = snapshot.rows.filter(row => !preexisting.ids.includes(row.Id));
                                const expected = new Map<string, string>();
                                for (const row of rows) {
                                    const labels = record(row.Config) && record(row.Config.Labels) ? row.Config.Labels : undefined;
                                    const service = labels?.['com.docker.compose.service'];
                                    if (labels?.['com.docker.compose.project.working_dir'] !== input.source.rootPath
                                        || typeof row.Image !== 'string' || typeof service !== 'string' || !current.services.includes(service)) {
                                        nativeRefusal('deployment_generation_required', 'deployment.native.compose.cleanup', 'deployment_generation_required');
                                    }
                                    await identity.prove(row.Image, pin(service));
                                    expected.set(row.Id, service);
                                }
                                const freshPreviewVolumes = preexistingPreviewVolumes ? selectNativeComposePreviewVolumeNames({
                                    projectName, targets: previewTargets, expected, observations: rows,
                                    ownedNames: await readNativeComposeProjectVolumeNames({ projects: [projectName],
                                        run: args => run(args, request.signal) }),
                                }).filter(name => !preexistingPreviewVolumes.has(name)) : [];
                                const removed = rows.length
                                    ? await removeWitnessedProjectResources({ ids: rows.map(row => row.Id), project: projectName,
                                        services: current.services, run: cleanupRun })
                                    : (await removeUnusedNativeComposeNetworks({ projects: [projectName], run: cleanupRun })).warning === null;
                                if (!removed) nativeRefusal('native_service_control_unconfirmed', 'deployment.native.compose.cleanup',
                                    'native_service_control_unconfirmed');
                                const volumeFailure = await settleNativeComposeVolumeRemoval({ names: freshPreviewVolumes, run: cleanupRun });
                                if (volumeFailure) nativeRefusal(volumeFailure.reason, 'deployment.native.compose.cleanup', volumeFailure.reason);
                            } catch (cleanupError) {
                                cleanupFailure = projectActionFailureCauseV1(cleanupError, 'deployment.native.compose.cleanup');
                            }
                            let nativeImageCleanupWarning: 'image_observation_unavailable' | 'image_removal_failed' | null = null;
                            if (!cleanupFailure && request.cleanupOnFailure === 'abandon-images') {
                                for (const service of current.services) {
                                    try {
                                        nativeImageCleanupWarning = await abandonNativeComposeDeploymentImageReferences(imageReferences(service), cleanupRun)
                                            ?? nativeImageCleanupWarning;
                                    } catch {
                                        nativeImageCleanupWarning = 'image_removal_failed';
                                    }
                                }
                                if (nativeImageCleanupWarning) input.stageOutput?.appendRedacted('stderr',
                                    Buffer.from(`\nCandidate image cleanup failed (${nativeImageCleanupWarning}).\n`));
                            }
                            throw new PluginError({ ...error.data, details: { ...error.details,
                                firstDeployCleanup: cleanupFailure ? 'failed' : 'removed',
                                ...(cleanupFailure ? { cleanupFailure } : {}),
                                ...(nativeImageCleanupWarning ? { nativeImageCleanupWarning } : {}),
                            } }, enriched || error.cause !== undefined ? { cause: enriched ?? error.cause } : undefined);
                        }
                    }
                    if (enriched && isPluginError(error)) throw new PluginError(error.data, { cause: enriched });
                    throw enriched ?? error;
                } finally { stopLending(); await launch.release(); }
            }
        },
        async dispose() {
            if (closed) return;
            closed = true;
            lastRendered = undefined;
            if (activation) await activation.dispose();
            else await removeDirectory();
        },
    };
    return owner;
}
