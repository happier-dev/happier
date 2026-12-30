import type { ArtifactDesignBuildsService } from './artifactDesignBuilds.js';
import type { LocalInferenceService } from './localInference.js';
export type { LocalInferenceModel, LocalInferenceProgress, LocalInferenceRequest, LocalInferenceResult, LocalInferenceService, LocalInferenceStatus } from './localInference.js';
import type { DatabaseTargetsListResultV1, DatabaseWorktreeTargetV1 } from '../database/projections.js';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { PluginMediaSourceSearchInputV1, PluginMediaSourceSearchResultV1,
    PluginMediaSourceAcquireInputV1, PluginMediaSourceAcquireResultV1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import type { GrowthBingObservation, GrowthPlacementDestination, GrowthPlacementRecord, GrowthPlacementResult,
    GrowthPlacementTransfer, GrowthPlacementWriteResult, GrowthRow,
    GrowthIndexNowResult, GrowthIndexNowRetryInput, GrowthSeoCrawlResponse, GrowthSiteEraseResult,
    GrowthSiteRowsSelection, GrowthSpeedInput, GrowthSpeedResult } from '@happier-dev/protocol/growth/growthPlacementV1';
import type { DatabaseEnginesServiceV1 } from '../databaseEngines.js';
/** @moduleRealm daemon */
export type { DeploymentSourceMaterializationRequestV1, DeploymentSourceMaterializationV1, DeploymentSourceMaterializationPortV1, DeploymentTelemetryAssignmentV1, DeploymentTelemetryServiceV1 } from './deployments.js';
import type { DeploymentSourceMaterializationPortV1, DeploymentTelemetryServiceV1 } from './deployments.js';
export type { DeploymentDatabasesServiceV1 } from './deployments.js';
import type { DeploymentDatabasesServiceV1 } from './deployments.js';
import type { PluginOperationAvailability } from '../availability.js';
import type { BackgroundServicesService } from '../backgroundServices.js';
export type { BackgroundServiceDemandHandle, BackgroundServicesService } from '../backgroundServices.js';
import type { ActionsService } from '../actions/service.js';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CanvasEditDecisionInputV1, DocEditDecisionResultV1, PrepareCanvasEditCandidateV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import type { ConnectedAccountsService } from '../connectedAccounts.js';
import type { ComposerContentService } from './composerContent.js';
import type { InteractionsService } from '../interactions.js';
import type { EventsService } from '../events.js';
import type {
    LoggerService,
    SettingsService,
} from './core.js';
import type {
    HttpService,
    FileSystemService,
} from './io.js';
import type { ExecService, DeploymentExecEnvPortV1 } from '../exec.js';
import type { MachineConnectorSecretsService, SecretsService } from '../secrets.js';
export type { SharedSecretAudience, SharedSecretSaveInput, SharedSecretSaveResult } from '../secrets.js';
import type { StorageService } from '../storage.js';
import type { ManagedServices } from '../managed-services/contract.js';
import type { ProvidersService } from '../providers/projections.js';
import type {
    McpService,
    NotificationsService,
    ResourcesService,
} from './resources.js';
import type { SessionsService } from './sessions.js';
import type { TargetedContributionsService } from './targetedContributions.js';
import type { MachineProvisionersService } from './machineProvisioners.js';
import type { HealthChecksService } from '../healthCheckKinds.js';

export type { MachineProvisionersService, MachineProvisionerBootstrapCredentialLeaseV1, MachineProvisionerNativeCredentialHeadersResultV1 } from './machineProvisioners.js';

export type {
    ApprovalQueueListItem,
    ApprovalQueueQuery,
    ApprovalQueueRequest,
    ApprovalQueueRequestResult,
    ApprovalQueueService,
    ApprovalQueueSnapshot,
    ApprovalRequest,
    ApprovalRequestStatus,
    InteractionTerminalStatusV1,
    InteractionTransientApprovalAuthorRequestV1,
    InteractionTransientApprovalResultV1,
    InteractionTransientAuthorQuestionV1,
    InteractionTransientAuthorRequestV1,
    InteractionTransientChoiceSelectionV1,
    InteractionTransientConfirmationAuthorRequestV1,
    InteractionTransientConfirmationResultV1,
    InteractionTransientQuestionAnswerV1,
    InteractionTransientQuestionsAuthorRequestV1,
    InteractionTransientQuestionsResultV1,
    InteractionTransientResultV1,
    InteractionOptions,
    InteractionSeverity,
    InteractionsService,
    PresentationService,
    UiWidget,
} from '../interactions.js';
export type {
    AdmittedTargetedOperationExecutionHandle,
    AdmittedTargetedOperationIdentity,
} from '../actions/admittedTargetedOperation.js';
export type {
    ActionsService,
    PluginActionInputById,
    PluginActionResultById,
    PluginInvocableActionId,
    SessionTranscriptGetExternalShareableInputV1,
    SessionTranscriptGetExternalShareableResultV1,
} from '../actions/service.js';
export type {
    PluginConnectedAccountAuthCompletionResult,
    PluginConnectedAccountAuthFailure,
    PluginConnectedAccountAuthenticationAttempt,
    PluginConnectedAccountAuthenticationContext,
    PluginConnectedAccountAuthenticationModeRuntime,
    PluginConnectedAccountBindingEvent,
    PluginConnectedAccountBindingSummary,
    PluginConnectedAccountCommonRuntime,
    PluginConnectedAccountConnectedResult,
    PluginConnectedAccountCredentialStore,
    PluginConnectedAccountDeviceBeginResult,
    PluginConnectedAccountDevicePollResult,
    PluginConnectedAccountHealthResult,
    PluginConnectedAccountManualCompletion,
    PluginConnectedAccountMaterialization,
    PluginConnectedAccountMaterializationOptions,
    PluginConnectedAccountMaterializationRequest,
    PluginConnectedAccountMutationContext,
    PluginConnectedAccountOAuthBeginRequest,
    PluginConnectedAccountOAuthBeginResult,
    PluginConnectedAccountOAuthCompletion,
    PluginConnectedAccountOutcomeUnknown,
    PluginConnectedAccountPendingResult,
    PluginConnectedAccountQuotaSnapshot,
    PluginConnectedAccountReadContext,
    PluginConnectedAccountReconciliationResult,
    PluginConnectedAccountRef,
    PluginConnectedAccountRefreshResult,
    PluginConnectedAccountRegistrationApi,
    PluginConnectedAccountRevocationResult,
    PluginConnectedAccountRuntime,
    PluginConnectedAccountRuntimeConfiguration,
    PluginConnectedAccountRuntimeConfigurationTarget,
    PluginConnectedAccountState,
    PluginConnectedAccountsService,
    ConnectedAccountsService,
} from './connectedAccounts.js';
export type {
    TargetedContributionObservation,
    TargetedContributionPointRef,
    TargetedContributionSnapshot,
    TargetedContributionsService,
} from './targetedContributions.js';

export type {
    PluginConnectedAccountMaterializationKind,
} from '../connectedAccounts.js';
export type {
    LoggerService,
    PluginLoggerService,
    PluginSettingDescriptor,
    PluginSettingDescriptorBase,
    PluginSettingsChange,
    PluginSettingsMutationResult,
    PluginSettingsSnapshot,
    ScopedSettingsService,
    SettingsScopeRef,
    SettingsService,
} from './core.js';
export type {
    SecretMutationResult as PluginSecretMutationResult,
    SecretStatus as PluginSecretStatus,
    MachineConnectorSecretsService,
    SecretsService,
} from '../secrets.js';
export type {
    AccountKvEntry,
    AccountKvListItem,
    AccountKvService,
    AccountKvTransaction,
    PluginAccountStorageScope,
    StorageConsistency,
    StorageScopeService,
    StorageService,
    StorageTransaction,
} from '../storage.js';
export type {
    DaemonDatabase,
    DaemonDatabaseExecutionResult,
    DaemonDatabaseIncumbentQueryFixture,
    DaemonDatabaseMigration,
    DaemonDatabaseMigrationDeclaration,
    DaemonDatabaseMigrationReadTransaction,
    DaemonDatabaseMigrationTransaction,
    DaemonDatabaseOperationOptions,
    DaemonDatabaseReadTransaction,
    DaemonDatabaseRow,
    DaemonDatabaseService,
    DaemonDatabaseStorageScope,
    DaemonDatabaseTransaction,
    DaemonDatabaseValue,
} from '../storage/database.js';
export type {
    EventSubscriptionTarget,
    EventsService,
    HostEventEnvelope,
    HostEventId,
    HostEventPayloadById,
    HostEventScope,
    HostEventScopeById,
    HostEventTarget,
    HostEvents,
    PluginEventEmitResult,
    PluginEventEnvelope,
    PluginEvents,
} from '../events.js';
export type {
    DeploymentExecEnvAttachmentV1,
    DeploymentExecEnvPortV1,
    HttpMethod,
    ManagedExecutableRef,
    PluginAgentCliReadinessRequest,
    PluginAgentCliReadinessResult,
    PluginExecSpawnRequest,
    PluginFetchCredentialBinding,
    HttpService,
    PluginWebSocketClose,
    PluginWebSocketConnection,
    PluginWebSocketHeader,
    PluginWebSocketMessage,
    PluginWebSocketOpenInput,
    FileSystemService,
    PluginFramedBytesClient,
    PluginJsonRpcClient,
    PluginJsonRpcConnection,
    PluginJsonRpcConnectionSpec,
    PluginJsonStreamClient,
    PluginLoopbackWebSocketClientSpec,
    PluginLoopbackWebSocketEndpoint,
    PluginLoopbackWebSocketHandshake,
    PluginLoopbackWebSocketHeader,
    PluginLoopbackWebSocketJsonClient,
    PluginPath,
    PluginProcessHandle,
    PluginProcessObservedTermination,
    PluginProcessOutput,
    PluginProcessResult,
    PluginProcessTerminationRequest,
    PluginProtocolClientByKind,
    PluginProtocolClientHandle,
    PluginProtocolClientKind,
    PluginProtocolClientSpec,
    PluginProtocolClientSpecByKind,
    ProtocolClientsService,
} from './io.js';
export type {
    AgentCliReadinessService as PluginAgentCliReadinessService,
    ExecService,
    ResolvedSystemTool as PluginResolvedSystemTool,
    SystemToolDiagnostic as PluginSystemToolDiagnostic,
    SystemToolResolveRequest as PluginSystemToolResolveRequest,
    SystemToolsService as PluginSystemToolsService,
} from '../exec.js';
export { ManagedServiceLocalIdSchema } from '../managed-services/contract.js';
export type {
    ConnectedAccountMaterializationRequest,
    ExecSpawnRequest,
    ManagedDependenciesService,
    ManagedDependencyReady,
    ManagedDependencyStatus,
    ManagedProviderEndpoint,
    ManagedProviderRuntime,
    ManagedProviderRuntimeContext,
    ManagedProviderStartRequest,
    ManagedServiceAttachClientAccess,
    ManagedServiceClientAccess,
    ManagedServiceCredentialBinding,
    ManagedServiceErrorCode,
    ManagedServiceHandle,
    ManagedServiceHealthCheck,
    ManagedServiceLocalId,
    ManagedServiceMaterializationInjection,
    ManagedServiceSnapshot,
    ManagedServiceSpec,
    ManagedServices,
    ProviderLocalId,
    ProvidersRegistrationApi,
} from '../managed-services/contract.js';
export type {
    PluginMcpAnnotations,
    PluginMcpBlobResourceContents,
    PluginMcpClient,
    PluginMcpContributionRef,
    PluginMcpDiscoveredServer,
    PluginMcpDiscoverySourceRef,
    PluginMcpElicitationMode,
    PluginMcpGetPromptResult,
    PluginMcpIcon,
    PluginMcpPageOptions,
    PluginMcpPrompt,
    PluginMcpPromptArgument,
    PluginMcpPromptContent,
    PluginMcpPromptMessage,
    PluginMcpPromptPage,
    PluginMcpReadResourceResult,
    PluginMcpResource,
    PluginMcpResourceContents,
    PluginMcpResourcePage,
    PluginMcpResourceTemplate,
    PluginMcpResourceTemplatePage,
    PluginMcpResourceUpdatedEvent,
    PluginMcpServerRef,
    PluginMcpServerSummary,
    McpService,
    PluginMcpTool,
    PluginMcpToolPageOptions,
    PluginMcpTextResourceContents,
    PluginNotificationBatchResult,
    PluginNotificationCategorySummary,
    PluginNotificationChannelSummary,
    PluginNotificationDeliveryResult,
    PluginNotificationPreferences,
    PluginDynamicResourceRuntime,
    PluginDynamicResourceInvocationOptionsV1,
    NotificationsService,
    PluginResourceDescriptor,
    PluginResourceKind,
    ResourcesService,
} from './resources.js';
export type {
    WorkStatePublisher,
    WorkStateService,
    SessionEvent,
    SessionAuthService,
    SessionRuntimeAuthRefreshRequest,
    CurrentSessionHandle,
    SessionMediaPublishGeneratedRequest,
    SessionMediaPublishToolResultRequest,
    SessionMediaService,
    SessionMediaSourceRoot,
    SessionMessagePart,
    SessionSendAttachment,
    SessionSendRequest,
    SessionSendResult,
    SessionHandle,
    SessionSystemRecord,
    SessionSystemRecordAddress,
    SessionSystemRecordDeleteRequest,
    SessionSystemRecordListQuery,
    SessionSystemRecordPage,
    SessionSystemRecordReadRequest,
    SessionSystemRecordRevision,
    SessionSystemRecordUpsertRequest,
    SessionSummary,
    SessionWatchEvent,
    SessionWatchQuery,
    WorkStateItem,
    WorkStateTruncation,
    SessionsService,
    SubagentSummary,
    SubagentsService,
} from './sessions.js';
export type {
    ComposerContentCapabilitiesV1,
    ComposerContentService,
    ComposerContentStageMediaRequestV1,
} from './composerContent.js';

export type PluginServiceId =
    | 'logger'
    | 'backgroundServices'
    | 'storage'
    | 'settings'
    | 'secrets'
    | 'machineConnectorSecrets'
    | 'decideCanvasEditProposal'
    | 'events'
    | 'http'
    | 'healthChecks'
    | 'fs'
    | 'exec'
    | 'providers'
    | 'managedServices'
    | 'machineProvisioners'
    | 'deploymentSource'
    | 'deploymentExecEnv'
    | 'deploymentDatabases'
    | 'deploymentTelemetry'
    | 'databaseEngines'
    | 'worktreeEnvironment'
    | 'localInference'
    | 'sessions'
    | 'resources'
    | 'mcp'
    | 'notifications'
    | 'reportAutomationReplyDelivered'
    | 'connectedAccounts'
    | 'actions'
    | 'targetedContributions'
    | 'interactions'
    | 'composerContent'
    | 'growthPlacement'
    | 'homeMedia'
    | 'designBuilds';

/** Private, requester-bound Project input on the executing daemon. Values must stay in-process. */
export type WorktreeEnvironmentServiceV1 = Readonly<{
    readDotenv(input: Pick<DatabaseWorktreeTargetV1, 'workspace' | 'projectKey'> &
        Readonly<{ path: string; variable: string }>): Promise<string | undefined>;
    listDotenv(input: Pick<DatabaseWorktreeTargetV1, 'workspace' | 'projectKey'>):
        Promise<Readonly<{
            candidates: readonly Readonly<{ path: string; variable: string; value: string }>[];
            /** Relative filenames read by the same preparation, including files with no matching binding. */
            filesRead: readonly string[];
            /** Missing files observed by that preparation, or the reason it skipped file checks. */
            discovery?: Readonly<NonNullable<DatabaseTargetsListResultV1['dotenvDiscovery']>>;
            unavailable?: Readonly<NonNullable<DatabaseTargetsListResultV1['dotenvUnavailable']>>;
        }> | undefined>;
    /** Reads files inside one requester-admitted checkout. Unavailable files retain their input position. */
    readFiles?(input: Pick<DatabaseWorktreeTargetV1, 'workspace' | 'projectKey'> &
        Readonly<{ paths: readonly string[] }>): Promise<readonly (Uint8Array | undefined)[] | undefined>;
    /** A private local filesystem path for the admitted existing file in this exact checkout. */
    resolveExistingFile?(input: Pick<DatabaseWorktreeTargetV1, 'workspace' | 'projectKey'> &
        Readonly<{ path: string }>): Promise<string | undefined>;
    /** Read a range from an active finite transfer issued by an admitted checkout. No new checkout admission. */
    readTransfer?(input: Readonly<{ id: string; path: string; offset: number; length: number }>): Promise<
        Readonly<{ bytes: Uint8Array; sizeBytes: number }> | undefined>;
    /** Release the finite transfer, including its native checkout descriptor. Safe to repeat. */
    closeTransfer?(input: Readonly<{ id: string }>): Promise<void>;
    /** Admit the exact requester-owned checkout on this daemon for this invocation. */
    admitCheckout?(input: Readonly<{ workspaceId: string; machineId: string; access: 'read' | 'write' }>): Promise<Readonly<{
        /** Batch of checkout-relative files; missing files retain their input position. */
        readFiles(paths: readonly string[]): Promise<readonly (Uint8Array | undefined)[]>;
        /** Read a bounded byte range inside the same admitted checkout. */
        readFileRange?(input: Readonly<{ path: string; offset: number; length: number }>): Promise<
            Readonly<{ bytes: Uint8Array; sizeBytes: number }> | undefined>;
        /** Retain this admitted checkout for one finite read of the selected relative files. The caller closes it. */
        openReadTransfer?(input: Readonly<{ paths: readonly string[] }>): Promise<Readonly<{ id: string }>>;
        /** Metadata for the immediate entries of one checkout-relative directory. Use `.` for the root. */
        listDirectory(path: string): Promise<readonly Readonly<{ name: string; kind: 'file' | 'directory' }>[] | undefined>;
        /** Only available for write admission. Related hashes are checked at the same publication boundary.
         * With confirmOnError, a started write can finish after cancellation and a thrown write gets
         * one exact digest check in the same checkout before its native custody is released. */
        replaceFile?(input: Readonly<{ path: string; bytes: Uint8Array; expectedHash: string | null;
            expectedOperandHashes?: Readonly<Record<string, string | null>>; confirmOnError?: true }>): Promise<
            Readonly<{ success: true; hash: string }> | Readonly<{ success: false; errorCode: string; error: string }>>;
    }> | undefined>;
}>;

/** Settles a committed proposal through the present person's keyholding Artifact host. */
export type DecideCanvasEditProposalService = (
    input: CanvasEditDecisionInputV1,
    prepare: PrepareCanvasEditCandidateV1,
) => Promise<DocEditDecisionResultV1 | ActionExecuteFailure>;

/** Reports provider-confirmed final-result delivery using the handoff's opaque identity. */
export type ReportAutomationReplyDeliveredService = (
    input: Readonly<{ runId: string; handoffId: string }>,
) => Promise<void>;

/** Home-owned placement for the invocation's admitted requester Account. */
export type GrowthPlacementService = Readonly<{
    read(siteId: string, options?: Readonly<{ signal?: AbortSignal }>): Promise<GrowthPlacementRecord | null>;
    eraseSite(siteId: string, options?: Readonly<{ signal?: AbortSignal }>): Promise<GrowthSiteEraseResult>;
    create(siteId: string, destination: Extract<GrowthPlacementDestination, { kind: 'machine' }>,
        options?: Readonly<{ signal?: AbortSignal }>): Promise<GrowthPlacementResult>;
    move(siteId: string, revision: number, destination: GrowthPlacementDestination, transfer?: GrowthPlacementTransfer,
        options?: Readonly<{ signal?: AbortSignal; termsAcceptance?: HostedTermsAcceptance }>): Promise<GrowthPlacementResult>;
    importCloudPage(siteId: string, revision: number, rows: readonly GrowthRow[],
        options?: Readonly<{ signal?: AbortSignal }>): Promise<GrowthPlacementWriteResult>;
    writeBingObservation?(siteId: string, revision: number, observation: GrowthBingObservation,
        options?: Readonly<{ signal?: AbortSignal }>): Promise<GrowthPlacementWriteResult>;
    finishCloudImport(siteId: string, revision: number,
        options?: Readonly<{ signal?: AbortSignal }>): Promise<GrowthPlacementWriteResult>;
    runSeoCrawl?(siteId: string, input: Readonly<{ baseUrl: string; maxPages?: number; noSitemapPageLimit?: number; displayName: string }>,
        options: Readonly<{ idempotencyKey: string; signal?: AbortSignal }>): Promise<GrowthSeoCrawlResponse>;
    measureSpeed?(siteId: string, input: GrowthSpeedInput,
        options?: Readonly<{ signal?: AbortSignal }>): Promise<GrowthSpeedResult>;
    retryIndexNow?(siteId: string, input: GrowthIndexNowRetryInput,
        options?: Readonly<{ signal?: AbortSignal }>): Promise<GrowthIndexNowResult>;
    listSiteRows(siteId: string, kind: GrowthRow['kind'], page: GrowthSiteRowsSelection,
        options?: Readonly<{ signal?: AbortSignal }>): Promise<readonly GrowthRow[]>;
    countSiteRows(siteId: string, kind: GrowthRow['kind'], idPrefix: string,
        options?: Readonly<{ signal?: AbortSignal }>): Promise<number>;
}>;

export type HomeMediaService = Readonly<{
    searchKlipy(input: PluginMediaSourceSearchInputV1,
        personal: () => Promise<PluginMediaSourceSearchResultV1>): Promise<PluginMediaSourceSearchResultV1>;
    acquireKlipy(input: PluginMediaSourceAcquireInputV1,
        personal: () => Promise<PluginMediaSourceAcquireResultV1>): Promise<PluginMediaSourceAcquireResultV1>;
}>;

export interface PluginServices {
    /** Requester-bound built-in media admission and Home credential fallback. */
    readonly homeMedia?: HomeMediaService;
    /** Bound by the keyholding host for Account Actions that access saved Design builds. */
    readonly designBuilds?: ArtifactDesignBuildsService;
    availability(serviceId: PluginServiceId): PluginOperationAvailability;
    /** Present only for a controller invocation with its captured connector sink. @realm cli */
    readonly machineConnectorSecrets?: MachineConnectorSecretsService;
    /** Bound only on Account Action invocation by the keyholding host. */
    readonly decideCanvasEditProposal?: DecideCanvasEditProposalService;
    readonly logger: LoggerService;
    readonly backgroundServices: BackgroundServicesService;
    readonly storage: StorageService;
    readonly settings: SettingsService;
    readonly secrets: SecretsService;
    readonly events: EventsService;
    readonly http: HttpService;
    readonly healthChecks: HealthChecksService;
    readonly fs: FileSystemService;
    readonly exec: ExecService;
    readonly providers: ProvidersService;
    readonly managedServices: ManagedServices;
    readonly machineProvisioners: MachineProvisionersService;
    readonly deploymentSource: DeploymentSourceMaterializationPortV1;
    readonly deploymentExecEnv: DeploymentExecEnvPortV1;
    readonly databaseEngines?: DatabaseEnginesServiceV1;
    readonly localInference?: LocalInferenceService;
    readonly worktreeEnvironment?: WorktreeEnvironmentServiceV1;
    readonly deploymentDatabases?: DeploymentDatabasesServiceV1;
    readonly deploymentTelemetry: DeploymentTelemetryServiceV1;
    readonly sessions: SessionsService;
    readonly resources: ResourcesService;
    readonly mcp: McpService;
    readonly notifications: NotificationsService;
    /** Present for daemon background work that can observe external delivery. */
    readonly reportAutomationReplyDelivered?: ReportAutomationReplyDeliveredService;
    readonly connectedAccounts: ConnectedAccountsService;
    /** Home-owned placement for the invocation's admitted requester Account. */
    readonly growthPlacement?: GrowthPlacementService;
    readonly actions: ActionsService;
    readonly targetedContributions: TargetedContributionsService;
    readonly interactions: InteractionsService;
    readonly composerContent: ComposerContentService;
}
