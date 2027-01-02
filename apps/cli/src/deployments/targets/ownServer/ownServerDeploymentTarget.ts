import type { DeploymentBackupRestoreInputV1, DeploymentBackupRestoreResultV1,
    DeploymentReceiptListInputV1, DeploymentRestoreActivationReferenceV1, DeploymentTransitionInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentRestoreDestinationV1, DeploymentRestoreResultV1 } from '@happier-dev/deployments';
import type { DeploymentBackupManifest, DeploymentPreMigrationBackupV1, DeploymentBackupRestoreCapture } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentBackupActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { DeploymentBackupActionInputV1, DeploymentBackupActionResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { OwnServerRestorePreparationForHost } from './restorePreparation';
import type { ActionExecutorContext, DeploymentTeardownProofV1 } from '@happier-dev/protocol';
import type { DeploymentTransitionResultForHost } from '../../deploymentTransitionResult';
import type { DeploymentChildExecutionProofV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { DeploymentContentV1, DeploymentOwnServerContentV1, DeploymentEnvironmentContentV1, DeploymentEnvironmentDetailV1, DeploymentEnvironmentHeaderV1, DeploymentReceiptDetailV1, DeploymentReceiptHeaderV1, DeploymentSourceIntentV1, DeploymentStateV1, OwnServerDeploymentInputBasisV1, DeploymentMachineResultV1, OwnServerDeploymentImageArchiveV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { StoredCredentials } from '@/persistence';
import type { DeploymentReceiptDispatchV1 } from '@/deployments/createCliDeploymentActionDeps';
import type { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import type { CurrentDomainEdgeObservation } from '@/deployments/healthChecks/currentDomainEdgeObservation';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { prepareEnvironmentSecretBindingsForLaunch } from '@/deployments/secrets/prepareEnvironmentSecretBindingsForLaunch';
import type { DeploymentSourceAdmissionForHost } from './exactCommitRelease';
import type { ProjectNativeToolchainIo } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import type { ProjectNativeDockerPort } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import type { MachineNativeEffectContext, MachineNativeEffectKey } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import type { NativeComposeStartFirstRoutes } from '@/daemon/local/services/launch/nativeComposeStartFirst';
import { createOwnServerDeploymentExecutor } from './ownServerDeploymentExecutor';
import type { OpenedDeploymentEnvironmentDetailV1 } from '../../readEnvironmentForHost';

export type OwnServerDeploymentRequest = Exclude<DeploymentReceiptDispatchV1, { actionId: 'deployments.teardown' }>;
/** Opened only after the stored target source admits the native host target. */
export type OwnServerDeploymentReceipt = Omit<DeploymentReceiptDetailV1, 'content'> & Readonly<{
    content: DeploymentOwnServerContentV1;
}>;
/** Opened by the canonical Action preparation owner before receipt admission. */
export type OwnServerDeploymentReviewRequest = Omit<OwnServerDeploymentRequest, 'receipt'> & Readonly<{
    content: DeploymentContentV1;
    /** This preparation's opened input; never transported to another Machine. */
    environment?: DeploymentEnvironmentDetailV1;
    candidateEnvironmentContent?: DeploymentEnvironmentContentV1;
    /** The selected release this review already opened on this Machine. */
    retainedRollbackReceipt?: OwnServerDeploymentReceipt;
    /** This local review can compare a retry with the receipt it repeats. */
    retryDeploymentId?: string;
}>;
export type OwnServerDeploymentMaterialization = Readonly<
    { kind: 'review'; contentArtifactId: string } | { kind: 'deployment'; deploymentId: string }
    | { kind: 'restoration'; deploymentId: string; sourceDeploymentId: string }
>;
export type OwnServerDeploymentRuntimeRequest = Omit<OwnServerDeploymentRequest, 'receipt' | 'actionId'> & Readonly<{
    actionId: OwnServerDeploymentRequest['actionId'] | DeploymentBackupActionIdV1;
    materialization: OwnServerDeploymentMaterialization;
    executionRole?: 'build' | 'runtime';
}>;
export type OwnServerDeploymentResult = DeploymentTransitionResultForHost;
export type OwnServerDeploymentReview = Readonly<{
    inputBasis: OwnServerDeploymentInputBasisV1;
    reviewedEffect: JsonValue;
    runtimePlatform: string;
    defaultUiConfirmation?: false;
}>;
/** Host-only child references. The receiving transport derives authority from
 * the existing parent operation and opens all content at its canonical reader. */
export type OwnServerDeploymentMemberRequest = Readonly<{
    request: OwnServerDeploymentRequest;
    /** This receiver's opened inputs; never transported to another Machine. */
    admitted?: Readonly<{ environment: DeploymentEnvironmentDetailV1; receipt: OwnServerDeploymentReceipt;
        servingReceipt?: OwnServerDeploymentReceipt | null }>;
    machineId: string;
    installationId: string;
    phase: 'activate' | 'restore' | 'observe' | 'cleanup';
    selectedDeploymentId: string;
}>;
export type OwnServerDeploymentMemberReviewRequest = Readonly<{
    request: OwnServerDeploymentReviewRequest;
    machineId: string;
    installationId: string;
}>;
export type OwnServerDeploymentRetentionRequest = Readonly<{
    request: OwnServerDeploymentRequest; machineId: string; installationId: string;
    settledTargetLinkRevision: number; settledDeploymentRevision: number; activeDeploymentId: string;
    settled?: Readonly<{ environment: DeploymentEnvironmentDetailV1; receipt: DeploymentReceiptDetailV1 }>;
}>;
/** The admitted rollout lends its current-U native result to the ingress owner.
 * Final receipt settlement remains the sole membership commit. */
export type OwnServerDeploymentMemberRouteEnrollmentForHost = Readonly<{
    link: DeploymentTargetLinkHeaderV1;
    signal: AbortSignal;
    reconcileTunnelConnectorsOnly?: true;
}>;
export type OwnServerDeploymentReadContext = Readonly<{
    environmentId: string;
    targetLinkId?: string;
    targetLinkScope?: 'selected';
    context: ActionExecutorContext;
}>;
export type OwnServerDeploymentTransition = OwnServerDeploymentReadContext & Readonly<{
    deploymentId: string;
    /** Admitted receipt identity; the server owns transition revision admission. */
    receiptHeader: DeploymentReceiptHeaderV1;
    expectedRevision: number;
    state: DeploymentStateV1;
    content: DeploymentContentV1;
    teardownProof?: DeploymentTeardownProofV1;
    /** Live Link revision captured by the admitted platform observer before contacting the provider. */
    observedTargetLinkRevision?: number;
    lateNativeEvidence?: true;
}> & Pick<DeploymentTransitionInputV1, 'telemetryMachineId' | 'telemetryTokenHash'>;

/** The installed daemon lends its existing ports; this is not another effect dispatcher. */
export type OwnServerDomainCaddyRequest = Readonly<{
    domain: Pick<import('@happier-dev/protocol/deployments/deploymentDomainV1').DeploymentDomainContentV1, 'hostname' | 'target'>;
    environment: DeploymentEnvironmentContentV1;
    replicas: readonly Readonly<{ containerName: string; networkNames: readonly string[] }>[];
    retainedCaddy?: Extract<import('@happier-dev/cli-common/machineSetup').NativeCaddyObservationResult, { status: 'ready' }>;
    stoppedPublicBindings?: import('@happier-dev/cli-common/machineSetup').NativeCaddySetupInput['publicBindings'];
    privateNetworks: readonly import('@happier-dev/protocol/plugins/contributions/accessProviders').MachinePrivateNetworkObservationV1[];
    /** From `chooseNativeCaddyPublicAddress`. */
    publicAddress: string;
    daemonGroup: string; daemonGroupId: number; rootlessDaemonUsername?: string;
}>;
export type OwnServerDomainCaddyPreparation = Readonly<{
    status: 'ready'; input: import('@happier-dev/cli-common/machineSetup').NativeCaddySetupInput;
    steps: import('@happier-dev/cli-common/machineSetup').MachineRecipeStepV1[];
    ensure(options: Readonly<{
        setup: import('./ownServerDomainNative').DomainNativeSetupForHost;
        context: ActionExecutorContext; actionId: string; installationId: string; dockerEngineId: string;
        run(command: import('@happier-dev/cli-common/machineSetup').MachineSetupNativeCommand):
            Promise<import('@happier-dev/cli-common/machineSetup').MachineSetupNativeCommandResult>;
        signal: AbortSignal;
    }>):
        ReturnType<typeof import('@happier-dev/cli-common/machineSetup').ensureNativeCaddyContainer>;
}> | Readonly<{ status: 'unavailable'; reason: 'required_fact_unavailable' | 'private_scope_unenforceable';
    details?: Readonly<{ requiredFact: string }> }>;
export type OwnServerDeploymentRuntime = Readonly<{
    publishRetainedFolderSnapshot?(input: Readonly<{
        retained: OwnServerDeploymentReceipt;
        history?: AsyncIterable<OwnServerDeploymentReceipt>;
        builder: Readonly<{ machineId: string; installationId: string }>;
        contentArtifactId: string;
        context: ActionExecutorContext;
    }>): Promise<NonNullable<DeploymentOwnServerContentV1['folderSnapshot']>>;
    prepareBackupSourceChoices?(request: Readonly<{
        environment: Pick<DeploymentEnvironmentDetailV1, 'environment' | 'content' | 'targetLinks'>; context: ActionExecutorContext;
    }>): Promise<readonly import('@happier-dev/deployments/contracts/v1').DeploymentBackupSourceV1[]>;
    /** Domain setup borrows the deployed generation's already observed routing facts. */
    prepareDomainCaddy?(input: OwnServerDomainCaddyRequest): OwnServerDomainCaddyPreparation;
    acquireRetention?(request: OwnServerDeploymentRetentionRequest, assertCurrent: () => Promise<void>): Promise<Readonly<{
        exec: ExecService; nativeIo: ProjectNativeToolchainIo; deploymentRoot: string;
        assertCurrent(): Promise<void>; settleNative(): Promise<void>; release(): Promise<void>;
    }>>;
    acquireTeardown?(request: Readonly<{ request: Extract<DeploymentReceiptDispatchV1, { actionId: 'deployments.teardown' }>;
        machineId: string; installationId: string }>, assertCurrent: () => Promise<void>):
        Promise<Awaited<ReturnType<NonNullable<OwnServerDeploymentRuntime['acquireRetention']>>> & Readonly<{
            expectEnvironmentStop(scope: Readonly<{ homeServerIdentityId: string; environmentId: string }>): Promise<() => void>;
            releaseEnvironmentServiceReferences(scope: Readonly<{ homeServerIdentityId: string; environmentId: string }>,
                keys: readonly MachineNativeEffectKey[]): Promise<void>;
            retireEnvironmentObservers(scope: Readonly<{ homeServerIdentityId: string; environmentId: string }>): Promise<void>;
        }>>;
    acquireNativeRead?(request: Readonly<{ machineId: string; installationId: string;
        request: Readonly<{ input: Readonly<{ serverId: string }>; context: ActionExecutorContext }> }>, assertCurrent: () => Promise<void>):
        ReturnType<NonNullable<OwnServerDeploymentRuntime['acquireRetention']>>;
    acquireCandidate?(request: Readonly<{ environmentId: string; targetLinkId: string;
        sourceIntent?: DeploymentSourceIntentV1;
        sha?: string;
        retainedFolderReceipt?: OwnServerDeploymentReceipt;
        stageContent(sourceIntent: DeploymentSourceIntentV1, sourceRepository?: DeploymentOwnServerContentV1['sourceRepository']): Promise<string>;
        context: ActionExecutorContext;
        readReferenceEnvironment?: OwnServerDeploymentTargetHostInput['readEnvironment'];
        readTelemetryCollectorDomain?: OwnServerDeploymentTargetHostInput['readTelemetryCollectorDomain'];
        readPreviewDomain?: OwnServerDeploymentTargetHostInput['readPreviewDomain'] }>, environment: DeploymentEnvironmentDetailV1):
        Promise<OwnServerDeploymentRuntimeAcquisition & Readonly<{ sourceIntent: DeploymentOwnServerContentV1['sourceIntent'] }>>;
    acquire(request: OwnServerDeploymentRuntimeRequest, snapshot: Readonly<{
        environment: DeploymentEnvironmentDetailV1;
        content: DeploymentOwnServerContentV1;
        /** Selected by the retained-serving source owner for a joining deployment. */
        retainedSourceIntent?: DeploymentOwnServerContentV1['sourceIntent'] | null;
        retainedFolderReceipt?: OwnServerDeploymentReceipt;
        retainedFolderHistory?(): AsyncIterable<OwnServerDeploymentReceipt>;
        servingFolderSnapshot?: DeploymentOwnServerContentV1['servingFolderSnapshot'];
        readReferenceEnvironment?: OwnServerDeploymentTargetHostInput['readEnvironment'];
        readTelemetryCollectorDomain?: OwnServerDeploymentTargetHostInput['readTelemetryCollectorDomain'];
        readPreviewDomain?: OwnServerDeploymentTargetHostInput['readPreviewDomain'];
        /** Absent only while reviewing a candidate before receipt acceptance. */
        deployment?: DeploymentReceiptHeaderV1;
        /** Another Account's build takes only a commit published on the Environment's saved ref. */
        requirePublishedCommit?: true;
    }>): Promise<OwnServerDeploymentRuntimeAcquisition>;
}>;
export type OwnServerDeploymentRuntimeAcquisition = Readonly<{
        /** Activated App services reuse ordinary terminal enrollment through native Compose custody. */
        enrollAppServices?(input: Readonly<{
            render: import('@/daemon/local/services/launch/nativeComposeLifecycle').NativeComposeProjectRender;
            project: import('@/daemon/local/services/launch/nativeComposeLifecycle').NativeComposeActivatedProject;
            services: readonly import('@/plugins/runtime/invocation/services/managedServicesOwner').EnvironmentProjectManagedServiceHandle[];
            deployment: DeploymentReceiptHeaderV1;
            nativeContext: MachineNativeEffectContext;
            signal?: AbortSignal;
        }>): Promise<void>;
        prepareReferenceContainerNetwork?: import('@/daemon/local/services/launch/nativeComposeLifecycle').NativeComposeEnvironmentProjectInput['prepareReferenceContainerNetwork'];
        retainServiceReferences?(consumers: readonly Pick<import('@/plugins/runtime/invocation/services/managedServicesOwner').ProjectManagedServiceHandle,
            'retirementSignal' | 'reportDependencyFailure'>[], keys: readonly MachineNativeEffectKey[]): void;
        /** Where the serving release's references point now, for this Machine's review. */
        observeServiceReferences?(applied: readonly import('@happier-dev/protocol/deployments/deploymentReadsV1').DeploymentReferenceAddressV1[]):
            Promise<import('@happier-dev/protocol/deployments/deploymentReadsV1').DeploymentReferenceAddressV1[]>;
        /** Invocation-owned empty cwd; build tools must not discover source .env files. */
        buildExecutionDirectory?: string;
        /** Invocation-owned empty cwd for repository-only backup ops (inventory/verify/prune). */
        backupRepositoryDirectory?: string;
        exec: ExecService;
        nativeIo: ProjectNativeToolchainIo;
        projectManagedServices: Pick<ReturnType<typeof createManagedServicesOwner>, 'superviseProject' | 'listProjectServices' | 'resolveEnvironmentService' | 'machineServiceRows'>;
        currentDomainEdgeObservation?: CurrentDomainEdgeObservation;
        readHealthAlertSource?: PluginRuntimeRegistryLease['registry']['readHealthAlertSource'];
        source: DeploymentSourceAdmissionForHost;
        publishFolderSnapshot?(source: DeploymentSourceMaterializationV1): Promise<NonNullable<DeploymentOwnServerContentV1['folderSnapshot']>>;
        secrets: Omit<Parameters<typeof prepareEnvironmentSecretBindingsForLaunch>[0],
            'environmentId' | 'machineId' | 'installationId' | 'phase' | 'bindings' | 'assertCurrent'>;
        /** Review-only fact. Launch opens the route under the accepted Receipt. */
        deferredTelemetryCollectorMachineId?: string;
        /** Source backup credentials retain their original Environment/installation subjects. */
        acquireCopySourceSecrets?(input: Readonly<{ environmentId: string; environment: DeploymentEnvironmentDetailV1; targetLinkId: string;
            deploymentId: string; actionOperationId: string }>): Promise<import('./ownServerDeploymentHostRuntime').OwnServerSecretLaunchAdmission>;
        /** Reopen captured nonsecret transport without selecting the current backup configuration. */
        openBackupDestination?(configuration: import('@happier-dev/deployments/contracts/v1').DeploymentBackupConfigurationV1,
            options?: Readonly<{ materializeVaultPassword?: boolean }>):
            ReturnType<typeof import('./backupDestination').openDeploymentBackupDestinationForHost>;
        /** Lazy use of this acquisition's captured destination and P42 bindings. */
        preparePreMigrationBackupOperands?(options?: Readonly<{ vaultOperation?: 'read' }>):
            Promise<import('./backupDestination').OwnServerPreMigrationBackupOperandsForHost>;
        prepareBackupRepositoryOperands?(options?: Readonly<{ vaultOperation?: 'read' | 'backup' | 'prune' }>): Promise<import('./backupDestination').OwnServerBackupRepositoryOperandsForHost>;
        prepareBackupRunOperands?(): Promise<import('./backupDestination').OwnServerBackupRepositoryOperandsForHost
            | import('./backupDestination').OwnServerBackupRunOperandsForHost>;
        /** Explicit Source/workspace physical custody witness with the local installed-runtime guard. */
        assertSourceCurrent(): Promise<void>;
        /** Local admitted-runtime cancellation, installation and invocation lifetime. */
        assertCurrent(): Promise<void>;
        copyDeploymentImageArchive?(input: Readonly<{ archive: OwnServerDeploymentImageArchiveV1; signal: AbortSignal;
            assertCurrent(): Promise<void> }>): Promise<import('@/daemon/local/services/launch/nativeComposeImageIdentity').ReceivedNativeComposeImageArchive>;
        /** Physical finite native processes only; never receipt ACK or serving containers. */
        settleNative(): Promise<void>;
        release(): Promise<void>;
}>;

export type OwnServerDeploymentTargetHostInput = Readonly<{
    credentials: StoredCredentials;
    serverId: string;
    serverHttpBaseUrl: string;
    machineId: string;
    readEnvironment(request: OwnServerDeploymentReadContext): Promise<DeploymentEnvironmentDetailV1 & Pick<OpenedDeploymentEnvironmentDetailV1, 'plainContent'>>;
    readTelemetryCollectorPlacement?(machineId: string, context: ActionExecutorContext):
        Promise<import('./domainRouteSelection').TelemetryCollectorPlacement>;
    readTelemetryCollectorDomain?(request: OwnServerDeploymentReadContext & Readonly<{
        targetLinkId: string; collectorMachineId: string; deployment: DeploymentReceiptHeaderV1;
        environmentOwner: DeploymentEnvironmentDetailV1['environment']['owner'];
    }>): Promise<import('./domainRouteSelection').TelemetryCollectorDomainEndpoint>;
    readPreviewDomain?(request: Parameters<typeof import('../../previewDomainForHost').readPreviewDomainForHost>[0]
        & Readonly<{ context: ActionExecutorContext }>): ReturnType<typeof import('../../previewDomainForHost').readPreviewDomainForHost>;
    readExpectedDownDomains?(request: OwnServerDeploymentReadContext & Readonly<{ targetLinkId: string; affectedServices: readonly string[];
        environmentOwner: DeploymentEnvironmentDetailV1['environment']['owner'] }>):
        Promise<readonly import('@happier-dev/protocol/machines/machineDeploymentDomainReferenceV1').MachineDeploymentDomainReferenceV1[] | null>;
    readEnvironmentMetadata?(request: OwnServerDeploymentReadContext): Promise<DeploymentEnvironmentHeaderV1>;
    readRetentionHeaders?(request: OwnServerDeploymentReadContext & Readonly<{ deploymentId: string; targetLinkId: string }>): Promise<Readonly<{
        environment: DeploymentEnvironmentHeaderV1; deployment: DeploymentReceiptHeaderV1; link: DeploymentTargetLinkHeaderV1;
    }>>;
    readReceipt(request: OwnServerDeploymentReadContext & Readonly<{ deploymentId: string;
        nativeIncumbentSource?: DeploymentChildExecutionProofV1['nativeIncumbentSource'] }>): Promise<OwnServerDeploymentReceipt>;
    readBuildHistory?(request: OwnServerDeploymentReadContext & import('../../readReceiptForHost').ReceiptHistoryStopOptions & Readonly<{
        targetLinkId?: string; environment?: DeploymentEnvironmentDetailV1;
        /** Limit server-side history queries to unsettled (`queued`/`running`/`outcome_unknown`) receipts. */
        unsettledOnly?: true;
        /** Range of operation admission times, applied by Home before paging older receipts. */
        requestedAt?: Pick<DeploymentReceiptListInputV1, 'requestedAtFromMs' | 'requestedAtToMs'>;
        /** Archive retirement collects Home's live references from the same pages. */
        liveReferences?: import('../../readReceiptForHost').DeploymentLiveReferencesForHost;
    }>): AsyncIterable<OwnServerDeploymentReceipt>;
    writeTransition(request: OwnServerDeploymentTransition): Promise<OwnServerDeploymentResult>;
    dispatchMember?(request: OwnServerDeploymentMemberRequest): Promise<OwnServerDeploymentResult>;
    enrollMemberRoutes?(request: OwnServerDeploymentRequest,
        input: OwnServerDeploymentMemberRouteEnrollmentForHost): Promise<OwnServerDeploymentResult>;
    reconcileTelemetryDomains?(request: OwnServerDeploymentRequest,
        input: Readonly<{ link: DeploymentTargetLinkHeaderV1; signal: AbortSignal }>): Promise<OwnServerDeploymentResult>;
    dispatchRetention?(request: OwnServerDeploymentRetentionRequest): Promise<OwnServerDeploymentResult>;
    dispatchBuild?(request: OwnServerDeploymentRequest, receiptHeader: DeploymentReceiptHeaderV1): Promise<OwnServerDeploymentResult>;
    reviewMember?(request: OwnServerDeploymentMemberReviewRequest): Promise<OwnServerDeploymentReview>;
    readMemberVersions?(request: OwnServerDeploymentReadContext & Readonly<{
        targetLinkId: string;
        /** A review can claim a serving version only with positive member evidence. */
        confirmedServingOnly?: true;
    }>,
        environment: DeploymentEnvironmentDetailV1): Promise<readonly DeploymentMachineResultV1[]>;
    readStartFirstRoutes?(request: Pick<OwnServerDeploymentRequest, 'context'> & Readonly<{
        input: Pick<OwnServerDeploymentRequest['input'], 'environmentId' | 'targetLinkId'>;
    }>, input: Readonly<{
        docker: ProjectNativeDockerPort; installationId: string; affectedServices: readonly string[];
        environmentOwner: DeploymentEnvironmentDetailV1['environment']['owner'];
        context: MachineNativeEffectContext; signal: AbortSignal;
    }>): Promise<NativeComposeStartFirstRoutes>;
    settlePrivateWorkloadFirewall?(request: OwnServerDeploymentRequest, input: Readonly<{
        environment: DeploymentEnvironmentDetailV1;
        render: import('@/daemon/local/services/launch/nativeComposeLifecycle').NativeComposeProjectRender;
        docker: ProjectNativeDockerPort; installationId: string;
        context: MachineNativeEffectContext; signal: AbortSignal;
    }>): Promise<void>;
    runtime: OwnServerDeploymentRuntime;
    managedPostgresBackup?: import('../managedPostgresBackup').ManagedPostgresBackupPortForHost;
    signal?: AbortSignal;
}>;
export type OwnServerRestoreRequestForHost = Readonly<{
    input: DeploymentBackupRestoreInputV1;
    context: ActionExecutorContext;
    /** Decoded once from the scoped, succeeded prepare Action operation. */
    prepared?: OwnServerRestorePreparationForHost;
    /** Exact preserved volume identities from the scoped failed restore operation. */
    recovery?: Parameters<typeof import('@happier-dev/deployments').recoverDeploymentRestoreV1>[0]['recovery'];
    /** Selected once from the exact scoped, successful backup Action operation. */
    backup?: Readonly<{ manifest: DeploymentBackupManifest;
        capture?: import('@happier-dev/deployments/contracts/v1').DeploymentBackupRestoreCapture;
        /** Carried by the copy's Run rather than read from this daemon's operation store: a pointer, not truth. */
        carried?: true;
        /** The safety backup an earlier restore took: going back to it leaves every copy where it is. */
        fromRestore?: true }>;
    upload?: import('@/transfers/targets/deploymentRestoreUpload').AdmittedDeploymentRestoreUpload;
    /** Prepare lends the admitted native tuple; selector bytes never enter public evidence. */
    reviewNativeSnapshot?(input: Readonly<{
        destination: DeploymentRestoreDestinationV1;
        selection: Readonly<{ prefix: readonly string[]; env: Readonly<Record<string, string>> }>;
    }>): Promise<void>;
}>;
export type OwnServerRestoreResultForHost = (Readonly<{ kind: 'prepared' }> & OwnServerRestorePreparationForHost)
    | (DeploymentRestoreResultV1 & Readonly<{ activation?: DeploymentRestoreActivationReferenceV1 }>)
    | Extract<DeploymentBackupRestoreResultV1, { kind: 'superseded' | 'recoveryRequired' }>;

type OwnServerNativeBackupActionId = Exclude<DeploymentBackupActionIdV1, 'deployments.backups.history'>;
export type OwnServerBackupRequestForHost = {
    [TId in OwnServerNativeBackupActionId]: Readonly<{
        actionId: TId; input: DeploymentBackupActionInputV1<TId>; context: ActionExecutorContext;
    }> & (TId extends 'deployments.backups.inventory' ? Readonly<{
        verificationEvidence?: readonly Readonly<{ backupOperationId: string; manifest: DeploymentBackupManifest;
            capture?: DeploymentBackupRestoreCapture }>[];
    }> : TId extends 'deployments.backups.verify' ? Readonly<{
        manifest: DeploymentBackupManifest; capture?: DeploymentBackupRestoreCapture;
    }>
        : TId extends 'deployments.backups.prune' ? Readonly<{
            verification: Readonly<{ kind: 'verified'; level: 'manifestReadBack' | 'repositoryCheck'; manifest: DeploymentBackupManifest }>;
            protectedSnapshotIds: readonly string[];
        }> : Readonly<Record<never, never>>)
}[OwnServerNativeBackupActionId];

export type OwnServerDeploymentTargetForHost = Readonly<{
    setServiceCopies(job: import('@happier-dev/protocol').DeploymentServiceCopiesChildRpcV1,
        context: ActionExecutorContext): Promise<Readonly<{ running: number } | { checked: true }> | import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteFailure>;
    backup(request: OwnServerBackupRequestForHost): Promise<DeploymentBackupActionResultV1>;
    restore(request: OwnServerRestoreRequestForHost): Promise<OwnServerRestoreResultForHost>;
    review(request: OwnServerDeploymentReviewRequest): Promise<OwnServerDeploymentReview>;
    execute(request: OwnServerDeploymentRequest, openEnvironment?: () => Promise<DeploymentEnvironmentDetailV1>): Promise<OwnServerDeploymentResult>;
    reviewMember(request: OwnServerDeploymentMemberReviewRequest): Promise<OwnServerDeploymentReview>;
    executeMember(request: OwnServerDeploymentMemberRequest): Promise<OwnServerDeploymentResult>;
    retain(request: OwnServerDeploymentRetentionRequest): Promise<OwnServerDeploymentResult>;
}>;

/** The existing Action front door awaits this one target executor through settlement. */
export function createOwnServerDeploymentTargetForHost(input: OwnServerDeploymentTargetHostInput): OwnServerDeploymentTargetForHost {
    return createOwnServerDeploymentExecutor(input);
}
