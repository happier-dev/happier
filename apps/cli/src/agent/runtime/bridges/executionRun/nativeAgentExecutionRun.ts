import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { AgentExecutionRunEventSchema } from '@happier-dev/protocol/runtime/agentExecutionRunV1';
import { createNativeAgentInputRequest, createNativeAgentTurnInteraction } from '@happier-dev/agents';
import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import { stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { configuration } from '@/configuration';
import { AgentInputImageUnavailableError } from '@happier-dev/plugin-sdk/agents/runtime';
import { HappierStructuredInputV1Schema, type HappierStructuredInputV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { renderSessionInputContextPromptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { AgentRuntimeDiagnosticDataV1Schema, type AgentRuntimeDiagnosticDataV1 } from '@happier-dev/protocol/runtime/agentRuntimeDiagnosticV1';
import { redactPluginInvocationResultData } from '@happier-dev/cli-common/plugins/registration';
import { materializeActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { AccountSettings, ActionExecutorContext, SessionCapabilitySelectionV1 } from '@happier-dev/protocol';
import type {
    AgentExecutionRunEvent,
    AgentExecutionRunConversationEventV1,
    AgentExecutionRunConversationRuntimeV1,
    AgentExecutionRunOpenRequest,
    AgentExecutionRunRuntime,
    AgentExecutionRunRuntimeFactory,
    AgentExecutionRunRuntimeContextV1,
    AgentExecutionRunStopResult,
    AgentExecutionRunHostServicesV1,
    AgentSessionExecutionRunRuntimeFactoryV1,
    AgentLaunchEnvironment,
    AgentRuntime,
    AgentRuntimeContext,
    AgentSessionInput,
    AgentSessionOpenRequest,
    AgentSessionRuntime,
    AgentSessionRuntimeContext,
    AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { createExecutionRunHostBackendFromConversationRuntime, createFiniteExecutionRunHostRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type { WorkStateService } from '@happier-dev/plugin-sdk/sessions/work-state';
import { randomUUID } from 'node:crypto';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { sessionActionTransportUnavailable } from '@/mcp/runtime/sessionMcpLocalContext';
import { createExecutionRunProviderRefusal, ExecutionRunTurnCancelledError } from './errors';
import { createExecutionRunHostBackendFromSessionRuntime } from './sessionAdapter';
import { buildExecutionRunConfiguration } from './runtime/openInputs';
import { resolveExecutionRunRuntimeBackendId } from './backendTargets';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import type { CreateCliExecutionRunBackendParams, EngineResolutionAgent } from '@/agent/runtime/registry/engineRegistryTypes';
import type { AgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { continueNativeRuntimeAfterFailure, createRecoveringAgentSessionRuntime } from './hostRuntime/recovery';
import { withRunScopedSessionContext } from './runtime/sessionContext';
import {
    createPluginInteractionsService,
    createPluginInvocationPresentation,
    readActiveTurnPermissionContext,
} from '@/plugins/runtime/invocation/services/interactions';
import {
    createNativeAgentCurrentExecutionRunUiServices,
    createNativeAgentExecutionRunPermissions,
} from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { createExecutionRunPermissionHandler, resolveExecutionRunInputAuthority, type ExecutionRunPermissionResponder } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import type { PermissionResult } from '@/agent/permissions/BasePermissionHandler';
import { executionRunPermissionIntentV1 as normalizeExecutionRunPermissionMode } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import {
    buildExecutionRunPermissionRequestEnvelope,
    resolveExecutionRunPermissionInteractionMode,
} from '@/agent/executionRuns/policy/executionRunPermissionInteractionPolicy';
import {
    createRunScopedExecutionPermissionHandler,
    readRunScopedExecutionProviderRequestId,
} from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { resolveAgentContributionQualifiedId } from '@/plugins/projection/registry/agentRoutingIdentity';
import { resolveNativeAgentSessionStateSharingPolicy } from '@/agent/runtime/registry/engineRegistry/stateSharingPolicy';
import { createPublicAcpRuntimeProtocols } from '@/agent/acp/runtime/publicSession/createPublicAcpRuntimeProtocols';
import { readRunnerDaemonMemberTranscriptFilesystem } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { issueAgentNativeLaunchQualifierForHost, admitAgentNativeMcpPlacementForHost, bindAgentNativeProcessCustodyForHost, createNativeProcessCustodyForHost } from '@/plugins/runtime/invocation/services/exec';
import { createNativeRunHappierMcpBridge } from './nativeRunHappierMcpBridge';
import type { SessionMcpLocalContext } from '@/mcp/runtime/sessionMcpLocalContext';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import {
    createNativeAgentSessionInteractionOperations,
    createNativeAgentSessionUsageObserver,
    type NativeAgentSessionUsagePublisher,
    applyNativeAgentConfigurationUpdate,
    projectNativeAgentProviderBindingConfiguration,
    assertNativeAgentSessionModeAvailable,
    resolveNativeAgentSessionNativeHomeService,
    resolveAgentSessionMcpLaunchConfigs,
} from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { toNativeAgentUsageObservation } from '@/usage/nativeAgentUsageObservation';
import type { NativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import {
    normalizeHostProviderInputOutcome,
    type SessionProviderInputOutcome,
} from '@happier-dev/agent-session-host/providerInputOutcome';

import type { ExecutionRunHostRuntime, ExecutionRunHostRuntimeEvent } from './executionRunHostRuntime';
import { toRuntimePermissionResponseOutcome } from './executionRunHostRuntime';
import type { ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import type { ExecutionRunWorkflowInputImage } from './executionRunWorkflowObservation';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import type { HostCurrentSessionUiServices } from '@/agent/runtime/state/currentSessionUiTypes';
import { createNativeAgentExecutionRunHostServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionHostServiceOwners';
import type { PluginRuntimeAuthoritySnapshotV1 } from '@/plugins/runtime/lifecycle/activation/runtimeAuthority';
import {
    createRuntimeTurnFailureAlreadySurfacedError,
    readRuntimeTurnFailureAlreadySurfacedEvent,
} from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { resolveStructuredInputProviderDispatchContext } from '@/agent/runtime/turns/resolveStructuredInputProviderContext';
import { readConnectedServiceChildMemberLogContextFromEnv } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { logger } from '@/ui/logger';
import { publishSkillLaunchNotice } from '@/prompts/skills/runtime/publishRunnerSkillNotice';
import { createExecutionRunCodedError, createExecutionRunDiagnosticError, readExecutionRunErrorCode, readExecutionRunRejectedStartDiagnostic, sanitizeExecutionRunError as sanitizeThrownError, type ExecutionRunRejectedStartError } from './errors';
import { resolveAgentToolsDelivery } from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import { agentReceivesUserMcpServersV1 } from '@happier-dev/protocol/plugins/contributions/agentContributionV2';
import { projectResolvedMcpServers } from '@/mcp/runtime/projectResolvedMcpServers';
import type { ResolvedSessionMcpServer } from '@/mcp/runtimeTypes';
import type { McpToolPolicyContext } from '@/mcp/runtime/resolveMcpToolIdentity';
import { createSessionCustomMcpClientPool } from '@/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool';
import { createSessionMcpCustomToolsBridge } from '@/mcp/runtime/sessionMcpToolsBridge';
import { createHappierMcpToolNamingResolver } from '@/mcp/runtime/projectMcpToolNames';
import { formatMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import {
    isWorkflowInteractionCapacityError,
    WORKFLOW_INTERACTION_CAPACITY_EXCEEDED,
} from '@/agent/permissions/interactionPersistenceError';
import { assertMcpStdioExecutionSupported, refuseMcpExecutionSource } from '@/mcp/runtime/mcpExecutionSource';
import { prepareExecutionRunManagedMcp, type PreparedExecutionRunManagedMcp } from '@/mcp/runtime/resolveRunnerMcpServers';
import { SKILL_READ_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionIdsV1';
import { readRunnerDeliveredSkillItems, resolveRunnerSkills, type RunnerSkillsResult } from '@/prompts/skills/runtime/resolveRunnerSkills';
import { renderSkillIndexV1 } from '@happier-dev/protocol/prompts/library/skills/skillIndexV1';
import { releaseSkillSessionDirsHttp } from '@/daemon/controlClient';

type NativeAgentSessionContextLease = Readonly<{
    context: AgentSessionRuntimeContext;
    /** Current Session transport output, held only by the host lease. */
    sessionMcpContext?: SessionMcpLocalContext;
    agentEnvironment?: Readonly<Record<string, string>>;
    publications?: NativeAgentSessionPublications;
    mcpServers?: AgentSessionOpenRequest['mcpServers'];
    mcpServersStrictMode?: AgentSessionOpenRequest['mcpServersStrictMode'];
    mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
    subscribeMcpToolPolicy?: (listener: (policy: NonNullable<AgentSessionOpenRequest['mcpToolPolicy']>) => void) => () => void;
    skills?: AgentSessionOpenRequest['skills'];
    observeSkillUse?: (event: Extract<AgentSessionRuntimeEvent, { kind: 'skill-usage' }>) => Promise<void>;
    skillIndex?: string;
    capabilityNoticeSession?: Parameters<typeof publishSkillLaunchNotice>[0];
    usagePublisher?: NativeAgentSessionUsagePublisher;
    dispose(): Promise<void>;
}>;

function withSessionRunAgentEnvironment<Request extends AgentSessionOpenRequest>(
    request: Request,
    agentEnvironment: Readonly<Record<string, string>> | undefined,
): Request {
    if (!agentEnvironment) return request;
    return {
        ...request,
        launchEnvironment: Object.freeze({
            values: Object.freeze({ ...request.launchEnvironment?.values, ...agentEnvironment }),
            unset: Object.freeze((request.launchEnvironment?.unset ?? []).filter(name => !Object.hasOwn(agentEnvironment, name))),
        }),
    };
}

export type NativeAgentSessionContextLeaseFactory = ((params: Readonly<{
    services: PluginServices;
    signal: AbortSignal;
    onInteractionUnavailable?(): void;
    readSessionRuntime(): AgentSessionRuntime | null;
    readActiveTurnAdmissionWitness?: () => AgentInvocationTurnAdmissionWitness | null;
    actionRequestAttributionV1?: ActionRequestAttributionV1;
}>) => Promise<NativeAgentSessionContextLease> | NativeAgentSessionContextLease) & Readonly<{
    bindInvocationServices?: (params: Readonly<{
        services: PluginServices;
        signal: AbortSignal;
        readActiveTurnAdmissionWitness?: () => AgentInvocationTurnAdmissionWitness | null;
        actionRequestAttributionV1?: ActionRequestAttributionV1;
    }>) => Promise<PluginServices>;
    respondToPermissionRequest?: (requestId: string, approved: boolean, response?: PermissionResult) => ReturnType<ExecutionRunPermissionResponder>;
    abortPendingPermissionRequests?: (reason: string) => Promise<void>;
    onTurnTerminal?: (turnId: string) => Promise<void>;
    resolveStructuredInputForDispatch?: (params: Readonly<{
        input: AgentSessionInput;
        localId: string;
        signal: AbortSignal;
    }>) => Promise<AgentSessionInput>;
}>;

type NativeAgentExecutionRunContextLease = Readonly<{
    context: AgentExecutionRunRuntimeContextV1;
    mcpServers?: AgentSessionOpenRequest['mcpServers'];
    mcpServersStrictMode?: AgentSessionOpenRequest['mcpServersStrictMode'];
    mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
    skills?: AgentSessionOpenRequest['skills'];
    skillIndex?: string;
    dispose(): Promise<void>;
}>;

export type NativeAgentExecutionRunContextLeaseFactory = ((params: Readonly<{
    services: PluginServices;
    signal: AbortSignal;
    onInteractionUnavailable?(): void;
    readActiveTurnAdmissionWitness?: () => AgentInvocationTurnAdmissionWitness | null;
    actionRequestAttributionV1?: ActionRequestAttributionV1;
}>) => Promise<NativeAgentExecutionRunContextLease> | NativeAgentExecutionRunContextLease) & Pick<
    NativeAgentSessionContextLeaseFactory,
    'bindInvocationServices' | 'respondToPermissionRequest' | 'abortPendingPermissionRequests' | 'onTurnTerminal' | 'resolveStructuredInputForDispatch'
>;

export type NativeAgentRuntimeLeaseIdentity = Readonly<{
    pluginId: string;
    pluginVersion: string;
    agentId: string;
    localAgentId: string;
    occurrenceId: string;
    isCurrent(): boolean;
}>;

const RUN_SESSION_PROJECTION_UNAVAILABLE_CODE = 'agent_run_session_projection_unavailable';

export function createRunScopedWorkStateService(signal: AbortSignal): WorkStateService {
    return Object.freeze({
        publisher: () => Object.freeze({
            async publish() {
                signal.throwIfAborted();
                return {
                    status: 'unavailable' as const,
                    diagnostic: {
                        code: RUN_SESSION_PROJECTION_UNAVAILABLE_CODE,
                        severity: 'error' as const,
                    },
                };
            },
        }),
    });
}

/**
 * Owns the detached Run's one truthful interaction/permission binding. The
 * context carries execution-run scope and only scope-neutral host services; it
 * has no ApiSessionClient and cannot create a Happier Session, Pending row,
 * transcript, or Session projection.
 */
export function createNativeAgentExecutionRunContextLeaseFactory(params: Readonly<{
    lease: NativeAgentRuntimeLeaseIdentity;
    backendTarget?: CreateCliExecutionRunBackendParams['backendTarget'];
    onToolNormalizationSource?: CreateCliExecutionRunBackendParams['onToolNormalizationSource'];
    runId: string;
    controllerOccurrenceId: string;
    callId: string;
    sidechainId: string;
    resolveAcpHostLaunch?: Parameters<typeof createPublicAcpRuntimeProtocols>[0]['resolveHostLaunch'];
    acpRuntimeDefinition?: Parameters<typeof createPublicAcpRuntimeProtocols>[0]['runtimeDefinition'];
    readOnlyPermissionModeConfigOptionId?: string;
    transformAgentRequest?: Parameters<typeof createPublicAcpRuntimeProtocols>[0]['transformAgentRequest'];
    runtimeRegistry: ResolvedExecutablePluginRuntimeRegistry | null;
    runtimeAuthority?: PluginRuntimeAuthoritySnapshotV1;
    directory: string;
    machineId: string;
    accountSettings: AccountSettings | null;
    resolveAccountSettingsSnapshot?: import('@/settings/accountSettings/activeAccountSettingsSnapshot').AccountSettingsSnapshotResolver;
    permissionMode: string;
    workspaceWrites?: 'allow' | 'deny';
    start: ExecutionRunBackendStartContext;
    causalPermissionAuthority?: CreateCliExecutionRunBackendParams['causalPermissionAuthority'];
    reviewVerification?: CreateCliExecutionRunBackendParams['reviewVerification'];
    getPermissionRequestStore?: CreateCliExecutionRunBackendParams['getPermissionRequestStore'];
    capabilitySelection?: SessionCapabilitySelectionV1;
    projectContext?: CreateCliExecutionRunBackendParams['projectContext'];
    happyHomeDir?: string;
    agent?: EngineResolutionAgent;
    sourceEnvironment?: Readonly<Record<string, string>>;
    /** Names the Run's launch environment unsets, applied to its tool servers too. */
    unsetEnvironmentKeys?: readonly string[];
    refreshRuntimeAuthViaDaemon?: CreateCliExecutionRunBackendParams['connectedServiceRuntimeAuthRefresh'];
    createInvocationServices?: (params: Readonly<{
        currentSession: HostCurrentSessionUiServices;
        actionTarget: NonNullable<ActionExecutorContext['externalActionTarget']>;
        signal: AbortSignal;
        readActiveTurnAdmissionWitness?: () => AgentInvocationTurnAdmissionWitness | null;
        actionRequestAttributionV1?: ActionRequestAttributionV1;
    }>) => Promise<PluginServices>;
}>): NativeAgentExecutionRunContextLeaseFactory {
    const runId = readRequiredString(params.runId, 'a run id');
    const callId = readRequiredString(params.callId, 'a call id');
    const sidechainId = readRequiredString(params.sidechainId, 'a sidechain id');
    // A configured ACP Run is bound to its saved backend, independently of the Agent lease.
    const runBackendId = params.backendTarget === undefined
        ? params.lease.agentId
        : resolveExecutionRunRuntimeBackendId(params.backendTarget);
    let workflowImages: Readonly<{
        localInputId: string;
        images: readonly ExecutionRunWorkflowInputImage[];
        unreadIds: Set<string>;
    }> | undefined;
    let readMcpToolContext: () => McpToolPolicyContext | null = () => null;
    const permissionHandler = createExecutionRunPermissionHandler({
        permissionMode: params.permissionMode,
        ...(params.start.allowedTools !== undefined ? { allowedTools: params.start.allowedTools } : {}),
        ...(params.start.unlistedTools !== undefined ? { unlistedTools: params.start.unlistedTools } : {}),
        workspaceWrites: params.workspaceWrites,
        ...(params.reviewVerification ? { reviewVerification: params.reviewVerification } : {}),
        backendId: params.lease.agentId,
        getMcpToolContext: () => readMcpToolContext(),
        getPermissionRequestStore: params.getPermissionRequestStore,
        ...(Object.hasOwn(params, 'causalPermissionAuthority')
            ? { causalPermissionAuthority: params.causalPermissionAuthority }
            : {}),
        publishPendingRequest: async (request) => {
            const { requestId, toolName, toolInput } = request;
            const requestStore = params.getPermissionRequestStore?.() ?? null;
            if (!requestStore) {
                throw Object.assign(
                    new Error('Execution-run permission interaction target is unavailable'),
                    { code: 'execution_run_interaction_unavailable' },
                );
            }
            const providerRequestId = readRunScopedExecutionProviderRequestId({
                runId,
                controllerOccurrenceId: params.controllerOccurrenceId,
                requestId,
            });
            if (!providerRequestId) {
                throw new Error('Execution-run permission request id does not belong to this run');
            }
            const envelope = buildExecutionRunPermissionRequestEnvelope({
                sessionId: null,
                runId,
                callId,
                sidechainId,
                backendId: runBackendId,
                runtimeKind: 'native_agent_session',
                permissionMode: params.permissionMode,
                providerRequestId,
                controllerOccurrenceId: params.controllerOccurrenceId,
                providerPayload: toolInput,
                toolName,
                reason: toolName,
            });
            const publication = {
                ...request,
                createdAt: envelope.createdAtMs,
                source: request.source ?? 'execution_run',
                responseTarget: envelope.responseTarget,
                sidechainId,
            };
            if (requestStore.publishRequestAndWait) {
                await requestStore.publishRequestAndWait(publication);
            } else {
                requestStore.publishRequest(publication);
            }
        },
    });
    const runPermissionScope = createRunScopedExecutionPermissionHandler({
        parentSessionId: null,
        runId,
        controllerOccurrenceId: params.controllerOccurrenceId,
        handler: permissionHandler,
        readInteractionMode: (requestKind) => {
            const requestStore = params.getPermissionRequestStore?.() ?? null;
            const { intent, runClass, ioMode, retentionPolicy } = params.start;
            if (!intent || !runClass || !ioMode || !retentionPolicy) {
                return 'interaction_unavailable';
            }
            return resolveExecutionRunPermissionInteractionMode({
                requestKind,
                intent,
                runClass,
                ioMode,
                retentionPolicy,
                permissionMode: params.permissionMode,
                parentSessionId: null,
                interactionTargetAvailable: requestStore !== null,
                backendCapabilities: {
                    canRespondToPermission: true,
                    canSurfaceParentSessionPrompt: true,
                    runtimeKind: 'native_agent_session',
                    backendId: params.lease.agentId,
                },
            });
        },
        onPendingRequestAborted: async ({ requestId, reason }) => {
            await params.getPermissionRequestStore?.()?.completeRequest?.({
                requestId,
                status: 'canceled',
                decision: 'abort',
                reason,
                extraCompletedFields: { responseTarget: undefined },
            });
        },
    });
    const bindInvocationServices = async ({
        services,
        signal,
        onInteractionUnavailable,
        readActiveTurnAdmissionWitness,
        actionRequestAttributionV1,
    }: Readonly<{
        services: PluginServices;
        signal: AbortSignal;
        onInteractionUnavailable?: () => void;
        readActiveTurnAdmissionWitness?: () => AgentInvocationTurnAdmissionWitness | null;
        actionRequestAttributionV1?: ActionRequestAttributionV1;
    }>): Promise<Readonly<{
        services: PluginServices;
        currentSession: HostCurrentSessionUiServices;
    }>> => {
        const currentSession = createNativeAgentCurrentExecutionRunUiServices({
            permissionHandler: runPermissionScope.handler,
            pluginId: params.lease.pluginId,
            contributionId: params.lease.localAgentId,
            runtimeId: `native-agent-run:${runId}`,
            executionRunId: runId,
            ...(onInteractionUnavailable ? { onUnavailable: onInteractionUnavailable } : {}),
            occurrenceId: params.lease.occurrenceId,
            isCurrent: params.lease.isCurrent,
            signal,
            readActiveTurnAdmissionWitness,
        });
        const boundServices = params.createInvocationServices
            ? await params.createInvocationServices({
                currentSession,
                actionTarget: { kind: 'machine', machineId: params.machineId,
                    project: { machineId: params.machineId, directory: params.directory } },
                signal,
                ...(readActiveTurnAdmissionWitness ? { readActiveTurnAdmissionWitness } : {}),
                ...(!readActiveTurnAdmissionWitness && actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
            })
            : services;
        return Object.freeze({ services: boundServices, currentSession });
    };
    const factory: NativeAgentExecutionRunContextLeaseFactory = async ({ services, signal, onInteractionUnavailable, readActiveTurnAdmissionWitness, actionRequestAttributionV1 }) => {
        const bound = await bindInvocationServices({
            services,
            signal,
            ...(onInteractionUnavailable ? { onInteractionUnavailable } : {}),
            ...(readActiveTurnAdmissionWitness ? { readActiveTurnAdmissionWitness } : {}),
            ...(!readActiveTurnAdmissionWitness && actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
        });
        const nativeHome = params.agent ? await resolveNativeAgentSessionNativeHomeService({
            agent: params.agent,
            sourceEnvironment: params.sourceEnvironment ?? {},
        }) : null;
        signal.throwIfAborted();
        let resolvedRunMcpServers: readonly ResolvedSessionMcpServer[] = [];
        const executionRunServices = createNativeAgentExecutionRunHostServices({
            permissions: createNativeAgentExecutionRunPermissions({
                permissionHandler: runPermissionScope.handler,
                pluginId: params.lease.pluginId,
                runtimeId: `native-agent-run:${runId}`,
                isCurrent: params.lease.isCurrent,
                signal,
                readPermissionMode: () => params.permissionMode,
                ...(onInteractionUnavailable ? { onUnavailable: onInteractionUnavailable } : {}),
                ...(readActiveTurnAdmissionWitness ? { readActiveTurnAdmissionWitness } : {}),
            }),
            readResolvedMcpServers: () => resolvedRunMcpServers,
            signal,
            executionRunId: runId,
            directory: params.directory,
            machineId: params.machineId,
            accountSettings: params.accountSettings,
            resolveAccountSettingsSnapshot: params.resolveAccountSettingsSnapshot,
            ...(params.capabilitySelection ? { capabilitySelection: params.capabilitySelection } : {}),
            runtimeRegistry: params.runtimeRegistry,
            ...(params.runtimeAuthority ? { runtimeAuthority: params.runtimeAuthority } : {}),
            pluginId: params.lease.pluginId,
            agentId: params.lease.agentId,
            ...(params.happyHomeDir ? { happyHomeDir: params.happyHomeDir } : {}),
            ...(nativeHome ? { nativeHome } : {}),
            ...(params.start.readWorkflowInputImages ? { readVerifiedWorkflowImage: (image) => {
                const batch = workflowImages;
                // Only a retained conversation has later turns to tell apart; a finite Run's one input owns the batch.
                if (!batch || (readActiveTurnAdmissionWitness
                    && readActiveTurnAdmissionWitness()?.inputId !== batch.localInputId)) return null;
                const verified = batch.images.find(candidate => candidate.id === image.id && candidate.url === image.url
                    && candidate.mimeType === image.mimeType);
                if (!verified) return null;
                if (batch.unreadIds.delete(verified.id) && batch.unreadIds.size === 0) {
                    params.start.recordWorkflowImageConsumption?.(batch.localInputId, batch.images.length);
                }
                return verified;
            } } : {}),
            ...(params.refreshRuntimeAuthViaDaemon ? { refreshRuntimeAuthViaDaemon: params.refreshRuntimeAuthViaDaemon } : {}),
        });
        let context: AgentExecutionRunRuntimeContextV1;
        let happierBridge: Awaited<ReturnType<typeof createNativeRunHappierMcpBridge>> | undefined;
        let managedMcp: PreparedExecutionRunManagedMcp | null = null;
        let mcpPool: ReturnType<typeof createSessionCustomMcpClientPool> | undefined;
        let mcpServers: AgentSessionOpenRequest['mcpServers'];
        let mcpServersStrictMode: AgentSessionOpenRequest['mcpServersStrictMode'];
        let mcpToolPolicy: AgentSessionOpenRequest['mcpToolPolicy'];
        let runnerSkills: RunnerSkillsResult | null = null;
        const dispose = async (reason: string) => {
            workflowImages = undefined;
            try { await happierBridge?.dispose(); }
            finally {
                try { await mcpPool?.dispose(); }
                finally {
                    try { await managedMcp?.dispose(); }
                    finally {
                        try { await executionRunServices.dispose(); }
                        finally {
                            try { await runPermissionScope.dispose(reason); }
                            finally {
                                if (runnerSkills?.delivery) {
                                    await releaseSkillSessionDirsHttp(`runs/${runId}`).catch(() => {
                                        logger.debug('[skills] Detached Run skill cleanup failed');
                                    });
                                }
                            }
                        }
                    }
                }
            }
        };
        const operationContext = params.resolveAccountSettingsSnapshot?.readOperationContext?.() ?? null;
        try {
            const placement = await admitAgentNativeMcpPlacementForHost(bound.services.exec, signal);
            if (placement) {
                happierBridge = await createNativeRunHappierMcpBridge({ services: bound.services, placement,
                    signal, directory: params.directory, machineId: params.machineId,
                    mcpToolCallIdMetaKey: params.agent?.catalogEntry?.mcpToolCallIdMetaKey,
                    ...(operationContext ? { async executeSkillRead(rawInput, context) {
                        const [{ createActionExecutor }, { createCliActionDeps }] = await Promise.all([
                            import('@happier-dev/protocol'),
                            import('@/session/actions/createCliActionDeps'),
                        ]);
                        const { credentials, serverHttpBaseUrl } = operationContext;
                        const { skillsRead } = createCliActionDeps({
                            token: credentials.token,
                            credentials,
                            sessionId: '',
                            mode: 'plain',
                            ctx: null,
                            serverId: credentials.requesterSessionCredentialScope?.serverId ?? configuration.activeServerId,
                            serverHttpBaseUrl,
                            savedSecretOperationContext: operationContext,
                            isCredentialCurrent: () => operationContext.isCurrent(signal),
                            getCurrentSessionSkillItems: () => signal.aborted ? null : readRunnerDeliveredSkillItems(runnerSkills),
                        });
                        return await createActionExecutor({ skillsRead }).execute(SKILL_READ_ACTION_ID_V1, rawInput, {
                            ...context, actionsSettings: operationContext.readSnapshot()?.settings.actionsSettingsV1,
                        });
                    } } : {}),
                    readPermission: () => ({
                        mode: normalizeExecutionRunPermissionMode(params.permissionMode),
                        witness: readActiveTurnAdmissionWitness?.() ?? null,
                        ...(params.reviewVerification ? { reviewVerification: params.reviewVerification } : {}),
                    }),
                });
            }
            const agentToolsDelivery = resolveAgentToolsDelivery(params.lease.agentId, params.agent?.catalogEntry ?? null);
            const skillPreparation = resolveRunnerSkills({
                ownerKey: `runs/${runId}`,
                agentId: params.lease.agentId,
                machineId: params.machineId,
                directory: params.directory,
                // Detached Run admission carries a typed capability/Project selection,
                // never a fabricated Session metadata record.
                sessionMetadata: null,
                credentials: operationContext?.credentials ?? null,
                accountSnapshot: operationContext?.readSnapshot() ?? null,
                ...(params.agent?.catalogEntry ? { contributes: { catalogEntriesById: {
                    [params.lease.agentId]: params.agent.catalogEntry,
                } } } : {}),
                agentHasActionChannel: agentToolsDelivery !== 'unsupported',
                ...(params.capabilitySelection ? { capabilitySelection: params.capabilitySelection } : {}),
                ...(params.projectContext ? { projectContext: params.projectContext } : {}),
                ...(operationContext ? { operationContext } : {}),
                isCurrent: async () => params.lease.isCurrent()
                    && operationContext !== null
                    && await operationContext.isCurrent(signal),
            });
            const mcpPreparation = prepareExecutionRunManagedMcp({
                resolveAccountSettingsSnapshot: params.resolveAccountSettingsSnapshot,
                capabilitySelection: params.capabilitySelection,
                projectContext: params.projectContext,
                runtimeRegistry: params.runtimeRegistry,
                currentSession: bound.currentSession,
                executionRunId: runId,
                directory: params.directory,
                machineId: params.machineId,
                agentId: params.lease.agentId,
                agentAcceptsUserMcp: agentReceivesUserMcpServersV1(agentToolsDelivery),
                mcpToolControl: params.agent?.catalogEntry?.mcpToolControl,
                permissionMode: params.permissionMode,
                sourceEnvironment: params.sourceEnvironment,
                signal,
                assertStdioExecution: async () => {
                    if (!placement || !happierBridge) return refuseMcpExecutionSource('agent_launch_kind_unavailable');
                    const requesterIdentity = placement.nativeAdmission.requesterIdentity
                        ?? await placement.nativeAdmission.resolveRequesterIdentity?.(signal);
                    if (!requesterIdentity) return refuseMcpExecutionSource('requester_authority_unavailable');
                    await assertMcpStdioExecutionSupported({ kind: 'requester', identity: requesterIdentity },
                        placement.nativeAdmission.read()?.enabled, signal);
                },
            });
            // Own every staged result before propagating a refusal so the
            // existing Run teardown can retire resources from either branch.
            const [selectedSkills, selectedMcp] = await Promise.allSettled([skillPreparation, mcpPreparation]);
            if (selectedMcp.status === 'fulfilled') managedMcp = selectedMcp.value;
            if (selectedSkills.status === 'rejected') throw selectedSkills.reason;
            runnerSkills = selectedSkills.value;
            if (runnerSkills.unavailableReason === 'requester_account_context_unavailable') {
                throw createExecutionRunCodedError('requester_account_context_unavailable',
                    'Requester account context is unavailable for detached Run skills.');
            }
            if (runnerSkills.unavailableReason === 'skill_rules_changed') {
                throw createExecutionRunCodedError(runnerSkills.unavailableReason,
                    'Skill rules changed while preparing the detached Run.');
            }
            const excludedSkills = new Set(params.capabilitySelection?.skills?.forceExcludeSkillIds ?? []);
            const explicitlyIncludedSkills = (params.capabilitySelection?.skills?.forceIncludeSkillIds ?? [])
                .filter(skillId => !excludedSkills.has(skillId));
            const explicitSkillFailure = explicitlyIncludedSkills.length === 0 ? undefined
                : runnerSkills.unavailableReason ?? runnerSkills.plan.items.find(item =>
                    explicitlyIncludedSkills.includes(item.skillId) && item.state === 'unavailable')?.reason;
            if (explicitSkillFailure) {
                throw createExecutionRunCodedError(explicitSkillFailure,
                    `An explicitly selected detached Run skill is unavailable: ${explicitSkillFailure}.`);
            }
            if (selectedMcp.status === 'rejected') throw selectedMcp.reason;
            if (managedMcp) {
                const customServers = managedMcp.customServers;
                const mcpServerIdentities = Object.fromEntries(Object.entries(managedMcp.mcpServerIdentities)
                    .map(([name, identity]) => [name, { ...identity, managedDispatch: true as const }]));
                mcpServersStrictMode = managedMcp.mcpServersStrictMode;
                mcpToolPolicy = managedMcp.mcpToolPolicy;
                readMcpToolContext = () => ({ mcpServerIdentities, catalog: managedMcp?.readCatalog() ?? null });
                if (happierBridge && customServers.size > 0) {
                    mcpPool = createSessionCustomMcpClientPool({ processEnv: {
                        ...stripUnsetEnvironmentVariables(sessionProcessEnvironment(), params.unsetEnvironmentKeys), ...params.sourceEnvironment }, signal,
                        isCurrent: managedMcp.isCurrent });
                    const customBridge = createSessionMcpCustomToolsBridge({
                        pool: mcpPool,
                        readServers: () => customServers,
                        isConfined: () => true,
                        hasNoTools: () => params.permissionMode === 'no_tools',
                        async authorize(request, signal) {
                            const wireName = formatMcpToolWireNameV1(request.source, request.toolName);
                            const requestId = request.toolCallId ? `${request.toolCallId}:${wireName}:${randomUUID()}` : randomUUID();
                            const decision = await runPermissionScope.handler.handleToolCall(requestId, wireName, request.args, {
                                signal,
                                ...readActiveTurnPermissionContext({ readActiveTurnAdmissionWitness }),
                                mcpToolPolicy: { permissionMode: params.permissionMode, selectedTool: request.selectedTool,
                                    readContext: readMcpToolContext },
                            });
                            if (decision.decision === 'denied' || decision.decision === 'abort') {
                                return { ok: false, errorCode: decision.decision === 'abort' ? 'cancelled'
                                    : decision.reasonCode ?? 'permission_denied', error: 'Tool execution was not approved.' };
                            }
                            return { ok: true };
                        },
                    });
                    const managedConfigs: Record<string, Awaited<ReturnType<typeof happierBridge.registerManagedRelay>>> = {};
                    const managedToolNaming = new Map<string, ReturnType<typeof createHappierMcpToolNamingResolver>>();
                    for (const name of customServers.keys()) {
                        const config = await happierBridge.registerManagedRelay(name, customBridge);
                        managedConfigs[name] = config;
                        managedToolNaming.set(name, createHappierMcpToolNamingResolver(config,
                            async signal => (await customBridge.listNative(name, signal)).tools.map(tool => tool.name), name));
                    }
                    mcpServers = await resolveAgentSessionMcpLaunchConfigs(managedConfigs, params.start, signal,
                        (request, options) => managedToolNaming.get(request.serverName)?.(request, options) ?? Promise.resolve(null));
                    resolvedRunMcpServers = projectResolvedMcpServers({ mcpServers: managedConfigs,
                        identities: mcpServerIdentities, scope: { executionRunId: runId, directory: params.directory } });
                }
                signal.throwIfAborted();
            }
            if (happierBridge) mcpServers = { ...mcpServers, happier: happierBridge.mcpServer };
            const created = createNativeAgentInvocationContext({
                lease: params.lease,
                selectedAccountFailures: params.agent?.catalogEntry?.connectedAccountSelectedAccountFailures,
                onToolNormalizationSource: params.onToolNormalizationSource,
                runId,
                signal,
                services: bound.services,
                invokedAtMs: Date.now(),
                currentSession: bound.currentSession,
                executionRunServices,
                ...(happierBridge ? { readSessionMcpContext: happierBridge.readContext } : {}),
                ...(placement ? { nativeAdmission: placement.nativeAdmission } : {}),
                ...(readActiveTurnAdmissionWitness ? { readActiveTurnAdmissionWitness } : {}),
                ...(params.resolveAcpHostLaunch || params.transformAgentRequest || params.acpRuntimeDefinition
                    || params.readOnlyPermissionModeConfigOptionId
                    ? {
                        protocolOptions: {
                            readOnlyPermissionModeConfigOptionId: params.readOnlyPermissionModeConfigOptionId,
                            ...(params.resolveAcpHostLaunch ? { resolveHostLaunch: params.resolveAcpHostLaunch } : {}),
                            ...(params.acpRuntimeDefinition ? { runtimeDefinition: params.acpRuntimeDefinition } : {}),
                            ...(params.transformAgentRequest ? { transformAgentRequest: params.transformAgentRequest } : {}),
                        },
                    }
                    : {}),
            });
            if (!('executionRun' in created)) {
                throw new Error('Detached execution-run context was not constructed');
            }
            context = created;
        } catch (error) {
            await dispose('Execution run context construction failed').catch(() => {
                logger.debug('[mcp] Detached Run context cleanup failed');
            });
            throw error;
        }
        return Object.freeze({
            context,
            ...(runnerSkills?.delivery ? { skills: runnerSkills.delivery } : {}),
            ...(runnerSkills?.indexItems.length ? { skillIndex: renderSkillIndexV1(runnerSkills.indexItems) } : {}),
            ...(mcpServers ? { mcpServers } : {}),
            ...(mcpServersStrictMode !== undefined ? { mcpServersStrictMode } : {}),
            ...(mcpToolPolicy ? { mcpToolPolicy } : {}),
            dispose: () => dispose('Execution run disposed'),
        });
    };
    Object.assign(factory, {
        async resolveStructuredInputForDispatch(input: Readonly<{
            input: AgentSessionInput;
            localId: string;
            signal: AbortSignal;
        }>) {
            workflowImages = undefined;
            const parsed = HappierStructuredInputV1Schema.safeParse(input.input.structuredInput);
            const envelope = parsed.success ? parsed.data : undefined;
            const empty: HappierStructuredInputV1 = { v: 1 };
            const { workflowImageInputCount, ...existing } = envelope ?? empty;
            const openImages = params.start.readWorkflowInputImages?.(input.localId);
            const images = workflowImageInputCount && openImages ? await openImages(input.signal) : [];
            if (workflowImageInputCount !== undefined && images.length !== workflowImageInputCount) {
                throw new AgentInputImageUnavailableError();
            }
            if (images.length) workflowImages = {
                localInputId: input.localId, images, unreadIds: new Set(images.map(image => image.id)),
            };
            const workflowImageInputs = images.map(({ id, url, mimeType }) => ({ id, kind: 'image' as const, url, mimeType }));
            const structuredInput = workflowImageInputs.length ? {
                ...existing,
                v: 1 as const,
                imageInputs: [...(existing.imageInputs ?? []), ...workflowImageInputs],
            } : envelope;
            if (!structuredInput || (!Object.hasOwn(structuredInput, 'mentions') && !Object.hasOwn(structuredInput, 'composerAttachments'))) {
                return {
                    ...input.input,
                    ...(workflowImageInputs.length ? { structuredInput: projectNativeJsonValueForTransport(structuredInput) } : {}),
                    text: renderSessionInputContextPromptV1({ transformedUserText: input.input.text }),
                };
            }
            const resolved = await resolveStructuredInputProviderDispatchContext({
                structuredInput,
                ...(params.runtimeRegistry?.composerReferences
                    ? {
                        composerReferences: {
                            resolve: params.runtimeRegistry.composerReferences.resolve,
                            signal: input.signal,
                        },
                    }
                    : {}),
                ...(params.runtimeRegistry?.composerAttachments
                    ? {
                        composerAttachments: {
                            scope: { kind: 'execution_run', executionRunId: runId },
                            localId: input.localId,
                            resolve: params.runtimeRegistry.composerAttachments.resolveForDispatch,
                            signal: input.signal,
                        },
                    }
                    : {}),
            });
            return Object.freeze({
                text: renderSessionInputContextPromptV1({
                    ...resolved.promptContext,
                    transformedUserText: input.input.text,
                }),
                ...(resolved.structuredInput ? { structuredInput: resolved.structuredInput } : {}),
            });
        },
        async bindInvocationServices(input: Readonly<{
            services: PluginServices;
            signal: AbortSignal;
            readActiveTurnAdmissionWitness?: () => AgentInvocationTurnAdmissionWitness | null;
        }>) {
            return (await bindInvocationServices(input)).services;
        },
        respondToPermissionRequest(requestId: string, approved: boolean, response?: PermissionResult) {
            return runPermissionScope.respondToPermissionRequest(requestId, response ?? approved);
        },
        async abortPendingPermissionRequests(reason: string) {
            await runPermissionScope.dispose(reason);
        },
        async onTurnTerminal(turnId: string) {
            await runPermissionScope.settleTurnPermissions();
            await params.getPermissionRequestStore?.()?.retireCompletedRequestsForTurn?.(turnId);
        },
    });
    return factory;
}

function diagnosticMessage(
    diagnostic: Readonly<{ code: string; message?: string }> | undefined,
    sanitize: (value: string) => string,
): string {
    return sanitize(diagnostic?.message ?? diagnostic?.code ?? 'Native Agent execution run failed');
}

function createDisposedError(): Error {
    const error = new Error('Native Agent execution run disposed');
    error.name = 'AbortError';
    return error;
}

function toHostMessage(
    event: Exclude<AgentExecutionRunEvent, { kind: 'usage-observed' }>,
    sanitize: (value: string) => string,
): AgentMessage | null {
    switch (event.kind) {
        case 'run-start':
        case 'run-progress':
            return { type: 'status', status: 'running' };
        case 'output-delta':
            return event.channel === 'assistant'
                ? { type: 'model-output', textDelta: event.text,
                    ...(event.messageId ? { messageId: event.messageId } : {}),
                    ...(event.phase ? { phase: event.phase } : {}) }
                : { type: 'event', name: 'thinking', payload: { textDelta: event.text } };
        case 'output-message-committed':
            return { type: 'model-output', messageId: event.messageId, fullText: event.text };
        case 'checkpoint':
            return {
                type: 'event',
                name: 'provider_session_id',
                payload: { sessionId: event.checkpointId },
            };
        case 'run-complete':
        case 'run-cancelled':
            return { type: 'status', status: 'stopped' };
        case 'run-failed':
            return {
                type: 'status',
                status: 'error',
                detail: diagnosticMessage(event.diagnostic, sanitize),
            };
    }
}

function sessionEventToHostMessage(
    event: AgentExecutionRunConversationEventV1,
    sanitize: (value: string) => string,
): AgentMessage | null {
    switch (event.kind) {
        case 'tool-call':
            return event.turnId !== undefined && event.sidechainId === undefined
                ? { type: 'tool-call', callId: event.toolCallId, toolName: event.toolName, args: event.input }
                : null;
        case 'tool-result':
            return event.turnId !== undefined && event.sidechainId === undefined
                ? { type: 'tool-result', callId: event.toolCallId, result: event.output,
                    ...(event.isError === undefined ? {} : { isError: event.isError }) }
                : null;
        case 'message-delta':
            if (event.turnId === undefined || event.sidechainId !== undefined) return null;
            return event.channel === 'assistant'
                ? { type: 'model-output', textDelta: event.text,
                    ...(event.messageId ? { messageId: event.messageId } : {}),
                    ...(event.phase ? { phase: event.phase } : {}) }
                : { type: 'event', name: 'thinking', payload: { textDelta: event.text } };
        case 'transcript-message-committed':
            return event.role === 'assistant' && event.turnId !== undefined && event.sidechainId === undefined
                ? { type: 'model-output', messageId: event.messageId, fullText: event.text }
                : null;
        case 'provider-session-id':
            return { type: 'event', name: 'provider_session_id', payload: { sessionId: event.providerSessionId } };
        case 'turn-start':
        case 'turn-progress':
            return { type: 'status', status: 'running' };
        case 'turn-complete':
        case 'turn-cancelled':
            return { type: 'status', status: 'stopped' };
        case 'turn-failed':
            return {
                type: 'status',
                status: 'error',
                detail: sanitize(event.diagnostic.message ?? event.diagnostic.code),
            };
        case 'runtime-ended':
            return {
                type: 'status',
                status: 'error',
                detail: sanitize(event.diagnostic?.message ?? event.diagnostic?.code ?? event.cause),
            };
        default:
            return null;
    }
}

function buildInput(prompt: string, structuredInput: unknown): AgentSessionInput {
    const parsed = AgentRuntimeJsonValueV1Schema.safeParse(structuredInput);
    return Object.freeze({
        text: prompt,
        ...(structuredInput !== undefined && parsed.success ? { structuredInput: parsed.data } : {}),
    });
}

/** Consume the selected model's admission fact; unsupported models keep the prompt contract. */
function withSupportedNativeOutputSchema(input: AgentSessionInput, supported: boolean | undefined): AgentSessionInput {
    if (supported === true || input.outputSchema === undefined) return input;
    const { outputSchema: _outputSchema, ...promptInput } = input;
    return promptInput;
}

/** The Run's prepared metadata-only index follows its own Agent and selection. */
function withRunSkillIndex(input: AgentSessionInput, skillIndex: string | undefined): AgentSessionInput {
    return skillIndex ? { ...input, text: `${skillIndex}\n\n${input.text}` } : input;
}

function sanitizeNativeProviderDiagnostic(
    diagnostic: AgentRuntimeDiagnosticDataV1,
    sanitize: (value: string) => string,
): AgentRuntimeDiagnosticDataV1 {
    const { remediation, ...withoutRemediation } = diagnostic;
    const projected = { ...withoutRemediation, code: sanitize(diagnostic.code),
        ...(diagnostic.message === undefined ? {} : { message: sanitize(diagnostic.message) }),
        ...(diagnostic.details === undefined ? {} : { details: redactPluginInvocationResultData(diagnostic.details, sanitize) }),
    };
    const parsed = AgentRuntimeDiagnosticDataV1Schema.safeParse({ ...projected,
        ...(remediation ? { remediation: redactPluginInvocationResultData(remediation, sanitize) } : {}),
    });
    if (parsed.success) return parsed.data;
    // A redacted URL or identifier can cease to satisfy the remediation schema.
    const fallback = AgentRuntimeDiagnosticDataV1Schema.safeParse(projected);
    return fallback.success ? fallback.data : { code: 'agent_execution_run_failed', severity: diagnostic.severity };
}

function runInputBudget(maxInputUnicodeCharacters: number, skillIndex: string | undefined): number {
    let reservation = 0;
    for (const _character of withRunSkillIndex({ text: '' }, skillIndex).text) reservation++;
    return Math.max(0, maxInputUnicodeCharacters - reservation);
}

function rejectStructuredInputBeforeProviderEffect(error: unknown) {
    const candidate = error && typeof error === 'object'
        ? error as Readonly<{ code?: unknown; message?: unknown; retryable?: unknown }>
        : null;
    return Object.freeze({
        status: 'rejected' as const,
        diagnostic: Object.freeze({
            code: typeof candidate?.code === 'string'
                ? candidate.code
                : 'session_structured_input_resolution_unavailable',
            ...(typeof candidate?.message === 'string' ? { message: candidate.message } : {}),
            severity: 'error' as const,
        }),
        retryable: candidate?.retryable === true,
    });
}

function readRequiredString(value: string | undefined, field: string): string {
    const normalized = value?.trim();
    if (!normalized) {
        throw new Error(`Native Agent execution run requires ${field}`);
    }
    return normalized;
}

function resolveExecutionProfileReference(
    profileId: string,
    fallbackPluginId: string,
): Readonly<{ pluginId: string; localId: string }> {
    const separatorIndex = profileId.indexOf('/');
    if (separatorIndex > 0) {
        const qualified = PluginContributionIdentityV1Schema.safeParse({
            pluginId: profileId.slice(0, separatorIndex),
            localId: profileId.slice(separatorIndex + 1),
        });
        if (qualified.success) return Object.freeze(qualified.data);
    }
    return Object.freeze(PluginContributionIdentityV1Schema.parse({
        pluginId: fallbackPluginId,
        localId: profileId,
    }));
}

export function buildLaunchEnvironment(
    options: CreateCliExecutionRunBackendParams,
): AgentLaunchEnvironment {
    return resolveNativeAgentLaunchEnvironment({
        processEnv: sessionProcessEnvironment(),
        environmentVariables: options.isolation?.env,
        unsetEnvironmentVariables: options.isolation?.unsetEnvKeys,
    });
}

/**
 * A detached Run translates its own scope once, then both finite and retained
 * native opens consume the same Session configuration projection.
 */
function resolveNativeExecutionRunConfiguration(
    options: CreateCliExecutionRunBackendParams,
): NonNullable<CreateCliExecutionRunBackendParams['configuration']> {
    return options.configuration
        ?? buildExecutionRunConfiguration({
            backendTarget: options.backendTarget ?? { kind: 'backend', backendId: options.backendId },
            runnerAgentTarget: options.runnerAgentTarget,
            modelId: options.modelId,
            modelSelection: options.modelSelection,
            modelSelectionSource: options.modelSelectionSource,
            sessionConfigOptionOverrides: options.sessionConfigOptionOverrides,
            acpSessionModeId: options.start?.acpSessionModeId,
            permissionMode: options.permissionMode,
            allowedTools: options.start?.allowedTools,
            unlistedTools: options.start?.unlistedTools,
            workspaceWrites: options.workspaceWrites,
            nativeSandbox: options.nativeSandbox,
            updatedAtMs: 0,
        }).configuration;
}

function createNativeAgentInvocationContext(params: Readonly<{
    lease: NativeAgentRuntimeLeaseIdentity;
    onToolNormalizationSource?: CreateCliExecutionRunBackendParams['onToolNormalizationSource'];
    runId: string;
    signal: AbortSignal;
    services: PluginServices;
    invokedAtMs: number;
    protocolOptions?: Pick<
        Parameters<typeof createPublicAcpRuntimeProtocols>[0],
        'resolveHostLaunch' | 'transformAgentRequest' | 'runtimeDefinition' | 'readOnlyPermissionModeConfigOptionId'
    >;
    currentSession?: Parameters<typeof createPluginInvocationPresentation>[0]['currentSession'];
    readActiveTurnAdmissionWitness?: () => AgentInvocationTurnAdmissionWitness | null;
    executionRunServices?: AgentExecutionRunHostServicesV1;
    readSessionMcpContext?: () => SessionMcpLocalContext | undefined;
    nativeAdmission?: HostAgentIsolationLaunchContext;
    selectedAccountFailures?: Parameters<typeof createPublicAcpRuntimeProtocols>[0]['selectedAccountFailures'];
}>): AgentExecutionRunRuntimeContextV1 {
    const interactions = params.currentSession
        ? createPluginInteractionsService({
            currentSession: params.currentSession,
            signal: params.signal,
            isOccurrenceCurrent: params.lease.isCurrent,
            ...(params.readActiveTurnAdmissionWitness
                ? { readActiveTurnAdmissionWitness: params.readActiveTurnAdmissionWitness }
                : {}),
        })
        : null;
    const services = interactions
        ? Object.freeze({ ...params.services, interactions })
        : params.services;
    const nativeLaunch = issueAgentNativeLaunchQualifierForHost(services.exec, params.readSessionMcpContext, undefined,
        undefined, 'auxiliary', params.nativeAdmission);
    const base = Object.freeze({
        plugin: Object.freeze({ id: params.lease.pluginId, version: params.lease.pluginVersion }),
        contribution: Object.freeze({
            id: params.lease.localAgentId,
            qualifiedId: resolveAgentContributionQualifiedId({
                pluginId: params.lease.pluginId,
                localId: params.lease.localAgentId,
            }),
        }),
        surface: 'agent' as const,
        invokedAtMs: params.invokedAtMs,
        signal: params.signal,
        services,
        ui: createPluginInvocationPresentation({
            currentSession: params.currentSession ?? null,
            signal: params.signal,
            isOccurrenceCurrent: params.lease.isCurrent,
        }),
        agent: Object.freeze({ id: params.lease.agentId }),
        protocols: createPublicAcpRuntimeProtocols({
            onSessionOpening: () => params.onToolNormalizationSource?.({
                protocol: 'acp', agent: { pluginId: params.lease.pluginId, localId: params.lease.localAgentId },
            }),
            pluginId: params.lease.pluginId,
            agentId: params.lease.agentId,
            signal: params.signal,
            isCurrent: params.lease.isCurrent,
            services,
            nativeLaunch,
            selectedAccountFailures: params.selectedAccountFailures ?? null,
            executionRunInputFiles: params.executionRunServices?.inputFiles,
            resolveMemberTranscriptFilesystem: readRunnerDaemonMemberTranscriptFilesystem(params.services),
            ...(params.currentSession
                ? { interactions: params.currentSession.interactions }
                : {}),
            ...(params.protocolOptions ?? {}),
        }),
    });
    const unavailable = (): never => {
        throw new Error('Detached execution-run host service is unavailable');
    };
    const executionRunServices = params.executionRunServices ?? Object.freeze({
        features: Object.freeze({ isEnabled: () => false }),
        hooks: Object.freeze({
            observeSessionHook: unavailable,
            startServer: unavailable,
            resolveForwarderAssets: unavailable,
            createPluginDir: unavailable,
            disposePluginDir: unavailable,
        }),
        fileFollow: Object.freeze({ follow: unavailable }),
        mcp: Object.freeze({ resolveServers: async () => Object.freeze([]) }),
        toolExecution: Object.freeze({
            async before(request: Parameters<AgentExecutionRunHostServicesV1['toolExecution']['before']>[0]) {
                return Object.freeze({ status: 'continue' as const, input: request.input });
            },
        }),
    });
    return Object.freeze({
        ...base,
        scope: Object.freeze({ kind: 'execution_run' as const, executionRunId: params.runId }),
        executionRun: Object.freeze({ id: params.runId, services: Object.freeze({ ...executionRunServices, nativeLaunch }) }),
    });
}

function resolveExecutionRunUsagePublisher(params: Readonly<{
    start: CreateCliExecutionRunBackendParams['start'];
    agentId: string;
    sessionUsage?: NativeAgentSessionUsagePublisher;
    keepsExistingSessionWorkflowUsage?: boolean;
}>): NativeAgentSessionUsagePublisher | undefined {
    const start = params.start;
    const accountUsage = start?.finiteAccountUsage;
    const sessionUsage = accountUsage || (start?.workflowUsageBound && !params.keepsExistingSessionWorkflowUsage)
        ? undefined : params.sessionUsage;
    const accountPublisher = accountUsage?.publish;
    if (!sessionUsage && !accountPublisher && !start?.observeWorkflowUsage) return undefined;
    return {
        provider: params.agentId,
        ...sessionUsage,
        publish: input => sessionUsage ? sessionUsage.publish(input) : accountPublisher?.(input),
        onObservation: start?.observeWorkflowUsage,
    };
}

export function createNativeAgentExecutionRunHostRuntime(params: Readonly<{
    runtime: AgentRuntime;
    /** Additive detached facet for a Session-primary Agent. */
    executionRunContextV1?: AgentSessionExecutionRunRuntimeFactoryV1;
    /** Review Action input admitted to the finite host without opening a native Agent. */
    savedReviewDocument?: string;
    /** Host-selected retained interaction; never changes the finite V1 facet. */
    retainedConversation?: boolean;
    lease: NativeAgentRuntimeLeaseIdentity;
    options: CreateCliExecutionRunBackendParams;
    supportsResume: boolean;
    readMaxInputUnicodeCharacters?: () => number | null | Promise<number | null>;
    /** Session-derived carriers intercept native turn failures before this projection. */
    sessionTurnRecoveryOwned?: boolean;
    sessionFork?: NonNullable<CreateCliExecutionRunBackendParams['start']>['sideQuestionNativeFork'];
    generationSignal?: AbortSignal;
    services?: Promise<PluginServices>;
    createExecutionRunContext?: NativeAgentExecutionRunContextLeaseFactory;
    createSessionContext?: NativeAgentSessionContextLeaseFactory;
    bindInvocationServices?: NativeAgentSessionContextLeaseFactory['bindInvocationServices'];
    respondToPermissionRequest?: NativeAgentSessionContextLeaseFactory['respondToPermissionRequest'];
    abortPendingPermissionRequests?: (reason: string) => Promise<void>;
    resolveStructuredInputForDispatch?: NativeAgentSessionContextLeaseFactory['resolveStructuredInputForDispatch'];
}>): ExecutionRunHostRuntime {
    const directExecutionRuns = params.runtime.executionRuns;
    const { savedReviewDocument } = params;
    const bounded = params.options.start?.runClass === 'bounded';
    // Session-derived Runs receive intent through the host profile's prepared prompt.
    // Only the explicit executionRuns facet (e.g. native review engines) consumes
    // intent metadata as its own structured payload; Session media is separate.
    const initialStructuredInput = params.options.start?.structuredInput
        ?? (!params.executionRunContextV1 && !params.sessionTurnRecoveryOwned
            ? params.options.start?.intentInput : undefined);

    if (!params.executionRunContextV1 && !directExecutionRuns) {
        throw new Error(`Agent runtime '${params.lease.agentId}' does not support execution runs`);
    }
    if (params.retainedConversation && !params.executionRunContextV1) {
        throw createExecutionRunCodedError('execution_run_protocol_unsupported', 'Agent does not support retained detached conversations');
    }
    const runId = readRequiredString(params.options.runId, 'a run id');
    const profileId = readRequiredString(
        // Host intent keys use underscores; portable contribution ids use hyphens.
        params.options.start?.profileId ?? params.options.start?.intent?.replaceAll('_', '-'),
        'an execution profile id',
    );
    const profile = resolveExecutionProfileReference(profileId, params.lease.pluginId);
    const launchEnvironment = buildLaunchEnvironment(params.options);
    const configuration = resolveNativeExecutionRunConfiguration(params.options);
    const boundedOpenInputs = Object.freeze({
        ...(params.options.resolveRunnerExecutable ? { resolveRunnerExecutable: params.options.resolveRunnerExecutable } : {}),
        ...(params.options.runnerAgentTarget ? { runnerAgentTarget: params.options.runnerAgentTarget } : {}),
        ...(params.options.runnerConnectedAccountPurposes ? { runnerConnectedAccountPurposes: params.options.runnerConnectedAccountPurposes } : {}),
        ...(params.options.runnerConnectedAccountMaterialization ? { runnerConnectedAccountMaterialization: params.options.runnerConnectedAccountMaterialization } : {}),
        stateSharing: resolveNativeAgentSessionStateSharingPolicy(params.lease.agentId),
        ...(launchEnvironment ? { launchEnvironment } : {}),
        ...(params.options.runtimeDescriptorV1
            ? { runtimeDescriptorV1: params.options.runtimeDescriptorV1 }
            : {}),
        ...(params.options.modelSelection && 'providerConnectionId' in params.options.modelSelection
            ? { modelSelection: params.options.modelSelection }
            : {}),
        ...(configuration
            ? { configuration: projectNativeAgentProviderBindingConfiguration({ ...configuration,
                ...(params.options.workspaceWrites !== undefined ? { workspaceWrites: params.options.workspaceWrites } : {}),
            }, params.options.providerBinding) }
            : {}),
        ...(params.options.providerBinding
            ? { providerBinding: params.options.providerBinding }
            : {}),
        ...(params.options.causalPermissionAuthority
            ? { causalPermissionAuthority: params.options.causalPermissionAuthority }
            : {}),
    });
    const openReviewWork = params.options.start?.openReviewWork;
    const sanitizeProviderDiagnosticText =
        params.options.sanitizeProviderDiagnosticText ?? ((value: string) => value);
    const ownedAbortController = new AbortController();
    const signal = params.generationSignal
        ? AbortSignal.any([ownedAbortController.signal, params.generationSignal])
        : ownedAbortController.signal;
    const servicesPromise =
        params.services
        ?? Promise.resolve(createUnavailablePluginServices());
    const listeners = new Set<(message: AgentMessage) => void>();
    let provisionPromise: Promise<Readonly<{ runtimeId: string }>> | null = null;
    let openRequest: AgentExecutionRunOpenRequest | null = null;
    type NativeRun =
        | Readonly<{ kind: 'finite'; runtime: AgentExecutionRunRuntime }>
        | Readonly<{ kind: 'conversation'; runtime: AgentExecutionRunConversationRuntimeV1 }>;
    let nativeRuntimePromise: Promise<NativeRun> | null = null;
    let nativeRuntime: NativeRun | null = null;
    let watchDisposable: { dispose(): void | Promise<void> } | null = null;
    let executionRunContextLease: NativeAgentExecutionRunContextLease | null = null;
    let nativeContextPromise: Promise<AgentExecutionRunRuntimeContextV1> | null = null;
    let observeFiniteUsage: ReturnType<typeof createNativeAgentSessionUsageObserver> | undefined;
    let lastSequence = -1;
    let terminal = false;
    let disposed = false;
    let disposePromise: Promise<void> | null = null;
    let openingInitialInput = false;
    let providerWorkObserved = false;
    let rejectedStart: ExecutionRunRejectedStartError | null = null;
    let checkpointId: string | null = null;
    let recovery: AbortController | null = null;
    let admittedInputMeta: (NonNullable<Parameters<AgentExecutionRunRuntime['send']>[1]> & Readonly<{
        effectiveCallerPermissionMode?: string;
        actionRequestAttributionV1?: ActionRequestAttributionV1;
    }>) | undefined;
    const turnInteraction = createNativeAgentTurnInteraction(runId);
    let conversationTurnSettlement: Promise<void> | null = null;
    const processOwner = params.options.scope === 'detached'
        ? params.options.nativeProcessOwner ?? createNativeProcessCustodyForHost() : null;
    const runtimeEventListeners = new Set<(event: ExecutionRunHostRuntimeEvent) => void>();
    let turnSettled = false;
    let resolveTerminal!: () => void;
    let rejectTerminal!: (error: Error) => void;
    let terminalPromise!: Promise<void>;
    function resetTurnCompletion(): void {
        terminalPromise = new Promise<void>((resolve, reject) => {
            resolveTerminal = resolve;
            rejectTerminal = reject;
        });
        void terminalPromise.catch(() => undefined);
    }
    resetTurnCompletion();

    function rejectTurnCompletion(error: Error): void {
        // A later native death cannot change a completed turn's promise, but
        // must remain a failure for the next input's completion observer.
        if (turnSettled) { resetTurnCompletion(); turnSettled = false; }
        rejectTerminal(error);
    }

    function logProviderFailure(phase: 'open' | 'send' | 'stop' | 'event' | 'cleanup', code: string): void {
        logger.warn('[EXECUTION RUN] provider failure', {
            runId,
            agentId: params.lease.agentId,
            phase,
            // Typed cause only: provider text/details may contain Account data or credentials.
            code: sanitizeProviderDiagnosticText(code),
            selectedMembers: readConnectedServiceChildMemberLogContextFromEnv(launchEnvironment?.values ?? {}),
        });
    }

    async function cleanUpNative(effect: () => void | Promise<void>): Promise<void> {
        try {
            await effect();
        } catch (error) {
            logProviderFailure('cleanup', readExecutionRunErrorCode(error) ?? 'agent_execution_run_cleanup_failed');
        }
    }

    function assertUsable(): void {
        if (disposed) throw new Error('Native Agent execution run is disposed');
        if (!params.lease.isCurrent()) {
            throw new Error(`Agent runtime '${params.lease.agentId}' belongs to a retired generation`);
        }
        signal.throwIfAborted();
    }

    function emit(message: AgentMessage): void {
        for (const listener of listeners) {
            try {
                listener(message);
            } catch {
                // One host projection cannot interrupt terminal settlement or later listeners.
            }
        }
    }

    async function resolveInputForDispatch(input: AgentSessionInput, localId: string): Promise<AgentSessionInput> {
        const resolved = params.resolveStructuredInputForDispatch
            ? await params.resolveStructuredInputForDispatch({ input, localId, signal })
            : input;
        return withSupportedNativeOutputSchema(resolved, params.options.selectedModelSupportsStructuredOutput);
    }

    function readActiveTurnAdmissionWitness(): AgentInvocationTurnAdmissionWitness | null {
        const activeInputTurn = turnInteraction.read();
        if (!activeInputTurn || terminal || disposed) return null;
        return {
            inputId: activeInputTurn.inputId, turnId: activeInputTurn.turnId,
            userMessageSeq: null, userMessageSeqs: [],
            callerPermissionMode: normalizeExecutionRunPermissionMode(admittedInputMeta?.effectiveCallerPermissionMode ?? params.options.permissionMode),
            ...(admittedInputMeta?.causalPermissionAuthority
                ? { causalPermissionAuthority: admittedInputMeta.causalPermissionAuthority } : {}),
            ...(admittedInputMeta?.actionRequestAttributionV1
                ? { actionRequestAttributionV1: admittedInputMeta.actionRequestAttributionV1 } : {}),
        };
    }

    function failRuntime(failure: string | Error, code?: string): void {
        if (terminal) return;
        terminal = true;
        const error = typeof failure === 'string' ? createExecutionRunCodedError(code ?? 'execution_run_failed', failure) : failure;
        emit({ type: 'status', status: 'error', detail: error.message });
        rejectTurnCompletion(error);
    }

    function settleEvent(normalizedEvent: Exclude<AgentExecutionRunEvent, { kind: 'usage-observed' }>): void {
        const message = toHostMessage(normalizedEvent, sanitizeProviderDiagnosticText);
        if (message) emit(message);
        if (normalizedEvent.kind === 'run-complete' || normalizedEvent.kind === 'run-cancelled') {
            if (!params.retainedConversation) turnInteraction.retire();
            // A retained conversation settles this input, while its host Run
            // remains available. Only the finite facet equates the two lifetimes.
            terminal = !params.retainedConversation;
            turnSettled = true;
            if (normalizedEvent.kind === 'run-cancelled' && params.retainedConversation) {
                const error = normalizedEvent.diagnostic
                    ? createExecutionRunDiagnosticError(normalizedEvent.diagnostic, normalizedEvent.emittedAtMs, params.lease.agentId)
                    : undefined;
                rejectTerminal(new ExecutionRunTurnCancelledError(error));
            } else if (normalizedEvent.kind === 'run-complete' && !params.sessionTurnRecoveryOwned && params.options.connectedServiceRuntimeTurnCompleted) {
                void params.options.connectedServiceRuntimeTurnCompleted().then(resolveTerminal, resolveTerminal);
            } else resolveTerminal();
        } else if (normalizedEvent.kind === 'run-failed') {
            if (!params.retainedConversation) turnInteraction.retire();
            terminal = true;
            rejectTurnCompletion(normalizedEvent.diagnostic ? createExecutionRunDiagnosticError({
                ...normalizedEvent.diagnostic,
                message: diagnosticMessage(normalizedEvent.diagnostic, sanitizeProviderDiagnosticText),
            }, normalizedEvent.emittedAtMs, params.lease.agentId) : createExecutionRunCodedError(
                'agent_execution_run_failed', diagnosticMessage(undefined, sanitizeProviderDiagnosticText)));
        }
    }

    async function retireNative(): Promise<void> {
        const previous = await nativeRuntimePromise;
        await watchDisposable?.dispose();
        watchDisposable = null;
        nativeRuntime = null;
        nativeRuntimePromise = null;
        await previous?.runtime.dispose();
        await executionRunContextLease?.dispose();
        executionRunContextLease = null;
        nativeContextPromise = null;
    }

    async function resumeNative(nativeIdentity: string, environment: AgentLaunchEnvironment | undefined): Promise<void> {
        lastSequence = -1;
        openRequest = {
            kind: 'resume', runId, cwd: params.options.cwd, profile,
            ...boundedOpenInputs,
            ...(environment ? { launchEnvironment: environment } : {}),
            checkpointId: nativeIdentity,
        };
        await openNative(openRequest);
    }

    async function recoverNativeFailure(
        failure: Extract<AgentExecutionRunEvent, { kind: 'run-failed' | 'run-cancelled' }>,
        nativeIdentity: string,
        attempt: AbortController,
    ): Promise<void> {
        const recoverySignal = AbortSignal.any([signal, attempt.signal]);
        try {
            const continued = await continueNativeRuntimeAfterFailure({
                input: {
                    diagnostic: failure.diagnostic!,
                    providerSessionId: nativeIdentity,
                    interruptedOriginId: admittedInputMeta?.localInputId ?? params.options.start?.localInputId ?? `${runId}-initial-input`,
                    signal: recoverySignal,
                },
                prepare: params.options.prepareRuntimeFailureRecovery!,
                retireNative,
                resumeNative: environment => resumeNative(nativeIdentity, environment),
                async sendContinuation(input) {
                    recovery = null;
                    admittedInputMeta = {
                        ...admittedInputMeta,
                        localInputId: `runtime-continuation:${randomUUID()}`,
                    };
                    const result = await sendNative(nativeRuntime!, { text: input }, {
                        ...admittedInputMeta,
                        signal: recoverySignal,
                    });
                    if (result.status !== 'admitted' && !terminal) {
                        settleEvent({ ...failure, ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}) });
                    }
                },
            });
            if (!continued && !terminal && recovery === attempt) {
                recovery = null;
                settleEvent(failure);
            }
        } catch (error) {
            if (terminal || disposed || recoverySignal.aborted) return;
            recovery = null;
            const diagnostic = error instanceof Error && 'code' in error && typeof error.code === 'string'
                ? sanitizeNativeProviderDiagnostic({ code: error.code, message: error.message, severity: 'error' }, sanitizeProviderDiagnosticText)
                : failure.diagnostic;
            settleEvent({ ...failure, ...(diagnostic ? { diagnostic } : {}) });
        }
    }

    function handleEvent(event: AgentExecutionRunEvent, allowRecovery = true): void {
        const parsed = AgentExecutionRunEventSchema.safeParse(event);
        if (!parsed.success) {
            failRuntime(`Native Agent execution run '${runId}' emitted an invalid runtime event`);
            return;
        }
        const normalizedEvent = 'diagnostic' in parsed.data && parsed.data.diagnostic
            ? { ...parsed.data, diagnostic: sanitizeNativeProviderDiagnostic(parsed.data.diagnostic, sanitizeProviderDiagnosticText) }
            : parsed.data;
        if (normalizedEvent.runId !== runId) {
            failRuntime(`Native Agent execution run emitted an event for unexpected run '${normalizedEvent.runId}'`);
            return;
        }
        if (normalizedEvent.sequence <= lastSequence) {
            failRuntime(`Native Agent execution run '${runId}' emitted a non-monotonic event sequence`);
            return;
        }
        if (terminal) return;
        lastSequence = normalizedEvent.sequence;
        if (normalizedEvent.kind === 'usage-observed') {
            try {
                if (observeFiniteUsage) observeFiniteUsage(normalizedEvent);
                else params.options.start?.observeWorkflowUsage?.({
                    turnId: normalizedEvent.turnId ?? null,
                    observation: toNativeAgentUsageObservation(normalizedEvent, params.lease.agentId),
                });
            } catch {
                // Usage publication cannot change the Run's lifecycle.
            }
            return;
        }
        if (normalizedEvent.kind === 'checkpoint') checkpointId = normalizedEvent.checkpointId;
        if (recovery && normalizedEvent.kind === 'run-cancelled') return;
        if (normalizedEvent.kind === 'run-progress' || normalizedEvent.kind === 'output-delta'
            || normalizedEvent.kind === 'output-message-committed'
            || normalizedEvent.kind === 'run-complete' || normalizedEvent.kind === 'run-cancelled') {
            providerWorkObserved = true;
        }
        if (normalizedEvent.kind === 'run-failed' && openingInitialInput && !providerWorkObserved) {
            const rejection = readExecutionRunRejectedStartDiagnostic(normalizedEvent.diagnostic);
            if (rejection) {
                logProviderFailure('event', rejection.executionRunErrorCode);
                rejectedStart = rejection;
                terminal = true;
                rejectTurnCompletion(rejection);
                return;
            }
        }
        if (normalizedEvent.kind === 'run-failed') {
            if (!params.retainedConversation) turnInteraction.retire();
            logProviderFailure('event', normalizedEvent.diagnostic?.code ?? 'agent_execution_run_failed');
        }
        if (allowRecovery && normalizedEvent.kind === 'run-failed' && normalizedEvent.diagnostic && checkpointId
            // This typed ACP outcome is admission uncertainty, not an accepted
            // turn failure. Provider health facts cannot authorize continuation.
            && normalizedEvent.diagnostic.code !== 'acp_input_custody_unknown'
            && normalizedEvent.diagnostic.code !== 'acp_input_rejected_before_effect'
            && params.supportsResume && params.options.prepareRuntimeFailureRecovery
            && !params.sessionTurnRecoveryOwned && !recovery) {
            const attempt = new AbortController();
            recovery = attempt;
            void recoverNativeFailure(normalizedEvent, checkpointId, attempt);
            return;
        }
        settleEvent(normalizedEvent);
    }

    function handleConversationEvent(event: AgentExecutionRunConversationEventV1): void {
        if (terminal || disposed) return;
        if ('diagnostic' in event && event.diagnostic) {
            event = { ...event, diagnostic: sanitizeNativeProviderDiagnostic(event.diagnostic, sanitizeProviderDiagnosticText) };
        } else if ('issue' in event) {
            event = { ...event, issue: sanitizeNativeProviderDiagnostic(event.issue, sanitizeProviderDiagnosticText) };
        }
        type RunEventInput<Event = AgentExecutionRunEvent> = Event extends AgentExecutionRunEvent
            ? Omit<Event, 'sequence' | 'runId' | 'emittedAtMs'> : never;
        const emitRunEvent = (value: RunEventInput, allowRecovery = true): void => {
            handleEvent({ ...value, runId, sequence: lastSequence + 1, emittedAtMs: event.emittedAtMs ?? Date.now() }, allowRecovery);
        };
        if (event.kind === 'usage-observed') {
            emitRunEvent(event);
            return;
        }
        if (event.kind === 'provider-session-id') {
            emitRunEvent({ kind: 'checkpoint', checkpointId: event.providerSessionId });
            return;
        }
        const active = turnInteraction.observe(event);
        if (event.kind === 'runtime-ended') {
            // A correlated turn failure already owns recovery; native process
            // exit can repeat that failure while the old runtime is retiring.
            if (recovery) return;
            const allowRecovery = active !== null;
            const fail = () => {
                emitRunEvent({ kind: 'run-failed',
                    diagnostic: event.diagnostic ?? { code: 'agent_execution_run_ended', severity: 'error' } }, allowRecovery);
                // A recovered turn keeps its controller. A definitive end also
                // wakes the Run owner when no turn-completion waiter is active.
                if (terminal) for (const listener of runtimeEventListeners) listener({
                    ...event, emittedAtMs: event.emittedAtMs ?? Date.now(),
                });
            };
            // Native completion can precede its durable host acknowledgement.
            // Preserve that completed input, then expose idle death to future
            // observers without replaying the previous input through recovery.
            if (!allowRecovery && conversationTurnSettlement) void conversationTurnSettlement.then(fail);
            else fail();
            return;
        }
        if (!active) return;
        if (event.kind === 'input-accepted' || event.kind === 'input-rejected' || event.kind === 'input-custody-unknown') {
            const evidence = { ...event, emittedAtMs: event.emittedAtMs ?? Date.now() };
            for (const listener of runtimeEventListeners) listener(evidence);
            if (event.kind === 'input-accepted') return;
        }
        if (event.kind === 'input-rejected' || event.kind === 'input-custody-unknown' || event.kind === 'input-delivery-failed') {
            // Typed non-admission/custody facts prohibit continuation regardless
            // of the provider diagnostic's vocabulary or retryability.
            emitRunEvent({ kind: 'run-failed', diagnostic: event.kind === 'input-rejected' ? event.diagnostic : event.issue }, false);
            return;
        }
        switch (event.kind) {
            case 'tool-call':
            case 'tool-result': {
                const message = sessionEventToHostMessage(event, sanitizeProviderDiagnosticText);
                if (message) emit(message);
                return;
            }
            case 'message-delta':
                if (event.sidechainId !== undefined) return;
                emitRunEvent({ kind: 'output-delta', channel: event.channel, text: event.text,
                    ...(event.messageId ? { messageId: event.messageId } : {}),
                    ...(event.phase ? { phase: event.phase } : {}) });
                return;
            case 'transcript-message-committed':
                if (event.sidechainId !== undefined || event.role !== 'assistant') return;
                emitRunEvent({ kind: 'output-message-committed', channel: 'assistant', text: event.text, messageId: event.messageId });
                return;
            case 'turn-start':
                if (event.continuationId === undefined) {
                    const evidence = { ...event, startingInputId: active.inputId, emittedAtMs: event.emittedAtMs ?? Date.now() };
                    for (const listener of runtimeEventListeners) listener(evidence);
                }
                emitRunEvent({ kind: 'run-progress' });
                return;
            case 'turn-progress':
                emitRunEvent({ kind: 'run-progress' });
                return;
            case 'turn-complete':
            case 'turn-cancelled':
            case 'turn-failed': {
                const settle = () => emitRunEvent(event.kind === 'turn-failed'
                    ? { kind: 'run-failed', diagnostic: event.diagnostic }
                    : event.kind === 'turn-cancelled'
                        ? { kind: 'run-cancelled', ...(event.diagnostic ? { diagnostic: event.diagnostic } : {}) }
                        : bounded && event.lengthStop
                            ? { kind: 'run-failed', diagnostic: event.lengthStop }
                            : { kind: 'run-complete' });
                const onTurnTerminal = (params.createExecutionRunContext ?? params.createSessionContext)?.onTurnTerminal;
                if (onTurnTerminal) {
                    const settlement = cleanUpNative(() => onTurnTerminal(active.turnId)).then(settle);
                    conversationTurnSettlement = settlement;
                    void settlement.then(() => { if (conversationTurnSettlement === settlement) conversationTurnSettlement = null; });
                } else settle();
                return;
            }
        }
    }

    async function sendNative(
        opened: NativeRun,
        input: AgentSessionInput,
        options: Parameters<AgentExecutionRunRuntime['send']>[1],
    ): Promise<Awaited<ReturnType<AgentExecutionRunRuntime['send']>>> {
        // The caller's current mode is host-private admission metadata. Only
        // the existing public SDK options cross the Agent boundary, including
        // when recovery resends the host's admitted input metadata.
        const providerOptions = {
            ...(options?.signal ? { signal: options.signal } : {}),
            ...(options?.localInputId ? { localInputId: options.localInputId } : {}),
            ...(options?.resultContract ? { resultContract: options.resultContract } : {}),
            ...(options?.causalPermissionAuthority ? { causalPermissionAuthority: options.causalPermissionAuthority } : {}),
        };
        if (opened.kind === 'finite') {
            const turn = turnInteraction.begin(options?.localInputId);
            const result = await turnInteraction.send(turn, () => opened.runtime.send(input, { ...providerOptions, localInputId: turn.inputId }));
            return result.status !== 'admitted' && result.diagnostic
                ? { ...result, diagnostic: sanitizeNativeProviderDiagnostic(result.diagnostic, sanitizeProviderDiagnosticText) }
                : result;
        }
        if (conversationTurnSettlement) await conversationTurnSettlement;
        if (terminal) {
            await terminalPromise;
            throw new Error(`Native Agent execution run '${runId}' has already terminated`);
        }
        if (turnInteraction.read()) return { status: 'unavailable' as const };
        const authority = resolveExecutionRunInputAuthority({
            permissionMode: params.options.permissionMode,
            ...(options?.causalPermissionAuthority !== undefined
                ? { causalPermissionAuthority: options.causalPermissionAuthority } : {}),
            ...(admittedInputMeta?.effectiveCallerPermissionMode !== undefined
                ? { effectiveCallerPermissionMode: admittedInputMeta.effectiveCallerPermissionMode } : {}),
        });
        if (!authority.ok) return { status: 'rejected', diagnostic: {
            code: authority.errorCode, message: authority.error, severity: 'error',
        } };
        if (turnSettled) { resetTurnCompletion(); turnSettled = false; }
        const turn = turnInteraction.begin(options?.localInputId);
        try {
            const request = createNativeAgentInputRequest(turn, input, { kind: 'newTurn', turnId: turn.turnId }, options?.causalPermissionAuthority);
            const result = await turnInteraction.send(turn, () => opened.runtime.send(request, {
                ...providerOptions, permissionIntent: normalizeExecutionRunPermissionMode(authority.effectiveCallerPermissionMode),
            }));

            return result.status !== 'admitted' && result.diagnostic
                ? { ...result, diagnostic: sanitizeNativeProviderDiagnostic(result.diagnostic, sanitizeProviderDiagnosticText) }
                : result;
        } catch (error) {
            const failure = sanitizeThrownError(error, sanitizeProviderDiagnosticText, { runId });
            failRuntime(failure);
            throw failure;
        }
    }

    async function cancelNative(opened: NativeRun, inputIds?: readonly string[]): Promise<boolean> {
        let result: (AgentExecutionRunStopResult & Readonly<{ diagnostic?: AgentRuntimeDiagnosticDataV1 }>) | null;
        try {
            result = opened.kind === 'finite'
                ? await opened.runtime.stop({ signal })
                : await turnInteraction.cancel(async turnId => await opened.runtime.cancel?.({ turnId, reason: 'user' }, { signal })
                    ?? { status: 'unsupported' as const }, inputIds);
        } catch (error) {
            logProviderFailure('stop', readExecutionRunErrorCode(error) ?? 'agent_execution_run_stop_failed');
            throw sanitizeThrownError(error, sanitizeProviderDiagnosticText, { runId });
        }
        if (result?.status === 'unavailable' || result?.status === 'unsupported') {
            if ('diagnostic' in result && result.diagnostic) {
                throw createExecutionRunDiagnosticError(sanitizeNativeProviderDiagnostic(
                    result.diagnostic, sanitizeProviderDiagnosticText,
                ), Date.now(), params.lease.agentId);
            }
            throw new Error(`Native Agent execution run stop is ${result.status}`);
        }
        return result !== null;
    }

    async function prepareNativeContext(): Promise<AgentExecutionRunRuntimeContextV1> {
        assertUsable();
        nativeContextPromise ??= (async () => {
            const fallbackServices = await servicesPromise;
            assertUsable();
            const initialActionAttribution = admittedInputMeta
                ? admittedInputMeta.actionRequestAttributionV1
                : params.options.actionRequestAttributionV1;
            const sessionLease = !params.createExecutionRunContext && params.createSessionContext
                ? await params.createSessionContext({ services: fallbackServices, signal,
                    readSessionRuntime: () => null,
                    onInteractionUnavailable: () => failRuntime(
                        'Execution-run permission interaction target is unavailable', 'execution_run_interaction_unavailable'),
                    ...(initialActionAttribution ? { actionRequestAttributionV1: materializeActionRequestAttributionV1(initialActionAttribution) } : {}),
                }) : null;
            if (bounded && !params.sessionTurnRecoveryOwned) {
                const usagePublisher = resolveExecutionRunUsagePublisher({
                    start: params.options.start, agentId: params.lease.agentId, sessionUsage: sessionLease?.usagePublisher,
                });
                if (usagePublisher) {
                    observeFiniteUsage = createNativeAgentSessionUsageObserver(usagePublisher,
                        () => !disposed && !signal.aborted && params.lease.isCurrent());
                }
            }
            const context = params.createExecutionRunContext
                ? (executionRunContextLease = await params.createExecutionRunContext({
                    services: fallbackServices,
                    signal,
                    ...(!params.retainedConversation || bounded ? { onInteractionUnavailable: () => failRuntime(
                        'Execution-run permission interaction target is unavailable',
                        'execution_run_interaction_unavailable',
                    ) } : {}),
                    ...(params.retainedConversation ? { readActiveTurnAdmissionWitness } : {}),
                    ...(!params.retainedConversation && initialActionAttribution
                        ? { actionRequestAttributionV1: materializeActionRequestAttributionV1(initialActionAttribution) } : {}),
                })).context
                : sessionLease
                    ? (executionRunContextLease = { ...sessionLease, context: createNativeAgentInvocationContext({
                        lease: params.lease, onToolNormalizationSource: params.options.onToolNormalizationSource,
                        runId, signal: sessionLease.context.signal, services: sessionLease.context.services,
                        invokedAtMs: sessionLease.context.invokedAtMs,
                    }) }).context
                : createNativeAgentInvocationContext({
                    lease: params.lease,
                    onToolNormalizationSource: params.options.onToolNormalizationSource,
                    runId,
                    signal,
                    services: params.bindInvocationServices
                        ? await params.bindInvocationServices({ services: fallbackServices, signal,
                            ...(!params.retainedConversation && initialActionAttribution
                                ? { actionRequestAttributionV1: materializeActionRequestAttributionV1(initialActionAttribution) } : {}),
                            ...(params.retainedConversation ? { readActiveTurnAdmissionWitness } : {}) })
                        : fallbackServices,
                    invokedAtMs: Date.now(),
                });
            try {
                assertUsable();
                const qualifier = context.executionRun.services.nativeLaunch;
                if (processOwner && qualifier) bindAgentNativeProcessCustodyForHost(qualifier, processOwner);
            } catch (error) {
                const lease = executionRunContextLease;
                executionRunContextLease = null;
                await cleanUpNative(() => lease?.dispose());
                throw error;
            }
            return context;
        })();
        return await nativeContextPromise;
    }

    let ownedVendorSessionId: string | null = null;
    const observeVendorSessionId = (request: AgentExecutionRunOpenRequest, id: string): void => {
        ownedVendorSessionId ??= readNewRunTranscriptVendorId(request, id);
    };

    async function openNative(request: AgentExecutionRunOpenRequest): Promise<NativeRun> {
        assertUsable();
        if (nativeRuntimePromise) return await nativeRuntimePromise;
        nativeRuntimePromise = (async () => {
            const context = savedReviewDocument === undefined ? await prepareNativeContext() : null;
            const initialActionAttribution = admittedInputMeta
                ? admittedInputMeta.actionRequestAttributionV1
                : params.options.actionRequestAttributionV1;
            assertUsable();
            let providerCurrent: Awaited<ReturnType<NonNullable<
                CreateCliExecutionRunBackendParams['revalidateProviderBeforeOpen']
            >>> | undefined;
            try {
                if (context) providerCurrent = await params.options.revalidateProviderBeforeOpen?.();
            } catch (error) {
                throw sanitizeThrownError(error, sanitizeProviderDiagnosticText, { runId });
            }
            if (providerCurrent && !providerCurrent.ok) {
                throw createExecutionRunProviderRefusal(providerCurrent.error);
            }
            assertUsable();
            let opened: NativeRun;
            const initialTurn = !params.retainedConversation && request.kind === 'create'
                ? turnInteraction.begin(request.localInputId) : null;
            const jobEnvironment = bounded && params.supportsResume && savedReviewDocument === undefined
                ? await params.options.start?.prepareHeldChildJobEnvironment?.() : undefined;
            assertUsable();
            const admittedRequest = {
                ...request,
                ...(jobEnvironment && Object.keys(jobEnvironment).length ? {
                    launchEnvironment: {
                        values: { ...request.launchEnvironment?.values, ...jobEnvironment },
                        unset: (request.launchEnvironment?.unset ?? []).filter(name => !Object.hasOwn(jobEnvironment, name)),
                    },
                } : {}),
                ...(request.kind === 'create' ? {
                    input: withRunSkillIndex(request.input, executionRunContextLease?.skillIndex),
                    ...(initialTurn ? { localInputId: initialTurn.inputId } : {}),
                } : {}),
                ...(executionRunContextLease?.mcpServers ? { mcpServers: executionRunContextLease.mcpServers } : {}),
                ...(executionRunContextLease?.mcpServersStrictMode !== undefined ? { mcpServersStrictMode: executionRunContextLease.mcpServersStrictMode } : {}),
                ...(executionRunContextLease?.mcpToolPolicy ? { mcpToolPolicy: executionRunContextLease.mcpToolPolicy } : {}),
                ...(executionRunContextLease?.skills ? { skills: executionRunContextLease.skills } : {}),
            };
            if (savedReviewDocument !== undefined) {
                if (request.kind !== 'create' || !directExecutionRuns?.readSavedReview) {
                    throw createExecutionRunCodedError('review_import_unsupported', 'This reviewer cannot import saved results.');
                }
                let saved: ReturnType<NonNullable<AgentExecutionRunRuntimeFactory['readSavedReview']>>;
                try {
                    saved = directExecutionRuns.readSavedReview(savedReviewDocument);
                } catch {
                    throw createExecutionRunCodedError('review_import_invalid', 'The document is not a supported saved result for this reviewer.');
                }
                const unavailable = { code: 'review_import_unsupported', severity: 'error' as const };
                opened = { kind: 'finite', runtime: createFiniteExecutionRunHostRuntime({
                    request, signal, unsupportedSendDiagnostic: unavailable, mapFailure: () => unavailable,
                    async execute({ signal: importSignal, emit }) {
                        importSignal.throwIfAborted();
                        emit({ kind: 'output-delta', channel: 'assistant',
                            text: JSON.stringify({ ...saved, overviewMarkdown: saved.summary }) });
                        return { status: 'complete' };
                    },
                }) };
            } else if (params.executionRunContextV1 && context) {
                if (!('scope' in context) || context.scope.kind !== 'execution_run') {
                    throw new Error('Session-primary detached execution requires execution-run scope');
                }
                const factory = params.executionRunContextV1;
                const openConversation = () => factory.openConversation(admittedRequest, context);
                opened = params.retainedConversation
                    ? { kind: 'conversation', runtime: await openConversation() }
                    : { kind: 'finite', runtime: await createExecutionRunHostBackendFromConversationRuntime({
                        request: admittedRequest,
                        openConversation,
                        readCheckpointId: event => {
                            if (event.kind !== 'provider-session-id') return null;
                            observeVendorSessionId(request, event.providerSessionId);
                            return event.providerSessionId;
                        },
                    }) };
            } else if (context) {
                opened = { kind: 'finite', runtime: await directExecutionRuns!.open(admittedRequest, context) };
            } else {
                throw createExecutionRunCodedError('review_import_unsupported', 'This reviewer cannot import saved results.');
            }

            try {
                assertUsable();
                nativeRuntime = opened;
                openingInitialInput = request.kind === 'create';
                if (request.kind === 'resume') checkpointId = request.checkpointId;
                if (request.kind === 'create') admittedInputMeta = {
                    ...(initialActionAttribution
                        ? { actionRequestAttributionV1: materializeActionRequestAttributionV1(initialActionAttribution) } : {}),
                    ...(admittedInputMeta?.effectiveCallerPermissionMode !== undefined
                        ? { effectiveCallerPermissionMode: admittedInputMeta.effectiveCallerPermissionMode } : {}),
                    ...(initialTurn ? { localInputId: initialTurn.inputId }
                        : request.localInputId ? { localInputId: request.localInputId } : {}),
                    ...(request.resultContract ? { resultContract: request.resultContract } : {}),
                    ...(request.causalPermissionAuthority ? { causalPermissionAuthority: request.causalPermissionAuthority } : {}),
                };
                watchDisposable = opened.kind === 'finite'
                    ? opened.runtime.watch(event => { if (nativeRuntime === opened) handleEvent(event); })
                    : opened.runtime.watch(event => {
                        if (nativeRuntime !== opened) return;
                        if (event.kind === 'provider-session-id') observeVendorSessionId(request, event.providerSessionId);
                        handleConversationEvent(event);
                    });
                if (opened.kind === 'conversation' && request.kind === 'create') {
                    const result = await sendNative(opened, withRunSkillIndex(request.input, executionRunContextLease?.skillIndex), { ...admittedInputMeta, signal });
                    if (result.status !== 'admitted') {
                        throw createExecutionRunDiagnosticError(
                            result.diagnostic ?? { code: 'agent_execution_run_input_rejected', severity: 'error' },
                            Date.now(), params.lease.agentId,
                        );
                    }
                }
                if (rejectedStart) throw rejectedStart;
            } catch (error) {
                if (nativeRuntime === opened) nativeRuntime = null;
                const watch = watchDisposable;
                watchDisposable = null;
                if (watch) await cleanUpNative(() => watch.dispose());
                await cleanUpNative(() => opened.runtime.dispose());
                if (rejectedStart === error) throw error;
                throw sanitizeThrownError(error, sanitizeProviderDiagnosticText, { runId });
            } finally {
                openingInitialInput = false;
            }
            return opened;
        })().catch((error: unknown) => {
            // An open that failed cannot supply future terminal events. Settle
            // the same completion fence observed by long-lived input custody.
            // The explicit pre-start rejection retains its identity for pool recovery.
            if (error === rejectedStart) throw error;
            const failure = sanitizeThrownError(error, sanitizeProviderDiagnosticText, { runId });
            const code = readExecutionRunErrorCode(failure) ?? 'agent_execution_run_open_failed';
            logProviderFailure('open', code);
            failRuntime(failure);
            throw failure;
        });
        return await nativeRuntimePromise;
    }

    return Object.freeze({
        ...(processOwner ? { stopOwnedProcesses: processOwner.custody.requestStop } : {}),
        permissionCapability: params.respondToPermissionRequest ? 'responds' as const : 'static' as const,
        ...(params.respondToPermissionRequest
            ? {
                async respondToPermission(requestId: string, approved: boolean, response?: PermissionResult) {
                    return toRuntimePermissionResponseOutcome(await params.respondToPermissionRequest!(requestId, approved, response));
                },
            }
            : {}),
        ...(params.abortPendingPermissionRequests
            ? { abortPendingPermissionRequests: params.abortPendingPermissionRequests }
            : {}),
        async readResumeSupport() {
            return params.supportsResume;
        },
        readOwnedVendorSessionId: () => ownedVendorSessionId,
        async prepareInputBudget() {
            assertUsable();
            if (savedReviewDocument !== undefined) return undefined;
            const maxInputUnicodeCharacters = await params.readMaxInputUnicodeCharacters?.();
            assertUsable();
            if (maxInputUnicodeCharacters == null) return undefined;
            await prepareNativeContext();
            assertUsable();
            return runInputBudget(maxInputUnicodeCharacters, executionRunContextLease?.skillIndex);
        },
        async provisionRuntime(options) {
            assertUsable();
            provisionPromise ??= (async () => {
                if (options?.resumeRuntimeId) {
                    if (!params.supportsResume) throw new Error('Backend does not support resume');
                    openRequest = Object.freeze({
                        kind: 'resume' as const,
                        runId,
                        cwd: params.options.cwd,
                        profile,
                        ...boundedOpenInputs,
                        checkpointId: options.resumeRuntimeId,
                    });
                    await openNative(openRequest);
                } else if (params.sessionFork) {
                    openRequest = Object.freeze({
                        kind: 'fork' as const,
                        runId,
                        cwd: params.options.cwd,
                        profile,
                        ...boundedOpenInputs,
                        sourceRunId: params.sessionFork.source.sessionId,
                        checkpointId: params.sessionFork.source.providerSessionId,
                    });
                    await openNative(openRequest);
                } else if (options?.initialPrompt !== undefined) {
                    const localId = params.options.start?.localInputId ?? `${runId}-initial-input`;
                    const input = await resolveInputForDispatch(
                        buildInput(
                            options.initialPrompt,
                            initialStructuredInput,
                        ),
                        localId,
                    );
                    openRequest = Object.freeze({
                        kind: 'create' as const,
                        runId,
                        cwd: params.options.cwd,
                        profile,
                        ...boundedOpenInputs,
                        input,
                        ...(openReviewWork ? { openReviewWork } : {}),
                        ...(params.options.start?.localInputId
                            ? { localInputId: params.options.start.localInputId }
                            : {}),
                        ...(params.options.start?.resultContract
                            ? { resultContract: params.options.start.resultContract }
                            : {}),
                    });
                    await openNative(openRequest);
                }
                return Object.freeze({ runtimeId: runId });
            })();
            return await provisionPromise;
        },
        getRuntimeLifetimeSignal: () => signal,
        readActiveTurnAdmissionWitness,
        async deliverInput(runtimeId, admittedInput, meta) {
            if (meta?.actionRequestAttributionV1) meta = { ...meta,
                actionRequestAttributionV1: materializeActionRequestAttributionV1(meta.actionRequestAttributionV1) };
            assertUsable();
            if (!provisionPromise || runtimeId !== runId) {
                throw new Error(`Native Agent execution run '${runId}' is not provisioned for runtime '${runtimeId}'`);
            }
            await provisionPromise;
            if (terminal) {
                if (!meta?.managedChildJobWake || !turnSettled || !checkpointId || !params.supportsResume
                    || !bounded || !params.options.start?.prepareHeldChildJobEnvironment) {
                    throw new Error(`Native Agent execution run '${runId}' has already terminated`);
                }
                const nativeIdentity = checkpointId;
                const environment = openRequest?.launchEnvironment;
                await retireNative();
                assertUsable();
                terminal = false;
                turnSettled = false;
                resetTurnCompletion();
                await resumeNative(nativeIdentity, environment);
            }
            const localId = meta?.localId ?? params.options.start?.localInputId ?? `${runId}-input`;
            // Only deferred creation may use the Start payload. An opened
            // conversation, including a resume, consumes this input's payload.
            const carriedInput = openRequest === null && admittedInput.structuredInput === undefined
                ? { ...admittedInput, ...buildInput(
                    admittedInput.text,
                    initialStructuredInput,
                ) }
                : admittedInput;
            let input: AgentSessionInput;
            try {
                input = await resolveInputForDispatch(carriedInput, localId);
            } catch (error) {
                return rejectStructuredInputBeforeProviderEffect(error);
            }
            if (!nativeRuntimePromise) {
                // This private admission field must survive deferred first
                // opening without entering the public SDK open request.
                admittedInputMeta = { ...meta, localInputId: localId };
                openRequest = Object.freeze({
                    kind: 'create' as const,
                    runId,
                    cwd: params.options.cwd,
                    profile,
                    ...boundedOpenInputs,
                    ...(openReviewWork ? { openReviewWork } : {}),
                    ...(meta?.causalPermissionAuthority
                        ? { causalPermissionAuthority: meta.causalPermissionAuthority }
                        : {}),
                    ...(meta?.localId || params.options.start?.localInputId
                        ? { localInputId: meta?.localId ?? params.options.start?.localInputId }
                        : {}),
                    ...(meta?.resultContract || params.options.start?.resultContract
                        ? { resultContract: meta?.resultContract ?? params.options.start?.resultContract }
                        : {}),
                    input,
                });
                await openNative(openRequest);
                return { status: 'admitted' as const };
            }
            const opened = await nativeRuntimePromise;
            admittedInputMeta = { ...meta, localInputId: localId };
            let result: Awaited<ReturnType<AgentExecutionRunRuntime['send']>>;
            try {
                result = await sendNative(opened, input, {
                    signal,
                    ...(meta?.localId ? { localInputId: meta.localId } : {}),
                    ...(meta?.resultContract ? { resultContract: meta.resultContract } : {}),
                    ...(meta?.causalPermissionAuthority
                        ? { causalPermissionAuthority: meta.causalPermissionAuthority }
                        : {}),
                });
            } catch (error) {
                logProviderFailure('send', readExecutionRunErrorCode(error) ?? 'agent_execution_run_send_failed');
                throw sanitizeThrownError(error, sanitizeProviderDiagnosticText, { runId });
            }
            if (result.status === 'admitted') return { status: 'admitted' as const };
            const diagnostic = result.diagnostic ?? { code: 'agent_execution_run_input_rejected', severity: 'error' as const };
            logProviderFailure('send', diagnostic.code);
            return { status: result.status, diagnostic, retryable: false };
        },
        get cancelActiveTurn() {
            const opened = nativeRuntime;
            if (opened?.kind !== 'conversation' || !opened.runtime.cancel) return undefined;
            return async (runtimeId: string, inputIds: readonly string[]) => {
                assertUsable();
                if (runtimeId !== runId || nativeRuntime !== opened) return false;
                return await cancelNative(opened, inputIds);
            };
        },
        async cancel(runtimeId) {
            assertUsable();
            if (!provisionPromise || runtimeId !== runId) return;
            if (recovery) {
                recovery.abort(new Error('Execution Run recovery cancelled'));
                recovery = null;
                terminal = true;
                emit({ type: 'status', status: 'stopped' });
                resolveTerminal();
                return;
            }
            const opened = nativeRuntime ?? (nativeRuntimePromise ? await nativeRuntimePromise : null);
            if (opened) await cancelNative(opened);
        },
        subscribeMessages(handler) {
            listeners.add(handler);
            return () => listeners.delete(handler);
        },
        subscribeRuntimeEvents(handler) {
            runtimeEventListeners.add(handler);
            return () => runtimeEventListeners.delete(handler);
        },
        async waitForTurnCompletion() {
            if (!nativeRuntimePromise && !recovery) return;
            await terminalPromise;
        },
        async dispose() {
            if (disposePromise) return disposePromise;
            disposed = true;
            // The existing terminal fence settles completion waiters first, so
            // waiter settlement and controller retirement are independent of
            // any never-settling provider open or dispose below.
            if (nativeRuntimePromise && !terminal) {
                terminal = true;
                rejectTurnCompletion(createDisposedError());
            }
            recovery?.abort(new Error('Execution Run recovery disposed'));
            recovery = null;
            const watch = watchDisposable;
            watchDisposable = null;
            listeners.clear();
            runtimeEventListeners.clear();
            disposePromise = Promise.resolve().then(async () => {
                // Finite cleanup uses the invocation's services after its work
                // signal is cancelled. Keep those services and credentials alive
                // until the finite owner confirms settlement. Controller terminal
                // publication does not wait on this disposal promise.
                if (nativeRuntime?.kind === 'finite' && nativeRuntime.runtime.waitForSettlement) {
                    const runtime = nativeRuntime.runtime;
                    void Promise.resolve().then(() => runtime.stop()).catch(() => undefined);
                    try {
                        await runtime.waitForSettlement?.();
                    } catch {
                        // Cleanup failure never replaces the Run's terminal result.
                    }
                }
                ownedAbortController.abort(new Error('Native Agent execution run disposed'));
                // Cleanup is attempted exactly once, best effort: it must not
                // block this return on a provider open that never settles, and a
                // provider cleanup failure is logged nowhere the caller depends
                // on. A late-settling open is disposed when it settles.
                const cleanupOpened = (opened: NativeRun | null): void => {
                    if (!opened) return;
                    void Promise.resolve().then(() => opened.runtime.dispose()).catch(() => undefined);
                };
                if (nativeRuntime) {
                    cleanupOpened(nativeRuntime);
                } else if (nativeRuntimePromise) {
                    void nativeRuntimePromise.then(cleanupOpened, () => undefined);
                }
                if (watch) {
                    void Promise.resolve().then(() => watch.dispose()).catch(() => undefined);
                }
                const contextLease = executionRunContextLease;
                executionRunContextLease = null;
                if (contextLease) {
                    if (params.sessionTurnRecoveryOwned) await contextLease.dispose();
                    else void contextLease.dispose().catch(() => undefined);
                }
            });
            await disposePromise;
        },
    });
}

function readNewRunTranscriptVendorId(
    request: AgentExecutionRunOpenRequest | AgentSessionOpenRequest | undefined,
    vendorSessionId: string | null | undefined,
): string | null {
    if (!request || !vendorSessionId || request.kind === 'resume') return null;
    if (request.kind === 'fork') {
        const parentVendorSessionId = 'source' in request ? request.source.providerSessionId : request.checkpointId;
        if (!parentVendorSessionId || parentVendorSessionId === vendorSessionId) return null;
    }
    return vendorSessionId;
}

async function openNativeSessionWithForkFallback(params: Readonly<{
    request: AgentSessionOpenRequest;
    fork?: ExecutionRunBackendStartContext['sideQuestionNativeFork'];
    open(request: AgentSessionOpenRequest): Promise<AgentSessionRuntime>;
    assertCurrent(): void;
}>) {
    const { request, fork, open } = params;
    if (request.kind !== 'fork' || !fork) return { session: await open(request), request };
    let session: AgentSessionRuntime;
    try {
        session = await open(request);
    } catch (error) {
        // Only the SDK opener can report that it definitively created no child.
        if (readExecutionRunErrorCode(error) !== 'agent_session_fork_unavailable') throw error;
        params.assertCurrent();
        await fork.prepareReplay();
        params.assertCurrent();
        const { source: _source, runtimeDescriptorV1: _sourceDescriptor, ...common } = request;
        const fresh = { ...common, kind: 'create' as const };
        return { session: await open(fresh), request: fresh };
    }
    fork.onOpened();
    return { session, request };
}

/**
 * Host-owned finite Run projection for an Agent whose provider-native owner is
 * a Session runtime. A parent Session supplies its complete host context;
 * detached Runs supply only the run-scoped context required by the runtime.
 */
export function createNativeAgentSessionExecutionRunHostRuntime(params: Readonly<{
    runtime: AgentRuntime;
    lease: NativeAgentRuntimeLeaseIdentity;
    options: CreateCliExecutionRunBackendParams;
    supportsResume: boolean;
    readMaxInputUnicodeCharacters?: () => number | null | Promise<number | null>;
    generationSignal?: AbortSignal;
    services?: Promise<PluginServices>;
    createSessionContext: NativeAgentSessionContextLeaseFactory;
}>): ExecutionRunHostRuntime {
    const sessions = params.runtime.sessions;
    if (!sessions) {
        throw new Error(`Agent runtime '${params.lease.agentId}' does not support sessions`);
    }
    let preparedSessionContext: Readonly<{
        lease: NativeAgentSessionContextLease;
        executionRunContext: AgentExecutionRunRuntimeContextV1;
    }> | null = null;
    let sourceSession: AgentSessionRuntime | null = null;
    let ownedVendorSessionId: string | null = null;
    const executionRuns: AgentExecutionRunRuntimeFactory = Object.freeze({
        async open(
            request: AgentExecutionRunOpenRequest,
            executionContext: AgentExecutionRunRuntimeContextV1,
        ) {
                const fork = request.kind === 'fork' ? params.options.start?.sideQuestionNativeFork : undefined;
                if (request.kind === 'fork' && !fork) {
                    throw new Error('Session Run fork requires an admitted parent source');
                }
                const sessionContext = preparedSessionContext?.lease;
                if (!sessionContext || preparedSessionContext?.executionRunContext !== executionContext) {
                    throw new Error('Session Run context was not prepared by its host');
                }
                const readBoundaryError = (): Error | null => {
                    if (!params.lease.isCurrent()) {
                        return new Error(
                            `Agent runtime '${params.lease.agentId}' belongs to a retired generation`,
                        );
                    }
                    if (!executionContext.signal.aborted) return null;
                    return executionContext.signal.reason instanceof Error
                        ? executionContext.signal.reason
                        : Object.assign(
                            new Error('Agent execution run was aborted'),
                            { name: 'AbortError' },
                        );
                };
                const contextBoundaryError = readBoundaryError();
                if (contextBoundaryError) {
                    try {
                        await sessionContext.dispose();
                    } catch {
                        // Preserve the currentness/abort refusal after host-context cleanup was attempted.
                    }
                    throw contextBoundaryError;
                }
                const usagePublisher = resolveExecutionRunUsagePublisher({
                    start: params.options.start, agentId: params.lease.agentId, sessionUsage: sessionContext.usagePublisher,
                    keepsExistingSessionWorkflowUsage: true,
                });
                const observeUsage = usagePublisher
                    ? createNativeAgentSessionUsageObserver(usagePublisher, () => !readBoundaryError())
                    : undefined;
                let execution: AgentExecutionRunRuntime;
                const initialAdmission: { result?: Awaited<ReturnType<AgentSessionRuntime['send']>> } = {};
                let unsubscribeMcpToolPolicy: (() => void) | undefined;
                try {
                    const runScopedContext: AgentSessionRuntimeContext = Object.freeze({
                        ...withRunScopedSessionContext(sessionContext.context, request.runId),
                        // A finite child Run may reuse its parent's Session context
                        // services, but it never owns the parent's published work state.
                        workState: createRunScopedWorkStateService(executionContext.signal),
                    });
                    const openNativeSession = async (sessionRequest: AgentSessionOpenRequest) => {
                        sessionRequest = withSessionRunAgentEnvironment(sessionRequest, sessionContext.agentEnvironment);
                        const opened = await sessions.open(sessionRequest, runScopedContext);
                        sourceSession = opened;
                        let boundaryError = readBoundaryError();
                        if (!boundaryError) {
                            try { assertNativeAgentSessionModeAvailable(sessionRequest.configuration, sessionContext.publications); }
                            catch (error) {
                                await opened.dispose('runtime_recovery');
                                throw error;
                            }
                        }
                        if (!boundaryError && opened.skillsDelivered === false && sessionContext.skills && sessionContext.capabilityNoticeSession) {
                            await publishSkillLaunchNotice(sessionContext.capabilityNoticeSession, sessionContext.skills);
                            boundaryError = readBoundaryError();
                        }
                        if (boundaryError) {
                            void Promise.resolve().then(() => opened.dispose('runtime_recovery')).catch(() => undefined);
                            throw boundaryError;
                        }
                        return opened;
                    };
                    let openedSessionRequest: AgentSessionOpenRequest | undefined;
                    execution = await createExecutionRunHostBackendFromSessionRuntime({
                        request: {
                            ...request,
                            ...(sessionContext.mcpServers ? { mcpServers: sessionContext.mcpServers } : {}),
                            ...(sessionContext.mcpToolPolicy ? { mcpToolPolicy: sessionContext.mcpToolPolicy } : {}),
                            ...(sessionContext.mcpServersStrictMode !== undefined ? { mcpServersStrictMode: sessionContext.mcpServersStrictMode } : {}),
                            ...(sessionContext.skills ? { skills: sessionContext.skills } : {}),
                        },
                        sessionId: sessionContext.context.session.id,
                        ...(fork ? { fork: { source: fork.source, runtimeDescriptorV1: fork.runtimeDescriptorV1 } } : {}),
                        openSession: async (initialRequest) => {
                            const { session: native, request: sessionRequest } = await openNativeSessionWithForkFallback({
                                request: initialRequest, fork,
                                open: sessionRequest => openNativeSession(sessionRequest),
                                assertCurrent() {
                                    const boundaryError = readBoundaryError();
                                    if (boundaryError) throw boundaryError;
                                },
                            });
                            openedSessionRequest = sessionRequest;
                            const opened = params.supportsResume && params.options.prepareRuntimeFailureRecovery
                                ? createRecoveringAgentSessionRuntime({
                                    session: native,
                                    request: sessionRequest,
                                    openSession: openNativeSession,
                                    recover: params.options.prepareRuntimeFailureRecovery,
                                    ...(params.options.connectedServiceRuntimeTurnCompleted ? { onTurnCompleted: params.options.connectedServiceRuntimeTurnCompleted } : {}),
                                    signal: executionContext.signal,
                                })
                                : native;
                            unsubscribeMcpToolPolicy = sessionContext.subscribeMcpToolPolicy?.(mcpToolPolicy => {
                                if (readBoundaryError()) return;
                                const configuration = sessionRequest.configuration;
                                if (!configuration || !opened.updateConfiguration) {
                                    logger.warn('[MCP] Native Session Run configuration update is unavailable');
                                    return;
                                }
                                const update = applyNativeAgentConfigurationUpdate(configuration, { mcpToolPolicy });
                                void opened.updateConfiguration(update.request).then(result => {
                                    if (result.status !== 'applied' && result.status !== 'deferred') logger.warn('[MCP] Native Session Run policy update was not applied');
                                }).catch(() => { logger.warn('[MCP] Native Session Run policy update failed'); });
                            });
                            return request.kind === 'create' ? Object.freeze({
                                ...opened,
                                async send(input: Parameters<AgentSessionRuntime['send']>[0], options?: Parameters<AgentSessionRuntime['send']>[1]) {
                                    const result = await opened.send(input, options);
                                    initialAdmission.result ??= result;
                                    return result;
                                },
                            }) : opened;
                        },
                        readCheckpointId: (event) => {
                            if (event.kind !== 'provider-session-id') return null;
                            ownedVendorSessionId ??= readNewRunTranscriptVendorId(openedSessionRequest, event.providerSessionId);
                            return event.providerSessionId;
                        },
                        ...(observeUsage || sessionContext.observeSkillUse ? {
                            observeSessionUsage: (event: Extract<AgentSessionRuntimeEvent, { kind: 'usage-observed' | 'skill-usage' }>) => {
                                if (event.kind === 'skill-usage') {
                                    if (!readBoundaryError() && sourceSession?.skillsDelivered !== false) {
                                        void sessionContext.observeSkillUse?.(event).catch(() => undefined);
                                    }
                                    return;
                                }
                                observeUsage?.(event);
                            },
                        } : {}),
                    });
                    // The SDK retains a terminal Run handle on initial refusal.
                    // Preserve the Session's actual admission result at this
                    // host boundary instead of treating handle creation as acceptance.
                    const initialInputResult = initialAdmission.result;
                    if (initialInputResult && initialInputResult.status !== 'admitted') {
                        if (initialInputResult.diagnostic) {
                            throw createExecutionRunDiagnosticError(sanitizeNativeProviderDiagnostic(
                                initialInputResult.diagnostic, params.options.sanitizeProviderDiagnosticText ?? (value => value),
                            ), Date.now(), params.lease.agentId);
                        }
                        throw createExecutionRunCodedError('agent_execution_run_input_rejected', diagnosticMessage(undefined, value => value));
                    }
                } catch (error) {
                    unsubscribeMcpToolPolicy?.();
                    try {
                        await sessionContext.dispose();
                    } catch {
                        // Preserve the Session open/admission failure after cleanup was attempted.
                    }
                    throw error;
                }
                let disposed = false;
                return Object.freeze({
                    send: (input: AgentSessionInput, options?: Parameters<AgentExecutionRunRuntime['send']>[1]) =>
                        execution.send(withRunSkillIndex(input, sessionContext.skillIndex), options),
                    stop: execution.stop.bind(execution),
                    watch: execution.watch.bind(execution),
                    async dispose() {
                        if (disposed) return;
                        disposed = true;
                        unsubscribeMcpToolPolicy?.();
                        // The SDK lifecycle has already settled terminal truth.
                        // Provider cleanup cannot retain the controller. Session
                        // authority must finish retiring before this lease returns.
                        void Promise.resolve().then(() => execution.dispose())
                            .catch(() => undefined);
                        await sessionContext.dispose();
                    },
                });
        },
    });
    const derivedRuntime: AgentRuntime = Object.freeze({
        executionRuns,
    });
    const host = createNativeAgentExecutionRunHostRuntime({
        runtime: derivedRuntime,
        sessionTurnRecoveryOwned: true,
        sessionFork: params.options.start?.sideQuestionNativeFork,
        lease: params.lease,
        options: params.options,
        supportsResume: params.supportsResume,
        readMaxInputUnicodeCharacters: params.readMaxInputUnicodeCharacters,
        async createExecutionRunContext(input) {
            sourceSession = null;
            const lease = await params.createSessionContext({
                ...input,
                readSessionRuntime: () => sourceSession,
            });
            let disposal: Promise<void> | null = null;
            const sessionContext = Object.freeze({
                ...lease,
                get agentEnvironment() { return lease.agentEnvironment; },
                get sessionMcpContext() { return lease.sessionMcpContext; },
                dispose() {
                    disposal ??= Promise.resolve().then(() => lease.dispose());
                    return disposal;
                },
            });
            const executionRunContext = createNativeAgentInvocationContext({
                lease: params.lease,
                onToolNormalizationSource: params.options.onToolNormalizationSource,
                runId: readRequiredString(params.options.runId, 'a run id'),
                signal: lease.context.signal,
                services: lease.context.services,
                invokedAtMs: lease.context.invokedAtMs,
            });
            preparedSessionContext = { lease: sessionContext, executionRunContext };
            return { ...sessionContext, context: executionRunContext };
        },
        ...(params.generationSignal ? { generationSignal: params.generationSignal } : {}),
        ...(params.services ? { services: params.services } : {}),
        ...(params.createSessionContext.respondToPermissionRequest
            ? { respondToPermissionRequest: params.createSessionContext.respondToPermissionRequest }
            : {}),
        ...(params.createSessionContext.abortPendingPermissionRequests
            ? { abortPendingPermissionRequests: params.createSessionContext.abortPendingPermissionRequests }
            : {}),
        ...(params.createSessionContext.resolveStructuredInputForDispatch
            ? { resolveStructuredInputForDispatch: params.createSessionContext.resolveStructuredInputForDispatch }
            : {}),
    });
    return Object.freeze({ ...host, readOwnedVendorSessionId: () => ownedVendorSessionId });
}

/**
 * Host-owned retained Session interaction used by multi-turn consumers such as
 * Voice. It deliberately bypasses finite Execution Run terminal semantics and
 * reuses the canonical native Session turn/custody controller for every turn.
 */
export function createNativeAgentSessionInteractionHostRuntime(params: Readonly<{
    runtime: AgentRuntime;
    lease: NativeAgentRuntimeLeaseIdentity;
    options: CreateCliExecutionRunBackendParams;
    readMaxInputUnicodeCharacters?: () => number | null | Promise<number | null>;
    /**
     * One declared capability set owns both resume admission and the controls
     * this retained interaction may offer.
     */
    sessionCapabilities: AgentSessionCapabilities;
    generationSignal?: AbortSignal;
    services?: Promise<PluginServices>;
    createSessionContext: NativeAgentSessionContextLeaseFactory;
}>): ExecutionRunHostRuntime {
    const sessions = params.runtime.sessions;
    if (!sessions) {
        throw new Error(`Agent runtime '${params.lease.agentId}' does not support sessions`);
    }
    const supportsResume = params.sessionCapabilities.open.includes('resume');
    const runId = readRequiredString(params.options.runId, 'a run id');
    const launchEnvironment = buildLaunchEnvironment(params.options);
    const configuration = resolveNativeExecutionRunConfiguration(params.options);
    const sanitize = params.options.sanitizeProviderDiagnosticText ?? ((value: string) => value);
    async function cleanUpSession(effect: () => void | Promise<void>): Promise<void> {
        try {
            await effect();
        } catch (error) {
            logger.warn('[EXECUTION RUN] retained Session cleanup failed', {
                runId,
                agentId: params.lease.agentId,
                code: sanitize(readExecutionRunErrorCode(error) ?? 'agent_execution_run_cleanup_failed'),
            });
        }
    }

    const ownedAbortController = new AbortController();
    const signal = params.generationSignal
        ? AbortSignal.any([ownedAbortController.signal, params.generationSignal])
        : ownedAbortController.signal;
    const servicesPromise = params.services ?? Promise.resolve(createUnavailablePluginServices());
    const listeners = new Set<(message: AgentMessage) => void>();
    const inputOutcomeListeners = new Set<(outcome: SessionProviderInputOutcome) => void>();
    const runtimeEventListeners = new Set<(event: ExecutionRunHostRuntimeEvent) => void>();
    let recoveringSession: ReturnType<typeof createRecoveringAgentSessionRuntime> | null = null;
    let operations: ReturnType<typeof createNativeAgentSessionInteractionOperations> | null = null;
    let unsubscribeEvents: (() => void) | null = null;
    let disposeSessionContext: (() => Promise<void>) | null = null;
    let openPromise: Promise<void> | null = null;
    let provisionPromise: Promise<Readonly<{ runtimeId: string }>> | null = null;
    let disposed = false;
    let turnOrdinal = 0;
    let pendingTurnTerminalSettlement: Promise<void> | null = null;
    let pendingTurnInputId: string | null = null;
    let pendingTurnAdmissionFailure: Extract<SessionProviderInputOutcome, { kind: 'rejected_before_effect' }> | null = null;
    const readPendingTurnAdmissionFailure = () => pendingTurnAdmissionFailure;
    let transcriptOpenRequest: AgentSessionOpenRequest | undefined;
    let resumedProviderSessionId: string | null = null;
    let skillIndex: string | undefined;
    let sessionContextPromise: Promise<NativeAgentSessionContextLease> | null = null;
    let sourceSession: AgentSessionRuntime | null = null;

    const assertUsable = (): void => {
        if (disposed) throw new Error('Native Agent Session interaction is disposed');
        if (!params.lease.isCurrent()) {
            throw new Error(`Agent runtime '${params.lease.agentId}' belongs to a retired generation`);
        }
        signal.throwIfAborted();
    };
    const emit = (message: AgentMessage): void => {
        for (const listener of listeners) {
            try {
                listener(message);
            } catch {
                // One Voice projection cannot interrupt the retained Session owner.
            }
        }
    };
    const prepareSessionContext = async (): Promise<NativeAgentSessionContextLease> => {
        assertUsable();
        sessionContextPromise ??= (async () => {
            const services = await servicesPromise;
            assertUsable();
            const sessionContext = await params.createSessionContext({
                services,
                signal,
                readSessionRuntime: () => sourceSession,
                readActiveTurnAdmissionWitness: () => operations?.readActiveTurnAdmissionWitness?.() ?? null,
            });
            // Context acquisition can await plugin/daemon work. Re-check the
            // generation before invoking the provider so retirement cannot
            // trigger a native open side effect after this host is unusable.
            try {
                assertUsable();
            } catch (error) {
                await sessionContext.dispose();
                throw error;
            }
            skillIndex = sessionContext.skillIndex;
            disposeSessionContext = () => sessionContext.dispose();
            return sessionContext;
        })();
        return await sessionContextPromise;
    };
    const open = async (resumeSessionId?: string): Promise<void> => {
        assertUsable();
        if (openPromise) return await openPromise;
        openPromise = (async () => {
            const sessionContext = await prepareSessionContext();
            assertUsable();
            const context = withRunScopedSessionContext(sessionContext.context, runId);
            let unsubscribeMcpToolPolicy: (() => void) | undefined;
            disposeSessionContext = async () => { unsubscribeMcpToolPolicy?.(); await sessionContext.dispose(); };
            const common = {
                sessionId: context.session.id,
                ...(params.options.start?.intent === 'voice_agent' ? { promptProfile: 'conversation' as const } : {}),
                ...(params.options.functionTools ? { functionTools: params.options.functionTools } : {}),
                cwd: params.options.cwd,
                ...(sessionContext.mcpServers ? { mcpServers: sessionContext.mcpServers } : {}),
                ...(sessionContext.mcpToolPolicy ? { mcpToolPolicy: sessionContext.mcpToolPolicy } : {}),
                ...(sessionContext.mcpServersStrictMode !== undefined ? { mcpServersStrictMode: sessionContext.mcpServersStrictMode } : {}),
                ...(sessionContext.skills ? { skills: sessionContext.skills } : {}),
                stateSharing: resolveNativeAgentSessionStateSharingPolicy(params.lease.agentId),
                ...(launchEnvironment ? { launchEnvironment } : {}),
                ...(params.options.runtimeDescriptorV1
                    ? { runtimeDescriptorV1: params.options.runtimeDescriptorV1 }
                    : {}),
                ...(params.options.modelSelection && 'providerConnectionId' in params.options.modelSelection
                    ? { modelSelection: params.options.modelSelection }
                    : {}),
                configuration: projectNativeAgentProviderBindingConfiguration(configuration, params.options.providerBinding),
                ...(params.options.providerBinding ? { providerBinding: params.options.providerBinding } : {}),
            };
            const fork = params.options.start?.sideQuestionNativeFork;
            const initialRequest = withSessionRunAgentEnvironment<AgentSessionOpenRequest>(resumeSessionId
                ? { ...common, kind: 'resume', providerSessionId: resumeSessionId }
                : fork ? { ...common, kind: 'fork', source: fork.source,
                    ...(fork.runtimeDescriptorV1 ? { runtimeDescriptorV1: fork.runtimeDescriptorV1 } : {}) }
                    : { ...common, kind: 'create' }, sessionContext.agentEnvironment);
            let opened: AgentSessionRuntime | null = null;
            try {
                const { session, request } = await openNativeSessionWithForkFallback({
                    request: initialRequest, fork,
                    open: sessionRequest => sessions.open(sessionRequest, context),
                    assertCurrent() { signal.throwIfAborted(); assertUsable(); },
                });
                opened = session;
                sourceSession = opened;
                transcriptOpenRequest = request;
                if (request.functionTools?.length && opened.functionToolsDelivered !== true) {
                    throw createExecutionRunCodedError('VOICE_AGENT_UNSUPPORTED',
                        'This Agent conversation cannot receive native Voice Action functions. Start a fresh Voice conversation with a supported Agent.');
                }
                assertUsable();
                assertNativeAgentSessionModeAvailable(request.configuration, sessionContext.publications);
                if (opened.skillsDelivered === false && sessionContext.skills && sessionContext.capabilityNoticeSession) {
                    await publishSkillLaunchNotice(sessionContext.capabilityNoticeSession, sessionContext.skills);
                    assertUsable();
                }
                if (supportsResume && params.options.prepareRuntimeFailureRecovery) {
                    recoveringSession = createRecoveringAgentSessionRuntime({
                        session: opened,
                        request,
                        openSession: async request => {
                            request = withSessionRunAgentEnvironment(request, sessionContext.agentEnvironment);
                            const resumed = await sessions.open(request, context);
                            sourceSession = resumed;
                            try {
                                if (request.functionTools?.length && resumed.functionToolsDelivered !== true) {
                                    throw createExecutionRunCodedError('VOICE_AGENT_UNSUPPORTED',
                                        'This retained Agent conversation cannot receive native Voice Action functions. Start a fresh Voice conversation.');
                                }
                                assertUsable();
                                assertNativeAgentSessionModeAvailable(request.configuration, sessionContext.publications);
                                if (resumed.skillsDelivered === false && sessionContext.skills && sessionContext.capabilityNoticeSession) {
                                    await publishSkillLaunchNotice(sessionContext.capabilityNoticeSession, sessionContext.skills);
                                    assertUsable();
                                }
                                return resumed;
                            } catch (error) {
                                void Promise.resolve().then(() => resumed.dispose('runtime_recovery')).catch(() => undefined);
                                throw error;
                            }
                        },
                        recover: params.options.prepareRuntimeFailureRecovery,
                        onRecoveryWaiting: (turnId, recovery) => {
                            for (const listener of runtimeEventListeners) listener({ kind: 'recovery-waiting', turnId, recovery });
                        },
                        ...(params.options.connectedServiceRuntimeTurnCompleted ? { onTurnCompleted: params.options.connectedServiceRuntimeTurnCompleted } : {}),
                        signal,
                    });
                    opened = recoveringSession;
                }
                operations = createNativeAgentSessionInteractionOperations({
                    session: opened,
                    sessionId: context.session.id,
                    cwd: params.options.cwd,
                    context,
                    capabilities: params.sessionCapabilities,
                    ...(sessionContext.publications ? { publications: sessionContext.publications } : {}),
                    usagePublisher: resolveExecutionRunUsagePublisher({
                        start: params.options.start, agentId: params.lease.agentId, sessionUsage: sessionContext.usagePublisher,
                        keepsExistingSessionWorkflowUsage: true,
                    }),
                    ...(resumeSessionId ? { expectedProviderSessionId: resumeSessionId } : {}),
                    ...(request.configuration
                        ? { initialConfiguration: request.configuration }
                        : {}),
                });
                unsubscribeMcpToolPolicy = sessionContext.subscribeMcpToolPolicy?.(mcpToolPolicy => {
                    if (!operations || disposed || signal.aborted || !params.lease.isCurrent()) return;
                    void operations.updateSessionRuntimeConfig({ mcpToolPolicy }).then(result => {
                        if (!result || result.status !== 'applied') logger.warn('[MCP] Retained Session Run policy update was not applied');
                    }).catch(() => { logger.warn('[MCP] Retained Session Run policy update failed'); });
                });
                // A successful native resume admitted this existing vendor id.
                // Fresh sessions remain unknown until validated provider evidence.
                resumedProviderSessionId = resumeSessionId ?? null;
                operations.setOnPromptDeliveryOutcome((evidence) => {
                    const outcome = normalizeHostProviderInputOutcome(evidence);
                    if (!outcome) return;
                    if (outcome.localId === pendingTurnInputId && outcome.kind === 'rejected_before_effect') {
                        pendingTurnAdmissionFailure = outcome;
                    }
                    for (const listener of inputOutcomeListeners) listener(outcome);
                });
                const publish = (event: AgentSessionRuntimeEvent) => {
                    for (const listener of runtimeEventListeners) listener(event);
                    const message = sessionEventToHostMessage(event, sanitize);
                    if (message) emit(message);
                };
                const onTurnTerminal = params.createSessionContext.onTurnTerminal;
                unsubscribeEvents = operations.subscribeRuntimeEvents((event) => {
                    if ('type' in event) return;
                    if (event.kind === 'skill-usage' && !disposed && !signal.aborted && params.lease.isCurrent()
                        && sourceSession?.skillsDelivered !== false) {
                        void sessionContext.observeSkillUse?.(event).catch(() => undefined);
                    }
                    if (
                        onTurnTerminal &&
                        (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled')
                    ) {
                        const settlement = cleanUpSession(() => onTurnTerminal(event.turnId)).then(() => publish(event));
                        pendingTurnTerminalSettlement = settlement;
                        // Publish after the owner retires pending interactions.
                        void settlement.catch(() => undefined);
                    } else {
                        publish(event);
                    }
                });
            } catch (error) {
                await cleanUpSession(() => opened?.dispose('runtime_recovery'));
                await cleanUpSession(() => disposeSessionContext?.());
                disposeSessionContext = null;
                throw error;
            }
        })().catch(error => {
            throw sanitizeThrownError(error, sanitize, { runId });
        });
        return await openPromise;
    };

    const waitForTurnCompletion = async (timeoutMs?: number | null): Promise<void> => {
        if (!operations) return;
        let completionError: unknown = null;
        try {
            await operations.waitForTurnCompletion({ timeoutMs: timeoutMs ?? null });
        } catch (error) {
            completionError = error;
        }
        // A native refusal never started a turn. The Session owner returns to
        // idle, but this Run still owes its caller a failed operation/result.
        if (!completionError && pendingTurnAdmissionFailure) {
            completionError = createExecutionRunDiagnosticError(
                pendingTurnAdmissionFailure.diagnostic, Date.now(), params.lease.agentId,
            );
        }
        pendingTurnInputId = null;
        const settlement = pendingTurnTerminalSettlement;
        if (settlement) {
            try {
                await settlement;
            } catch (error) {
                if (!isWorkflowInteractionCapacityError(error)) throw error;
                throw Object.assign(
                    createExecutionRunCodedError(WORKFLOW_INTERACTION_CAPACITY_EXCEEDED, error.message),
                    { code: WORKFLOW_INTERACTION_CAPACITY_EXCEEDED, recoverable: true as const },
                );
            } finally {
                if (pendingTurnTerminalSettlement === settlement) pendingTurnTerminalSettlement = null;
            }
        }
        if (!completionError) return;
        const event = readRuntimeTurnFailureAlreadySurfacedEvent(completionError);
        if (event?.diagnostic.code !== WORKFLOW_INTERACTION_CAPACITY_EXCEEDED) {
            if (!event) throw sanitizeThrownError(completionError, sanitize, { runId });
            throw createRuntimeTurnFailureAlreadySurfacedError({
                message: sanitize(completionError instanceof Error ? completionError.message : event.diagnostic.code),
                event: {
                    ...event,
                    diagnostic: {
                        ...event.diagnostic,
                        ...(event.diagnostic.message ? { message: sanitize(event.diagnostic.message) } : {}),
                    },
                },
            });
        }
        throw Object.assign(
            createExecutionRunCodedError(
                WORKFLOW_INTERACTION_CAPACITY_EXCEEDED,
                sanitize(event.diagnostic.message ?? WORKFLOW_INTERACTION_CAPACITY_EXCEEDED),
            ),
            { code: WORKFLOW_INTERACTION_CAPACITY_EXCEEDED, recoverable: true as const },
        );
    };

    // A runtime may narrow the declaration when it opens (for example, an
    // Agent version without native Steer). Legacy runtimes omit that override.
    const declaredInteraction = Object.freeze({
        kind: 'retained_agent_session.v1' as const,
        capabilities: params.sessionCapabilities,
    });
    const interactionWithoutSteer = Object.freeze({
        kind: declaredInteraction.kind,
        capabilities: Object.freeze({
            ...params.sessionCapabilities,
            delivery: params.sessionCapabilities.delivery.filter(mode => mode !== 'steer'),
        }),
    });
    const readInteraction = (): typeof declaredInteraction => sourceSession?.inFlightSteerSupported === false
        ? interactionWithoutSteer
        : declaredInteraction;

    const steerInput: NonNullable<ExecutionRunHostRuntime['steerInput']> = async (runtimeId, input, meta) => {
        assertUsable();
        if (!provisionPromise || runtimeId !== runId || !operations) {
            throw new Error(`Native Agent Session interaction '${runId}' is not provisioned for runtime '${runtimeId}'`);
        }
        await provisionPromise;
        const inputOrdinal = ++turnOrdinal;
        const localId = meta?.localId ?? `${runId}-input-${inputOrdinal}`;
        let resolvedInput: AgentSessionInput;
        try {
            resolvedInput = params.createSessionContext.resolveStructuredInputForDispatch
                ? await params.createSessionContext.resolveStructuredInputForDispatch({ input, localId, signal })
                : input;
        } catch (error) {
            return rejectStructuredInputBeforeProviderEffect(error);
        }
        resolvedInput = withSupportedNativeOutputSchema(resolvedInput, params.options.selectedModelSupportsStructuredOutput);
        const observed: { outcome?: SessionProviderInputOutcome } = {};
        const observe = (outcome: SessionProviderInputOutcome) => {
            if (outcome.localId === localId) observed.outcome = outcome;
        };
        inputOutcomeListeners.add(observe);
        try {
            await operations.steerInFlightTurn(resolvedInput.text, {
                ...meta,
                localId,
                ...(resolvedInput.structuredInput === undefined ? {} : { structuredInput: resolvedInput.structuredInput }),
                ...(resolvedInput.outputSchema === undefined ? {} : { outputSchema: resolvedInput.outputSchema }),
                ...(meta?.userMessageSeq !== undefined ? { userMessageSeq: meta.userMessageSeq } : {}),
                ...(meta?.userMessageSeqs ? { userMessageSeqs: meta.userMessageSeqs } : {}),
                ...(meta?.causalPermissionAuthority ? { causalPermissionAuthority: meta.causalPermissionAuthority } : {}),
            });
        } catch (error) {
            const outcome = observed.outcome;
            if (outcome?.kind === 'rejected_before_effect') {
                return { status: 'rejected' as const, retryable: outcome.retryable,
                    diagnostic: sanitizeNativeProviderDiagnostic(outcome.diagnostic, sanitize) };
            }
            if (outcome?.kind === 'effect_may_have_occurred') {
                throw createExecutionRunDiagnosticError(
                    sanitizeNativeProviderDiagnostic(outcome.issue, sanitize), Date.now(), params.lease.agentId,
                );
            }
            throw error;
        } finally {
            inputOutcomeListeners.delete(observe);
        }
        return { status: 'admitted' as const };
    };

    return Object.freeze({
        async executeAction(actionId: string, input: unknown, actionRequestId: string) {
            const { sessionMcpContext } = await prepareSessionContext();
            if (!sessionMcpContext) return sessionActionTransportUnavailable();
            return await callSessionMcpTool({ source: 'happier', toolName: 'action_execute', args: { actionId, input },
                actionRequestId, sessionContext: sessionMcpContext, signal });
        },
        permissionCapability: params.createSessionContext.respondToPermissionRequest ? 'responds' as const : 'static' as const,
        ...(params.createSessionContext.abortPendingPermissionRequests
            ? { abortPendingPermissionRequests: params.createSessionContext.abortPendingPermissionRequests }
            : {}),
        ...(params.createSessionContext.respondToPermissionRequest
            ? {
                async respondToPermission(requestId: string, approved: boolean, response?: PermissionResult) {
                    return toRuntimePermissionResponseOutcome(await params.createSessionContext.respondToPermissionRequest!(requestId, approved, response));
                },
            }
            : {}),
        getRuntimeLifetimeSignal: () => signal,
        readActiveTurnAdmissionWitness: () => operations?.readActiveTurnAdmissionWitness?.() ?? null,
        subscribeProviderInputOutcomes(handler) {
            inputOutcomeListeners.add(handler);
            return () => inputOutcomeListeners.delete(handler);
        },
        subscribeRuntimeEvents(handler) {
            runtimeEventListeners.add(handler);
            const waiting = recoveringSession?.readRecoveryWaiting();
            if (waiting) handler(waiting);
            return () => runtimeEventListeners.delete(handler);
        },
        get interaction() {
            return readInteraction();
        },
        async readResumeSupport() {
            return supportsResume;
        },
        async prepareInputBudget() {
            assertUsable();
            const maxInputUnicodeCharacters = await params.readMaxInputUnicodeCharacters?.();
            assertUsable();
            if (maxInputUnicodeCharacters == null) return undefined;
            await prepareSessionContext();
            assertUsable();
            return runInputBudget(maxInputUnicodeCharacters, skillIndex);
        },
        readProviderSessionId() {
            if (!supportsResume) return null;
            return operations?.readSessionIdentity?.().sessionId ?? resumedProviderSessionId;
        },
        readOwnedVendorSessionId() {
            return readNewRunTranscriptVendorId(transcriptOpenRequest, operations?.readSessionIdentity?.().sessionId);
        },
        async canContinueAfterCancellation(timeoutMs) {
            if (!params.sessionCapabilities.cancel || !params.sessionCapabilities.delivery.includes('newTurn')) return false;
            try {
                assertUsable();
                // A never-delivered first turn has no completion to join. For
                // delivered turns the canonical owner also retires interactions.
                if (turnOrdinal > 0) await waitForTurnCompletion(timeoutMs);
                assertUsable();
                return operations?.canStartNewTurn?.() === true;
            } catch {
                return false;
            }
        },
        async provisionRuntime(options) {
            assertUsable();
            provisionPromise ??= (async () => {
                if (options?.resumeRuntimeId && !supportsResume) {
                    throw new Error('Backend does not support resume');
                }
                await open(options?.resumeRuntimeId);
                if (options?.initialPrompt !== undefined) {
                    const turnId = `${runId}-turn-${++turnOrdinal}`;
                    pendingTurnInputId = `${runId}-input-${turnOrdinal}`;
                    pendingTurnAdmissionFailure = null;
                    operations!.beginTurnLifecycle();
                    try {
                        await operations!.sendTurnPrompt(withRunSkillIndex({ text: options.initialPrompt }, skillIndex).text, {
                            turnId,
                            localId: pendingTurnInputId,
                            ...(params.options.causalPermissionAuthority
                                ? { causalPermissionAuthority: params.options.causalPermissionAuthority }
                                : {}),
                            ...(params.options.actionRequestAttributionV1
                                ? { actionRequestAttributionV1: params.options.actionRequestAttributionV1 } : {}),
                        });
                    } catch (error) {
                        const refusal = readPendingTurnAdmissionFailure();
                        if (!refusal) throw error;
                        throw createExecutionRunDiagnosticError(
                            sanitizeNativeProviderDiagnostic(refusal.diagnostic, sanitize), Date.now(), params.lease.agentId,
                        );
                    }
                }
                return Object.freeze({ runtimeId: runId });
            })();
            return await provisionPromise;
        },
        async deliverInput(runtimeId, input, meta) {
            assertUsable();
            if (!provisionPromise || runtimeId !== runId) {
                throw new Error(`Native Agent Session interaction '${runId}' is not provisioned for runtime '${runtimeId}'`);
            }
            await provisionPromise;
            await open();
            const inputOrdinal = ++turnOrdinal;
            const localId = meta?.localId ?? `${runId}-input-${inputOrdinal}`;
            const userMessageSeq = meta?.userMessageSeq !== undefined
                ? meta.userMessageSeq
                : params.options.scope === 'session_owned'
                    ? params.options.sessionInteractionHost?.session.getCommittedUserMessageSeq?.(localId) ?? null
                    : null;
            let resolvedInput: AgentSessionInput;
            try {
                resolvedInput = params.createSessionContext.resolveStructuredInputForDispatch
                    ? await params.createSessionContext.resolveStructuredInputForDispatch({ input, localId, signal })
                    : input;
            } catch (error) {
                return rejectStructuredInputBeforeProviderEffect(error);
            }
            pendingTurnInputId = localId;
            pendingTurnAdmissionFailure = null;
            operations!.beginTurnLifecycle();
            try {
                resolvedInput = withSupportedNativeOutputSchema(resolvedInput, params.options.selectedModelSupportsStructuredOutput);
                await operations!.sendTurnPrompt(withRunSkillIndex(resolvedInput, skillIndex).text, {
                    ...meta,
                    localId,
                    ...(resolvedInput.structuredInput === undefined ? {} : { structuredInput: resolvedInput.structuredInput }),
                    ...(resolvedInput.outputSchema === undefined ? {} : { outputSchema: resolvedInput.outputSchema }),
                    userMessageSeq,
                    ...(meta?.userMessageSeqs ? { userMessageSeqs: meta.userMessageSeqs } : {}),
                    ...(meta?.causalPermissionAuthority
                        ? { causalPermissionAuthority: meta.causalPermissionAuthority }
                        : {}),
                });
            } catch (error) {
                const refusal = readPendingTurnAdmissionFailure();
                if (!refusal) throw error;
                return { status: 'rejected' as const, retryable: refusal.retryable,
                    diagnostic: sanitizeNativeProviderDiagnostic(refusal.diagnostic, sanitize) };
            }
            return { status: 'admitted' as const };
        },
        get steerInput() {
            return readInteraction().capabilities.delivery.includes('steer') ? steerInput : undefined;
        },
        async cancel(runtimeId) {
            assertUsable();
            if (!provisionPromise || runtimeId !== runId || !operations) return;
            await operations.cancelTurn();
        },
        subscribeMessages(handler) {
            listeners.add(handler);
            return () => listeners.delete(handler);
        },
        waitForTurnCompletion,
        async dispose() {
            if (disposed) return;
            disposed = true;
            ownedAbortController.abort(new Error('Native Agent Session interaction disposed'));
            unsubscribeEvents?.();
            unsubscribeEvents = null;
            listeners.clear();
            inputOutcomeListeners.clear();
            runtimeEventListeners.clear();
            try {
                await operations?.resetOrDisposeRuntime('session_closed');
            } finally {
                await disposeSessionContext?.();
            }
        },
    });
}
