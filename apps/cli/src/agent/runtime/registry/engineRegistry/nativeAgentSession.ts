import { readSessionPresetIdFromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionControlMetadataAliases';
import { createNativeAgentInputRequest, isNativeAgentTurnTerminal, isProviderAttachTerminalHost, matchesNativeAgentInput } from '@happier-dev/agents';
import { agentSessionMcpStreamableHttp } from '@happier-dev/plugin-sdk/agents/runtime';
import { formatMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { readSessionModelSelectionProviderConnectionId, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { projectNativeProviderReplacementEnvironment } from './nativeProviderReplacementEnvironment';
import { createSessionHolderAdoptedTurnReader, hasSessionHolderAdoptToken } from '@/subprocess/supervision/sessionHolder';
import { resolveSessionAgentPath, resolveSessionAgentSkills } from '@/subprocess/supervision/sessionTargetRelay';
import { SessionGoalControlFailureV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { bindToHostedSessionScope, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { readSessionGoalControlDiagnosticDetails } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { resolveNativeAgentSessionGoals } from './nativeAgentSessionGoals';
import { isSessionModeSelectionUnavailable } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { isForegroundTurnRuntimeTranscriptEvent } from '@/agent/runtime/session/events/runtimeTranscriptScope';
import { readRegistryCatalogHook } from '@/agent/catalog/runtimeEntry';
import { projectNativeVendorPluginCatalog } from '@/session/catalogControls/nativeVendorPluginCatalog';
import { projectNativeSkillCatalog } from '@/session/catalogControls/nativeSkillCatalog';
import { createHmac, randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { nativeIdleCompactionOpenPreference, resolveSessionIdleCompactionSeed } from '@/settings/agents/idleCompactionSeed';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { AsyncLock } from '@/utils/lock';
import { unwrapTerminalHostCreationError } from '@/integrations/terminal/host/errors';
import { PluginExecClientError } from '@/plugins/runtime/exec/errors';
import { probeMcpStdioServerTools } from '@/mcp/servers/probeMcpStdioServerTools';
import { isToolAllowedForSession } from '@/agent/permissions/permissionToolIdentifier';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { realpath } from 'node:fs/promises';
import { resolveHomeDirFromEnvironment } from '@/utils/path/expandHomeDirPath';
import { isAbsolute, join, relative, sep } from 'node:path';

import { AgentRuntimeJsonValueV1Schema, AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import { readProtectedSessionDataKeyScope } from '@/api/client/openSessionDataEncryptionKey';
import { readMachineAllowedPermissionIntents } from '@/agent/runtime/permissions/modeCanonical';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { isSessionAccountWithheld } from '@/agent/runtime/lifecycle/withheldSessionAccount';
import { readSessionTargetWorkspacePlacement } from '@/subprocess/supervision/sessionTargetRelay';
import { resolveModelSelectionSource } from '@/providers/sessions/resolveModelSelectionSource';
import { issueAgentNativeLaunchQualifierForHost, captureAgentNativeLaunchAuthorityForHost } from '@/plugins/runtime/invocation/services/exec';
import type { ScmCommandRunner } from '@/scm/runtime';
import { repositoryCheckpointPhaseUnavailable, runRepositoryCheckpointPhase, type RepositoryCheckpointPhaseRunner } from '@/scm/checkpoints/repositoryCheckpointPhase';
import { AgentSessionStartupInstructionsV1Schema } from '@happier-dev/protocol/runtime/agentSessionStartupInstructionsV1';
import { TeamCredentialProviderModelSelectionV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { AgentSessionStartupInstructionsV1 } from '@happier-dev/protocol/runtime';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { AgentStartSessionCallerV1Schema } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { UsageRequestAttributionSchema, type UsageRequestAttribution } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { materializeActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { DiscussionAddressingV1Schema, type DiscussionAddressingV1 } from '@happier-dev/protocol/discussions/participants';
import { projectAgentSessionProviderBindingV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { ExternalSessionsAgentIdSchema } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { materializeSessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readLeadingSlashCommandName } from '@happier-dev/protocol/sessions/slashCommands';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { readSessionWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { supportsAgentWorkspaceWriteDenial } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';
import { readSessionMemoryEnabledV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { isSessionTerminalPermanentlyAbsent } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import { resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { SessionActivityHeadlineBundleV1Schema } from '@happier-dev/protocol/sessions/work/sessionActivityHeadlineBundleV1';
import { SessionRuntimeFailureCauseV1Schema, SessionRuntimeIssueSourceV1Schema, SessionRuntimeUsageLimitDetailsV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { ExternalSessionsSource, SessionEnvOverlayV1, SessionRuntimeIssueV1, SessionInputCausalPermissionAuthorityV1, PluginMachineMaterializationRefV1, PluginSourceCustodyV1, AgentStartSessionCallerV1, CodingPromptBehaviorV1 } from '@happier-dev/protocol';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import {
    getAgentLocalControlCapability,
    getAgentCatalogDefinition,
    normalizeBundledAgentRoutingId,
    readEffectiveAgentSessionCompactionCapability,
    parsePermissionIntentAlias,
    resolvePermissionIntentFromSessionMetadata,
    type TerminalHostHandle,
} from '@happier-dev/agents';
import { readRuntimeDescriptorV1ForAgent } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { projectRuntimeDescriptorForAgentSurface, readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata } from '@happier-dev/agents/runtime/identity/readAgentSurfaceRuntimeDescriptorV1';
import { applyPermissionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { projectAgentSessionConfigurationFromMetadataSnapshot } from '@/agent/runtime/sessionConfigOptionOverrideSync';
import { createDaemonRuntimeAuthRefreshService, type RuntimeAuthRefreshViaDaemon } from '@/plugins/runtime/context/runtimeAuthRefresh';
import type {
    HostTerminalLaunchRequest,
    HostTerminalTranscriptFollowService,
} from '@/agent/runtime/session/terminal/contract';
import {
    HostTerminalTranscriptFollowAdmissionError,
} from '@/agent/runtime/session/terminal/contract';
import type {
    AgentRuntime,
    AgentAccountUsageAdoptProvisionalRecordInput,
    AgentAccountUsageRecordSnapshotInput,
    AgentAccountUsageSourceContextInput,
    AgentSessionCatalogControl,
    AgentSessionModelsSnapshot,
    AgentSessionControlContext,
    AgentSessionGoalControl,
    AgentSessionGoalControlContext,
    AgentSessionGoalMutation,
    AgentSessionGoalMutationResult,
    AgentSessionHookPluginDirCreateRequest,
    AgentSessionHookServerStartRequest,
    AgentSessionMcpLaunchConfig,
    AgentSessionMcpServer,
    AgentSessionMcpService,
    AgentSessionHostServices,
    AgentSessionProviderTranscriptPublishRequest,
    AgentSessionRuntimeContext,
    AgentSessionConfigurationSnapshot,
    AgentSessionConfigurationUpdate,
    AgentSessionOpenRequest,
    AgentSessionRuntime,
    AgentSessionRuntimeEvent,
    AgentSessionUsageLimitRecoveryControl,
    AgentTerminalHostDisposeIntent,
    AgentTranscriptFileFollowInput,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
    PluginError,
    isPluginError,
    type PluginServices,
} from '@happier-dev/plugin-sdk';
import { assertAgentSessionRealtimeRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import {
    installAgentChildLaunchEnvironmentTransformerForTerminalHost,
    createDefaultPreparedTerminalHostOwner,
} from '@/plugins/runtime/context/terminalHost';
import { resolveSessionStartupTimeoutMs } from '@/daemon/spawn/waitForSessionWebhook';
import { configuration as happierConfiguration } from '@/configuration';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { readTerminalHostAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { buildActiveTerminalHostHandleFromMetadata } from '@/terminal/runtime/terminalMetadata';
import type { SessionRuntimeControls } from '@/rpc/handlers/sessionControls';
import { createManagedSessionHookControl } from '@/session/actions/externalSessions/pluginSessionHookManagementHost';
import { decideExecutionRunRolePolicy } from '@/agent/runtime/bridges/executionRun/rolePolicy';
import {
    createProviderBindingLaunchMaterializationCleanup,
} from '@/providers/spawn/compose';
import { createAgentNativeHomeReadService } from '@/agent/runtime/nativeHomeFileService';
import { resolveConnectedServiceNativeHomeRoot } from '@/daemon/connectedServices/stateSharing/applyConnectedServiceStateSharingDescriptor';
import {
    createHostSessionPresentationOwner,
    type HostCurrentSessionUiServices,
    type HostPluginServices,
} from '@/agent/runtime/state/currentSessionUiTypes';
import { readPluginSessionsSubagentObservation } from '@/session/services/pluginSessionsInventory';
import type { AgentRuntimeRegistrationLease } from '@/plugins/runtime/lifecycle/contributions/targetAgents';
import type { PublicAcpHostLaunchResolver } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import {
    readAgentExecutionRunCapabilities,
    readAgentSessionCapabilities,
    type AgentSessionCapabilities,
} from '@/plugins/projection/registry/agentContributionDefinition';
import { resolveAgentContributionQualifiedId } from '@/plugins/projection/registry/agentRoutingIdentity';
import type {
    BackendExecutionSurfaces,
    EngineResolutionAgent,
    EngineResolutionBackend,
} from '@/agent/runtime/registry/engineRegistryTypes';
import { resolveBackendExecutionSurfacesFromNativeAgentRuntime } from '@/agent/runtime/registry/backendEngineSurfaceBindings';
import {
    createNativeAgentHostSessionRuntimePlan,
    resolvePublicSessionModelSelection,
} from '@/plugins/runtime/runtimeCore/plugin/session';
import type {
    PluginRuntimeHookOperations,
    PluginRuntimePromptDeliveryOutcome,
} from '@/plugins/runtime/runtimeCore/plugin/sessionRuntimeHooks';
import type { PluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import type { HostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import type { DaemonOpenIdentityPublication } from '@/agent/runtime/session/loop/factoryResult';
import { normalizeStartingMode } from '@/agent/runtime/session/loop/resolveStartingMode';
import { isHostProviderCliAttachSurface, type HostProviderCliAttachRequest } from '@/session/attach/providerCliAttach';
import { createNativeAgentProviderAttachModeBinding } from '@/agent/runtime/session/terminal/providerCliAttachMode';
import type {
    HostSessionRuntimeConfig,
    HostSessionRuntimeFactoryParams,
} from '@/agent/runtime/session/loop/runHostSessionRuntime';
import {
    registerRunnerManagedServiceEndpointReadRpcHandlers,
    type RunnerManagedServiceEndpointReadPort,
} from '@/agent/runtime/session/process/managedServiceEndpointReadProtocol';
import {
    registerRunnerManagedServicesCustodyRpcHandler,
    type RunnerManagedServicesCustodyPortV1,
} from '@/agent/runtime/session/process/runnerManagedServicesCustody';
import type {
    RuntimeTurnCompletionOptions,
    RuntimeTurnConfigUpdate,
    RuntimeConfigUpdateOutcomeV1,
    RuntimeRollbackBoundaryObservation,
    RuntimeTurnOperations,
    RuntimeTurnPromptMeta,
} from '@/agent/runtime/turns/runtimeTurnOperations';
import { createRuntimeTurnFailureAlreadySurfacedError } from '@/agent/runtime/turns/runtimeTurnOperations';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { sanitizeConnectedServiceRuntimeFailureClassification } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { fetchAccountProfile } from '@/api/accountProfile';
import { ensureExternalSessionLink } from '@/api/session/external/linking/ensureExternalSessionLink';
import { recordHostedExternalSessionIdentity } from '@/api/session/external/linking/externalSessionIdentity';
import {
    agentDeclaresExplicitTerminalFollow,
    createLiveConfiguredPluginExternalSessionsAdapter,
    type ConfiguredExternalSessionSourceAccountProjection,
} from '@/session/external/configuredSourceMaterializer';
import { createExternalSessionSourceKeyOwnerFromAgentProjection } from '@/plugins/projection/registry/externalSessionSources';
import type { PluginExternalSessionsProviderOps } from '@/session/external/pluginExternalSessionsAdapter';
import {
    getActiveAccountSettingsSnapshot,
    resolveActiveAccountConfiguredExternalSessionSourceRevision,
    subscribeActiveAccountConfiguredExternalSessionSourceRevision,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveNativeAgentSessionStateSharingPolicy } from './stateSharingPolicy';
import { createNativeAgentSessionOpenPhaseRecorder } from './nativeAgentSessionOpenPhases';
import { resolveAgentSessionRollbackControl } from './agentSessionRollbackControl';
import {
    bindNativeAgentSessionServices,
    createNativeAgentCurrentSessionUiServices,
    createNativeAgentSessionServices,
    type NativeAgentSessionInteractionParams,
} from './nativeAgentSessionInteractions';
import type { ExternalSessionHostOperationPort } from '@/session/external/hostOperationOwner';
import type { RuntimeExactProviderInputOutcome } from '@/agent/runtime/session/input/providerInputOutcome';
import { SessionStartupInputRefusalError } from '@/agent/runtime/session/input/sessionStartupInputRefusal';
import { createAgentSessionTurnInvariant } from '@/agent/runtime/session/turn/agentSessionTurnInvariant';
import {
    normalizeAvailableCommands,
    publishSlashCommandsToMetadata,
} from '@/agent/acp/commands/publishSlashCommands';
import { publishSessionControlsMetadataBestEffort } from '@/agent/runtime/controls/publishSessionControlsMetadataBestEffort';
import { logger } from '@/ui/logger';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { createPublicAcpRuntimeProtocols } from '@/agent/acp/runtime/publicSession/createPublicAcpRuntimeProtocols';
import { bindAcpReplaySessionToolSource } from '@/agent/acp/sessionClient';
import type { UsageObservation } from '@/usage/usageObservation';
import { toNativeAgentUsageObservation, buildNativeAgentUsageAccountingMetadata, isNativeContextOnlyUsageObservation } from '@/usage/nativeAgentUsageObservation';
import type { UsageObservationPublishResult } from '@/usage/createUsageObservationPublisher';
import { deriveNativeUsageAccountingIdentity, deriveNativeUsageOverlapIdentity, type NativeUsageAccountingIdentityInput } from '@/usage/collector/nativeUsageAccountingIdentity';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { ResolvedSessionMcpServer } from '@/mcp/runtimeTypes';
import { createNativeAgentSessionWorkStateService } from './nativeAgentSessionWorkState';
import { recoverNativeSessionRollbackRanges } from './nativeAgentSessionRollbackRanges';
import { createPluginInvocationPresentation } from '@/plugins/runtime/invocation/services/interactions';
import { createPluginSessionMediaHostAdapter } from './nativeAgentSessionMedia';
import type { McpServerConfig } from '@/agent/core/AgentTypes';
import type { SessionRollbackRangeV1 } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import { SessionTurnProviderCheckpointV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { SessionRollbackRpcParams, SessionRollbackRpcResult } from '@happier-dev/protocol';
import { PluginTerminalHostError } from '@/plugins/runtime/context/terminalHost';
import { registerCurrentSessionUiBinding } from '@/session/presentation/currentSessionUiBindings';
import { readStoredCredentials } from '@/persistence';
import { buildHappyCliSubprocessLaunchSpec } from '@/utils/spawnHappyCLI';
import { isSessionHappierToolsEnabled } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { resolveSessionNativeToolDescriptors } from '@/agent/tools/happierTools/resolveSessionNativeToolBridge';
import { resolveSessionDefaultWorkspaceAddress } from '@/agent/tools/happierTools/actionToolContext';
import { getActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import type { SessionPromptPlanResolver } from '@/agent/prompting/coding/sessionPromptPlan';
import { createBoundTranscriptIdentityReconciler } from '@/agent/runtime/session/transcripts/reconcileSourceIdentities';
import {
    resolveAgentToolsDelivery,
    type AgentToolsDelivery,
} from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import {
    createNativeAgentSessionPublications,
    type NativeAgentSessionPublications,
} from './nativeAgentSessionPublications';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { nativePendingVerifiedPresentOwner, type Metadata } from '@/api/types';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import {
    assertProviderBindingHandoffMatchesSelection,
    consumeProviderBindingLaunchHandoffFromEnvironments,
    HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY,
    providerBindingLaunchFailure,
} from '@/plugins/runtime/providerBindings/handoff';
import type {
    ProviderBindingLaunchHandoffV1,
} from '@/plugins/runtime/providerBindings/handoff';
import { beginSessionLaunchSecretRedaction } from '@/plugins/runtime/providerBindings/runtimeDiagnosticRedaction';
import type { NativeAgentSessionHostServiceOwners } from './nativeAgentSessionHostServiceOwners';
import { createAgentInputFilesService } from '@/session/attachments/createAgentInputFilesService';
import { createTerminalRuntimeHostOrchestration } from '@/agent/runtime/session/terminal/orchestration';
import { createAgentRuntimeSwitchState } from '@/agent/runtime/mode/switching/createSwitchState';
import { createTerminalRuntimeProjectionHostService } from '@/agent/runtime/session/terminal/projection';
import { createHostTerminalTranscriptFollowService } from '@/agent/runtime/session/terminal/transcriptFollow';
import {
    projectRuntimeTranscriptEvent,
} from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { createCloudTranscriptObservation } from '@/agent/runtime/session/transcripts/cloudTranscriptObservation';
import { consumeRuntimeTranscriptSourceFact } from '@/agent/runtime/session/transcripts/consumeRuntimeTranscriptSourceFact';
import { publishRuntimeSessionEvent } from '@/agent/runtime/session/transcripts/publishRuntimeSessionEvent';
import { createExternalSessionTerminalFollowProjector } from '@/session/external/terminalFollowProjection';
import { publishNativeAgentTerminalHostBinding } from '@/agent/runtime/session/terminal/terminalHostBinding';
import { appendSessionRollbackRanges, applySessionActivityHeadlines, applySessionTerminalRetirement, createPermissionModeIntentFact, writeSessionOwnerRuntimeFacts, type PublishSessionOwnerRuntimeFacts, type SessionOwnerRuntimeFacts } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { reportSessionToDaemonIfRunning } from '@/agent/runtime/startupSideEffects';
import { normalizeUnsetEnvKeys } from '@/utils/processEnv/buildScopedProcessEnv';
import { readSessionRuntimeFailureCause, projectSessionRuntimeFailureCause } from '@/agent/runtime/session/errors/readSessionRuntimeFailureCause';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import {
    AGENT_SESSION_CONTINUATION_UNREACHABLE_ERROR_NAME,
} from '@/session/shared/spawnSessionContract';
import {
    classifyNativeAgentSessionEffectBoundaryError,
    isStaleTeamEndpointAdmissionRefusal,
    projectNativeAgentSessionHostServiceError,
    sanitizeNativeAgentSessionBoundaryError,
} from './nativeAgentSessionBoundaryError';

import { createNativeAgentTerminalModeBinding } from '@/agent/runtime/session/terminal/nativeAgentModeBinding';

export type { NativeAgentSessionHostServiceOwners } from './nativeAgentSessionHostServiceOwners';

function waitForNativeTerminalHostRetirement(
    session: ApiSessionClient,
    handle: TerminalHostHandle,
    signal: AbortSignal,
): Promise<boolean> {
    return new Promise(resolve => {
        const finish = (retired: boolean) => {
            session.off('metadata-updated', check);
            signal.removeEventListener('abort', aborted);
            resolve(retired);
        };
        const aborted = () => finish(false);
        const check = () => {
            const control = session.getMetadataSnapshot()?.terminal?.controlServiceabilityV1;
            if (control?.attachmentId === handle.attachmentId && isSessionTerminalPermanentlyAbsent(control)) finish(true);
        };
        session.on('metadata-updated', check);
        signal.addEventListener('abort', aborted, { once: true });
        if (signal.aborted) aborted();
        else check();
    });
}

function parseNativeAgentForkSource(
    value: unknown,
): Extract<AgentSessionOpenRequest, { kind: 'fork' }>['source'] | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Readonly<Record<string, unknown>>;
    const sessionId = readNonBlankOpaqueIdentifier(record.sessionId);
    const providerSessionId = readNonBlankOpaqueIdentifier(record.providerSessionId);
    const cwd = typeof record.cwd === 'string' ? record.cwd.trim() : '';
    if (!sessionId || !providerSessionId || !cwd) return null;
    if (record.target === undefined) {
        return Object.freeze({ sessionId, providerSessionId, cwd });
    }
    if (!record.target || typeof record.target !== 'object' || Array.isArray(record.target)) {
        return null;
    }
    const target = record.target as Readonly<Record<string, unknown>>;
    const turnId = readNonBlankOpaqueIdentifier(target.turnId);
    const checkpoint = SessionTurnProviderCheckpointV1Schema.safeParse(target.providerCheckpoint);
    if (!turnId || !checkpoint.success) return null;
    return Object.freeze({
        sessionId,
        providerSessionId,
        cwd,
        target: Object.freeze({
            turnId,
            providerCheckpoint: checkpoint.data,
        }),
    });
}

type NativeAgentTerminalHostScope = Readonly<{
    service: NonNullable<AgentSessionHostServices['terminalHost']>;
    dispose(): Promise<void>;
    bindPreparedHost(handle: TerminalHostHandle): Promise<void>;
}>;

type AgentTerminalHostService = NonNullable<AgentSessionHostServices['terminalHost']>;

function createNativeAgentTerminalHostScope(params: Readonly<{
    owner: AgentTerminalHostService;
    agentId: string;
    signal: AbortSignal;
    isCurrent: () => boolean;
    session: ApiSessionClient;
    disposalIntent?: AgentTerminalHostDisposeIntent;
    reportSessionMetadataToDaemon: (input: Readonly<{
        sessionId: string;
        metadata: Metadata;
    }>) => Promise<void>;
    publishOwnerRuntimeFacts?: PublishSessionOwnerRuntimeFacts;
}>): NativeAgentTerminalHostScope {
    const ownedHandles = new Set<Awaited<ReturnType<AgentTerminalHostService['createOrAttachHost']>>>();
    const disposedHandles = new Set<Awaited<ReturnType<AgentTerminalHostService['createOrAttachHost']>>>();
    const disposalByHandle = new Map<
        Awaited<ReturnType<AgentTerminalHostService['createOrAttachHost']>>,
        Promise<void>
    >();
    let scopeDisposed = false;

    const assertScopeAvailable = (): void => {
        let current = false;
        try {
            current = params.isCurrent();
        } catch {
            current = false;
        }
        if (scopeDisposed || params.signal.aborted || !current) {
            throw new PluginTerminalHostError(
                'PLUGIN_TERMINAL_HOST_SCOPE_RETIRED',
                'The native Agent terminal-host session scope is retired or unavailable',
            );
        }
    };
    const assertOwnedHandle = (
        handle: Awaited<ReturnType<AgentTerminalHostService['createOrAttachHost']>>,
    ): void => {
        if (!ownedHandles.has(handle)) {
            throw new PluginTerminalHostError(
                'PLUGIN_TERMINAL_HOST_HANDLE_NOT_ACTIVE',
                'The terminal-host handle is not active in this native Agent session scope',
            );
        }
    };
    const disposeHandle = async (
        handle: Awaited<ReturnType<AgentTerminalHostService['createOrAttachHost']>>,
        intent: AgentTerminalHostDisposeIntent,
    ): Promise<void> => {
        if (disposedHandles.has(handle) && !ownedHandles.has(handle)) return;
        const existing = disposalByHandle.get(handle);
        if (existing) return await existing;
        assertOwnedHandle(handle);
        const disposal = Promise.resolve().then(async () => {
            if (!disposedHandles.has(handle)) {
                await params.owner.dispose(handle, intent);
                disposedHandles.add(handle);
            }
            if (params.disposalIntent && handle.attachmentId) {
                // Only this optional presenter's positive physical disposition
                // authorizes retiring its projection; a newer attachment wins.
                let retiredMetadata: Metadata | null = null;
                const terminalRetirement = { attachmentId: handle.attachmentId, retiredAt: Date.now(), terminalMode: handle.kind };
                await writeSessionOwnerRuntimeFacts({
                    session: params.session,
                    facts: { terminalRetirement },
                    writeLocally: () => params.session.updateMetadata(metadata => {
                        const retired = applySessionTerminalRetirement(metadata, terminalRetirement);
                        if (retired === metadata) {
                            const control = metadata.terminal?.controlServiceabilityV1;
                            if (control && control.attachmentId === handle.attachmentId && control.retired) retiredMetadata = metadata;
                            return metadata;
                        }
                        retiredMetadata = retired;
                        return retired;
                    }),
                    publishToDaemon: params.publishOwnerRuntimeFacts,
                });
                if (retiredMetadata) await params.reportSessionMetadataToDaemon({ sessionId: params.session.sessionId, metadata: retiredMetadata });
            }
            ownedHandles.delete(handle);
        });
        disposalByHandle.set(handle, disposal);
        try { await disposal; }
        catch (error) {
            logger.infoFile('[native-agent] Terminal-host retirement incomplete', {
                error: 'terminal_host_retirement_incomplete', sessionId: params.session.sessionId,
            });
            throw error;
        }
        finally { if (disposalByHandle.get(handle) === disposal) disposalByHandle.delete(handle); }
    };

    const acceptHandle = async (
        handle: TerminalHostHandle,
        requireBinding: boolean,
        failureIntent: AgentTerminalHostDisposeIntent = { kind: 'preserve_host', reason: 'runtime_recovery' },
    ): Promise<TerminalHostHandle> => {
            ownedHandles.add(handle);
            try {
                assertScopeAvailable();
            } catch (error) {
                await disposeHandle(handle, failureIntent);
                throw error;
            }
            try {
                await publishNativeAgentTerminalHostBinding({ session: params.session, handle,
                    agentId: params.agentId, reportSessionMetadataToDaemon: params.reportSessionMetadataToDaemon,
                    ...(params.publishOwnerRuntimeFacts ? { publishOwnerRuntimeFacts: params.publishOwnerRuntimeFacts } : {}) });
            } catch (error) {
                logger.warn(
                    requireBinding
                        ? '[native-agent] Failed to bind the retained terminal host'
                        : '[native-agent] Failed to publish attached terminal-host metadata (non-fatal)',
                    {
                        sessionId: params.session.sessionId,
                        attachmentId: handle.attachmentId,
                        hostKind: handle.kind,
                        sessionName: handle.sessionName,
                        error,
                    },
                );
                if (requireBinding) {
                    await disposeHandle(handle, failureIntent);
                    throw error;
                }
            }
            return handle;
    };

    const service: NonNullable<AgentSessionHostServices['terminalHost']> = Object.freeze({
        async resolve(request) {
            assertScopeAvailable();
            return await params.owner.resolve(request);
        },
        async createOrAttachHost(request) {
            assertScopeAvailable();
            return await acceptHandle(await params.owner.createOrAttachHost(request), false);
        },
        ...(params.owner.adoptExistingHost ? {
            async adoptExistingHost() {
                assertScopeAvailable();
                const handle = await params.owner.adoptExistingHost!();
                return handle ? await acceptHandle(handle, true) : null;
            },
        } : {}),
        async injectUserPrompt(handle, input) {
            assertScopeAvailable();
            assertOwnedHandle(handle);
            return await params.owner.injectUserPrompt(handle, {
                ...input, signal: combineSessionOperationSignal(params.signal, input.signal),
            });
        },
        async interruptTurn(handle) {
            assertScopeAvailable();
            assertOwnedHandle(handle);
            return await params.owner.interruptTurn(handle);
        },
        interruptSendsEscape(handle) {
            // A capability read: a handle outside this Session's live scope has no live interrupt.
            try { assertScopeAvailable(); assertOwnedHandle(handle); }
            catch { return false; }
            return params.owner.interruptSendsEscape(handle);
        },
        ...(params.owner.subscribeExit ? {
            async subscribeExit(
                handle: Parameters<NonNullable<AgentTerminalHostService['subscribeExit']>>[0],
                listener: Parameters<NonNullable<AgentTerminalHostService['subscribeExit']>>[1],
            ) {
                assertScopeAvailable();
                assertOwnedHandle(handle);
                return await params.owner.subscribeExit!(handle, result => {
                    try { assertScopeAvailable(); assertOwnedHandle(handle); }
                    catch { return; }
                    listener(result);
                });
            },
        } : {}),
        async evaluateLiveness(handle) {
            assertScopeAvailable();
            assertOwnedHandle(handle);
            return await params.owner.evaluateLiveness(handle);
        },
        async captureInputState(handle) {
            assertScopeAvailable();
            assertOwnedHandle(handle);
            return await params.owner.captureInputState(handle);
        },
        async controlPort(handle) {
            assertScopeAvailable();
            assertOwnedHandle(handle);
            return await params.owner.controlPort(handle);
        },
        async dispose(handle, intent) {
            return await disposeHandle(handle, intent);
        },
    });

    return Object.freeze({
        service,
        async bindPreparedHost(handle) {
            await acceptHandle(handle, true, { kind: 'destroy_owned_host', reason: 'session_closed' });
        },
        async dispose() {
            if (scopeDisposed && ownedHandles.size === 0) return;
            scopeDisposed = true;
            const results = await Promise.allSettled([...ownedHandles].map((handle) => disposeHandle(handle, params.disposalIntent ?? {
                kind: 'preserve_host',
                reason: 'runtime_recovery',
            })));
            const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
            if (failure) throw failure.reason;
        },
    });
}

async function invokeNativeAgentSessionPublicService<T>(
    operation: () => Promise<T>,
): Promise<T> {
    try {
        return await operation();
    } catch (error) {
        throw projectNativeAgentSessionHostServiceError(error);
    }
}

function createPublicNativeAgentSessionTerminalHostService(
    owner: AgentTerminalHostService,
): AgentTerminalHostService {
    return Object.freeze({
        ...(owner.adoptExistingHost ? {
            async adoptExistingHost() {
                return await invokeNativeAgentSessionPublicService(
                    async () => await owner.adoptExistingHost!(),
                );
            },
        } : {}),
        async resolve(request) {
            return await invokeNativeAgentSessionPublicService(
                async () => await owner.resolve(request),
            );
        },
        async createOrAttachHost(request) {
            return await invokeNativeAgentSessionPublicService(
                async () => await owner.createOrAttachHost(request),
            );
        },
        async injectUserPrompt(handle, input) {
            return await invokeNativeAgentSessionPublicService(
                async () => await owner.injectUserPrompt(handle, input),
            );
        },
        async interruptTurn(handle) {
            return await invokeNativeAgentSessionPublicService(
                async () => await owner.interruptTurn(handle),
            );
        },
        interruptSendsEscape(handle) {
            return owner.interruptSendsEscape(handle);
        },
        ...(owner.subscribeExit ? {
            async subscribeExit(
                handle: Parameters<NonNullable<AgentTerminalHostService['subscribeExit']>>[0],
                listener: Parameters<NonNullable<AgentTerminalHostService['subscribeExit']>>[1],
            ) {
                return await invokeNativeAgentSessionPublicService(
                    async () => await owner.subscribeExit!(handle, listener),
                );
            },
        } : {}),
        async evaluateLiveness(handle) {
            return await invokeNativeAgentSessionPublicService(
                async () => await owner.evaluateLiveness(handle),
            );
        },
        async captureInputState(handle) {
            return await invokeNativeAgentSessionPublicService(
                async () => await owner.captureInputState(handle),
            );
        },
        async controlPort(handle) {
            return await invokeNativeAgentSessionPublicService(
                async () => await owner.controlPort(handle),
            );
        },
        async dispose(handle, intent) {
            return await invokeNativeAgentSessionPublicService(
                async () => await owner.dispose(handle, intent),
            );
        },
    });
}

function combineSessionOperationSignal(
    sessionSignal: AbortSignal,
    callerSignal?: AbortSignal,
): AbortSignal {
    sessionSignal.throwIfAborted();
    if (!callerSignal || callerSignal === sessionSignal) return sessionSignal;
    const signal = AbortSignal.any([sessionSignal, callerSignal]);
    signal.throwIfAborted();
    return signal;
}

export function createNativeAgentSessionHostServices(params: Readonly<{
    actionInvocation?: import('@happier-dev/protocol/sessions/creation/externalActionRequesterInvocationBaseV1').ExternalActionRequesterInvocationBaseV1;
    owners: NativeAgentSessionHostServiceOwners;
    agentId: string;
    sessionId: string;
    directory: string;
    signal: AbortSignal;
    isCurrent: () => boolean;
    terminalHost?: NonNullable<AgentSessionHostServices['terminalHost']>;
    auth?: AgentSessionHostServices['auth'];
    followSource?: AgentSessionHostServices['transcripts']['followSource'];
    nativeHome?: NonNullable<AgentSessionHostServices['nativeHome']>;
    session: Pick<ApiSessionClient, 'updateMetadata' | 'enqueueAgentMessageCommitted'> & Partial<Pick<ApiSessionClient, 'getMetadataSnapshot' | 'awaitTurnPublication' | 'getServerBinding' | 'canWriteOwnerMetadata' | 'hasOwnerMetadataAuthority'>> & Readonly<{
        sessionId: string;
    }>;
    /** A protected runner's route to its daemon for owner fields such as activity headlines. */
    publishOwnerRuntimeFacts?: PublishSessionOwnerRuntimeFacts | undefined;
    transcriptIdentity?: Readonly<{
        session: Pick<ApiSessionClient, 'sessionId' | 'getMetadataSnapshot' | 'fetchCommittedTranscriptIdentitySnapshot'>;
        readProviderSessionId: () => string | null;
        readCodec: () => NonNullable<AgentRuntime['sessions']>['transcriptIdentity'] | null;
    }>;
    requireTurnPublication?: boolean;
    publications: NativeAgentSessionPublications['services'];
    readToolExecutionCapability: () => NonNullable<AgentRuntime['toolExecution']>['capability'] | null;
    beforeToolExecution?: (toolName: string) => void | Promise<void>;
    accountSettings?: Readonly<Record<string, unknown>>;
    profileId?: string | null;
    promptPlan?: SessionPromptPlanResolver;
    readCodingPromptBehavior?: () => CodingPromptBehaviorV1 | null;
    sessionMachineId?: string | null;
    memoryRecallGuidanceEnabled?: boolean;
    toolsDelivery?: AgentToolsDelivery;
    /** Opaque launch references from the owning Session MCP transport. */
    agentEnvironment?: Readonly<Record<string, string>>;
    subagents?: AgentSessionHostServices['subagents'];
}>): AgentSessionHostServices {
    const isSessionScopeCurrent = (): boolean => {
        let current = false;
        try {
            current = params.isCurrent();
        } catch {
            current = false;
        }
        return !params.signal.aborted && current;
    };
    const assertSessionScopeAvailable = (service: string): void => {
        if (!isSessionScopeCurrent()) {
            throw new PluginError({
                code: 'plugin_generation_stale',
                message: `The native Agent ${service} session scope is retired or unavailable`,
            });
        }
    };
    const features: AgentSessionHostServices['features'] = Object.freeze({
        isEnabled(featureId: string): boolean {
            if (params.signal.aborted) return false;
            try {
                return params.isCurrent() && params.owners.features.isEnabled(featureId) === true;
            } catch {
                return false;
            }
        },
    });
    const sessionHooks: AgentSessionHostServices['sessionHooks'] = Object.freeze({
        async observeSessionHook(request: Parameters<AgentSessionHostServices['sessionHooks']['observeSessionHook']>[0]) {
            params.signal.throwIfAborted();
            await params.owners.sessionHooks.observeSessionHook({ ...request,
                providerId: params.agentId, sessionId: params.sessionId });
        },
        async startServer(
            request: AgentSessionHookServerStartRequest,
        ) {
            params.signal.throwIfAborted();
            return await params.owners.sessionHooks.startServer({
                ...request,
                providerId: params.agentId,
                sessionId: params.sessionId,
                lifecycle: { kind: 'session', sessionId: params.sessionId },
            });
        },
        async resolveForwarderAssets() {
            params.signal.throwIfAborted();
            return await params.owners.sessionHooks.resolveForwarderAssets();
        },
        async createPluginDir(
            request: AgentSessionHookPluginDirCreateRequest,
        ) {
            params.signal.throwIfAborted();
            return await params.owners.sessionHooks.createPluginDir({
                ...request,
                providerId: params.agentId,
                lifecycle: { kind: 'session', sessionId: params.sessionId },
            });
        },
        async disposePluginDir(pluginDir: string) {
            return await params.owners.sessionHooks.disposePluginDir(pluginDir);
        },
        async publishProviderTranscript(
            request: AgentSessionProviderTranscriptPublishRequest,
        ) {
            params.signal.throwIfAborted();
            return await params.owners.sessionHooks.publishProviderTranscript({
                ...request,
                providerId: params.agentId,
                sessionId: params.sessionId,
            });
        },
    });
    const followOwnedPrompt = params.owners.transcripts.fileFollow.followOwnedPrompt;
    const fileFollow: AgentSessionHostServices['transcripts']['fileFollow'] = Object.freeze({
        ...(followOwnedPrompt ? {
            followOwnedPrompt: (input: Parameters<typeof followOwnedPrompt>[0]) => followOwnedPrompt({
                ...input, signal: combineSessionOperationSignal(params.signal, input.signal),
            }),
        } : {}),
        async follow(
            input: AgentTranscriptFileFollowInput,
        ) {
            return await params.owners.transcripts.fileFollow.follow({
                ...input,
                signal: combineSessionOperationSignal(params.signal, input.signal),
            });
        },
    });
    const publishSessionEvent: AgentSessionHostServices['transcripts']['publishSessionEvent'] = async (event) => {
        assertSessionScopeAvailable('transcript-publication');
        return await invokeNativeAgentSessionPublicService(async () =>
            await publishRuntimeSessionEvent({
                session: params.session,
                agentId: params.agentId,
                event,
            }));
    };
    const markSourceFactConsumed: AgentSessionHostServices['transcripts']['markSourceFactConsumed'] = async (request) => {
        assertSessionScopeAvailable('transcript-publication');
        return await invokeNativeAgentSessionPublicService(async () => {
            if (params.sessionId !== params.session.sessionId) {
                throw new PluginError({
                    code: 'native_agent_transcript_session_scope_mismatch',
                    message: 'Transcript source-fact session scope does not match the durable session',
                });
            }
            const localId = request.localId.trim();
            if (localId.length === 0 || localId !== request.localId) {
                throw new PluginError({
                    code: 'native_agent_transcript_source_fact_local_id_invalid',
                    message: 'Invalid transcript source-fact localId',
                });
            }
            await consumeRuntimeTranscriptSourceFact({
                session: params.session,
                provider: params.agentId,
                localId,
                reason: request.reason,
            });
            return Object.freeze({ status: 'custodied' as const });
        });
    };
    const accountUsage: AgentSessionHostServices['accountUsage'] = Object.freeze({
        async resolveSourceContext(
            input: AgentAccountUsageSourceContextInput,
            options?: Readonly<{ signal?: AbortSignal }>,
        ) {
            return await params.owners.accountUsage.resolveSourceContext(input, {
                signal: combineSessionOperationSignal(params.signal, options?.signal),
            });
        },
        async recordSnapshot(
            input: AgentAccountUsageRecordSnapshotInput,
            options?: Readonly<{ signal?: AbortSignal }>,
        ) {
            return await params.owners.accountUsage.recordSnapshot({
                ...input,
                sessionId: params.sessionId,
            }, {
                signal: combineSessionOperationSignal(params.signal, options?.signal),
            });
        },
        async adoptProvisionalRecord(
            input: AgentAccountUsageAdoptProvisionalRecordInput,
            options?: Readonly<{ signal?: AbortSignal }>,
        ) {
            return await params.owners.accountUsage.adoptProvisionalRecord({
                ...input,
                sessionId: params.sessionId,
                adoption: {
                    ...input.adoption,
                    providerId: input.adoption.stableRecordKey.providerId,
                },
            }, {
                signal: combineSessionOperationSignal(params.signal, options?.signal),
            });
        },
    });
    const projectMcpServer = (server: ResolvedSessionMcpServer): AgentSessionMcpServer => {
        const transport = server.transport;
        if (transport.kind === 'http' || transport.kind === 'sse') {
            return Object.freeze({
                id: server.id,
                name: server.name,
                transport: Object.freeze({ kind: transport.kind, url: transport.url }),
            });
        }
        if (transport.kind === 'hosted' || transport.kind === 'stdio') {
            return Object.freeze({
                id: server.id,
                name: server.name,
                transport: Object.freeze({ kind: transport.kind }),
            });
        }
        throw new PluginError({
            code: 'native_agent_mcp_transport_unsupported',
            message: 'Unsupported native Agent MCP transport',
        });
    };
    const mcp: AgentSessionHostServices['mcp'] = Object.freeze({
        ...(params.owners.mcp.resolveToolNaming ? {
            resolveToolNaming: async (request, options) => {
                assertSessionScopeAvailable('mcp');
                const signal = combineSessionOperationSignal(params.signal, options?.signal);
                const result = await params.owners.mcp.resolveToolNaming!(request, { signal });
                assertSessionScopeAvailable('mcp');
                signal.throwIfAborted();
                return result;
            },
        } satisfies Pick<AgentSessionHostServices['mcp'], 'resolveToolNaming'> : {}),
        async resolveServers(options?: Readonly<{ signal?: AbortSignal }>) {
            assertSessionScopeAvailable('mcp');
            const signal = combineSessionOperationSignal(params.signal, options?.signal);
            const resolved = await params.owners.mcp.resolveForSession({
                sessionId: params.sessionId,
                directory: params.directory,
            });
            assertSessionScopeAvailable('mcp');
            signal.throwIfAborted();
            return Object.freeze(resolved.map(projectMcpServer));
        },
    });
    const workflowActivity: AgentSessionHostServices['workflowActivity'] = Object.freeze({
        async publishHeadlines(bundle) {
            assertSessionScopeAvailable('workflow-activity');
            // Fail closed on the whole bundle: publishing one key of a pair that is meant to
            // describe the same snapshots would leave the two disagreeing about what exists.
            const parsed = SessionActivityHeadlineBundleV1Schema.parse(bundle);
            let retiredDuringMerge = false;
            await writeSessionOwnerRuntimeFacts({
                session: { canWriteOwnerMetadata: () => params.session.canWriteOwnerMetadata?.() ?? true,
                    hasOwnerMetadataAuthority: () => params.session.hasOwnerMetadataAuthority?.() ?? true },
                facts: { activityHeadline: parsed },
                publishToDaemon: params.publishOwnerRuntimeFacts,
                writeLocally: () => params.session.updateMetadata((current) => {
                    if (!isSessionScopeCurrent()) {
                        retiredDuringMerge = true;
                        return current;
                    }
                    return applySessionActivityHeadlines(current, parsed);
                }),
            });
            if (retiredDuringMerge) {
                assertSessionScopeAvailable('workflow-activity');
            }
        },
    });
    const toolExecution: AgentSessionHostServices['toolExecution'] = Object.freeze({
        async before(request, options) {
            assertSessionScopeAvailable('tool-execution');
            if (params.readToolExecutionCapability() !== 'interceptable') {
                return {
                    status: 'failed',
                    code: 'agent_tool_interception_unavailable',
                };
            }
            await params.beforeToolExecution?.(request.name);
            return await params.owners.toolExecution.before(request, {
                signal: combineSessionOperationSignal(params.signal, options?.signal),
            });
        },
    });
    const inputFiles = createAgentInputFilesService({
        signal: params.signal,
        directory: params.directory,
        sessionId: params.sessionId,
        assertAvailable: () => assertSessionScopeAvailable('input-files'),
    });
    const happierTools: NonNullable<AgentSessionHostServices['happierTools']> = Object.freeze({
        async resolveNativeBridge(request, options) {
            assertSessionScopeAvailable('happier-tools');
            const signal = combineSessionOperationSignal(params.signal, options?.signal);
            signal.throwIfAborted();
            if (params.promptPlan && !params.promptPlan.readCodingPromptBehavior?.()) {
                await params.promptPlan({ signal });
                assertSessionScopeAvailable('happier-tools');
                signal.throwIfAborted();
            }
            const argsPrefix = [
                'tools',
                'call',
                '--source',
                'happier',
                '--agent-bridge',
                '--session-id',
                params.sessionId,
                '--directory',
                params.directory,
            ];
            const launch = buildHappyCliSubprocessLaunchSpec(argsPrefix);
            const happierToolsEnabled = isSessionHappierToolsEnabled(params.session.getMetadataSnapshot?.());
            const pluginToolCatalog = happierToolsEnabled ? await params.owners.happierTools.readPluginToolCatalog(signal) : [];
            assertSessionScopeAvailable('happier-tools');
            signal.throwIfAborted();
            const env = Object.fromEntries(
                Object.entries(launch.env ?? {}).filter((entry): entry is [string, string] => (
                    typeof entry[1] === 'string'
                )),
            );
            Object.assign(env, params.agentEnvironment);
            return Object.freeze({
                v: 1 as const,
                sessionId: params.sessionId,
                directory: params.directory,
                systemPrompt: typeof request.systemPrompt === 'string' ? request.systemPrompt : '',
                tools: resolveSessionNativeToolDescriptors({
                    surface: params.actionInvocation?.surface === 'voice' ? 'voice' : 'agent',
                    happierToolsEnabled,
                    accountSettings: params.accountSettings ?? {},
                    profileId: params.profileId ?? null,
                    codingPromptBehavior: params.promptPlan ? params.promptPlan.readCodingPromptBehavior?.() ?? null
                        : params.readCodingPromptBehavior?.(),
                    sessionId: params.sessionId,
                    createdAsBot: params.session.getMetadataSnapshot?.()?.createdAsBot === true,
                    sessionMachineId: params.sessionMachineId ?? null,
                    sessionRootPath: params.directory,
                    sessionWorkspace: resolveSessionDefaultWorkspaceAddress({
                        serverId: params.session.getServerBinding?.().serverId ?? null,
                        metadata: params.session.getMetadataSnapshot?.(),
                        machineId: params.sessionMachineId ?? null,
                        rootPath: params.directory,
                        workspaceRefs: getActiveProjectAccountRowsSnapshot()?.workspaceRefs,
                    }),
                    memoryRecallGuidanceEnabled: params.memoryRecallGuidanceEnabled === true,
                    sessionMemoryEnabled: readSessionMemoryEnabledV1(params.session.getMetadataSnapshot?.()),
                    isServerFeatureEnabled: params.owners.features.isEnabled,
                    pluginToolCatalog,
                }),
                launch: Object.freeze({
                    executablePath: launch.filePath,
                    argsPrefix: Object.freeze([...launch.args]),
                    ...(Object.keys(env).length === 0 ? {} : { env: Object.freeze(env) }),
                }),
            });
        },
    });
    const terminalHost = params.terminalHost
        ? createPublicNativeAgentSessionTerminalHostService(params.terminalHost)
        : undefined;
    const nativeHome = params.nativeHome
        ? Object.freeze({
            async readFiles(fileIds: readonly string[]) {
                assertSessionScopeAvailable('native-home');
                const files = await params.nativeHome!.readFiles(fileIds);
                assertSessionScopeAvailable('native-home');
                return files;
            },
        })
        : undefined;
    const reconcileSourceIdentities = params.transcriptIdentity ? createBoundTranscriptIdentityReconciler({
        agentId: params.agentId, sessionId: params.sessionId, session: params.transcriptIdentity.session,
        signal: params.signal, assertCurrent: () => assertSessionScopeAvailable('transcript-identity'),
        readProviderSessionId: params.transcriptIdentity.readProviderSessionId,
        readCodec: () => params.transcriptIdentity!.readCodec() ?? null,
    }) : null;
    const auth: AgentSessionHostServices['auth'] = params.auth
        ? Object.freeze({ services: Object.freeze({
            async refreshRuntimeAuth(
                request: Parameters<NonNullable<AgentSessionHostServices['auth']>['services']['refreshRuntimeAuth']>[0],
                options?: Parameters<NonNullable<AgentSessionHostServices['auth']>['services']['refreshRuntimeAuth']>[1],
            ) {
                assertSessionScopeAvailable('authentication');
                return await params.auth!.services.refreshRuntimeAuth(request, {
                    signal: combineSessionOperationSignal(params.signal, options?.signal),
                });
            },
        }) })
        : undefined;
    return Object.freeze({
        features,
        ...(auth ? { auth } : {}),
        ...(terminalHost ? { terminalHost } : {}),
        models: params.publications.models,
        modes: params.publications.modes,
        activeInput: Object.freeze({
            ...params.publications.activeInput,
            ...(params.requireTurnPublication ? { async awaitTurnPublication(request: Readonly<{ turnId: string }>, options?: Readonly<{ signal?: AbortSignal }>) {
                assertSessionScopeAvailable('active-input');
                if (!params.session.awaitTurnPublication) {
                    throw new PluginError({ code: 'plugin_host_service_unavailable', message: 'Accepted Turn publication is unavailable' });
                }
                await params.session.awaitTurnPublication(request.turnId,
                    combineSessionOperationSignal(params.signal, options?.signal));
            } } : {}),
        } satisfies AgentSessionHostServices['activeInput']),
        ...(params.publications.publishWorkStatus ? { publishWorkStatus: params.publications.publishWorkStatus } : {}),
        sessionHooks,
        transcripts: Object.freeze({
            ...(params.followSource ? {
                async followSource(request: Parameters<NonNullable<AgentSessionHostServices['transcripts']['followSource']>>[0]) {
                    assertSessionScopeAvailable('transcript-follow');
                    return await params.followSource!(request);
                },
            } : {}),
            fileFollow,
            async reconcileSourceIdentities(request: Parameters<AgentSessionHostServices['transcripts']['reconcileSourceIdentities']>[0]) {
                assertSessionScopeAvailable('transcript-identity');
                if (!reconcileSourceIdentities) throw new PluginError({ code: 'native_agent_transcript_identity_unsupported', message: 'Transcript identity reconciliation is unavailable' });
                return await invokeNativeAgentSessionPublicService(async () => await reconcileSourceIdentities(request));
            },
            publishSessionEvent,
            markSourceFactConsumed,
        }),
        accountUsage,
        mcp,
        workflowActivity,
        toolExecution,
        subagents: params.subagents ?? Object.freeze({
            async observe() {
                throw new PluginError({
                    code: 'agent_subagent_observation_unavailable',
                    message: 'Subagent observation is unavailable for this Agent runtime scope',
                });
            },
        }),
        inputFiles,
        ...(nativeHome ? { nativeHome } : {}),
        ...(
            params.toolsDelivery === 'native_extension'
            || params.toolsDelivery === 'shell_bridge'
                ? { happierTools }
                : {}
        ),
    });
}

function readAgentSessionSubagentObservationPublisher(
    services: PluginServices,
): AgentSessionHostServices['subagents'] | undefined {
    return readPluginSessionsSubagentObservation(services.sessions);
}

/** The one host normalizer from resolved CLI MCP config to the Agent SDK launch shape. */
export function toAgentSessionMcpLaunchConfigs(
    mcpServers: Readonly<Record<string, AgentSessionMcpLaunchConfig>>,
    toolPolicy?: Readonly<{
        allowedTools?: readonly string[];
        unlistedTools?: 'ask' | 'deny';
        toolNamesByServer?: Readonly<Record<string, readonly string[]>>;
    }>,
): Readonly<Record<string, AgentSessionMcpLaunchConfig>> | undefined {
    const entries = Object.entries(mcpServers);
    if (entries.length === 0) return undefined;
    const cloned: Record<string, AgentSessionMcpLaunchConfig> = {};
    for (const [name, server] of entries) {
        const toolNames = toolPolicy?.toolNamesByServer?.[name];
        if (toolPolicy?.unlistedTools === 'deny' && !toolNames) {
            throw new Error('mcp_tool_catalog_unavailable');
        }
        cloned[name] = Object.freeze({
            command: server.command,
            ...(server[agentSessionMcpStreamableHttp] ? { [agentSessionMcpStreamableHttp]: server[agentSessionMcpStreamableHttp] } : {}),
            ...(server.args === undefined ? {} : { args: Object.freeze([...server.args]) }),
            ...(server.env === undefined ? {} : { env: Object.freeze({ ...server.env }) }),
            ...(toolPolicy?.unlistedTools === 'deny'
                ? { enabledTools: Object.freeze(toolNames!.filter((tool) =>
                    isToolAllowedForSession(toolPolicy.allowedTools ?? [], formatMcpToolWireNameV1(name, tool), {}))) }
                : server.enabledTools === undefined ? {} : { enabledTools: Object.freeze([...server.enabledTools]) }),
        });
    }
    return Object.freeze(cloned);
}

/**
 * Uses the existing MCP probe and permission matcher before native launch. A server whose catalog the
 * host owns (the Session's Happier relay, via `resolveHostToolNaming`) answers from that owner: its
 * relay admits only this Session's Agent tree, so the host never probes itself through it.
 */
export async function resolveAgentSessionMcpLaunchConfigs(
    mcpServers: Readonly<Record<string, AgentSessionMcpLaunchConfig>>,
    toolPolicy: Pick<AgentSessionConfigurationSnapshot, 'allowedTools' | 'unlistedTools'>,
    signal?: AbortSignal,
    resolveHostToolNaming?: AgentSessionMcpService['resolveToolNaming'],
): Promise<Readonly<Record<string, AgentSessionMcpLaunchConfig>> | undefined> {
    if (toolPolicy.unlistedTools !== 'deny') return toAgentSessionMcpLaunchConfigs(mcpServers);
    // No tool can pass the matcher, so no MCP process belongs in this launch.
    // Probing unavailable, unlisted servers would make a no-tools recipe fail.
    if (!toolPolicy.allowedTools?.length) return undefined;
    const catalogs = await Promise.all(Object.entries(mcpServers).map(async ([name, server]) => {
        // Original names are the host inventory's, independent of any transport budget; the
        // largest budget asks for no projection.
        const hostCatalog = await resolveHostToolNaming?.({ serverName: name, toolNameMaxLength: Number.MAX_SAFE_INTEGER }, { signal });
        if (hostCatalog) return [name, hostCatalog.tools.map((tool) => tool.originalName)] as const;
        const tools = await probeMcpStdioServerTools({
            signal,
            config: {
                command: server.command,
                ...(server.args === undefined ? {} : { args: [...server.args] }),
                ...(server.env === undefined ? {} : { env: { ...server.env } }),
            },
            // The native launch owns its lifetime; don't add a shorter probe deadline.
            connectTimeoutMs: 0,
            listToolsTimeoutMs: 0,
        });
        return [name, tools.tools.map((tool) => tool.name)] as const;
    }));
    return toAgentSessionMcpLaunchConfigs(mcpServers, { ...toolPolicy, toolNamesByServer: Object.fromEntries(catalogs) });
}

function isHostOwnedToolTraceEnvironmentKey(key: string): boolean {
    return key === 'HAPPIER_STACK_TOOL_TRACE'
        || key === 'HAPPIER_STACK_TOOL_TRACE_DIR'
        || key === 'HAPPIER_STACK_TOOL_TRACE_FILE';
}

function assertNativeProviderHandoffMatchesModel(
    handoff: ProviderBindingLaunchHandoffV1,
    modelSelection: PluginSessionBindingInput['runtimePreferences']['modelSelection'],
): void {
    assertProviderBindingHandoffMatchesSelection({
        handoff,
        selection: modelSelection && { providerConnectionId: readSessionModelSelectionProviderConnectionId(modelSelection),
            modelId: modelSelection.ref.modelId },
        connectedAccountSelection: modelSelection?.v === 2 && modelSelection.ref.source === 'connected_account'
            ? modelSelection.ref : undefined,
    });
}

function buildNativeAgentSessionOpenInputs(
    agentId: string,
    input: PluginSessionBindingInput,
    metadata: Readonly<Record<string, unknown>>,
    providerBindingHandoff: ProviderBindingLaunchHandoffV1 | undefined,
    hostPermissionMode: string,
    getWorkspaceWrites: (() => 'allow' | 'deny' | undefined) | undefined,
    buildOptions: Readonly<{
        runtimeDescriptorV1: AgentSessionOpenRequest['runtimeDescriptorV1'];
        admittedModelSelection?: SessionModelSelection;
        allowPendingProviderBinding?: boolean;
        admittedPermissionIntent?: AgentSessionConfigurationSnapshot['permissionIntent'];
        sessionConnectedAccounts?: NonNullable<AgentSessionOpenRequest['connectedAccounts']>;
        idleCompaction?: AgentSessionOpenRequest['idleCompaction'];
    }>,
): Readonly<{
    sessionDirectoryKind: NonNullable<AgentSessionOpenRequest['sessionDirectoryKind']>;
    launchEnvironment: NonNullable<AgentSessionOpenRequest['launchEnvironment']>;
    runtimeDescriptorV1?: NonNullable<AgentSessionOpenRequest['runtimeDescriptorV1']>;
    configuration: AgentSessionConfigurationSnapshot;
    stateSharing: NonNullable<AgentSessionOpenRequest['stateSharing']>;
    connectedAccounts?: NonNullable<AgentSessionOpenRequest['connectedAccounts']>;
    providerBinding?: NonNullable<AgentSessionOpenRequest['providerBinding']>;
    idleCompaction?: AgentSessionOpenRequest['idleCompaction'];
}> {
    const sessionDirectoryKind = readSessionDirectoryKind(metadata);
    const stateSharing = resolveNativeAgentSessionStateSharingPolicy(agentId);
    const environmentValues = { ...(input.bootstrap.environmentVariables ?? {}) };
    delete environmentValues[HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY];
    for (const key of Object.keys(environmentValues)) {
        if (isHostOwnedToolTraceEnvironmentKey(key)) {
            delete environmentValues[key];
        }
    }
    const launchEnvironment = resolveNativeAgentLaunchEnvironment({
        processEnv: sessionProcessEnvironment(),
        environmentVariables: environmentValues,
        unsetEnvironmentVariables: (input.bootstrap.unsetEnvironmentVariables ?? []).filter(
            (key) => key !== HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY
                && !isHostOwnedToolTraceEnvironmentKey(key),
        ),
    });
    const permission = input.runtimePreferences.permission;
    const metadataPermission = resolvePermissionIntentFromSessionMetadata(metadata);
    const sessionMode = input.runtimePreferences.sessionMode;
    const launchModelSelection = input.runtimePreferences.modelSelection;
    const modelSelection = buildOptions.admittedModelSelection
        ?? resolvePublicSessionModelSelection({ sessionInput: input, metadata });
    const configurationModelSelection = modelSelection
        ? { ...modelSelection.ref, providerConnectionId: readSessionModelSelectionProviderConnectionId(modelSelection) }
        : undefined;
    const providerConnectionId = modelSelection ? readSessionModelSelectionProviderConnectionId(modelSelection) : null;
    const admittedBinding = providerBindingHandoff?.providerBinding;
    const providerModelOptions = admittedBinding?.model.modelOptions
        ?? providerBindingHandoff?.sessionBindingMetadata?.model?.modelOptions;
    const workspaceWrites = getWorkspaceWrites ? getWorkspaceWrites() : readSessionWorkspaceWritesV1(metadata);
    const controllerToolPolicy = readSessionTargetWorkspacePlacement(sessionProcessEnvironment())?.controllerWorkspace?.toolPolicy;
    const configuration = projectAgentSessionConfigurationFromMetadataSnapshot({
        metadata,
        ...(configurationModelSelection ? { modelSelection: configurationModelSelection } : {}),
        ...(providerModelOptions !== undefined
            ? { providerModelOptions }
            : {}),
        ...(input.runtimePreferences.configurationOptions
            ? { configurationOptions: input.runtimePreferences.configurationOptions }
            : {}),
        ...(controllerToolPolicy ?? {
            ...(metadata.allowedTools === undefined ? {} : { allowedTools: metadata.allowedTools }),
            ...(metadata.unlistedTools === undefined ? {} : { unlistedTools: metadata.unlistedTools }),
        }),
        ...(metadata.nativeSandbox === undefined ? {} : { nativeSandbox: metadata.nativeSandbox }),
        ...(workspaceWrites !== undefined ? { workspaceWrites } : {}),
        mode: {
            value: sessionMode?.id ?? null,
            updatedAtMs: sessionMode?.updatedAt ?? 0,
        },
        model: {
            value: modelSelection?.ref.modelId ?? null,
            updatedAtMs: modelSelection?.updatedAt ?? 0,
            selectionSource: resolveModelSelectionSource({ selection: configurationModelSelection, metadata, launchSelection: launchModelSelection }),
        },
        permissionIntent: buildOptions.admittedPermissionIntent ?? {
            value: permission
                ? parsePermissionIntentAlias(permission.mode)
                : metadataPermission?.intent ?? parsePermissionIntentAlias(hostPermissionMode),
            updatedAtMs: permission?.updatedAt ?? metadataPermission?.updatedAt ?? 0,
        },
    });
    const { runtimeDescriptorV1 } = buildOptions;
    const connectedAccounts = buildOptions.sessionConnectedAccounts
        ? Object.freeze(buildOptions.sessionConnectedAccounts.map((selection) =>
            Object.freeze({
                purpose: selection.purpose,
                ...(selection.usageAccountScope === undefined ? {} : { usageAccountScope: selection.usageAccountScope }),
                ...(selection.accountStatusConsented === true ? { accountStatusConsented: true as const } : {}),
                account: Object.freeze({
                    service: Object.freeze({ ...selection.account.service }),
                    accountId: selection.account.accountId,
                }),
            }),
        ))
        : undefined;
    if (providerConnectionId === null) {
        if (providerBindingHandoff && !admittedBinding) {
            throw providerBindingLaunchFailure('provider_binding_changed', 'Native model selection cannot include Provider binding materialization');
        }
        return Object.freeze({
            sessionDirectoryKind,
            launchEnvironment,
            ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
            configuration,
            stateSharing,
            ...(admittedBinding ? { providerBinding: admittedBinding } : {}),
            ...(buildOptions.idleCompaction ? { idleCompaction: buildOptions.idleCompaction } : {}),
            ...(connectedAccounts ? { connectedAccounts } : {}),
        });
    }
    if (!providerBindingHandoff) {
        if (buildOptions.allowPendingProviderBinding === true) {
            return Object.freeze({
                sessionDirectoryKind,
                launchEnvironment,
                ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
                configuration,
                stateSharing,
                ...(buildOptions.idleCompaction ? { idleCompaction: buildOptions.idleCompaction } : {}),
                ...(connectedAccounts ? { connectedAccounts } : {}),
            });
        }
        throw providerBindingLaunchFailure('provider_materialization_failed', 'Provider-bound native Agent session requires Provider binding materialization');
    }
    const providerBindingMetadata = providerBindingHandoff.sessionBindingMetadata;
    if (!providerBindingMetadata) {
        throw providerBindingLaunchFailure('provider_binding_changed', 'Provider binding handoff model does not match the selected model');
    }
    if (
        launchModelSelection?.ref.agentTargetKey !== modelSelection?.ref.agentTargetKey
        || (launchModelSelection ? readSessionModelSelectionProviderConnectionId(launchModelSelection) : null) !== providerConnectionId
        || launchModelSelection?.ref.modelId !== modelSelection?.ref.modelId
    ) {
        throw providerBindingLaunchFailure('provider_binding_changed', 'Attached Provider model selection does not match launch binding');
    }
    return Object.freeze({
        sessionDirectoryKind,
        launchEnvironment,
        ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
        configuration,
        stateSharing,
        ...(buildOptions.idleCompaction ? { idleCompaction: buildOptions.idleCompaction } : {}),
        ...(connectedAccounts ? { connectedAccounts } : {}),
        providerBinding: projectAgentSessionProviderBindingV1({
            metadata: providerBindingMetadata,
            materialization: providerBindingHandoff.materialization,
        }),
    });
}

/** Runtime configuration uses the admitted Provider descriptor; native selection
 * names remain the user's durable intent and may use an Agent-specific prefix. */
export function projectNativeAgentProviderBindingConfiguration(
    configuration: AgentSessionConfigurationSnapshot,
    providerBinding: AgentSessionOpenRequest['providerBinding'],
): AgentSessionConfigurationSnapshot {
    return providerBinding
        ? { ...configuration, model: { ...configuration.model, value: providerBinding.model.id } }
        : configuration;
}

export function applyNativeAgentConfigurationUpdate(
    current: AgentSessionConfigurationSnapshot,
    update: RuntimeTurnConfigUpdate,
    getWorkspaceWrites?: () => 'allow' | 'deny' | undefined,
    currentProviderBinding?: AgentSessionOpenRequest['providerBinding'],
): Readonly<{
    snapshot: AgentSessionConfigurationSnapshot;
    request: AgentSessionConfigurationUpdate;
}> {
    const updatedAtMs = Date.now();
    const configOption = update.configOption;
    const configOptionId = configOption && typeof configOption.id === 'string'
        ? configOption.id.trim()
        : '';
    const configOptionValue = configOption?.value;
    const hasConfigOptionValue = configOptionId.length > 0 && (
        configOptionValue === null
        || typeof configOptionValue === 'string'
        || typeof configOptionValue === 'number'
        || typeof configOptionValue === 'boolean'
    );
    const workspaceWrites = update.workspaceWrites ?? (getWorkspaceWrites ? getWorkspaceWrites() : current.workspaceWrites);
    const snapshot = projectNativeAgentProviderBindingConfiguration(AgentSessionConfigurationSnapshotV1Schema.parse({
        ...(current.allowedTools === undefined ? {} : { allowedTools: current.allowedTools }),
        ...(current.unlistedTools === undefined ? {} : { unlistedTools: current.unlistedTools }),
        ...(current.nativeSandbox === undefined ? {} : { nativeSandbox: current.nativeSandbox }),
        ...(workspaceWrites !== undefined ? { workspaceWrites } : {}),
        mode: typeof update.modeId === 'string'
            ? { value: update.modeId, updatedAtMs }
            : current.mode,
        model: typeof update.modelId === 'string'
            ? { value: update.modelId, updatedAtMs, selectionSource: update.modelSelectionSource ?? 'inherited' }
            : current.model,
        permissionIntent: typeof update.permissionMode === 'string'
            ? { value: parsePermissionIntentAlias(update.permissionMode), updatedAtMs }
            : current.permissionIntent,
        options: hasConfigOptionValue
            ? {
                ...current.options,
                [configOptionId]: { value: configOptionValue, updatedAtMs },
            }
            : current.options,
    }), update.providerBinding ?? currentProviderBinding);
    return {
        snapshot,
        request: {
            ...snapshot,
            ...(update.providerBinding ? { providerBinding: update.providerBinding } : {}),
            ...(update.mcpToolPolicy ? { mcpToolPolicy: update.mcpToolPolicy } : {}),
        },
    };
}

function isNativeAgentSessionModeUnavailable(
    configuration: AgentSessionConfigurationSnapshot | undefined,
    publications: NativeAgentSessionPublications | undefined,
): boolean {
    const modeId = configuration?.mode.value;
    if (!modeId || !publications) return false;
    const snapshot = publications.modesSource.read();
    return isSessionModeSelectionUnavailable(modeId, {
        availableModes: snapshot.modes, currentModeId: snapshot.currentModeId,
    });
}

export function assertNativeAgentSessionModeAvailable(
    configuration: AgentSessionConfigurationSnapshot | undefined,
    publications: NativeAgentSessionPublications | undefined,
): void {
    if (isNativeAgentSessionModeUnavailable(configuration, publications)) {
        throw new SessionStartupInputRefusalError({
            code: 'native_agent_session_mode_unavailable',
            message: 'The selected native Agent mode is not available in this Session.',
        });
    }
}

function toHostConfigurationOutcome(
    result: Awaited<ReturnType<NonNullable<AgentSessionRuntime['updateConfiguration']>>>,
): RuntimeConfigUpdateOutcomeV1 {
    if ('diagnostic' in result && result.diagnostic.details
        && isJsonObject(result.diagnostic.details)
        && result.diagnostic.details.status === 'requires_restart') {
        return { status: 'requires_restart', diagnostic: result.diagnostic };
    }
    if ('diagnostic' in result && result.diagnostic.code === 'role_policy_restart_required') {
        return { status: 'requires_restart', reason: result.diagnostic.code, diagnostic: result.diagnostic };
    }
    if ('diagnostic' in result && result.diagnostic.code === 'role_policy_unenforceable') {
        return { status: 'failed', reason: result.diagnostic.code, diagnostic: result.diagnostic };
    }
    if (result.status === 'applied') {
        return { status: 'applied', timing: 'current_window' };
    }
    if (result.status === 'deferred') {
        return { status: 'applied', timing: 'before_next_prompt' };
    }
    return {
        status: result.status === 'unsupported' ? 'unsupported' : 'failed',
        ...('diagnostic' in result ? { diagnostic: result.diagnostic } : {}),
        reason: diagnosticMessage('diagnostic' in result ? result.diagnostic : {
            code: 'agent_session_configuration_failed',
        }),
    };
}

export type NativeAgentSessionUsagePublisher = Readonly<{
    provider: string;
    accountingWitness?: Omit<NativeUsageAccountingIdentityInput, 'inferenceId' | 'sourceKey'> & Readonly<{ nativeSessionId: string; sourceKey?: string }>;
    boundNativeSessionId?: string;
    resolveAccountingWitness?: (nativeSessionId: string) => Promise<NativeAgentSessionUsagePublisher['accountingWitness']>;
    captureRequestAttribution?: (turnId: string) => UsageRequestAttribution | undefined;
    onObservation?: (input: { turnId: string | null; observation: UsageObservation }) => void;
    publish(input: Readonly<{
        observedAt: number;
        observation: UsageObservation;
        turnId: string | null;
        externalKey: string;
        attribution?: UsageRequestAttribution;
        metadata?: Record<string, unknown>;
    }>): void | Promise<void | UsageObservationPublishResult>;
}>;

/** Publish host-mediated native usage measurements through the same accounting boundary. */
export function createNativeAgentSessionUsageObserver(
    usagePublisher: NativeAgentSessionUsagePublisher,
    isCurrent: () => boolean,
    runtimeIncarnationId = randomUUID(),
) {
    const accountingPolicy = getAgentCatalogDefinition(normalizeBundledAgentRoutingId(usagePublisher.provider))?.nativeUsageAccounting;
    let fallbackUsagePublicationKey: string | undefined;
    return (event: Extract<AgentSessionRuntimeEvent, { kind: 'usage-observed' }>, attribution?: UsageRequestAttribution): void => {
        if (!isCurrent()) return;
        const observation = toNativeAgentUsageObservation(event, usagePublisher.provider);
        usagePublisher.onObservation?.({ turnId: event.turnId ?? null, observation });
        if (isNativeContextOnlyUsageObservation(event)) return;
        const publishUsage = (witness: NativeAgentSessionUsagePublisher['accountingWitness']): void => {
            if (!isCurrent()) return;
            try {
                const { nativeSessionId, inferenceId, ...counterSemantics } = buildNativeAgentUsageAccountingMetadata(event).usageAccounting;
                const witnessed = witness && nativeSessionId === witness.nativeSessionId ? witness : undefined;
                const replayObservationId = event.accounting?.replayObservationId;
                const replayable = replayObservationId === event.observationId;
                const publishesTranscriptRecord = replayable && accountingPolicy?.replayPublication === 'transcriptRecord';
                if ((nativeSessionId || inferenceId || replayObservationId) && !witnessed) {
                    logger.debug('[NativeAgentSession] failed to publish usage observation (non-fatal)');
                    // A later cumulative reading or the producer's next presentation can recover the measurement.
                    if (event.scope !== 'turn_delta' || replayable) return;
                }
                const accountingIdentity = witnessed?.sourceKey
                    ? deriveNativeUsageAccountingIdentity({ ...witnessed, sourceKey: witnessed.sourceKey, inferenceId })
                    : null;
                const deviceIdentity = witnessed && nativeSessionId
                    ? deriveNativeUsageOverlapIdentity({ ...witnessed, nativeSessionId,
                        inferenceId, observationId: event.observationId,
                        ...(accountingPolicy?.publication === 'response' ? {} : { publication: 'observation' as const }),
                    })
                    : undefined;
                const overlap = deviceIdentity ? { nativeSessionKey: deviceIdentity.nativeSessionKey,
                    ...(event.scope === 'turn_delta' && deviceIdentity.responseKey ? { responseKey: deviceIdentity.responseKey } : {}),
                } : undefined;
                const opaqueRuntimeAccounting = accountingPolicy?.projectOpaqueRuntimeIdentity !== false && deviceIdentity ? {
                    nativeSessionId: deviceIdentity.nativeSessionKey,
                    ...(deviceIdentity.responseKey ? { inferenceId: deviceIdentity.responseKey } : {}),
                } : undefined;
                const replayAccounting = publishesTranscriptRecord && deviceIdentity;
                const runtimeAccounting = {
                    ...counterSemantics,
                    runtimeEventOrder: { runtimeIncarnationId, sequence: event.sequence },
                };
                const externalKey = publishesTranscriptRecord ? event.observationId
                    : deviceIdentity?.publicationKey
                        ?? (nativeSessionId || inferenceId
                            // Preserve repeated delivery when device custody is unavailable without exposing an observation's native IDs.
                            ? createHmac('sha256', fallbackUsagePublicationKey ??= randomUUID()).update(event.observationId).digest('hex')
                            : event.observationId);
                void Promise.resolve(usagePublisher.publish({
                    observedAt: event.emittedAtMs,
                    observation,
                    turnId: event.turnId ?? null,
                    externalKey,
                    ...(attribution ? { attribution } : {}),
                    ...(accountingIdentity?.nativeSessionKey && witness ? {
                        metadata: {
                            ...(replayAccounting ? { replayObservationId } : {}),
                            accountingSubject: {
                                kind: 'native', machineId: witness.authority.machineId, agent: witness.agent,
                                sourceRootKey: accountingIdentity.sourceRootKey,
                                nativeSessionKey: accountingIdentity.nativeSessionKey,
                            },
                            usageAccounting: {
                                ...runtimeAccounting,
                                status: event.accounting?.historyComplete === false || !accountingIdentity.externalKey ? 'partial' : 'available',
                                ...opaqueRuntimeAccounting,
                                // The legacy transcript lookup also recognizes a formerly source-bound write.
                                ...(publishesTranscriptRecord && accountingIdentity.externalKey ? { inferenceId: accountingIdentity.externalKey } : {}),
                                ...overlap,
                            },
                        },
                    } : {
                        metadata: {
                            ...(replayAccounting ? { replayObservationId } : {}),
                            usageAccounting: {
                                ...runtimeAccounting,
                                ...opaqueRuntimeAccounting,
                                ...overlap,
                            },
                        },
                    }),
                })).catch(() => {
                    logger.debug('[NativeAgentSession] failed to publish usage observation (non-fatal)');
                });
            } catch {
                logger.debug('[NativeAgentSession] failed to publish usage observation (non-fatal)');
            }
        };
        if (event.accounting?.nativeSessionId && usagePublisher.resolveAccountingWitness) {
            // The existing configured-source owner supplies root authority;
            // a newly minted native id alone never establishes a source.
            void usagePublisher.resolveAccountingWitness(event.accounting.nativeSessionId)
                .then(publishUsage, () => publishUsage(undefined));
        } else {
            publishUsage(usagePublisher.accountingWitness);
        }
    };
}

export function createNativeAgentUsageAccountingWitnessResolver(input: {
    token?: string;
    agent?: NativeUsageAccountingIdentityInput['agent'];
    machineId: string;
    readServerId: () => string | undefined;
    signal: AbortSignal;
    isCurrent: () => boolean;
    resolveSourceKey?: (nativeSessionId: string) => Promise<string | undefined> | undefined;
}): NonNullable<NativeAgentSessionUsagePublisher['resolveAccountingWitness']> {
    const accountId = input.token ? readAccountIdFromToken(input.token) : undefined;
    type UsageAccountingWitness = Awaited<ReturnType<NonNullable<NativeAgentSessionUsagePublisher['resolveAccountingWitness']>>>;
    const witnesses = new Map<string, Promise<UsageAccountingWitness>>();
    let storagePromise: ReturnType<typeof readOrCreateDeviceLocalSecretStorage> | undefined;
    const readStorage = async () => {
        const storage = storagePromise ??= readOrCreateDeviceLocalSecretStorage({ path: happierConfiguration.deviceLocalSecretKeyFile });
        try {
            return await storage;
        } catch (error) {
            if (storagePromise === storage) storagePromise = undefined;
            throw error;
        }
    };
    return async nativeSessionId => {
        const serverId = input.readServerId();
        if (!accountId || !serverId || !input.agent || input.signal.aborted || !input.isCurrent()) return undefined;
        const existing = witnesses.get(nativeSessionId);
        if (existing) return existing;
        let resolvedSourceKey: string | undefined;
        const witness = (async (): Promise<UsageAccountingWitness> => {
            resolvedSourceKey = await input.resolveSourceKey?.(nativeSessionId)?.catch(() => undefined);
            if (input.signal.aborted || !input.isCurrent()) return undefined;
            const storage = await readStorage();
            if (input.signal.aborted || !input.isCurrent()) return undefined;
            return { authority: { serverId, accountId, machineId: input.machineId },
                storage, agent: input.agent, nativeSessionId, ...(resolvedSourceKey ? { sourceKey: resolvedSourceKey } : {}) };
        })();
        witnesses.set(nativeSessionId, witness);
        void witness.then(
            () => {
                if (input.resolveSourceKey && resolvedSourceKey === undefined && witnesses.get(nativeSessionId) === witness) {
                    witnesses.delete(nativeSessionId);
                }
            },
            () => {
                if (witnesses.get(nativeSessionId) === witness) witnesses.delete(nativeSessionId);
            },
        );
        return witness;
    };
}

type NativeTranscriptSource = NonNullable<ReturnType<NonNullable<AgentSessionRuntime['describeExternalTranscriptSource']>>>;

type NativeAgentSessionDirectFacets = Readonly<{
    cloudTranscriptProjection?: Omit<Parameters<typeof createCloudTranscriptObservation>[0],
        'lifetime' | 'readCloudTranscript' | 'observeTerminalTurn'>;
    readExecutionRunRolePolicy?: SessionRuntimeControls['readExecutionRunRolePolicy'];
    scmCommandRunner?: ScmCommandRunner;
    scmCheckpointPhaseRunner?: RepositoryCheckpointPhaseRunner;
    managedProviderRunServices?: SessionRuntimeControls['managedProviderRunServices'];
    readAppliedTeamCredentialModel?: () => import('@happier-dev/protocol').TeamCredentialProviderModelSelectionV1 | null | undefined;
    openedWithoutConnectedServices?: () => boolean;
    providerBinding?: AgentSessionOpenRequest['providerBinding'];
    projectModelId?: (modelId: AgentSessionModelsSnapshot['currentModelId']) => AgentSessionModelsSnapshot['currentModelId'];
    getWorkspaceWrites?: () => 'allow' | 'deny' | undefined;
    resolveMcpToolPolicy?: HostSessionRuntimeFactoryParams['resolveMcpToolPolicy'];
    prepareRunTeamCredentialProviderBinding?: SessionRuntimeControls['prepareRunTeamCredentialProviderBinding'];
    goals?: AgentSessionGoalControl;
    prepareNativeGoalOwner?: HostSessionRuntimeFactoryParams['prepareNativeGoalOwner'];
    catalog?: AgentSessionCatalogControl;
    usageLimitRecovery?: AgentSessionUsageLimitRecoveryControl;
    context: AgentSessionRuntimeContext;
    cwd: string;
    connectedAccounts: NonNullable<AgentSessionOpenRequest['connectedAccounts']>;
    launchEnvironment?: AgentSessionOpenRequest['launchEnvironment'];
    capabilities: AgentSessionCapabilities;
    rollback?: ReturnType<typeof resolveAgentSessionRollbackControl>;
    cancellation: NativeAgentSessionCancellation;
    configuration: NativeAgentSessionConfiguration;
    compaction: NativeAgentSessionCompaction;
    /** Host observer of every native session id the runtime reports. */
    observeProviderSessionId?: (providerSessionId: string, nativeSessionLogPath: string | null) => void;
    observeProviderSessionIdOnStartup?: boolean;
}>;

type NativeAgentSessionCancellation =
    | Readonly<{ declared: false; explicitCancellationUnsupported?: true }>
    | Readonly<{
        declared: true;
        cancel: NonNullable<AgentSessionRuntime['cancel']>;
    }>;

function resolveNativeAgentSessionCancellation(
    agentId: string,
    capabilities: AgentSessionCapabilities,
    session: AgentSessionRuntime,
): NativeAgentSessionCancellation {
    if (session.explicitTurnCancellationSupported === false) return { declared: false, explicitCancellationUnsupported: true };
    if (capabilities.cancel !== true) return { declared: false };
    const cancel = session.cancel;
    if (typeof cancel !== 'function') {
        throw new PluginError({
            code: 'agent_session_cancellation_contract_mismatch',
            message: `Native Agent '${agentId}' declares sessions.cancel but its session runtime does not implement cancel`,
        });
    }
    return {
        declared: true,
        cancel: (request, options) => cancel.call(session, request, options),
    };
}

type NativeAgentSessionConfiguration =
    | Readonly<{ declared: false }>
    | Readonly<{
        declared: true;
        updateConfiguration: NonNullable<AgentSessionRuntime['updateConfiguration']>;
    }>;

function resolveNativeAgentSessionConfiguration(
    agentId: string,
    capabilities: AgentSessionCapabilities,
    session: AgentSessionRuntime,
): NativeAgentSessionConfiguration {
    if (capabilities.configuration !== true) return { declared: false };
    const updateConfiguration = session.updateConfiguration;
    if (typeof updateConfiguration !== 'function') {
        throw new PluginError({
            code: 'agent_session_configuration_contract_mismatch',
            message: `Native Agent '${agentId}' declares sessions.configuration but its session runtime does not implement updateConfiguration`,
        });
    }
    return {
        declared: true,
        updateConfiguration: (request) => updateConfiguration.call(session, request),
    };
}

type NativeAgentSessionCompaction = Readonly<{
    capability: import('@happier-dev/protocol/plugins/agents').AgentSessionCompactionCapability | null;
    compact?: NonNullable<AgentSessionRuntime['compact']>;
}>;

function resolveNativeAgentSessionCompaction(
    agentId: string,
    capabilities: AgentSessionCapabilities,
    session: AgentSessionRuntime,
): NativeAgentSessionCompaction {
    const capability = readEffectiveAgentSessionCompactionCapability({
        declaredCapability: capabilities.compaction,
        publishedSessionCapabilities: session.runtimeCapabilities?.sessionCapabilities,
    });
    if (capability?.manual !== true && capability?.idle?.mode !== 'host') return { capability };
    const compact = session.compact;
    if (typeof compact !== 'function') {
        throw new PluginError({
            code: 'agent_session_manual_compaction_contract_mismatch',
            message: `Native Agent '${agentId}' publishes ${capability.manual ? 'manual' : 'host idle'} compaction support but its session runtime does not implement compact`,
        });
    }
    return { capability, compact: (request, options) => options === undefined
        ? compact.call(session, request)
        : compact.call(session, request, options) };
}

type NativeAgentSessionInteractionLifecycle = Readonly<{
    onTurnTerminal(
        event: Extract<
            AgentSessionRuntimeEvent,
            { kind: 'turn-complete' | 'turn-failed' | 'turn-cancelled' }
        >,
        admissionWitness:
            NativeAgentNewTurnAdmissionWitness | null,
    ): void | Promise<void>;
    subscribeCommittedUserMessageSeq?(
        listener: (observation: Readonly<{ localId: string; seq: number }>) => void,
    ): () => void;
    subscribePendingProviderInputRetirement?(listener: (localId: string) => void): () => void;
    getCommittedUserMessageSeq?(localId: string): number | null;
    getLastObservedMessageSeq?(): number;
    updateMetadata?(updater: (metadata: Metadata) => Metadata): Promise<void> | void;
    canWriteOwnerMetadata?(): boolean;
    hasOwnerMetadataAuthority?(): boolean;
    publishOwnerRuntimeFacts?: PublishSessionOwnerRuntimeFacts;
    /** Records the ranges a rollback removed, through the daemon when this runner can't write owner metadata. */
    publishRollbackRanges?(ranges: readonly SessionRollbackRangeV1[]): ReturnType<typeof writeSessionOwnerRuntimeFacts>;
    onRollbackBoundary?(input: RuntimeRollbackBoundaryObservation): void | Promise<void>;
    onRollbackApplied?(input: Readonly<{
        turnId: string;
        restoredToTurnId: string;
        observedAtMs: number;
        agentTurnId?: string;
        agentRollbackOrdinal?: number;
    }>): void | Promise<void>;
}>;

type NativeAgentSessionDirectHostControls = Readonly<{
    readExecutionRunRolePolicy?: SessionRuntimeControls['readExecutionRunRolePolicy'];
    runScmCommand?: ScmCommandRunner;
    runScmCheckpointPhase?: RepositoryCheckpointPhaseRunner;
    managedProviderRunServices?: SessionRuntimeControls['managedProviderRunServices'];
    readAppliedTeamCredentialModel?: () => import('@happier-dev/protocol').TeamCredentialProviderModelSelectionV1 | null | undefined;
    openedWithoutConnectedServices?: () => boolean;
    prepareRunTeamCredentialProviderBinding?: SessionRuntimeControls['prepareRunTeamCredentialProviderBinding'];
    rollbackConversation?: (request: SessionRollbackRpcParams) => Promise<SessionRollbackRpcResult>;
    refreshGoal?: () => Promise<unknown>;
    setGoal?: (
        objective: string | undefined,
        options?: Readonly<{ status?: string; tokenBudget?: number | null }>,
    ) => Promise<unknown>;
    clearGoal?: () => Promise<unknown>;
    listVendorPlugins?: () => Promise<unknown>;
    listSkills?: () => Promise<unknown>;
    checkUsageLimitRecoveryNow?: (request: Readonly<{
        sessionId: string;
        agentId?: string;
        resumePromptMode?: 'standard' | 'off' | 'custom';
    }>) => Promise<unknown>;
    consumeUsageLimitResetCredit?: (request: Readonly<{
        sessionId: string;
        agentId?: string;
        issueFingerprint?: string;
        resumePromptMode?: 'standard' | 'off' | 'custom';
    }>) => Promise<unknown>;
}>;

function createNativeAgentSessionControlContext(params: Readonly<{
    context: AgentSessionRuntimeContext;
    cwd: string;
    activity: 'active' | 'inactive';
    connectedAccounts: NonNullable<AgentSessionOpenRequest['connectedAccounts']>;
    providerSessionId?: string;
    launchEnvironment?: AgentSessionOpenRequest['launchEnvironment'];
}>): AgentSessionControlContext {
    return Object.freeze({
        plugin: params.context.plugin,
        contribution: params.context.contribution,
        surface: params.context.surface,
        invokedAtMs: params.context.invokedAtMs,
        signal: params.context.signal,
        services: params.context.services,
        ui: params.context.ui,
        agent: params.context.agent,
        protocols: params.context.protocols,
        session: Object.freeze({
            id: params.context.session.id,
            cwd: params.cwd,
            activity: params.activity,
            ...(params.launchEnvironment ? { launchEnvironment: params.launchEnvironment } : {}),
            // Controls reach the Session's native store only as its own launch identity
            // (a separated member UID); the daemon UID cannot read that home.
            ...(params.context.session.services.nativeLaunch
                ? { nativeLaunch: params.context.session.services.nativeLaunch } : {}),
            ...(params.providerSessionId ? { providerSessionId: params.providerSessionId } : {}),
            connectedAccounts: Object.freeze([...params.connectedAccounts]),
        }),
    });
}

function directControlFailureResult(
    result: Readonly<{ status: string; diagnostic?: Readonly<{ code: string; message?: string; details?: unknown }>; goalControlFailure?: unknown }>,
) {
    const errorCode = result.diagnostic?.code ?? `agent_session_control_${result.status}`;
    const failure = SessionGoalControlFailureV1Schema.safeParse(result.goalControlFailure);
    const details = readSessionGoalControlDiagnosticDetails(result.diagnostic?.details);
    return Object.freeze({
        ok: false,
        errorCode,
        error: result.diagnostic?.message ?? errorCode,
        ...(details ? { details } : {}),
        ...(failure.success ? { goalControlFailure: failure.data } : {}),
    });
}

function diagnosticMessage(diagnostic: Readonly<{ code: string; message?: string }>): string {
    return diagnostic.message ?? diagnostic.code;
}

function buildNativeAgentSessionRuntimeIssue(
    event: Readonly<{
        diagnostic: Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>['diagnostic'];
        emittedAtMs: number;
    }>,
): SessionRuntimeIssueV1 {
    return classifyPrimarySessionRuntimeIssue({
        cause: 'session_error',
        error: event.diagnostic,
        occurredAt: event.emittedAtMs,
    });
}

type NativeAgentRuntimeDiagnostic = Extract<
    AgentSessionRuntimeEvent,
    { kind: 'turn-failed' }
>['diagnostic'];

function projectPublicNativeAgentRuntimeDiagnostic(
    diagnostic: NativeAgentRuntimeDiagnostic,
): NativeAgentRuntimeDiagnostic {
    const source = readPublicNativeAgentRuntimeDiagnosticSource(diagnostic.details);
    const details = diagnostic.details && typeof diagnostic.details === 'object' && !Array.isArray(diagnostic.details)
        ? diagnostic.details as Readonly<Record<string, unknown>> : null;
    const failureCause = SessionRuntimeFailureCauseV1Schema.safeParse(details?.failureCause);
    const classification = sanitizeConnectedServiceRuntimeFailureClassification(details?.runtimeAuthClassification);
    const measuredQuota = SessionRuntimeUsageLimitDetailsV1Schema.safeParse(details?.usageLimit).data;
    // Public lifecycle listeners need selected-account recovery facts, never private token evidence.
    const publicClassification = classification
        ? (({ failingAccessTokenFingerprint: _fingerprint, sourceProviderOrganizationId: _organization, rateLimits: _raw, ...safe }) => safe)(classification)
        : null;
    return {
        code: diagnostic.code,
        severity: diagnostic.severity,
        ...(diagnostic.message !== undefined ? { message: diagnostic.message } : {}),
        ...(diagnostic.remediation !== undefined ? { remediation: diagnostic.remediation } : {}),
        ...(source || failureCause.success ? { details: {
            v: 1,
            ...(source ? { source } : {}),
            ...(failureCause.success ? { failureCause: failureCause.data } : {}),
            ...(source && publicClassification ? { runtimeAuthClassification: publicClassification } : {}),
            // The Session turn owner gets the Agent's measurements. Account identity and
            // recovery action continue to come from the sanitized auth classification.
            ...(measuredQuota ? { usageLimit: {
                v: measuredQuota.v,
                resetAtMs: measuredQuota.resetAtMs,
                retryAfterMs: measuredQuota.retryAfterMs,
                quotaScope: measuredQuota.quotaScope,
                recoverability: 'wait',
                ...(measuredQuota.providerLimitId === undefined ? {} : { providerLimitId: measuredQuota.providerLimitId }),
                ...(measuredQuota.limitCategory === undefined ? {} : { limitCategory: measuredQuota.limitCategory }),
                ...(measuredQuota.utilization === undefined ? {} : { utilization: measuredQuota.utilization }),
                ...(measuredQuota.effectiveMeterId === undefined ? {} : { effectiveMeterId: measuredQuota.effectiveMeterId }),
                ...(measuredQuota.effectiveRemainingPct === undefined ? {} : { effectiveRemainingPct: measuredQuota.effectiveRemainingPct }),
                ...(measuredQuota.allWindows === undefined ? {} : { allWindows: measuredQuota.allWindows }),
            } } : {}),
        } } : {}),
    };
}

function readPublicNativeAgentRuntimeDiagnosticSource(
    details: NativeAgentRuntimeDiagnostic['details'],
) {
    if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
    const candidate = details as Readonly<Record<string, unknown>>;
    if (candidate.v !== 1) return null;
    const source = SessionRuntimeIssueSourceV1Schema.safeParse(candidate.source);
    return source.success ? source.data : null;
}

function projectPublicNativeAgentRuntimeEvent(
    event: AgentSessionRuntimeEvent,
): AgentSessionRuntimeEvent {
    switch (event.kind) {
        case 'input-rejected':
            return {
                ...event,
                diagnostic: projectPublicNativeAgentRuntimeDiagnostic(event.diagnostic),
            };
        case 'input-custody-unknown':
        case 'input-delivery-failed':
            return {
                ...event,
                issue: projectPublicNativeAgentRuntimeDiagnostic(event.issue),
            };
        case 'turn-failed':
            return {
                ...event,
                diagnostic: projectPublicNativeAgentRuntimeDiagnostic(event.diagnostic),
            };
        case 'turn-cancelled':
        case 'runtime-ended':
            return event.diagnostic
                ? {
                    ...event,
                    diagnostic: projectPublicNativeAgentRuntimeDiagnostic(event.diagnostic),
                }
                : event;
        case 'context-compaction':
            if (event.phase === 'failed' || event.phase === 'outcomeUnknown') {
                return {
                    ...event,
                    diagnostic: projectPublicNativeAgentRuntimeDiagnostic(event.diagnostic),
                };
            }
            if (event.phase === 'cancelled' && event.diagnostic) {
                return {
                    ...event,
                    diagnostic: projectPublicNativeAgentRuntimeDiagnostic(event.diagnostic),
                };
            }
            return event;
        default:
            return event;
    }
}

const NATIVE_AGENT_RUNTIME_ENDED_CODE = 'native_agent_runtime_ended';

function createNativeAgentRuntimeEndedError(issue: SessionRuntimeIssueV1 | null): Error {
    const preview = issue?.sanitizedPreview?.trim();
    return Object.assign(new Error(issue
        ? `Native Agent runtime ended (${issue.code})${preview ? `: ${preview}` : ''}`
        : 'Native Agent runtime is ended, disposing, or disposed'), {
        code: issue?.code ?? NATIVE_AGENT_RUNTIME_ENDED_CODE,
        ...(issue?.failureCause ? { failureCause: issue.failureCause } : {}),
    });
}

export function readConfiguredExternalSessionProviderOps(
    value: BackendExecutionSurfaces['externalSession'] | undefined,
): PluginExternalSessionsProviderOps | null {
    if (!value
        || typeof value.validateSource !== 'function'
        || typeof value.listCandidates !== 'function'
        || typeof value.pageTranscript !== 'function'
        || typeof value.readAfterTranscript !== 'function') {
        return null;
    }
    return {
        validateSource: value.validateSource,
        listCandidates: value.listCandidates,
        pageTranscript: value.pageTranscript,
        readAfterTranscript: value.readAfterTranscript,
        ...(value.materializeTranscriptMedia ? { materializeTranscriptMedia: value.materializeTranscriptMedia } : {}),
        ...(value.resolveLinkIdentity
            ? { resolveLinkIdentity: value.resolveLinkIdentity }
            : {}),
    };
}

/**
 * Exact source this Session was linked through, read from the Session's own
 * link authority.
 *
 * A retained Session that already holds a link binding must follow that source,
 * not whichever configured source of the aggregate happens to answer for the
 * same remote id: two configured sources can expose one remote session (two
 * Connected Account profiles over one home, a default home overlapping a
 * configured path), which otherwise reports the Session's own transcript as an
 * ambiguous identity or rebinds it to a source it was never linked through.
 *
 * The stored source is provider-normalized and may carry canonical fields the
 * configured instance never declared, so the follow-target owner selects its
 * configured entry by source identity rather than by configured key.
 */
function readBoundExternalSessionSource(
    agent: EngineResolutionAgent,
    metadata: Readonly<Record<string, unknown>>,
): Readonly<{
    source: ExternalSessionsSource;
    remoteSessionId: string;
}> | null {
    const resolution = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
    if (!resolution.ok) return null;
    const linked = resolution.linkedSession;
    return linked.agentId === agent.id
        ? Object.freeze({
            source: linked.source,
            remoteSessionId: linked.remoteSessionId,
        })
        : null;
}

function hasConnectedServiceProfileSourceInstances(agent: EngineResolutionAgent): boolean {
    return agent.richDefinition?.definition.surfaces?.externalSession.sources.some(
        (source) => source.instances?.some((instance) => instance.kind === 'connectedServiceProfiles') === true,
    ) === true;
}

export { toNativeAgentUsageObservation } from '@/usage/nativeAgentUsageObservation';

type NativeInputCorrelation = Readonly<{
    discussionAddressing?: DiscussionAddressingV1;
    actionRequestAttributionV1?: ActionRequestAttributionV1;
    inputId: string;
    turnId: string;
    deliveryKind: 'newTurn' | 'steer';
    userMessageSeq: number | null;
    userMessageSeqs?: readonly number[];
    causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
    authorityInputId?: string;
    admissionAbortController?: AbortController;
    agentStartCaller?: AgentStartSessionCallerV1;
    requestAttribution?: UsageRequestAttribution;
}>;

export type NativeAgentNewTurnAdmissionWitness =
    import('@/plugins/runtime/invocation/services/types').AgentInvocationTurnAdmissionWitness;

type NativeTurnAuthority = Readonly<{
    admitted: NativeAgentNewTurnAdmissionWitness;
    source?: NativeInputCorrelation;
    admittedAuthorityInputId?: string;
}>;

function resolveNativeSteerAuthority(
    admitted: NativeAgentNewTurnAdmissionWitness | null,
    steer: NativeInputCorrelation,
    admittedAuthorityInputId?: string,
): Readonly<{ permissionAuthority: SessionInputCausalPermissionAuthorityV1 | undefined; inputId: string }> | null {
    if (steer.actionRequestAttributionV1) {
        const previous = admitted?.actionRequestAttributionV1?.requester;
        const requested = steer.actionRequestAttributionV1.requester;
        if (previous?.serverId !== requested?.serverId || previous?.accountId !== requested?.accountId) return null;
        if (!admitted) return null;
    }
    const turnAuthority = admitted?.causalPermissionAuthority;
    const requested = steer.causalPermissionAuthority;
    const inheritedInputId = admittedAuthorityInputId ?? admitted?.inputId ?? steer.inputId;
    if (!requested) return { permissionAuthority: turnAuthority, inputId: inheritedInputId };
    const mode = resolveEffectivePermissionMode({
        currentMode: requested.admittedPermissionCeiling,
        admittedPermissionCeiling: turnAuthority?.admittedPermissionCeiling,
    });
    if (!mode.ok || mode.effectiveMode !== requested.admittedPermissionCeiling) return null;

    const turnSource = turnAuthority?.sourceAuthority;
    const steerSource = requested.sourceAuthority;
    if (steerSource && (
        turnSource
            ? steerSource.mediatorPluginId !== turnSource.mediatorPluginId
                || steerSource.sourceRef !== turnSource.sourceRef
                || steerSource.sourceRevisionOrEpoch !== turnSource.sourceRevisionOrEpoch
                || (steerSource.remoteApprovalMaxScope !== 'off'
                    && steerSource.remoteApprovalMaxScope !== turnSource.remoteApprovalMaxScope
                    && turnSource.remoteApprovalMaxScope !== 'session')
            : steerSource.remoteApprovalMaxScope !== 'off'
    )) return null;
    const sourceAuthority = steerSource ?? turnSource;
    if (!sourceAuthority || steerSource) return { permissionAuthority: requested, inputId: steer.inputId };
    return { inputId: inheritedInputId, permissionAuthority: materializeSessionInputCausalPermissionAuthorityV1({
        ...requested,
        sourceAuthority: { ...sourceAuthority, admittedPermissionCeiling: requested.admittedPermissionCeiling },
    }) };
}

export type NativeAgentNewTurnAdmissionOptions = Readonly<{
    signal: AbortSignal;
}>;

function copyCausalPermissionAuthorityForNativeRuntime(
    authority: SessionInputCausalPermissionAuthorityV1,
): SessionInputCausalPermissionAuthorityV1 {
    return {
        kind: 'admittedSessionInputV1',
        admittedPermissionCeiling: authority.admittedPermissionCeiling,
        ...(authority.sourceAuthority
            ? { sourceAuthority: { ...authority.sourceAuthority } }
            : {}),
    };
}

function createNativeAgentTurnAdmissionWitness(
    correlation: NativeInputCorrelation,
): NativeAgentNewTurnAdmissionWitness {
    const causalPermissionAuthority = correlation.causalPermissionAuthority
        ? materializeSessionInputCausalPermissionAuthorityV1(
            correlation.causalPermissionAuthority,
        )
        : null;
    if (correlation.causalPermissionAuthority && !causalPermissionAuthority) {
        throw new Error(
            'Native Agent runtime delivery requires a valid causal permission authority',
        );
    }
    return Object.freeze({
        inputId: correlation.inputId,
        ...(correlation.discussionAddressing ? { discussionAddressing: Object.freeze({ ...correlation.discussionAddressing }) } : {}),
        ...(correlation.actionRequestAttributionV1 ? {
            actionRequestAttributionV1: materializeActionRequestAttributionV1(correlation.actionRequestAttributionV1),
        } : {}),
        turnId: correlation.turnId,
        userMessageSeq: correlation.userMessageSeq,
        userMessageSeqs: Object.freeze([
            ...(correlation.userMessageSeqs ?? []),
        ]),
        ...(causalPermissionAuthority
            ? { causalPermissionAuthority }
            : {}),
        ...(correlation.agentStartCaller ? {
            agentStartCaller: Object.freeze({ ...correlation.agentStartCaller }),
        } : {}),
    });
}

function resolveNativeInputCorrelation(
    meta: RuntimeTurnPromptMeta | undefined,
    deliveryKind: NativeInputCorrelation['deliveryKind'],
    fallbackTurnId: string,
    expectedSessionId: string,
): NativeInputCorrelation | null {
    const inputId = resolveSingleNativeInputId(meta);
    if (!inputId) return null;
    const hasCausalPermissionAuthority = meta !== undefined
        && Object.hasOwn(meta, 'causalPermissionAuthority');
    const causalPermissionAuthority = hasCausalPermissionAuthority
        ? materializeSessionInputCausalPermissionAuthorityV1(
            meta?.causalPermissionAuthority,
        )
        : null;
    if (hasCausalPermissionAuthority && causalPermissionAuthority === null) {
        throw new Error(
            'Native Agent runtime delivery requires a valid causal permission authority',
        );
    }
    const agentStartCaller = meta?.agentStartCaller === undefined
        ? undefined : AgentStartSessionCallerV1Schema.parse(meta.agentStartCaller);
    const discussionAddressing = meta?.discussionAddressing === undefined ? undefined : DiscussionAddressingV1Schema.parse(meta.discussionAddressing);
    if (discussionAddressing && discussionAddressing.participantSessionId !== expectedSessionId) {
        throw new Error('Discussion question input must belong to this receiver Session');
    }
    const actionRequestAttributionV1 = meta?.actionRequestAttributionV1
        ? materializeActionRequestAttributionV1(meta.actionRequestAttributionV1) : undefined;
    if (agentStartCaller && agentStartCaller.sessionId !== expectedSessionId) {
        throw new Error('Native Agent runtime caller facts must belong to this Session');
    }
    return Object.freeze({
        inputId,
        ...(discussionAddressing ? { discussionAddressing: Object.freeze({ ...discussionAddressing }) } : {}),
        ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
        turnId: meta?.turnId || fallbackTurnId,
        deliveryKind,
        userMessageSeq: meta?.userMessageSeq ?? null,
        ...(meta?.userMessageSeqs ? { userMessageSeqs: [...meta.userMessageSeqs] } : {}),
        ...(causalPermissionAuthority
            ? { causalPermissionAuthority }
            : {}),
        ...(agentStartCaller ? { agentStartCaller: Object.freeze(agentStartCaller) } : {}),
    });
}

function resolveSingleNativeInputId(
    meta: RuntimeTurnPromptMeta | undefined,
): string | null {
    const suppliedIds = [
        ...(meta?.localId ? [meta.localId] : []),
        ...(meta?.localIds ?? []),
    ];
    if (suppliedIds.some((value) => readNonBlankOpaqueIdentifier(value) === null)) return null;
    const inputIds = [...new Set(suppliedIds)];
    if (inputIds.length !== 1) return null;
    const inputId = inputIds[0];
    if (!inputId) return null;
    return inputId;
}

function parseNativeStructuredInput(
    meta: RuntimeTurnPromptMeta | undefined,
) {
    const structuredInput = meta?.structuredInput;
    return structuredInput === undefined
        ? undefined
        : AgentRuntimeJsonValueV1Schema.parse(structuredInput);
}

function createAgentSessionContinuationUnreachableError(
    diagnostic: Extract<AgentSessionRuntimeEvent, { kind: 'input-rejected' }>['diagnostic'],
): Error {
    const error = Object.assign(new Error('Agent session continuation is unreachable.'), { diagnostic });
    error.name = AGENT_SESSION_CONTINUATION_UNREACHABLE_ERROR_NAME;
    return error;
}

type NativeAgentToolExecutionLifecycleObserver = Readonly<{
    capability: NonNullable<AgentRuntime['toolExecution']>['capability'];
    observeAfter(request: Readonly<{
        turnId: string;
        callId: string;
        name: string;
        input: Extract<AgentSessionRuntimeEvent, { kind: 'tool-call' }>['input'];
        outcome: Readonly<
            | { status: 'succeeded'; result: Extract<AgentSessionRuntimeEvent, { kind: 'tool-result' }>['output'] }
            | { status: 'failed'; code: string }
        >;
        timestampMs: number;
    }>): void | Promise<void>;
}>;

/**
 * Reuses the canonical native Session turn/custody/event controller for a
 * host-owned retained interaction such as Voice.
 */
export async function resolveNativeAgentSessionNativeHomeService(params: Readonly<{
    agent: EngineResolutionAgent;
    sourceEnvironment: Readonly<Record<string, string>>;
}>): Promise<ReturnType<typeof createAgentNativeHomeReadService> | null> {
    const descriptor = await params.agent.catalogEntry
        ?.getConnectedServiceStateSharingDescriptor?.()
        .catch(() => null);
    if (descriptor?.providerSupportStatus !== 'supported' || !descriptor.nativeHome) {
        return null;
    }
    // The source override belongs to state sharing. Read credentials from the home the Agent launches with.
    const { sourceEnvironmentKey: _sourceEnvironmentKey, ...launchHome } = descriptor.nativeHome;
    return createAgentNativeHomeReadService({
        root: resolveConnectedServiceNativeHomeRoot({
            nativeHome: launchHome,
            sourceEnvironment: params.sourceEnvironment,
            homeDir: resolveHomeDirFromEnvironment(params.sourceEnvironment),
        }),
        declaredFileIds: descriptor.authIsolation.secretEntries,
    });
}

export function composeNativeAgentSessionRuntimeContext(params: Readonly<{
    identity: Readonly<{
        pluginId: string;
        pluginVersion: string;
        agentId: string;
    }>;
    contributionId: string;
    invokedAtMs: number;
    sessionId: string;
    signal: AbortSignal;
    services: PluginServices;
    refreshRuntimeAuthViaDaemon?: RuntimeAuthRefreshViaDaemon;
    sessionServices: AgentSessionHostServices;
    ui: AgentSessionRuntimeContext['ui'];
    protocols: AgentSessionRuntimeContext['protocols'];
    workState: AgentSessionRuntimeContext['workState'];
}>): AgentSessionRuntimeContext {
    // The native scope refreshes its own exact materialization without exposing
    // unrelated Session operations or borrowing the parent's account selection.
    const sessionServices = params.refreshRuntimeAuthViaDaemon
        ? Object.freeze({
            ...params.sessionServices,
            auth: Object.freeze({ services: createDaemonRuntimeAuthRefreshService({
                refreshViaDaemon: params.refreshRuntimeAuthViaDaemon,
                signal: params.signal,
            }) }),
        })
        : params.sessionServices;
    return Object.freeze({
        plugin: Object.freeze({
            id: params.identity.pluginId,
            version: params.identity.pluginVersion,
        }),
        contribution: Object.freeze({
            id: params.contributionId,
            qualifiedId: resolveAgentContributionQualifiedId({
                pluginId: params.identity.pluginId,
                localId: params.contributionId,
            }),
        }),
        surface: 'agent' as const,
        invokedAtMs: params.invokedAtMs,
        session: Object.freeze({
            id: params.sessionId,
            services: sessionServices,
        }),
        signal: params.signal,
        services: params.services,
        ui: params.ui,
        agent: Object.freeze({ id: params.identity.agentId }),
        protocols: params.protocols,
        workState: params.workState,
    });
}

export function createNativeAgentSessionInteractionOperations(params: Readonly<{
    session: AgentSessionRuntime;
    sessionId: string;
    cwd: string;
    context: AgentSessionRuntimeContext;
    /**
     * The Agent's declared Session capabilities, resolved once by the engine
     * layer. Retained Session interactions are a projection of the same Agent,
     * so they must not re-derive capabilities from runtime method presence:
     * that made this path a second capability owner that could offer an
     * undeclared control and silently drop a declared one.
     */
    capabilities: AgentSessionCapabilities;
    connectedAccounts?: NonNullable<AgentSessionOpenRequest['connectedAccounts']>;
    initialConfiguration?: AgentSessionConfigurationSnapshot;
    expectedProviderSessionId?: string;
    usagePublisher?: NativeAgentSessionUsagePublisher;
    publications?: NativeAgentSessionPublications;
}>): PluginRuntimeHookOperations {
    const capabilities = params.capabilities;
    return createNativeAgentSessionOperations(
        params.session,
        params.sessionId,
        undefined,
        params.expectedProviderSessionId,
        params.usagePublisher,
        params.initialConfiguration,
        undefined,
        {
            context: params.context,
            cwd: params.cwd,
            connectedAccounts: params.connectedAccounts ?? [],
            goals: resolveNativeAgentSessionGoals(params.session, capabilities),
            capabilities,
            cancellation: resolveNativeAgentSessionCancellation(
                params.context.agent.id,
                capabilities,
                params.session,
            ),
            configuration: resolveNativeAgentSessionConfiguration(
                params.context.agent.id,
                capabilities,
                params.session,
            ),
            compaction: resolveNativeAgentSessionCompaction(
                params.context.agent.id,
                capabilities,
                params.session,
            ),
        },
        params.publications,
    );
}

export function createNativeAgentSessionOperations(
    session: AgentSessionRuntime,
    expectedSessionId: string,
    disposeRuntimeScope?: () => void | Promise<void>,
    expectedProviderSessionId?: string,
    usagePublisher?: NativeAgentSessionUsagePublisher,
    initialConfiguration?: AgentSessionConfigurationSnapshot,
    abortSessionScope?: () => void,
    directFacets?: NativeAgentSessionDirectFacets,
    publications?: NativeAgentSessionPublications,
    initialRollbackTurns: readonly Readonly<{
        turnId: string;
        userMessageSeq: number | null;
        providerCheckpoint?: Extract<AgentSessionRuntimeEvent, { kind: 'turn-rollback-boundary' }>['providerCheckpoint'];
        rollbackEligible?: boolean;
    }>[] = [],
    interactionLifecycle?: NativeAgentSessionInteractionLifecycle,
    sanitizeDisposeError?: (error: unknown) => unknown,
    authorizeNewTurn?: (
        witness: NativeAgentNewTurnAdmissionWitness,
        options: NativeAgentNewTurnAdmissionOptions,
    ) => Promise<Readonly<{ status: 'admitted' }>>,
    bindActiveTurnAdmissionWitnessReader?: (
        reader: () => NativeAgentNewTurnAdmissionWitness | null,
    ) => void,
    toolExecutionLifecycle?: NativeAgentToolExecutionLifecycleObserver,
    runtimeIncarnationId = randomUUID(),
): PluginRuntimeHookOperations {
    if (!directFacets) {
        throw new PluginError({
            code: 'agent_session_capabilities_missing',
            message: 'Native Agent session operations require declared session capabilities',
        });
    }
    const canWriteOwnerMetadata = interactionLifecycle?.canWriteOwnerMetadata ?? (() => true);
    const hasOwnerMetadataAuthority = interactionLifecycle?.hasOwnerMetadataAuthority ?? (() => true);
    let disposeStarted = false;
    let disposePromise: Promise<void> | null = null;
    let disposeRuntimeScopePromise: Promise<void> | null = null;
    const observeUsage = usagePublisher && createNativeAgentSessionUsageObserver(usagePublisher, () => !disposeStarted, runtimeIncarnationId);
    const invariant = createAgentSessionTurnInvariant<Readonly<{
        witness: NativeAgentNewTurnAdmissionWitness; authorityInputId: string;
    }>>({
        sessionId: expectedSessionId,
        // A respawned runner's adopted Agent finishes the previous runner's turn.
        takeAdoptedTurnId: createSessionHolderAdoptedTurnReader(),
        ...(expectedProviderSessionId ? { expectedProviderSessionId } : {}),
        ...(session.runtimeCapabilities?.providerContinuations?.supported === true ? {
            providerContinuations: {
                captureToolContext: (turnId: string) => {
                    const witness = readActiveTurnAdmissionWitness();
                    const authorityInput = readCurrentTurnAuthorityInput();
                    return witness?.turnId === turnId && authorityInput
                        ? { witness, authorityInputId: authorityInput.inputId } : null;
                },
            },
        } : {}),
    });
    const declaredSteer = directFacets.capabilities.delivery.includes('steer');
    const rollbackControl = directFacets.rollback ?? resolveAgentSessionRollbackControl(
        session.conversationRollback, directFacets.capabilities.conversationRollback,
    );
    const runtimeSteerSupport = declaredSteer ? session.inFlightSteerSupported : undefined;
    const readRuntimeSteerSupport = () => runtimeSteerSupport === true && !activeControlUnavailable();
    const isRuntimeSteerAvailable = () => readRuntimeSteerSupport() && invariant.read().activeTurnId !== null;
    const publishRuntimeSteerStatus = (observedAt: number | 'open') => {
        if (runtimeSteerSupport === undefined) return;
        publications?.publishRuntimeSteerStatus(readRuntimeSteerSupport(), isRuntimeSteerAvailable(), observedAt);
    };
    let lastProviderSessionEvent: Extract<AgentSessionRuntimeEvent, { kind: 'provider-session-id' }> | null = null;
    let deliveryOutcomeHandler: ((outcome: PluginRuntimePromptDeliveryOutcome) => void) | null = null;
    let providerNativeCommandNames = new Set<string>();
    const inputCorrelations = new Map<string, NativeInputCorrelation>();
    const acceptedInputIds = new Set<string>();
    const rejectedInputIds = new Set<string>();
    const uncertainInputIds = new Set<string>();
    const pendingToolExecutions = new Map<string, Readonly<{
        turnId: string;
        callId: string;
        name: string;
        input: Extract<AgentSessionRuntimeEvent, { kind: 'tool-call' }>['input'];
    }>>();
    const toolExecutionKey = (turnId: string, callId: string): string =>
        `${turnId.length}:${turnId}${callId}`;
    let activeTurnAuthority: NativeTurnAuthority | null = null;
    let nativeRealtimeInput: Readonly<{
        admission: NonNullable<NativeAgentNewTurnAdmissionWitness['nativeRealtimeAdmission']>;
        agentStartCaller: AgentStartSessionCallerV1;
        signal: AbortSignal;
        dispose(): void;
    }> | null = null;
    // Diagnostic timing only; custody and event admission remain with the invariant.
    let firstAssistantTextTiming: Readonly<{ turnId: string; localId: string; startedAt: number }> | null = null;
    let nativeTurnOrdinal = 0;
    let runtimeEndedIssue: SessionRuntimeIssueV1 | null = null;
    let configuration = initialConfiguration;
    let providerBinding = directFacets.providerBinding;
    const projectModelSnapshot = (snapshot: AgentSessionModelsSnapshot): AgentSessionModelsSnapshot => {
        const projected = directFacets.projectModelId
            ? { ...snapshot, currentModelId: directFacets.projectModelId(snapshot.currentModelId) }
            : snapshot;
        const model = providerBinding?.model;
        const currentModelId = projected.currentModelId;
        const contextWindowTokens = model?.contextWindowTokens;
        if (providerBinding?.source?.kind !== 'team_resource' || !model
            || snapshot.currentModelId !== model.id || !currentModelId || contextWindowTokens === undefined) {
            return projected;
        }

        // Team bindings open inside this runtime, outside the host's Provider handoff.
        // Carry the admitted window as a current-model fact even when native discovery is withheld.
        const models = projected.models?.slice() ?? [];
        const index = models.findIndex(candidate => candidate.id === currentModelId);
        if (index === -1) {
            models.push({ id: currentModelId, name: model.name, contextWindowTokens });
        } else {
            models[index] = { ...models[index]!, contextWindowTokens };
        }
        return { ...projected, models, ...(projected.models === null ? { observedAt: 0 } : {}) };
    };
    const rollbackTurns: Array<Readonly<{
        turnId: string;
        requestAttribution?: UsageRequestAttribution;
        localId?: string;
        userMessageSeq: number | null;
        providerCheckpoint?: Extract<
            AgentSessionRuntimeEvent,
            { kind: 'turn-rollback-boundary' }
        >['providerCheckpoint'];
        rollbackBoundaryEvent?: Extract<
            AgentSessionRuntimeEvent,
            { kind: 'turn-rollback-boundary' }
        >;
        didPublishRollbackBoundary?: boolean;
        didPublishTerminal?: boolean;
        rollbackEligible?: boolean;
    }>> = initialRollbackTurns.map((turn) => Object.freeze({ ...turn, requestAttribution: undefined }));
    const pendingRollbackJoinByLocalId = new Map<string, Readonly<{ turnId: string }>>();
    const readActiveTurnAuthority = (): NativeTurnAuthority | null => {
        const turnId = invariant.read().activeTurnId ?? readPendingNewTurnId();
        const record = activeTurnAuthority;
        if (!record || record.admitted.turnId !== turnId
            || rejectedInputIds.has(record.admitted.inputId)
            || uncertainInputIds.has(record.admitted.inputId)
            || record.admitted.signal?.aborted) return null;
        return record;
    };
    const readCurrentTurnAuthorityInput = (): Readonly<{ turnId: string; inputId: string }> | null => {
        const record = readActiveTurnAuthority();
        return record ? {
            turnId: record.admitted.turnId,
            inputId: record.source?.authorityInputId ?? record.admittedAuthorityInputId ?? record.admitted.inputId,
        } : null;
    };
    const readActiveTurnAdmissionWitness = (): NativeAgentNewTurnAdmissionWitness | null => {
        const record = readActiveTurnAuthority();
        if (!record) return null;
        const { admitted, source } = record;
        if (!source) return admitted;
        const { discussionAddressing: _discussionAddressing, ...turn } = admitted;
        return Object.freeze({
            ...turn,
            sourceInputId: source.inputId,
            ...(source.discussionAddressing ? { discussionAddressing: source.discussionAddressing } : {}),
            ...(source.actionRequestAttributionV1 ? { actionRequestAttributionV1: source.actionRequestAttributionV1 } : {}),
            ...(source.causalPermissionAuthority ? { causalPermissionAuthority: source.causalPermissionAuthority } : {}),
        });
    };
    bindActiveTurnAdmissionWitnessReader?.(readActiveTurnAdmissionWitness);
    const prepareInputCorrelation = (inputId: string): void => {
        // Definitive refusal ends this provider attempt. The durable Pending
        // owner may retry the same user input; uncertain custody stays fenced.
        if (rejectedInputIds.has(inputId) && !uncertainInputIds.has(inputId)) {
            inputCorrelations.delete(inputId);
            rejectedInputIds.delete(inputId);
            pendingRollbackJoinByLocalId.delete(inputId);
        }
        if (inputCorrelations.has(inputId)) {
            throw new Error('Native Agent runtime delivery cannot reuse an in-flight Queue localId');
        }
    };
    const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
    let pendingEventPublication: Promise<void> | null = null;
    type NativeTurnTerminalEvent = Extract<
        AgentSessionRuntimeEvent,
        { kind: 'turn-complete' | 'turn-cancelled' | 'turn-failed' }
    >;
    type NativeTurnCompletion = {
        readonly observedTurnIds: Set<string>;
        settled: boolean;
        error: Error | null;
        readonly waiters: Set<{
            resolve: () => void;
            reject: (error: Error) => void;
            cancelDeadline: (() => void) | null;
        }>;
    };
    let turnCompletion: NativeTurnCompletion | null = null;
    // New prompts and turn-neutral native controls share this dispatch boundary.
    // A Goal queued during a turn must not race the next input out of Queue.
    const inputDispatch = new AsyncLock();
    const ensureTurnCompletion = (): NativeTurnCompletion => {
        if (!turnCompletion || turnCompletion.settled) {
            turnCompletion = {
                observedTurnIds: new Set(),
                settled: false,
                error: null,
                waiters: new Set(),
            };
        }
        return turnCompletion;
    };
    const settleTurnCompletion = (event?: NativeTurnTerminalEvent, error?: Error): void => {
        const completion = turnCompletion;
        if (!completion || completion.settled) return;
        if (event) {
            const turnId = readNonBlankOpaqueIdentifier(event.turnId);
            if (completion.observedTurnIds.size > 0 && (!turnId || !completion.observedTurnIds.has(turnId))) return;
        }
        completion.settled = true;
        completion.error = error ?? (
            event?.kind === 'turn-failed'
                ? createRuntimeTurnFailureAlreadySurfacedError({
                    message: `Native Agent session turn failed${
                            event.diagnostic.message?.trim()
                            ? `: ${event.diagnostic.message.trim()}`
                            : ''
                    }`,
                    event,
                })
                : null
        );
        for (const waiter of Array.from(completion.waiters)) {
            waiter.cancelDeadline?.();
            if (completion.error) waiter.reject(completion.error);
            else waiter.resolve();
        }
        completion.waiters.clear();
    };
    const observeTurnCompletion = (event: AgentSessionRuntimeEvent): void => {
        const completion = turnCompletion;
        if (!completion || completion.settled) return;
        if (event.kind === 'runtime-ended') {
            settleTurnCompletion(undefined, createNativeAgentRuntimeEndedError(runtimeEndedIssue));
            return;
        }
        if (event.kind === 'turn-start') {
            const turnId = readNonBlankOpaqueIdentifier(event.turnId);
            if (turnId) completion.observedTurnIds.add(turnId);
            return;
        }
        if (isNativeAgentTurnTerminal(event)) {
            settleTurnCompletion(event);
        }
    };
    const settleUnstartedTurn = (): void => {
        if (!invariant.read().activeTurnId && !readPendingNewTurnId()) {
            settleTurnCompletion();
        }
    };
    let onRollbackBoundary = interactionLifecycle?.onRollbackBoundary;
    let publishCanonicalEvent: ((event: AgentSessionRuntimeEvent) => void) | null = (event) => {
        const publicEvent = projectPublicNativeAgentRuntimeEvent(event);
        observeTurnCompletion(event);
        for (const listener of listeners) {
            try {
                listener(publicEvent);
            } catch {
                logger.debug('[NativeAgentSession] failed to publish runtime event to subscriber (non-fatal)');
            }
        }
        if (event.kind === 'turn-complete' || event.kind === 'turn-cancelled') {
            const index = rollbackTurns.findIndex((turn) => turn.turnId === event.turnId);
            if (index >= 0) {
                const current = rollbackTurns[index]!;
                rollbackTurns[index] = Object.freeze({ ...current, didPublishTerminal: true });
                if (current.userMessageSeq !== null) publishCachedRollbackBoundary(index, current.userMessageSeq);
            }
        }
    };
    const publishCachedRollbackBoundary = (index: number, userMessageSeq: number): void => {
        const current = rollbackTurns[index];
        if (!current?.rollbackBoundaryEvent || current.didPublishRollbackBoundary === true
            || !current.didPublishTerminal || !onRollbackBoundary) return;
        rollbackTurns[index] = Object.freeze({
            ...current,
            userMessageSeq,
            didPublishRollbackBoundary: true,
        });
        try {
            void Promise.resolve(onRollbackBoundary({
                event: current.rollbackBoundaryEvent,
                startUserMessageSeq: userMessageSeq,
            })).catch(() => {
                logger.debug('[NativeAgentSession] failed to publish rollback boundary lifecycle (non-fatal)');
            });
        } catch {
            logger.debug('[NativeAgentSession] failed to publish rollback boundary lifecycle (non-fatal)');
        }
    };
    const observeCommittedUserMessageSeq = (
        observation: Readonly<{ localId: string; seq: number }>,
    ): void => {
        if (disposeStarted) return;
        const localId = readNonBlankOpaqueIdentifier(observation.localId);
        if (localId === null
            || !Number.isSafeInteger(observation.seq)
            || observation.seq < 0) {
            return;
        }
        const pendingJoin = pendingRollbackJoinByLocalId.get(localId);
        if (!pendingJoin) return;
        pendingRollbackJoinByLocalId.delete(localId);

        const correlation = inputCorrelations.get(localId);
        if (
            correlation
            && correlation.turnId === pendingJoin.turnId
            && correlation.userMessageSeq === null
        ) {
            inputCorrelations.set(localId, Object.freeze({
                ...correlation,
                userMessageSeq: observation.seq,
                userMessageSeqs: Object.freeze([observation.seq]),
            }));
        }

        const index = rollbackTurns.findIndex(
            (turn) => turn.turnId === pendingJoin.turnId && turn.localId === localId,
        );
        if (index < 0) return;
        const current = rollbackTurns[index]!;
        if (current.userMessageSeq !== null) return;
        rollbackTurns[index] = Object.freeze({
            ...current,
            userMessageSeq: observation.seq,
        });
        publishCachedRollbackBoundary(index, observation.seq);
    };
    let unsubscribeCommittedUserMessageSeq: (() => void) | null = null;
    if (interactionLifecycle?.subscribeCommittedUserMessageSeq) {
        unsubscribeCommittedUserMessageSeq = interactionLifecycle.subscribeCommittedUserMessageSeq(
            observeCommittedUserMessageSeq,
        );
    }
    let unsubscribePendingProviderInputRetirement = interactionLifecycle?.subscribePendingProviderInputRetirement?.(
        (inputId) => {
            if (disposeStarted) return;
            const correlation = inputCorrelations.get(inputId);
            if (!correlation || acceptedInputIds.has(inputId)) return;
            if (correlation.deliveryKind === 'newTurn' && invariant.read().activeTurnId === correlation.turnId) return;
            inputCorrelations.delete(inputId);
            rejectedInputIds.delete(inputId);
            uncertainInputIds.delete(inputId);
            pendingRollbackJoinByLocalId.delete(inputId);
            if (activeTurnAuthority?.admitted.inputId === inputId) activeTurnAuthority = null;
            correlation.admissionAbortController?.abort(new Error('Native Agent input retired before admission'));
            try {
                publications?.readActiveInputBinding()?.onInputRetired?.(inputId);
            } finally {
                settleUnstartedTurn();
            }
        },
    ) ?? null;
    const emitDeliveryOutcome = (outcome: RuntimeExactProviderInputOutcome): void => {
        try {
            const { localInputId, ...rest } = outcome;
            deliveryOutcomeHandler?.({
                ...rest,
                localId: localInputId,
            });
        } catch {
            // Queue settlement owns retry/recovery. A consumer callback cannot corrupt runtime observation.
        }
    };
    const retireUndispatchedInput = (correlation: NativeInputCorrelation, reason: Error): void => {
        rejectedInputIds.add(correlation.inputId);
        emitDeliveryOutcome({ type: 'input-rejected-before-provider', localInputId: correlation.inputId,
            userMessageSeq: correlation.userMessageSeq,
            ...(correlation.userMessageSeqs ? { userMessageSeqs: correlation.userMessageSeqs } : {}),
            reason: 'host_retired_before_dispatch',
            diagnostic: { code: 'host_retired_before_dispatch', severity: 'warning' },
            retryable: true, retireLocalCustodyAfterDurableBlock: true });
        correlation.admissionAbortController?.abort(reason);
    };
    const observeInputEvidence = (
        event: Extract<AgentSessionRuntimeEvent, {
            kind: 'input-accepted' | 'input-rejected' | 'input-custody-unknown' | 'input-delivery-failed';
        }>,
    ): void => {
        if (expectedSessionId && event.sessionId !== expectedSessionId) return;
        if (event.inputIds.length !== 1) return;
        const inputId = event.inputIds[0];
        const correlation = inputId ? inputCorrelations.get(inputId) : undefined;
        if (!correlation || !matchesNativeAgentInput(correlation, event)) return;
        if (acceptedInputIds.has(correlation.inputId) && event.kind !== 'input-delivery-failed') return;
        if (rejectedInputIds.has(correlation.inputId) && event.kind !== 'input-rejected') return;
        if (event.kind === 'input-custody-unknown' || event.kind === 'input-delivery-failed') {
            uncertainInputIds.add(correlation.inputId);
            if (
                activeTurnAuthority?.admitted.inputId
                === correlation.inputId
            ) {
                activeTurnAuthority = null;
            }
        }
        if (event.kind === 'input-rejected') {
            const alreadyRejected = rejectedInputIds.has(correlation.inputId);
            rejectedInputIds.add(correlation.inputId);
            uncertainInputIds.delete(correlation.inputId);
            pendingRollbackJoinByLocalId.delete(correlation.inputId);
            if (
                activeTurnAuthority?.admitted.inputId
                === correlation.inputId
            ) {
                activeTurnAuthority = null;
            }
            if (!alreadyRejected && correlation.deliveryKind === 'newTurn') settleUnstartedTurn();
        } else if (event.kind === 'input-accepted' && correlation.deliveryKind === 'steer') {
            const authority = readActiveTurnAuthority();
            if (authority?.admitted.turnId === correlation.turnId) {
                activeTurnAuthority = { admitted: authority.admitted, source: correlation,
                    ...(authority.admittedAuthorityInputId ? { admittedAuthorityInputId: authority.admittedAuthorityInputId } : {}),
                };
            }
            inputCorrelations.delete(correlation.inputId);
            acceptedInputIds.delete(correlation.inputId);
            uncertainInputIds.delete(correlation.inputId);
        } else if (event.kind === 'input-accepted') {
            acceptedInputIds.add(correlation.inputId);
            uncertainInputIds.delete(correlation.inputId);
            if (correlation.userMessageSeq === null) {
                pendingRollbackJoinByLocalId.set(correlation.inputId, Object.freeze({
                    turnId: correlation.turnId,
                }));
                const alreadyCommittedSeq = interactionLifecycle?.getCommittedUserMessageSeq?.(
                    correlation.inputId,
                ) ?? null;
                if (alreadyCommittedSeq !== null) {
                    observeCommittedUserMessageSeq({
                        localId: correlation.inputId,
                        seq: alreadyCommittedSeq,
                    });
                }
            }
        } else {
            pendingRollbackJoinByLocalId.delete(correlation.inputId);
        }
        const identity = {
            localInputId: correlation.inputId,
            userMessageSeq: correlation.userMessageSeq,
            ...(correlation.userMessageSeqs ? { userMessageSeqs: correlation.userMessageSeqs } : {}),
        };
        if (event.kind === 'input-accepted') {
            emitDeliveryOutcome({
                type: 'input-accepted',
                ...identity,
                delivery: event.delivery,
                acceptedAtMs: event.emittedAtMs,
            });
            return;
        }
        if (event.kind === 'input-rejected') {
            emitDeliveryOutcome({
                type: 'input-rejected',
                ...identity,
                diagnostic: event.diagnostic,
                retryable: event.retryable,
            });
            return;
        }
        if (event.kind === 'input-custody-unknown') {
            emitDeliveryOutcome({
                type: 'input-custody-unknown',
                ...identity,
                issue: event.issue,
            });
            return;
        }
        emitDeliveryOutcome({
            type: 'input-delivery-failed',
            ...identity,
            delivery: event.delivery,
            issue: event.issue,
            duplicateRisk: event.duplicateRisk,
        });
    };
    const observeNativeEvent = (input: AgentSessionRuntimeEvent): void => {
        const terminalAdmissionWitness =
            (
                input.kind === 'turn-complete'
                || input.kind === 'turn-failed'
                || input.kind === 'turn-cancelled'
            )
            && activeTurnAuthority?.admitted.turnId
                === input.turnId
                ? activeTurnAuthority.admitted
                : null;
        if (
            input.sessionId === expectedSessionId
            && (
                input.kind === 'input-accepted'
                || input.kind === 'input-rejected'
                || input.kind === 'input-custody-unknown'
                || input.kind === 'input-delivery-failed'
            )
        ) {
            const correlatedInputId = input.inputIds.length === 1 ? input.inputIds[0] : null;
            const correlation = correlatedInputId ? inputCorrelations.get(correlatedInputId) : undefined;
            if (!correlation || !matchesNativeAgentInput(correlation, input)) {
                logger.warn('[NativeAgentSession] rejected conflicting Queue correlation evidence', {
                    code: 'agent_runtime_input_correlation_conflict',
                    eventKind: input.kind,
                    sequence: input.sequence,
                    ...(correlation ? { turnId: correlation.turnId } : {}),
                });
                return;
            }
        }
        let runtimeEvent = input;
        if (input.kind === 'turn-rollback-boundary' && input.inputId !== undefined) {
            // Select the opening input before the invariant consumes the turn's boundary.
            const { inputId, ...boundary } = input;
            if (!rollbackTurns.some(turn => turn.turnId === boundary.turnId && turn.localId === inputId)) return;
            runtimeEvent = boundary;
        }
        const observation = invariant.observe(runtimeEvent);
        if (observation.status === 'rejected') {
            logger.warn('[NativeAgentSession] rejected canonical runtime event', {
                code: observation.diagnostic.code,
                eventKind: observation.diagnostic.details.eventKind,
                sequence: observation.diagnostic.details.sequence,
                ...(observation.diagnostic.details.turnId
                    ? { turnId: observation.diagnostic.details.turnId }
                    : {}),
            });
            return;
        }
        if (observation.status === 'ignored') return;
        const event = observation.event;
        let canonicalEvent: AgentSessionRuntimeEvent = event;
        if (event.kind === 'turn-start') {
            const { startingInputId: suppliedStartingInputId, ...nativeStart } = event;
            void suppliedStartingInputId;
            canonicalEvent = Object.freeze(nativeStart);
            if (!observation.providerContinuationContext) {
                const correlation = [...inputCorrelations.values()].find(
                    (candidate) => candidate.deliveryKind === 'newTurn' && candidate.turnId === event.turnId
                        && acceptedInputIds.has(candidate.inputId)
                        && !uncertainInputIds.has(candidate.inputId) && !rejectedInputIds.has(candidate.inputId),
                );
                // The person Start fact, not provider lifecycle evidence, grants
                // authority. Bind it only to turns observed while that attempt lives.
                if (!correlation && nativeRealtimeInput && !nativeRealtimeInput.signal.aborted) {
                    activeTurnAuthority = { admitted: Object.freeze({
                        inputId: nativeRealtimeInput.admission.admissionId,
                        turnId: event.turnId,
                        userMessageSeq: null,
                        userMessageSeqs: Object.freeze([]),
                        nativeRealtimeAdmission: nativeRealtimeInput.admission,
                        agentStartCaller: nativeRealtimeInput.agentStartCaller,
                        signal: nativeRealtimeInput.signal,
                    }) };
                }
                // Only the host's admitted Queue correlation establishes the start
                // input. Discard any Agent-supplied claim before public publication.
                canonicalEvent = Object.freeze({ ...nativeStart,
                    ...(correlation ? { startingInputId: correlation.inputId } : {}),
                });
                if (!rollbackTurns.some((turn) => turn.turnId === event.turnId)) {
                    // Lifecycle subscribers read the immutable start witness during
                    // publication, before input custody retires below.
                    rollbackTurns.push(Object.freeze({
                        turnId: event.turnId,
                        ...(correlation?.requestAttribution ? { requestAttribution: correlation.requestAttribution } : {}),
                        ...(correlation ? { localId: correlation.inputId } : {}),
                        userMessageSeq: correlation?.userMessageSeq ?? null,
                    }));
                }
            }
            if (observation.providerContinuationContext) {
                activeTurnAuthority = { admitted: Object.freeze({
                    ...observation.providerContinuationContext.witness,
                    turnId: event.turnId,
                }), admittedAuthorityInputId: observation.providerContinuationContext.authorityInputId };
            }
        }
        if (event.kind === 'provider-session-id') {
            lastProviderSessionEvent = event;
            directFacets?.observeProviderSessionId?.(event.providerSessionId, event.nativeSessionLogPath?.trim() || null);
        }
        if (firstAssistantTextTiming
            && isForegroundTurnRuntimeTranscriptEvent(event)
            && event.turnId === firstAssistantTextTiming.turnId
            && ((event.kind === 'message-delta' && event.channel === 'assistant')
                || (event.kind === 'transcript-message-committed' && event.role === 'assistant'))
            && event.text.length > 0) {
            logger.infoFile('[NativeAgentSession] Turn phase', {
                phase: 'first_assistant_text', eventKind: event.kind, sessionId: expectedSessionId,
                turnId: event.turnId, localId: firstAssistantTextTiming.localId,
                durationMs: Math.round(performance.now() - firstAssistantTextTiming.startedAt),
            });
            firstAssistantTextTiming = null;
        }
        if (event.kind === 'config-options' && interactionLifecycle?.updateMetadata) {
            const sessionConfigOptionsV1 = {
                v: 1 as const, agentId: directFacets.context.agent.id, updatedAt: event.emittedAtMs,
                ...(event.modelConfigOptionId === undefined ? {} : { modelConfigOptionId: event.modelConfigOptionId }),
                configOptions: event.configOptions.map(({ options, groups, overridesWhenOn, ...option }) => ({ ...option,
                    ...(overridesWhenOn === undefined ? {} : { overridesWhenOn: { ...overridesWhenOn, optionIds: [...overridesWhenOn.optionIds] } }),
                    ...(options === undefined ? {} : { options: [...options] }),
                    ...(groups === undefined ? {} : { groups: groups.map(group => ({ ...group, options: [...group.options] })) }),
                })),
            };
            const updateMetadata = interactionLifecycle.updateMetadata;
            void writeSessionOwnerRuntimeFacts({
                session: { canWriteOwnerMetadata, hasOwnerMetadataAuthority },
                facts: { catalog: { sessionConfigOptionsV1 } },
                writeLocally: () => publishSessionControlsMetadataBestEffort({
                    session: { updateMetadata }, sessionConfigOptionsState: sessionConfigOptionsV1,
                }),
                publishToDaemon: interactionLifecycle.publishOwnerRuntimeFacts,
            }).catch(error => { logger.debug('[NativeAgentSession] Config catalog publication failed', error); });
        }
        if (event.kind === 'catalog-changed') publications?.observeCatalogChange(event, runtimeIncarnationId);
        if (event.kind === 'available-commands') {
            const details = normalizeAvailableCommands(event.commands);
            providerNativeCommandNames = new Set(details.map((detail) => detail.command));
            if (interactionLifecycle?.updateMetadata) {
                publishSlashCommandsToMetadata({
                    session: { updateMetadata: interactionLifecycle.updateMetadata,
                        canWriteOwnerMetadata, hasOwnerMetadataAuthority },
                    details,
                    publishToDaemon: interactionLifecycle.publishOwnerRuntimeFacts,
                }).catch(error => { logger.debug('[NativeAgentSession] Slash catalog publication failed', error); });
            }
        }
        if (event.kind === 'runtime-ended') {
            if (event.diagnostic) {
                runtimeEndedIssue = buildNativeAgentSessionRuntimeIssue({
                    diagnostic: event.diagnostic,
                    emittedAtMs: event.emittedAtMs,
                });
            }
            const reason = createNativeAgentRuntimeEndedError(runtimeEndedIssue);
            for (const correlation of inputCorrelations.values()) {
                if (correlation.admissionAbortController) retireUndispatchedInput(correlation, reason);
            }
            nativeRealtimeInput?.dispose();
        }
        if (toolExecutionLifecycle && event.kind === 'tool-call' && isForegroundTurnRuntimeTranscriptEvent(event)) {
            pendingToolExecutions.set(
                toolExecutionKey(event.turnId, event.toolCallId),
                Object.freeze({
                    turnId: event.turnId,
                    callId: event.toolCallId,
                    name: event.toolName,
                    input: event.input,
                }),
            );
        }
        if (toolExecutionLifecycle && event.kind === 'tool-result' && isForegroundTurnRuntimeTranscriptEvent(event)) {
            const key = toolExecutionKey(event.turnId, event.toolCallId);
            const pending = pendingToolExecutions.get(key);
            if (pending) {
                pendingToolExecutions.delete(key);
                try {
                    void Promise.resolve(toolExecutionLifecycle.observeAfter({
                        ...pending,
                        outcome: event.isError === true
                            ? { status: 'failed', code: 'agent_tool_execution_failed' }
                            : { status: 'succeeded', result: event.output },
                        timestampMs: event.emittedAtMs,
                    })).catch(() => {
                        logger.debug('[NativeAgentSession] failed to observe Agent tool execution (non-fatal)');
                    });
                } catch {
                    logger.debug('[NativeAgentSession] failed to observe Agent tool execution (non-fatal)');
                }
            }
        }
        if (
            event.kind === 'turn-complete'
            || event.kind === 'turn-failed'
            || event.kind === 'turn-cancelled'
        ) {
            for (const [key, pending] of pendingToolExecutions) {
                if (pending.turnId === event.turnId) pendingToolExecutions.delete(key);
            }
        }
        let terminalLifecycleSettlement:
            Promise<void> | null = null;
        if (
            interactionLifecycle
            && (
                event.kind === 'turn-complete'
                || event.kind === 'turn-failed'
                || event.kind === 'turn-cancelled'
            )
        ) {
            try {
                terminalLifecycleSettlement =
                    Promise.resolve(
                        interactionLifecycle
                            .onTurnTerminal(
                                event,
                                terminalAdmissionWitness,
                            ),
                    ).catch(() => {
                        logger.debug('[NativeAgentSession] failed to settle turn-scoped interactions (non-fatal)');
                    });
            } catch {
                logger.debug('[NativeAgentSession] failed to cancel turn-scoped interactions (non-fatal)');
            }
        }
        if (
            (
                event.kind === 'turn-complete'
                || event.kind === 'turn-failed'
                || event.kind === 'turn-cancelled'
            )
            && activeTurnAuthority?.admitted.turnId
                === event.turnId
        ) {
            activeTurnAuthority = null;
        }
        if (
            event.kind === 'turn-start' || event.kind === 'turn-complete' || event.kind === 'turn-failed'
            || event.kind === 'turn-cancelled' || event.kind === 'runtime-ended'
        ) {
            publishRuntimeSteerStatus(event.emittedAtMs);
        }
        // Commit accepted input authority before lifecycle subscribers consume this event.
        if (
            event.kind === 'input-accepted'
            || event.kind === 'input-rejected'
            || event.kind === 'input-custody-unknown'
            || event.kind === 'input-delivery-failed'
        ) {
            observeInputEvidence(event);
        }
        if (pendingEventPublication || terminalLifecycleSettlement) {
            // Native admission stays synchronous, but no later accepted event may
            // overtake a terminal whose interaction cleanup is still settling.
            const publication = (pendingEventPublication ?? Promise.resolve())
                .then(() => terminalLifecycleSettlement)
                .then(() => { publishCanonicalEvent?.(canonicalEvent); });
            pendingEventPublication = publication;
            void publication.then(() => {
                if (pendingEventPublication === publication) pendingEventPublication = null;
            });
        } else {
            publishCanonicalEvent?.(canonicalEvent);
        }
        if (event.kind === 'usage-observed' && usagePublisher) {
            const latestTurn = rollbackTurns[rollbackTurns.length - 1];
            const requestProof = [...inputCorrelations.values()].find(candidate => candidate.turnId === event.turnId)?.requestAttribution
                ?? (latestTurn?.turnId === event.turnId ? latestTurn
                    : rollbackTurns.find(turn => turn.turnId === event.turnId))?.requestAttribution;
            const nativeProof = UsageRequestAttributionSchema.safeParse(event.attribution);
            const suppliedSource = nativeProof.success && nativeProof.data.turnId === event.turnId
                && nativeProof.data.source.kind === 'native' ? nativeProof.data.source : null;
            const acceptedNativeSource = suppliedSource?.connectedAccount && directFacets?.connectedAccounts.some(selection =>
                selection.account.service.pluginId === suppliedSource.connectedAccount?.service.pluginId
                && selection.account.service.localId === suppliedSource.connectedAccount?.service.localId);
            let attribution = event.scope === 'turn_delta'
                ? requestProof?.source.kind === 'provider' ? requestProof
                    : acceptedNativeSource && nativeProof.success ? nativeProof.data
                        : requestProof?.source.kind === 'native'
                            && (requestProof.source.connectedAccount === null || event.attribution === undefined) ? requestProof : undefined
                : undefined;
            // A native identity without a plan cannot erase dispatch's known
            // workspace scope. Preserve the native identity when accepted, but
            // never substitute a contradicted launch Account.
            if (event.scope === 'turn_delta' && requestProof?.source.kind === 'native'
                && requestProof.source.accountScope === 'workspace' && attribution?.source.kind !== 'provider'
                && !(attribution?.source.kind === 'native' && attribution.source.accountScope !== undefined)) {
                attribution = { v: 1, turnId: requestProof.turnId, source: { kind: 'native', accountScope: 'workspace',
                    connectedAccount: attribution?.source.kind === 'native' ? attribution.source.connectedAccount : null } };
            }
            observeUsage?.(event, attribution);
        }
        if (
            event.kind === 'input-accepted'
            || event.kind === 'input-rejected'
            || event.kind === 'input-custody-unknown'
            || event.kind === 'input-delivery-failed'
        ) {
            return;
        }
        if (event.kind === 'turn-start') {
            for (const [inputId, correlation] of inputCorrelations) {
                if (correlation.turnId !== event.turnId) continue;
                if (uncertainInputIds.has(inputId) || rejectedInputIds.has(inputId)) continue;
                inputCorrelations.delete(inputId);
                acceptedInputIds.delete(inputId);
                uncertainInputIds.delete(inputId);
            }
        }
        let rollbackStartUserMessageSeq: number | undefined;
        if (event.kind === 'turn-rollback-boundary') {
            const index = rollbackTurns.findIndex((turn) => turn.turnId === event.turnId);
            if (index >= 0) {
                const current = rollbackTurns[index]!;
                rollbackStartUserMessageSeq = current.userMessageSeq ?? undefined;
                rollbackTurns[index] = Object.freeze({
                    ...current,
                    rollbackBoundaryEvent: event,
                    ...(event.providerCheckpoint !== undefined
                        ? { providerCheckpoint: event.providerCheckpoint }
                        : {}),
                });
            }
            if (rollbackStartUserMessageSeq === undefined) return;
            publishCachedRollbackBoundary(index, rollbackStartUserMessageSeq);
        }
        if (event.kind === 'turn-failed') {
            for (const [localId, pendingJoin] of pendingRollbackJoinByLocalId) {
                if (pendingJoin.turnId === event.turnId) {
                    pendingRollbackJoinByLocalId.delete(localId);
                }
            }
        }
    };
    let subscription: ReturnType<AgentSessionRuntime['watch']> | null = null;
    const ensureSubscription = (): void => {
        if (subscription) return;
        let current = true;
        const watch = session.watch((event) => {
            if (current && !disposeStarted) observeNativeEvent(event);
        });
        subscription = {
            dispose() {
                current = false;
                try {
                    // SDK cleanup may reject asynchronously; fence immediately
                    // and contain that failure without delaying runtime retirement.
                    void Promise.resolve(watch.dispose()).catch(() => {
                        logger.debug('[NativeAgentSession] failed to dispose native event watch (non-fatal)');
                    });
                } catch {
                    logger.debug('[NativeAgentSession] failed to dispose native event watch (non-fatal)');
                }
            },
        };
    };
    const readPendingNewTurnId = (): string | null => {
        const pendingTurnIds = new Set(
            [...inputCorrelations.values()]
                .filter((correlation) => correlation.deliveryKind === 'newTurn'
                    && !rejectedInputIds.has(correlation.inputId))
                .map((correlation) => correlation.turnId),
        );
        return pendingTurnIds.size === 1 ? [...pendingTurnIds][0]! : null;
    };
    const createControlContext = (activity: 'active' | 'inactive'): AgentSessionControlContext => {
        if (!directFacets) throw new Error('Native Agent direct-facet context is unavailable');
        // Controls can be the first demand after Resume. Observe the admitted
        // native identity before reading it, just as prompt dispatch does.
        ensureSubscription();
        const providerSessionId = invariant.read().providerSessionId ?? undefined;
        return createNativeAgentSessionControlContext({
            context: directFacets.context,
            cwd: directFacets.cwd,
            activity,
            connectedAccounts: directFacets.connectedAccounts,
            launchEnvironment: directFacets.launchEnvironment,
            ...(providerSessionId ? { providerSessionId } : {}),
        });
    };
    const activeControlUnavailable = (): boolean => disposeStarted
        || invariant.read().runtimeEnded
        || directFacets?.context.signal.aborted === true;
    publishRuntimeSteerStatus('open');
    const runGoalMutation = (effect: (context: AgentSessionGoalControlContext) => Promise<AgentSessionGoalMutationResult>): Promise<AgentSessionGoalMutationResult> => inputDispatch.inLock(async (): Promise<AgentSessionGoalMutationResult> => {
        // Join the incumbent host turn's completion, including its ordered
        // publications. A failed turn can still leave a usable native Session.
        const completion = turnCompletion;
        if (completion && !completion.settled
            && (invariant.read().activeTurnId !== null || readPendingNewTurnId() !== null)) {
            await new Promise<void>(resolve => {
                completion.waiters.add({ resolve, reject: () => resolve(), cancelDeadline: null });
            });
        }
        if (activeControlUnavailable()) {
            return { status: 'unavailable', diagnostic: { code: 'native_goal_control_unavailable', severity: 'error' }, retryable: true,
                goalControlFailure: { phase: 'native_effect' } };
        }
        const context = createControlContext('active');
        try {
            await directFacets?.prepareNativeGoalOwner?.(context.signal);
        } catch (error) {
            return { status: 'rejected', diagnostic: { code: readActionErrorCodeV1(error) ?? 'action_failed', severity: 'error' }, retryable: false };
        }
        const apply = () => effect(Object.freeze({
            ...context,
            goalSource: directFacets.context.workState.publisher(directFacets.capabilities.goals!.source),
        }));
        return await apply();
    });
    const liveGoals = directFacets?.goals;
    const liveUsageLimitRecovery = session.usageLimitRecovery ?? directFacets?.usageLimitRecovery;
    const directHostControls: NativeAgentSessionDirectHostControls = directFacets
        ? Object.freeze({
            async runScmCommand(input) {
                if (activeControlUnavailable() || !directFacets.scmCommandRunner) {
                    return { success: false, stdout: '', stderr: 'scm_exec_unavailable', exitCode: -1 };
                }
                return await directFacets.scmCommandRunner(input);
            },
            async runScmCheckpointPhase(request) {
                if (activeControlUnavailable() || !directFacets.scmCommandRunner) return repositoryCheckpointPhaseUnavailable();
                // A runner-hosted Session sends the whole phase to the daemon; a daemon-hosted one runs it here.
                return await runRepositoryCheckpointPhase(request, { host: directFacets.scmCheckpointPhaseRunner,
                    scmCommandRunner: directFacets.scmCommandRunner });
            },
            ...(directFacets.managedProviderRunServices ? { managedProviderRunServices: directFacets.managedProviderRunServices } : {}),
            readAppliedTeamCredentialModel: () => activeControlUnavailable()
                ? undefined
                : directFacets.readAppliedTeamCredentialModel?.(),
            openedWithoutConnectedServices: () => !activeControlUnavailable()
                && (directFacets.openedWithoutConnectedServices?.() ?? false),
            ...(directFacets.prepareRunTeamCredentialProviderBinding
                ? { prepareRunTeamCredentialProviderBinding: directFacets.prepareRunTeamCredentialProviderBinding }
                : {}),
            ...(rollbackControl
                ? {
                    async rollbackConversation(request: SessionRollbackRpcParams): Promise<SessionRollbackRpcResult> {
                        const snapshot = invariant.read();
                        if (disposeStarted || snapshot.runtimeEnded || snapshot.activeTurnId !== null) {
                            return {
                                ok: false,
                                errorCode: 'native_conversation_rollback_not_idle',
                                errorMessage: 'Native Agent conversation rollback requires a live idle session.',
                            };
                        }
                        const providerSessionId = snapshot.providerSessionId;
                        if (!providerSessionId) {
                            return {
                                ok: false,
                                errorCode: 'native_conversation_rollback_provider_session_unavailable',
                                errorMessage: 'Native Agent conversation rollback requires a provider session identity.',
                            };
                        }
                        const targetUserMessageSeq = request.target.type === 'before_user_message'
                            ? request.target.userMessageSeq
                            : null;
                        const targetIndex = targetUserMessageSeq === null
                            ? rollbackTurns.length - 1
                            : rollbackTurns.findIndex(
                                (turn) => turn.userMessageSeq === targetUserMessageSeq,
                            );
                        if (targetIndex < 0) {
                            return {
                                ok: false,
                                errorCode: 'native_conversation_rollback_target_unavailable',
                                errorMessage: 'Native Agent conversation rollback target is unavailable.',
                            };
                        }
                        const targetTurn = rollbackTurns[targetIndex];
                        const affectedTurns = rollbackTurns.slice(targetIndex).map((turn) => Object.freeze({
                            turnId: turn.turnId,
                            ...(turn.providerCheckpoint !== undefined
                                ? { providerCheckpoint: turn.providerCheckpoint }
                                : {}),
                        }));
                        if (!targetTurn || targetTurn.rollbackEligible === false || affectedTurns.length === 0) {
                            return {
                                ok: false,
                                errorCode: 'native_conversation_rollback_target_unavailable',
                                errorMessage: 'Native Agent conversation rollback target is unavailable.',
                            };
                        }
                        const affectedTurnTuple: [
                            (typeof affectedTurns)[number],
                            ...(typeof affectedTurns)[number][],
                        ] = [
                            affectedTurns[0]!,
                            ...affectedTurns.slice(1),
                        ];
                        const rollbackRange = (() => {
                            const startSeqInclusive = targetTurn.userMessageSeq;
                            const endSeqInclusive = interactionLifecycle?.getLastObservedMessageSeq?.();
                            if (
                                startSeqInclusive === null
                                || !Number.isSafeInteger(startSeqInclusive)
                                || startSeqInclusive < 0
                                || typeof endSeqInclusive !== 'number'
                                || !Number.isSafeInteger(endSeqInclusive)
                                || endSeqInclusive < startSeqInclusive
                            ) {
                                return null;
                            }
                            return Object.freeze({
                                startSeqInclusive,
                                endSeqInclusive,
                            });
                        })();
                        const nativeRequest = Object.freeze({
                            operationId: randomUUID(),
                            target: Object.freeze({ kind: 'beforeTurn' as const, turnId: targetTurn.turnId }),
                            ...(request.mode ? { mode: request.mode } : {}),
                            affectedTurns: affectedTurnTuple,
                            providerSessionId,
                            runtimeIncarnationId,
                        });
                        const context = createControlContext('active');
                        const options = Object.freeze({ signal: context.signal });
                        const result = await rollbackControl.rollback(
                            nativeRequest,
                            options,
                        );
                        let effects = result.status === 'applied' ? result.effects : undefined;
                        if (result.status === 'outcomeUnknown') {
                            const reconciled = await rollbackControl.reconcile(
                                nativeRequest,
                                options,
                            );
                            if (reconciled.status === 'applied') {
                                effects = reconciled.effects;
                            } else {
                                if (reconciled.status === 'notApplied') {
                                    return {
                                        ok: false,
                                        errorCode: 'native_conversation_rollback_not_applied',
                                        errorMessage: 'Native Agent conversation rollback was not applied.',
                                    };
                                }
                                if (!('diagnostic' in reconciled)) {
                                    return {
                                        ok: false,
                                        errorCode: 'native_conversation_rollback_reconciliation_invalid',
                                        errorMessage: 'Native Agent conversation rollback reconciliation was inconclusive.',
                                    };
                                }
                                const code = reconciled.diagnostic.code;
                                return {
                                    ok: false,
                                    errorCode: code,
                                    errorMessage: reconciled.diagnostic.message ?? code,
                                };
                            }
                        } else if (result.status !== 'applied') {
                            return {
                                ok: false,
                                errorCode: result.diagnostic.code,
                                errorMessage: result.diagnostic.message ?? result.diagnostic.code,
                            };
                        }
                        const receipt = {
                            ok: true as const,
                            target: request.target,
                            threadId: providerSessionId,
                            ...(effects ? { effects } : {}),
                        };
                        const restoredConversation = effects?.restoredScopes.includes('conversation') ?? request.mode !== 'workspace_only';
                        if (!restoredConversation) return receipt;
                        // The range and the turn marks share one time, so a reopen can rebuild a range
                        // that was not recorded from the marks the turn store kept.
                        const observedAtMs = Date.now();
                        let publicationFailed = !rollbackRange
                            || !interactionLifecycle?.publishRollbackRanges
                            || !interactionLifecycle?.onRollbackApplied;
                        if (rollbackRange && interactionLifecycle?.publishRollbackRanges) {
                            try {
                                const retention = await interactionLifecycle.publishRollbackRanges([{
                                    target: request.target,
                                    ...rollbackRange,
                                    rolledBackAt: observedAtMs,
                                }]);
                                if (retention === 'not_kept') publicationFailed = true;
                            } catch (error) {
                                publicationFailed = true;
                                logger.debug('[NativeAgentSession] failed to publish conversation rollback range metadata', error);
                            }
                        }
                        const removedTurns = rollbackTurns.splice(targetIndex);
                        const restoredToTurnId = removedTurns[0]!.turnId;
                        for (const removedTurn of removedTurns) {
                            const boundary = removedTurn.rollbackBoundaryEvent;
                            try {
                                await interactionLifecycle?.onRollbackApplied?.({
                                    turnId: removedTurn.turnId,
                                    restoredToTurnId,
                                    observedAtMs,
                                    ...(boundary?.agentTurnId
                                        ? { agentTurnId: boundary.agentTurnId }
                                        : {}),
                                    ...(typeof boundary?.agentRollbackOrdinal === 'number'
                                        ? { agentRollbackOrdinal: boundary.agentRollbackOrdinal }
                                        : {}),
                                });
                            } catch {
                                publicationFailed = true;
                                logger.debug('[NativeAgentSession] failed to publish applied rollback lifecycle');
                            }
                        }
                        for (const removedTurn of removedTurns) {
                            if (removedTurn.localId) {
                                pendingRollbackJoinByLocalId.delete(removedTurn.localId);
                            }
                        }
                        return publicationFailed ? {
                            ...receipt,
                            rangePublicationFailure: { code: 'session_rollback_range_not_recorded' as const },
                        } : receipt;
                    },
                }
                : {}),
            ...(directFacets?.readExecutionRunRolePolicy ? {
                readExecutionRunRolePolicy: (request: Parameters<NonNullable<SessionRuntimeControls['readExecutionRunRolePolicy']>>[0]) =>
                    activeControlUnavailable() ? { status: 'undecidable' as const } : directFacets.readExecutionRunRolePolicy!(request),
            } : {}),
            ...(liveGoals
                ? {
                    async refreshGoal() {
                        if (activeControlUnavailable()) {
                            return directControlFailureResult({
                                status: 'unavailable',
                                diagnostic: { code: 'native_goal_control_unavailable' },
                                goalControlFailure: { phase: 'native_effect' },
                            });
                        }
                        const context = createControlContext('active');
                        const goalContext = Object.freeze({
                            ...context,
                            goalSource: directFacets.context.workState.publisher(
                                directFacets.capabilities.goals!.source,
                            ),
                        });
                        const result = await liveGoals.get(goalContext, { signal: context.signal });
                        return result.status === 'applied' || result.status === 'unchanged' || result.status === 'pending'
                            ? result
                            : directControlFailureResult(result);
                    },
                    async setGoal(
                        objective: string | undefined,
                        options?: Readonly<{ status?: string; tokenBudget?: number | null }>,
                    ) {
                        if (activeControlUnavailable()) {
                            return directControlFailureResult({
                                status: 'unavailable',
                                diagnostic: { code: 'native_goal_control_unavailable' },
                                goalControlFailure: { phase: 'native_effect' },
                            });
                        }
                        const status = options?.status;
                        if (status !== undefined && status !== 'active' && status !== 'paused' && status !== 'complete') {
                            return directControlFailureResult({
                                status: 'rejected',
                                diagnostic: { code: 'native_goal_status_unsupported' },
                            });
                        }
                        const hasTokenBudget = options !== undefined
                            && Object.prototype.hasOwnProperty.call(options, 'tokenBudget');
                        let mutation: AgentSessionGoalMutation;
                        if (objective !== undefined) {
                            mutation = Object.freeze({
                                objective,
                                ...(status === undefined ? {} : { status }),
                                ...(hasTokenBudget ? { tokenBudget: options?.tokenBudget ?? null } : {}),
                            });
                        } else if (status !== undefined) {
                            mutation = Object.freeze({
                                status,
                                ...(hasTokenBudget ? { tokenBudget: options?.tokenBudget ?? null } : {}),
                            });
                        } else if (hasTokenBudget) {
                            mutation = Object.freeze({ tokenBudget: options?.tokenBudget ?? null });
                        } else {
                            return directControlFailureResult({
                                status: 'rejected',
                                diagnostic: { code: 'native_goal_mutation_required' },
                            });
                        }
                        const result = await runGoalMutation(async context => liveGoals.set(mutation, context, { signal: context.signal }));
                        return result.status === 'applied'
                            || result.status === 'unchanged'
                            || result.status === 'pending'
                            || result.status === 'scheduledForResume'
                            ? result
                            : directControlFailureResult(result);
                    },
                    async clearGoal() {
                        if (activeControlUnavailable()) {
                            return directControlFailureResult({
                                status: 'unavailable',
                                diagnostic: { code: 'native_goal_control_unavailable' },
                                goalControlFailure: { phase: 'native_effect' },
                            });
                        }
                        const result = await runGoalMutation(async context => liveGoals.clear(context, { signal: context.signal }));
                        return result.status === 'applied'
                            || result.status === 'unchanged'
                            || result.status === 'pending'
                            || result.status === 'scheduledForResume'
                            ? result
                            : directControlFailureResult(result);
                    },
                }
                : {}),
            ...(directFacets.capabilities.catalog?.active && directFacets.catalog
                ? {
                    ...(directFacets.capabilities.catalog.active.includes('vendorPlugins')
                        ? {
                            async listVendorPlugins() {
                                if (activeControlUnavailable()) {
                                    return {
                                        unsupported: true,
                                        vendorPlugins: [],
                                        diagnostic: 'native_vendor_plugin_catalog_unavailable',
                                    };
                                }
                                const context = createControlContext('active');
                                const result = await directFacets.catalog!.list(
                                    { kind: 'vendorPlugins' },
                                    context,
                                    { signal: context.signal },
                                );
                                return projectNativeVendorPluginCatalog(context.agent.id, result);
                            },
                        }
                        : {}),
                    ...(directFacets.capabilities.catalog.active.includes('skills')
                        ? {
                            async listSkills() {
                                if (activeControlUnavailable()) {
                                    return {
                                        unsupported: true,
                                        skills: [],
                                        diagnostic: 'native_skill_catalog_unavailable',
                                    };
                                }
                                const context = createControlContext('active');
                                const result = await directFacets.catalog!.list(
                                    { kind: 'skills' },
                                    context,
                                    { signal: context.signal },
                                );
                                return projectNativeSkillCatalog(context.agent.id, result);
                            },
                        }
                        : {}),
                }
                : {}),
            ...(directFacets.capabilities.usageLimitRecovery?.active && liveUsageLimitRecovery
                ? {
                    ...(directFacets.capabilities.usageLimitRecovery.active.includes('checkNow')
                        ? {
                            async checkUsageLimitRecoveryNow(request: Readonly<{
                                sessionId: string;
                                agentId?: string;
                                resumePromptMode?: 'standard' | 'off' | 'custom';
                            }>) {
                                if (activeControlUnavailable()) {
                                    return {
                                        status: 'unavailable' as const,
                                        diagnostic: {
                                            code: 'native_usage_limit_recovery_unavailable',
                                            severity: 'error' as const,
                                        },
                                        retryable: true,
                                    };
                                }
                                const context = createControlContext('active');
                                return await liveUsageLimitRecovery.execute({
                                    kind: 'checkNow',
                                    ...(request.resumePromptMode
                                        ? { resumePromptMode: request.resumePromptMode }
                                        : {}),
                                }, context, { signal: context.signal });
                            },
                        }
                        : {}),
                    ...(directFacets.capabilities.usageLimitRecovery.active.includes('consumeResetCredit')
                        ? {
                            async consumeUsageLimitResetCredit(request: Readonly<{
                                sessionId: string;
                                agentId?: string;
                                issueFingerprint?: string;
                                resumePromptMode?: 'standard' | 'off' | 'custom';
                            }>) {
                                if (activeControlUnavailable()) {
                                    return {
                                        status: 'unavailable' as const,
                                        diagnostic: {
                                            code: 'native_usage_limit_recovery_unavailable',
                                            severity: 'error' as const,
                                        },
                                        retryable: true,
                                    };
                                }
                                const context = createControlContext('active');
                                if (!request.issueFingerprint) {
                                    return directControlFailureResult({
                                        status: 'rejected',
                                        diagnostic: { code: 'usage_limit_issue_fingerprint_required' },
                                    });
                                }
                                return await liveUsageLimitRecovery.execute({
                                    kind: 'consumeResetCredit',
                                    issueFingerprint: request.issueFingerprint,
                                }, context, { signal: context.signal });
                            },
                        }
                        : {}),
                }
                : {}),
        })
        : Object.freeze({});
    const compaction = directFacets.compaction;
    const compact: AgentSessionRuntime['compact'] = compaction.compact
        ? async (request, options) => {
            if (disposeStarted || invariant.read().runtimeEnded) {
                throw new Error('Native Agent runtime is ended, disposing, or disposed');
            }
            ensureSubscription();
            return await compaction.compact!(request, options);
        }
        : undefined;
    const manageHooks = session.managedSessionHooks && createManagedSessionHookControl({
        sessionId: expectedSessionId,
        operations: session.managedSessionHooks,
    });
    const manageSessionHooks: PluginRuntimeHookOperations['manageSessionHooks'] = manageHooks
        ? async (request, options) => {
            if (activeControlUnavailable()) return { ok: false, diagnostic: { code: 'session_unavailable', retryable: false } };
            const signal = options?.signal
                ? AbortSignal.any([options.signal, directFacets.context.signal])
                : directFacets.context.signal;
            return await manageHooks(request, { signal });
        }
        : undefined;
    const controlNativeSubagent: PluginRuntimeHookOperations['controlNativeSubagent'] = session.controlNativeSubagent
        ? async (request, options) => {
            if (activeControlUnavailable()) return { status: 'unavailable' };
            return await session.controlNativeSubagent!(request, options);
        }
        : undefined;
    const observeCloudTranscript: PluginRuntimeHookOperations['observeCloudTranscript'] =
        !directFacets?.cloudTranscriptProjection ? undefined
            : session.readCloudTranscript ? createCloudTranscriptObservation({
                ...directFacets.cloudTranscriptProjection,
                lifetime: directFacets.context.signal,
                readCloudTranscript: session.readCloudTranscript.bind(session),
                observeTerminalTurn: (event) => {
                    if (!activeControlUnavailable() && invariant.read().activeTurnId === event.turnId) {
                        observeNativeEvent(event);
                    }
                },
            }) : async () => ({ status: 'unsupported', code: 'unsupported_operation' });
    const operations: PluginRuntimeHookOperations = Object.freeze({
        ...directHostControls,
        ...(observeCloudTranscript ? { observeCloudTranscript } : {}),
        ...(manageSessionHooks ? { manageSessionHooks } : {}),
        ...(controlNativeSubagent ? { controlNativeSubagent } : {}),
        ...(session.runtimeAuth ? { runtimeAuth: session.runtimeAuth } : {}),
        admitAgentSessionRealtimeInput(input) {
            const caller = AgentStartSessionCallerV1Schema.safeParse(input.agentStartCaller);
            if (activeControlUnavailable() || input.signal.aborted || nativeRealtimeInput
                || !('realtimeConversation' in session) || session.realtimeConversation !== input.conversation
                || !caller.success || caller.data.sessionId !== expectedSessionId || caller.data.turnDepth !== 0) return null;
            const controller = new AbortController();
            const signal = AbortSignal.any([input.signal, controller.signal, directFacets.context.signal]);
            const admission = Object.freeze({ ...input.admission });
            const dispose = () => {
                if (nativeRealtimeInput?.admission === admission) {
                    nativeRealtimeInput = null;
                    if (activeTurnAuthority?.admitted.nativeRealtimeAdmission === admission) activeTurnAuthority = null;
                }
                input.signal.removeEventListener('abort', dispose);
                controller.abort();
            };
            nativeRealtimeInput = Object.freeze({ admission, agentStartCaller: Object.freeze({ ...caller.data }), signal, dispose });
            input.signal.addEventListener('abort', dispose, { once: true });
            if (input.signal.aborted) dispose();
            return Object.freeze({ signal, dispose });
        },
        readAgentSessionRealtimeConversation: () => {
            if (activeControlUnavailable() || !('realtimeConversation' in session) || session.realtimeConversation == null) return null;
            // Called only after Voice admits the matching contribution. Keep
            // SDK validation here, where the actual native Session is owned.
            return assertAgentSessionRealtimeRuntime(session).realtimeConversation;
        },
        isProviderNativeCommand(prompt: string) {
            const commandName = readLeadingSlashCommandName(prompt);
            return commandName !== null && providerNativeCommandNames.has(commandName);
        },
        ...(publications
            ? {
                models: Object.freeze({
                    read: () => projectModelSnapshot(publications.modelsSource.read()),
                    subscribe: (listener: (snapshot: AgentSessionModelsSnapshot) => void) =>
                        publications.modelsSource.subscribe(snapshot => listener(projectModelSnapshot(snapshot))),
                }),
                modes: publications.modesSource,
                supportsInFlightSteer: () => declaredSteer && (
                    publications.readActiveInputBinding() !== null || readRuntimeSteerSupport()
                ),
                isTurnInFlight: () => {
                    try {
                        return publications.readActiveInputBinding()?.isTurnInFlight() ?? isRuntimeSteerAvailable();
                    } catch {
                        return false;
                    }
                },
                canSteerPrompt: () => {
                    try {
                        return publications.readActiveInputBinding()?.canSteer() ?? isRuntimeSteerAvailable();
                    } catch {
                        return false;
                    }
                },
                canInterruptForPendingInput: () => {
                    try {
                        return publications.readActiveInputBinding()?.canInterruptForPendingInput?.() !== false;
                    } catch {
                        return false;
                    }
                },
                notifyPromptQueuedDuringTurn: () => {
                    try {
                        publications.readActiveInputBinding()?.onPromptQueued();
                    } catch {
                        // Queue ownership cannot be corrupted by a provider notification failure.
                    }
                },
                async applyConfigDeltaInFlight(delta: Readonly<{ permissionMode: string }>) {
                    const binding = publications.readActiveInputBinding();
                    const permissionIntent = parsePermissionIntentAlias(delta.permissionMode);
                    if (!binding || !permissionIntent) {
                        return {
                            status: 'unsupported' as const,
                            reason: binding
                                ? 'native_agent_permission_intent_invalid'
                                : 'native_agent_active_input_unavailable',
                        };
                    }
                    try {
                        return await binding.applyPermissionIntentDuringTurn(permissionIntent);
                    } catch (error) {
                        return {
                            status: 'failed' as const,
                            reason: error instanceof Error ? error.message : 'native_agent_in_flight_configuration_failed',
                        };
                    }
                },
                async clearTerminalComposer(request: Readonly<{
                    sessionId: string;
                    expectedStateAtMs?: number;
                }>) {
                    const binding = publications.readActiveInputBinding();
                    if (request.sessionId !== expectedSessionId || !binding) {
                        return {
                            ok: false as const,
                            status: 'unsupported' as const,
                            sessionId: expectedSessionId,
                            errorCode: 'unsupported_session_runtime_method',
                            error: request.sessionId !== expectedSessionId
                                ? 'native_agent_terminal_composer_session_mismatch'
                                : 'native_agent_active_input_unavailable',
                        };
                    }
                    try {
                        const result = await binding.clearTerminalComposer({
                            ...(request.expectedStateAtMs === undefined
                                ? {}
                                : { expectedStateAtMs: request.expectedStateAtMs }),
                        });
                        return { ...result, sessionId: expectedSessionId };
                    } catch (error) {
                        return {
                            ok: false as const,
                            status: 'failed' as const,
                            sessionId: expectedSessionId,
                            errorCode: 'native_agent_terminal_composer_clear_failed',
                            error: error instanceof Error ? error.message : 'native_agent_terminal_composer_clear_failed',
                        };
                    }
                },
                async interruptPendingInputAndRun(request: Readonly<{
                    sessionId: string;
                    localId: string;
                    expectedStateAtMs?: number;
                }>) {
                    const binding = publications.readActiveInputBinding();
                    if (request.sessionId !== expectedSessionId || !binding) {
                        return {
                            ok: false as const,
                            status: 'unsupported' as const,
                            sessionId: expectedSessionId,
                            localId: request.localId,
                            errorCode: 'unsupported_session_runtime_method',
                            error: 'native_agent_active_input_unavailable',
                        };
                    }
                    try {
                        const result = await binding.interruptPendingInputAndRun({
                            localId: request.localId,
                            ...(request.expectedStateAtMs === undefined
                                ? {}
                                : { expectedStateAtMs: request.expectedStateAtMs }),
                        });
                        return { ...(result as Record<string, unknown>), sessionId: expectedSessionId, localId: request.localId };
                    } catch (error) {
                        return {
                            ok: false as const,
                            status: 'interrupt_failed' as const,
                            sessionId: expectedSessionId,
                            localId: request.localId,
                            error: error instanceof Error ? error.message : 'native_agent_pending_input_interrupt_failed',
                        };
                    }
                },
            }
            : {}),
        beginTurnLifecycle() {
            if (disposeStarted) return;
            ensureTurnCompletion();
        },
        setOnRollbackBoundary(handler) {
            onRollbackBoundary = handler ?? undefined;
        },
        readActiveTurnPermissionWitness() {
            const witness = readActiveTurnAdmissionWitness();
            return witness
                ? Object.freeze({
                    turnId: witness.turnId,
                    ...(witness.causalPermissionAuthority
                        ? { causalPermissionAuthority: witness.causalPermissionAuthority }
                        : {}),
                })
                : null;
        },
        readActiveTurnInputId() {
            return readActiveTurnAdmissionWitness()?.inputId ?? null;
        },
        readTurnStartingInputId(turnId: string) {
            return rollbackTurns.find((turn) => turn.turnId === turnId)?.localId ?? null;
        },
        readActiveTurnAdmissionWitness,
        readCurrentTurnAuthorityInput,
        subscribeRuntimeEvents(handler) {
            if (disposeStarted) return () => undefined;
            const refreshCurrentSnapshot = listeners.size === 0 && subscription !== null;
            const providerIdentity = refreshCurrentSnapshot ? lastProviderSessionEvent : null;
            listeners.add(handler);
            if (refreshCurrentSnapshot) {
                subscription?.dispose();
                subscription = null;
            }
            ensureSubscription();
            // An earlier control may have demanded the initial identity with
            // no transcript listener. Replay that accepted snapshot, without
            // re-admitting it as a new native event or losing it on re-watch.
            if (providerIdentity && providerIdentity === lastProviderSessionEvent) {
                publishCanonicalEvent?.(providerIdentity);
            }
            return () => listeners.delete(handler);
        },
        async sendTurnPrompt(prompt: string, meta?: RuntimeTurnPromptMeta): Promise<void> {
            const preparationStartedAt = performance.now();
            const fallbackTurnId = meta?.turnId
                || `native-turn-${runtimeIncarnationId}-${++nativeTurnOrdinal}`;
            const correlation = resolveNativeInputCorrelation(meta, 'newTurn', fallbackTurnId, expectedSessionId);
            if (!correlation) {
                throw new Error('Native Agent runtime delivery requires exactly one Queue localId');
            }
            if (disposeStarted) {
                throw new Error('Native Agent runtime is ended, disposing, or disposed');
            }
            if (invariant.read().runtimeEnded) {
                const error = createNativeAgentRuntimeEndedError(runtimeEndedIssue);
                ensureTurnCompletion();
                settleTurnCompletion(undefined, error);
                throw error;
            }
            const structuredInput = parseNativeStructuredInput(meta);
            const admissionWitness = createNativeAgentTurnAdmissionWitness(correlation);
            ensureTurnCompletion();
            ensureSubscription();
            prepareInputCorrelation(correlation.inputId);
            const admissionAbortController = new AbortController();
            const pendingCorrelation = Object.freeze({
                ...correlation,
                admissionAbortController,
            });
            inputCorrelations.set(
                correlation.inputId,
                pendingCorrelation,
            );
            return await inputDispatch.inLock(async () => {
                const phaseIdentity = { sessionId: expectedSessionId, localId: correlation.inputId };
                logger.infoFile('[NativeAgentSession] Turn phase', { ...phaseIdentity, phase: 'input_dispatch_lock_acquired' });
                try {
                    const binding = publications?.readActiveInputBinding();
                    // A turn-neutral control may acknowledge before its native
                    // query releases transport. Keep Queue custody in the host.
                    if (!disposeStarted && !invariant.read().runtimeEnded
                        && inputCorrelations.get(correlation.inputId) === pendingCorrelation
                        && binding?.waitForInputReady) {
                        const signal = admissionAbortController.signal;
                        signal.throwIfAborted();
                        const readiness = binding.waitForInputReady();
                        await new Promise<void>((resolve, reject) => {
                            const onAbort = () => {
                                signal.removeEventListener('abort', onAbort);
                                reject(signal.reason);
                            };
                            signal.addEventListener('abort', onAbort, { once: true });
                            readiness.then(() => {
                                signal.removeEventListener('abort', onAbort);
                                resolve();
                            }, error => {
                                signal.removeEventListener('abort', onAbort);
                                reject(error);
                            });
                            if (signal.aborted) onAbort();
                        });
                    }
                    // Queue retirement and Stop must still find an input while a native
                    // Goal holds dispatch. Recheck custody before authorization/effects.
                    if (disposeStarted || invariant.read().runtimeEnded
                        || inputCorrelations.get(correlation.inputId) !== pendingCorrelation) {
                        throw admissionAbortController.signal.reason
                            ?? new Error('Native Agent runtime delivery was retired before dispatch');
                    }
                    logger.infoFile('[NativeAgentSession] Turn phase', { ...phaseIdentity, phase: 'input_readiness_resolved' });
                    ensureTurnCompletion();
                    if (authorizeNewTurn) {
                        const signal = admissionAbortController.signal;
                        logger.infoFile('[NativeAgentSession] Turn phase', { ...phaseIdentity, phase: 'turn_authorization_requested' });
                        try {
                            const result = await authorizeNewTurn(
                                admissionWitness,
                                Object.freeze({ signal }),
                            );
                            signal.throwIfAborted();
                            logger.infoFile('[NativeAgentSession] Turn phase', { ...phaseIdentity,
                                phase: 'turn_authorization_settled', outcomeCode: result.status });
                        } catch (error) {
                            const cause = readSessionRuntimeFailureCause(error, 'turn_start');
                            logger.infoFile('[NativeAgentSession] Turn phase', { ...phaseIdentity,
                                phase: 'turn_authorization_settled', outcomeCode: cause?.code ?? cause?.actionCause?.errorCode
                                    ?? readActionErrorCodeV1(error) ?? (signal.aborted ? 'aborted' : 'action_failed') });
                            throw error;
                        }
                    }
                    // A provider continuation can start while host authorization awaits.
                    // Keep its admitted witness intact and leave this input retryable.
                    if (invariant.read().activeTurnId !== null) {
                        emitDeliveryOutcome({
                            type: 'input-rejected',
                            localInputId: correlation.inputId,
                            userMessageSeq: correlation.userMessageSeq,
                            ...(correlation.userMessageSeqs
                                ? { userMessageSeqs: correlation.userMessageSeqs }
                                : {}),
                            diagnostic: { code: 'agent_runtime_turn_already_active', severity: 'warning' },
                            retryable: true,
                        });
                        throw new Error('Native Agent runtime already has an active turn');
                    }
                } catch (error) {
                    const resetBeforeEffect = isStaleTeamEndpointAdmissionRefusal(error);
                    if (classifyNativeAgentSessionEffectBoundaryError(error) === 'authority_unavailable_before_effect'
                        && !(meta?.hostReopensStaleTeamEndpoint && resetBeforeEffect)) {
                        emitDeliveryOutcome({
                            type: 'input-rejected-before-provider',
                            localInputId: correlation.inputId,
                            userMessageSeq: correlation.userMessageSeq,
                            ...(correlation.userMessageSeqs
                                ? { userMessageSeqs: correlation.userMessageSeqs }
                                : {}),
                            reason: resetBeforeEffect ? 'team_credential_binding_not_current' : 'provider_unavailable_before_acceptance',
                            diagnostic: {
                                code: resetBeforeEffect ? 'team_credential_binding_not_current' : 'daemon_turn_admission_unavailable',
                                severity: 'error',
                            },
                            retryable: !resetBeforeEffect,
                            retireLocalCustodyAfterDurableBlock: true,
                        });
                    }
                    if (inputCorrelations.get(correlation.inputId) === pendingCorrelation) {
                        inputCorrelations.delete(correlation.inputId);
                    }
                    settleUnstartedTurn();
                    throw error;
                }
                if (
                    inputCorrelations.get(correlation.inputId)
                        !== pendingCorrelation
                ) {
                    throw admissionAbortController.signal.reason
                        ?? new Error(
                            'Native Agent runtime delivery was cancelled before admission',
                        );
                }
                let requestAttribution = usagePublisher?.captureRequestAttribution?.(correlation.turnId);
                // The service, not the Agent or Session metadata, classifies the
                // actual admitted credential. Multiple possible upstream Accounts
                // cannot establish which one served this turn.
                const selections = directFacets?.connectedAccounts ?? [];
                const selection = selections[0];
                if (!requestAttribution && !directFacets?.readAppliedTeamCredentialModel?.()
                    && selection?.usageAccountScope !== undefined
                    && selections.every(candidate => candidate.account.service.pluginId === selection.account.service.pluginId
                        && candidate.account.service.localId === selection.account.service.localId
                        && candidate.account.accountId === selection.account.accountId
                        && candidate.usageAccountScope === selection.usageAccountScope)) {
                    requestAttribution = { v: 1, turnId: correlation.turnId, source: {
                        kind: 'native', connectedAccount: { service: { ...selection.account.service }, accountId: selection.account.accountId },
                        ...(selection.usageAccountScope === 'unknown' ? {} : { accountScope: selection.usageAccountScope }),
                    } };
                } else if (!requestAttribution && !directFacets?.readAppliedTeamCredentialModel?.()
                    && selections.some(candidate => candidate.usageAccountScope === 'workspace')) {
                    // Unknown selection among workspace candidates must remain
                    // excluded; it cannot become unknown/countable public usage.
                    requestAttribution = { v: 1, turnId: correlation.turnId,
                        source: { kind: 'native', connectedAccount: null, accountScope: 'workspace' } };
                }
                inputCorrelations.set(correlation.inputId, { ...correlation, requestAttribution });
                activeTurnAuthority = { admitted: admissionWitness };
                const sendStartedAt = performance.now();
                firstAssistantTextTiming = { turnId: correlation.turnId, localId: correlation.inputId,
                    startedAt: sendStartedAt };
                logger.infoFile('[NativeAgentSession] Turn phase', {
                    phase: 'send_entered', sessionId: expectedSessionId,
                    turnId: correlation.turnId, localId: correlation.inputId,
                    durationMs: Math.round(sendStartedAt - preparationStartedAt),
                });
                let result: Awaited<ReturnType<AgentSessionRuntime['send']>>;
                try {
                    const request = createNativeAgentInputRequest(
                        correlation,
                        {
                            text: prompt,
                            ...(structuredInput === undefined ? {} : { structuredInput }),
                            ...(meta?.outputSchema === undefined ? {} : { outputSchema: meta.outputSchema }),
                        },
                        { kind: 'newTurn', turnId: correlation.turnId },
                        correlation.causalPermissionAuthority
                            ? copyCausalPermissionAuthorityForNativeRuntime(correlation.causalPermissionAuthority)
                            : undefined,
                    );
                    result = await session.send(meta?.[nativePendingVerifiedPresentOwner] === true
                        ? { ...request, verifiedPresentOwner: true }
                        : request);
                    logger.infoFile('[NativeAgentSession] Turn phase', {
                        phase: 'send_returned', sessionId: expectedSessionId,
                        turnId: correlation.turnId, localId: correlation.inputId, status: result.status,
                        ...(result.status !== 'admitted' ? {
                            diagnosticCode: result.diagnostic.code,
                            ...('retryable' in result ? { retryable: result.retryable } : {}),
                        } : {}),
                        durationMs: Math.round(performance.now() - sendStartedAt),
                    });
                } catch (error) {
                    if (!acceptedInputIds.has(correlation.inputId) && !uncertainInputIds.has(correlation.inputId)) {
                        uncertainInputIds.add(correlation.inputId);
                        if (
                            activeTurnAuthority?.admitted.inputId
                            === correlation.inputId
                        ) {
                            activeTurnAuthority = null;
                        }
                        emitDeliveryOutcome({
                            type: 'input-custody-unknown',
                            localInputId: correlation.inputId,
                            userMessageSeq: correlation.userMessageSeq,
                            ...(correlation.userMessageSeqs ? { userMessageSeqs: correlation.userMessageSeqs } : {}),
                            issue: {
                                code: 'native_send_outcome_unknown',
                                severity: 'error',
                            },
                        });
                    }
                    throw error;
                }
                if (result.status !== 'admitted') {
                    if (
                        !acceptedInputIds.has(correlation.inputId)
                        && !rejectedInputIds.has(correlation.inputId)
                        && !uncertainInputIds.has(correlation.inputId)
                    ) {
                        rejectedInputIds.add(correlation.inputId);
                        uncertainInputIds.delete(correlation.inputId);
                        emitDeliveryOutcome({
                            type: 'input-rejected',
                            localInputId: correlation.inputId,
                            userMessageSeq: correlation.userMessageSeq,
                            ...(correlation.userMessageSeqs ? { userMessageSeqs: correlation.userMessageSeqs } : {}),
                            diagnostic: result.diagnostic,
                            retryable: result.retryable,
                        });
                        settleUnstartedTurn();
                    }
                }
                if (result.status !== 'admitted') {
                    if (
                        activeTurnAuthority?.admitted.inputId
                        === correlation.inputId
                    ) {
                        activeTurnAuthority = null;
                    }
                    throw new Error(
                        `Native Agent runtime rejected prompt with status '${result.status}': ${
                            diagnosticMessage(result.diagnostic)
                        }`,
                    );
                }
            });
        },
        async steerInFlightTurn(message: string, meta?: RuntimeTurnPromptMeta): Promise<void> {
            const activeTurnId = invariant.read().activeTurnId ?? readPendingNewTurnId();
            if (!activeTurnId) {
                throw new Error('Native Agent runtime steer requires an active turn id');
            }
            const correlation = resolveNativeInputCorrelation(
                meta ? { ...meta, turnId: activeTurnId } : { turnId: activeTurnId },
                'steer',
                activeTurnId,
                expectedSessionId,
            );
            if (!correlation) {
                throw new Error('Native Agent runtime delivery requires exactly one Queue localId');
            }
            if (disposeStarted || invariant.read().runtimeEnded) {
                throw new Error('Native Agent runtime is ended, disposing, or disposed');
            }
            const structuredInput = parseNativeStructuredInput(meta);
            ensureTurnCompletion();
            ensureSubscription();
            prepareInputCorrelation(correlation.inputId);
            const admittedAuthority = readActiveTurnAuthority();
            const resolved = resolveNativeSteerAuthority(admittedAuthority?.admitted ?? null, correlation,
                admittedAuthority?.admittedAuthorityInputId);
            if (resolved === null) {
                emitDeliveryOutcome({
                    type: 'input-rejected',
                    localInputId: correlation.inputId,
                    userMessageSeq: correlation.userMessageSeq,
                    ...(correlation.userMessageSeqs ? { userMessageSeqs: correlation.userMessageSeqs } : {}),
                    diagnostic: { code: 'native_steer_requires_turn_admission', severity: 'warning' },
                    retryable: false,
                });
                throw new Error('Native Agent steer requires fresh turn admission');
            }
            const authority = resolved.permissionAuthority;
            inputCorrelations.set(correlation.inputId, Object.freeze({
                ...correlation, authorityInputId: resolved.inputId,
                ...(authority ? { causalPermissionAuthority: authority } : {}),
            }));
            let result: Awaited<ReturnType<AgentSessionRuntime['send']>>;
            try {
                result = await session.send(createNativeAgentInputRequest(
                    correlation,
                    {
                        text: message,
                        ...(structuredInput === undefined ? {} : { structuredInput }),
                        ...(meta?.outputSchema === undefined ? {} : { outputSchema: meta.outputSchema }),
                    },
                    { kind: 'steer', turnId: activeTurnId },
                    authority ? copyCausalPermissionAuthorityForNativeRuntime(authority) : undefined,
                ));
            } catch (error) {
                if (!acceptedInputIds.has(correlation.inputId) && !uncertainInputIds.has(correlation.inputId)) {
                    uncertainInputIds.add(correlation.inputId);
                    emitDeliveryOutcome({
                        type: 'input-custody-unknown',
                        localInputId: correlation.inputId,
                        userMessageSeq: correlation.userMessageSeq,
                        ...(correlation.userMessageSeqs ? { userMessageSeqs: correlation.userMessageSeqs } : {}),
                        issue: {
                            code: 'native_send_outcome_unknown',
                            severity: 'error',
                        },
                    });
                }
                throw error;
            }
            if (result.status !== 'admitted') {
                if (
                    !acceptedInputIds.has(correlation.inputId)
                    && !rejectedInputIds.has(correlation.inputId)
                    && !uncertainInputIds.has(correlation.inputId)
                ) {
                    rejectedInputIds.add(correlation.inputId);
                    emitDeliveryOutcome({
                        type: 'input-rejected',
                        localInputId: correlation.inputId,
                        userMessageSeq: correlation.userMessageSeq,
                        ...(correlation.userMessageSeqs ? { userMessageSeqs: correlation.userMessageSeqs } : {}),
                        diagnostic: result.diagnostic,
                        retryable: result.retryable,
                    });
                }
                throw new Error(
                    `Native Agent runtime rejected steer with status '${result.status}': ${
                        diagnosticMessage(result.diagnostic)
                    }`,
                );
            }
        },
        async waitForTurnCompletion(opts?: RuntimeTurnCompletionOptions): Promise<void> {
            const completion = turnCompletion ?? ensureTurnCompletion();
            if (completion.settled) {
                if (completion.error) throw completion.error;
                return;
            }
            const requestedTimeoutMs = opts?.timeoutMs;
            const timeoutMs = requestedTimeoutMs === null
                ? null
                : (
                    typeof requestedTimeoutMs === 'number' && Number.isFinite(requestedTimeoutMs)
                        ? Math.max(0, Math.trunc(requestedTimeoutMs))
                        : null
                );
            await new Promise<void>((resolve, reject) => {
                const waiter = {
                    resolve: () => {
                        completion.waiters.delete(waiter);
                        resolve();
                    },
                    reject: (error: Error) => {
                        completion.waiters.delete(waiter);
                        reject(error);
                    },
                    cancelDeadline: null as (() => void) | null,
                };
                completion.waiters.add(waiter);
                if (timeoutMs !== null) {
                    waiter.cancelDeadline = armDeadlineTimer(Date.now() + timeoutMs, () => {
                        completion.waiters.delete(waiter);
                        const turnIds = [...completion.observedTurnIds];
                        reject(
                            new Error(
                                `Native Agent session turn did not complete within ${timeoutMs}ms${
                                    turnIds.length > 0 ? ` (${turnIds.join(', ')})` : ''
                                }`,
                            ),
                        );
                    }, { unref: true });
                }
            });
        },
        ...(typeof session.prepareTerminalPresentation === 'function'
            ? {
                async prepareTerminalPresentation(request: Parameters<NonNullable<AgentSessionRuntime['prepareTerminalPresentation']>>[0]) {
                    return await session.prepareTerminalPresentation!(request);
                },
            }
            : {}),
        ...(typeof session.observeTerminalExecution === 'function' ? {
            async observeTerminalExecution(input: Parameters<NonNullable<AgentSessionRuntime['observeTerminalExecution']>>[0]) {
                await session.observeTerminalExecution!(input);
            },
        } : {}),
        readSessionIdentity() {
            return { sessionId: invariant.read().providerSessionId };
        },
        ...(session.describeExternalTranscriptSource && {
            describeExternalTranscriptSource: (identity: Parameters<NonNullable<AgentSessionRuntime['describeExternalTranscriptSource']>>[0]) =>
                session.describeExternalTranscriptSource!(identity),
        }),
        canStartNewTurn() {
            const state = invariant.read();
            return directFacets.capabilities.delivery.includes('newTurn')
                && !disposeStarted
                && !directFacets.context.signal.aborted
                && !state.runtimeEnded
                && state.activeTurnId === null
                && ![...inputCorrelations.values()].some((correlation) =>
                    correlation.deliveryKind === 'newTurn'
                    && !rejectedInputIds.has(correlation.inputId));
        },
        setOnPromptDeliveryOutcome(handler) {
            deliveryOutcomeHandler = handler;
        },
        async updateSessionRuntimeConfig(update) {
            const reportOutcome = (
                outcome: RuntimeConfigUpdateOutcomeV1,
                diagnosticCode?: string,
                nativeStatus?: string,
            ): RuntimeConfigUpdateOutcomeV1 => {
                if (update.workspaceWrites !== undefined && outcome.status !== 'applied') {
                    // Role preparation has a deliberately closed public refusal. Preserve
                    // the native cause privately without its message or configuration values.
                    logger.infoFile('[NativeAgentSession] Workspace policy preparation refused', {
                        sessionId: expectedSessionId,
                        workspaceWrites: update.workspaceWrites,
                        status: nativeStatus ?? outcome.status,
                        ...(diagnosticCode ? { diagnosticCode } : {}),
                    });
                }
                return outcome;
            };
            if (disposeStarted || invariant.read().runtimeEnded) {
                return reportOutcome({
                    status: 'failed',
                    reason: NATIVE_AGENT_RUNTIME_ENDED_CODE,
                }, NATIVE_AGENT_RUNTIME_ENDED_CODE);
            }
            if (directFacets.configuration.declared === false || !configuration) {
                const { permissionMode, ...otherUpdates } = update;
                const permissionIntent = parsePermissionIntentAlias(permissionMode);
                // The successful native open already received this permission intent.
                if (configuration && permissionIntent !== null && configuration.permissionIntent.value === permissionIntent
                    && Object.keys(otherUpdates).length === 0 && !directFacets.resolveMcpToolPolicy
                    && (!directFacets.getWorkspaceWrites || directFacets.getWorkspaceWrites() === configuration.workspaceWrites)) {
                    return reportOutcome({ status: 'applied', timing: 'current_window' });
                }
                return reportOutcome({
                    status: 'unsupported',
                    timing: 'not_applicable',
                    reason: 'native_agent_configuration_unsupported',
                }, 'native_agent_configuration_unsupported');
            }
            const mcpToolPolicy = typeof update.permissionMode === 'string' ? directFacets.resolveMcpToolPolicy?.(update.permissionMode) : undefined;
            const nextConfiguration = applyNativeAgentConfigurationUpdate(configuration, {
                ...update, ...(mcpToolPolicy ? { mcpToolPolicy } : {}),
            }, directFacets.getWorkspaceWrites, providerBinding);
            if (isNativeAgentSessionModeUnavailable(nextConfiguration.snapshot, publications)) {
                return reportOutcome({ status: 'failed', reason: 'native_agent_session_mode_unavailable' }, 'native_agent_session_mode_unavailable');
            }
            if (nextConfiguration.snapshot.workspaceWrites === 'deny' && !supportsAgentWorkspaceWriteDenial(directFacets.capabilities)) {
                return reportOutcome({ status: 'failed', reason: 'role_policy_unenforceable' }, 'role_policy_unenforceable');
            }
            const result = await directFacets.configuration.updateConfiguration(
                nextConfiguration.request,
            );
            if (result.status === 'applied' || result.status === 'deferred') {
                configuration = nextConfiguration.snapshot;
                providerBinding = update.providerBinding ?? providerBinding;
            }
            return reportOutcome(toHostConfigurationOutcome(result), 'diagnostic' in result ? result.diagnostic.code : undefined, result.status);
        },
        ...(directFacets.cancellation.declared === false && directFacets.cancellation.explicitCancellationUnsupported
            ? { explicitTurnCancellationSupported: false } : {}),
        async cancelTurn(reason = 'user') {
            if (disposeStarted || invariant.read().runtimeEnded) return;
            ensureSubscription();
            const turnId = invariant.read().activeTurnId ?? readPendingNewTurnId();
            if (!turnId) return;
            const pendingAdmission = [...inputCorrelations.values()]
                .find((correlation) =>
                    correlation.deliveryKind === 'newTurn'
                    && correlation.turnId === turnId
                    && correlation.admissionAbortController
                );
            if (pendingAdmission?.admissionAbortController) {
                inputCorrelations.delete(pendingAdmission.inputId);
                pendingAdmission.admissionAbortController.abort(
                    new Error(
                        'Native Agent runtime delivery was cancelled before admission',
                    ),
                );
                settleUnstartedTurn();
                return;
            }
            if (directFacets.cancellation.declared === false) return;
            const result = await directFacets.cancellation.cancel({
                turnId,
                reason,
            });
            if (result.status === 'requested' || result.status === 'notRunning') return;
            if (result.status === 'unsupported' && reason !== 'user') return;
            if (result.diagnostic) {
                throw new PluginError({
                    code: result.diagnostic.code,
                    message: diagnosticMessage(result.diagnostic),
                });
            }
            throw new Error(`Native Agent runtime cancel is ${result.status}`);
        },
        readSessionCompactionCapability: () => compaction.capability,
        ...(compact ? { compact } : {}),
        ...(compaction.capability?.manual === true && compact
            ? {
                async compactContext(command: string) {
                    const normalized = command.trim();
                    const instructions = normalized.replace(/^\/compact(?:\s+|$)/u, '').trim();
                    const result = await compact({
                        compactionId: `host-compact-${randomUUID()}`,
                        trigger: 'manual',
                        ...(instructions ? { instructions } : {}),
                    });
                    if (result.status !== 'admitted') {
                        throw new Error('diagnostic' in result
                            ? diagnosticMessage(result.diagnostic)
                            : 'Native Agent compaction is unavailable');
                    }
                },
            }
            : {}),
        async resetOrDisposeRuntime(reason) {
            disposeStarted = true;
            nativeRealtimeInput?.dispose();
            disposePromise ??= Promise.resolve().then(async () => {
                // Native evidence is fenced as soon as retirement begins. Preserve
                // exact unresolved custody before native cleanup can block or fail.
                for (const correlation of inputCorrelations.values()) {
                    if (acceptedInputIds.has(correlation.inputId)) continue;
                    if (rejectedInputIds.has(correlation.inputId)) continue;
                    if (uncertainInputIds.has(correlation.inputId)) continue;
                    if (correlation.admissionAbortController) {
                        retireUndispatchedInput(correlation,
                            new Error('Native Agent runtime delivery was retired before dispatch'),
                        );
                        continue;
                    }
                    uncertainInputIds.add(correlation.inputId);
                    emitDeliveryOutcome({
                        type: 'input-custody-unknown',
                        localInputId: correlation.inputId,
                        userMessageSeq: correlation.userMessageSeq,
                        ...(correlation.userMessageSeqs ? { userMessageSeqs: correlation.userMessageSeqs } : {}),
                        issue: {
                            code: 'native_runtime_disposed_with_input_in_flight',
                            severity: 'warning',
                        },
                    });
                }
                try {
                    abortSessionScope?.();
                    try {
                        await session.dispose(reason);
                    } catch (error) {
                        throw sanitizeDisposeError
                            ? sanitizeDisposeError(error)
                            : error;
                    }
                } finally {
                    inputCorrelations.clear();
                    acceptedInputIds.clear();
                    rejectedInputIds.clear();
                    uncertainInputIds.clear();
                    pendingRollbackJoinByLocalId.clear();
                    pendingToolExecutions.clear();
                    unsubscribeCommittedUserMessageSeq?.();
                    unsubscribeCommittedUserMessageSeq = null;
                    unsubscribePendingProviderInputRetirement?.();
                    unsubscribePendingProviderInputRetirement = null;
                    invariant.fence();
                    // Retirement abandons unsettled publication without waiting on
                    // plugin cleanup or letting late settlement revive this scope.
                    // Settle current and future waits without manufacturing a
                    // provider terminal event or replacing an observed completion.
                    if (!turnCompletion) ensureTurnCompletion();
                    const disposedError = new Error('Native Agent session was disposed before turn completion');
                    disposedError.name = 'AbortError';
                    settleTurnCompletion(undefined, disposedError);
                    publishCanonicalEvent = null;
                    pendingEventPublication = null;
                    deliveryOutcomeHandler = null;
                    onRollbackBoundary = undefined;
                    subscription?.dispose();
                    subscription = null;
                    listeners.clear();
                }
            });
            const failures: unknown[] = [];
            const disposingNativeSession = disposePromise;
            try {
                await disposingNativeSession;
            } catch (error) {
                // A later explicit reset must retry failed native cleanup before
                // a successor can open, as runtime-scope cleanup already does.
                if (disposePromise === disposingNativeSession) disposePromise = null;
                failures.push(error);
            }
            if (!disposeRuntimeScopePromise) {
                const attempt = Promise.resolve().then(async () => {
                    await disposeRuntimeScope?.();
                });
                let trackedAttempt!: Promise<void>;
                trackedAttempt = attempt.catch((error: unknown) => {
                    if (disposeRuntimeScopePromise === trackedAttempt) {
                        disposeRuntimeScopePromise = null;
                    }
                    throw error;
                });
                disposeRuntimeScopePromise = trackedAttempt;
            }
            try {
                await disposeRuntimeScopePromise;
            } catch (error) {
                failures.push(error);
            }
            if (failures.length === 1) throw failures[0];
            if (failures.length > 1) {
                throw new AggregateError(
                    failures,
                    'Failed to dispose native Agent session',
                );
            }
        },
    });
    if (directFacets.observeProviderSessionIdOnStartup) ensureSubscription();
    return operations;
}

function openNativeAgentSessionUntilAbort(
    open: () => AgentSessionRuntime | Promise<AgentSessionRuntime>,
    signal: AbortSignal,
): Promise<AgentSessionRuntime> {
    if (signal.aborted) {
        return Promise.reject(
            signal.reason instanceof Error
                ? signal.reason
                : new Error('Native Agent session open was aborted'),
        );
    }
    const opening = Promise.resolve().then(open);
    return new Promise<AgentSessionRuntime>((resolve, reject) => {
        let settled = false;
        const removeAbortListener = () => signal.removeEventListener('abort', onAbort);
        const onAbort = () => {
            if (settled) return;
            settled = true;
            removeAbortListener();
            reject(
                signal.reason instanceof Error
                    ? signal.reason
                    : new Error('Native Agent session open was aborted'),
            );
            void opening.then(
                async (lateSession) => await lateSession.dispose('runtime_recovery'),
                () => undefined,
            ).catch(() => undefined);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        opening.then(
            (session) => {
                if (settled) return;
                settled = true;
                removeAbortListener();
                resolve(session);
            },
            (error: unknown) => {
                if (settled) return;
                settled = true;
                removeAbortListener();
                reject(error);
            },
        );
        if (signal.aborted) onAbort();
    });
}

export async function createNativeAgentRuntimeSessionPlan(params: Readonly<{
    scmCommandRunner?: ScmCommandRunner;
    scmCheckpointPhaseRunner?: RepositoryCheckpointPhaseRunner;
    runtime?: AgentRuntime;
    createRuntime?: import('./types').RunnerAgentSessionRuntimeSource['createRuntime'];
    prepareRuntimeSource?: (params: Readonly<{
        sessionId: string;
        signal: AbortSignal;
    }>) => Promise<void>;
    identity?: Readonly<{
        pluginId: string;
        pluginVersion: string;
        agentId: string;
        occurrenceId: string;
        immutableGenerationId?: string | null;
        sourceCustody?: PluginSourceCustodyV1;
        /**
         * Local liveness hint only. Authoritative generation admission remains
         * with the daemon-held registration when the runtime is proxied.
         */
        isCurrent(): boolean;
    }>;
    /** Runtime-owned materialization lookup for SessionHandle action dispatch. */
    resolveCallerMaterialization?(): PluginMachineMaterializationRefV1 | null;
    /** The daemon's already-retained snapshot for the Session's exact Home. */
    resolveServerFeaturesSnapshot?: NativeAgentSessionInteractionParams['resolveServerFeaturesSnapshot'];
    /** Direct in-process callers may provide the real registration lease. */
    lease?: AgentRuntimeRegistrationLease;
    backend: EngineResolutionBackend;
    agent: EngineResolutionAgent;
    /** Instance capabilities admitted from the Account-configured ACP row. */
    sessionCapabilities?: AgentSessionCapabilities;
    /** Optional host policy routing identity. */
    policyAgentId?: string;
    /** Instance-specific Session projection admitted from the Account catalog. */
    sessionProjection?: Readonly<{
        flavor: string;
        agentMessageType: HostSessionRuntimeConfig['agentMessageType'];
        augmentSessionMetadata?: HostSessionRuntimeConfig['augmentSessionMetadata'];
    }>;
    /** Host-owned executable custody for Account-configured ACP. */
    resolveAcpHostLaunch?: PublicAcpHostLaunchResolver;
    acpRuntimeDefinition?: Parameters<typeof createPublicAcpRuntimeProtocols>[0]['runtimeDefinition'];
    readOnlyPermissionModeConfigOptionId?: string;
    acpSessionConfigurationDefaults?: Parameters<typeof createPublicAcpRuntimeProtocols>[0]['configurationDefaults'];
    sessionInput: PluginSessionBindingInput;
    executionSurfaces?: Partial<Pick<BackendExecutionSurfaces, 'attach' | 'externalSession' | 'terminalRuntime' | 'resolveTerminalPresentation'>>;
    terminalHostOwner?: 'startup' | 'runtime';
    externalSessionHostOperations?: Readonly<{
        bindSession(sessionId: string): ExternalSessionHostOperationPort;
    }> | null;
    managedServiceEndpointReadPort?:
        RunnerManagedServiceEndpointReadPort | null;
    resolveProviderCliAttachManagedServiceAccess?: HostProviderCliAttachRequest['resolveManagedServiceAccess'];
    managedServicesCustodyPort?:
        RunnerManagedServicesCustodyPortV1 | null;
    prepareProviderBindingReplacement?: import('./types').RunnerAgentSessionRuntimeSource['prepareProviderBindingReplacement'];
    prepareManagedProviderBinding?(params: Readonly<{
        sessionId: string;
        cwd: string;
        environment: Readonly<Record<string, string>>;
        signal: AbortSignal;
        session: Readonly<{
            id: string;
            current: HostCurrentSessionUiServices;
        }>;
        readActiveTurnAdmissionWitness():
            NativeAgentNewTurnAdmissionWitness | null;
    }>): Promise<Readonly<{
        handoff: ProviderBindingLaunchHandoffV1;
        environmentOverlay: SessionEnvOverlayV1;
        additionalRedactionValues: readonly string[];
        transformAgentChildLaunchEnvironment(
            environment: Readonly<Record<string, string>>,
        ): Readonly<Record<string, string>>;
        cleanup: (() => void) | null;
    }> | null>;
    managedProviderRunServices?: SessionRuntimeControls['managedProviderRunServices'];
    prepareTeamCredentialProviderBinding?: NonNullable<
        import('./types').RunnerAgentSessionRuntimeSource[
            'prepareTeamCredentialProviderBinding'
        ]
    >;
    createSessionHostServiceOwners(input: Readonly<{
        hostRuntimeParams: HostSessionRuntimeFactoryParams;
        sessionId: string;
        directory: string;
        signal: AbortSignal;
    }>): NativeAgentSessionHostServiceOwners;
    createInvocationServices?: (input: Readonly<{
        correlationId: string;
        cwd: string;
        environment: Readonly<Record<string, string>>;
        agentCliLaunch?: import('@/packagedRuntime/managedTools/agentCliLaunchSpec').BoundAgentCliLaunchSpec;
        providerBindingActive: boolean;
        signal: AbortSignal;
        session: Readonly<{
            id: string;
            current: HostCurrentSessionUiServices;
        }>;
        readActiveTurnAdmissionWitness():
            NativeAgentNewTurnAdmissionWitness | null;
    }>) => Promise<PluginServices>;
    reportSessionMetadataToDaemon?: (input: Readonly<{
        sessionId: string;
        metadata: Metadata;
    }>) => Promise<void>;
    authorizeNewTurn?: (
        witness: NativeAgentNewTurnAdmissionWitness,
        options: NativeAgentNewTurnAdmissionOptions,
    ) => Promise<Readonly<{ status: 'admitted' }>>;
    retireRuntimeSource?: () => Promise<void>;
    attestSessionOpen?: import('./types').RunnerAgentSessionRuntimeSource['attestSessionOpen'];
    transformAgentRequest?: (params: Readonly<{
        sessionId: string;
        payload: Readonly<Record<string, unknown>>;
        signal?: AbortSignal;
    }>) => Promise<Readonly<Record<string, unknown>>>;
    generationSignal?: AbortSignal;
    isMediatorPluginCurrent?: (pluginId: string) => boolean;
    isMediatorContributionCurrent?: HostSessionRuntimeConfig['isMediatorContributionCurrent'];
    agentSessionRealtimeVoiceAuthority?:
        HostSessionRuntimeConfig['agentSessionRealtimeVoiceAuthority'];
    pluginMcpRuntimeRegistry?: HostSessionRuntimeConfig['pluginMcpRuntimeRegistry'];
}>): Promise<HostSessionRuntimePlan> {
    // Late launch secrets register in the Session scope this plan was created in, also when a
    // runtime recovery re-opens from a callback that lost it.
    const beginLateLaunchSecretRedaction = bindToHostedSessionScope(beginSessionLaunchSecretRedaction);
    const identity = params.identity ?? params.lease;
    if (!identity) {
        throw new Error('Native Agent runtime identity is required');
    }
    if ((params.runtime === undefined) === (params.createRuntime === undefined)) {
        throw new Error(
            'Native Agent session runtime requires exactly one runtime source',
        );
    }
    if (params.createRuntime && !params.authorizeNewTurn) {
        throw new Error(
            'Runner-owned Agent session runtime requires current daemon new-turn admission',
        );
    }
    const contributionId = params.agent.identity?.localId ?? identity.agentId;
    // The Session's effective starting mode: its explicit preference, else where it was bootstrapped.
    const startingMode = normalizeStartingMode(params.sessionInput.runtimePreferences.startingMode)
        ?? (params.sessionInput.bootstrap.source === 'terminal' ? 'terminal' : 'remote');
    let currentTerminalTranscriptFollowService: HostTerminalTranscriptFollowService | null = null;
    let runtimeExecutionSurfaces = params.executionSurfaces;
    let startupPresentation: ReturnType<NonNullable<BackendExecutionSurfaces['resolveTerminalPresentation']>> | undefined;
    const resolveStartupPresentation = (selection: Parameters<NonNullable<BackendExecutionSurfaces['resolveTerminalPresentation']>>[0]) => {
        startupPresentation ??= params.executionSurfaces?.resolveTerminalPresentation?.(selection)
            ?? Promise.resolve({ kind: 'none' as const });
        return startupPresentation;
    };
    let startupIdleCompaction: Readonly<{ nativePreference: AgentSessionOpenRequest['idleCompaction'] }> | undefined;
    const prepareSessionSource = async (sessionId: string, signal: AbortSignal) => {
        const lateEnvironment = await params.sessionInput.bootstrap.resolveLateEnvironment?.({ sessionId }) ?? null;
        signal.throwIfAborted();
        await params.prepareRuntimeSource?.({ sessionId, signal });
        return lateEnvironment;
    };
    // Initial MCP materialization precedes native open. Keep that same startup
    // admission's environment until open consumes it; recovery prepares afresh.
    let initializedSource: Readonly<{
        sessionId: string;
        environment: Awaited<ReturnType<typeof prepareSessionSource>>;
    }> | null = null;
    let plan = await createNativeAgentHostSessionRuntimePlan({
        backend: params.backend,
        agent: params.agent,
        sessionInput: params.sessionInput,
        ...(params.policyAgentId ? { policyAgentId: params.policyAgentId } : {}),
        ...(params.sessionProjection ? { sessionProjection: params.sessionProjection } : {}),
        ...(params.agentSessionRealtimeVoiceAuthority
            ? {
                agentSessionRealtimeVoiceAuthority:
                    params.agentSessionRealtimeVoiceAuthority,
            }
            : {}),
        ...(params.isMediatorPluginCurrent
            ? { isMediatorPluginCurrent: params.isMediatorPluginCurrent }
            : {}),
        ...(params.isMediatorContributionCurrent
            ? { isMediatorContributionCurrent: params.isMediatorContributionCurrent }
            : {}),
        ...(params.agent.provenance === 'external'
            ? {
                registeredAgentIdentity: Object.freeze({
                    kind: 'registered_external_agent' as const,
                    pluginId: identity.pluginId,
                    agentId: identity.agentId,
                }),
            }
            : {}),
        createSessionRuntime: async (openIntent, hostRuntimeParams) => {
            hostRuntimeParams.onToolNormalizationSource?.({
                protocol: 'native', agent: { pluginId: identity.pluginId, localId: contributionId },
            });
            const invokedAtMs = Date.now();
            const admittedPermissionMode = openIntent.kind === 'fork' ? undefined : openIntent.admittedPermissionMode;
            const admittedPermissionIntent = admittedPermissionMode === undefined ? undefined : {
                value: parsePermissionIntentAlias(admittedPermissionMode),
                updatedAtMs: invokedAtMs,
            };
            const sessionId = hostRuntimeParams.session.sessionId;
            const acceptedBinding = hostRuntimeParams.session.getAcceptedTeamCredentialBinding?.();
            const sessionInput: PluginSessionBindingInput = acceptedBinding === undefined ? params.sessionInput : {
                ...params.sessionInput,
                teamCredentialBindings: [
                    ...(params.sessionInput.teamCredentialBindings ?? []).filter(binding => binding.slot.kind !== 'provider_model'),
                    acceptedBinding ?? { v: 1, slot: { kind: 'provider_model' }, resourceId: null },
                ],
            };
            const openPhases = createNativeAgentSessionOpenPhaseRecorder(sessionId, openIntent.kind);
            const recordOpenPhase = openPhases.record;
            recordOpenPhase('entered');
            const cwd = hostRuntimeParams.directory;
            let originalConstructionFailure: unknown;
            let nativeOpenCompleted = false;
            // What the Agent is told its workspace is: in a placed Session the path inside the target.
            let failureAgentCwd: string | undefined;
            try {
            if (!sessionId || !cwd) {
                throw new Error(`Agent runtime '${identity.agentId}' requires a session id and working directory`);
            }
            const agentCwd = resolveSessionAgentPath(cwd);
            failureAgentCwd = agentCwd;
            const runtimeIncarnationId = randomUUID();
            const sessionCapabilities = params.sessionCapabilities ?? readAgentSessionCapabilities(
                params.agent.richDefinition?.definition,
            );
            // Keep presentation and open on the same admitted driver. Retained
            // metadata only supplies a descriptor for the Agent being opened.
            const runtimeDescriptorV1 = sessionInput.bootstrap.runtimeDescriptorV1
                ? projectRuntimeDescriptorForAgentSurface(sessionInput.bootstrap.runtimeDescriptorV1)
                : readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata(identity.agentId, hostRuntimeParams.metadata) ?? undefined;
            if (!startupIdleCompaction) {
                const selected = await resolveStartupPresentation({
                    cwd,
                    runtimeDescriptorV1,
                    launchEnvironment: { values: params.sessionInput.bootstrap.environmentVariables ?? {},
                        unset: params.sessionInput.bootstrap.unsetEnvironmentVariables ?? [] },
                    configuration: { options: Object.fromEntries(Object.entries(params.sessionInput.runtimePreferences.configurationOptions?.overrides ?? {})
                        .map(([id, option]) => [id, { value: option.value, updatedAtMs: option.updatedAt }])) },
                });
                const compaction = selected.compaction === undefined ? sessionCapabilities?.compaction : selected.compaction;
                const idle = compaction?.idle;
                const preference = idle?.mode === 'native' ? resolveSessionIdleCompactionSeed({
                    accountSettings: hostRuntimeParams.accountSettings,
                    backendTarget: params.sessionInput.bootstrap.target
                        ?? resolveBackendTargetFromSessionMetadata(hostRuntimeParams.metadata)
                        ?? { kind: 'agent', identity: { pluginId: identity.pluginId, localId: contributionId } },
                    idle,
                }) : undefined;
                startupIdleCompaction = Object.freeze({ nativePreference: nativeIdleCompactionOpenPreference(idle, preference) });
            }
            const idleCompaction = startupIdleCompaction.nativePreference;
            const resumeId = openIntent.kind === 'resume'
                ? openIntent.providerSessionId
                : null;
            const strictNativeResumeIdentity = openIntent.kind === 'resume'
                && openIntent.strictNativeResumeIdentity === true;
            const parsedForkSource = openIntent.kind === 'fork'
                ? parseNativeAgentForkSource(openIntent.source)
                : null;
            // The source Session's workspace as the Agent names it (a target path in a placed Session).
            const nativeForkSource = parsedForkSource
                ? Object.freeze({ ...parsedForkSource, cwd: resolveSessionAgentPath(parsedForkSource.cwd) })
                : null;
            if (openIntent.kind === 'fork' && !nativeForkSource) {
                throw new Error('Native Agent fork source is invalid');
            }
            // Adopting the crashed runner's held Agent re-enters its open Session through the adopt
            // contract (the provider is never asked to resume), so it needs no declared resume.
            const reentersHeldSession = openIntent.kind === 'resume' && hasSessionHolderAdoptToken();
            if (!sessionCapabilities || (!sessionCapabilities.open.includes(openIntent.kind) && !reentersHeldSession)) {
                throw new Error(
                    `Native Agent '${identity.agentId}' does not declare sessions.open ${openIntent.kind} support`,
                );
            }
            const ownedAbortController = new AbortController();
            const signal = AbortSignal.any([
                ownedAbortController.signal,
                ...(params.generationSignal ? [params.generationSignal] : []),
            ]);
            let startupInstructions: AgentSessionStartupInstructionsV1 | null =
                openIntent.kind === 'fork' ? null : openIntent.startupInstructions ?? null;
            const canApplyNativeStartup = sessionCapabilities.startupInstructions?.versions.includes(1) === true
                && (openIntent.kind === 'create'
                    || (openIntent.kind === 'resume' && sessionCapabilities.startupInstructions.revisionChanges === 'resume'));
            // A fork cannot receive startup text on that open, but may still
            // support a later resume revision. Only an actual native refusal
            // withdraws the declaration for this runtime incarnation.
            let nativeStartupInstructionsSupported = sessionCapabilities.startupInstructions?.versions.includes(1) === true;
            if (startupInstructions && !canApplyNativeStartup) {
                throw new PluginError({ code: 'agent_session_startup_instructions_unsupported', retryable: false });
            }
            const replacementSelection = hostRuntimeParams.replacementPersonalModelSelection;
            const modelSelection = replacementSelection ?? resolvePublicSessionModelSelection({
                sessionInput,
                metadata: hostRuntimeParams.metadata,
            });
            let openInputs: ReturnType<typeof buildNativeAgentSessionOpenInputs>;
            let resolvedLateEnvironmentValues:
                Readonly<Record<string, string>> | null = null;
            let resolvedLateLaunchSecretValues: readonly string[] = [];
            let resolvedLateSessionConnectedAccounts:
                NonNullable<AgentSessionOpenRequest['connectedAccounts']>
                | undefined;
            let resolvedLateProviderBindingHandoff:
                ReturnType<
                    typeof consumeProviderBindingLaunchHandoffFromEnvironments
                > | null = null;
            let lateProviderBindingMaterializationCleanup:
                (() => void | Promise<void>) | null = null;
            let transformAgentChildLaunchEnvironment:
                ((environment: Readonly<Record<string, string>>) =>
                    Readonly<Record<string, string>>) | null = null;
            const selectedProviderConnectionId =
                modelSelection ? readSessionModelSelectionProviderConnectionId(modelSelection) : null;
            let launchHandoff = hostRuntimeParams.providerBindingLaunchHandoff;
            let useRunnerManagedProviderBinding = false;
            const cleanupLateProviderBindingMaterialization = async () => {
                const cleanup = lateProviderBindingMaterializationCleanup;
                lateProviderBindingMaterializationCleanup = null;
                try {
                    await cleanup?.();
                } catch {
                    logger.infoFile('[NativeAgentSession] Provider binding cleanup unavailable', { sessionId });
                }
            };
            const assertGenerationCurrent = () => {
                signal.throwIfAborted();
                let current = false;
                try {
                    current = identity.isCurrent();
                } catch {
                    // A failed currentness probe is not authority to enter the generation.
                }
                if (!current) {
                    throw new Error(`Agent runtime '${identity.agentId}' generation retired`);
                }
            };
            try {
                const prepared = initializedSource?.sessionId === sessionId ? initializedSource : null;
                initializedSource = null;
                const resolvedLateEnvironment = prepared ? prepared.environment : await prepareSessionSource(sessionId, signal);
                recordOpenPhase('late_environment');
                recordOpenPhase('runtime_source');
                assertGenerationCurrent();
                if (canApplyNativeStartup
                    && openIntent.startupInstructions === undefined && hostRuntimeParams.resolveFreshSessionSystemPrompt) {
                    // Resolve role sources before capturing their native workspace policy below.
                    const text = await hostRuntimeParams.resolveFreshSessionSystemPrompt({ signal });
                    hostRuntimeParams.resolveFreshSessionSystemPrompt.assertPreparedPlanCurrent?.();
                    startupInstructions = hostRuntimeParams.resolveFreshSessionSystemPrompt.readStartupInstructions?.()
                        ?? (text.trim() ? AgentSessionStartupInstructionsV1Schema.parse({
                        v: 1, id: 'happier.coding_session_plan',
                        revision: params.sessionInput.agentSessionStartupInstructionsV1?.revision ?? 1,
                        instructions: text.trim().normalize('NFC'),
                    }) : null);
                }
                recordOpenPhase('startup_prompt_plan');
                const lateEnvironment = resolvedLateEnvironment && { ...resolvedLateEnvironment.environmentVariables };
                const privateProviderBindingHandoff = lateEnvironment
                    ? consumeProviderBindingLaunchHandoffFromEnvironments([lateEnvironment]) : undefined;
                launchHandoff = privateProviderBindingHandoff ?? launchHandoff;
                const launchSelection = sessionInput.runtimePreferences.modelSelection;
                const launchConnectionId = launchHandoff?.sessionBindingMetadata?.connectionId
                    ?? (launchSelection ? readSessionModelSelectionProviderConnectionId(launchSelection) : null);
                const replaceLaunchBinding = replacementSelection !== undefined && (
                    selectedProviderConnectionId !== launchConnectionId
                    || (launchHandoff?.sessionBindingMetadata !== undefined
                        && launchHandoff.sessionBindingMetadata.runtimeBindingBasis?.deployment.kind !== 'managedLocal'
                        && launchHandoff.sessionBindingMetadata.model?.id !== replacementSelection.ref.modelId)
                );
                // The admitted deployment chooses runner custody. A daemon
                // child without a handoff gets its existing post-ACK admission.
                useRunnerManagedProviderBinding = !replaceLaunchBinding && selectedProviderConnectionId !== null
                    && (launchHandoff?.sessionBindingMetadata?.runtimeBindingBasis?.deployment.kind === 'managedLocal'
                        || (!launchHandoff && params.sessionInput.bootstrap.source === 'daemon'
                            && params.prepareManagedProviderBinding !== undefined));
                if (useRunnerManagedProviderBinding && !params.prepareManagedProviderBinding) {
                    throw providerBindingLaunchFailure('provider_materialization_failed', 'Managed Provider binding requires runner custody preparation');
                }
                let sessionInputForOpen = sessionInput;
                if (resolvedLateEnvironment && lateEnvironment) {
                    const providerBindingHandoff = useRunnerManagedProviderBinding ? undefined : privateProviderBindingHandoff;
                    if (
                        useRunnerManagedProviderBinding
                        && privateProviderBindingHandoff
                        && privateProviderBindingHandoff.sessionBindingMetadata !== undefined
                    ) {
                        delete lateEnvironment[
                            HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY
                        ];
                        const runtimeBindingBasis =
                            privateProviderBindingHandoff
                                .sessionBindingMetadata
                                .runtimeBindingBasis;
                        for (
                            const key of runtimeBindingBasis
                                ?.agentSupport.authIsolation
                                .ownedEnvKeys ?? []
                        ) {
                            delete lateEnvironment[key];
                        }
                    }
                    if (
                        providerBindingHandoff?.materialization.kind
                        === 'configFile'
                    ) {
                        lateProviderBindingMaterializationCleanup =
                            createProviderBindingLaunchMaterializationCleanup({
                                materialization:
                                    providerBindingHandoff.materialization,
                                materializationBaseDir: join(
                                    happierConfiguration.happyHomeDir,
                                    'providers',
                                    'materialized',
                                ),
                            });
                        if (!lateProviderBindingMaterializationCleanup) {
                            throw new Error(
                                'Late Provider binding materialization is outside its retained Session custody root',
                            );
                        }
                    }
                    if (providerBindingHandoff && !replaceLaunchBinding) {
                        assertNativeProviderHandoffMatchesModel(providerBindingHandoff, sessionInput.runtimePreferences.modelSelection);
                    }
                    sessionInputForOpen = Object.freeze({
                        ...sessionInput,
                        bootstrap: Object.freeze({
                            ...params.sessionInput.bootstrap,
                            environmentVariables: Object.freeze({
                                ...(params.sessionInput.bootstrap
                                    .environmentVariables ?? {}),
                                ...lateEnvironment,
                            }),
                            unsetEnvironmentVariables: Object.freeze(
                                normalizeUnsetEnvKeys([
                                    ...(params.sessionInput.bootstrap
                                        .unsetEnvironmentVariables ?? []),
                                    ...resolvedLateEnvironment
                                        .unsetEnvironmentVariables,
                                ]),
                            ),
                        }),
                    });
                    resolvedLateEnvironmentValues =
                        Object.freeze(lateEnvironment);
                    const sensitiveEnvironmentVariableNames = resolvedLateEnvironment.sensitiveEnvironmentVariableNames;
                    if (new Set(sensitiveEnvironmentVariableNames).size !== sensitiveEnvironmentVariableNames.length) {
                        throw new Error('Late Profile environment contains duplicate sensitive requirement names');
                    }
                    const sensitiveProfileValues = sensitiveEnvironmentVariableNames.map((name) => {
                        const value = resolvedLateEnvironment.environmentVariables[name];
                        if (typeof value !== 'string' || value.length === 0) {
                            throw new Error('Late Profile environment is missing a declared sensitive requirement');
                        }
                        return value;
                    });
                    resolvedLateLaunchSecretValues = [
                        ...sensitiveProfileValues,
                        ...(resolvedLateEnvironment.transcriptSecretValues ?? []),
                    ];
                    resolvedLateSessionConnectedAccounts =
                        resolvedLateEnvironment.sessionConnectedAccounts;
                    resolvedLateProviderBindingHandoff = providerBindingHandoff;
                }
                if (replaceLaunchBinding) {
                    let successor: Awaited<ReturnType<NonNullable<typeof params.prepareProviderBindingReplacement>>> | undefined;
                    if (selectedProviderConnectionId !== null) {
                        if (!params.prepareProviderBindingReplacement) {
                            throw providerBindingLaunchFailure('provider_materialization_failed', 'Provider replacement requires runner custody');
                        }
                        successor = await openPhases.measureHostService('provider_binding_replacement', () => params.prepareProviderBindingReplacement!({
                            selection: { agentTargetKey: replacementSelection.ref.agentTargetKey,
                                providerConnectionId: selectedProviderConnectionId, modelId: replacementSelection.ref.modelId },
                            signal,
                        }));
                        const cleanupSuccessor = successor.cleanup;
                        const cleanupIncumbent = lateProviderBindingMaterializationCleanup;
                        lateProviderBindingMaterializationCleanup = async () => {
                            try { await cleanupSuccessor(); }
                            finally { await cleanupIncumbent?.(); }
                        };
                        assertGenerationCurrent();
                        assertNativeProviderHandoffMatchesModel(successor.handoff, replacementSelection);
                    }
                    sessionInputForOpen = {
                        ...sessionInputForOpen,
                        runtimePreferences: { ...sessionInputForOpen.runtimePreferences, modelSelection: replacementSelection },
                        bootstrap: projectNativeProviderReplacementEnvironment(sessionInputForOpen.bootstrap, launchHandoff, successor?.environmentOverlay ?? []),
                    };
                    launchHandoff = successor?.handoff;
                    resolvedLateProviderBindingHandoff = launchHandoff;
                    resolvedLateLaunchSecretValues = [...resolvedLateLaunchSecretValues, ...(successor?.additionalRedactionValues ?? [])];
                }
                openInputs = buildNativeAgentSessionOpenInputs(
                    identity.agentId,
                    sessionInputForOpen,
                    hostRuntimeParams.metadata,
                    useRunnerManagedProviderBinding ? undefined : launchHandoff,
                    hostRuntimeParams.getPermissionMode(),
                    hostRuntimeParams.getWorkspaceWrites,
                    { runtimeDescriptorV1, idleCompaction, admittedPermissionIntent,
                        admittedModelSelection: replacementSelection,
                        allowPendingProviderBinding: useRunnerManagedProviderBinding,
                        ...(resolvedLateSessionConnectedAccounts ? { sessionConnectedAccounts: resolvedLateSessionConnectedAccounts } : {}) },
                );
            } catch (error) {
                ownedAbortController.abort(error);
                await cleanupLateProviderBindingMaterialization();
                await params.retireRuntimeSource?.().catch(() => undefined);
                throw error;
            }
            try {
            assertGenerationCurrent();
            // The retained factory publishes executable catalog hooks. Materialize
            // it after source admission, before host services capture those hooks.
            const runtime = params.runtime ?? await params.createRuntime!({
                signal,
                onFactoryInvoked: openPhases.markRuntimeFactoryInvoked,
            });
            recordOpenPhase('runtime_factory');
            assertGenerationCurrent();
            const sourceCustody = identity.sourceCustody ?? null;
            if (params.managedServiceEndpointReadPort) {
                registerRunnerManagedServiceEndpointReadRpcHandlers(
                    hostRuntimeParams.session.rpcHandlerManager,
                    params.managedServiceEndpointReadPort,
                );
            }
            if (params.managedServicesCustodyPort) {
                registerRunnerManagedServicesCustodyRpcHandler(
                    hostRuntimeParams.session.rpcHandlerManager,
                    params.managedServicesCustodyPort,
                );
            }
            const sessionHostServices = params.createSessionHostServiceOwners({
                hostRuntimeParams,
                sessionId,
                directory: cwd,
                signal,
            });
            const externalSessionHostOperations =
                params.externalSessionHostOperations?.bindSession(sessionId) ?? null;
            let disposeExternalSessions: (() => Promise<void>) | null = null;
            let followProviderSession: Parameters<typeof createHostTerminalTranscriptFollowService>[0]['followProviderSession'] | null = null;
            const providerOps = readConfiguredExternalSessionProviderOps(params.executionSurfaces?.externalSession);
            const providerSessionFollowOps =
                providerOps?.resolveLinkIdentity
                && providerOps.readAfterTranscript
                ? Object.freeze({
                    validateSource: providerOps.validateSource,
                    resolveLinkIdentity: providerOps.resolveLinkIdentity,
                    pageTranscript: providerOps.pageTranscript,
                    readAfterTranscript: providerOps.readAfterTranscript,
                })
                : null;
            const boundExternalSessionSource = readBoundExternalSessionSource(
                params.agent,
                hostRuntimeParams.metadata,
            );
            let resolveAccountingSourceKey: ((nativeSessionId: string) => Promise<string | undefined>) | undefined;
            const resolveAccountingWitness = createNativeAgentUsageAccountingWitnessResolver({
                token: params.sessionInput.credentials.token, agent: params.agent.identity,
                readServerId: () => hostRuntimeParams.session.getServerBinding().serverId, machineId: hostRuntimeParams.machineId,
                signal, isCurrent: identity.isCurrent, resolveSourceKey: nativeSessionId => resolveAccountingSourceKey?.(nativeSessionId),
            });
            let observeProviderSessionId: ((providerSessionId: string, nativeSessionLogPath: string | null) => void) | undefined;
            const hasDeclaredInstances = params.agent.richDefinition?.definition.surfaces?.externalSession.sources.some(
                (source) => (source.instances?.length ?? 0) > 0,
            ) === true;
            if (providerOps && hasDeclaredInstances) {
                if (!sourceCustody) {
                    throw new Error('Plugin External Sessions require Agent source custody');
                }
                const readsConnectedProfiles = !isSessionAccountWithheld() && hasConnectedServiceProfileSourceInstances(params.agent);
                let lifecyclePromise: ReturnType<typeof createLiveConfiguredPluginExternalSessionsAdapter> | null = null;
                let externalSessionsDisposed = false;
                const createExternalSessionsForHome = (activeServerId: string, serverIdentityId: string | null) => openPhases.measureHostService('external_sessions', () => createLiveConfiguredPluginExternalSessionsAdapter({
                    activeServerId,
                    serverIdentityId,
                    agents: [params.agent],
                    resolveCatalogEntry: async agentId => params.pluginMcpRuntimeRegistry
                        ? await readRegistryCatalogHook(params.pluginMcpRuntimeRegistry, agentId, entry => entry)
                        // Retained runners carry the executable entry from loadRetainedAgentRuntimeLeaf.
                        : agentId === params.agent.id ? params.agent.catalogEntry ?? null : null,
                    activeServerDir: happierConfiguration.activeServerDir,
                    readAccount: async (): Promise<ConfiguredExternalSessionSourceAccountProjection> => (
                        readsConnectedProfiles
                            ? await fetchAccountProfile({ token: params.sessionInput.credentials.token, signal })
                            : { connectedServicesV2: [] }
                    ),
                    readAccountRevision: () => hostRuntimeParams.accountSettingsAuthority === 'session'
                        ? ''
                        : resolveActiveAccountConfiguredExternalSessionSourceRevision(getActiveAccountSettingsSnapshot(),
                            params.agent.richDefinition?.definition.surfaces?.externalSession.sources, activeServerId, false, serverIdentityId),
                    subscribeAccountRevision: hostRuntimeParams.accountSettingsAuthority === 'session'
                        ? () => () => {}
                        : (listener) => subscribeActiveAccountConfiguredExternalSessionSourceRevision(
                            listener,
                            params.agent.richDefinition?.definition.surfaces?.externalSession.sources,
                            activeServerId,
                            false,
                            serverIdentityId,
                        ),
                    isCurrent: identity.isCurrent,
                    resolveAgentOccurrence: () => Object.freeze({
                        occurrenceId: identity.occurrenceId,
                        isCurrent: identity.isCurrent,
                    }),
                    resolveAgentSourceCustody: () => sourceCustody,
                    resolveProviderOps: async (agentId) => agentId === params.agent.id ? providerOps : null,
                    attach: async (ref, source) => {
                        const linked = await ensureExternalSessionLink({
                            credentials: params.sessionInput.credentials,
                            machineId: hostRuntimeParams.machineId,
                            agentId: ExternalSessionsAgentIdSchema.parse(ref.agentId),
                            remoteSessionId: ref.remoteSessionId,
                            source,
                        }, {
                            resolveExternalSessionProviderOps: async (agentId) => (
                                agentId === params.agent.id
                                    ? params.executionSurfaces?.externalSession ?? null
                                    : null
                            ),
                            resolveCurrentAgent: async (agentId) => agentId === params.agent.id && params.agent.identity
                                ? {
                                    identity: params.agent.identity,
                                    sourceKinds: params.agent.richDefinition?.definition.surfaces?.externalSession?.sources.map(
                                        (source) => source.sourceKind,
                                    ) ?? [],
                                }
                                : null,
                            resolveSourceKeyOwner: async (agentId, source) => (
                                createExternalSessionSourceKeyOwnerFromAgentProjection(
                                    { agents: [params.agent] },
                                    agentId,
                                    source,
                                )
                            ),
                        });
                        return { sessionId: linked.sessionId };
                    },
                    ...(externalSessionHostOperations
                        ? {
                            followTranscript: async ({ ref, source, options, listener }) =>
                                await externalSessionHostOperations.executeFollow({
                                    ref,
                                    source,
                                    options,
                                    listener,
                                }),
                        }
                        : {}),
                }));
                const readExternalSessions = async () => {
                    if (externalSessionsDisposed || signal.aborted || !identity.isCurrent()) return undefined;
                    lifecyclePromise ??= (async () => {
                        const activeServerId = hostRuntimeParams.session.getServerBinding().serverId;
                        const serverIdentityId = await resolveServerProfileHomeIdentityId(activeServerId);
                        return createExternalSessionsForHome(activeServerId, serverIdentityId);
                    })();
                    const lifecycle = await lifecyclePromise.catch(() => undefined);
                    return externalSessionsDisposed || signal.aborted || !identity.isCurrent()
                        ? undefined : lifecycle?.compositionPort;
                };
                let disposePromise: Promise<void> | null = null;
                const disposeOnAbort = () => { void disposeExternalSessions?.(); };
                disposeExternalSessions = () => {
                    externalSessionsDisposed = true;
                    signal.removeEventListener('abort', disposeOnAbort);
                    disposePromise ??= (async () => {
                        // Retire an in-flight construction too, without creating
                        // sources for a Session that never consumed them.
                        const lifecycle = await lifecyclePromise?.catch(() => undefined);
                        await lifecycle?.dispose();
                    })();
                    return disposePromise;
                };
                if (signal.aborted) disposeOnAbort();
                else signal.addEventListener('abort', disposeOnAbort, { once: true });
                // A hosted Session records which external conversation it is once
                // its native id is known, so Browse opens it instead of linking a
                // second Session. A linked Session already carries its identity.
                let identityRecordedFor: string | null = null;
                observeProviderSessionId = (nativeSessionId) => {
                    // The identity index belongs to an Account; a Session without one has nowhere to record it.
                    if (isSessionAccountWithheld() || boundExternalSessionSource || identityRecordedFor === nativeSessionId) return;
                    identityRecordedFor = nativeSessionId;
                    void recordHostedExternalSessionIdentity({
                        credentials: params.sessionInput.credentials,
                        sessionId,
                        machineId: hostRuntimeParams.machineId,
                        agentId: ExternalSessionsAgentIdSchema.parse(params.agent.id),
                        remoteSessionId: nativeSessionId,
                        signal,
                        resolveSourceIdentity: async (request) => {
                            const configuredExternalSessions = await readExternalSessions();
                            return configuredExternalSessions
                                ? await configuredExternalSessions.resolveSourceIdentity(request)
                                : { status: 'unavailable' as const, code: 'plugin_external_sources_unavailable' };
                        },
                        resolveSourceKeyOwner: (agentId, source) => createExternalSessionSourceKeyOwnerFromAgentProjection(
                            { agents: [params.agent] }, agentId, source,
                        ),
                    }).catch(() => {
                        if (identityRecordedFor === nativeSessionId) identityRecordedFor = null;
                    });
                };
                const accountingPolicy = getAgentCatalogDefinition(normalizeBundledAgentRoutingId(params.agent.id))?.nativeUsageAccounting;
                resolveAccountingSourceKey = async (nativeSessionId) => {
                    const resolveRoot = boundExternalSessionSource
                        ? boundExternalSessionSource.remoteSessionId === nativeSessionId
                        : accountingPolicy?.source !== 'bound';
                    if (!resolveRoot) return undefined;
                    const target = await (await readExternalSessions())?.resolveSourceIdentity({
                        agentId: params.agent.id,
                        remoteSessionId: nativeSessionId,
                        ...(boundExternalSessionSource ? { boundSource: boundExternalSessionSource.source } : {}),
                        signal,
                    });
                    return target?.status === 'resolved' && target.ref.remoteSessionId === nativeSessionId
                        ? target.ref.sourceId : undefined;
                };
                followProviderSession ??= async (
                    request,
                    listener,
                ) => {
                    const configuredExternalSessions = request.signal.aborted
                        ? undefined : await readExternalSessions();
                    // A configured source never falls through to the generic
                    // provider-session route when construction fails.
                    if (!configuredExternalSessions) return Object.freeze({
                        status: 'unavailable' as const,
                        code: 'plugin_external_follow_unavailable',
                    });
                    const target =
                        await configuredExternalSessions
                            .resolveFollowTarget({
                                agentId: request.agentId,
                                remoteSessionId:
                                    request.providerSessionId,
                                ...(boundExternalSessionSource
                                    && boundExternalSessionSource
                                        .remoteSessionId
                                        === request.providerSessionId
                                    ? {
                                        boundSource:
                                            boundExternalSessionSource
                                                .source,
                                    }
                                    : {}),
                                ...(request.admissionDeadlineAtMs !== undefined
                                    ? {
                                        admissionDeadlineAtMs:
                                            request.admissionDeadlineAtMs,
                                    }
                                    : {}),
                                signal: request.signal,
                            });
                    if (target.status === 'unavailable') return target;
                    return await configuredExternalSessions
                        .followTranscript(
                            target,
                            {
                                projection: 'terminal',
                                ...(request.replay ? { replay: request.replay } : {}),
                                ...(request.initialReplay
                                    ? { initialReplay: true }
                                    : {}),
                                ...(request.admissionDeadlineAtMs !== undefined
                                    ? { admissionDeadlineAtMs: request.admissionDeadlineAtMs }
                                    : {}),
                                signal: request.signal,
                            },
                            listener,
                        );
                };
            }
            if (
                !followProviderSession
                && externalSessionHostOperations
            ) {
                followProviderSession = async (
                    request,
                    listener,
                ) => await externalSessionHostOperations
                    .executeProviderSessionFollow({
                        agentId: request.agentId,
                        providerSessionId: request.providerSessionId,
                        ...(providerSessionFollowOps
                            ? { providerOps: providerSessionFollowOps }
                            : {}),
                        options: {
                            projection: 'terminal',
                            ...(request.replay ? { replay: request.replay } : {}),
                            ...(request.initialReplay
                                ? { initialReplay: true }
                                : {}),
                            ...(request.admissionDeadlineAtMs !== undefined
                                ? { admissionDeadlineAtMs: request.admissionDeadlineAtMs }
                                : {}),
                            signal: request.signal,
                        },
                        listener,
                    });
            }
            const transcriptMediaPublisher = hostRuntimeParams.transcriptSession.sendAgentSessionMediaCommitted?.bind(
                hostRuntimeParams.transcriptSession,
            );
            const mediaAdapter = transcriptMediaPublisher
                ? createPluginSessionMediaHostAdapter({
                    agentId: identity.agentId,
                    readActiveScope: () => {
                        if (signal.aborted) return null;
                        try {
                            if (!identity.isCurrent()) return null;
                        } catch {
                            return null;
                        }
                        return Object.freeze({
                            sessionId,
                            rootPath: cwd,
                            sendAgentSessionMediaCommitted: transcriptMediaPublisher,
                        });
                    },
                })
                : null;
            let mediaDisposed = false;
            const disposeMedia = () => {
                if (mediaDisposed) return;
                mediaDisposed = true;
                signal.removeEventListener('abort', disposeMedia);
                mediaAdapter?.dispose();
            };
            if (mediaAdapter) {
                if (signal.aborted) disposeMedia();
                else signal.addEventListener('abort', disposeMedia, { once: true });
            }
            if (hostRuntimeParams.session.sessionId !== sessionId) {
                throw new Error('Native Agent current-session presentation target does not match the live session');
            }
            const presentation = hostRuntimeParams.currentSessionPresentation();
            const livePermissionHandler = hostRuntimeParams.permissionHandler
                && typeof hostRuntimeParams.permissionHandler.handleToolCall === 'function'
                ? hostRuntimeParams.permissionHandler
                : null;
            const authorizeNativeMediaRoot = async (canonicalRoot: string): Promise<boolean> => {
                const canonicalCwd = await realpath(cwd).catch(() => null);
                if (!canonicalCwd) return false;
                const candidateRelative = relative(canonicalCwd, canonicalRoot);
                return candidateRelative === '' || (
                    candidateRelative !== '..'
                    && !candidateRelative.startsWith(`..${sep}`)
                    && !isAbsolute(candidateRelative)
                );
            };
            let readActiveTurnAdmissionWitness = ():
                NativeAgentNewTurnAdmissionWitness | null => null;
            // Owner facts a protected runner sends to its daemon once this Open is recorded
            // (permission mode, terminal binding, work state, rollback ranges).
            let deferredForkAttestation: ReturnType<typeof Promise.withResolvers<boolean>> | undefined;
            const publishOwnerRuntimeFactsAfterOpen: PublishSessionOwnerRuntimeFacts | undefined = params.attestSessionOpen
                ? async (ownerRuntimeFacts) => {
                    if (deferredForkAttestation && !await deferredForkAttestation.promise) {
                        throw new Error('Session Fork open was not attested');
                    }
                    assertGenerationCurrent();
                    signal.throwIfAborted();
                    return await attestOpenOutcome('commit', { ownerRuntimeFacts });
                }
                : undefined;
            const applyPermissionModeIntent: NonNullable<NativeAgentSessionInteractionParams['applyPermissionModeIntent']> = async (permissionMode) => {
                const permissionModeIntent = createPermissionModeIntentFact(permissionMode, Date.now());
                if (!permissionModeIntent) return;
                await writeSessionOwnerRuntimeFacts({
                    session: hostRuntimeParams.session,
                    facts: { permissionModeIntent },
                    writeLocally: () => hostRuntimeParams.session.updateMetadataAsCurrentPublisher((metadata) => (
                        applyPermissionModeIntentSessionMetadata(metadata, { v: 1, ...permissionModeIntent })
                    )),
                    publishToDaemon: publishOwnerRuntimeFactsAfterOpen,
                });
            };
            const nativeSessionServiceParams = {
                permissionHandler: livePermissionHandler,
                credentials: params.sessionInput.credentials,
                readCredentials: hostRuntimeParams.readCredentials ?? readStoredCredentials,
                ...(params.resolveServerFeaturesSnapshot
                    ? { resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot }
                    : {}),
                readPermissionMode: hostRuntimeParams.getPermissionMode,
                applyPermissionModeIntent,
                pluginId: identity.pluginId,
                contributionId,
                runtimeId: identity.agentId,
                sessionId,
                occurrenceId: identity.occurrenceId,
                ...(identity.immutableGenerationId
                    ? { immutableGenerationId: identity.immutableGenerationId }
                    : {}),
                ...(sourceCustody ? { sourceCustody } : {}),
                isCurrent: identity.isCurrent,
                ...(params.resolveCallerMaterialization
                    ? { resolveCallerMaterialization: params.resolveCallerMaterialization }
                    : {}),
                signal,
                readActiveTurnAdmissionWitness: () =>
                    readActiveTurnAdmissionWitness(),
                ...(mediaAdapter ? {
                    media: mediaAdapter.forAuthorizedSession(sessionId, authorizeNativeMediaRoot),
                } : {}),
                presentation,
            } as const;
            const currentSessionUi = createNativeAgentCurrentSessionUiServices(nativeSessionServiceParams);
            const sessionServices = createNativeAgentSessionServices({
                ...nativeSessionServiceParams,
                currentSessionUi,
            });
            const currentSessionHandle = sessionServices.sessions.current;
            if (!currentSessionHandle) {
                throw new Error('native_agent_current_session_unavailable');
            }
            registerCurrentSessionUiBinding({
                sessionId,
                service: currentSessionUi,
                signal,
                isCurrent: identity.isCurrent,
                capabilities: {
                    ...(livePermissionHandler ? { permissionHandler: livePermissionHandler } : {}),
                    readPermissionMode: hostRuntimeParams.getPermissionMode,
                    applyPermissionModeIntent,
                    ...(mediaAdapter ? {
                        createMediaService: (authorizeSourceRoot) => (
                            mediaAdapter.forAuthorizedSession(sessionId, authorizeSourceRoot)
                        ),
                    } : {}),
                },
            });
            if (
                params.prepareManagedProviderBinding
                && useRunnerManagedProviderBinding
            ) {
                const publicBinding =
                    await openPhases.measureHostService('managed_provider_binding', () => params.prepareManagedProviderBinding!({
                        sessionId,
                        cwd,
                        environment:
                            openInputs.launchEnvironment.values,
                        signal,
                        session: Object.freeze({
                            id: sessionId,
                            current: currentSessionUi,
                        }),
                        readActiveTurnAdmissionWitness: () =>
                            readActiveTurnAdmissionWitness(),
                    }));
                if (!publicBinding) {
                    throw providerBindingLaunchFailure('provider_materialization_failed', 'Provider-bound model selection requires the exact public managed Provider binding');
                }
                lateProviderBindingMaterializationCleanup = publicBinding.cleanup;
                assertNativeProviderHandoffMatchesModel(publicBinding.handoff, modelSelection);
                transformAgentChildLaunchEnvironment =
                    publicBinding
                        .transformAgentChildLaunchEnvironment;
                const lateEnvironment = {
                    ...(resolvedLateEnvironmentValues ?? {}),
                };
                for (const entry of publicBinding.environmentOverlay) {
                    if (entry.value === null) {
                        delete lateEnvironment[entry.name];
                    } else {
                        lateEnvironment[entry.name] = entry.value;
                    }
                }
                const lateInput: PluginSessionBindingInput =
                    Object.freeze({
                        ...sessionInput,
                        runtimePreferences: Object.freeze({
                            ...params.sessionInput.runtimePreferences,
                            // Validate this lifetime's admitted binding against its current intent.
                            ...(modelSelection ? { modelSelection } : {}),
                        }),
                        bootstrap: Object.freeze({
                            ...params.sessionInput.bootstrap,
                            environmentVariables: Object.freeze({
                                ...(params.sessionInput.bootstrap
                                    .environmentVariables ?? {}),
                                ...lateEnvironment,
                            }),
                        }),
                    });
                openInputs = buildNativeAgentSessionOpenInputs(
                    identity.agentId,
                    lateInput,
                    hostRuntimeParams.metadata,
                    publicBinding.handoff,
                    hostRuntimeParams.getPermissionMode(),
                    hostRuntimeParams.getWorkspaceWrites,
                    {
                        runtimeDescriptorV1,
                        idleCompaction,
                        admittedPermissionIntent,
                        ...(resolvedLateSessionConnectedAccounts ? {
                            sessionConnectedAccounts:
                                resolvedLateSessionConnectedAccounts,
                        } : {}),
                    },
                );
                resolvedLateProviderBindingHandoff =
                    publicBinding.handoff;
                resolvedLateLaunchSecretValues = Object.freeze([
                    ...resolvedLateLaunchSecretValues,
                    ...publicBinding.additionalRedactionValues,
                ]);
            }
            const teamCredentialBinding = sessionInput.teamCredentialBindings?.find((candidate) => (
                candidate.slot.kind === 'provider_model'
            )) ?? sessionInput.resume.sessionAttachSecret?.snapshot?.acceptedTeamCredentialBinding;
            // The Team credential custody this runtime generation actually
            // opened. An inheriting Execution Run consumes exactly this
            // (`teams-lane-10/PLAN.md` §2.3), never a later re-derivation.
            let liveTeamCredentialOpen: Readonly<{
                resourceId: string;
                teamId?: string;
                expectedResourceRevision: number;
                deliveryMode: string;
                agentTargetKey: string;
                modelId: string;
            }> | null = null;
            let placedProviderEnvironmentKeys: readonly string[] | undefined;
            if (
                teamCredentialBinding?.slot.kind === 'provider_model'
                && teamCredentialBinding.resourceId !== null
            ) {
                if (!params.prepareTeamCredentialProviderBinding || !modelSelection) {
                    throw new Error('Team credential Provider binding requires runner custody and an exact model');
                }
                const teamBinding = await openPhases.measureHostService('team_provider_binding', () => params.prepareTeamCredentialProviderBinding!({
                    sessionId,
                    resourceId: teamCredentialBinding.resourceId,
                    expectedResourceRevision: teamCredentialBinding.expectedResourceRevision,
                    agentTargetKey: modelSelection.ref.agentTargetKey,
                    modelId: modelSelection.ref.modelId,
                    signal,
                }));
                if (teamCredentialBinding.deliveryMode === 'brokered') {
                    placedProviderEnvironmentKeys = teamBinding.environmentOverlay.map(entry => entry.name);
                }
                const openedSource = teamBinding.providerBinding.source;
                liveTeamCredentialOpen = Object.freeze({
                    resourceId: teamCredentialBinding.resourceId,
                    ...(teamCredentialBinding.teamId ? { teamId: teamCredentialBinding.teamId } : {}),
                    expectedResourceRevision: openedSource?.kind === 'team_resource'
                        ? openedSource.resourceRevision
                        : teamCredentialBinding.expectedResourceRevision,
                    deliveryMode: teamCredentialBinding.deliveryMode,
                    agentTargetKey: modelSelection.ref.agentTargetKey,
                    modelId: modelSelection.ref.modelId,
                });
                const values = { ...openInputs.launchEnvironment.values };
                const unset = new Set(openInputs.launchEnvironment.unset);
                for (const entry of teamBinding.environmentOverlay) {
                    if (entry.value === null) {
                        delete values[entry.name];
                        unset.add(entry.name);
                    } else {
                        values[entry.name] = entry.value;
                        unset.delete(entry.name);
                    }
                }
                openInputs = Object.freeze({
                    ...openInputs,
                    launchEnvironment: Object.freeze({
                        values: Object.freeze(values),
                        unset: Object.freeze([...unset]),
                    }),
                    providerBinding: teamBinding.providerBinding,
                });
                resolvedLateLaunchSecretValues = Object.freeze([
                    ...resolvedLateLaunchSecretValues,
                    ...teamBinding.additionalRedactionValues,
                ]);
            }
            // All binding sources are resolved now, including late Team custody.
            // Runtime model IDs come from the admitted binding; durable intent stays unchanged.
            // The Machine permission ceiling and the original Start's Default request are
            // SDK open facts. The daemon's strict open attestation never carries them.
            const machineAllowedPermissionIntents = readMachineAllowedPermissionIntents(happierConfiguration.organizationPolicy);
            const originalStartRequestedDefault = openInputs.runtimeDescriptorV1?.agent.source === 'cloud'
                && readSessionCreationCorrespondence(hostRuntimeParams.metadata)?.recipe.requestedPermissionMode === 'default';
            const nativeOpenFacts = machineAllowedPermissionIntents || originalStartRequestedDefault
                ? Object.freeze({
                    ...(machineAllowedPermissionIntents ? { machineAllowedPermissionIntents } : {}),
                    ...(originalStartRequestedDefault ? { originalStartRequestedDefault: true as const } : {}),
                })
                : null;
            openInputs = Object.freeze({
                ...openInputs,
                configuration: projectNativeAgentProviderBindingConfiguration(openInputs.configuration, openInputs.providerBinding),
            });
            const agentEnvironment = hostRuntimeParams.agentEnvironment;
            if (agentEnvironment) {
                const values = Object.freeze({ ...openInputs.launchEnvironment.values, ...agentEnvironment });
                openInputs = Object.freeze({ ...openInputs, launchEnvironment: Object.freeze({ values,
                    unset: Object.freeze(openInputs.launchEnvironment.unset.filter(name => !Object.hasOwn(agentEnvironment, name))),
                }) });
            }
            recordOpenPhase('host_services');
            const operationServices = await params.createInvocationServices?.({
                correlationId: sessionId,
                cwd,
                environment: openInputs.launchEnvironment.values,
                ...(params.sessionInput.agentCliLaunch
                    ? { agentCliLaunch: params.sessionInput.agentCliLaunch }
                    : {}),
                providerBindingActive: openInputs.providerBinding !== undefined,
                signal,
                session: Object.freeze({
                    id: sessionId,
                    current: currentSessionUi,
                }),
                readActiveTurnAdmissionWitness: () =>
                    readActiveTurnAdmissionWitness(),
            });
            const services = operationServices
                ? bindNativeAgentSessionServices(operationServices, sessionServices)
                : sessionServices;
            const releaseMcpExecBinding = hostRuntimeParams.bindMcpExecService?.(services.exec);
            const terminalHostLaunchTransformerBinding =
                sessionHostServices.terminalHost
                    ? installAgentChildLaunchEnvironmentTransformerForTerminalHost(
                        sessionHostServices.terminalHost,
                        transformAgentChildLaunchEnvironment ?? (environment => environment),
                        { exec: services.exec, signal },
                    )
                    : null;
            // The one rollback-range publication: the live rewind and the reopen recovery both use it.
            const publishSessionRollbackRanges = (ranges: readonly SessionRollbackRangeV1[]) => writeSessionOwnerRuntimeFacts({
                session: { canWriteOwnerMetadata: () => hostRuntimeParams.session.canWriteOwnerMetadata?.() ?? true,
                    hasOwnerMetadataAuthority: () => hostRuntimeParams.session.hasOwnerMetadataAuthority?.() ?? true },
                facts: { rollbackRanges: { ranges: [...ranges] } },
                writeLocally: () => hostRuntimeParams.session.updateMetadata((current) =>
                    appendSessionRollbackRanges(current, ranges)),
                publishToDaemon: publishOwnerRuntimeFactsAfterOpen,
            });
            const terminalHostScope = sessionHostServices.terminalHost
                ? createNativeAgentTerminalHostScope({
                    owner: sessionHostServices.terminalHost,
                    agentId: identity.agentId,
                    signal,
                    isCurrent: identity.isCurrent,
                    session: hostRuntimeParams.session,
                    reportSessionMetadataToDaemon:
                        params.reportSessionMetadataToDaemon ?? reportSessionToDaemonIfRunning,
                    // The terminal binds at the first message, after the daemon recorded this Open.
                    ...(publishOwnerRuntimeFactsAfterOpen ? { publishOwnerRuntimeFacts: publishOwnerRuntimeFactsAfterOpen } : {}),
                })
                : null;
            const publications = createNativeAgentSessionPublications({
                agentId: identity.agentId,
                session: hostRuntimeParams.session,
                signal,
                isCurrent: identity.isCurrent,
                supportsInFlightSteer: sessionCapabilities.delivery.includes('steer'),
            });
            let lateDiagnosticRedaction:
                ReturnType<typeof beginSessionLaunchSecretRedaction>
                | null = null;
            let session: AgentSessionRuntime;
            let operations: ReturnType<typeof createNativeAgentSessionOperations>;
            const fetchCommittedTranscriptLocalIdBaseline = hostRuntimeParams.session.fetchCommittedTranscriptLocalIdBaseline;
            const terminalTranscriptFollowService = followProviderSession
                ? createHostTerminalTranscriptFollowService({
                    followProviderSession,
                    ...(fetchCommittedTranscriptLocalIdBaseline ? {
                        loadCommittedLocalIdBaseline: (input) => fetchCommittedTranscriptLocalIdBaseline.call(hostRuntimeParams.session, input),
                    } : {}),
                    signal,
                    publish: createExternalSessionTerminalFollowProjector({
                        sessionId,
                        agentId: identity.agentId,
                        materializeTranscriptMedia: async request => {
                            if (!providerOps?.materializeTranscriptMedia) {
                                throw new Error('external_session_transcript_media_unavailable');
                            }
                            await providerOps.materializeTranscriptMedia(request);
                        },
                        observeSourceTranscript: async (input) => {
                            if (!session?.observeSourceTranscript) {
                                throw new Error('external_session_terminal_source_observation_unavailable');
                            }
                            await session.observeSourceTranscript(input);
                        },
                        projectRuntimeEvent: async (event, admission, source) => await projectRuntimeTranscriptEvent({
                            session: hostRuntimeParams.session,
                            provider: identity.agentId,
                            event,
                            ...source,
                            ...(admission === undefined ? {} : { admission }),
                        }),
                    }),
                })
                : null;
            currentTerminalTranscriptFollowService = terminalTranscriptFollowService;
            let cleanupRuntimeScopePromise: Promise<void> | null = null;
            const sanitizeBoundaryError = (error: unknown) =>
                sanitizeNativeAgentSessionBoundaryError(
                    error,
                    lateDiagnosticRedaction !== null,
                );
            const cleanupRuntimeScope = () => {
                cleanupRuntimeScopePromise ??= (async () => {
                    try {
                        try {
                            disposeMedia();
                            try {
                                await terminalHostScope?.dispose();
                            } finally {
                                publications.dispose();
                                try {
                                    try {
                                        await terminalTranscriptFollowService?.releaseActiveBindings();
                                    } finally {
                                        if (currentTerminalTranscriptFollowService === terminalTranscriptFollowService) {
                                            currentTerminalTranscriptFollowService = null;
                                        }
                                        await disposeExternalSessions?.();
                                    }
                                } finally {
                                    try {
                                        await externalSessionHostOperations?.retire();
                                    } finally {
                                        terminalHostLaunchTransformerBinding
                                            ?.dispose();
                                        try { await sessionHostServices.dispose(); }
                                        finally { releaseMcpExecBinding?.(); }
                                    }
                                }
                            }
                        } catch (error) {
                            throw sanitizeBoundaryError(error);
                        }
                    } finally {
                        try {
                            lateDiagnosticRedaction?.close();
                            lateDiagnosticRedaction = null;
                        } finally {
                            await cleanupLateProviderBindingMaterialization();
                        }
                    }
                })();
                return cleanupRuntimeScopePromise;
            };
            recordOpenPhase('invocation_services');
            const nativeHome = await resolveNativeAgentSessionNativeHomeService({
                agent: params.agent,
                sourceEnvironment: openInputs.launchEnvironment.values,
            });
            // The Session's own Agent: the one a respawned runner adopts after a crash.
            const nativeLaunch = issueAgentNativeLaunchQualifierForHost(services.exec,
                () => hostRuntimeParams.sessionMcpContext, () => hostRuntimeParams.mcpLaunchMaterial, undefined, 'primary',
                undefined, placedProviderEnvironmentKeys);
            let beforeToolExecution: ((toolName: string) => Promise<void>) | null = null;
            const nativeHostSessionServices = Object.freeze({ ...createNativeAgentSessionHostServices({
                    owners: sessionHostServices,
                    auth: currentSessionHandle.auth,
                    agentId: identity.agentId,
                    sessionId,
                    directory: cwd,
                    signal,
                    isCurrent: identity.isCurrent,
                    session: hostRuntimeParams.session,
                    publishOwnerRuntimeFacts: publishOwnerRuntimeFactsAfterOpen,
                    requireTurnPublication: liveTeamCredentialOpen?.deliveryMode === 'brokered',
                    transcriptIdentity: {
                        session: hostRuntimeParams.session,
                        readProviderSessionId: () => operations ? operations.readSessionIdentity().sessionId : resumeId,
                        readCodec: () => runtime?.sessions?.transcriptIdentity ?? null,
                    },
                    accountSettings: hostRuntimeParams.accountSettings ?? {},
                    get agentEnvironment() { return hostRuntimeParams.agentEnvironment; },
                    profileId: readSessionPresetIdFromMetadata(hostRuntimeParams.metadata) ?? null,
                    promptPlan: hostRuntimeParams.resolveFreshSessionSystemPrompt,
                    sessionMachineId: hostRuntimeParams.machineId,
                    memoryRecallGuidanceEnabled: hostRuntimeParams.memoryRecallGuidanceEnabled,
                    ...(terminalHostScope ? { terminalHost: terminalHostScope.service } : {}),
                    followSource: async (request) => {
                        assertGenerationCurrent();
                        if (!terminalTranscriptFollowService) {
                            throw new HostTerminalTranscriptFollowAdmissionError('plugin_external_follow_unavailable', 'bind', false);
                        }
                        await hostRuntimeParams.waitForProviderSessionIdPublication?.(request.providerSessionId, signal);
                        const result = await terminalTranscriptFollowService.bindProviderSession({
                            agentId: identity.agentId,
                            providerSessionId: request.providerSessionId,
                            replay: request.replay,
                            runtimeOwnsLiveToolEvents: request.runtimeOwnsLiveToolEvents,
                            signal,
                        });
                        if (result.status === 'unavailable') {
                            throw new HostTerminalTranscriptFollowAdmissionError(result.code, 'bind', result.retryable);
                        }
                        let active = true;
                        void result.binding.failure.then((error) => {
                            if (!active) return;
                            logger.warn('[NativeAgentSession] source transcript follow failed', { error });
                        });
                        return { failure: result.binding.failure, dispose: async () => {
                            // Releasing an old provider binding may cancel a pending publication.
                            // Its late cancellation must not retire the still-current runtime.
                            active = false;
                            await result.binding.dispose();
                        } };
                    },
                    ...(nativeHome ? { nativeHome } : {}),
                    publications: publications.services,
                    readToolExecutionCapability: () => runtime?.toolExecution?.capability ?? null,
                    beforeToolExecution: toolName => beforeToolExecution?.(toolName),
                    toolsDelivery: resolveAgentToolsDelivery(identity.agentId, params.agent.catalogEntry ?? null),
                    subagents: readAgentSessionSubagentObservationPublisher(services),
                }), nativeLaunch,
                // Read before the Session's first Agent launch consumes the hand-off.
                ...(hasSessionHolderAdoptToken() ? { adoptsHeldAgent: true as const }
                    // A new Session started under remote control gets its first prompt through
                    // this host (the same starting-mode rule as its startup presentation).
                    : openIntent.kind === 'create' && startingMode === 'remote'
                        ? { startsRemote: true as const } : {}) });
            const acpToolNormalizationSource = {
                protocol: 'acp' as const,
                agent: { pluginId: identity.pluginId, localId: contributionId },
            };
            const acpReplaySession = bindAcpReplaySessionToolSource({
                session: hostRuntimeParams.session,
                source: acpToolNormalizationSource,
            });
            const workState = createNativeAgentSessionWorkStateService({
                session: hostRuntimeParams.session,
                pluginId: identity.pluginId,
                contributionId,
                agentId: params.agent.id,
                occurrenceId: identity.occurrenceId,
                declarations: [
                    ...(readAgentSessionCapabilities(params.agent.richDefinition?.definition)?.workStateSources ?? []),
                    { id: 'acp-plan', itemKinds: ['todo'] },
                ],
                isCurrent: identity.isCurrent,
                readOwnerRuntimeFactsPublisher: () => publishOwnerRuntimeFactsAfterOpen,
                ...(hostRuntimeParams.recordRuntimeLimitMeasurement
                    ? { recordRuntimeLimitMeasurement: hostRuntimeParams.recordRuntimeLimitMeasurement }
                    : {}),
            });
            const context = composeNativeAgentSessionRuntimeContext({
                identity,
                contributionId,
                invokedAtMs,
                sessionId,
                sessionServices: nativeHostSessionServices,
                signal,
                services,
                ui: createPluginInvocationPresentation({
                    currentSession: currentSessionUi,
                    signal,
                    isOccurrenceCurrent: identity.isCurrent,
                    ...(identity.immutableGenerationId
                        ? {
                            presentationOwner: createHostSessionPresentationOwner({
                                pluginId: identity.pluginId,
                                contributionId,
                                generationId: identity.immutableGenerationId,
                                invocationId: runtimeIncarnationId,
                            }),
                        }
                        : {}),
                }),
                protocols: createPublicAcpRuntimeProtocols({
                    onSessionOpening: () => hostRuntimeParams.onToolNormalizationSource?.(acpToolNormalizationSource),
                    nativeLaunch,
                    pluginId: identity.pluginId,
                    agentId: identity.agentId,
                    signal,
                    isCurrent: identity.isCurrent,
                    services,
                    interactions: currentSessionUi.interactions,
                    transcripts: nativeHostSessionServices.transcripts,
                    resolveMemberTranscriptFilesystem: async () => hostRuntimeParams.memberTranscriptFilesystem,
                    planWorkState: () => workState.publisher('acp-plan'),
                    titleSession: hostRuntimeParams.session,
                    media: currentSessionHandle.media,
                    models: publications.services.models,
                    modes: publications.services.modes,
                    ...(transformAgentChildLaunchEnvironment
                        ? { transformAgentChildLaunchEnvironment }
                        : {}),
                    ...(params.transformAgentRequest
                        ? {
                            transformAgentRequest: async (payload, options) =>
                                await params.transformAgentRequest!({
                                    sessionId,
                                    payload,
                                    signal: options.signal,
                                }),
                        }
                        : {}),
                    sidechainSession: acpReplaySession,
                    ...(openIntent.kind === 'resume' && openIntent.importHistory
                        ? { resumeHistorySession: acpReplaySession }
                        : {}),
                    ...(params.resolveAcpHostLaunch
                        ? { resolveHostLaunch: params.resolveAcpHostLaunch }
                        : {}),
                    readOnlyPermissionModeConfigOptionId: params.readOnlyPermissionModeConfigOptionId,
                    ...(params.acpRuntimeDefinition
                        ? { runtimeDefinition: params.acpRuntimeDefinition }
                        : {}),
                    ...(params.acpSessionConfigurationDefaults
                        ? { configurationDefaults: params.acpSessionConfigurationDefaults }
                        : {}),
                }),
                workState,
            });
            recordOpenPhase('native_context');
            const mcpServers = await resolveAgentSessionMcpLaunchConfigs(hostRuntimeParams.mcpServers, openInputs.configuration, signal,
                hostRuntimeParams.resolveMcpToolNaming);
            recordOpenPhase('mcp_launch', {
                sdkMcpServers: Object.keys(mcpServers ?? {}).map(wireName => ({
                    wireName, serverId: hostRuntimeParams.mcpServerIdentities?.[wireName]?.serverId,
                })),
            });
            const agentSkills = resolveSessionAgentSkills(hostRuntimeParams.skills);
            const mcpToolPolicy = admittedPermissionMode === undefined
                ? hostRuntimeParams.mcpToolPolicy
                : hostRuntimeParams.resolveMcpToolPolicy?.(admittedPermissionMode) ?? hostRuntimeParams.mcpToolPolicy;
            const buildOpenRequest = (): AgentSessionOpenRequest =>
                nativeForkSource
                    ? Object.freeze({
                        kind: 'fork',
                        sessionId,
                        cwd: agentCwd,
                        source: nativeForkSource,
                        ...openInputs,
                        ...(mcpServers ? { mcpServers } : {}),
                        ...(mcpToolPolicy ? { mcpToolPolicy } : {}),
                        ...(hostRuntimeParams.mcpServersStrictMode !== undefined ? { mcpServersStrictMode: hostRuntimeParams.mcpServersStrictMode } : {}),
                        ...(agentSkills ? { skills: agentSkills } : {}),
                    })
                    : resumeId
                    ? Object.freeze({
                        kind: 'resume',
                        sessionId,
                        cwd: agentCwd,
                        providerSessionId: resumeId,
                        ...(strictNativeResumeIdentity
                            ? { strictNativeResumeIdentity: true }
                            : {}),
                        ...openInputs,
                        ...(startupInstructions ? { startupInstructions } : {}),
                        ...(mcpServers ? { mcpServers } : {}),
                        ...(mcpToolPolicy ? { mcpToolPolicy } : {}),
                        ...(hostRuntimeParams.mcpServersStrictMode !== undefined ? { mcpServersStrictMode: hostRuntimeParams.mcpServersStrictMode } : {}),
                        ...(agentSkills ? { skills: agentSkills } : {}),
                    })
                    : Object.freeze({
                        kind: 'create',
                        sessionId,
                        cwd: agentCwd,
                        ...openInputs,
                        ...(startupInstructions ? { startupInstructions } : {}),
                        ...(mcpServers ? { mcpServers } : {}),
                        ...(mcpToolPolicy ? { mcpToolPolicy } : {}),
                        ...(hostRuntimeParams.mcpServersStrictMode !== undefined ? { mcpServersStrictMode: hostRuntimeParams.mcpServersStrictMode } : {}),
                        ...(agentSkills ? { skills: agentSkills } : {}),
                    });
            let sessions: NonNullable<AgentRuntime['sessions']> | undefined;
            let openRequest: AgentSessionOpenRequest | undefined;
            let startupModeAdmission: Readonly<{ dispose(): void | Promise<void> }> | null = null;
            let startupModeRefusal: SessionStartupInputRefusalError | null = null;
            const cleanUpAfterOpen = async (
                stage: 'runtime_scope' | 'mode_subscription' | 'session',
                dispose: () => void | Promise<void>,
            ): Promise<void> => {
                try {
                    await dispose();
                } catch {
                    logger.warn('[NativeAgentSession] Session startup cleanup failed', { sessionId, stage });
                }
            };
            const attestOpenOutcome = async (
                phase: 'prepare' | 'commit' | 'refused',
                outcome?: Readonly<{
                    providerSessionId?: string;
                    openedRuntimeDescriptor?: NonNullable<AgentSessionOpenRequest['runtimeDescriptorV1']>;
                    awaitProviderSessionIdPersistence?: true;
                    nativeExternalTranscriptSource?: NativeTranscriptSource;
                    ownerRuntimeFacts?: import('@/agent/runtime/identity/metadata/ownerRuntimeFacts').SessionOwnerRuntimeFacts;
                }>,
            ) => {
                if (!openRequest) throw new Error('Native Session open request unavailable');
                return await params.attestSessionOpen?.({
                    phase,
                    request: openRequest,
                    ...outcome,
                    providerSessionId: openRequest.kind === 'resume' ? openRequest.providerSessionId : outcome?.providerSessionId ?? null,
                    signal,
                });
            };
            const sanitizeOpenFailure = async (error: unknown) => {
                originalConstructionFailure ??= error;
                try {
                    if (error instanceof SessionStartupInputRefusalError) await attestOpenOutcome('refused');
                } catch (attestationError) {
                    // A refused marker write cannot bypass construction cleanup or claim native open.
                    return sanitizeBoundaryError(attestationError);
                }
                return sanitizeBoundaryError(error);
            };
            try {
                if (resolvedLateLaunchSecretValues.length > 0) {
                    lateDiagnosticRedaction = beginLateLaunchSecretRedaction(resolvedLateLaunchSecretValues);
                }
                assertGenerationCurrent();
                sessions = runtime.sessions;
                if (!sessions) {
                    throw new Error(
                        `Agent runtime '${identity.agentId}' does not support host sessions`,
                    );
                }
                const sessionFactory = sessions;
                if (params.createRuntime) {
                    const diagnostics: Parameters<
                        typeof resolveBackendExecutionSurfacesFromNativeAgentRuntime
                    >[0]['diagnostics'] = [];
                    const declaredSurfaceFamilies = new Set<
                        'terminalRuntime'
                    >();
                    if (
                        params.agent.richDefinition?.definition
                            .capabilities.surfaces?.includes('terminal')
                    ) {
                        declaredSurfaceFamilies.add('terminalRuntime');
                    }
                    const localRuntimeSurfaces =
                        resolveBackendExecutionSurfacesFromNativeAgentRuntime({
                            backend: params.backend,
                            runtime,
                            hostExecutionSurfaces: params.executionSurfaces,
                            agentId: identity.agentId,
                            isCurrent: identity.isCurrent,
                            declaredAgentSurfaceFamilies:
                                declaredSurfaceFamilies,
                            diagnostics,
                        });
                    runtimeExecutionSurfaces = {
                        ...params.executionSurfaces,
                        terminalRuntime:
                            localRuntimeSurfaces.terminalRuntime,
                        resolveTerminalPresentation:
                            localRuntimeSurfaces.resolveTerminalPresentation,
                    };
                }
                openRequest = buildOpenRequest();
                // Observe without interrupting open: accepted current-mode facts
                // may arrive after inventory, and producer cleanup may unbind it.
                startupModeAdmission = publications.modesSource.subscribe((snapshot) => {
                    if (snapshot.modes === null && !snapshot.currentModeId) return;
                    try {
                        assertNativeAgentSessionModeAvailable(openInputs.configuration, publications);
                        startupModeRefusal = null;
                    } catch (error) {
                        if (!(error instanceof SessionStartupInputRefusalError)) throw error;
                        startupModeRefusal = error;
                    }
                });
                if (openRequest.configuration?.workspaceWrites === 'deny' && !supportsAgentWorkspaceWriteDenial(sessionCapabilities)) {
                    throw Object.assign(new Error('Agent cannot enforce the role workspace-write policy'), { code: 'role_policy_unenforceable' });
                }
                const continuationDeclaration =
                    sessionCapabilities.continuationVerification;
                if (
                    openRequest.kind !== 'create'
                    && continuationDeclaration?.intents.includes(openRequest.kind)
                ) {
                    const continuationProviderSessionId = openRequest.kind === 'resume'
                        ? openRequest.providerSessionId
                        : openRequest.source.providerSessionId;
                    const continuationContext =
                        createNativeAgentSessionControlContext({
                            context,
                            cwd: agentCwd,
                            activity: 'inactive',
                            connectedAccounts:
                                openRequest.connectedAccounts ?? [],
                            providerSessionId: continuationProviderSessionId,
                            launchEnvironment: openRequest.launchEnvironment,
                        });
                    const result = sessions.continuation
                        ? await sessions.continuation.verify(
                            openRequest,
                            continuationContext,
                            { signal },
                        )
                        : {
                            status: 'unavailable' as const,
                            diagnostic: {
                                code: 'agent_session_continuation_control_unavailable',
                                severity: 'error' as const,
                            },
                        };
                    if (result.status !== 'reachable') {
                        if (
                            continuationDeclaration.requirement
                            === 'required'
                        ) {
                            throw createAgentSessionContinuationUnreachableError(result.diagnostic);
                        }
                        logger.warn(
                            '[NativeAgentSession] advisory continuation verification did not confirm reachability',
                            {
                                code: result.diagnostic.code,
                                sessionId,
                                intent: openRequest.kind,
                            },
                        );
                    }
                }
                assertGenerationCurrent();
                const cancelStalePluginRequests =
                    hostRuntimeParams.permissionHandler.cancelByPlugin;
                if (typeof cancelStalePluginRequests === 'function') {
                    await cancelStalePluginRequests.call(
                        hostRuntimeParams.permissionHandler,
                        identity.pluginId,
                        'agent_runtime_replaced',
                    );
                }
                assertGenerationCurrent();
                await attestOpenOutcome('prepare');
                assertGenerationCurrent();
                // Native history can publish during open. Ordinary Cloud resume
                // reconciles history on first demand, when the observer can read
                // aliases committed to an existing row after open.
                if (openRequest?.kind === 'resume' && fetchCommittedTranscriptLocalIdBaseline
                    && (openRequest.runtimeDescriptorV1?.agent.source !== 'cloud'
                        || (openIntent.kind === 'resume' && openIntent.importHistory))) {
                    await fetchCommittedTranscriptLocalIdBaseline.call(hostRuntimeParams.session, { signal });
                }
                const openNativeSession = async (): Promise<AgentSessionRuntime> => {
                    const request = openRequest;
                    if (!request) throw new Error('Native Session open request unavailable');
                    // The startup-instructions fallback is a distinct open attempt.
                    startupModeRefusal = null;
                    try {
                        const opened = await openNativeAgentSessionUntilAbort(() => {
                            if (canApplyNativeStartup) hostRuntimeParams.resolveFreshSessionSystemPrompt?.assertPreparedPlanCurrent?.();
                            return sessionFactory.open(nativeOpenFacts ? Object.freeze({ ...request, ...nativeOpenFacts }) : request, context);
                        }, signal);
                        nativeOpenCompleted = true;
                        return opened;
                    } catch (error) {
                        if (startupModeRefusal && isPluginError(error)
                            && error.code === 'native_agent_session_mode_unavailable') throw startupModeRefusal;
                        throw error;
                    }
                };
                try {
                    recordOpenPhase('open_preparation');
                    session = await openNativeSession();
                    recordOpenPhase('factory_open');
                } catch (error) {
                    if (!startupInstructions || !isPluginError(error)
                        || error.code !== 'agent_session_startup_instructions_unsupported') throw error;
                    // The native transport refuses before effects. Retry only this same open,
                    // leaving the complete plan to the host's ordinary prefix delivery owner.
                    startupInstructions = null;
                    nativeStartupInstructionsSupported = false;
                    openRequest = buildOpenRequest();
                    assertGenerationCurrent();
                    await attestOpenOutcome('prepare');
                    recordOpenPhase('startup_fallback_preparation');
                    session = await openNativeSession();
                    recordOpenPhase('factory_open_fallback');
                }
            } catch (error) {
                const boundaryError = await sanitizeOpenFailure(error);
                ownedAbortController.abort(boundaryError);
                await cleanUpAfterOpen('runtime_scope', cleanupRuntimeScope);
                throw boundaryError;
            } finally {
                const admission = startupModeAdmission;
                if (admission) await cleanUpAfterOpen('mode_subscription', () => admission.dispose());
            }
            const protectedRunner = readProtectedSessionDataKeyScope(params.sessionInput.credentials)
                ?.requesterSession?.sessionId === sessionId;
            const daemonOpenIdentityPublication: DaemonOpenIdentityPublication | undefined = protectedRunner && params.attestSessionOpen
                ? (openRequest.kind === 'create' ? 'create' : 'descriptor')
                : undefined;
            const admittedOpenedDescriptor = daemonOpenIdentityPublication
                ? readRuntimeDescriptorV1ForAgent(session.runtimeDescriptorV1, identity.agentId)
                : null;
            const openedRuntimeDescriptor = admittedOpenedDescriptor
                ? projectRuntimeDescriptorForAgentSurface(admittedOpenedDescriptor)
                : undefined;
            const commitOpen = async () => {
                assertGenerationCurrent();
                await attestOpenOutcome('commit', openedRuntimeDescriptor ? { openedRuntimeDescriptor } : undefined);
                recordOpenPhase('open_attestation');
            };
            if (daemonOpenIdentityPublication === 'create') {
                const observeExternalIdentity = observeProviderSessionId;
                const describeAddress = session.describeExternalTranscriptSource?.bind(session);
                type ReportedIdentity = Readonly<{ providerSessionId: string; nativeExternalTranscriptSource?: NativeTranscriptSource }>;
                const attestProviderIdentity = async (identity: ReportedIdentity) => {
                    assertGenerationCurrent();
                    await attestOpenOutcome('commit', { ...identity, awaitProviderSessionIdPersistence: true });
                };
                let reportedIdentity: ReportedIdentity | null = null;
                observeProviderSessionId = (providerSessionId, nativeSessionLogPath) => {
                    observeExternalIdentity?.(providerSessionId, nativeSessionLogPath);
                    if (reportedIdentity && reportedIdentity.providerSessionId !== providerSessionId) return;
                    const nativeExternalTranscriptSource = describeAddress?.({ providerSessionId, nativeSessionLogPath });
                    // Some Agents learn the conversation's address only after its ID.
                    if (reportedIdentity && (!nativeExternalTranscriptSource
                        || isDeepStrictEqual(reportedIdentity.nativeExternalTranscriptSource, nativeExternalTranscriptSource))) return;
                    const previous = reportedIdentity;
                    const next: ReportedIdentity = { providerSessionId,
                        ...(nativeExternalTranscriptSource ? { nativeExternalTranscriptSource } : {}) };
                    reportedIdentity = next;
                    // The native runtime can announce its identity after open.
                    // Give the daemon that fact under the existing runner attestation.
                    const result = attestProviderIdentity(next).then(() => ({ ok: true as const }));
                    hostRuntimeParams.observeDaemonIdentityPublication?.({ providerSessionId, result });
                    void result.catch(() => {
                        if (reportedIdentity === next) reportedIdentity = previous;
                        logger.warn('[NativeAgentSession] Protected native identity attestation failed', { sessionId });
                    });
                };
            }
            const deferForkAttestation = openRequest.kind === 'fork' && params.attestSessionOpen
                ? hostRuntimeParams.deferNativeForkOpenAttestation : undefined;
            deferredForkAttestation = deferForkAttestation && daemonOpenIdentityPublication
                ? Promise.withResolvers<boolean>() : undefined;
            let cancellation: NativeAgentSessionCancellation;
            let configuration: NativeAgentSessionConfiguration;
            let compaction: NativeAgentSessionCompaction;
            let nativeGoals: AgentSessionGoalControl | undefined;
            try {
                assertGenerationCurrent();
                assertNativeAgentSessionModeAvailable(openInputs.configuration, publications);
                nativeGoals = resolveNativeAgentSessionGoals(session, sessionCapabilities, sessions.goals);
                if (deferForkAttestation) {
                    const forkAttestation = deferredForkAttestation;
                    deferForkAttestation(forkAttestation ? async () => {
                        try {
                            await commitOpen();
                            forkAttestation.resolve(true);
                        } finally {
                            forkAttestation.resolve(false);
                        }
                    } : commitOpen);
                    if (forkAttestation) {
                        const abort = addAbortListener(signal, () => forkAttestation.resolve(false));
                        void forkAttestation.promise.then(() => abort[Symbol.dispose]());
                    }
                } else {
                    await commitOpen();
                }
                cancellation = resolveNativeAgentSessionCancellation(
                    identity.agentId,
                    sessionCapabilities,
                    session,
                );
                configuration = resolveNativeAgentSessionConfiguration(
                    identity.agentId,
                    sessionCapabilities,
                    session,
                );
                compaction = resolveNativeAgentSessionCompaction(
                    identity.agentId,
                    sessionCapabilities,
                    session,
                );
            } catch (error) {
                const boundaryError = await sanitizeOpenFailure(error);
                await cleanUpAfterOpen('session', () => session.dispose('runtime_recovery'));
                await cleanUpAfterOpen('runtime_scope', cleanupRuntimeScope);
                throw boundaryError;
            }
            const rollbackControl = resolveAgentSessionRollbackControl(
                session.conversationRollback, sessionCapabilities.conversationRollback,
            );
            const enqueueSessionTurnMutation = hostRuntimeParams.session.enqueueSessionTurnMutation?.bind(hostRuntimeParams.session);
            const retainedTurns = resumeId && rollbackControl
                ? (await hostRuntimeParams.session.readSessionTurnsProjection().catch(() => null))?.turns ?? []
                : [];
            // A rewind whose range was not recorded is rebuilt from the turn marks on reopen.
            const recoveredRanges = recoverNativeSessionRollbackRanges(retainedTurns);
            if (recoveredRanges.length > 0) {
                const recorded = hostRuntimeParams.session.getMetadataSnapshot();
                if (!recorded || appendSessionRollbackRanges(recorded, recoveredRanges) !== recorded) {
                    await publishSessionRollbackRanges(recoveredRanges).catch((error) => {
                        logger.debug('[NativeAgentSession] failed to recover conversation rollback range metadata', error);
                    });
                }
            }
            const persistedRollbackTurns = retainedTurns.flatMap((turn) => (
                turn.rollback?.state !== 'rolled_back' && turn.status !== 'in_progress'
                    ? [Object.freeze({
                        turnId: turn.turnId,
                        userMessageSeq: turn.transcriptAnchors?.startUserMessageSeq ?? null,
                        rollbackEligible: turn.rollback?.state === 'eligible'
                            && turn.rollback.providerCheckpoint !== undefined
                            && typeof turn.transcriptAnchors?.startUserMessageSeq === 'number',
                        ...(turn.rollback?.providerCheckpoint !== undefined
                            ? { providerCheckpoint: turn.rollback.providerCheckpoint }
                            : {}),
                    })]
                    : []
            ));
            recordOpenPhase('resume_projection');
            let disposeOnScopeAbort: (() => void) | null = null;
            const toolExecutionCapability = runtime.toolExecution?.capability;
            // Project only the custody actually accepted by this open. Missing
            // legacy Team identity is unavailable, not proof of native routing.
            const parsedAppliedTeamCredentialModel = liveTeamCredentialOpen === null
                ? null
                : TeamCredentialProviderModelSelectionV1Schema.safeParse({
                    kind: 'team_credential_provider_model',
                    ...liveTeamCredentialOpen,
                });
            const appliedTeamCredentialModel = parsedAppliedTeamCredentialModel === null
                ? null
                : parsedAppliedTeamCredentialModel.success ? Object.freeze(parsedAppliedTeamCredentialModel.data) : undefined;
            const openedWithoutConnectedServices = (openRequest.connectedAccounts?.length ?? 0) === 0;
            operations = createNativeAgentSessionOperations(
                session,
                sessionId,
                async () => {
                    if (disposeOnScopeAbort) {
                        signal.removeEventListener('abort', disposeOnScopeAbort);
                    }
                    const failures: unknown[] = [];
                    try {
                        await cleanupRuntimeScope();
                    } catch (error) {
                        failures.push(error);
                    }
                    try {
                        await params.retireRuntimeSource?.();
                    } catch (error) {
                        failures.push(error);
                    }
                    if (failures.length === 1) throw failures[0];
                    if (failures.length > 1) {
                        throw new AggregateError(
                            failures,
                            'Failed to dispose native Agent session runtime scope',
                        );
                    }
                },
                resumeId ?? undefined,
                {
                    provider: identity.agentId,
                    captureRequestAttribution: turnId => {
                        if (openRequest.providerBinding && 'connectionId' in openRequest.providerBinding && openRequest.providerBinding.connectionId) {
                            return UsageRequestAttributionSchema.parse({ v: 1, turnId, source: {
                                kind: 'provider', providerConnectionId: openRequest.providerBinding.connectionId,
                                providerId: (resolvedLateProviderBindingHandoff ?? launchHandoff)
                                    ?.sessionBindingMetadata?.contributionKey ?? null,
                            } });
                        }
                        if (!openRequest.providerBinding && appliedTeamCredentialModel === null && openedWithoutConnectedServices) {
                            return { v: 1, turnId, source: { kind: 'native', connectedAccount: null } };
                        }
                        // Native response evidence has priority. The dispatch owner
                        // below may capture service-classified materialized credentials.
                        return undefined;
                    },
                    ...(boundExternalSessionSource ? { boundNativeSessionId: boundExternalSessionSource.remoteSessionId } : {}),
                    resolveAccountingWitness,
                    publish: (input) => hostRuntimeParams.session.publishUsageObservation(input),
                },
                openInputs.configuration,
                () => ownedAbortController.abort(),
                {
                    readAppliedTeamCredentialModel: () => appliedTeamCredentialModel,
                    ...(observeProviderSessionId ? { observeProviderSessionId } : {}),
                    ...(daemonOpenIdentityPublication === 'create' ? { observeProviderSessionIdOnStartup: true } : {}),
                    scmCommandRunner: params.scmCommandRunner,
                    ...(params.scmCheckpointPhaseRunner ? { scmCheckpointPhaseRunner: params.scmCheckpointPhaseRunner } : {}),
                    ...(params.managedProviderRunServices ? { managedProviderRunServices: params.managedProviderRunServices } : {}),
                    openedWithoutConnectedServices: () => openedWithoutConnectedServices,
                    providerBinding: openRequest.providerBinding,
                    projectModelId: modelId => openRequest.providerBinding && modelId === openRequest.providerBinding.model.id
                        ? modelSelection?.ref.modelId ?? modelId : modelId,
                    ...(params.prepareTeamCredentialProviderBinding
                        ? {
                            prepareRunTeamCredentialProviderBinding: async (request: Readonly<{
                                runId: string;
                                agentId: string;
                                resourceId: string;
                                modelId: string;
                                selection?: import('@happier-dev/protocol').TeamCredentialProviderModelSelectionV1;
                            }>) => {
                                if (!request.runId.trim() || context.signal.aborted) return null;
                                const explicitSelection = request.selection;
                                const inherited = explicitSelection ? null : liveTeamCredentialOpen;
                                if (!explicitSelection) {
                                    // The request names the Session's current accepted
                                    // Team selection. An inheriting Run consumes the live
                                    // custody (§2.3); when a live parent edit made the two
                                    // disagree, the parent awaits its restart and the Run
                                    // is refused typed, never launched natively
                                    // (`02-…` §11.6, §11.8).
                                    if (
                                        !inherited
                                        || inherited.resourceId !== request.resourceId
                                        || inherited.modelId !== request.modelId
                                    ) {
                                        const changed = createProviderErrorV1('provider_binding_changed', {});
                                        throw Object.assign(new Error(changed.code), { code: changed.code });
                                    }
                                    // Direct custody is material delivered to this
                                    // Session's own Agent; the Run owner attests only
                                    // a Run's OWN direct selection, so an inheriting
                                    // Run cannot consume it. That is a typed
                                    // operation-local incompatibility (`02-…` §11.8),
                                    // never a native launch: the Run selects its own
                                    // credential instead.
                                    if (inherited.deliveryMode !== 'brokered') {
                                        const unavailable = createProviderErrorV1(
                                            'provider_run_credential_selection_required',
                                            {},
                                        );
                                        throw Object.assign(new Error(unavailable.code), { code: unavailable.code });
                                    }
                                }
                                const resourceId = explicitSelection?.resourceId ?? inherited!.resourceId;
                                const expectedResourceRevision = explicitSelection?.expectedResourceRevision
                                    ?? inherited!.expectedResourceRevision;
                                const agentTargetKey = explicitSelection?.agentTargetKey
                                    ?? inherited!.agentTargetKey;
                                const modelId = explicitSelection?.modelId ?? inherited!.modelId;
                                const prepared = await params.prepareTeamCredentialProviderBinding!({
                                    sessionId,
                                    resourceId,
                                    expectedResourceRevision,
                                    agentTargetKey,
                                    modelId,
                                    consumer: { kind: 'execution_run', executionRunId: request.runId },
                                    // The Run's own Agent, which need not be this Session's.
                                    executionRunAgentId: request.agentId,
                                    // A Run's own selection is its own binding (`PLAN.md`
                                    // §2.3); it never borrows or rewrites the parent's.
                                    ...(explicitSelection
                                        ? {
                                            executionRunSelection: {
                                                teamId: explicitSelection.teamId,
                                                deliveryMode: explicitSelection.deliveryMode,
                                            },
                                        }
                                        : {}),
                                    signal: context.signal,
                                });
                                if (!prepared.cleanup) {
                                    throw new Error('Execution Run Team credential binding cleanup is unavailable');
                                }
                                return { ...prepared, cleanup: prepared.cleanup };
                            },
                        }
                        : {}),
                    readExecutionRunRolePolicy: request => decideExecutionRunRolePolicy({
                        ...request, hasParentSessionCustody: false,
                        agentExposesSessionRuntime: Boolean(runtime.sessions),
                        agentExposesDetachedConversation: typeof runtime.sessions?.executionRunContextV1?.openConversation === 'function',
                        sessionCapabilities: sessionCapabilities ?? null,
                        executionRunCapabilities: readAgentExecutionRunCapabilities(params.agent.richDefinition?.definition),
                    }),
                    ...(nativeGoals ? { goals: nativeGoals } : {}),
                    prepareNativeGoalOwner: hostRuntimeParams.prepareNativeGoalOwner,
                    ...(sessions.catalog ? { catalog: sessions.catalog } : {}),
                    ...(sessions.usageLimitRecovery
                        ? { usageLimitRecovery: sessions.usageLimitRecovery }
                        : {}),
                    context,
                    ...(openRequest.runtimeDescriptorV1?.agent.source === 'cloud' ? {
                        cloudTranscriptProjection: {
                            session: hostRuntimeParams.session, provider: identity.agentId,
                            ...(fetchCommittedTranscriptLocalIdBaseline ? {
                                loadCommittedLocalIds: fetchCommittedTranscriptLocalIdBaseline.bind(hostRuntimeParams.session),
                            } : {}),
                        },
                    } : {}),
                    cwd: agentCwd,
                    getWorkspaceWrites: hostRuntimeParams.getWorkspaceWrites,
                    resolveMcpToolPolicy: hostRuntimeParams.resolveMcpToolPolicy,
                    get connectedAccounts() { return openRequest.connectedAccounts ?? []; },
                    get launchEnvironment() { return openRequest.launchEnvironment; },
                        capabilities: sessionCapabilities,
                        rollback: rollbackControl,
                        cancellation,
                        configuration,
                        compaction,
                    },
                publications,
                persistedRollbackTurns,
                {
                    onTurnTerminal: async (
                        event,
                    ) => {
                        try {
                            await hostRuntimeParams.permissionHandler.cancelByPluginTurn(
                                identity.pluginId,
                                event.turnId,
                                `agent_${event.kind}`,
                            );
                        } catch (error) {
                            ownedAbortController.abort(error);
                            throw error;
                        }
                    },
                    ...(hostRuntimeParams.session.subscribePendingProviderInputRetirement
                        ? {
                            subscribePendingProviderInputRetirement: (listener) => (
                                hostRuntimeParams.session.subscribePendingProviderInputRetirement!(listener)
                            ),
                        }
                        : {}),
                    ...(hostRuntimeParams.session.subscribeCommittedUserMessageSeq
                        ? {
                            subscribeCommittedUserMessageSeq: (listener) => (
                                hostRuntimeParams.session.subscribeCommittedUserMessageSeq!(listener)
                            ),
                        }
                        : {}),
                    ...(hostRuntimeParams.session.getCommittedUserMessageSeq
                        ? {
                            getCommittedUserMessageSeq: (localId) => (
                                hostRuntimeParams.session.getCommittedUserMessageSeq!(localId)
                            ),
                        }
                        : {}),
                    getLastObservedMessageSeq: () => hostRuntimeParams.session.getLastObservedMessageSeq(),
                    updateMetadata: (updater) => hostRuntimeParams.session.updateMetadata(updater),
                    canWriteOwnerMetadata: hostRuntimeParams.session.canWriteOwnerMetadata?.bind(hostRuntimeParams.session),
                    hasOwnerMetadataAuthority: hostRuntimeParams.session.hasOwnerMetadataAuthority?.bind(hostRuntimeParams.session),
                    publishOwnerRuntimeFacts: publishOwnerRuntimeFactsAfterOpen,
                    publishRollbackRanges: publishSessionRollbackRanges,
                    // Without the turn store the rewind can't record its marks, so it reports the range as not recorded.
                    onRollbackApplied: enqueueSessionTurnMutation
                        ? input => enqueueSessionTurnMutation({
                            v: 1,
                            sessionId,
                            mutationId: `native-rollback-applied-${randomUUID()}`,
                            observedAt: input.observedAtMs,
                            agentId: identity.agentId,
                            action: 'mark_rolled_back',
                            turnId: input.turnId,
                            restoredToTurnId: input.restoredToTurnId,
                            ...(input.agentTurnId ? { agentTurnId: input.agentTurnId } : {}),
                            ...(typeof input.agentRollbackOrdinal === 'number'
                                ? { agentRollbackOrdinal: input.agentRollbackOrdinal }
                                : {}),
                        })
                        : undefined,
                },
                sanitizeBoundaryError,
                params.authorizeNewTurn,
                (reader) => {
                    readActiveTurnAdmissionWitness = () => {
                        const witness = reader();
                        return witness
                            ? {
                                ...witness,
                                callerPermissionMode:
                                    hostRuntimeParams.getPermissionMode(),
                            }
                            : null;
                    };
                },
                toolExecutionCapability
                    ? {
                        capability: toolExecutionCapability,
                        observeAfter: async (request) => {
                            await sessionHostServices.toolExecution.observeAfter({
                                capability: toolExecutionCapability,
                                ...request,
                            });
                        },
                    }
                    : undefined,
                runtimeIncarnationId,
            );
            disposeOnScopeAbort = () => {
                void operations.resetOrDisposeRuntime('runtime_recovery').catch(() => {
                    // Retirement is already authoritative; disposal failure cannot revive this runtime.
                });
            };
            if (signal.aborted) {
                const boundaryError = sanitizeBoundaryError(signal.reason);
                await operations.resetOrDisposeRuntime('runtime_recovery');
                throw boundaryError;
            }
            signal.addEventListener('abort', disposeOnScopeAbort, { once: true });
            return {
                operations: {
                    ...operations,
                    ...(toolExecutionCapability === 'interceptable' ? {
                        setBeforeToolExecution: (handler: ((toolName: string) => Promise<void>) | null) => { beforeToolExecution = handler; },
                    } : {}),
                    readNativeLaunchAuthority: (kind: 'attach' | 'terminal' | 'presenter') => {
                        if (signal.aborted) return null;
                        if (kind === 'presenter') {
                            return captureAgentNativeLaunchAuthorityForHost(services.exec, 'terminal', signal, () => {
                                const material = hostRuntimeParams.mcpLaunchMaterial;
                                if (!material) return undefined;
                                // The auxiliary client borrows the native placement. Its RunAs shim
                                // must leave the primary Agent's selected files and bridge in place.
                                const { runtimeHome, nativeIdentity, memberIdentity } = material;
                                return { runtimeHome, nativeIdentity, memberIdentity, environment: {}, selectedMaterials: [] };
                            });
                        }
                        return captureAgentNativeLaunchAuthorityForHost(services.exec, kind, signal,
                            undefined, kind === 'terminal' ? nativeLaunch : undefined);
                    },
                    readActiveTurnAdmissionWitness: () => readActiveTurnAdmissionWitness(),
                    getRuntimeLifetimeSignal: () => signal,
                    readSessionStartupInstructions: () => startupInstructions,
                    readSessionStartupInstructionsSupport: () => nativeStartupInstructionsSupported,
                    ...(params.agent.richDefinition && 'skills' in params.agent.richDefinition.definition.capabilities
                        && params.agent.richDefinition.definition.capabilities.skills?.liveReload === 'supported'
                        ? { refreshSkills: async (request: Parameters<NonNullable<AgentSessionRuntime['refreshSkills']>>[0],
                            options?: Parameters<NonNullable<AgentSessionRuntime['refreshSkills']>>[1]) => {
                            assertGenerationCurrent();
                            signal.throwIfAborted();
                            if (!session.refreshSkills) throw new Error('Agent declared live skill reload without its runtime control');
                            return await session.refreshSkills(request, { signal: options?.signal
                                ? AbortSignal.any([signal, options.signal]) : signal });
                        } } : {}),
                },
                configuration: openInputs.configuration,
                ...(session.skillsDelivered !== undefined ? { skillsDelivered: session.skillsDelivered } : {}),
                ...(session.runtimeDescriptorV1
                    ? { runtimeDescriptorV1: session.runtimeDescriptorV1 }
                    : {}),
                ...(daemonOpenIdentityPublication && publishOwnerRuntimeFactsAfterOpen ? {
                    daemonOpenIdentityPublication,
                    publishOwnerRuntimeFacts: publishOwnerRuntimeFactsAfterOpen,
                } : {}),
                ...(session.runtimeCapabilities || rollbackControl || sessionCapabilities.conversationRollback === true
                    ? { runtimeCapabilities: {
                        ...session.runtimeCapabilities,
                        rollbackModes: rollbackControl?.supportedModes ?? [],
                    } }
                    : {}),
                ...(resolvedLateProviderBindingHandoff
                    ? {
                        admittedProviderBindingHandoff:
                            resolvedLateProviderBindingHandoff,
                    }
                    : {}),
            };
            } catch (error) {
                ownedAbortController.abort(error);
                await cleanupLateProviderBindingMaterialization();
                await params.retireRuntimeSource?.()
                    .catch(() => undefined);
                throw error;
            }
            } catch (error) {
                const failure = unwrapTerminalHostCreationError(originalConstructionFailure ?? error);
                const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: failure,
                    startupPhase: 'client_start' });
                // Lack of an effect acknowledgement is not proof of failed construction.
                // Generation cancellation and native-mode refusal retain their existing owners.
                if (!nativeOpenCompleted && sessionId && failureAgentCwd && !params.generationSignal?.aborted
                    && issue.code !== 'action_outcome_unknown'
                    && !(failure instanceof SessionStartupInputRefusalError)
                    && classifyNativeAgentSessionEffectBoundaryError(failure) !== 'outcome_unknown_after_dispatch') {
                    const source = openIntent.kind === 'fork' ? parseNativeAgentForkSource(openIntent.source) : null;
                    const request: AgentSessionOpenRequest | null = openIntent.kind === 'create'
                        ? { kind: 'create', sessionId, cwd: failureAgentCwd }
                        : openIntent.kind === 'resume'
                            ? { kind: 'resume', sessionId, cwd: failureAgentCwd, providerSessionId: openIntent.providerSessionId }
                            : source ? { kind: 'fork', sessionId, cwd: failureAgentCwd, source } : null;
                    const attestSessionOpen = params.attestSessionOpen;
                    if (request && attestSessionOpen) {
                        const typedCause = readSessionRuntimeFailureCause(failure, 'client_start');
                        const projectedCause = typedCause ?? projectSessionRuntimeFailureCause(failure, 'client_start', 'session.launch.client_start');
                        const actionCause = projectedCause?.actionCause;
                        const internalException = !typedCause && issue.code === 'agent_session_error'
                            && actionCause?.errorCode === null ? actionCause : undefined;
                        // Only the engine's missing-binding diagnostic can expose a fragment of
                        // the exception message. Native prose, stack traces and paths stay local.
                        let exceptionDiagnostic: string | undefined = internalException?.errorClass;
                        if (internalException && failure instanceof ReferenceError) {
                            const nativeMessage = issue.failureCause?.providerErrorMessage;
                            exceptionDiagnostic = nativeMessage && /^[$\p{ID_Start}][$\p{ID_Continue}]* is not defined$/u.test(nativeMessage)
                                ? `ReferenceError: ${redactTranscriptSecrets(nativeMessage)}` : 'ReferenceError';
                        }
                        const nativeProcessFailure = (typedCause?.code === 'agent_startup_transport_failed' && typedCause.providerErrorMessage !== undefined)
                            || failure instanceof PluginExecClientError
                            || (failure instanceof Error && 'syscall' in failure && failure.syscall === 'spawn');
                        const failureCause = issue.failureCause && {
                            ...projectedCause, ...issue.failureCause,
                            // Launch owners can supply a bounded process diagnostic as a typed cause.
                            providerErrorMessage: exceptionDiagnostic ?? (nativeProcessFailure
                                ? issue.failureCause.providerErrorMessage : undefined),
                            ...(internalException ? { actionCause: {
                                ...internalException, phase: 'session.launch.client_start', errorCode: issue.code,
                            } } : actionCause && 'reasoningEffort' in actionCause && actionCause.reasoningEffort ? { actionCause } : {}),
                        };
                        const forkRefusedBeforeEffect = request.kind === 'fork'
                            && isPluginError(failure)
                            && failure.data.effectAttempted === false;
                        const report = async () => {
                            try {
                                await attestSessionOpen({ phase: 'refused', request,
                                    providerSessionId: request.kind === 'resume' ? request.providerSessionId : null,
                                    failure: { phase: 'agent_runtime_open', code: issue.code,
                                        ...(forkRefusedBeforeEffect ? { effectAttempted: false } : {}),
                                        ...(failureCause ? { failureCause } : {}) },
                                    signal: params.generationSignal ?? new AbortController().signal });
                            } catch {
                                // Failed delivery leaves the observer uncertain; never claim a marker was recorded.
                                logger.infoFile('[NativeAgentSession] Construction failure attestation unavailable', { sessionId });
                            }
                        };
                        if (request.kind === 'create' && issue.code !== 'broker_unavailable'
                            && hostRuntimeParams.deferNativeStartupFailureAttestation) {
                            hostRuntimeParams.deferNativeStartupFailureAttestation(report);
                        } else {
                            await report();
                        }
                    }
                }
                throw error;
            }
        },
    });
    if (params.terminalHostOwner) {
        plan = { ...plan, config: { ...plan.config, initializeSession: {
            ...plan.config.initializeSession, terminalHostOwner: params.terminalHostOwner,
        } } };
    }
    if (params.prepareRuntimeSource) {
        const previous = plan.config.lifecycleHooks;
        plan = { ...plan, config: { ...plan.config, lifecycleHooks: {
            ...previous,
            onSessionInitialized: async input => {
                await previous?.onSessionInitialized?.(input);
                const signal = params.generationSignal
                    ? AbortSignal.any([input.signal, params.generationSignal]) : input.signal;
                try {
                    const environment = await prepareSessionSource(input.session.sessionId, signal);
                    signal.throwIfAborted();
                    initializedSource = { sessionId: input.session.sessionId, environment };
                    signal.addEventListener('abort', () => { initializedSource = null; }, { once: true });
                } catch (error) {
                    await params.retireRuntimeSource?.().catch(() => undefined);
                    throw error;
                }
            },
        } } };
    }
    if (params.prepareManagedProviderBinding) {
        plan = { ...plan, config: { ...plan.config, providerBindingAdmission: 'runtime' } };
    }
    if (plan.opts.startedBy === 'daemon' && plan.opts.existingSessionId
        && plan.opts.terminalRuntime?.mode === 'plain') {
        const selected = await resolveStartupPresentation({
            cwd: plan.opts.directory ?? sessionWorkingDirectory(),
            runtimeDescriptorV1: plan.opts.runtimeDescriptorV1
                ? projectRuntimeDescriptorForAgentSurface(plan.opts.runtimeDescriptorV1) : undefined,
            launchEnvironment: { values: params.sessionInput.bootstrap.environmentVariables ?? {},
                unset: params.sessionInput.bootstrap.unsetEnvironmentVariables ?? [] },
            configuration: { options: Object.fromEntries(Object.entries(params.sessionInput.runtimePreferences.configurationOptions?.overrides ?? {})
                .map(([id, option]) => [id, { value: option.value, updatedAtMs: option.updatedAt }])) },
        });
        if (selected?.retainedTerminalRecovery === 'adopt') {
            plan = { ...plan, config: { ...plan.config,
                initializeSession: { ...plan.config.initializeSession, retainedTerminalRecovery: 'adopt' } } };
        }
    }
    if (params.pluginMcpRuntimeRegistry) plan = { ...plan, config: { ...plan.config, pluginMcpRuntimeRegistry: params.pluginMcpRuntimeRegistry } };
    const createSessionRuntime = plan.config.createSessionRuntime;
    if (
        !createSessionRuntime
        || (
            !params.createRuntime
            && !params.executionSurfaces?.terminalRuntime?.launch
            && !params.executionSurfaces?.attach
        )
    ) {
        return plan;
    }
    return {
        ...plan,
        config: {
            ...plan.config,
            createSessionRuntime: async (runtimeParams) => {
                const created = await createSessionRuntime(runtimeParams);
                const runtime = created.nativeRuntime;
                if (!runtime) {
                    await created.operations.resetOrDisposeRuntime('runtime_recovery')
                        .catch(() => undefined);
                    throw new Error(
                        'Native Agent Session runtime admission requires its canonical hook runtime',
                    );
                }
                const terminalRuntime =
                    runtimeExecutionSurfaces?.terminalRuntime;
                if (!terminalRuntime?.launch) {
                    const attach = runtimeExecutionSurfaces?.attach;
                    const localControl =
                        created.runtimeCapabilities?.localControl
                        ?? getAgentLocalControlCapability(identity.agentId);
                    if (
                        !attach
                        || !isHostProviderCliAttachSurface(attach)
                        || typeof runtime.prepareTerminalPresentation !== 'function'
                        || localControl?.supported !== true
                        || localControl.attachStrategy !== 'provider_attach'
                    ) {
                        return created;
                    }
                    const terminalRequest = params.sessionInput.runtimePreferences.terminal;
                    const preference = terminalRequest?.requested ?? terminalRequest?.mode;
                    const currentTerminal = runtimeParams.currentTerminalMetadata?.terminal;
                    const currentHandle = currentTerminal ? buildActiveTerminalHostHandleFromMetadata(currentTerminal) : null;
                    let presentationAttachmentId: string | undefined;
                    const preparedOwner = !currentHandle
                        && isProviderAttachTerminalHost(preference)
                        ? createDefaultPreparedTerminalHostOwner({
                            happyHomeDir: happierConfiguration.happyHomeDir,
                            readSessionId: () => runtimeParams.session.sessionId,
                            readSessionMetadata: () => runtimeParams.session.getMetadataSnapshot(),
                            herdrRuntime: terminalRequest ?? undefined,
                        }) : null;
                    const preparedScope = preparedOwner ? createNativeAgentTerminalHostScope({
                        owner: preparedOwner.service,
                        agentId: identity.agentId,
                        signal: params.generationSignal ?? new AbortController().signal,
                        isCurrent: identity.isCurrent,
                        session: runtimeParams.session,
                        disposalIntent: { kind: 'destroy_owned_host', reason: 'session_closed' },
                        reportSessionMetadataToDaemon: params.reportSessionMetadataToDaemon ?? reportSessionToDaemonIfRunning,
                        ...(created.publishOwnerRuntimeFacts ? { publishOwnerRuntimeFacts: created.publishOwnerRuntimeFacts } : {}),
                    }) : null;
                    const hostPresentation: HostProviderCliAttachRequest['hostPresentation'] = preparedOwner && preparedScope
                        && isProviderAttachTerminalHost(preference) ? {
                        owner: { ...preparedOwner, dispose: preparedScope.service.dispose },
                        preference,
                        sessionName: preference === 'herdr' ? terminalRequest?.herdrSessionName ?? 'default'
                            : preference === 'zellij' ? terminalRequest?.zellijSessionName ?? 'happier'
                            : 'happier',
                        workingDirectory: runtimeParams.directory,
                        startupDeadline: () => Date.now() + resolveSessionStartupTimeoutMs(),
                        bindHost: async handle => {
                            await preparedScope.bindPreparedHost(handle);
                            presentationAttachmentId = handle.attachmentId;
                        },
                        waitForRetirement: (handle, signal) => waitForNativeTerminalHostRetirement(runtimeParams.session, handle, signal),
                    } : undefined;
                    const providerAttachModeBinding =
                        createNativeAgentProviderAttachModeBinding({
                            agentId: identity.agentId,
                            reportSessionMetadataToDaemon: params.reportSessionMetadataToDaemon ?? reportSessionToDaemonIfRunning,
                            ...(created.publishOwnerRuntimeFacts ? { publishOwnerRuntimeFacts: created.publishOwnerRuntimeFacts } : {}),
                            runtime,
                            attach,
                            readNativeAttachLaunchAuthority: () => runtime.readNativeLaunchAuthority?.('attach') ?? null,
                            ...(!currentHandle && (preference === 'plain' || preference === undefined)
                                && params.sessionInput.bootstrap.source === 'daemon'
                                ? { readNativePresenterLaunchAuthority: () => runtime.readNativeLaunchAuthority?.('presenter') ?? null }
                                : {}),
                            workingDirectory: runtimeParams.directory,
                            session: runtimeParams.session,
                            ...(hostPresentation ? {
                                hostPresentation,
                                disposePresentation: async () => {
                                    await preparedScope!.dispose();
                                    await preparedOwner!.disposePending();
                                },
                                readPresentationAttachmentId: () => presentationAttachmentId,
                            } : {}),
                            resolveManagedServiceAccess:
                                params.resolveProviderCliAttachManagedServiceAccess,
                            topology: localControl.topology ?? 'exclusive',
                            remoteWritable:
                                localControl.remoteWritable === true,
                            startingMode,
                            ...(params.generationSignal
                                ? { generationSignal: params.generationSignal }
                                : {}),
                        });
                    return {
                        ...created,
                        operations: providerAttachModeBinding.runtime,
                        nativeRuntime: providerAttachModeBinding.runtime,
                        terminalRemoteModeLoop:
                            providerAttachModeBinding.terminalRemoteModeLoop,
                    };
                }
                // Runtime recreation replaces the scoped importer. Local and remote terminal
                // paths delegate to that same owner rather than retaining the first scope.
                const terminalTranscriptFollowService: HostTerminalTranscriptFollowService = {
                    async bindProviderSession(request) {
                        const service = currentTerminalTranscriptFollowService;
                        if (!service) return { status: 'unavailable', code: 'plugin_external_follow_unavailable' };
                        return await service.bindProviderSession(request);
                    },
                    async releaseActiveBindings() {
                        await currentTerminalTranscriptFollowService?.releaseActiveBindings();
                    },
                };
                const terminalProjection = createTerminalRuntimeProjectionHostService({
                    session: runtimeParams.session,
                    ...(created.publishOwnerRuntimeFacts ? { publishOwnerRuntimeFacts: created.publishOwnerRuntimeFacts } : {}),
                });
                const host = createTerminalRuntimeHostOrchestration({
                    messageQueue: runtimeParams.messageQueue,
                    session: runtimeParams.session,
                    projection: terminalProjection,
                    readNativeLaunchAuthority: () => runtime.readNativeLaunchAuthority?.('terminal') ?? null,
                    ...(currentTerminalTranscriptFollowService
                        ? { transcriptFollow: terminalTranscriptFollowService }
                        : {}),
                });
                const terminalModeBinding = createNativeAgentTerminalModeBinding({
                    runtime,
                    terminal: {
                        ...terminalRuntime,
                        async launch(request: HostTerminalLaunchRequest) {
                            const prepare = runtime.prepareTerminalPresentation;
                            if (!prepare) {
                                throw new PluginError({
                                    code: 'agent_session_terminal_presentation_unsupported',
                                    message: 'The opened Agent Session does not support terminal preparation.',
                                });
                            }
                            const presentation = await prepare({
                                ...(request.configuration ? { configuration: request.configuration } : {}),
                                modelSelection: request.modelSelection,
                            });
                            if (presentation.kind !== 'terminal_launch') {
                                throw new PluginError({
                                    code: 'agent_session_terminal_presentation_unsupported',
                                    message: 'The opened Agent Session does not own an exclusive terminal launch.',
                                });
                            }
                            return await terminalRuntime.launch!({
                                ...request,
                                preparedLaunchPlan: presentation.plan,
                                ...(runtime.observeTerminalExecution
                                    ? { observeTerminalExecution: (input: Parameters<NonNullable<AgentSessionRuntime['observeTerminalExecution']>>[0]) => runtime.observeTerminalExecution!(input) }
                                    : {}),
                            });
                        },
                    },
                    agentId: identity.agentId,
                    sessionId: runtimeParams.session.sessionId,
                    directory: runtimeParams.directory,
                    readMetadata: () => (
                        runtimeParams.session.getMetadataSnapshot()
                        ?? runtimeParams.metadata
                    ),
                    configuration: created.configuration ?? undefined,
                    runWithTerminalModelSelection:
                        runtimeParams.runWithTerminalModelSelection,
                    // Declaration-derived, never inferred: the Agent's own cold
                    // `terminalFollow` opt-in makes follow admission required;
                    // a fresh identity comes from the launched native process.
                    requiresTranscriptFollow:
                        agentDeclaresExplicitTerminalFollow(params.agent),
                    ...(params.sessionInput.bootstrap.environmentVariables
                        ? { environment: params.sessionInput.bootstrap.environmentVariables }
                        : {}),
                    ...(params.sessionInput.bootstrap.unsetEnvironmentVariables
                        ? { unsetEnvironmentVariables: params.sessionInput.bootstrap.unsetEnvironmentVariables }
                        : {}),
                    ...(params.generationSignal ? { generationSignal: params.generationSignal } : {}),
                    host,
                });
                return {
                    ...created,
                    operations: terminalModeBinding.runtime,
                    nativeRuntime: terminalModeBinding.runtime,
                    async prepareStartupPresentation() {
                        const prepare = runtime.prepareTerminalPresentation;
                        if (!prepare) {
                            if (normalizeStartingMode(params.sessionInput.runtimePreferences.startingMode) === 'terminal') {
                                throw new PluginError({
                                    code: 'agent_session_terminal_presentation_unsupported',
                                    message: 'The opened Agent Session does not support terminal preparation.',
                                });
                            }
                            return { terminalRemoteModeLoop: null, ownsCurrentTerminalDisplay: false };
                        }
                        const presentation = await prepare({
                            ...(created.configuration ? { configuration: created.configuration } : {}),
                            modelSelection: null,
                        });
                        if (presentation.kind === 'managed_terminal') {
                            await terminalProjection.publishControlState({
                                target: 'remote',
                                localControl: 'unsupported',
                                reason: 'managed_terminal_presentation_ready',
                            });
                            const terminal = runtimeParams.currentTerminalMetadata?.terminal;
                            return {
                                terminalRemoteModeLoop: null,
                                ownsCurrentTerminalDisplay: Boolean(terminal && buildActiveTerminalHostHandleFromMetadata(terminal)),
                            };
                        }
                        if (presentation.kind === 'provider_attach' && startingMode === 'remote') {
                            // Attach metadata does not give this host an exclusive terminal.
                            // A remote start keeps the opened native Session running.
                            return { terminalRemoteModeLoop: null, ownsCurrentTerminalDisplay: false };
                        }
                        if (presentation.kind !== 'terminal_launch') {
                            throw new PluginError({
                                code: 'agent_session_terminal_presentation_unsupported',
                                message: 'The opened Agent Session does not prepare an exclusive terminal launch.',
                            });
                        }
                        return {
                            terminalRemoteModeLoop: terminalModeBinding.terminalRemoteModeLoop,
                            ownsCurrentTerminalDisplay: false,
                        };
                    },
                };
            },
        },
    };
}
