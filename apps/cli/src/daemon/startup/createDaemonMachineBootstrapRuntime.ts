import { waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { SessionLaunchActivity } from '../spawn/spawnRequestCoalescer';
import type { ApiClient } from '@/api/api';
import type { DaemonState } from '@/api/types';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { MACHINE_OWNER_SHARE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import type { DaemonAdmissionDrain } from '../lifecycle/admissionDrain';
import type {
  ApiMachineClient,
  ApiMachineClientLifecycleDependencies,
} from '@/api/apiMachine';
import type { ConnectedServiceQuotasLoopHandle } from '../connectedServices/quotas/startConnectedServiceQuotasLoop';
import { workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { MachineLiveStreamControlLeaseV1, WorkspaceSyncRuntimeReadinessV1, WorkspaceSyncStatusV1 } from '@happier-dev/protocol';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { doesRunnerBrokerReadinessResponseMatchRequestV1 } from '@happier-dev/protocol/teams/credentials/readinessV1';
import { logger } from '@/ui/logger';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import type { AutomationRunCredentials, AutomationWorkerHandle, startAutomationWorker } from '../automation/automationWorker';
import type { MemoryWorkerHandle } from '../memory/memoryWorker';
import type { VoiceInferenceWorkerHandle } from '../voiceInference/voiceInferenceWorker';
import { createDeferredInferenceWorker, type DeferredInferenceWorker } from '../inference/createDeferredInferenceWorker';
import type { DaemonPublicVoiceModelPackRuntime } from '../voiceInference/publicModelPacks/runtime';
import { configuration } from '@/configuration';
import { watchLastCliUpdateResult } from '@happier-dev/cli-common/firstPartyRuntime';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';
import { readCliUpdateFactsForThisCli } from '@/cli/runtime/update/cliUpdateFacts';
import type { startDaemonMachineRegistration } from '../machine/startDaemonMachineRegistration';
import {
  createDaemonMachineLiveStreamCaptureAdapter,
  type MachineLiveStreamCaptureRegistry,
} from '../peer/mediation/stream';
import type { DaemonPeerMediationObservabilityEmitter } from '../peer/mediation/observability/events';
import type { StoredCredentials } from '@/persistence';
import type { NormalizedLocalServiceInventorySnapshot } from '../local/services/inventory/scanner';
import type { LocalServicesDaemonRuntime } from '../local/services/runtime';
import type { MachineResourceSummary } from '../resources/machineResourceSummary';
import packageJson from '../../../package.json' with { type: 'json' };
import type { PersistedTakeoverAdmissionWaiter } from '../spawn/persistedTakeoverAdmission';
import type {
  ExternalSessionPersistedTakeoverAdmissionOwner,
} from '@/session/actions/externalSessions/persistedTakeoverAdmission';
import type {
  ExternalSessionHostOperationInstallation,
  ExternalSessionHostOperationSet,
} from '@/session/external/hostOperationOwner';
import type { DeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { MemorySettingsSecretsUnavailableError } from '@/settings/memorySettingsErrors';
import type { DaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import type { ExternalActionIngressOwner } from '@/rpc/handlers/externalAction';
import type { WorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import type { createProductionWorkflowRunCoordinator, WorkflowClaimFollowUps } from '@/daemon/workflows/production';
import type { WorkflowRecoveryTrigger } from '@/daemon/workflows/recovery';
import { createRunnerBrokerReadinessApplicationLifecycle } from '../peer/mediation/loopback/runnerBrokerReadinessApplication';
import type { StartPeerMediationLoopbackInput } from '../peer/mediation/rpc/startLoopback';
import type { DaemonProviderBrokerRuntime } from '@/providers/broker/daemonProviderBrokerRuntime';
import { createMachineRoleActivationRuntime, type MachineRoleActivationRuntime } from '../roles/machineRoleActivation';
import type { ExecutionRunHostBridgeOptions } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { ExecutionRunTeamCredentialProviderBindingPreparer } from '@/agent/runtime/bridges/executionRun/runtime/providerLaunch';
import type { ExecutionRunManagedProviderSourceOpener } from '@/agent/runtime/bridges/executionRun/runtime/managedProvider';
import type { DirectRouteGrantTrustRoot } from '../peer/mediation/verifyDirectRouteGrant';
import type { ManagedActivityRpcOwner } from '@/api/machine/rpcHandlers.managedActivity';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { ProjectFiniteActionRuntime } from '@/workspaces/projectSetup/projectFiniteAction';
import { captureServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readInstallationIdentityIfExistsSync } from '../identity/store';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { projectDaemonRequesterWorkAttribution, type RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import { createWorkflowRunMachineTransport } from '../workflows/workflowMachineTransport';
import { retainWorkflowRequesterCredentials, retireWorkflowRequesterCredentials } from '../workflows/requesterCustody';
import { takeRunFollowUpContent, type RunFollowUpContent } from '../workflows/runFollowUpContent';
import { runTracedExternalActionStage } from '@/daemon/externalActions/externalActionPhase';
import type { WorkflowSessionStartup } from '../workflows/sessionStepExecutor';
import { WorkflowSessionCompositionError } from '../workflows/workflowConversation';
import { runObservedWorkflowSessionStartup, type WorkflowSessionStartupHost } from '../workflows/workflowSessionStartup';
import { readRestrictedSessionBirthCarrier } from '../sessionEncryption/restrictedSessionBirthCarrier';
import { createRequesterAccountOperationContext } from '../externalActions/executionAdmission';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readMachineTargetedActionRpcInputV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { LocalServiceRunDatabaseStopInputV1Schema } from '@happier-dev/protocol/actions/specs/localServices';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';

/** Retain the admitted birth and the original observed launch, including receipt binding. */
export function createTrustedWorkflowSessionStartup(
  createHost: (input: Parameters<WorkflowSessionStartup>[0]) => WorkflowSessionStartupHost,
): WorkflowSessionStartup {
  return async input => {
    input.request.signal?.throwIfAborted();
    const authorization = input.actionAdmission?.context.externalActionExecutionAuthorization;
    if (!authorization || (authorization.binding.accountEncryptionMode === 'e2ee'
      && !readRestrictedSessionBirthCarrier(authorization)?.birth)) {
      throw new WorkflowSessionCompositionError('no_trusted_machine_online');
    }
    // The host's daemon spawn owner reaches commitDaemonLaunchSession: it alone
    // commits birth, binds the receipt, awaits readiness and supplies attach proof.
    return await runObservedWorkflowSessionStartup(input, createHost(input));
  };
}

/** Review, parking and successful coordination are normal first-start outcomes. */
export function reportRestrictedWorkflowFirstStartResult(result: Readonly<{ state: string }>, runId?: string): void {
  if (result.state === 'failed' || result.state === 'outcome_uncertain') {
    logger.warnLocalFile('[Workflow] Restricted first Run did not initialize', { runId, state: result.state });
  }
}

/** The installed host's passive source Action composition; it never reads a remote OS path. */
export function createProjectFiniteSourceManifestInspector(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverHttpBaseUrl: string;
  accountId: string;
  ingress: RpcHandlerContext;
}>): NonNullable<ProjectFiniteActionRuntime['inspectSourceProjectManifest']> {
  return async ({ source, signal, command }) => {
    const phase = async <T>(name: string, read: () => T | Promise<T>): Promise<T> => {
      const startedAt = performance.now();
      let status: 'completed' | 'failed' = 'failed';
      try { const result = await read(); status = 'completed'; return result; }
      finally { logger.debug('[ProjectDefinition] source inspection phase', { phase: name, status,
        requestId: params.ingress.callerInputAuthorization?.binding.requestId,
        transportRequestId: params.ingress.transportRequestId, machineId: source.machineId,
        durationMs: Math.round(performance.now() - startedAt) }); }
    };
    const [
      { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId },
      { ProjectDefinitionInspectOutputSchema },
      { buildActionExecutorContextForRpc },
      { dispatchOriginalAccountAction, readExternalActionRequesterInvocation },
    ] = await Promise.all([
      import('@/server/serverProfiles'),
      import('@happier-dev/protocol/actions/projectDefinitionActionFamily'),
      import('@/rpc/handlers/_actionDispatchAdapter'),
      import('@/api/externalActionExecutionAuthorization'),
    ]);
    const sourceAddress = workspaceAddressFromRefV1(source);
    const sourceSignal = AbortSignal.any([params.ingress.signal, signal]);
    const assertNotCancelled = () => {
      if (sourceSignal.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
    };
    if (!await isServerProfileHomeIdentity(params.serverId, source.serverId)) throw Object.assign(new Error('target_mismatch'), { code: 'target_mismatch' });
    const serverIdentityId = await resolveServerProfileHomeIdentityId(params.serverId);
    const context = buildActionExecutorContextForRpc({
      serverId: params.serverId, signal: sourceSignal,
      callerAuthority: params.ingress.callerAuthority, sessionActionOrigin: params.ingress.sessionActionOrigin,
      localActionContext: params.ingress.localActionContext, runtimeAccountId: params.accountId,
      callerInputAuthorization: params.ingress.callerInputAuthorization,
    });
    let result: Awaited<ReturnType<typeof dispatchOriginalAccountAction>>;
    try {
      result = await phase('source_action', () => runTracedExternalActionStage('projects.inspect',
        params.ingress.callerInputAuthorization?.binding.requestId ?? params.ingress.transportRequestId,
        'source_inspection', () => dispatchOriginalAccountAction({ actionId: 'projects.inspect', input: { workspace: {
        ...sourceAddress,
      }, read: { kind: 'execution', ...(command ? { command } : {}) } }, requestId: randomUUID(),
        target: { kind: 'machine', machineId: sourceAddress.machineId }, credentials: params.credentials,
        serverHttpBaseUrl: params.serverHttpBaseUrl, ...(serverIdentityId ? { serverIdentityId } : {}),
        authority: context.authority ?? 'account_automation', invocation: readExternalActionRequesterInvocation(context),
        signal: sourceSignal,
      })));
    } catch (error) {
      assertNotCancelled();
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code : 'project_source_declaration_unavailable';
      throw Object.assign(new Error(code), { code });
    }
    assertNotCancelled();
    if (!result) throw Object.assign(new Error('project_source_declaration_unavailable'), { code: 'project_source_declaration_unavailable' });
    if (!result.ok) throw Object.assign(new Error(result.errorCode), { code: result.errorCode });
    const output = ProjectDefinitionInspectOutputSchema.safeParse(result.result);
    if (!output.success) throw Object.assign(new Error('invalid_action_output'), { code: 'invalid_action_output' });
    return { ...output.data.definition, commands: output.data.commands,
      toolchainExecutionInputs: output.data.toolchainExecutionInputs,
      ...(output.data.commandExecutedFiles ? { commandExecutedFiles: output.data.commandExecutedFiles } : {}) };
  };
}

type BootstrapRuntime = Omit<
  Parameters<typeof startDaemonMachineRegistration>[0]['bootstrapRuntime'],
  | 'preferredHost'
  | 'happyHomeDir'
  | 'happyLibDir'
  | 'filesystemAccessPolicy'
  | 'takeoverRequested'
  | 'connectedServiceRefreshLoopHandle'
  | 'connectedServiceQuotasLoopHandle'
>;

type WorkflowRecovery = (trigger: WorkflowRecoveryTrigger, signal?: AbortSignal, workflowRunId?: string) =>
  Promise<WorkflowClaimFollowUps | void>;

async function withWorkflowClaimRequester<T extends WorkflowClaimFollowUps | void>(
  runId: string,
  coordinate: () => Promise<T>,
  release: () => Promise<void>,
): Promise<T> {
  const dispose = async () => {
    try { await release(); }
    catch { logger.warnLocalFile('[Workflow] Requester transport cleanup failed', { runId }); }
  };
  let result: T | undefined;
  try {
    result = await coordinate();
    return result;
  } finally {
    if (result?.followUps) {
      void result.followUps.catch(() => logger.warnLocalFile('[Workflow] Run follow-up failed', { runId })).finally(dispose);
    } else await dispose();
  }
}

type MachineSyncRuntime = Parameters<typeof startDaemonMachineRegistration>[0]['onMachineSyncRuntime'] extends (
  runtime: infer Runtime,
) => void
  ? Runtime
  : never;

export function createDaemonMachineBootstrapRuntime(
  params: Readonly<{
    api: ApiClient;
    controlPort: number;
    predecessorDaemonPid?: number;
    organizationPolicySummaryV1?: BootstrapRuntime['organizationPolicySummaryV1'];
    onMachineControlReadinessChange?: ApiMachineClientLifecycleDependencies['onMachineControlReadinessChange'];
    onScopedSessionGrantPublished?: ApiMachineClientLifecycleDependencies['onScopedSessionGrantPublished'];
    credentials: StoredCredentials;
    providerAccountSettings?: BootstrapRuntime['providerAccountSettings'];
    providerAccountUsageStore?: BootstrapRuntime['providerAccountUsageStore'];
    secretSources?: BootstrapRuntime['secretSources'];
    savedSecretOperationContext?: BootstrapRuntime['savedSecretOperationContext'];
    requesterServerId?: BootstrapRuntime['requesterServerId'];
    resolveCurrentMachineExecutionOriginContext?: BootstrapRuntime['resolveCurrentMachineExecutionOriginContext'];
    resolveCurrentServerIdentityId?: ApiMachineClientLifecycleDependencies['resolveCurrentServerIdentityId'];
    homeApplicationUrl?: ApiMachineClientLifecycleDependencies['homeApplicationUrl'];
    resolveRequesterSessionRuntimeContext?: BootstrapRuntime['resolveRequesterSessionRuntimeContext'];
    readLiveSessionRpcEncryption?: ApiMachineClientLifecycleDependencies['readLiveSessionRpcEncryption'];
    readRequesterNativeOfferedModel?: ApiMachineClientLifecycleDependencies['readRequesterNativeOfferedModel'];
    multiProviderPoolLaunch?: ApiMachineClientLifecycleDependencies['multiProviderPoolLaunch'];
    readRequesterSessionCredentialBindings?: BootstrapRuntime['readRequesterSessionCredentialBindings'];
    releaseRequesterSessionRuntimeContext?: BootstrapRuntime['releaseRequesterSessionRuntimeContext'];
    dispatchSessionFollowOccurrence?: BootstrapRuntime['dispatchSessionFollowOccurrence'];
    readSessionRequester?: (sessionId: string) => RequesterWorkAttributionV1 | undefined;
    stopRequesterSessionForHandoff?: (sessionId: string, expectedSpawnNonce: string) => Promise<'stopped' | 'already_inactive' | 'failed'>;
    daemonSessionMutationCustody?: DaemonSessionMutationCustody;
    deviceLocalSecretStorage?: DeviceLocalSecretStorage;
    workspaceSyncHandoffAdapter?: WorkspaceSyncHandoffAdapter;
    workspaceSync?: ApiMachineClientLifecycleDependencies['workspaceSync'];
    projectPluginDaemonState?: ApiMachineClientLifecycleDependencies['projectDaemonStateOnConnect'];
    openManagedProjectWorkspace?: ApiMachineClientLifecycleDependencies['openManagedProjectWorkspace'];
    withSessionAccountContext?: ApiMachineClientLifecycleDependencies['withSessionAccountContext'];
    onMachineMetadataChanged?: ApiMachineClientLifecycleDependencies['onMachineMetadataChanged'];
    onProjectOperationInspection?: ApiMachineClientLifecycleDependencies['onProjectOperationInspection'];
    createWorkspaceSyncRuntime?: (input: Readonly<{
      machineId: string;
      onReadinessPublished(readiness: WorkspaceSyncRuntimeReadinessV1): void;
      onStatusPublished(status: WorkspaceSyncStatusV1): void;
    }>) => Promise<Readonly<{
      handoffAdapter: WorkspaceSyncHandoffAdapter;
      workspaceSync: NonNullable<ApiMachineClientLifecycleDependencies['workspaceSync']>;
      createProjectFiniteRuntime?: ApiMachineClientLifecycleDependencies['createProjectFiniteRuntime'];
      readProjectFiniteLoad?: ApiMachineClientLifecycleDependencies['readProjectFiniteLoad'];
    }>> | Readonly<{
      handoffAdapter: WorkspaceSyncHandoffAdapter;
      workspaceSync: NonNullable<ApiMachineClientLifecycleDependencies['workspaceSync']>;
      createProjectFiniteRuntime?: ApiMachineClientLifecycleDependencies['createProjectFiniteRuntime'];
      readProjectFiniteLoad?: ApiMachineClientLifecycleDependencies['readProjectFiniteLoad'];
    }>;
    runtimeId: string;
    projectOpenReceiptPersistence?: ApiMachineClientLifecycleDependencies['projectOpenReceiptPersistence'];
    publicReleaseChannel: PublicReleaseRingLabel;
    startupSource: string;
    serviceLabel: string | undefined;
    transferRuntimeStatePublisher: Readonly<{
      attachApiMachine: (connectedApiMachine: NonNullable<MachineSyncRuntime['apiMachine']>) => Promise<void>;
    }> | null;
    spawnSession: BootstrapRuntime['spawnSession'];
    spawnSessionForInternalResume: BootstrapRuntime['spawnSessionForInternalResume'];
    onActivationRejected?: BootstrapRuntime['onActivationRejected'];
    stopSession: BootstrapRuntime['stopSession'];
    purgeBrowserStorageForSessionDeleted?: BootstrapRuntime['purgeBrowserStorageForSessionDeleted'];
    sessionRunnerStatus?: BootstrapRuntime['sessionRunnerStatus'];
    awaitAgentSessionOpen: BootstrapRuntime['awaitAgentSessionOpen'];
    prestartSessionHost?: BootstrapRuntime['prestartSessionHost'];
    isSessionAlreadyRunning: BootstrapRuntime['isSessionAlreadyRunning'];
    waitForSessionStop?: ApiMachineClientLifecycleDependencies['waitForSessionStop'];
    isSessionRespawnPending?: BootstrapRuntime['isSessionRespawnPending'];
    isSessionAgentKept?: BootstrapRuntime['isSessionAgentKept'];
    readStartingTrackedSessions?: BootstrapRuntime['readStartingTrackedSessions'];
    loadLocalSessionMetadataForHandoff: BootstrapRuntime['loadLocalSessionMetadataForHandoff'];
    resolveHostedSessionWorkingDirectory?: (sessionId: string) => Promise<string | null>;
    beforeShutdown: BootstrapRuntime['beforeShutdown'];
    requestShutdown: BootstrapRuntime['requestShutdown'];
    directPeerServerLifecycle: BootstrapRuntime['directPeerServerLifecycle'];
    machineIrohRuntime?: BootstrapRuntime['machineIrohRuntime'];
    prepareServerTransportForReconnect?: BootstrapRuntime['prepareServerTransportForReconnect'];
    acquireWorkspaceSyncMachineIngress?: BootstrapRuntime['acquireWorkspaceSyncMachineIngress'];
    acquireLocalServicePreviewApplication?: BootstrapRuntime['acquireLocalServicePreviewApplication'];
    resolveServiceExport?: BootstrapRuntime['resolveServiceExport'];
    onServiceExportTunnelsReady?: BootstrapRuntime['onServiceExportTunnelsReady'];
    acquireServiceExportForward?: ApiMachineClientLifecycleDependencies['acquireServiceExportForward'];
    resolveLocalServicePreviewApplication?: BootstrapRuntime['resolveLocalServicePreviewApplication'];
    directTransferRegistryHost: BootstrapRuntime['directTransferRegistryHost'];
    daemonServerWorkScheduler: BootstrapRuntime['daemonServerWorkScheduler'];
    sessionLaunchActivity?: SessionLaunchActivity;
    waitForExternalSessionIdentityBackfill?: BootstrapRuntime['waitForExternalSessionIdentityBackfill'];
    migrateLegacySessionState?: BootstrapRuntime['migrateLegacySessionState'];
    publicProfileRefreshHandle?: BootstrapRuntime['publicProfileRefreshHandle'];
    cancelConnectedServiceRuntimeAuthRecovery?: BootstrapRuntime['cancelConnectedServiceRuntimeAuthRecovery'];
    checkRuntimeAuthUsageLimitRecovery?: BootstrapRuntime['checkRuntimeAuthUsageLimitRecovery'];
    settleLostRuntimeAuthUsageLimitWait?: BootstrapRuntime['settleLostRuntimeAuthUsageLimitWait'];
    ownsProtectedSessionUsageLimitRecovery?: BootstrapRuntime['ownsProtectedSessionUsageLimitRecovery'];
    wakeRuntimeAuthRecoveryPresentation?: BootstrapRuntime['wakeRuntimeAuthRecoveryPresentation'];
    retryTemporaryThrottleNow?: BootstrapRuntime['retryTemporaryThrottleNow'];
    cancelTemporaryThrottleRecovery?: BootstrapRuntime['cancelTemporaryThrottleRecovery'];
    setDaemonServerWorkOnline: BootstrapRuntime['setDaemonServerWorkOnline'];
    onMachineConnectionOnline: NonNullable<BootstrapRuntime['onMachineConnectionOnline']>;
    cleanupArchivedManagedCheckout?: BootstrapRuntime['cleanupArchivedManagedCheckout'];
    removeMemberReviewWork?: BootstrapRuntime['removeMemberReviewWork'];
    orphanedDeadDaemonSessions?: BootstrapRuntime['orphanedDeadDaemonSessions'];
    retireSessionRunnerOwnedManagedServices?: BootstrapRuntime['retireSessionRunnerOwnedManagedServices'];
    reconcileConnectedServicesProjection: Parameters<ApiMachineClient['onConnectedServicesProjection']>[0];
    subscribeConnectedAccountInvalidations?: BootstrapRuntime['subscribeConnectedAccountInvalidations'];
    isShuttingDown: BootstrapRuntime['isShuttingDown'];
    admissionDrain?: DaemonAdmissionDrain;
    managedActivity?: Pick<ManagedActivityRpcOwner, 'activity' | 'admissionDrain'>;
    machineReboot?: ApiMachineClientLifecycleDependencies['machineReboot'];
    isPublicationQuiescing?: () => boolean;
    readSpawnFailureLimits?: ApiMachineClientLifecycleDependencies['readSpawnFailureLimits'];
    readMachineEffectiveCores?: ApiMachineClientLifecycleDependencies['readMachineEffectiveCores'];
    readKnownProjectRoots?: ApiMachineClientLifecycleDependencies['readKnownProjectRoots'];
    readMachineSecurityAgentUse?: ApiMachineClientLifecycleDependencies['readMachineSecurityAgentUse'];
    readMachineSecurityPrivateRoutes?: ApiMachineClientLifecycleDependencies['readMachineSecurityPrivateRoutes'];
    ownerRemainder?: ApiMachineClientLifecycleDependencies['ownerRemainder'];
    agentIsolation?: ApiMachineClientLifecycleDependencies['agentIsolation'];
    getServerFeaturesSnapshot?: BootstrapRuntime['getServerFeaturesSnapshot'];
    subscribeServerFeaturesSnapshot?: BootstrapRuntime['subscribeServerFeaturesSnapshot'];
    resolvePeerMediationTrustRoots?: () => readonly DirectRouteGrantTrustRoot[];
    refreshServerFeaturesSnapshot?: ApiMachineClientLifecycleDependencies['resolveServerFeaturesSnapshot'];
    onHomeGovernanceChanged?: ApiMachineClientLifecycleDependencies['onHomeGovernanceChanged'];
    onAccountKeyReceived?: ApiMachineClientLifecycleDependencies['onAccountKeyReceived'];
    liveStreamCaptureRegistry?: MachineLiveStreamCaptureRegistry;
    readActiveLiveStreamControlLease?: (leaseInput: Readonly<{
      streamId: string;
      sourceId: string;
      nowMs: number;
    }>) => MachineLiveStreamControlLeaseV1 | null;
    // PMS-WIRE: shared observability emitter whose store is published on the Api provider bridge.
    peerMediationObservabilityEmitter?: DaemonPeerMediationObservabilityEmitter;
    readLocalServiceInventorySnapshot?: () => Promise<NormalizedLocalServiceInventorySnapshot | null>;
    localServiceSummary?: Pick<LocalServicesDaemonRuntime, 'getSummary' | 'subscribeSummary' | 'refreshInventoryNow'>;
    machineResourceSummary?: MachineResourceSummary;
    resolveManagedPurposeBindingIntent?: BootstrapRuntime['resolveManagedPurposeBindingIntent'];
    resolveManagedPurposeBindingIntentSelection?: BootstrapRuntime['resolveManagedPurposeBindingIntentSelection'];
    observeConnectedAccountTargetAvailability?: BootstrapRuntime['observeConnectedAccountTargetAvailability'];
    readConnectedPoolBrokerSelection?: BootstrapRuntime['readConnectedPoolBrokerSelection'];
    teamCredentialShareAdmission?: BootstrapRuntime['teamCredentialShareAdmission'];
    teamCredentialNativeSource?: BootstrapRuntime['teamCredentialNativeSource'];
    mcpServers?: BootstrapRuntime['mcpServers'];
    openTeamDirect?: BootstrapRuntime['openTeamDirect'];
    prepareRunTeamCredentialProviderBinding?: ExecutionRunTeamCredentialProviderBindingPreparer;
    readRunModelWithdrawal?: ExecutionRunHostBridgeOptions['readModelWithdrawal'];
    openAccountConnectionManagedConsumerSource?: ExecutionRunManagedProviderSourceOpener;
    createAgentCatalogObservation?: BootstrapRuntime['createAgentCatalogObservation'];
    connectedAccountUsage?: BootstrapRuntime['connectedAccountUsage'];
    connectedAccountProviderRequestAuth?: BootstrapRuntime['connectedAccountProviderRequestAuth'];
    listProviderConnectedAccountProfiles?: BootstrapRuntime['listProviderConnectedAccountProfiles'];
    listProviderConnectedAccountGroups?: BootstrapRuntime['listProviderConnectedAccountGroups'];
    onAutomationWorkerStarted?: (worker: AutomationWorkerHandle) => void;
    onPublicVoiceModelPackRuntimeReady?: (runtime: DaemonPublicVoiceModelPackRuntime | null, worker: VoiceInferenceWorkerHandle | null) => void;
    /** The Machine's role set (P03-ROLES-POLICY). Missing = every core role (today). */
    machineRoles?: BootstrapRuntime['machineRoles'];
    /** Live canonical Workflow feature decision. Missing/unknown remains disabled. */
    prepareApiMachineForSessions?: (apiMachine: ApiMachineClient) => void;
    persistedTakeoverAdmissionWaiter?: PersistedTakeoverAdmissionWaiter;
    attachPersistedTakeoverAdmissionOwner?: (
      owner: ExternalSessionPersistedTakeoverAdmissionOwner,
    ) => () => void;
    installExternalSessionHostOperations?: (
      operations: ExternalSessionHostOperationSet,
    ) => Promise<ExternalSessionHostOperationInstallation>;
    readMaterializedStateObservationBinding?: BootstrapRuntime['readMaterializedStateObservationBinding'];
    resolveExecutionRunLiveBrokerAuthority?: BootstrapRuntime['resolveExecutionRunLiveBrokerAuthority'];
    withSessionConfigOptionEnvironment?: BootstrapRuntime['withSessionConfigOptionEnvironment'];
    readSessionStartToolServers?: BootstrapRuntime['readSessionStartToolServers'];
    readSessionConnectedServiceAuthOptions?: BootstrapRuntime['readSessionConnectedServiceAuthOptions'];
  switchScopedSessionConnectedAccount?: BootstrapRuntime['switchScopedSessionConnectedAccount'];
    externalActionIngressOwner?: ExternalActionIngressOwner;
    createScheduledProjectWorkspaceCopy?: (input: Omit<Parameters<typeof import('../workflows/copyScheduledProjectWorkspace').createScheduledProjectWorkspaceCopy>[0],
      'openTunnel'>) => ReturnType<typeof import('../workflows/copyScheduledProjectWorkspace').createScheduledProjectWorkspaceCopy> | undefined;
    createWorkflowRunCoordinatorForMachine?: (input: Readonly<{
      machineId: string;
      homeReadConnection?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['homeReadConnection'];
      homeMadeOwnComputer?: true;
      followUpContent?: RunFollowUpContent;
      copyScheduledProjectFiles?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['copyScheduledProjectFiles'];
      onCommittedTransition?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['onCommittedTransition'];
      sessionStartup?: WorkflowSessionStartup;
      runCredentials?: AutomationRunCredentials;
      requesterWorkAttributionV1?: RequesterWorkAttributionV1;
      savedSecretOperationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
      machineAdmissionTransport: NonNullable<Parameters<typeof startAutomationWorker>[0]['machineAdmissionTransport']>;
      machineActionDirectTargetTransport: import('@/session/actions/createCliActionDeps').MachineActionDirectTargetTransport;
      runActionOperation?: import('@happier-dev/protocol').ActionExecutorDeps['runActionOperation'];
      resolveActionRequesterContext?: ReturnType<typeof createWorkflowRunMachineTransport>['resolveActionRequesterContext'];
      cloneEnrolledRepository?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['cloneEnrolledRepository'];
      invokeProjectFilesSource?: ReturnType<typeof createWorkflowRunMachineTransport>['invokeProjectFilesSource'];
      enrolledRunAdmission?: import('../workflows/heldWorkflowAction').EnrolledRunAdmission;
    }>) => ReturnType<typeof createProductionWorkflowRunCoordinator> | Promise<ReturnType<typeof createProductionWorkflowRunCoordinator>>;
    createWorkflowRecoveryForMachine?: (input: Readonly<{
      machineId: string;
      stopExecutingTerminalRun?: (runId: string, parentAttempt: number) => boolean;
      requesterCredentials?: StoredCredentials;
      requesterWorkAttributionV1?: RequesterWorkAttributionV1;
      serverIdentityId?: string;
      machineAdmissionTransport: NonNullable<Parameters<typeof startAutomationWorker>[0]['machineAdmissionTransport']>;
      machineActionDirectTargetTransport: import('@/session/actions/createCliActionDeps').MachineActionDirectTargetTransport;
      savedSecretOperationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1 | null;
    }>) => WorkflowRecovery | Promise<WorkflowRecovery>;
    /** Starts the provider-broker application against the authoritative
     * registered Machine identity. A successful installation — never a
     * manifest or schema — is what makes the daemon advertise
     * `providerBrokerIngress`. */
    startProviderBrokerApplication?: (input: Readonly<{
      machineId: string;
      apiMachine: ApiMachineClient;
    }>) => Promise<Readonly<{
      accountConnectionIngress?: boolean;
      /** The application also serves brokered Action operations (advertised with the ingress). */
      actionOperationIngress?: boolean;
      quotaReadIngress?: boolean;
      resolveProviderBrokerApplicationTarget: NonNullable<NonNullable<
        StartPeerMediationLoopbackInput['irohMachineAdmission']
      >['resolveProviderBrokerApplicationTarget']>;
      resolveExternalProviderBrokerApplicationTarget:
        DaemonProviderBrokerRuntime['resolveExternalProviderBrokerApplicationTarget'];
      checkRunnerCredentialSelectionCurrentness:
        DaemonProviderBrokerRuntime['checkRunnerCredentialSelectionCurrentness'];
      close(): Promise<void>;
    }>>;
  }>,
): BootstrapRuntime & Pick<ApiMachineClient, 'retireProjectFiniteExecution'> & Readonly<{
  readInferenceWorker: () => DeferredInferenceWorker | null;
  stopInferenceWorker: () => Promise<void>;
}> {
  // The same authenticated constructor facts used by Machine work-summary
  // composition. A later claim cannot choose its Account, Home or installation.
  const automationHomeId = params.requesterServerId ?? configuration.activeServerId;
  const readMachineSkillHomeUrl = captureServerHttpBaseUrl();
  const automationAccountId = readAccountIdFromToken(params.credentials.token);
  const automationInstallationId = readInstallationIdentityIfExistsSync()?.installationId;
  const restrictedMachineScope = readRestrictedMachineCredentialScope(params.credentials.token);
  const runnerBrokerReadinessApplication = createRunnerBrokerReadinessApplicationLifecycle({
    checkLocalCurrentness: async (currentness, signal) => await providerBrokerApplication()
      ?.checkRunnerCredentialSelectionCurrentness(currentness, signal) ?? { kind: 'update_required' },
  });
  let connectedApiMachine: ApiMachineClient | null = null;
  let unsubscribeLocalServiceSummary: (() => void) | null = null;
  let unsubscribeLocalServiceConnection: (() => void) | null = null;
  let unsubscribeResourcePublication: (() => void) | null = null;
  type ProviderBrokerApplication = Awaited<ReturnType<NonNullable<typeof params.startProviderBrokerApplication>>>;
  // The `broker` Machine role owns the provider-broker application for the registered Machine: it
  // starts only while the role is active, and follows the role set. Re-created when the
  // registered Machine changes; kept across Machine transport replacement.
  let brokerRole: Readonly<{ machineId: string; runtime: MachineRoleActivationRuntime }> | null = null;
  let brokerIngressApiMachine: ApiMachineClient | null = null;
  const providerBrokerApplication = (): ProviderBrokerApplication | null =>
    (brokerRole?.runtime.get('broker')?.application as ProviderBrokerApplication | undefined) ?? null;
  const stopBrokerRole = async () => {
    const retiring = brokerRole;
    brokerRole = null;
    await retiring?.runtime.stop();
  };
  let workflowRecovery: WorkflowRecovery | null = null;
  let runWorker: AutomationWorkerHandle | undefined;
  const workflowRecoveryCancellation = new AbortController();
  const finishCreationSetup = async (machine: ApiMachineClient, homeId: string, machineId: string, requestId: string, signal: AbortSignal, startup?: true) => {
    const { finishOwnCreationSetup } = await import('@/machines/setup/managedCreationSetup');
    return await finishOwnCreationSetup({ homeId, machineId, requestId, signal, ...(startup ? { startup } : {}),
      credentials: params.credentials, serverHttpBaseUrl: readMachineSkillHomeUrl(),
      isCurrent: async () => !signal.aborted && connectedApiMachine === machine
        && !params.isShuttingDown() && configuration.activeServerId === automationHomeId,
      observeOperation: request => machine.invokeLocalMachineAction(ACTION_OPERATION_RPC_METHODS_V2.get, request, { signal }) });
  };
  let homeCreation: Promise<void> | undefined;
  /** Asked on every connection: a computer that slept goes on in the same process, and the Home may have woken it for a new Run. */
  const finishHomeCreationFromHome = (machine: ApiMachineClient, machineId: string): void => {
    if (restrictedMachineScope !== undefined || homeCreation) return;
    const { signal } = workflowRecoveryCancellation;
    homeCreation = (async () => {
      const homeId = await params.resolveCurrentServerIdentityId?.();
      if (!homeId) return;
      const { finishHomeCreation } = await import('@/machines/setup/finishHomeCreation');
      await finishHomeCreation({ homeId, machineId, signal, credentials: params.credentials, serverHttpBaseUrl: readMachineSkillHomeUrl(),
        isCurrent: async () => !signal.aborted && connectedApiMachine === machine && !params.isShuttingDown(),
        finishSetup: requestId => finishCreationSetup(machine, homeId, machineId, requestId, signal, true) });
    })().catch(error => {
      if (!signal.aborted) logger.warn('[DAEMON RUN] Could not finish what this computer was made for', serializeAxiosErrorForLog(error));
    }).finally(() => { homeCreation = undefined; });
  };
  let workspaceSyncReadiness: WorkspaceSyncRuntimeReadinessV1 | null = null;
  const projectWorkspaceSync = (state: DaemonState): DaemonState => workspaceSyncReadiness
    ? { ...state, workspaceSync: { v: 1, readiness: workspaceSyncReadiness } }
    : state;
  const publishWorkspaceSyncEvent = (): void => {
    const apiMachine = connectedApiMachine;
    if (!apiMachine || !workspaceSyncReadiness || (params.isPublicationQuiescing ?? params.isShuttingDown)()) return;
    void apiMachine.updateDaemonState(state => projectWorkspaceSync(state ?? { status: 'running' })).catch(() => undefined);
  };
  const publishWorkspaceSyncStatus = (): void => {
    // A daemon-state version advance invalidates demanded private reads. The
    // admitted relationship owner, never this share-wide blob, supplies detail.
    publishWorkspaceSyncEvent();
  };
  const publishWorkspaceSyncReadiness = (readiness: WorkspaceSyncRuntimeReadinessV1): void => {
    workspaceSyncReadiness = readiness;
    publishWorkspaceSyncEvent();
  };
  let worker: DeferredInferenceWorker | null = null;
  let workerMachineId: string | null = null;
  function readOrStartInferenceWorker(runtimeMachineId: string, accountId: string | null): DeferredInferenceWorker {
    if (worker && workerMachineId === runtimeMachineId) return worker;
    if (worker) throw new Error('inference_worker_machine_identity_changed');
    workerMachineId = runtimeMachineId;
    worker = createDeferredInferenceWorker(async () => {
      const [{ startVoiceInferenceWorker }, { createDaemonPublicVoiceModelPackRuntime }, { readVoiceInferencePaths }] = await Promise.all([
        import('../voiceInference/voiceInferenceWorker'),
        import('../voiceInference/publicModelPacks/runtime'),
        import('../voiceInference/voiceInferencePaths'),
      ]);
      const publicModelPacks = accountId ? createDaemonPublicVoiceModelPackRuntime({
        accountId, machineId: runtimeMachineId, happyHomeDir: configuration.happyHomeDir,
        paths: readVoiceInferencePaths(),
      }) : undefined;
      const worker = await startVoiceInferenceWorker({ publicModelPacks });
      return { worker, publicModelPacks: publicModelPacks ?? null };
    }, params.onPublicVoiceModelPackRuntimeReady);
    return worker;
  }
  let workspaceSyncService: ApiMachineClientLifecycleDependencies['workspaceSync'];
  return {
    readInferenceWorker: () => worker,
    startSharedInferenceWorkerForMachine: readOrStartInferenceWorker,
    stopInferenceWorker: async () => { await worker?.stop(); },
    // Routing attachment may fail after this client has accepted finite work.
    // Retire its existing custody even while attempt cleanup is still awaiting
    // another resource and the session-facing routing projection is null.
    retireProjectFiniteExecution: async () => await connectedApiMachine?.retireProjectFiniteExecution(),
    cliVersion: packageJson.version,
    ...(params.organizationPolicySummaryV1 ? { organizationPolicySummaryV1: params.organizationPolicySummaryV1 } : {}),
    // K5 (plan R13): published with the daemon-owned metadata and republished on each update outcome.
    readCliUpdateFacts: readCliUpdateFactsForThisCli,
    ...(params.resolveCurrentServerIdentityId ? { resolveCurrentServerIdentityId: params.resolveCurrentServerIdentityId } : {}),
    watchCliUpdateRecord: (onChange) => watchLastCliUpdateResult({
      channel: configuration.publicReleaseRing,
      processEnv: { ...process.env, HAPPIER_HOME_DIR: configuration.happyHomeDir },
      onChange,
      onError: (error) => logger.warn('[DAEMON RUN] Stopped watching the CLI update record; the next daemon start republishes it', error),
    }),
    credentials: params.credentials,
    peerMediationApi: params.api,
    ...(params.machineRoles ? { machineRoles: params.machineRoles } : {}),
    providerAccountSettings: params.providerAccountSettings,
    ...(params.providerAccountUsageStore ? { providerAccountUsageStore: params.providerAccountUsageStore } : {}),
    secretSources: params.secretSources,
    savedSecretOperationContext: params.savedSecretOperationContext,
    publicProfileRefreshHandle: params.publicProfileRefreshHandle,
    ...(params.requesterServerId ? { requesterServerId: params.requesterServerId } : {}),
    ...(params.resolveCurrentMachineExecutionOriginContext
      ? { resolveCurrentMachineExecutionOriginContext: params.resolveCurrentMachineExecutionOriginContext } : {}),
    ...(params.resolveRequesterSessionRuntimeContext
      ? { resolveRequesterSessionRuntimeContext: params.resolveRequesterSessionRuntimeContext } : {}),
    ...(params.readRequesterSessionCredentialBindings
      ? { readRequesterSessionCredentialBindings: params.readRequesterSessionCredentialBindings } : {}),
    ...(params.releaseRequesterSessionRuntimeContext
      ? { releaseRequesterSessionRuntimeContext: params.releaseRequesterSessionRuntimeContext } : {}),
    ...(params.dispatchSessionFollowOccurrence
      ? { dispatchSessionFollowOccurrence: params.dispatchSessionFollowOccurrence } : {}),
    ...(params.daemonSessionMutationCustody
      ? { daemonSessionMutationCustody: params.daemonSessionMutationCustody }
      : {}),
    ...(params.deviceLocalSecretStorage
      ? { deviceLocalSecretStorage: params.deviceLocalSecretStorage }
      : {}),
    daemonServerWorkScheduler: params.daemonServerWorkScheduler,
    ...(params.sessionLaunchActivity ? { sessionLaunchActivity: params.sessionLaunchActivity } : {}),
    ...(params.waitForExternalSessionIdentityBackfill ? { waitForExternalSessionIdentityBackfill: params.waitForExternalSessionIdentityBackfill } : {}),
    ...(params.migrateLegacySessionState ? { migrateLegacySessionState: params.migrateLegacySessionState } : {}),
    setDaemonServerWorkOnline: params.setDaemonServerWorkOnline,
    onMachineConnectionOnline: params.onMachineConnectionOnline,
    ...(params.cleanupArchivedManagedCheckout ? { cleanupArchivedManagedCheckout: params.cleanupArchivedManagedCheckout } : {}),
    removeMemberReviewWork: params.removeMemberReviewWork,
    orphanedDeadDaemonSessions: params.orphanedDeadDaemonSessions,
    ...(params.retireSessionRunnerOwnedManagedServices ? { retireSessionRunnerOwnedManagedServices: params.retireSessionRunnerOwnedManagedServices } : {}),
    isPublicationQuiescing: params.isPublicationQuiescing,
    reconcileConnectedServicesProjection: params.reconcileConnectedServicesProjection,
    recoverWorkflowRuns: async (trigger) => {
      await workflowRecovery?.(trigger);
    },
    ...(params.subscribeConnectedAccountInvalidations
      ? { subscribeConnectedAccountInvalidations: params.subscribeConnectedAccountInvalidations }
      : {}),
    ...(params.openTeamDirect ? { openTeamDirect: params.openTeamDirect } : {}),
    ...(params.prepareRunTeamCredentialProviderBinding
      ? { prepareRunTeamCredentialProviderBinding: params.prepareRunTeamCredentialProviderBinding }
      : {}),
    ...(params.readRunModelWithdrawal ? { readRunModelWithdrawal: params.readRunModelWithdrawal } : {}),
    ...(params.openAccountConnectionManagedConsumerSource
      ? { openAccountConnectionManagedConsumerSource: params.openAccountConnectionManagedConsumerSource }
      : {}),
    isShuttingDown: params.isShuttingDown,
    ...(params.mcpServers ? { mcpServers: params.mcpServers } : {}),
    ...(params.machineIrohRuntime ? { machineIrohRuntime: params.machineIrohRuntime } : {}),
    ...(params.resolveServiceExport ? { resolveServiceExport: params.resolveServiceExport } : {}),
    ...(params.onServiceExportTunnelsReady ? { onServiceExportTunnelsReady: params.onServiceExportTunnelsReady } : {}),
    ...(params.prepareServerTransportForReconnect
      ? { prepareServerTransportForReconnect: params.prepareServerTransportForReconnect }
      : {}),
    ...(params.acquireWorkspaceSyncMachineIngress
      ? { acquireWorkspaceSyncMachineIngress: params.acquireWorkspaceSyncMachineIngress }
      : {}),
    ...(params.acquireLocalServicePreviewApplication
      ? { acquireLocalServicePreviewApplication: params.acquireLocalServicePreviewApplication }
      : {}),
    ...(params.resolveLocalServicePreviewApplication
      ? { resolveLocalServicePreviewApplication: params.resolveLocalServicePreviewApplication }
      : {}),
    ...(params.getServerFeaturesSnapshot
      ? { getServerFeaturesSnapshot: params.getServerFeaturesSnapshot }
      : {}),
    ...(params.subscribeServerFeaturesSnapshot
      ? { subscribeServerFeaturesSnapshot: params.subscribeServerFeaturesSnapshot }
      : {}),
    ...(params.resolvePeerMediationTrustRoots
      ? { resolvePeerMediationTrustRoots: params.resolvePeerMediationTrustRoots }
      : {}),
    createConnectedApiMachine: async (registeredMachine) => {
      const { createMachineSkillHostService, resolveMachineSkillInstallTarget } = await import('@/prompts/skills/machineInstall/machineSkillHost');
      const workspaceRuntime = params.createWorkspaceSyncRuntime
          ? await params.createWorkspaceSyncRuntime({
            machineId: registeredMachine.id,
            onReadinessPublished: publishWorkspaceSyncReadiness,
            onStatusPublished: publishWorkspaceSyncStatus,
          })
        : null;
      const workspaceSyncHandoffAdapter = workspaceRuntime?.handoffAdapter
        ?? params.workspaceSyncHandoffAdapter;
      const workspaceSync = workspaceRuntime?.workspaceSync ?? params.workspaceSync;
      workspaceSyncService = workspaceSync;
      // Optional Skills demand is bound before connection; unavailable Home identity
      // does not prevent unrelated daemon startup. The next existing bootstrap may recover it.
      const machineSkillTarget = await resolveMachineSkillInstallTarget({ serverId: automationHomeId,
        serverHttpBaseUrl: readMachineSkillHomeUrl(), machineId: registeredMachine.id }).catch(error => {
          logger.debug('[DAEMON RUN] Machine Skill install Home unavailable', { message: String(error) });
          return null;
        });
      if (!machineSkillTarget) logger.debug('[DAEMON RUN] Machine Skill installs require the current Home identity');
      const apiMachine = await params.api.machineSyncClient(registeredMachine, {
            runtimeId: params.runtimeId,
            cliVersion: packageJson.version,
            publicReleaseChannel: params.publicReleaseChannel,
            startupSource: params.startupSource,
            serviceManaged: params.startupSource === 'background-service',
            ...(params.serviceLabel ? { serviceLabel: params.serviceLabel } : null),
          }, {
            ...(params.projectOpenReceiptPersistence !== undefined
              ? { projectOpenReceiptPersistence: params.projectOpenReceiptPersistence } : {}),
            controlPort: params.controlPort,
            predecessorDaemonPid: params.predecessorDaemonPid,
            ...(workspaceRuntime || params.projectPluginDaemonState ? {
              projectDaemonStateOnConnect: (state: DaemonState) => projectWorkspaceSync(
                params.projectPluginDaemonState?.(state) ?? state,
              ),
            } : {}),
            acquireServiceExportForward: params.acquireServiceExportForward,
            onScopedSessionGrantPublished: params.onScopedSessionGrantPublished,
            onMachineControlReadinessChange: ready => {
              params.onMachineControlReadinessChange?.(ready);
              if (ready) finishHomeCreationFromHome(apiMachine, registeredMachine.id);
            },
            ...(params.resolveCurrentServerIdentityId ? { resolveCurrentServerIdentityId: params.resolveCurrentServerIdentityId } : {}),
            homeApplicationUrl: params.homeApplicationUrl,
            isDaemonQuiescing: params.isPublicationQuiescing ?? params.isShuttingDown,
            readSpawnFailureLimits: params.readSpawnFailureLimits,
            readMachineEffectiveCores: params.readMachineEffectiveCores,
            ...(params.readKnownProjectRoots ? { readKnownProjectRoots: params.readKnownProjectRoots } : {}),
            readMachineSecurityAgentUse: params.readMachineSecurityAgentUse,
            readMachineSecurityPrivateRoutes: params.readMachineSecurityPrivateRoutes,
            ...(params.readRequesterNativeOfferedModel
              ? { readRequesterNativeOfferedModel: params.readRequesterNativeOfferedModel }
              : {}),
            ...(params.multiProviderPoolLaunch
              ? { multiProviderPoolLaunch: params.multiProviderPoolLaunch }
              : {}),
            agentIsolation: params.agentIsolation,
            ownerRemainder: params.ownerRemainder,
            ...(params.waitForSessionStop ? { waitForSessionStop: params.waitForSessionStop } : {}),
            ...(machineSkillTarget ? { machineSkillInstalls: {
              target: machineSkillTarget, libraryServerIdentityId: machineSkillTarget.serverIdentityId,
              refresh: async ({ signal, artifactIds }) => {
                const { readStoredCredentialsForServerId, sameStoredCredentials } = await import('@/persistence');
                signal.throwIfAborted();
                if (params.isShuttingDown() || !sameStoredCredentials(params.credentials,
                  await readStoredCredentialsForServerId(automationHomeId))) return;
                signal.throwIfAborted();
                const currentTarget = await resolveMachineSkillInstallTarget({ serverId: automationHomeId,
                  serverHttpBaseUrl: readMachineSkillHomeUrl(), machineId: registeredMachine.id, signal });
                if (!currentTarget || currentTarget.serverIdentityId !== machineSkillTarget.serverIdentityId) return;
                const service = createMachineSkillHostService({ credentials: params.credentials, serverId: automationHomeId,
                  serverHttpBaseUrl: readMachineSkillHomeUrl(), target: currentTarget });
                const outcome = await service.refresh({ signal, ...(artifactIds ? { artifactIds } : {}) });
                if (outcome.row.status === 'conflict' || outcome.row.status === 'unavailable') {
                  logger.warn('[DAEMON RUN] Machine Skill refresh receipt unavailable', { status: outcome.row.status });
                }
              },
            } } : {}),
            ...(params.requesterServerId && params.resolveRequesterSessionRuntimeContext && params.releaseRequesterSessionRuntimeContext ? {
              requesterSessionRuntime: { serverId: params.requesterServerId,
                resolve: params.resolveRequesterSessionRuntimeContext, release: params.releaseRequesterSessionRuntimeContext,
                ...(params.readSessionRequester ? { readSessionRequester: params.readSessionRequester } : {}),
                ...(params.stopRequesterSessionForHandoff ? { stopForHandoff: params.stopRequesterSessionForHandoff } : {}) },
            } : {}),
            ...(params.readLiveSessionRpcEncryption ? { readLiveSessionRpcEncryption: params.readLiveSessionRpcEncryption } : {}),
            ...(params.managedActivity ? { managedActivity: params.managedActivity } : {}),
            ...(params.machineReboot ? { machineReboot: params.machineReboot } : {}),
            ...(params.onMachineMetadataChanged ? { onMachineMetadataChanged: params.onMachineMetadataChanged } : {}),
            onWorkflowReplyReturned: async workflowRunId => {
              if (connectedApiMachine !== apiMachine || (params.isPublicationQuiescing ?? params.isShuttingDown)()) return;
              await workflowRecovery?.('control', undefined, workflowRunId);
            },
            ...(params.onProjectOperationInspection ? { onProjectOperationInspection: params.onProjectOperationInspection } : {}),
            ...(params.directPeerServerLifecycle ? { directPeerServerLifecycle: params.directPeerServerLifecycle } : {}),
            ...(params.liveStreamCaptureRegistry ? { liveStreamCaptureRegistry: params.liveStreamCaptureRegistry } : {}),
            resolveHostedSessionWorkingDirectory: params.resolveHostedSessionWorkingDirectory,
            ...(workspaceSyncHandoffAdapter
              ? { workspaceSyncHandoffAdapter }
              : {}),
            ...(workspaceSync ? { workspaceSync } : {}),
            ...(params.openManagedProjectWorkspace ? { openManagedProjectWorkspace: params.openManagedProjectWorkspace } : {}),
            ...(params.withSessionAccountContext ? { withSessionAccountContext: params.withSessionAccountContext } : {}),
            ...(workspaceRuntime?.createProjectFiniteRuntime
              ? { createProjectFiniteRuntime: workspaceRuntime.createProjectFiniteRuntime }
              : {}),
            ...(workspaceRuntime?.readProjectFiniteLoad
              ? { readProjectFiniteLoad: workspaceRuntime.readProjectFiniteLoad }
              : {}),
            getServerFeaturesSnapshot: params.getServerFeaturesSnapshot,
            onHomeGovernanceChanged: params.onHomeGovernanceChanged,
            onAccountKeyReceived: params.onAccountKeyReceived,
            onPublicProfileChanged: () => {
              if (connectedApiMachine !== apiMachine || (params.isPublicationQuiescing ?? params.isShuttingDown)()) return;
              params.publicProfileRefreshHandle?.trigger();
            },
            ...(params.refreshServerFeaturesSnapshot || params.getServerFeaturesSnapshot
              ? {
                  resolveServerFeaturesSnapshot: async () => {
                    const snapshot = params.getServerFeaturesSnapshot?.();
                    if (snapshot?.status === 'ready') return snapshot;
                    return await params.refreshServerFeaturesSnapshot?.() ?? snapshot;
                  },
                }
              : {}),
      });
      connectedApiMachine = apiMachine;
      unsubscribeResourcePublication?.();
      unsubscribeResourcePublication = params.machineResourceSummary?.attachPublication(apiMachine,
        () => connectedApiMachine !== apiMachine || (params.isPublicationQuiescing ?? params.isShuttingDown)()) ?? null;
      unsubscribeLocalServiceSummary?.();
      unsubscribeLocalServiceConnection?.();
      const localServices = params.localServiceSummary;
      if (localServices) {
        let online = false;
        const publishSummary = (): void => {
          if (!online || connectedApiMachine !== apiMachine || (params.isPublicationQuiescing ?? params.isShuttingDown)()) return;
          // The existing transport may defer/retry this handler. Read the live projection
          // at that boundary so an older attempt cannot restore a superseded count.
          void apiMachine.updateDaemonState((state) => ({
            ...(state ?? { status: 'running' as const }),
            localServices: localServices.getSummary(),
          })).catch((error) => logger.warn('[DAEMON RUN] Local-service summary publication failed', error));
        };
        unsubscribeLocalServiceSummary = localServices.subscribeSummary(publishSummary);
        unsubscribeLocalServiceConnection = apiMachine.onConnectionStateChange((state) => {
          const wasOnline = online;
          online = state.phase === 'online';
          if (!online || wasOnline) return;
          publishSummary();
          void localServices.refreshInventoryNow().catch((error) => {
            logger.debug('[DAEMON RUN] Local-service summary refresh failed', error);
          });
        });
      }
      const createWorkflowRecovery = params.createWorkflowRecoveryForMachine;
      let recoverWorkflowRuns: Promise<WorkflowRecovery> | undefined;
      workflowRecovery = createWorkflowRecovery && restrictedMachineScope === undefined
        ? async (trigger, signal, workflowRunId) => {
            const recover = await (recoverWorkflowRuns ??= (async () => {
              // Startup recovery reads this installed Account's storage. Carry
              // that same held identity into the host-private native reader.
              const serverIdentityId = await params.resolveCurrentServerIdentityId?.() ?? null;
              const requesterWorkAttributionV1 = projectDaemonRequesterWorkAttribution(
                automationAccountId && automationInstallationId ? { serverId: automationHomeId,
                  custodianAccountId: automationAccountId, machineId: registeredMachine.id,
                  installationId: automationInstallationId } : null,
                serverIdentityId,
              );
              return createWorkflowRecovery({
                machineId: registeredMachine.id,
                stopExecutingTerminalRun: (runId, attempt) => runWorker?.stopExecutingTerminalRun?.(runId, attempt) === true,
                ...(serverIdentityId ? { serverIdentityId } : {}),
                ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
                machineAdmissionTransport: async (request, options) =>
                  await apiMachine.enqueueSessionPendingByMachine(request, options),
                machineActionDirectTargetTransport: {
                  machineId: registeredMachine.id,
                  machineServiceAction: request => apiMachine.executeMachineServiceAction(request),
                  invoke: async (method, request, options) => {
                    const local = options?.localActionContext;
                    const caller = local?.actionCaller;
                    const recoveryStop = method === RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_STOP_MANAGED
                      && local?.bypassApprovals && caller?.kind === 'workflowRun';
                    const stamp = recoveryStop ? local.requesterWorkAttributionV1 ?? requesterWorkAttributionV1 : requesterWorkAttributionV1;
                    const invokeOptions = { ...options, ...(stamp ? { localActionContext: { ...local, requesterWorkAttributionV1: stamp } } : {}) };
                    if (!recoveryStop || options?.rpcContext || options?.admissionResult || !serverIdentityId || !requesterWorkAttributionV1
                      || stamp?.accountId !== requesterWorkAttributionV1.accountId || stamp.serverId !== serverIdentityId
                      || stamp.machineId !== registeredMachine.id || stamp.installationId !== requesterWorkAttributionV1.installationId) {
                      return await apiMachine.invokeLocalMachineAction(method, request, invokeOptions);
                    }
                    const stop = LocalServiceRunDatabaseStopInputV1Schema.safeParse(readMachineTargetedActionRpcInputV1(request));
                    if (!stop.success || stop.data.machineId !== registeredMachine.id || stop.data.correlation.runId !== caller.runId
                      || local.executionRunWorkflowRunId !== caller.runId) {
                      return await apiMachine.invokeLocalMachineAction(method, request, invokeOptions);
                    }
                    // Installed recovery reads only its authenticated Account's Runs. Lend that
                    // same custody to this Run's database Stop, including its private Secret operation.
                    const { accountId, machineId, installationId } = requesterWorkAttributionV1;
                    const machineAdmission: NonNullable<RpcHandlerContext['machineAdmission']> = {
                      actorAccountId: accountId, custodianAccountId: accountId, machineId, installationId,
                      role: 'manage', encryptionMode: apiMachine.getMachineEncryptionMode(),
                    };
                    const signal = options?.signal;
                    const isCurrent = () => !signal?.aborted && !workflowRecoveryCancellation.signal.aborted
                      && connectedApiMachine === apiMachine && !params.isShuttingDown()
                      && configuration.activeServerId === automationHomeId
                      && readInstallationIdentityIfExistsSync()?.installationId === installationId;
                    const verifyMachineAdmissionCurrent = async () => isCurrent()
                      && await params.resolveCurrentServerIdentityId?.() === serverIdentityId && isCurrent();
                    const { prepareRequesterSessionBootstrap } = await import('../sessionEncryption/requesterSessionCredentials');
                    const prepared = await prepareRequesterSessionBootstrap({
                      ownRequestEvidence: { kind: 'admitted' }, credentials: params.credentials,
                      attribution: { ...requesterWorkAttributionV1, serverId: automationHomeId }, homeServerIdentityId: serverIdentityId,
                      boundary: { serverId: automationHomeId, serverHttpBaseUrl: readMachineSkillHomeUrl(), happyHomeDir: configuration.happyHomeDir },
                      machineAdmission, verifyMachineAdmissionCurrent, ...(signal ? { signal } : {}),
                    }).catch(() => null);
                    try {
                      return await apiMachine.invokeLocalMachineAction(method, request, {
                        ...invokeOptions,
                        rpcContext: { machineAdmission, verifyMachineAdmissionCurrent, callerAuthority: 'account_automation',
                          ...(prepared ? { requesterSessionBootstrap: prepared.admitted } : {}) },
                      });
                    } finally {
                      await prepared?.cleanupOnFailure();
                    }
                  },
                },
              });
            })());
            return await recover(trigger, signal
              ? AbortSignal.any([workflowRecoveryCancellation.signal, signal]) : workflowRecoveryCancellation.signal, workflowRunId);
          }
        : null;
      publishWorkspaceSyncEvent();
      params.prepareApiMachineForSessions?.(apiMachine);
      if (brokerRole && brokerRole.machineId !== registeredMachine.id) await stopBrokerRole();
      brokerIngressApiMachine = apiMachine;
      const startProviderBrokerApplication = params.startProviderBrokerApplication;
      if (startProviderBrokerApplication && !brokerRole) {
        const machineId = registeredMachine.id;
        brokerRole = { machineId, runtime: createMachineRoleActivationRuntime({
          ...(params.machineRoles ? { roles: params.machineRoles } : {}),
          contexts: { broker: {
            startApplication: async () => await startProviderBrokerApplication({ machineId, apiMachine }),
            setIngressLive: async (live, application) => {
              const ingressMachine = brokerIngressApiMachine;
              if (!ingressMachine) return;
              if (!live) return await ingressMachine.setProviderBrokerIngressLive(false);
              await ingressMachine.setProviderBrokerIngressLive(true, application?.accountConnectionIngress,
                application?.actionOperationIngress === true, application?.quotaReadIngress === true);
            },
          } },
        }) };
        await brokerRole.runtime.start();
      } else {
        // A replacement transport advertises the running application again.
        const application = providerBrokerApplication();
        if (application) {
          await apiMachine.setProviderBrokerIngressLive(true, application.accountConnectionIngress,
            application.actionOperationIngress === true, application.quotaReadIngress === true);
        }
      }
      return apiMachine;
    },
    prepareWorkspaceSyncSeedExport: async (request) => {
      if (!workspaceSyncService?.prepareSourceSeedExport) throw new Error('Workspace sync source seed is unavailable');
      return await workspaceSyncService.prepareSourceSeedExport(request);
    },
    prepareWorkspaceSyncResolutionExport: async (request, context) => {
      if (!workspaceSyncService?.prepareConflictResolutionExport) throw new Error('Reviewed workspace conflict export is unavailable');
      return await workspaceSyncService.prepareConflictResolutionExport(request, context);
    },
    attachTransferRuntimeStatePublisher: async (connectedApiMachine) => {
      if (!params.transferRuntimeStatePublisher) return;
      await params.transferRuntimeStatePublisher.attachApiMachine(connectedApiMachine);
    },
    startAutomationWorkerForMachine: async (runtimeMachineId) => {
      if (params.isShuttingDown()) return null;
      const automationApiMachine = connectedApiMachine;
      const trustedSessionStartup = (machine: ApiMachineClient): WorkflowSessionStartup => createTrustedWorkflowSessionStartup(input => {
        const installation = readInstallationIdentityIfExistsSync();
        const authorization = input.actionAdmission!.context.externalActionExecutionAuthorization!;
        const projection = authorization.requesterHttpProjection;
        if (!projection) throw new WorkflowSessionCompositionError('credential_scope_denied');
        const rpcContext = createRequesterAccountOperationContext({ machineId: runtimeMachineId,
          custodianAccountId: automationAccountId, installationIdentity: installation })(machine, {
            authorization, isCurrent: projection.isCurrent,
          });
        const invoke: NonNullable<WorkflowSessionStartupHost['machineActionDirectTargetTransport']>['invoke'] =
          (method, request, options) => machine.invokeLocalMachineAction(method, request, { ...options, rpcContext });
        return {
          serverId: automationHomeId, machineId: runtimeMachineId, rpcContext,
          shutdownSignal: params.admissionDrain?.shutdownSignal,
          readMachineMetadataSnapshot: () => machine.getMachineMetadataSnapshot(),
          ...(installation ? { sessionCreationInstallation: installation } : {}),
          machineActionDirectTargetTransport: { machineId: runtimeMachineId, invoke },
          observeExecution: observed => machine.observeActionExecution(observed),
          transport: operation => ({
            // The Action owner already normalized this private request. Enter the
            // daemon spawn owner directly with its admitted requester custody.
            spawn: (request, options) => params.spawnSession({ ...request, ...options,
              spawnActionContext: options?.localActionContext, projectSetupOperation: operation,
              workflowHomeReadConnection: input.homeReadConnection }),
            resolveSpawnSessionByNonce: async (spawnNonce, options) => normalizeSpawnSessionNonceResolution(
              await invoke(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE,
                { spawnNonce }, options?.signal ? { signal: options.signal } : undefined)),
          }),
          observeOperation: (operation, options) => invoke(ACTION_OPERATION_RPC_METHODS_V2.get,
            { operationId: operation.operationId, ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
              ...(options.includeSetupReview ? { includeSetupReview: true } : {}),
              ...(options.sinceRevision !== undefined ? { sinceRevision: options.sinceRevision } : {}) },
            options.signal ? { signal: options.signal } : undefined),
          cancelOperation: operation => invoke(ACTION_OPERATION_RPC_METHODS_V1.cancel, { operationId: operation.operationId }),
          cleanupOnFailure: async () => {},
        };
      });
      const releaseCompletedWorkflowRuns: NonNullable<Parameters<typeof createProductionWorkflowRunCoordinator>[0]['onCommittedTransition']> = async ({ run }) => {
        if (!isTerminalAutomationRunStateV3(run.state)) return;
        try { await automationApiMachine?.releaseCompletedWorkflowRuns(run.id, run.ownerAccountId); }
        catch { logger.warnLocalFile('[Workflow] Could not release completed Execution Runs', { runId: run.id }); }
      };
      const createCoordinator = params.createWorkflowRunCoordinatorForMachine;
      type CoordinatorOptions = Parameters<NonNullable<typeof createCoordinator>>[0];
      type EnrolledAdmission = NonNullable<CoordinatorOptions['enrolledRunAdmission']>;
      const isCurrent = () => !params.isShuttingDown() && connectedApiMachine === automationApiMachine
        && configuration.activeServerId === automationHomeId;
      const makeEnrolledRunCredentials = (admission: EnrolledAdmission, credentials: StoredCredentials) => ({
        kind: 'requester' as const, credentials, attribution: Object.freeze({ serverId: automationHomeId,
          accountId: admission.machineAdmission.actorAccountId, machineId: runtimeMachineId,
          installationId: admission.machineAdmission.installationId }),
      });
      const coordinateEnrolled = async (claim: import('../workflows/worker').WorkflowClaimForCoordination,
        enrolledRunAdmission: EnrolledAdmission, runCredentials: ReturnType<typeof makeEnrolledRunCredentials>,
        options?: Pick<CoordinatorOptions, 'copyScheduledProjectFiles' | 'homeMadeOwnComputer'> & { homeServerIdentityId?: string }) => {
        if (!createCoordinator || !automationApiMachine || !isCurrent()) throw new Error('restricted_run_placement_unavailable');
        const { bindClaimedWorkflowBootstrap } = await import('../agentIsolation/verifiedExternalActionRequester');
        const { heldWorkflowRun, pressedWorkflowRun } = runCredentials.credentials;
        const admittedHostWorkflowRequester = bindClaimedWorkflowBootstrap(enrolledRunAdmission.machineAdmission, claim.runId, {
          credentials: { ...(heldWorkflowRun ? { heldWorkflowRun } : {}), ...(pressedWorkflowRun ? { pressedWorkflowRun } : {}) },
          attribution: runCredentials.attribution,
          homeServerIdentityId: options?.homeServerIdentityId,
          reviewAuthorization: enrolledRunAdmission.pressed?.reviewAuthorization,
        });
        const run = await createCoordinator({
          machineId: runtimeMachineId, requesterWorkAttributionV1: runCredentials.attribution, enrolledRunAdmission,
          homeReadConnection: automationApiMachine.homeReadConnection,
          resolveActionRequesterContext: async () => ({
            machineAdmission: enrolledRunAdmission.machineAdmission,
            verifyMachineAdmissionCurrent: enrolledRunAdmission.verifyMachineAdmissionCurrent,
          }),
          cloneEnrolledRepository: async (project, signal) => {
            const { cloneEnrolledWorkflowRepository } = await import('../workflows/cloneEnrolledWorkflowRepository');
            return await cloneEnrolledWorkflowRepository({ project, signal, runId: claim.runId,
              credentials: runCredentials.credentials, admission: enrolledRunAdmission,
              homeId: await params.resolveCurrentServerIdentityId?.() ?? null, machineId: runtimeMachineId });
          },
          ...options, onCommittedTransition: releaseCompletedWorkflowRuns, runCredentials,
          machineAdmissionTransport: (request, requestOptions) => automationApiMachine.enqueueSessionPendingByMachine(request, requestOptions),
          machineActionDirectTargetTransport: {
            machineId: runtimeMachineId,
            workflowRunId: claim.runId,
            machineSetupApply: async request => {
              const { createInstalledMachineSetupApply } = await import('@/machines/setup/machineSetupAction');
              return createInstalledMachineSetupApply({ apiMachine: automationApiMachine, machineId: runtimeMachineId,
                installation: readInstallationIdentityIfExistsSync(), ownerRemainder: params.ownerRemainder,
                resolveHomeId: async () => await params.resolveCurrentServerIdentityId?.(),
                resolveIngress: () => enrolledRunAdmission })(request);
            },
            invoke: (method, request, requestOptions) => automationApiMachine.invokeLocalMachineAction(method, request, {
              ...requestOptions,
              rpcContext: requestOptions?.rpcContext ?? { ...enrolledRunAdmission, callerAuthority: 'account_automation' as const },
              executionRunWorkflowRunId: requestOptions?.executionRunWorkflowRunId
                ?? requestOptions?.localActionContext?.executionRunWorkflowRunId ?? claim.runId,
              admissionResult: requestOptions?.admissionResult ?? (requestOptions?.localActionContext?.scmSessionWorkspace
                ? undefined : { ok: true, admittedHostWorkflowRequester }),
            }),
          },
        });
        return await run(claim);
      };
      const coordinatePressed = async (claim: import('../workflows/worker').WorkflowClaimForCoordination,
        start: import('../workflows/runInstalledRestrictedWorkflowFirstStart').PressedRestrictedWorkflowStart) => {
        const { machineAdmission, birth, providerSignIns, signIns, reviewStart } = start;
        let { kept } = start;
        const { bindPressedRestrictedStartToCredentials, bindKeptStartToCredentials } = await import('../workflows/restrictedWorkflowRunClaimPlaintext');
        if (kept?.mode === 'e2ee' && claim.acceptedEnvelope !== undefined) {
          const [{ createWorkflowRunStorageClient }, { parseRunSnapshot }] = await Promise.all([
            import('../workflows/workflowRunStorageClient'), import('../workflows/production'),
          ]);
          const signal = claim.storageSignal && claim.signal ? AbortSignal.any([claim.storageSignal, claim.signal]) : claim.storageSignal ?? claim.signal;
          const snapshot = claim.workflowSnapshot ? { ...claim.workflowSnapshot, acceptedEnvelope: claim.acceptedEnvelope }
            : parseRunSnapshot(await createWorkflowRunStorageClient({ token: params.credentials.token, machineId: runtimeMachineId, pressedRunId: claim.runId })
              .execute({ operation: 'get', runId: claim.runId }, signal ? { signal } : {}));
          const { keyCensus } = snapshot;
          const envelope = keyCensus.callerDataEncryptionKey ?? keyCensus.dataEncryptionKey;
          if (!envelope || keyCensus.runId !== claim.runId || keyCensus.ownerAccountId !== machineAdmission.actorAccountId
            || snapshot.acceptedEnvelope !== claim.acceptedEnvelope) {
            return { state: 'failed' as const, reason: 'content_unavailable' };
          }
          const armed = kept.start;
          kept = { mode: 'e2ee', homeId: kept.homeId, start: { ...armed, recipientKeyEnvelopes: armed.recipientKeyEnvelopes.map(owner => ({ ...owner,
            encryptedDataKey: envelope })) } };
          claim = { ...claim, loadedSnapshot: snapshot };
        }
        const recipientFingerprint = birth?.accountXWingPublicKeyFingerprint
          ?? (kept?.mode === 'e2ee' ? kept.start.ownerWriteRecipient.bindingFingerprint : undefined);
        let namedSessions: NonNullable<StoredCredentials['heldWorkflowRun']>['birth']['namedSessions'];
        if (kept?.mode === 'e2ee' && kept.namedSessions?.length) {
          const { openKeptWorkflowSession } = await import('../workflows/keptWorkflowSession');
          const home = { token: params.credentials.token, serverId: automationHomeId, serverHttpBaseUrl: readMachineSkillHomeUrl() };
          const place = { homeId: kept.homeId, accountId: machineAdmission.actorAccountId,
            machineId: runtimeMachineId, installationId: machineAdmission.installationId };
          namedSessions = (await Promise.all(kept.namedSessions.map(session => openKeptWorkflowSession({ session, home, place }))))
            .filter(opened => typeof opened === 'object');
        }
        const verifyMachineAdmissionCurrent = async () => !claim.signal?.aborted && isCurrent();
        const installation = reviewStart && readInstallationIdentityIfExistsSync();
        const reviewAuthorization = reviewStart && installation
          ? await (await import('@/api/externalActionExecutionAuthorization')).projectExternalActionRequesterHttpAuthorization({
            authorization: reviewStart, target: reviewStart.binding.target, serverId: automationHomeId,
            serverIdentityId: reviewStart.binding.serverIdentityId, serverHttpBaseUrl: readMachineSkillHomeUrl(),
            installationId: installation.installationId, privateKey: installation.privateKey,
            rootAdmitted: true, isCurrent: verifyMachineAdmissionCurrent,
          })
          : undefined;
        const enrolledRunAdmission = {
          machineAdmission,
          verifyMachineAdmissionCurrent,
          pressed: { runId: claim.runId, accountCurrentness: claim.accountCurrentness,
            ...(recipientFingerprint ? { recipientFingerprint } : {}),
            ...(reviewAuthorization ? { reviewAuthorization } : {}) },
        };
        return await coordinateEnrolled(claim, enrolledRunAdmission, makeEnrolledRunCredentials(enrolledRunAdmission,
          kept ? bindKeptStartToCredentials(params.credentials, claim.runId, machineAdmission.actorAccountId, kept, namedSessions)
            : bindPressedRestrictedStartToCredentials(params.credentials, claim.runId, machineAdmission.actorAccountId, birth, providerSignIns, signIns)),
          { homeServerIdentityId: kept?.mode === 'e2ee' ? kept.homeId : undefined });
      };
      if (restrictedMachineScope !== undefined) {
        const scope = restrictedMachineScope;
        const installation = readInstallationIdentityIfExistsSync();
        if (!scope || !automationApiMachine || !createCoordinator || !automationAccountId
          || scope.machineId !== runtimeMachineId || installation?.installationId !== scope.installationId
          || scope.homeId !== await params.resolveCurrentServerIdentityId?.()) return null;
        const [
          { createInstalledRestrictedWorkflowFirstStartWorker, describeRestrictedStartError },
          { readInstalledRestrictedRunGrant },
          { readOrCreateInstallationXWingSeed },
          { createAutomationClaimClient },
          { readConfirmedRestrictedMachineInstallation },
          { resolveAutomationPollingConfig },
          { bindRestrictedStartToCredentials },
        ] = await Promise.all([
          import('../workflows/runInstalledRestrictedWorkflowFirstStart'),
          import('../machineIdentity/machineRegistrationStore'),
          import('../identity/store'),
          import('../automation/automationClaimClient'),
          import('../machineIdentity/pairedInstallationBinding'),
          import('../automation/automationScheduler'),
          import('../workflows/restrictedWorkflowRunClaimPlaintext'),
        ]);
        const verifyMachineAdmissionCurrent = async () => isCurrent();
        const confirmedInstallation = scope.managedEnrollment ? await readConfirmedRestrictedMachineInstallation({
          scope, token: params.credentials.token, serverId: automationHomeId,
        }) : null;
        if (!isCurrent()) return null;
        const claimClient = createAutomationClaimClient({ token: params.credentials.token });
        const coordinate = async (claim: import('../workflows/worker').WorkflowClaimForCoordination,
          enrolledRunAdmission: EnrolledAdmission, credentials: StoredCredentials,
          launchFacts?: import('@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1').RestrictedWorkflowFirstStart['launchFacts']) => {
          if (!isCurrent()) throw new Error('restricted_run_placement_unavailable');
          const restrictedAdmission = enrolledRunAdmission.machineAdmission;
          const runCredentials = makeEnrolledRunCredentials(enrolledRunAdmission, credentials);
          const copyScheduledProjectFiles = params.createScheduledProjectWorkspaceCopy?.({
            client: automationApiMachine, homeId: scope.homeId, accountId: restrictedAdmission.actorAccountId,
            machineId: runtimeMachineId, installation, runCredentials,
            ...(confirmedInstallation?.hostedDelegation?.delegate.kind === 'home'
              && confirmedInstallation.hostedInstallationBinding && scope.managedEnrollment && launchFacts ? { hosted: {
                binding: confirmedInstallation.hostedInstallationBinding, managedId: scope.managedEnrollment.managedId, launchFacts,
              } } : {}),
          });
          return await coordinateEnrolled(claim, enrolledRunAdmission, runCredentials, {
            homeServerIdentityId: scope.homeId,
            ...(copyScheduledProjectFiles ? { copyScheduledProjectFiles } : {}),
            ...(confirmedInstallation?.hostedDelegation?.delegate.kind === 'home' ? { homeMadeOwnComputer: true as const } : {}),
          });
        };
        type WorkerOptions = Parameters<typeof createInstalledRestrictedWorkflowFirstStartWorker>[0];
        const installed = {
          serverId: automationHomeId, homeId: scope.homeId, accountId: automationAccountId,
          machineId: scope.machineId, installationId: scope.installationId,
          leaseDurationMs: resolveAutomationPollingConfig(process.env).leaseDurationMs,
          loadInstallationXWingSeed: () => readOrCreateInstallationXWingSeed(installation),
          claimRun: claimClient.claimRun, heartbeatRun: claimClient.heartbeatRun, failRun: claimClient.failRun,
          canStart: isCurrent,
          reportResult: (result => reportRestrictedWorkflowFirstStartResult(result, scope.managedEnrollment?.requestId)) satisfies WorkerOptions['reportResult'],
          reportError: (error => logger.warnLocalFile('[Workflow] The Run\'s start broke off on this computer', {
            runId: scope.managedEnrollment?.requestId, ...describeRestrictedStartError(error),
          })) satisfies WorkerOptions['reportError'],
        };
        const worker = scope.managedEnrollment && !scope.managedEnrollment.pressedWorkflow ? createInstalledRestrictedWorkflowFirstStartWorker({
          ...installed, managedEnrollment: scope.managedEnrollment,
          ...(confirmedInstallation?.hostedDelegation ? {
            hostedDelegation: confirmedInstallation.hostedDelegation,
            installationPublicFacts: confirmedInstallation.installationPublicFacts,
          } : { readGrant: readInstalledRestrictedRunGrant }),
          finishCreationSetup: async setup => {
            const { finishArmedCreationSetup } = await import('@/machines/setup/armedCreationSetup');
            return await finishArmedCreationSetup({ ...setup, homeId: scope.homeId, machineId: scope.machineId,
              accountId: automationAccountId, installationId: scope.installationId, host: automationApiMachine });
          },
          coordinate: async (claim, start) => await coordinate(claim, {
            machineAdmission: { actorAccountId: automationAccountId, custodianAccountId: automationAccountId,
              machineId: runtimeMachineId, installationId: installation.installationId, role: 'manage', encryptionMode: claim.accountCurrentness.mode },
            verifyMachineAdmissionCurrent,
          }, bindRestrictedStartToCredentials(params.credentials, claim.runId, start), start.launchFacts),
        }) : createInstalledRestrictedWorkflowFirstStartWorker({
          ...installed,
          pressedRunId: scope.managedEnrollment?.requestId,
          coordinate: coordinatePressed,
        });
        params.onAutomationWorkerStarted?.(worker);
        return worker;
      }
      const { startAutomationWorker } = await import('../automation/automationWorker');
      const { createActiveDaemonComposerMediaStageStore } = await import('@/transfers/staging/composerMediaStageStore');
      const requesterWorkAttributionV1 = automationApiMachine && automationAccountId && automationInstallationId
        ? Object.freeze({ serverId: automationHomeId, accountId: automationAccountId,
          machineId: runtimeMachineId, installationId: automationInstallationId }) : undefined;
      type CoordinateWorkflowRun = NonNullable<Parameters<typeof startAutomationWorker>[0]['coordinateWorkflowRun']>;
      const coordinateHeldRun: CoordinateWorkflowRun | null = automationApiMachine && params.createWorkflowRunCoordinatorForMachine
        ? async (claim, runCredentials) => {
          // Each claim owns its requester lifetime, including parallel leaves.
          // Ordinary local controls remain unprivileged; only this captured
          // Workflow transport carries the admitted Run's captured Account custody.
          const selectedCredentials = runCredentials.credentials;
          const selectedAttribution = runCredentials.kind === 'requester' ? runCredentials.attribution : requesterWorkAttributionV1;
          const lifetimeSignal = claim.storageSignal
            ? AbortSignal.any([workflowRecoveryCancellation.signal, claim.storageSignal]) : workflowRecoveryCancellation.signal;
          const isCurrent = async () => Boolean(selectedAttribution
            && selectedAttribution.installationId === automationInstallationId
            && connectedApiMachine === automationApiMachine && !params.isShuttingDown()
            && configuration.activeServerId === automationHomeId
            && !lifetimeSignal.aborted);
          const happyHomeDir = configuration.happyHomeDir;
          const requesterTransport = createWorkflowRunMachineTransport({ runId: claim.runId,
            machineAdmission: claim.machineAdmission,
            credentials: selectedCredentials, requesterWorkAttributionV1: selectedAttribution, isCurrent,
            boundary: { serverId: automationHomeId, serverHttpBaseUrl: readMachineSkillHomeUrl(),
              happyHomeDir,
              getObservedServerIdentityId: async () => await params.resolveCurrentServerIdentityId?.() ?? null },
            signal: lifetimeSignal,
            homeReadConnection: automationApiMachine.homeReadConnection,
            transport: { machineId: runtimeMachineId,
              prepareRequesterCredentials: automationApiMachine.prepareRequesterCredentials,
              machineServiceAction: request => automationApiMachine.executeMachineServiceAction(request),
              machineReboot: request => automationApiMachine.executeMachineRebootAction(request),
              invoke: (method, request, options) => automationApiMachine.invokeLocalMachineAction(method, request, options) },
            runActionOperation: request => automationApiMachine.runActionOperation(request),
          });
          // Only the claim of this exact Run takes what its own start kept.
          const followUpContent = takeRunFollowUpContent(claim.runId);
          const releaseRequester = async () => {
            followUpContent?.dispose();
            try {
              await requesterTransport.dispose();
            } catch {
              logger.warnLocalFile('[Workflow] Requester transport cleanup failed', { runId: claim.runId });
            } finally {
              if (selectedAttribution) await retireWorkflowRequesterCredentials({ scopeId: claim.runId,
                ...selectedAttribution, happyHomeDir,
                serverHttpBaseUrl: readMachineSkillHomeUrl() }).catch(() => {
                  // Retirement intent is already private and durable. Home
                  // unavailability cannot change the admitted Run's result.
                  logger.warnLocalFile('[Workflow] Requester custody retirement deferred', { runId: claim.runId });
                });
            }
          };
          return withWorkflowClaimRequester(claim.runId, async () => {
            claim.signal?.throwIfAborted();
            const opening = requesterTransport.resolveSavedSecretOperationContext();
            // Cancel ends the opening. The admitted requester still owns cleanup after Cancel.
            const savedSecretOperationContext = await (claim.signal ? waitForObservation(opening, claim.signal) : opening);
            if (!savedSecretOperationContext) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
            // The Run captures its admitted role independently of future trigger
            // edits, using the existing direct-Run custody and retirement owner.
            if (selectedAttribution) await retainWorkflowRequesterCredentials({ scopeId: claim.runId,
              credentials: selectedCredentials, attribution: selectedAttribution,
              happyHomeDir,
              homeServerIdentityId: await params.resolveCurrentServerIdentityId?.() ?? undefined,
              fromRunClaim: true, machineAdmission: claim.machineAdmission });
            const installation = readInstallationIdentityIfExistsSync();
            const homeId = await params.resolveCurrentServerIdentityId?.();
            const copyScheduledProjectFiles = homeId && installation && automationAccountId && await isCurrent()
              ? params.createScheduledProjectWorkspaceCopy?.({ client: automationApiMachine, homeId,
                accountId: automationAccountId, machineId: runtimeMachineId, installation, runCredentials })
              : undefined;
            const coordinate = await params.createWorkflowRunCoordinatorForMachine!({
              machineId: runtimeMachineId,
              homeReadConnection: automationApiMachine.homeReadConnection,
              onCommittedTransition: async transition => {
                const { run } = transition;
                try { automationApiMachine.settleCombinedSetupRun(run); }
                catch { logger.warnLocalFile('[Workflow] Could not save the committed Setup receipt', { runId: run.id }); }
                await releaseCompletedWorkflowRuns(transition);
              },
              runCredentials,
              ...(followUpContent ? { followUpContent } : {}),
              ...(copyScheduledProjectFiles ? { copyScheduledProjectFiles } : {}),
              savedSecretOperationContext,
              ...(selectedAttribution ? { requesterWorkAttributionV1: selectedAttribution } : {}),
              machineAdmissionTransport: async (request, options) =>
                await automationApiMachine.enqueueSessionPendingByMachine(request, options),
              machineActionDirectTargetTransport: requesterTransport.transport,
              runActionOperation: requesterTransport.runActionOperation,
              resolveActionRequesterContext: requesterTransport.resolveActionRequesterContext,
              invokeProjectFilesSource: requesterTransport.invokeProjectFilesSource,
            });
            return await coordinate({ ...claim, storageSignal: lifetimeSignal });
          }, releaseRequester);
        }
        : null;
      const coordinateWorkflowRun: CoordinateWorkflowRun | null = coordinateHeldRun && (async (claim, runCredentials, scopedClaim) => {
        if (scopedClaim) {
          const unavailable = { state: 'failed', reason: 'content_unavailable', admission: 'refused' } as const;
          const installation = readInstallationIdentityIfExistsSync();
          const homeId = await params.resolveCurrentServerIdentityId?.();
          if (!installation || installation.installationId !== automationInstallationId || !automationAccountId) return unavailable;
          // Right after a reconnect the Home, or the owner's share record, may not be known yet: the next claim asks again.
          if (!homeId) throw new Error('This computer does not know its Home yet');
          const { machineAdmission } = scopedClaim.run;
          if (!machineAdmission || !automationApiMachine) return unavailable;
          const admitted = await automationApiMachine.authorizeClaimedRequester(machineAdmission, automationAccountId, claim.signal);
          if (!admitted.ok) {
            if (machineAdmission.actorAccountId === automationAccountId) return { ...unavailable, reason: 'automation_rearm_required' };
            if (admitted.errorCode === MACHINE_OWNER_SHARE_REQUIRED) return { ...unavailable, reason: admitted.errorCode };
            throw new Error('Claimed requester admission is not available yet');
          }
          const [{ openPressedWorkflowClaim, coordinateInstalledKeptWorkflowClaim }, { readOrCreateInstallationXWingSeed }] = await Promise.all([
            import('../workflows/runInstalledRestrictedWorkflowFirstStart'),
            import('../identity/store'),
          ]);
          const installed = { machineId: runtimeMachineId, homeId,
            accountId: automationAccountId, installationId: installation.installationId, signal: claim.signal,
            loadInstallationXWingSeed: () => readOrCreateInstallationXWingSeed(installation) };
          if (scopedClaim.keptStart) return await coordinateInstalledKeptWorkflowClaim(scopedClaim, installed, claim, coordinatePressed);
          const start = await openPressedWorkflowClaim(scopedClaim, installed);
          return start ? await coordinatePressed(claim, start) : unavailable;
        }
        if (runCredentials.kind !== 'requester' || !runCredentials.armedWorkflow) return await coordinateHeldRun(claim, runCredentials);
        const { armedWorkflow, ...requester } = runCredentials;
        const [{ runRetainedArmedWorkflow }, { readOrCreateInstallationXWingSeed }] = await Promise.all([
          import('../workflows/retainedArmedWorkflow'),
          import('../identity/store'),
        ]);
        const installation = readInstallationIdentityIfExistsSync();
        const homeId = await params.resolveCurrentServerIdentityId?.();
        if (!installation || !homeId) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        return await runRetainedArmedWorkflow({ claim, requester: { ...requester, armedWorkflow }, homeId,
          home: { token: params.credentials.token, serverId: automationHomeId, serverHttpBaseUrl: readMachineSkillHomeUrl() },
          happyHomeDir: configuration.happyHomeDir, installationXWingSeed: await readOrCreateInstallationXWingSeed(installation),
          run: async (opened, credentials) => await coordinateHeldRun(opened, { ...requester, credentials }) });
      });
      const homeIdentity = await params.resolveCurrentServerIdentityId?.();
      const worker = startAutomationWorker({
        admissionDrain: params.admissionDrain,
        token: params.credentials.token,
        credentials: params.credentials,
        machineId: runtimeMachineId,
        requesterHomeServerIdentityId: homeIdentity ?? undefined,
        scheduledAttachments: {
          stages: createActiveDaemonComposerMediaStageStore({ machineId: runtimeMachineId }),
          resolveHostedSessionWorkingDirectory: async (sessionId, credentials, signal) => {
            const { readOwnSessionMachineWorkspace } = await import('@/session/machineControlLocality');
            const workspace = await readOwnSessionMachineWorkspace({
              credentials, sessionId, signal, machineId: runtimeMachineId, useRetainedFolder: true,
              serverHttpBaseUrl: readMachineSkillHomeUrl(),
              currentMachineHost: os.hostname(), currentMachineHomeDir: os.homedir(),
            });
            return workspace && !workspace.requiresManagedTarget && !workspace.ownSessionRunsAsMember ? workspace.rootPath : null;
          },
        },
        ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
        ...(coordinateWorkflowRun ? { coordinateWorkflowRun } : {}),
        ...(automationApiMachine && homeIdentity ? { finishOwnCreationSetup: async (requestId, signal) =>
          (await finishCreationSetup(automationApiMachine, homeIdentity, runtimeMachineId, requestId, signal)).failure } : {}),
        recoverWorkflowRuns: async (runId, requester, signal) => {
          if (!requester) return await workflowRecovery?.('control', signal, runId);
          if (!automationApiMachine || !params.createWorkflowRecoveryForMachine || !runId) return;
          const lifetimeSignal = signal
            ? AbortSignal.any([workflowRecoveryCancellation.signal, signal]) : workflowRecoveryCancellation.signal;
          const transport = createWorkflowRunMachineTransport({ runId, credentials: requester.credentials,
            machineAdmission: requester.machineAdmission,
            requesterWorkAttributionV1: requester.attribution,
            isCurrent: async () => connectedApiMachine === automationApiMachine && !params.isShuttingDown()
              && requester.attribution.installationId === automationInstallationId
              && configuration.activeServerId === automationHomeId,
            boundary: { serverId: automationHomeId, serverHttpBaseUrl: readMachineSkillHomeUrl(),
              happyHomeDir: configuration.happyHomeDir,
              getObservedServerIdentityId: async () => await params.resolveCurrentServerIdentityId?.() ?? null },
            signal: lifetimeSignal,
            homeReadConnection: automationApiMachine.homeReadConnection,
            transport: { machineId: runtimeMachineId,
              prepareRequesterCredentials: automationApiMachine.prepareRequesterCredentials,
              machineServiceAction: request => automationApiMachine.executeMachineServiceAction(request),
              machineReboot: request => automationApiMachine.executeMachineRebootAction(request),
              invoke: (method, request, options) => automationApiMachine.invokeLocalMachineAction(method, request, options) },
          });
          return withWorkflowClaimRequester(runId, async () => {
            const recover = await params.createWorkflowRecoveryForMachine!({ machineId: runtimeMachineId,
              stopExecutingTerminalRun: (runId, attempt) => runWorker?.stopExecutingTerminalRun?.(runId, attempt) === true,
              requesterCredentials: requester.credentials, requesterWorkAttributionV1: requester.attribution,
              ...(homeIdentity ? { serverIdentityId: homeIdentity } : {}),
              machineAdmissionTransport: (request, options) => automationApiMachine.enqueueSessionPendingByMachine(request, options),
              machineActionDirectTargetTransport: transport.transport,
              // A Run whose person's Settings can't be read now is still stopped or finished.
              savedSecretOperationContext: await transport.resolveSavedSecretOperationContext().catch(() => null) });
            return await recover('control', lifetimeSignal, runId);
          }, () => transport.dispose());
        },
        ...(connectedApiMachine
          ? {
              machineAdmissionTransport: async (request, options) =>
                await connectedApiMachine!.enqueueSessionPendingByMachine(request, options),
            }
          : {}),
      });
      runWorker = worker;
      params.onAutomationWorkerStarted?.(worker);
      return worker;
    },
    startMemoryWorkerForMachine: async (runtimeMachineId) => {
      try {
        const { prepareMemoryWorker } = await import('../memory/memoryWorker');
        return await prepareMemoryWorker({
          credentials: params.credentials,
          machineId: runtimeMachineId,
          acquireEmbeddingPack: async (presetId, signal) =>
            (await import('../inference/acquireMemoryEmbeddingPack')).acquireMemoryEmbeddingPack(worker, presetId, signal),
          reportMissingEmbeddingPack: async (report, signal) =>
            (await import('../inference/acquireMemoryEmbeddingPack')).reportMissingMemoryEmbeddingPack(worker, report, signal),
          sessionLaunchActivity: params.sessionLaunchActivity,
          getServerFeaturesSnapshot: params.getServerFeaturesSnapshot,
        });
      } catch (error) {
        if (error instanceof MemorySettingsSecretsUnavailableError) {
          throw error;
        }
        logger.warn('[DAEMON RUN] Failed to start memory worker (best-effort)', error);
        return null;
      }
    },
    startVoiceInferenceWorkerForMachine: async (runtimeMachineId, accountId) => {
      const { resolveCliFeatureDecision } = await import('@/features/featureDecisionService');
      if (resolveCliFeatureDecision({
        featureId: 'voice.daemonInference',
        env: process.env,
        serverSnapshot: params.getServerFeaturesSnapshot?.(),
      }).state !== 'enabled') {
        return null;
      }
      return readOrStartInferenceWorker(runtimeMachineId, accountId);
    },
    spawnSession: params.spawnSession,
    spawnSessionForInternalResume: params.spawnSessionForInternalResume,
    ...(params.onActivationRejected ? { onActivationRejected: params.onActivationRejected } : {}),
    stopSession: params.stopSession,
    purgeBrowserStorageForSessionDeleted: params.purgeBrowserStorageForSessionDeleted,
    ...(params.sessionRunnerStatus ? { sessionRunnerStatus: params.sessionRunnerStatus } : {}),
    awaitAgentSessionOpen: params.awaitAgentSessionOpen,
    prestartSessionHost: params.prestartSessionHost,
    isSessionAlreadyRunning: params.isSessionAlreadyRunning,
    ...(params.isSessionRespawnPending ? { isSessionRespawnPending: params.isSessionRespawnPending } : {}),
    ...(params.isSessionAgentKept ? { isSessionAgentKept: params.isSessionAgentKept } : {}),
    readStartingTrackedSessions: params.readStartingTrackedSessions,
    loadLocalSessionMetadataForHandoff: params.loadLocalSessionMetadataForHandoff,
    beforeShutdown: async () => {
      workflowRecoveryCancellation.abort();
      unsubscribeResourcePublication?.();
      unsubscribeResourcePublication = null;
      unsubscribeLocalServiceSummary?.();
      unsubscribeLocalServiceSummary = null;
      unsubscribeLocalServiceConnection?.();
      unsubscribeLocalServiceConnection = null;
      await stopBrokerRole();
      await runnerBrokerReadinessApplication.stop();
      await params.beforeShutdown();
    },
    requestShutdown: params.requestShutdown,
    directPeerServerLifecycle: params.directPeerServerLifecycle,
    directTransferRegistryHost: params.directTransferRegistryHost,
    ...(params.cancelConnectedServiceRuntimeAuthRecovery
      ? { cancelConnectedServiceRuntimeAuthRecovery: params.cancelConnectedServiceRuntimeAuthRecovery }
      : {}),
    ...(params.checkRuntimeAuthUsageLimitRecovery
      ? { checkRuntimeAuthUsageLimitRecovery: params.checkRuntimeAuthUsageLimitRecovery }
      : {}),
    ...(params.settleLostRuntimeAuthUsageLimitWait
      ? { settleLostRuntimeAuthUsageLimitWait: params.settleLostRuntimeAuthUsageLimitWait }
      : {}),
    ...(params.ownsProtectedSessionUsageLimitRecovery
      ? { ownsProtectedSessionUsageLimitRecovery: params.ownsProtectedSessionUsageLimitRecovery }
      : {}),
    ...(params.wakeRuntimeAuthRecoveryPresentation
      ? { wakeRuntimeAuthRecoveryPresentation: params.wakeRuntimeAuthRecoveryPresentation }
      : {}),
    ...(params.retryTemporaryThrottleNow
      ? { retryTemporaryThrottleNow: params.retryTemporaryThrottleNow }
      : {}),
    ...(params.cancelTemporaryThrottleRecovery
      ? { cancelTemporaryThrottleRecovery: params.cancelTemporaryThrottleRecovery }
      : {}),
    peerMediationMachineRpc: {
      ...(params.startProviderBrokerApplication
        ? {
            resolveProviderBrokerApplicationTarget: async (input) =>
              await providerBrokerApplication()?.resolveProviderBrokerApplicationTarget(input) ?? null,
            resolveExternalProviderBrokerApplicationTarget: async (input) =>
              await providerBrokerApplication()?.resolveExternalProviderBrokerApplicationTarget(input) ?? null,
          }
        : {}),
      resolveRunnerBrokerReadinessApplicationTarget: async ({ request, signal }) => {
        try {
          const authorization = await params.api.authorizeRunnerBrokerReadiness(request, signal);
          if (!doesRunnerBrokerReadinessResponseMatchRequestV1(request, authorization)) return null;
          signal.throwIfAborted();
          return await runnerBrokerReadinessApplication.prepareTarget(authorization);
        } catch {
          return null;
        }
      },
      stream: {
        captureAdapter: createDaemonMachineLiveStreamCaptureAdapter(params.liveStreamCaptureRegistry),
        ...(params.readActiveLiveStreamControlLease
          ? { readActiveControlLease: params.readActiveLiveStreamControlLease }
          : {}),
      },
      ...(params.peerMediationObservabilityEmitter
        ? { observability: params.peerMediationObservabilityEmitter }
        : {}),
    },
    ...(params.readLocalServiceInventorySnapshot
      ? { readLocalServiceInventorySnapshot: params.readLocalServiceInventorySnapshot }
      : {}),
    ...(params.resolveManagedPurposeBindingIntent
      ? {
          resolveManagedPurposeBindingIntent:
            params.resolveManagedPurposeBindingIntent,
        }
      : {}),
    ...(params.resolveManagedPurposeBindingIntentSelection
      ? { resolveManagedPurposeBindingIntentSelection: params.resolveManagedPurposeBindingIntentSelection }
      : {}),
    observeConnectedAccountTargetAvailability: params.observeConnectedAccountTargetAvailability,
    readConnectedPoolBrokerSelection: params.readConnectedPoolBrokerSelection,
    ...(params.teamCredentialShareAdmission ? { teamCredentialShareAdmission: params.teamCredentialShareAdmission } : {}),
    ...(params.teamCredentialNativeSource ? { teamCredentialNativeSource: params.teamCredentialNativeSource } : {}),
    listProviderConnectedAccountProfiles: params.listProviderConnectedAccountProfiles,
    listProviderConnectedAccountGroups: params.listProviderConnectedAccountGroups,
    ...(params.createAgentCatalogObservation
      ? { createAgentCatalogObservation: params.createAgentCatalogObservation }
      : {}),
    ...(params.connectedAccountUsage ? { connectedAccountUsage: params.connectedAccountUsage } : {}),
    connectedAccountProviderRequestAuth: params.connectedAccountProviderRequestAuth,
    ...(params.persistedTakeoverAdmissionWaiter
      ? {
          persistedTakeoverAdmissionWaiter:
            params.persistedTakeoverAdmissionWaiter,
        }
      : {}),
    ...(params.attachPersistedTakeoverAdmissionOwner
      ? {
          attachPersistedTakeoverAdmissionOwner:
            params.attachPersistedTakeoverAdmissionOwner,
        }
      : {}),
    ...(params.installExternalSessionHostOperations
      ? {
          installExternalSessionHostOperations:
            params.installExternalSessionHostOperations,
        }
      : {}),
    ...(params.readMaterializedStateObservationBinding
      ? { readMaterializedStateObservationBinding: params.readMaterializedStateObservationBinding }
      : {}),
    withSessionConfigOptionEnvironment: params.withSessionConfigOptionEnvironment,
    readSessionStartToolServers: params.readSessionStartToolServers,
    readSessionConnectedServiceAuthOptions: params.readSessionConnectedServiceAuthOptions,
    switchScopedSessionConnectedAccount: params.switchScopedSessionConnectedAccount,
    ...(params.resolveExecutionRunLiveBrokerAuthority
      ? { resolveExecutionRunLiveBrokerAuthority: params.resolveExecutionRunLiveBrokerAuthority }
      : {}),
    ...(params.externalActionIngressOwner
      ? { externalActionIngressOwner: params.externalActionIngressOwner }
      : {}),
  };
}
